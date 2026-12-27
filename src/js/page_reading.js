// Reading a text of several pages in PTT's pager into one held page that the app
// keeps by itself: the loop only, nothing of the DOM, the command queue or a session
// (#546). Its pages are joined by the rule articles use (pager_join.js).
//
// PTT is an injected port:
//   screen()     PTT's screen now: pagerScreen(buf) plus rowTexts, every row as text
//   home()       whether PTT stands on the page the text was asked from, cleanly
//   send(step, { done, fail })   send step.keys ({ keys, name, expect }) and judge
//                PTT's answers with step.expect(facts): done(facts) on a truthy one;
//                fail('miss') when PTT answered something else, fail('timeout'), or
//                fail('flushed') when the step was dropped unanswered
//   changed(reading)   after every change of what the page shows
//
// The reading is what a page over a list answers input_page's screen pages with
// (`over`, `holding`), so easy reading reads nothing of PTT's screens meanwhile.
//
// Only one key is ever in flight. There is no timer or time limit here: the port says
// when PTT is silent (in the app, command_queue over ptt_line). Space and → are never
// sent to the pager, and PageDown never at 100%: at the end PTT leaves on the first two
// and gives no answer at all to the third (pmore.c#pmore_cmd_space, #pmore_cmd_pgdn).
import { rowToText } from './comment_parse';
import { joinPage } from './pager_join';
import { KEY_LEFT, PRESS_ANY_KEY_RE } from './page_route';
import { parseVmsgText } from './push_screen';
import { isMoviePromptRow, statusSignature } from './string_util';

const KEY_PAGE_DOWN = '\x1b[6~';
// A vmsg banner's float (include/vtuikit.h VMSG_MSG_FLOAT).
const BANNER_FLOAT = '[按任意鍵繼續]';
const NOTHING = Object.freeze({ rows: [], endLine: null, sig: null, size: null });

const lastRowOf = facts => facts.rowTexts[facts.rowTexts.length - 1] || '';

/**
 * What PTT's settled screen is to a reading page, and the key it waits for.
 *
 * @returns {{ kind: string, key: string|null, text?: string }} kind:
 *   'page' (status row under 100%), 'end' (at 100%), 'question' (play the movie?),
 *   'notice' (a sentence of PTT's that waits for a key; in `text`), 'pause'
 *   (press any key), 'unknown' (anything else, or a half-drawn screen).
 */
export function readScreen(facts) {
  if (!facts.complete) return { kind: 'unknown', key: null };
  const last = lastRowOf(facts);
  if (isMoviePromptRow(last)) return { kind: 'question', key: 'n' };
  if (facts.status) {
    return facts.status.pagePercent >= 100
      ? { kind: 'end', key: KEY_LEFT }
      : { kind: 'page', key: KEY_PAGE_DOWN };
  }
  const text = last.trimEnd().endsWith(BANNER_FLOAT) ? parseVmsgText(last) : null;
  if (text != null) return { kind: 'notice', key: ' ', text };
  if (PRESS_ANY_KEY_RE.test(last)) return { kind: 'pause', key: ' ' };
  return { kind: 'unknown', key: null };
}

const signatureOf = facts =>
  facts.status ? statusSignature(facts.status) : lastRowOf(facts);

const sizeOf = facts => ({ rows: facts.rowTexts.length, cols: facts.rows[0].length });

const textOf = row => (row ? rowToText(row).replace(/\s+$/, '') : '');

export class PageReading {
  /**
   * @param {object} port see the head of this file
   * @param {object} [options]
   * @param {{ rows, endLine, sig, size }} [options.held] what an earlier reading of
   *   the same text holds, to read on from
   * @param {string} [options.askKeys] the keys that ask PTT for the text
   */
  constructor(port, { held = null, askKeys = 'R' } = {}) {
    this._port = port;
    this._askKeys = askKeys;
    const { rows, endLine, sig, size } = held || NOTHING;
    this._state = { rows, endLine, sig, size, phase: 'idle', stopped: null };
    this._complete = false;
    this._busy = false; // a key is in flight, or its answer is being handled
    this._away = false; // PTT was given the text to read and not seen home since
    this._yielded = false; // giveWay(): no further page until pull() or readOn()
    this._waiting = []; // giveWay() callbacks
    this._verifying = false; // asked again: the first page must match the rows held
    this._fresh = null; // a reading from the top that has not passed the rows held
    this._healedAt = null; // the line last asked for with `:N`
  }

  get state() { return { ...this._state }; }
  get complete() { return this._complete; }
  get atHome() { return !this._busy && this._port.home(); }
  // The text is read over a list (input_page.listScreenPageHolding).
  get over() { return 'list'; }
  // Whether PTT's screens may be this text's. It ends once PTT is home: what PTT
  // shows after that (an article opened over the page) is not the reading's.
  get holding() { return this._away && !this.atHome; }

  // PTT's answer to askKeys, sent by the caller.
  opened(facts) {
    const { kind } = readScreen(facts);
    if (!this._busy) {
      this._state.phase = 'reading';
      this._take(facts);
    }
    return kind;
  }

  // Read no further and see PTT home: done({ on: 'left' | 'failed' }).
  giveWay(done) {
    this._yielded = true;
    this._waiting.push(done);
    if (this._busy) return;
    if (this._port.home()) return this._arrive();
    const facts = this._port.screen();
    const { kind, key } = readScreen(facts);
    if (kind === 'unknown') return this._stop('unexpected');
    if (kind === 'question') return this._send(key, 'question', facts);
    // The pager is left with ←, whatever it would be sent to read on.
    this._leave(facts, kind === 'page' || kind === 'end' ? KEY_LEFT : key);
  }

  // Ask for the text again from the rest page and go on after the rows held.
  readOn() {
    if (this._busy || this._complete || !this._port.home()) return;
    this._resume();
    this._fresh = null;
    this._verifying = this._state.rows.length > 0;
    this._state.phase = 'reading';
    this._busy = true;
    this._port.changed(this);
    this._send(this._askKeys, 'ask', this._port.screen());
  }

  // Go on after a stop, from the screen PTT shows now.
  pull() {
    if (this._busy) return;
    if (this._port.home()) return this._complete ? this._arrive() : this.readOn();
    const { stopped, rows, endLine, sig } = this._state;
    this._resume();
    this._state.phase = 'reading';
    const facts = this._port.screen();
    // PTT was silent after PageDown and still shows the last page read. Its answer
    // may be on the way, and a second PageDown would go one page past it: ask for
    // the line where the rows held end, where that answer starts too.
    if (stopped === 'silent' && !this._complete && rows.length && endLine != null &&
        readScreen(facts).kind === 'page' && signatureOf(facts) === sig) {
      this._busy = true;
      this._away = true;
      this._port.changed(this);
      return this._seek(facts, endLine);
    }
    this._take(facts);
  }

  _resume() {
    this._yielded = false;
    this._healedAt = null;
    this._state.stopped = null;
  }

  // A screen of PTT's own that is to be read: the answer to a key, or what it shows.
  _take(facts) {
    this._busy = true;
    this._away = true;
    const { kind, key } = readScreen(facts);
    if (kind === 'unknown') return this._stop('unexpected');
    if (kind === 'question') return this._send(key, 'question', facts);
    if (kind === 'notice' || kind === 'pause') {
      // Nothing to read where something was read before: the text is gone.
      if (this._state.rows.length) this._state.stopped = 'changed';
      return this._leave(facts, key);
    }
    if (this._verifying && !this._yielded) return this._verify(facts, kind);
    if (this._verifying) return this._leave(facts);
    this._join(facts, kind);
  }

  // The first page of a text asked for again against the rows held. Rows shown are
  // replaced by a refresh alone, so a text that cannot be compared counts as changed.
  _verify(facts, kind) {
    const { rows, endLine, size } = this._state;
    const now = sizeOf(facts);
    // Another width wraps elsewhere: nothing to compare row for row.
    if (size.cols !== now.cols) return this._changed(facts);
    const sameSize = size.rows === now.rows;
    const height = sameSize ? facts.rows.length : Math.min(rows.length, facts.rows.length);
    for (let i = 0; i < height; ++i) {
      if (textOf(rows[i]) !== textOf(facts.rows[i])) return this._changed(facts);
    }
    this._verifying = false;
    if (!sameSize || endLine == null) {
      this._fresh = NOTHING;
      return this._join(facts, kind);
    }
    if (kind === 'end') {
      const shorter = rows.length > facts.rows.length || facts.status.rowIndexEnd < endLine;
      return shorter ? this._changed(facts) : this._join(facts, kind);
    }
    this._seek(facts, endLine);
  }

  _join(facts, kind) {
    const read = this._fresh || this._state;
    const joined = joinPage(read, facts, { healing: read.endLine != null && this._healedAt === read.endLine });
    // 'rebuild' over rows already read is another text's first page.
    const lost = joined.branch === 'gap' || joined.branch === 'seekBack';
    if (lost) {
      if (this._yielded) return this._leave(facts);
      if (read.endLine == null || this._healedAt === read.endLine) return this._stop('unexpected');
      return this._seek(facts, read.endLine);
    }
    if (joined.branch === 'skip' || (joined.branch === 'rebuild' && read.rows.length)) {
      return this._stop('unexpected');
    }
    const next = { rows: joined.rows, endLine: joined.endLine, sig: joined.sig, size: sizeOf(facts) };
    const atEnd = kind === 'end';
    if (this._fresh) {
      const held = this._state.endLine;
      const passed = held == null || next.endLine > held || (atEnd && next.endLine >= held);
      if (!passed) {
        this._fresh = next;
        if (atEnd) return this._changed(facts);
      } else {
        this._fresh = null;
        Object.assign(this._state, next);
      }
    } else {
      Object.assign(this._state, next);
    }
    if (atEnd) this._complete = true;
    this._port.changed(this);
    // Decided after changed(): its listener may have called giveWay().
    if (atEnd || this._yielded) return this._leave(facts);
    this._send(KEY_PAGE_DOWN, 'next', facts);
  }

  _seek(facts, line) {
    this._healedAt = line;
    this._send(`:${line}\r`, 'seek', facts);
  }

  _changed(facts) {
    this._verifying = false;
    this._fresh = null;
    this._state.stopped = 'changed';
    this._leave(facts);
  }

  _leave(facts, key = KEY_LEFT) {
    this._state.phase = 'leaving';
    this._busy = true;
    this._port.changed(this);
    this._send(key, 'leave', facts);
  }

  _send(keys, name, on, resent = false) {
    this._busy = true;
    this._away = true;
    const from = signatureOf(on);
    const asking = name === 'ask';
    const seeking = name === 'seek';
    this._port.send(
      {
        keys,
        name: `page-reading-${name}`,
        expect: facts =>
          (!asking && this._port.home()) ||
          (facts.complete && signatureOf(facts) !== from &&
            // After `:N` a status row without line numbers cannot be checked: wait.
            !(seeking && facts.status && facts.status.rowsUnknown))
      },
      {
        done: facts => (this._port.home() ? this._arrive() : this._take(facts)),
        fail: reason => this._fail(reason, { keys, from, resent })
      }
    );
  }

  _fail(reason, { keys, from, resent }) {
    if (reason === 'timeout') return this._stop('silent');
    // Dropped unanswered (the connection went): nothing to say, pull() goes on.
    if (reason !== 'miss') return this._stop(null);
    const facts = this._port.screen();
    const samePage = keys === KEY_PAGE_DOWN && !!facts.status && facts.complete && signatureOf(facts) === from;
    if (!samePage) return this._stop('unexpected');
    if (this._yielded) return this._leave(facts);
    if (resent) return this._stop('unexpected');
    this._send(keys, 'next', facts, true);
  }

  _arrive() {
    this._away = false;
    this._state.phase = this._complete ? 'done' : 'idle';
    this._finish('left');
  }

  _stop(stopped) {
    this._state.phase = 'idle';
    this._state.stopped = stopped;
    this._finish('failed');
  }

  _finish(on) {
    this._busy = false;
    const waiting = this._waiting.splice(0);
    this._port.changed(this);
    waiting.forEach(done => done({ on }));
  }
}
