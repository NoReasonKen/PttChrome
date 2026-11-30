// The key premises the offline e2e specs rely on (tests/e2e/helpers/key_premises.js)
// still hold against the real key handling. When a feature gives one of these
// keys a role, this goes red locally instead of only in the PR's CI: change the
// premise in the helper, and the specs follow.
import { ListSession } from "../../src/js/list_session";
import { EasyReading, articleReadingKey, articleLeftoverKey, articleWouldRefuse } from "../../src/js/easy_reading";
import { UNSUPPORTED_KEY_HINT } from "../../src/js/unsupported_hint";
import premises from "../e2e/helpers/key_premises.js";

const { LIST_REFUSED_KEYS, ARTICLE_NATIVE_KEY } = premises;

// A Playwright key name ("Alt+t", "Control+p", "z") as the keydown event it makes.
const keyEvent = (name) => {
  const parts = name.split("+");
  const key = parts.pop();
  const mods = new Set(parts);
  return {
    key,
    code: key.length === 1 ? "Key" + key.toUpperCase() : key,
    ctrlKey: mods.has("Control"),
    altKey: mods.has("Alt"),
    shiftKey: mods.has("Shift"),
    metaKey: mods.has("Meta"),
    repeat: false,
    defaultPrevented: false,
    preventDefault() {},
  };
};

function activeList() {
  const hints = [];
  const sent = [];
  const view = {
    hideCursor() {},
    showCursor() {},
    resetListAccumulation() {},
    setListLoading() {},
    flashListHint: (msg) => hints.push(msg),
    blacklist: new Set(),
    titleBlacklist: [],
  };
  const termBuf = {
    rows: 24,
    cols: 80,
    listLines: [],
    listLineNums: [],
    lineChangeds: new Array(24).fill(false),
    changed: false,
    getRowText: () => "",
    isUnicolor: () => false,
    cur_x: 0,
    cur_y: 0,
    addEventListener() {},
    notify() {},
  };
  const enqueued = [];
  const queue = {
    idle: true,
    inFlightKind: null,
    flush() {},
    flushPending() {},
    flushPendingKind() {},
    hasKind: () => false,
    enqueue: (cmd) => enqueued.push(cmd),
    onSettle() {},
  };
  // The core offers the writing page, as the app's does (Ctrl+P posts).
  const core = { conn: { send: (d) => sent.push(d) }, openCompose: () => true };
  const s = new ListSession(core, view, termBuf, queue);
  s.state = "active";
  s._boardName = "C_Chat";
  return { s, hints, sent, enqueued };
}

describe("LIST_REFUSED_KEYS: the article list refuses them", () => {
  test("the premise names keys", () => {
    expect(LIST_REFUSED_KEYS.length).toBeGreaterThan(0);
  });

  for (const name of LIST_REFUSED_KEYS) {
    test(`${name}: told, nothing sent`, () => {
      const { s, hints, sent, enqueued } = activeList();
      s.onKeyDown(keyEvent(name));
      expect(hints).toEqual([UNSUPPORTED_KEY_HINT]);
      expect(sent).toEqual([]);
      expect(enqueued).toEqual([]);
    });
  }
});

describe("ARTICLE_NATIVE_KEY: an open article hands it to PTT", () => {
  test("a single printable character", () => {
    expect(ARTICLE_NATIVE_KEY).toHaveLength(1);
  });

  test("no reading key; with the writing page declining, the native route", () => {
    const e = keyEvent(ARTICLE_NATIVE_KEY);
    expect(articleReadingKey(e)).toBeFalsy();
    expect(articleLeftoverKey(e)).toBe("native");
    expect(articleWouldRefuse(e, {})).toBe(false);

    const hints = [];
    const core = { openCompose: vi.fn(() => false), helpMenu: { phase: "idle" } };
    const er = Object.create(EasyReading.prototype);
    er._core = core;
    // An article is open in easy reading (what openReplyCompose gates on).
    er._enabled = true;
    er.startedEasyReading = true;
    er._functionMode = false;
    er._view = { flashListHint: (msg) => hints.push(msg) };
    er.enterNativeRoute = vi.fn();
    er._leftoverKey(e);
    expect(core.openCompose).toHaveBeenCalledWith("reply");
    expect(er.enterNativeRoute).toHaveBeenCalledWith(ARTICLE_NATIVE_KEY);
    expect(hints).toEqual([]);
  });
});
