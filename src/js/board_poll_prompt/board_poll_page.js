// DORMANT (#416, docs/board-poll-prompt.md): nothing outside
// src/js/board_poll_prompt/ imports this module, and the app declines PTT's
// poll question on its own instead (board_note_skip.js). Turning it on needs
// the wiring in ./wiring.diff and the unfinished work the doc lists.
//
// PTT's poll question on entering a board, as an easy-reading prompt (#416).
//
// Entering a board whose moderators run a poll, PTT asks after the board's
// notes (board_poll.js has the facts). The board entry skip
// (board_note_skip.js) hands that question to this prompt instead of waiting
// on it: the new board's page shows the polls and PTT's three choices, 投票,
// 不要再問 and 晚點再說 (one 投票 per poll when there are several), in place of
// the loading state. Nothing is answered for the reader. Back, system Back, a
// swipe right, ←, Esc and q mean 晚點再說, as PTT's own [N] default.
//
// A choice is sent only once PTT is seen still asking the same question
// (CONCEPTS.md, "Every action assumes PTT has moved"); otherwise nothing is
// sent, the prompt stays with a hint and a bug is logged, and a second try
// shows PTT's own screen. 不要再問 and 晚點再說 send PTT's key and go on to
// the article list: the prompt stays until PTT draws it, then the list takes
// the page at once, the board list it was entered from below it (Back shows
// it). 投票 sends PTT's key and presents the vote's screens on the page of
// PTT's own screen (PollVote, screen_page.js), the prompt held under it until
// the article list comes back.
//
// 進板畫面 (`b`, board_notes.js) is followed by the same question
// (bbs.c#b_notes): the board entry screen's page hands it to this prompt over
// the article list (askOverList), which it gives back when PTT draws the list
// again, as the board entry screen would (screen_page.js LIST_UNDER).
//
// The prompt holds PTT's frames while it runs (term_view draws none of them),
// takes the keys first and keeps the wire: it is listed with the pages of
// PTT's own screen (input_page.js) and answers as they do (holding, active,
// busy, pageShown, appBar, ownsInput, takeKey, refuseText).
import { i18n } from '../i18n';
import { HINT_ERROR } from '../status_hint';
import { reportBug } from '../bug_event';
import { OverListPage } from '../over_list_page';
import { ScreenPage, STEP_BUDGET, screenFacts, screenPageKeyBytes } from '../screen_page';
import { boardNoteDecision } from '../board_note_skip';
import { pollQuestion } from '../board_poll';
import {
  pollAnswerKeys, pollVoteDecision, samePoll, voteBanner, votablePolls, voteScreen, commentKeys,
  KEY_ANY, KEY_LEFT, ANSWER_NO, ANSWER_YES, COMMENT_ROWS, KEY_SEND_COMMENT
} from './poll_vote';
import { u2b } from '../string_util';
import { keyEventPredatesModalClose } from '../modal_key_gate';
import { isBrowserClipboardEvent } from '../term_keyboard';
import { UNSUPPORTED_KEY_HINT, unsupportedPasteHint, unsupportedTextHint } from '../unsupported_hint';

const SOURCE = 'boardPoll';
// The terminal's class while it is the loading page under the prompt.
const UNDER_CLASS = 'boardPollUnder';
const HINT_MS = 3000;
// The keys meaning 晚點再說: the leave keys, and PTT's own [N] and Enter.
const LATER_KEYS = ['ArrowLeft', 'Escape', 'q', 'Enter', 'n', 'N'];
const SCREEN_NAME = '投票';

// PTT has left the board entry for a page (the article list, or a board list
// or the menu it was refused for).
function landed(facts) {
  return boardNoteDecision(facts).action === 'landed';
}

export class BoardPoll {
  constructor(core) {
    this.core = core;
    // idle → waiting (the new page still slides in) → shown → answering → idle
    //                                                    ↘ voting (PollVote) → idle
    this.phase = 'idle';
    this.question = null;
    this._entry = null;
    this._offBack = null;
    this._shell = null;
    this._root = null;
    this._moved = false;
    // Over the article list (`b`): what gives the held list back.
    this._held = null;
  }

  // term_view holds PTT's frames, and the list does not take them, until
  // PTT draws the article list; while voting the vote's page does.
  get holding() {
    return this.phase === 'waiting' || this.phase === 'shown' || this.phase === 'answering';
  }

  // PTT's screens are the prompt's (easy_reading._navActive).
  get active() {
    return this.holding;
  }

  // The wire is the prompt's (serializedOpHint); while voting, the vote's.
  get busy() {
    return this.holding;
  }

  get busyHint() {
    return i18n('boardPoll_busy');
  }

  get pageShown() {
    return this.phase === 'shown' || this.phase === 'answering';
  }

  appBar() {
    if (!this.pageShown) return null;
    return { kind: 'other', title: i18n('boardPoll_title'), subtitle: '', time: '', byline: '' };
  }

  _hint(text, level) {
    this.core.view?.flashListHint?.(text, HINT_MS, level);
  }

  _log(name, info) {
    this.core.debugRecorder?.log('boardPoll.' + name, info || {});
  }

  // The board entry skip saw PTT ask `question`. Returns whether the prompt
  // took it; when not, PTT's own screen shows.
  ask(question) {
    const core = this.core;
    if (this.phase !== 'idle' || !question) return false;
    this.question = question;
    this._moved = false;
    this.phase = 'waiting';
    this._log('ask', { polls: question.polls.length });
    this._offBack = core.registerSheetDismiss ? core.registerSheetDismiss(() => this._systemBack()) : null;
    core.setModalOpen?.(SOURCE, true);
    // The new board's page slides in, loading, over the board list: the prompt
    // takes its place once it is there.
    const entry = core.articleGestures?.entry;
    if (entry && entry.loading && entry.whenArrived) {
      this._entry = entry;
      entry.whenArrived(() => this._present(false));
    } else this._present(true);
    return true;
  }

  // The board entry screen (`b`) was followed by `question`: the prompt shows
  // over the article list, held under it; `held.back(outcome)` gives the list
  // back once PTT draws it, `held.drop()` when the connection closed. Returns
  // whether the prompt took it.
  askOverList(question, held, slide) {
    const core = this.core;
    if (this.phase !== 'idle' || !question || !held) return false;
    this.question = question;
    this._moved = false;
    this._held = held;
    this.phase = 'waiting';
    this._log('askOverList', { polls: question.polls.length });
    this._offBack = core.registerSheetDismiss ? core.registerSheetDismiss(() => this._systemBack()) : null;
    core.setModalOpen?.(SOURCE, true);
    this._present(slide);
    if (this.phase === 'shown') return true;
    // No page to show it on: the board entry screen's page keeps it.
    return false;
  }

  // PTT shows the article list again: the board's, entered (landed) or held
  // under the prompt (`b`).
  _landed(facts) {
    if (this._held) return !!this.core.listSession?.showsHeldList?.();
    return landed(facts || screenFacts(this.core.buf));
  }

  _present(slide) {
    if (this.phase !== 'waiting') return;
    const core = this.core;
    const entry = this._entry;
    this._entry = null;
    this.phase = 'shown';
    if (!this._openPage(slide)) {
      // No page to show it on: PTT's own question shows.
      const held = this._held;
      this._release();
      if (held) return;
      core.view?.navigationEnded?.();
      core._refreshScreenContext?.();
      return;
    }
    // PTT's answer to the entry is the prompt.
    entry?.answered();
    core._refreshScreenContext?.();
  }

  // ---- The page ----

  _openPage(slide) {
    const core = this.core;
    const shell = new OverListPage(core.view, {
      marker: 'board-poll',
      className: 'screenPage boardPollPage',
      label: i18n('boardPoll_title'),
      onKey: (e) => this._key(e),
      canSwipe: () => this.phase === 'shown',
      onSwipeLeave: () => this.choose('later'),
      // The new board's page: nothing of PTT's screen shows beside it.
      wide: true
    });
    const root = document.createElement('div');
    root.className = 'main boardPollScreen';
    root.setAttribute('data-stack-layer', SOURCE);
    shell.el.appendChild(root);
    this._shell = shell;
    this._root = root;
    this._fill();
    if (!shell.open(null, { slide })) {
      this._shell = null;
      this._root = null;
      return false;
    }
    this._holdLoading(true);
    return true;
  }

  // The new board's page under the prompt is still loading: PTT draws its
  // article list only after the answer, so the terminal shows none of PTT's
  // screens there (a swipe on the prompt uncovers it, and the vote's page
  // leaves over it). Over the article list (`b`) the held list stays.
  _holdLoading(on) {
    const main = this.core.view?.mainDisplay;
    if (main && !this._held) main.classList.toggle(UNDER_CLASS, on);
  }

  _fill() {
    const root = this._root;
    const q = this.question;
    const el = (tag, cls, text) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text != null) n.textContent = text;
      return n;
    };
    const button = (cls, text, choice, num) => {
      const b = el('button', 'boardPollChoice ' + cls, text);
      b.type = 'button';
      b.setAttribute('data-poll-choice', choice);
      if (num != null) b.setAttribute('data-poll-num', String(num));
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this.choose(choice, num);
      });
      return b;
    };
    root.textContent = '';
    root.appendChild(el('h2', 'boardPollHeading', i18n('boardPoll_heading')));
    const votable = new Set(votablePolls(q).map((p) => p.num));
    const list = el('ol', 'boardPollList');
    for (const p of q.polls) {
      const item = el('li', 'boardPollItem');
      item.setAttribute('data-poll-num', String(p.num));
      const text = el('div', 'boardPollTitle');
      text.appendChild(el('span', 'boardPollTitleText', p.title));
      if (p.status) text.appendChild(el('span', 'boardPollStatus', i18n(p.status === 'voted' ? 'boardPoll_voted' : 'boardPoll_skipped')));
      item.appendChild(text);
      if (q.multi && votable.has(p.num)) item.appendChild(button('boardPollVote', i18n('boardPoll_vote'), 'vote', p.num));
      list.appendChild(item);
    }
    root.appendChild(list);
    root.appendChild(el('p', 'boardPollQuestion', i18n(q.multi ? 'boardPoll_questionMany' : 'boardPoll_questionOne')));
    const actions = el('div', 'boardPollActions');
    if (!q.multi) actions.appendChild(button('boardPollVote', i18n('boardPoll_vote'), 'vote', null));
    actions.appendChild(button('boardPollSkip', i18n('boardPoll_skip'), 'skip', null));
    actions.appendChild(button('boardPollLater', i18n('boardPoll_later'), 'later', null));
    root.appendChild(actions);
  }

  _setDisabled(disabled) {
    if (!this._root) return;
    for (const b of this._root.querySelectorAll('button')) b.disabled = disabled;
  }

  _closePage() {
    const shell = this._shell;
    this._shell = null;
    this._root = null;
    if (!shell) return;
    this._holdLoading(false);
    shell.close(false);
  }

  // ---- Choices ----

  // The reader chose 'vote' (in poll `num` when there are several), 'skip'
  // or 'later'. Returns whether the prompt took it.
  choose(choice, num) {
    if (this.phase === 'answering' || this.phase === 'waiting') {
      this._hint(this.busyHint);
      return true;
    }
    if (this.phase !== 'shown') return false;
    const facts = screenFacts(this.core.buf);
    if (!samePoll(pollQuestion(facts), this.question)) return this._pttMoved(choice, facts);
    const keys = pollAnswerKeys(choice, this.question, num == null ? undefined : num);
    if (keys == null) return false;
    this._log('choose', { choice, num: num == null ? null : num });
    if (choice === 'vote') return this._vote(keys);
    this._answer(keys);
    return true;
  }

  // PTT no longer asks the question shown: nothing is sent. A list PTT drew
  // by then is shown; otherwise the prompt stays with the hint, and a second
  // try shows PTT's own screen.
  _pttMoved(choice, facts) {
    const isList = this._landed(facts);
    reportBug(this.core, SOURCE, 'questionMoved', { choice, landed: isList, again: this._moved });
    if (isList || this._moved) {
      this._end(i18n('boardPoll_moved'), HINT_ERROR);
      return true;
    }
    this._moved = true;
    this._hint(i18n('boardPoll_moved'), HINT_ERROR);
    return true;
  }

  // 不要再問 or 晚點再說: PTT's key, then its article list.
  _answer(keys) {
    const core = this.core;
    this.phase = 'answering';
    this._setDisabled(true);
    core._refreshScreenContext?.();
    let done = false;
    const fail = (reason) => {
      if (done) return;
      done = true;
      this._answerFailed(reason);
    };
    const step = {
      keys,
      kind: 'board-poll',
      ...STEP_BUDGET,
      expect: (snapshot, facts) => (this._landed(facts) ? { landed: true } : false),
      onDone: () => {
        if (done) return;
        done = true;
        if (this.phase === 'answering') this._end(null);
      },
      onFail: (reason) => fail(reason),
      onFlushed: () => fail('flushed')
    };
    if (!this._held) core.commandQueue.enqueue(step);
    else if (!core.listSession?.continueUserQuery?.(step)) fail('unsent');
  }

  // No article list came in time. When PTT drew it after all, it shows;
  // otherwise the prompt stays with the hint.
  _answerFailed(reason) {
    if (this.phase !== 'answering') return;
    if (this._landed()) return this._end(null);
    reportBug(this.core, SOURCE, 'answerFailed', { reason });
    this.phase = 'shown';
    this._setDisabled(false);
    this.core._refreshScreenContext?.();
    this._hint(i18n('boardPoll_failed'), HINT_ERROR);
  }

  // 投票: the vote's screens show on their own page over the prompt.
  _vote(keys) {
    const core = this.core;
    const vote = core.pollVote;
    if (!vote) return false;
    this.phase = 'voting';
    this._setDisabled(true);
    // The vote's page owns the keys and the Back from here.
    core.setModalOpen?.(SOURCE, false, { transient: true });
    if (vote.start(keys, !!this._held)) return true;
    this.phase = 'shown';
    core.setModalOpen?.(SOURCE, true);
    this._setDisabled(false);
    return true;
  }

  // PTT shows the article list again after a vote (PollVote's takeBack).
  voteEnded() {
    if (this.phase === 'voting') this._end(null);
  }

  // PTT left the question: the prompt goes at once, what PTT shows takes
  // the page.
  _end(text, level) {
    if (this.phase === 'idle') return;
    const core = this.core;
    const held = this._held;
    this._closePage();
    this._release();
    if (held) held.back('done');
    else {
      core.view?.navigationEnded?.();
      core._refreshScreenContext?.();
    }
    if (text) this._hint(text, level);
  }

  _release() {
    const core = this.core;
    this.phase = 'idle';
    this.question = null;
    this._entry = null;
    this._moved = false;
    this._held = null;
    if (this._offBack) this._offBack();
    this._offBack = null;
    core.setModalOpen?.(SOURCE, false);
  }

  // The system Back: 晚點再說 while the prompt shows; meanwhile PTT is
  // mid-answer.
  _systemBack() {
    if (this.phase === 'shown') this.choose('later');
    else if (this.holding) this._hint(this.busyHint);
  }

  // The connection closed (App.onClose).
  reset() {
    if (this.phase === 'idle') return;
    const core = this.core;
    const held = this._held;
    this._closePage();
    this._release();
    if (held) return void held.drop();
    core.view?.navigationEnded?.();
    core._refreshScreenContext?.();
  }

  // ---- Keys ----

  _key(e) {
    if (!this.takeKey(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  ownsInput() {
    if (!this.pageShown || !this._shell) return false;
    return !(this.core._openModals && this.core._openModals.size > 1);
  }

  _refuse(text) {
    this.core.view?.flashListHint?.(text, 4000, HINT_ERROR);
  }

  refuseText(text, what) {
    if (!this.ownsInput()) return false;
    this._refuse(what === 'paste' ? unsupportedPasteHint(SCREEN_NAME) : unsupportedTextHint(SCREEN_NAME));
    return true;
  }

  // PTT's own keys for the question: y (one poll) or a poll's number (several)
  // votes, s skips, and n, Enter and the leave keys are 晚點再說.
  takeKey(e, synthetic) {
    if (!this.ownsInput()) return false;
    if (!synthetic && keyEventPredatesModalClose(e.timeStamp, this.core.anyModalClosedAt)) return false;
    if (e.metaKey || (!synthetic && isBrowserClipboardEvent(e))) return false;
    if (!e.ctrlKey && !e.altKey) {
      const key = e.key;
      if (LATER_KEYS.includes(key)) return this.choose('later');
      if (key === 's' || key === 'S') return this.choose('skip');
      if (!this.question.multi && (key === 'y' || key === 'Y')) return this.choose('vote');
      const num = /^[1-9]$/.test(key) ? Number(key) : null;
      if (num != null && pollAnswerKeys('vote', this.question, num) != null) return this.choose('vote', num);
    }
    if (screenPageKeyBytes(e) == null && !synthetic) return false;
    this._refuse(UNSUPPORTED_KEY_HINT);
    return true;
  }
}

// ---- The vote ----

// What a vote holds underneath: the poll prompt, and the new board's article
// list PTT draws when the vote ends, which the list session takes as it
// takes any board entered (it was never left).
export const ENTRY_UNDER = Object.freeze({
  begin: () => null,
  send: (core, step) => {
    core.commandQueue.enqueue(step);
    return true;
  },
  continue: (core, step) => {
    core.commandQueue.enqueue(step);
    return true;
  },
  back: (core) => landed(screenFacts(core.buf)),
  entryBack: true,
  lost: () => false,
  takeBack: (core, end) => {
    end();
    core.boardPoll?.voteEnded();
  },
  drop: () => {},
  hold: () => {},
  pageClass: ''
});

// The same over the article list (`b`, askOverList): the list session sends
// the keys while it is let go of, and PTT drawing it again ends the vote.
export const LIST_POLL_UNDER = Object.freeze({
  ...ENTRY_UNDER,
  send: (core, step) => !!core.listSession?.continueUserQuery?.(step),
  continue: (core, step) => !!core.listSession?.continueUserQuery?.(step),
  back: (core) => !!core.listSession?.showsHeldList?.()
});

// The vote's kind of page of PTT's own screen (screen_page.js): its text in
// PTT's pager, the ballot, the comment question, the result. The reader pages
// and answers with PTT's own keys on it; leaving cancels the vote until the
// ballot is cast. A banner instead of a vote (already voted, closed, not
// eligible) is not shown: its key goes out and its message is the hint over
// the article list.
export const POLL_VOTE = Object.freeze({
  source: 'pollVote',
  marker: 'poll-vote',
  wide: true,
  // Back from the notice before the poll's text: any key, ←, three empty
  // codes and the vmsg that ends the vote.
  maxRounds: 8,
  record: null,
  step: 'poll-vote',
  keys: null,
  words: Object.freeze({
    title: 'pollVote_title', unavailable: 'pollVote_unavailable', failed: 'pollVote_failed',
    busy: 'pollVote_busy', wait: 'pollVote_wait', screen: SCREEN_NAME
  }),
  under: ENTRY_UNDER,
  // Only from the poll prompt, which hands the vote over.
  available: (core) => !!core.boardPoll && core.boardPoll.phase === 'voting',
  subtitle: () => '',
  entryMessage(facts) {
    const message = voteBanner(facts);
    return message == null ? null : { key: KEY_ANY, hint: message };
  },
  decide: pollVoteDecision
});

export const POLL_VOTE_OVER_LIST = Object.freeze({ ...POLL_VOTE, under: LIST_POLL_UNDER });

// The vote's page. On PTT's comment question (the ballot is chosen and is
// cast whatever the answer) it shows the comment page instead of PTT's screen:
// the question, a text box of three lines, 送出意見 and 不留意見. Back there
// opens a pop-up saying the vote can no longer be cancelled, with 確定返回
// (no comment: the vote is cast and the article list comes) and 回去留言
// (back to the text box). 送出意見 answers y, types the comment into PTT's
// editor and sends it (Ctrl-X, then y to PTT's send question); each key only
// after PTT showed the screen it is for. The vote's result is the hint over
// the article list.
export class PollVote extends ScreenPage {
  constructor(core) {
    super(core, POLL_VOTE);
    this._form = null;
    this._text = null;
    this._dialog = null;
    // The comment being sent: its keys, and whether they are typed already.
    this._comment = null;
    this._commentTyped = false;
  }

  // The vote PTT was asked for with `keys`, over the article list when the
  // prompt was (`b`).
  start(keys, overList) {
    if (this.phase === 'idle') this.kind = overList ? POLL_VOTE_OVER_LIST : POLL_VOTE;
    return super.start(keys);
  }

  _settled() {
    super._settled();
    this._syncForm();
  }

  // The comment page shows while PTT asks the comment question.
  _syncForm() {
    const want = this.phase === 'shown' && !!this._shell && voteScreen(screenFacts(this.core.buf)) === 'comment';
    if (want && !this._form) this._openForm();
    else if (!want && this._form) this._closeForm();
  }

  _openForm() {
    const el = (tag, cls, text) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text != null) n.textContent = text;
      return n;
    };
    const button = (cls, text, choice, onClick) => {
      const b = el('button', 'boardPollChoice ' + cls, text);
      b.type = 'button';
      b.setAttribute('data-comment-choice', choice);
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
      });
      return b;
    };
    const form = el('div', 'main boardPollScreen pollCommentForm');
    form.setAttribute('data-stack-layer', 'pollComment');
    form.appendChild(el('h2', 'boardPollHeading', i18n('pollComment_title')));
    form.appendChild(el('p', 'boardPollQuestion', i18n('pollComment_question')));
    form.appendChild(el('p', 'pollCommentNote', i18n('pollComment_note')));
    // Its long press opens the browser's editing menu (preview_targets.js).
    const text = el('textarea', 'pollCommentText nativeMenuField');
    text.rows = COMMENT_ROWS;
    text.setAttribute('aria-label', i18n('pollComment_title'));
    form.appendChild(text);
    const actions = el('div', 'boardPollActions');
    actions.appendChild(button('boardPollVote', i18n('pollComment_send'), 'send', () => this._answerComment(text.value)));
    actions.appendChild(button('boardPollLater', i18n('pollComment_none'), 'none', () => this._answerComment('')));
    form.appendChild(actions);
    const dialog = el('div', 'pollCommentDialog');
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-label', i18n('pollComment_backTitle'));
    dialog.hidden = true;
    const box = el('div', 'pollCommentDialogBox');
    box.appendChild(el('h3', 'pollCommentDialogTitle', i18n('pollComment_backTitle')));
    box.appendChild(el('p', 'pollCommentDialogText', i18n('pollComment_backText')));
    const choices = el('div', 'boardPollActions');
    choices.appendChild(button('boardPollLater', i18n('pollComment_leave'), 'leave', () => this._answerComment('')));
    choices.appendChild(button('boardPollVote', i18n('pollComment_stay'), 'stay', () => this._closeDialog()));
    box.appendChild(choices);
    dialog.appendChild(box);
    form.appendChild(dialog);
    this._shell.el.appendChild(form);
    this._form = form;
    this._text = text;
    this._dialog = dialog;
  }

  _closeForm() {
    // The soft keyboard goes with the text box.
    this._text?.blur();
    this._form?.remove();
    this._form = this._text = this._dialog = null;
  }

  _dialogOpen() {
    return !!(this._dialog && !this._dialog.hidden);
  }

  _openDialog() {
    this._dialog.hidden = false;
    this._text?.blur();
  }

  _closeDialog() {
    if (this._dialog) this._dialog.hidden = true;
  }

  _closePage(slide) {
    this._text?.blur();
    this._form = this._text = this._dialog = null;
    super._closePage(slide);
  }

  _release() {
    this._comment = null;
    this._commentTyped = false;
    super._release();
  }

  // Back on the comment page opens the pop-up; Back over the pop-up closes it.
  dismiss() {
    if (this._form && this.phase === 'shown') {
      if (this._dialogOpen()) this._closeDialog();
      else this._openDialog();
      return true;
    }
    return super.dismiss();
  }

  // The reader's answer to the comment question: `text`, or none. Sent only
  // while PTT still asks it.
  _answerComment(text) {
    if (this.phase !== 'shown' || !this._form) return;
    if (voteScreen(screenFacts(this.core.buf)) !== 'comment') {
      reportBug(this.core, 'pollVote', 'commentMoved', {});
      this._hint(i18n('pollVote_failed'), HINT_ERROR);
      return;
    }
    const comment = commentKeys(text);
    if (comment && comment.rows > COMMENT_ROWS) {
      this._hint(i18n('pollComment_tooLong'), HINT_ERROR);
      return;
    }
    this._comment = comment ? u2b(comment.keys) : null;
    this._commentTyped = false;
    this.phase = 'leaving';
    this._closePage(true);
    this.core._refreshScreenContext?.();
    this._leaveStep({ key: comment ? ANSWER_YES : ANSWER_NO, shape: 'input' }, 1);
  }

  // A comment on its way: PTT's editor takes its text and Ctrl-X once, then
  // the send question y.
  _decision() {
    const d = super._decision();
    if (this.phase !== 'leaving' || this._comment == null) return d;
    const screen = voteScreen(screenFacts(this.core.buf));
    if (screen === 'commentEditor' && !this._commentTyped)
      return { action: 'skip', key: this._comment + KEY_SEND_COMMENT, shape: 'input', typed: true };
    if (screen === 'commentConfirm' && this._commentTyped) return { action: 'skip', key: ANSWER_YES, shape: 'input' };
    return d;
  }

  _leaveStep(d, round) {
    if (d.typed) this._commentTyped = true;
    super._leaveStep(d, round);
  }

  // A tap on the poll's text goes on to the ballot: ← ends PTT's pager, and
  // the ballot follows it (poll.c#poll_svc_vote_one).
  _tap() {
    const screen = this.ownsInput() && this.phase === 'shown' && !this._form ? voteScreen(screenFacts(this.core.buf)) : null;
    // The poll's text and the notice before it: a tap goes on (PTT's ← and
    // any key), the page stays.
    const key = screen === 'pager' ? KEY_LEFT : screen === 'notice' ? KEY_ANY : null;
    if (key) {
      const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
      if (sel && !sel.isCollapsed && String(sel).length) return;
      if (!this.core.sendMachineBytes?.(key)) this._refuse(this._failed());
      return;
    }
    super._tap();
  }

  // The comment page's text box keeps its own keys; Esc and ← off it are Back.
  takeKey(e, synthetic) {
    if (!this._form || !this.ownsInput()) return super.takeKey(e, synthetic);
    if (!synthetic && keyEventPredatesModalClose(e.timeStamp, this.core.anyModalClosedAt)) return false;
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
    if (plain && e.key === 'Escape') {
      this.dismiss();
      return true;
    }
    if (!synthetic && e.target === this._text) return false;
    if (plain && e.key === 'ArrowLeft') {
      this.dismiss();
      return true;
    }
    if (!synthetic) return false;
    this._refuse(UNSUPPORTED_KEY_HINT);
    return true;
  }
}
