// The headline page's controller (頭條頁, #597, docs/home-dashboard.md "Headline page"): the
// list of headlines, the sections the reader expanded, and what goes on with the request
// for a newer list. The page (components/HeadlinePage) draws its state, twice when a live
// copy of the main view is up, so nothing the reader does is kept there.
//
// It asks the service on two occasions only: the reader comes to the tab by a switch and a
// newer round has finished since the stored list was fetched, or they refresh. Nothing else
// changes the page (CONCEPTS.md, "A page changes only when the reader refreshes").
import { finishedRound, parseHeadlines } from './headlines_data';

export const HEADLINES_URL = 'https://ptt-headlines.ptt-headlines-worker.workers.dev/api/headlines';
export const HEADLINES_KEY = 'pttchrome.headlines.v1';
export const SLOW_MS = 1500;
export const GIVE_UP_MS = 4500;

// The boards of a reader who has not chosen any.
export const DEFAULT_BOARDS = ['Gossiping', 'C_Chat', 'Stock', 'NBA', 'Baseball'];

export class Headlines {
  // boards()      the names of the boards shown, in the reader's order
  // notify(kind)  what to tell the reader beside a list, where the page itself does not:
  //               'updating' and 'slow' while a refresh runs, then 'done', or 'failed',
  //               which also follows a switch whose request brought nothing newer
  // pictures      the cards' pictures (headline_pictures.js)
  constructor({
    fetch = (...args) => window.fetch(...args), storage = window.localStorage,
    boards = () => DEFAULT_BOARDS, notify = () => {}, pictures = null
  } = {}) {
    this._fetch = fetch;
    this._storage = storage;
    this._boards = boards;
    this._notify = notify;
    this.pictures = pictures;
    this._listeners = new Set();
    // The newest list there is, { at: when the device asked for it, list }, or null;
    // undefined until read from the device.
    this._kept = undefined;
    this._request = null;
    this._state = {
      // What the page shows, or null.
      list: null,
      // When the page put it up, by the device's clock: the ages of its articles count
      // from here, and stay as they are while it is up.
      shownAt: null,
      boards: boards(),
      // Board names in lower case. Kept for the session, whatever lists come.
      expanded: new Set(),
      loading: false,
      slow: false,
      // The last request failed; `list` is then an older one.
      failed: false,
      // The reader's setting for image previews.
      showPictures: true
    };
  }

  get state() {
    return this._state;
  }

  onChange(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _set(patch) {
    this._state = { ...this._state, ...patch };
    this._listeners.forEach(fn => fn(this._state));
  }

  // ---- The main view's tab (main_view.js) ----

  // The reader comes to the page: by a 'switch' of tabs, or the main view is 'shown' again
  // with it, as after an article opened from it.
  entered(how) {
    if (this._request) return;
    const { list, failed } = this._state;
    if (how !== 'switch' && (list || failed)) return;
    const kept = this._load();
    if (kept && this._isNewest(kept)) {
      if (list !== kept.list || failed) this._set({ list: kept.list, shownAt: Date.now(), failed: false });
    } else {
      this._ask({ list: null });
    }
  }

  // Always asks. The page keeps its list meanwhile.
  refresh() {
    if (!this._request) this._ask({});
    return true;
  }

  // ---- The page ----

  expand(board) {
    this._set({ expanded: new Set(this._state.expanded).add(board.toLowerCase()) });
  }

  collapse(board) {
    const expanded = new Set(this._state.expanded);
    expanded.delete(board.toLowerCase());
    this._set({ expanded });
  }

  // The reader changed which boards show.
  boardsChanged() {
    this._set({ boards: this._boards() });
  }

  showPictures(showPictures) {
    if (showPictures !== this._state.showPictures) this._set({ showPictures });
  }

  // ---- The list ----

  // Both times are the device's own, so a wrong clock only moves the moment a round counts
  // as finished. A clock set to another round asks once.
  _isNewest({ at }) {
    return finishedRound(at) === finishedRound(Date.now());
  }

  _load() {
    if (this._kept === undefined) {
      this._kept = null;
      try {
        const stored = JSON.parse(this._storage.getItem(HEADLINES_KEY));
        const list = parseHeadlines(stored);
        if (list && Number.isFinite(stored.at)) this._kept = { at: stored.at, list };
      } catch {
        // None, or not readable: the service has it.
      }
    }
    return this._kept;
  }

  _keep(at, list) {
    this._kept = { at, list };
    try {
      this._storage.setItem(HEADLINES_KEY, JSON.stringify({ at, boards: list.boards }));
    } catch {
      // The page has it for this session.
    }
  }

  async _ask(patch) {
    const at = Date.now();
    const request = new AbortController();
    this._request = request;
    this._load();
    this._set({ ...patch, loading: true, slow: false, failed: false });
    const refreshes = !!this._state.list;
    if (refreshes) this._notify('updating');
    const slow = setTimeout(() => {
      this._set({ slow: true });
      if (refreshes) this._notify('slow');
    }, SLOW_MS);
    // Also ends the wait for a body that never comes.
    let giveUp;
    const limit = new Promise(resolve => (giveUp = setTimeout(() => resolve(null), GIVE_UP_MS)));
    const list = await Promise.race([this._answer(request.signal), limit]);
    clearTimeout(slow);
    clearTimeout(giveUp);
    request.abort();
    this._request = null;
    if (list) {
      this._keep(at, list);
      this.pictures?.retry();
    }
    const shown = this._kept?.list || null;
    this._set({ loading: false, slow: false, failed: !list, list: shown, shownAt: Date.now() });
    if (!list && shown) this._notify('failed');
    else if (refreshes) this._notify('done');
  }

  // The list the service answers with, or null.
  async _answer(signal) {
    try {
      const response = await this._fetch(HEADLINES_URL, {
        signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer'
      });
      return response.ok ? parseHeadlines(await response.json()) : null;
    } catch {
      return null;
    }
  }
}
