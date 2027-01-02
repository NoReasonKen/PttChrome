// The boards the headline page shows, in the reader's order (管理頭條看板, #600;
// docs/home-dashboard.md "Which boards the page shows"). Kept on this device only.
import { BOARD_RE } from './aid_codec';
import { DEFAULT_BOARDS } from './headlines';

export const HEADLINE_BOARDS_KEY = 'pttchrome.headlineBoards.v1';

// The board names among `names`, each once: PTT's names ignore case.
function distinctBoards(names) {
  const seen = new Set();
  return names.filter(name => {
    if (typeof name !== 'string' || !BOARD_RE.test(name) || seen.has(name.toLowerCase())) return false;
    seen.add(name.toLowerCase());
    return true;
  });
}

export class HeadlineBoards {
  constructor({ storage = window.localStorage, changed = () => {} } = {}) {
    this._storage = storage;
    this._changed = changed;
    this._names = this._read() || DEFAULT_BOARDS;
  }

  get names() {
    return this._names;
  }

  // `change`: names => names. Stored at once; the first one makes the list the reader's.
  // False when nothing changed.
  change(change) {
    const next = distinctBoards(change(this._names));
    if (JSON.stringify(next) === JSON.stringify(this._names)) return false;
    this._names = next;
    try {
      this._storage.setItem(HEADLINE_BOARDS_KEY, JSON.stringify(next));
    } catch {
      // No storage: the list holds until the app is closed.
    }
    this._changed();
    return true;
  }

  // The stored list, or null when the reader never changed it or it cannot be read.
  _read() {
    try {
      const stored = JSON.parse(this._storage.getItem(HEADLINE_BOARDS_KEY));
      return Array.isArray(stored) ? distinctBoards(stored) : null;
    } catch {
      return null;
    }
  }
}

const keysOf = names => new Set(names.map(name => name.toLowerCase()));

// The sections of the setting. `names`: the reader's list; `newest`: the newest list of
// headlines, or null. The service fetches a fixed set of boards, all in every list, and
// names those it once fetched: such a board cannot be shown, so it
// is in the third section whether chosen or not. A chosen board the service says nothing of
// stays in the first.
export function settingSections(names, newest) {
  const set = (newest?.boards || []).map(({ board }) => board);
  const retired = (newest?.retired || []).map(({ board }) => board);
  const gone = keysOf(retired);
  const chosen = keysOf(names);
  return {
    shown: names.filter(name => !gone.has(name.toLowerCase())),
    hidden: set.filter(name => !chosen.has(name.toLowerCase())),
    retired
  };
}

// The reader's list `names` once its boards on screen, `shown`, became `next`. A board that
// is not on screen keeps its place: boards that move change places around it, one hidden
// leaves the others where they are, and new ones come at the end.
export function arranged(names, shown, next) {
  const onScreen = keysOf(shown);
  const left = keysOf(next);
  const rest = [...next];
  return names
    .filter(name => !onScreen.has(name.toLowerCase()) || left.has(name.toLowerCase()))
    .map(name => (onScreen.has(name.toLowerCase()) ? rest.shift() : name))
    .concat(rest);
}
