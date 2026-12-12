// A tap on an article row of a board's list or its search results opens the
// tapped article where PTT lists it now (#362): PageRoute.locate finds the row
// by its identity, confirms it, then sends Enter. PTT renumbers its lists
// while the reader looks at them (a push-count search renumbers its results
// within seconds), so the shown number is only where locate starts looking.
// A row PTT no longer lists, or one locate cannot tell apart, opens nothing:
// the list stays as the reader sees it, with a notice.
// real-input: tests/e2e/offline/mobile_list_held_rows.offline.spec.js
import { ListSession, openLocateTarget } from "../../src/js/list_session";
import { LIST_HEADER_ROWS } from "../../src/js/list_window";
import { LIST_TITLE_COL_START } from "../../src/js/comment_parse";
import { rowIdentity } from "../../src/js/row_identity";
import { i18n, setupI18n } from "../../src/js/i18n";
import { BUG_TAG } from "../../src/js/bug_event";
import { MAIL_LIST_KEY, GEM_LIST_KEY_PREFIX, USER_LIST_KEY } from "../../src/js/screen_titles";

beforeAll(() => setupI18n());

// A list row as PTT paints it (bbs.c#readdoent's columns).
const rowText = (num, author, title, date = "11/20") =>
  `${String(num).padStart(7)} +  ${date.padStart(5)} ${author.padEnd(13)}□ ${title}`;
const rowOf = (text) => text.split("").map((c) => ({ ch: c, isLeadByte: false }));

describe("openLocateTarget", () => {
  const text = rowText(118, "dave", "[Talk] Dave post 1185");

  test("a row of the full list: found by its identity from its number in PTT's list", () => {
    expect(openLocateTarget({ boardKey: "Gossiping", selectMode: false, text, shownNum: 118, offset: 0 })).toEqual({
      board: "Gossiping",
      list: "full",
      row: rowIdentity(text),
      lastNum: 118
    });
  });

  test("a search result: in the results, PTT's number is the shown one less the held list's offset", () => {
    // The last page read in showed PTT's numbers four above the list's.
    expect(openLocateTarget({ boardKey: "Gossiping", selectMode: true, text, shownNum: 118, offset: -4 })).toMatchObject({
      list: "results",
      lastNum: 122
    });
  });

  test("under the legacy caption, the results' title tells them from the full list", () => {
    const at = (titleRow) => openLocateTarget({ boardKey: "Test", selectMode: false, titleRow, text, shownNum: 2, offset: 0 }).list;
    expect(at("【板主：test】系列《Test》")).toBe("results");
    expect(at("【板主：test】看板《Test》")).toBe("full");
    expect(at(undefined)).toBe("full");
  });

  test("PTT's number never goes below the first row", () => {
    expect(openLocateTarget({ boardKey: "Test", selectMode: false, text, shownNum: 3, offset: 9 }).lastNum).toBe(1);
  });

  test("no target for a list that is no board's article list, or a row that shows no article", () => {
    for (const boardKey of [MAIL_LIST_KEY, USER_LIST_KEY, GEM_LIST_KEY_PREFIX + " Test", null])
      expect(openLocateTarget({ boardKey, selectMode: false, text, shownNum: 118, offset: 0 })).toBe(null);
    expect(openLocateTarget({ boardKey: "Test", selectMode: false, text: "    118 -        -           □ (本文已被刪除) [dave]", shownNum: 118, offset: 0 })).toBe(null);
    expect(openLocateTarget({ boardKey: "Test", selectMode: false, text, shownNum: null, offset: 0 })).toBe(null);
  });
});

function makeSession({ boardName = "Test", selectMode = true, offset = 0, route = true } = {}) {
  const enqueued = [];
  const hints = [];
  const bugs = [];
  const located = [];
  const adopted = [];
  const dropped = [];
  const core = {
    conn: { isConnected: true, send() {} },
    debugRecorder: { log: (tag, info) => tag === BUG_TAG && bugs.push(info) },
    articleGestures: { captureListLayer() {}, dropPendingLayer: () => dropped.push(true) }
  };
  if (route)
    core.pageRoute = {
      locate: (target, onEnd) => {
        located.push({ target, onEnd });
        return true;
      }
    };
  const view = {
    hideCursor() {},
    showCursor() {},
    resetListAccumulation() {},
    flashListHint: (m, ms, level) => hints.push({ m, level }),
    setListLoading() {},
    adoptListRowContext: (ctx) => adopted.push(ctx),
    listNumberOffset: () => offset,
    blacklist: new Set(),
    titleBlacklist: [],
    mouseListClickStart: "title"
  };
  const listLines = [];
  const listLineNums = [];
  for (let i = 0; i < 6; ++i) {
    const num = 115 + i;
    listLines.push(rowOf(rowText(num, "dave", `[Talk] Dave post ${1170 + 5 * i}`)));
    listLineNums.push(num);
  }
  const termBuf = {
    rows: 24,
    cols: 80,
    useMouseBrowsing: true,
    listLines,
    listLineNums,
    lineChangeds: new Array(24).fill(false),
    changed: false,
    getRowText: () => "",
    isUnicolor: () => false,
    cur_x: 0,
    cur_y: 0,
    addEventListener() {},
    notify() {}
  };
  const queue = {
    idle: true,
    inFlightKind: null,
    flush() {},
    flushPending() {},
    flushPendingKind() {},
    flushOwner() {},
    hasKind: () => false,
    enqueue: (cmd) => enqueued.push(cmd),
    onSettle() {}
  };
  const s = new ListSession(core, view, termBuf, queue);
  s.state = "active";
  s._renderMode = "buffer";
  s._boardName = boardName;
  s._selectMode = selectMode;
  s._edgeUp = true;
  s._edgeDown = true;
  s._selectedNum = 115;
  s._topNum = 115;
  return { s, enqueued, hints, bugs, located, adopted, dropped };
}

// The body row of result `num` (115 is the first).
const tap = (s, num) => s.onMouseClick(LIST_HEADER_ROWS + (num - 115), LIST_TITLE_COL_START + 5);

describe("ListSession: a tap on an article row opens it through PageRoute.locate", () => {
  test("the tapped row is located, then Enter opens it: no number jump of the list's own", () => {
    const { s, enqueued, located } = makeSession({ offset: -4 });
    tap(s, 118);
    expect(enqueued).toEqual([]);
    expect(located).toHaveLength(1);
    const { target } = located[0];
    expect(target).toMatchObject({ board: "Test", list: "results", lastNum: 122 });
    expect(target.row).toEqual(rowIdentity(rowText(118, "dave", "[Talk] Dave post 1185")));
    expect(target.act).toMatchObject({ keys: "\r", kind: "open-enter" });
    expect(target.act.expect({ kind: "article" })).toBe(true);
    expect(target.act.expect({ kind: "clean-list" })).toBe(false);
    expect(s.state).toBe("opening");
    expect(s._renderMode).toBe("frozen");
  });

  test("arrived: the article read is the tapped row's, and the list keeps the shown number", () => {
    const { s, located, adopted, hints } = makeSession({ offset: -4 });
    tap(s, 118);
    located[0].onEnd({ arrived: true, num: 122, pinned: false, acted: true });
    expect(adopted).toHaveLength(1);
    expect(adopted[0]).toMatchObject({ title: "[Talk] Dave post 1185" });
    expect(s._openedNum).toBe(118);
    expect(s._selectedNum).toBe(118);
    expect(hints).toEqual([]);
  });

  test("a run a newer open superseded speaks for its own open only", () => {
    const { s, located, hints, dropped } = makeSession();
    tap(s, 118);
    // The first open ends (a held failure, a refresh) while its run is still
    // going; the next tap's locate then supersedes it.
    s.state = "active";
    s._renderMode = "buffer";
    tap(s, 119);
    expect(located).toHaveLength(2);
    located[0].onEnd({ arrived: false, reason: "superseded", stoppedAt: "verify" });
    expect(s.state).toBe("opening");
    expect(s._renderMode).toBe("frozen");
    expect(dropped).toEqual([]);
    expect(hints).toEqual([]);
  });

  test("gone: nothing opens, the list stays with its selection, and says the article is no longer listed", () => {
    const { s, located, hints, bugs, dropped, enqueued } = makeSession();
    tap(s, 118);
    located[0].onEnd({ arrived: false, reason: "gone", stoppedAt: "scan" });
    expect(s.state).toBe("active");
    expect(s._renderMode).toBe("buffer");
    expect(s._selectedNum).toBe(118);
    expect(s._serverNum).toBe(null);
    expect(dropped).toHaveLength(1);
    expect(enqueued).toEqual([]);
    expect(i18n("stack_articleGone")).toBeTruthy();
    expect(hints).toEqual([{ m: i18n("stack_articleGone"), level: undefined }]);
    expect(bugs).toEqual([]);
  });

  test("twin articles PTT's page cannot tell apart: nothing opens, the list stays, the reader is told why, and no bug is logged", () => {
    const { s, located, hints, bugs, enqueued } = makeSession();
    tap(s, 118);
    located[0].onEnd({ arrived: false, reason: "ambiguous", stoppedAt: "jump" });
    expect(s.state).toBe("active");
    expect(s._selectedNum).toBe(118);
    expect(enqueued).toEqual([]);
    expect(i18n("list_articleTwins")).toBeTruthy();
    expect(hints.map((h) => h.m)).toEqual([i18n("list_articleTwins")]);
    expect(bugs).toEqual([]);
  });

  test("the tapped row's context in the list the reader saw goes with the target, the rows around it in list order", () => {
    const { s, located } = makeSession();
    tap(s, 118);
    const { around } = located[0].target;
    const key = (num, i) => rowIdentity(rowText(num, "dave", `[Talk] Dave post ${1170 + 5 * i}`)).key;
    expect(around).toEqual({ keys: [0, 1, 2, 3, 4, 5].map((i) => key(115 + i, i)), at: 3 });
  });

  test.each(["unexpected", "refused"])(
    "%s: nothing opens, the list stays, the reader is told the article could not be found, and a bug is logged",
    (reason) => {
      const { s, located, hints, bugs, enqueued } = makeSession();
      tap(s, 118);
      located[0].onEnd({ arrived: false, reason, stoppedAt: "jump" });
      expect(s.state).toBe("active");
      expect(s._selectedNum).toBe(118);
      expect(enqueued).toEqual([]);
      expect(i18n("list_articleNotLocated")).toBeTruthy();
      expect(hints.map((h) => h.m)).toEqual([i18n("list_articleNotLocated")]);
      expect(bugs).toEqual([{ source: "articleList", reason: "openNotLocated", locate: reason, stoppedAt: "jump" }]);
    }
  );

  test.each(["superseded", "disconnected"])("%s: the list stays, with no notice of its own", (reason) => {
    const { s, located, hints } = makeSession();
    tap(s, 118);
    located[0].onEnd({ arrived: false, reason, stoppedAt: "jump" });
    expect(s.state).toBe("active");
    expect(s._selectedNum).toBe(118);
    expect(hints).toEqual([]);
  });

  test.each([
    ["PTT stopped answering", "jump"],
    ["an Enter PTT did not answer with the article", "act"]
  ])("%s: the open failed, and the list waits for a refresh", (_, stoppedAt) => {
    const { s, located, hints } = makeSession();
    tap(s, 118);
    located[0].onEnd({ arrived: false, reason: "timeout", stoppedAt });
    expect(s.state).not.toBe("opening");
    expect(s.failed()).toBe(true);
    expect(hints.map((h) => h.m).join("")).toContain("開啟文章失敗");
  });

  test("a run that ends after the list moved on changes nothing", () => {
    const { s, located, hints } = makeSession();
    tap(s, 118);
    s.state = "idle";
    located[0].onEnd({ arrived: false, reason: "gone", stoppedAt: "scan" });
    expect(s.state).toBe("idle");
    expect(hints).toEqual([]);
  });

  test("the mailbox and lists without a page route still open by number", () => {
    for (const opts of [{ boardName: MAIL_LIST_KEY, selectMode: false }, { route: false }]) {
      const { s, enqueued, located } = makeSession(opts);
      tap(s, 118);
      expect(located).toEqual([]);
      expect(enqueued.map((c) => c.kind)).toEqual(["open-jump"]);
    }
  });
});

describe("ListSession.readsListRows while the tapped row is located", () => {
  // PTT's pages answering locate's jumps and scans read no row into the list
  // shown: its rows stay as the reader sees them.
  test.each(["locate-verify", "locate-jump", "locate-scan", "locate-confirm", "open-enter"])("%s reads no rows", (kind) => {
    const { s } = makeSession();
    s._queue.inFlightKind = kind;
    expect(s.readsListRows()).toBe(null);
  });
});
