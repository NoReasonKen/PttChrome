// A page the app holds by itself (#546): a text PTT shows over an article list, in its
// pager or on one screen (#547), read into one page of reading, while PTT itself goes
// back to the list. It is a page of the stack like an article: it shows at once when
// a Back reveals it, and nothing of it waits for PTT.
//
// Three parts:
// - PageReading (page_reading.js) reads the text: which key goes out next, and what
//   PTT's answer is. This controller is its port to PTT.
// - LocalPageView (local_page_view.js) is the page's element.
// - The list under it is held by its own session from the moment PTT is asked until
//   the page is left (ListSession.pageHold), so that PTT's screens meanwhile, the
//   pager's among them, are neither shown nor taken for an article.
//
// An opened page is { board, selectMode, title, page, reading, next, sentence, played }:
// where it was asked from, its element, its text, and the reading a refresh began,
// which takes over once it holds as much as the page shows. Where that finds an
// animation instead (`played`), PTT's screen plays on the page over its text, which
// shows again once the page is left for another or refreshed. A page of the stack keeps
// its own (stack_local_layer.js); the controller has the one shown now.
//
// The reader's way out while PTT is asked is OpenOwner's (open_owner.js); how the
// page slides in and out is ArticleGestures'. Without them, on a desktop, it opens and
// closes in place.
//
// A kind of page (`doc`):
//   name        what it shows (page_stack.js `doc`)
//   source      the bug log's source
//   keys        what asks PTT for the text
//   words       i18n keys: title, unavailable, failed, busy; screen: the page's name
//               in the refusal of typed text
//   available(core)   whether the text can be asked for from what is shown
//   readScreen(facts, board)   optional: what PTT's screens are to this text and the key
//               each waits for, where it is not its pager's (page_reading.js)
//   play(core, { board, selectMode })   with a readScreen that knows a 'movie': the
//               page of PTT's own screen that shows it instead, from its first frame.
//               Only for the first open: a refresh plays it on the page itself
import { flushSync } from 'react-dom';
import { i18n } from './i18n';
import { HINT_ERROR } from './status_hint';
import { PAGE } from './page_stack';
import { articleListAddress } from './page_address';
import { PageReading, readScreen } from './page_reading';
import { pagerScreen } from './pager_join';
import { screenFacts } from './screen_page';
import { OpenOwner } from './open_owner';
import { recordFor } from './reading_record';
import { reportBug } from './bug_event';
import { serializedOpHint } from './serialized_op_gate';
import { keyEventPredatesModalClose } from './modal_key_gate';
import { UNSUPPORTED_KEY_HINT, unsupportedPasteHint, unsupportedTextHint } from './unsupported_hint';
import { isAltRemapEvent, isBrowserClipboardEvent, keyEventToBytes } from './term_keyboard';
import { endsSelection, takeScreenKey } from './screen_copy';
import { takePageKey } from './over_list_page';
import { LocalPageView, endLineText, readingPageKey, readingPageScroll } from './local_page_view';
import { StackLocalLayer } from './stack_local_layer';

const HINT_MS = 4000;
const LOADING_OWNER = 'localPage';

const isKeyForPage = e => keyEventToBytes(e) != null || isAltRemapEvent(e);

export class LocalPage {
  constructor(core, doc) {
    this.core = core;
    this.doc = doc;
    // The opened page shown now.
    this._shown = null;
    // PTT asked for one and no page yet: { opened, owner, answered }.
    this._asked = null;
    // PTT leaves the text: 'jump' to go on to another page, 'list' for the list the
    // reader is on again, where nothing else keeps his next action for it.
    this._leaving = null;
    // The open PTT leaves the text for, or null once it is given up, and what takes the
    // Back that gives it up.
    this._leavingFor = null;
    this._offBack = null;
    // The opened page the list was last held for: a list left with PTT elsewhere goes
    // home by it.
    this._heldFor = null;
    this._onKey = null;
  }

  // ---- What the rest of the app asks (input_page.js) ----

  get over() {
    return 'list';
  }

  // PTT's screens may be this page's, or are the list's it rests on.
  get holding() {
    return !!this.core.listSession?.pageHeld?.(this);
  }

  get active() {
    return this.holding;
  }

  // The line to PTT is this page's (serializedOpHint). A page being read is not in
  // the reader's way: what he does on it says itself how PTT gets out of the text.
  get busy() {
    return !!this._leaving || this._asking;
  }

  // PTT leaves the text for another open, which a later one takes the place of.
  get givingWay() {
    return this._leaving === 'jump';
  }

  get phase() {
    if (this._leaving) return 'leaving';
    return this._asking ? 'asking' : this._shown ? 'shown' : 'idle';
  }

  get _asking() {
    return !!this._asked && !this._asked.owner.abandoned;
  }

  // The open the reader can still leave, or null.
  get asking() {
    return this._asked?.owner || null;
  }

  get busyHint() {
    return i18n(this.doc.words.busy);
  }

  get pageShown() {
    return !!this._shown;
  }

  // Whether PTT's screen plays on the page in its text's place.
  get playing() {
    return !!this._shown?.page.playing;
  }

  get element() {
    return this._shown?.page.el || null;
  }

  // The page of the stack this is (page_stack.js) while it is the page shown.
  localPage() {
    if (!this._shown) return null;
    return { kind: PAGE.LOCAL, doc: this.doc.name, board: this._shown.board, rest: PAGE.ARTICLE_LIST };
  }

  // The layer shows the text: an animation has no frames once PTT is elsewhere.
  captureLayer(options) {
    this._shown?.page.stopPlay();
    return this._shown && StackLocalLayer.capture(this, this._shown, options);
  }

  // The App Bar while it shows (mobile_toolbar.mobileToolbarContext); the list keeps
  // its own until then.
  appBar() {
    if (!this._shown) return null;
    return { kind: 'other', title: i18n(this.doc.words.title), subtitle: this._shown.board, time: '', byline: '' };
  }

  // The one predicate of every entrance (the key, the context menu, More).
  available() {
    return !this._asked && !this._shown && this.doc.available(this.core) && !serializedOpHint(this.core);
  }

  // The terminal's geometry changed.
  fit() {
    this._shown?.page.fit();
  }

  // ---- Asking ----

  // Ask PTT for the text. Returns whether the key goes out; when not, a hint says why.
  start() {
    const { core, doc } = this;
    const refused = serializedOpHint(core) || (this.available() ? null : i18n(doc.words.unavailable));
    if (refused) {
      core.view.flashListHint?.(refused, 3000);
      return false;
    }
    const opened = {
      ...core.listSession.pagePlace(), page: new LocalPageView(core, doc.name), reading: null, next: null, sentence: null, played: false
    };
    opened.reading = this._read(opened);
    // The list as the reader leaves it, before it is held.
    core.navigationStack?.captureList();
    const asked = this._asked = { opened, owner: null, answered: false };
    asked.owner = new OpenOwner(PAGE.LOCAL, {
      onAbandon: () => this._abandon(asked), onResumeLeft: () => core.listSession.pageRelease()
    });
    this._hold(opened);
    this._listenKeys();
    core.view.setListLoading?.(true, LOADING_OWNER);
    core.commandQueue.enqueue({
      keys: doc.keys, kind: 'page-reading-ask', owner: opened,
      // No redraw is asked for behind the key: it would answer the question whether
      // to play the text, or the sentence that waits for a key.
      probe: false,
      expect: () => {
        const facts = this._screen();
        return this._reads(facts, opened).kind !== 'unknown' && facts;
      },
      onDone: facts => this._answered(asked, facts),
      onFail: () => this._askFailed(asked),
      onFlushed: () => this._askFailed(asked)
    });
    this._changed();
    return true;
  }

  _answered(asked, facts) {
    if (this._asked !== asked) return;
    asked.answered = true;
    const { opened } = asked;
    if (asked.owner.abandoned) return this._bringLeft(asked);
    if (this._reads(facts, opened).kind !== 'movie') return opened.reading.opened(facts);
    // Known from its first frame: it never is a page of text that changes its nature.
    this._askEnded(asked);
    this.core.articleGestures?.dropPendingLayer?.();
    this.doc.play(this.core, { board: opened.board, selectMode: opened.selectMode });
  }

  // The reader left before a page showed: none comes, and PTT gets no key but those
  // that leave the screen it shows.
  _abandon(asked) {
    this.core.view.setListLoading?.(false, LOADING_OWNER);
    this._changed();
    if (asked.answered) this._bringLeft(asked);
    // Otherwise PTT's answer, or its silence, goes on (_answered, _askFailed).
  }

  _bringLeft(asked) {
    asked.opened.reading.giveWay(({ on }) => this._settle(asked, on));
  }

  _settle(asked, on) {
    this._askEnded(asked);
    asked.owner.settle(on);
  }

  _askEnded(asked) {
    if (this._asked !== asked) return;
    this._asked = null;
    this.core.view.setListLoading?.(false, LOADING_OWNER);
    this._listenKeys();
    this._changed();
  }

  // PTT gave no answer, or one that is none: the list stays as it is, held, until the
  // reader refreshes it, which brings PTT back first (goHome).
  _askFailed(asked) {
    if (this._asked !== asked) return;
    if (asked.owner.abandoned) return this._settle(asked, 'failed');
    this._askEnded(asked);
    this.core.articleGestures?.dropPendingLayer?.();
    recordFor(this.core).releaseExternal({
      failed: { reason: `${this.doc.words.screen}沒有回應`, message: i18n(this.doc.words.failed) }
    });
  }

  // The board has none: PTT is back on the list, and its own sentence says so.
  _none(asked) {
    this._askEnded(asked);
    this.core.articleGestures?.dropPendingLayer?.();
    this.core.listSession.pageRelease();
    this.core.view.flashListHint?.(asked.opened.sentence || i18n(this.doc.words.failed), HINT_MS);
  }

  // ---- Reading ----

  _screen() {
    const { buf } = this.core;
    const { rowTexts, curY } = screenFacts(buf);
    return { ...pagerScreen(buf), rowTexts, curY };
  }

  _reads(facts, { board }) {
    return this.doc.readScreen ? this.doc.readScreen(facts, board) : readScreen(facts);
  }

  // A reading of `opened`'s text. Its keys go through the command queue, whose line
  // to PTT is the only clock: a silent PTT ends the step, and the reading with it.
  _read(opened) {
    const { core } = this;
    const reading = new PageReading({
      screen: () => this._screen(),
      home: () => core.listSession.standsOn(opened),
      send: (step, { done, fail }) => core.commandQueue.enqueue({
        keys: step.keys, kind: step.name, owner: opened, probe: step.name !== 'page-reading-ask',
        expect: () => {
          const facts = this._screen();
          return step.expect(facts) && facts;
        },
        onDone: done, onFail: fail, onFlushed: () => fail('flushed')
      }),
      changed: () => this._readingChanged(opened, reading),
      play: () => this._play(opened)
    }, { askKeys: this.doc.keys, reads: facts => this._reads(facts, opened) });
    return reading;
  }

  _readingChanged(opened, reading) {
    const { rows, phase, stopped } = reading.state;
    if (stopped === 'unexpected') this._reportScreen();
    // The sentence instead of the text, before the key PTT waits for goes out. The
    // first one says what came in its place; screens after it are on the way back.
    if (!rows.length && phase === 'leaving') opened.sentence ||= this._reads(this._screen(), opened).text || null;
    const asked = this._asked?.opened === opened ? this._asked : null;
    if (asked) {
      if (asked.owner.abandoned) return;
      if (rows.length) this._show(asked);
      else if (stopped) return this._askFailed(asked);
      else if (phase === 'idle') return this._none(asked);
      else return;
    } else if (reading === opened.next) this._refreshed(opened);
    else if (opened.played && phase === 'leaving') this._sayLeft(opened);
    this._draw(opened);
  }

  // A screen after the animation that has something to say: the board's poll, declined.
  _sayLeft(opened) {
    const { text } = this._reads(this._screen(), opened);
    if (text) this.core.view.flashListHint?.(text, HINT_MS);
  }

  _reportScreen() {
    const { rowTexts } = this._screen();
    reportBug(this.core, this.doc.source, 'unexpected-screen', { rows: rowTexts.filter(text => text.trim()).length });
  }

  _draw(opened) {
    const { reading } = opened;
    const now = opened.next || reading;
    opened.page.draw(reading.state.rows, { whole: reading.complete, complete: now.complete, stopped: now.state.stopped });
  }

  // What a refresh asked for again has come this far. The page shows it once it holds
  // as much as the page does, or at its first page when that reads otherwise: a text
  // that did not change never takes the reader's place away.
  _refreshed(opened) {
    const { next, reading, page } = opened;
    const { rows, stopped, phase } = next.state;
    const waits = !rows.length && !stopped && phase !== 'idle';
    this.core.view.setListLoading?.(waits && this._shown === opened, LOADING_OWNER);
    if (!waits) page.stopPlay();
    if (rows.length && (next.complete || rows.length >= reading.state.rows.length || !page.starts(rows))) {
      opened.reading = next;
      opened.next = null;
    } else if (!rows.length && phase === 'idle') {
      // Nothing to read any more: what was read stays, with PTT's sentence.
      const text = stopped ? endLineText({ stopped }) : opened.sentence;
      if (!stopped) opened.next = null;
      if (text && this._shown === opened) this.core.view.flashListHint?.(text, HINT_MS, stopped ? HINT_ERROR : undefined);
    }
  }

  // An animation came for a refresh: it plays on the page from this frame on, and
  // nothing more is read. What the page shows of PTT stops with the first key that
  // leaves it, or once PTT is back on the list by itself: the last frame stays then.
  _play(opened) {
    if (this._shown !== opened || this._leaving) return false;
    opened.next = null;
    opened.played = true;
    this.core.view.setListLoading?.(false, LOADING_OWNER);
    opened.page.play({ source: this.doc.source, live: () => this._playsOn(opened), onTap: () => this._tapScreen() });
    this._changed();
    return true;
  }

  _playsOn(opened) {
    return !opened.next && opened.reading.state.phase !== 'leaving' && !this.core.listSession.standsOn(opened);
  }

  // Whether PTT waits for any key under the animation's last frame.
  _anyKey() {
    return readScreen(this._screen()).kind === 'pause';
  }

  // A tap on PTT's screen is a key where any key will do (screen_page.js#_tap).
  _tapScreen() {
    if (!this.ownsInput() || endsSelection()) return;
    if (this._anyKey() || this.core.listSession.standsOn(this._shown)) this.dismiss();
  }

  // The first page is there: the page opens over the list, holding it.
  _show(asked) {
    const { opened } = asked;
    this._askEnded(asked);
    this._draw(opened);
    const open = () => this._put(opened);
    if (!this.core.articleGestures?.openLocalPage?.(open, () => this.localPage())) open();
  }

  _put(opened) {
    this._shown = opened;
    opened.page.show();
    this._listenKeys();
    // The App Bar moves with the page from its first frame on.
    flushSync(() => this._changed());
  }

  _changed() {
    const { core } = this;
    core._refreshScreenContext?.();
    core.pageHold?.changed();
  }

  // ---- PTT behind the page ----

  // Go on reading an unread end. PTT must be on the list.
  readOn() {
    const opened = this._shown;
    if (opened) this._settled(opened, () => (opened.next || opened.reading).readOn());
  }

  // Pull-to-refresh and the toolbar's 重整: an unread end is read on from the last
  // row, from wherever PTT stands; a text read whole, or changed since, is asked for
  // again. Returns whether the page took it.
  refresh() {
    const opened = this._shown;
    if (!opened || this._leaving) return false;
    this._settled(opened, () => {
      const now = opened.next || opened.reading;
      const again = now.complete || now.state.stopped === 'changed';
      const go = again ? () => this._askAgain(opened) : () => now.pull();
      if (now.atHome || (!again && this._showsOwnScreen(opened))) return go();
      if (!again && !now.state.stopped) return; // being read
      this.goHome(({ ok }) => {
        if (this._shown !== opened) return;
        if (ok) go();
        else this.core.view.flashListHint?.(endLineText({ stopped: 'silent' }), HINT_MS, HINT_ERROR);
      });
    });
    return true;
  }

  _askAgain(opened) {
    opened.sentence = null;
    opened.played = false;
    opened.next = this._read(opened);
    opened.next.readOn();
  }

  // `run` at PTT's next settled screen, now if it is one, while `opened` still shows.
  _settled(opened, run) {
    this.core.buf.whenSettled(() => {
      if (this._shown === opened) run();
    });
  }

  _showsOwnScreen(opened) {
    return this._reads(this._screen(), opened).kind !== 'unknown';
  }

  // Bring PTT to the list the page was asked from: done({ ok }). On it already, no
  // key goes out; out of the text's own screens, the one key each waits for; from
  // anywhere else, the route to the list's address.
  goHome(done, opened = this._shown || this._heldFor) {
    const { core } = this;
    core.buf.whenSettled(() => {
      const now = opened.next || opened.reading;
      const route = () => {
        const kept = this._shown === opened;
        const end = ({ ok }) => {
          // The route has let the list go.
          if (kept && this._shown === opened) this._hold(opened);
          done({ ok: !!ok });
        };
        if (!core.aidNavigation?.startBring(articleListAddress(opened.board), end)) done({ ok: false });
      };
      if (now.atHome) return done({ ok: true });
      // While a refresh waits for PTT, the list on screen is the one before its answer.
      if (!now.busy && !this._showsOwnScreen(opened)) return route();
      now.giveWay(({ on }) => {
        if (on === 'left') return done({ ok: true });
        // An open the reader waits for ends with the silence, no second wait after it.
        if (this.givingWay && now.state.stopped === 'silent') return done({ ok: false });
        route();
      });
    });
  }

  // Another page is about to open from this one: PTT leaves the text first, so that
  // the keys of that open are not the pager's. done(ok). The list is that open's to
  // hold from then on; what was read stays, and reads on once the page shows again.
  // Until PTT is out the open shows as under way: a Back gives it up and the page
  // stays, and another open takes its place, `done` of the first never called.
  giveWay(done) {
    const opened = this._shown;
    if (!opened || this._leaving === 'list') return false;
    opened.page.stopPlay();
    this._endWait();
    this._leavingFor = done;
    if (this._leaving) {
      this._showWait();
      return true;
    }
    this._leaving = 'jump';
    this.goHome(({ ok }) => {
      const go = this._leavingFor;
      this._endWait();
      if (this._leaving === 'jump') this._leaving = null;
      if (ok && go) this.core.listSession.beginExternalNavigation();
      this._changed();
      if (go) go(ok);
      else if (ok && this._shown === opened) this.readOn();
    });
    if (this._leaving) this._showWait();
    return true;
  }

  _showWait() {
    const { core } = this;
    core.holdBusy?.(true);
    this._offBack = core.registerSheetDismiss?.(() => this._endWait()) || (() => {});
    this._changed();
  }

  // The open PTT leaves the text for has begun, or is given up.
  _endWait() {
    this._leavingFor = null;
    if (!this._offBack) return;
    this._offBack();
    this._offBack = null;
    this.core.holdBusy?.(false);
  }

  // An article opened by its code from this page, the reader's tap or, `link`, a link
  // handed to the app. On the phone the page stays under it as a live layer; the
  // route back to it is its board's list. Returns whether it is under way.
  openAid(aid, board, { link = false } = {}) {
    return this.leaveFor(({ from, ended }) => this.core.aidNavigation.startExternal(aid, board, ended, { link, from }), { link });
  }

  // The same for a code whose board the reader looks up at PTT's own board prompt
  // (aid_navigation.preparePicked): onReady(token), once that prompt can be opened.
  pickBoard(aid, onReady) {
    return this.leaveFor(page => this.core.aidNavigation.preparePicked(aid, onReady, page));
  }

  // Another page opens from this one, by `start({ from: { left, origin }, ended })`:
  // the page as captured for the stack (`capture`), the route back to it, and what is
  // told how it ended. Returns whether PTT leaves the text for it.
  leaveFor(start, { link = false, capture = () => this.core.navigationStack?.captureLocal() } = {}) {
    const { core } = this;
    const opened = this._shown;
    return !!opened && this.giveWay(ok => {
      if (this._shown !== opened) return;
      const from = {
        left: capture() || null,
        origin: { kind: 'board', board: opened.board, aid: null, lineIndex: null, label: `${opened.board} 看板`, list: null }
      };
      if (ok && start({ from, ended: result => this._jumpEnded(opened, result, link) })) return;
      core.navigationStack?.dropPending();
      this._hold(opened);
      core.view.flashListHint?.(link ? i18n('deepLink_notOpened') : endLineText({ stopped: 'silent' }), HINT_MS, HINT_ERROR);
    });
  }

  // On a desktop the article takes the page's place, or its board's list, where a
  // link handed to the app found none. A jump that ended otherwise leaves the page
  // shown: PTT is brought back to its list.
  _jumpEnded(opened, result, link) {
    // The stack shows the page's layer and brings PTT back under it.
    if (result.stayed) return;
    this.core.buf.whenSettled(() => {
      if (this._shown !== opened || this.core.navigationStack?.handingOff) return;
      if (result.ok || (link && result.landed)) return this.cover();
      if (!this.holding) this._hold(opened);
      this.goHome(({ ok }) => ok && this.readOn());
    });
  }

  // The page opened from this one covers it: its live layer keeps it.
  cover() {
    const opened = this._shown;
    if (!opened) return;
    this._drop(opened);
    opened.page.release();
  }

  // PTT presents the list under `opened`, which a Back shows again: the list is held
  // from this turn, before it reads ahead.
  restPresented(opened = this._shown) {
    if (opened) this._hold(opened);
  }

  _hold(opened) {
    this._heldFor = opened;
    this.core.listSession.pageHold(this);
  }

  // `opened` takes over from its live layer. An unread end reads on by itself.
  showAgain(opened) {
    if (!this.holding) this._hold(opened);
    this._put(opened);
    this._draw(opened);
    this.readOn();
  }

  // ---- Leaving ----

  // Leave the page, or the open of it: Back, ←, Esc, q, a swipe right.
  dismiss() {
    const { core } = this;
    if (core.articleGestures?.leaveLocalPage?.()) return true;
    if (this._asking) {
      const { owner } = this._asked;
      this._leaving = 'list';
      owner.abandon();
      owner.whenAbandonSettled(({ on }) => this._backOnList(on === 'left'));
      return true;
    }
    const opened = this._shown;
    if (!opened) return false;
    this._leaving = 'list';
    this.left();
    this.whenHome(({ on }) => {
      if (on === 'elsewhere') return this.goHome(({ ok }) => this._backOnList(ok), opened);
      this._backOnList(on === 'left');
    }, opened);
    return true;
  }

  // The way back to the list for a Back PTT did not follow (Handoff `bring`), as
  // AidNavigation.startBring: the list is presented once PTT is there.
  bringList(opened = this._shown || this._heldFor || this._asked?.opened) {
    return (_address, onEnd) => {
      this.goHome(result => {
        onEnd(result);
        if (result.ok && this.holding) this.core.listSession.pageRelease();
      }, opened);
      return true;
    };
  }

  // The page is gone from the screen; the list under it is held until PTT is there.
  left() {
    const opened = this._shown;
    if (!opened) return;
    this._heldFor = opened;
    this._drop(opened);
    opened.page.release();
  }

  // done({ on: 'left' }) once PTT is out of the text, at once when it is; 'elsewhere'
  // when it shows a screen that is neither the text's nor the list; 'failed' when
  // nothing is known of its screen.
  whenHome(done, opened = this._shown || this._heldFor) {
    const now = opened.next || opened.reading;
    const leave = () =>
      now.giveWay(({ on }) => done({ on: on !== 'left' && now.state.stopped === 'unexpected' ? 'elsewhere' : on }));
    // A frame of an animation half drawn is no screen to judge.
    if (opened.played) this.core.buf.whenSettled(leave);
    else leave();
  }

  _backOnList(ok) {
    this._leaving = null;
    if (ok) this.core.listSession.pageRelease();
    else recordFor(this.core).releaseExternal({
      failed: { reason: `${this.doc.words.screen}沒有回應`, message: i18n(this.doc.words.failed) }
    });
    this._changed();
  }

  _drop(opened) {
    this._endWait();
    this._shown = null;
    opened.page.hide();
    this.core.view.setListLoading?.(false, LOADING_OWNER);
    this._listenKeys();
    this._changed();
  }

  // The connection closed (App.onClose). A page kept over it is its layer's by now.
  reset() {
    const asked = this._asked;
    this._leaving = null;
    this._endWait();
    if (asked) {
      this._askEnded(asked);
      asked.owner.settle('failed');
    }
    this.cover();
    this._heldFor = null;
    this._listenKeys();
  }

  // ---- Keys ----

  _listenKeys() {
    const wanted = !!this._shown || this._asking;
    if (wanted === !!this._onKey) return;
    if (this._onKey) {
      window.removeEventListener('keydown', this._onKey, true);
      this._onKey = null;
      return;
    }
    this._onKey = event => takePageKey(this.core.view, event, e => {
      if (!this.takeKey(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    });
    window.addEventListener('keydown', this._onKey, true);
  }

  // Whether keys and typed text are the page's: it shows, or the reader can leave the
  // open of it, and no sheet or dialog is over it.
  ownsInput() {
    return (!!this._shown || this._asking) && !this.core.modalShown && !this.core.articleGestures?.holdsInput?.();
  }

  refuseText(_text, what) {
    if (!this.ownsInput()) return false;
    const { screen } = this.doc.words;
    this._refuse(what === 'paste' ? unsupportedPasteHint(screen) : unsupportedTextHint(screen));
    return true;
  }

  _refuse(text) {
    this.core.view.flashListHint?.(text, HINT_MS, HINT_ERROR);
  }

  // Whether the page shown scrolls by the reading key `e`: the toolbar offers the
  // entry that sends it (mobile_toolbar.js).
  scrollsBy(e) {
    return !!this._shown && !this.playing && !!readingPageScroll(e);
  }

  // A key for the page: none reaches PTT but what is typed on its own screen
  // (screen_copy.js#takeScreenKey). Returns whether the page took it.
  takeKey(e, synthetic) {
    const { core } = this;
    if (!this.ownsInput()) return false;
    if (!synthetic && keyEventPredatesModalClose(e.timeStamp, core.anyModalClosedAt)) return false;
    if (e.metaKey || (!synthetic && isBrowserClipboardEvent(e))) return false;
    if (!this._shown) {
      const plain = !e.ctrlKey && !e.altKey;
      if (plain && ['ArrowLeft', 'Escape', 'q'].includes(e.key)) this.dismiss();
      else if (!synthetic && !isKeyForPage(e)) return false;
      else core.view.flashListHint?.(this.busyHint, 3000);
      return true;
    }
    if (this.playing) {
      const opened = this._shown;
      return takeScreenKey(core, e, synthetic, {
        ended: () => !this._playsOn(opened), anyKey: () => this._anyKey(), leave: () => this.dismiss(),
        refuse: text => this._refuse(text), failed: i18n(this.doc.words.failed)
      });
    }
    const does = readingPageKey(core, this._shown.page, e);
    if (does === 'browser') return false;
    if (does === 'leave') this.dismiss();
    if (does) return true;
    if (!synthetic && !isKeyForPage(e)) return false;
    this._refuse(UNSUPPORTED_KEY_HINT);
    return true;
  }
}
