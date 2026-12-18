// A list's refresh key sequence (src/js/list_refresh.js): a board list
// reloaded in place, and 即時熱門看板 (which refuses that, #411) left for
// 分類看板 and entered again from its row there. A small PTT answers each
// send the way pttbbs does (board.c#board_enter_group, board_cmd_search_keyword).
import { listRefreshSteps, locateHotBoardsRow, refreshParkTarget } from "../../src/js/list_refresh";
import { reachStep, stepStop } from "../../src/js/serialized_step";
import { classifyBoardListScreen } from "../../src/js/board_list_parse";

const LEFT = "\x1b[D";
const pad7 = (n) => String(n).padStart(7, " ");
const ROOT_ROWS = [
  "市民廣場     報告站長 PTT咬我",
  "臺灣大學     臺大, 臺大, 臺大            bmAlpha",
  "政治大學     政大, 政大, 政大            bmBravo",
  "青蘋果樹     校園, 班板, 社團            bmCee",
  "活動中心     社團, 聚會, 團體",
  "    --> 即時熱門看板 <--",
];
const HOT_LINK = 6;
const HOTKEYS = "[←][q]回上層 [→][r]閱\讀 [↑↓]選擇 [PgUp][PgDn]翻頁 [c]新文章 [/]搜尋 [h]求助";
const HEADER = "   編號   看  板       類別   中   文   敘   述               人氣 板   主";
const FOOT_CLASS = "  選擇看板    (m)加入/移出最愛 (s)進入已知板名 (v/V)已讀/未讀 ";
const ROOT_FOOT = " 分類看板  (m)加入最愛 (v)已讀/未讀 (t)標記 (y)只列最愛     (←)回上層 (h)說明";

// 分類看板's root and 即時熱門看板 (20 boards), each with PTT's cursor.
// `hot: false` makes the list a class's 看板列表, which takes `/`.
function pttbbs({ root = [...ROOT_ROWS], rootCursor = HOT_LINK, hotCursor = 9, note = 0, hot = true } = {}) {
  const ptt = { screen: "hot", root, rootCursor, hotCursor, note, sent: [] };
  const hotFrame = () => {
    const rowTexts = ["【看板列表】 批踢踢實業坊", HOTKEYS, HEADER];
    for (let i = 1; i <= 20; ++i) {
      const row = pad7(i) + "  " + ("Hot" + i).padEnd(13, " ") + "綜合  ｜閒聊｜ 測試看板";
      rowTexts.push(i === ptt.hotCursor ? ">" + row.slice(1) : row);
    }
    rowTexts.push(FOOT_CLASS);
    return { rowTexts, rows: 24, curX: 0, curY: 2 + ptt.hotCursor };
  };
  const rootFrame = () => {
    const rowTexts = new Array(24).fill("");
    rowTexts[0] = "【分類看板】                     批踢踢實業坊";
    rowTexts[3] = "     ︿︿︿︿︿︿︿︿                               ║ ◣◢███▼▼▼║";
    ptt.root.forEach((desc, i) => {
      const row = pad7(i + 1) + "   " + desc;
      rowTexts[7 + i] = " ".repeat(10) + (i + 1 === ptt.rootCursor ? ">" + row.slice(1) : row);
    });
    rowTexts[23] = ROOT_FOOT;
    return { rowTexts, rows: 24, curX: 10, curY: 6 + ptt.rootCursor };
  };
  const pauseFrame = () => {
    const rowTexts = new Array(24).fill("");
    rowTexts[3] = "即時熱門看板的公告";
    rowTexts[23] = "                         請按任意鍵繼續";
    return { rowTexts, rows: 24, curX: 0, curY: 23 };
  };
  const menuFrame = () => {
    const rowTexts = new Array(24).fill("");
    rowTexts[0] = "【主功能表】                     批踢踢實業坊";
    return { rowTexts, rows: 24, curX: 0, curY: 10 };
  };
  ptt.frame = () =>
    ptt.screen === "hot" ? hotFrame()
      : ptt.screen === "root" ? rootFrame()
      : ptt.screen === "pause" ? pauseFrame()
      : ptt.screen === "menu" ? menuFrame()
      : ptt.screen === "keyword" ? (() => {
          const f = hotFrame();
          f.rowTexts[22] = "請輸入看板中文關鍵字:";
          f.curY = 22;
          return f;
        })()
      : (() => {
          const f = hotFrame();
          f.rowTexts[23] = "熱門看板模式下不支援中文關鍵字搜尋  請按任意鍵繼續";
          return f;
        })();
  ptt.send = (keys) => {
    ptt.sent.push(keys);
    if (ptt.screen === "vmsg" || ptt.screen === "keyword") ptt.screen = "hot";
    else if (ptt.screen === "pause") ptt.screen = --ptt.note > 0 ? "pause" : "hot";
    else if (ptt.screen === "hot") {
      if (keys === "/") ptt.screen = hot ? "vmsg" : "keyword";
      else if (keys === LEFT) ptt.screen = "root";
      else if (/^\d+\r$/.test(keys)) ptt.hotCursor = Math.min(20, parseInt(keys, 10));
    } else if (ptt.screen === "root") {
      if (/^\d+\r$/.test(keys)) ptt.rootCursor = Math.min(ptt.root.length, parseInt(keys, 10));
      else if (keys === "\r" && ptt.root[ptt.rootCursor - 1].includes("即時熱門看板")) {
        // board_enter_group: the list starts on its first row.
        ptt.hotCursor = 1;
        ptt.screen = ptt.note > 0 ? "pause" : "hot";
      }
    }
  };
  return ptt;
}

// The runners' contract (serialized_step.js), each step answered at once.
function run(steps, ptt) {
  const out = { landed: null, failed: null };
  let carried = null;
  for (const step of steps) {
    const reached = reachStep(step);
    if (reached.skip) {
      step.onDone?.(null);
      continue;
    }
    if (reached.stop) {
      out.failed = reached.stop;
      step.onFail?.(reached.stop.reason);
      return out;
    }
    ptt.send(reached.keys);
    const facts = ptt.frame();
    const result = step.expect ? step.expect(null, facts) : true;
    const stop = stepStop(result);
    if (!result || stop) {
      out.failed = stop || { reason: "miss" };
      step.onFail?.(out.failed.reason);
      return out;
    }
    carried = facts;
    step.onDone?.(result);
  }
  out.landed = carried;
  return out;
}

function refresh(ptt, plan = {}) {
  const calls = { done: [], fail: [], left: 0 };
  const steps = listRefreshSteps(
    {
      list: "board",
      strategy: "inPlace",
      variant: "class",
      park: 9,
      facts: () => ptt.frame(),
      onLeave: () => calls.left++,
      ...plan,
    },
    {
      onDone: (outcome) => calls.done.push(outcome),
      onFail: (reason, detail) => calls.fail.push({ reason, ...detail }),
    }
  );
  return { ...run(steps, ptt), ...calls };
}

describe("a board list's refresh", () => {
  test("reloads in place with / ⏎ and sends nothing more", () => {
    const ptt = pttbbs({ hot: false });
    const r = refresh(ptt);
    expect(ptt.sent).toEqual(["/", "\r"]);
    expect(r.done).toEqual(["refreshed"]);
    expect(r.left).toBe(0);
    expect(classifyBoardListScreen(r.landed).cursorNum).toBe(9);
  });

  test("on 即時熱門看板 leaves for 分類看板, enters again from its row and parks the cursor where the reader was", () => {
    const ptt = pttbbs();
    const r = refresh(ptt);
    expect(ptt.sent).toEqual(["/", "\r", LEFT, "\r", "9\r"]);
    expect(r.done).toEqual(["reentered"]);
    expect(r.fail).toEqual([]);
    expect(r.left).toBe(1);
    expect(classifyBoardListScreen(r.landed)).toMatchObject({ variant: "class", cursorNum: 9 });
  });

  test("finds the row by its name when a class was added above it meanwhile", () => {
    const ptt = pttbbs();
    ptt.root.splice(2, 0, "新的分類     新, 新, 新");
    const r = refresh(ptt);
    // PTT's cursor stays on row 6 (board_enter_group restores `num`), now 活動中心.
    expect(ptt.sent).toEqual(["/", "\r", LEFT, "7\r", "\r", "9\r"]);
    expect(r.done).toEqual(["reentered"]);
  });

  test("stops after the leave when the row is gone, PTT on 分類看板", () => {
    const ptt = pttbbs();
    ptt.root.pop();
    ptt.rootCursor = ptt.root.length;
    const r = refresh(ptt);
    expect(ptt.sent).toEqual(["/", "\r", LEFT]);
    expect(r.failed).toMatchObject({ reason: "gone", hint: "分類看板裡找不到即時熱門看板" });
    expect(r.fail).toEqual([{ reason: "gone", left: true }]);
    expect(r.done).toEqual([]);
  });

  test("stops when two rows read 即時熱門看板 and the cursor is on neither", () => {
    const ptt = pttbbs({ rootCursor: 1 });
    ptt.root.push("    --> 即時熱門看板 <--");
    ptt.screen = "root";
    expect(refresh(ptt, { strategy: "reenter" }).failed).toMatchObject({ reason: "ambiguous" });
    expect(ptt.sent).toEqual([]);
  });

  test("answers the group's announcement on the way in, as board_note_skip does", () => {
    const ptt = pttbbs({ note: 2 });
    const r = refresh(ptt);
    expect(ptt.sent).toEqual(["/", "\r", LEFT, "\r", " ", " ", "9\r"]);
    expect(r.done).toEqual(["reentered"]);
  });

  test("gives up after three announcements", () => {
    const ptt = pttbbs({ note: 5 });
    const r = refresh(ptt);
    expect(ptt.sent).toEqual(["/", "\r", LEFT, "\r", " ", " ", " "]);
    expect(r.failed).toMatchObject({ reason: "note" });
  });

  test("leaves the cursor where PTT put it when the reader was on the first row or none", () => {
    for (const park of [1, null]) {
      const ptt = pttbbs();
      const r = refresh(ptt, { park });
      expect(ptt.sent).toEqual(["/", "\r", LEFT, "\r"]);
      expect(classifyBoardListScreen(r.landed).cursorNum).toBe(1);
      expect(r.done).toEqual(["reentered"]);
    }
  });

  test("a retry with PTT on 分類看板 sends no ← and enters from there", () => {
    const ptt = pttbbs();
    ptt.screen = "root";
    const r = refresh(ptt, { strategy: "reenter" });
    expect(ptt.sent).toEqual(["\r", "9\r"]);
    expect(r.done).toEqual(["reentered"]);
    expect(r.left).toBe(1);
  });

  test("a retry with PTT on 即時熱門看板 leaves it first", () => {
    const ptt = pttbbs();
    const r = refresh(ptt, { strategy: "reenter" });
    expect(ptt.sent).toEqual([LEFT, "\r", "9\r"]);
    expect(r.done).toEqual(["reentered"]);
  });

  test("sends no ← from a screen that is no board list (the main menu, after Ctrl+Z t's list)", () => {
    const ptt = pttbbs();
    ptt.screen = "menu";
    const r = refresh(ptt, { strategy: "reenter" });
    expect(ptt.sent).toEqual([]);
    expect(r.failed).toMatchObject({ reason: "lost", hint: "沒有回到分類看板" });
  });

  test("the park target is the reader's row number", () => {
    expect(refreshParkTarget({ park: 12 })).toBe(12);
    expect(refreshParkTarget({ park: null })).toBe(null);
  });

  test("locates the row on the cursor first", () => {
    const ptt = pttbbs();
    ptt.screen = "root";
    const facts = ptt.frame();
    expect(locateHotBoardsRow(facts, classifyBoardListScreen(facts))).toEqual({ num: HOT_LINK });
  });
});

describe("an article list's refresh", () => {
  test("is s<board>⏎ and reports a refresh in place", () => {
    const done = vi.fn();
    const steps = listRefreshSteps({ list: "article", board: "Test" }, { onDone: done });
    expect(steps.map((s) => s.keys)).toEqual(["s", "Test\r"]);
    steps[1].onDone(true);
    expect(done).toHaveBeenCalledWith("refreshed");
  });
});
