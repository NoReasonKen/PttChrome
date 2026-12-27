// 設為全部已讀（src/js/mark_all_read.js；pttbbs bbs.c#b_mark_read_unread 的 `v` 分支）。
//
// 承重點：`v` 沒進 getdata prompt 時第二步絕不可送（同「前已讀後未讀」，
// tests/unit/list_mark_read.test.js）；prompt 畫在 row 22 不是底列 ⇒ 判定要掃整個畫面。
import { MarkAllRead, MARK_READ_ANSWERS, markReadPromptShown } from "../../src/js/mark_all_read";
import { serializedOpHint } from "../../src/js/serialized_op_gate";
import { HINT_ERROR } from "../../src/js/status_hint";
import { UNSUPPORTED_KEY_HINT } from "../../src/js/unsupported_hint";
import { stillLine } from "./helpers/ptt_line";

const ROWS = 24;
const HEADER = "【板主:someone】                  看板《Test》";
const FOOTER =
  " 文章選讀  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面 ";
// pttbbs b_mark_read_unread：move(b_lines-4,0) clrtobot → 說明 → getdata(b_lines-1)。
const PROMPT = "設定所有文章 (U)未讀 (V)已讀 (W)前已讀後未讀 (Q)取消？[Q] ";

function listFrame(extra) {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  rowTexts[0] = HEADER;
  for (let r = 3; r < ROWS - 1; ++r)
    rowTexts[r] =
      String(100 + r).padStart(7, " ") + " +96 6/21 someone      [問卦] 測試";
  rowTexts[ROWS - 1] = FOOTER;
  Object.keys(extra || {}).forEach((k) => (rowTexts[Number(k)] = extra[k]));
  return { rowTexts, rows: ROWS, curX: 0, curY: 3 };
}
const promptFrame = (typed = "") =>
  listFrame({
    20: "設定已讀未讀記錄 (注意: 文章設為已讀後不會再出現修改記號 '~')",
    22: PROMPT + typed,
    23: "",
  });

function makeCore(frame = listFrame()) {
  const enqueued = [];
  const hints = [];
  const core = {
    conn: { isConnected: true },
    buf: {
      rows: ROWS,
      cols: 80,
      cur_x: frame.curX,
      cur_y: frame.curY,
      pageState: 2,
      getRowText: (r) => frame.rowTexts[r],
      isCursorOnInputField: () => false,
    },
    view: { flashListHint: (m, ms, level) => hints.push({ m, level }) },
    pttLine: stillLine(),
    commandQueue: { enqueue: (cmd) => enqueued.push(cmd) },
  };
  return { core, enqueued, hints };
}

describe("markReadPromptShown", () => {
  test("認 row 22 的 prompt（不是底列）", () => {
    expect(markReadPromptShown(promptFrame().rowTexts)).toBe(true);
  });
  test("一般列表畫面、只有說明文字都不算", () => {
    expect(markReadPromptShown(listFrame().rowTexts)).toBe(false);
    expect(
      markReadPromptShown(listFrame({ 20: "設定已讀未讀記錄" }).rowTexts),
    ).toBe(false);
    expect(markReadPromptShown(null)).toBe(false);
  });
  // 回歸：舊判準是「任一列同時含兩段字」⇒ 列表上剛好有一篇標題引用了這個 prompt，
  // `v` 沒開出 prompt 時第二步的 `v⏎` 會落回列表按鍵。getdata 從 col 0 起印 prompt，
  // 文章列一律以編號／游標開頭，只認行首就分得開。
  test("文章標題引用了 prompt 的字（不在行首）→ 不算", () => {
    const quoted =
      "    123 +96 6/21 someone      [問題] " + PROMPT.slice(0, 30);
    expect(markReadPromptShown(listFrame({ 10: quoted }).rowTexts)).toBe(false);
  });
});

describe("MarkAllRead.start：v → 等 prompt → v⏎", () => {
  test("第一步只送 v（補 \\f），而且在途旗標掛上", () => {
    const { core, enqueued } = makeCore();
    expect(new MarkAllRead(core).start()).toBe(true);
    expect(enqueued.map((c) => c.keys)).toEqual(["v"]);
    expect(enqueued[0].fullRepaint).toBe(true);
    expect(core.markAllReadInFlight).toBe(true);
    expect(serializedOpHint(core)).toBe("設定已讀中，請稍候…");
  });

  test("v 的 expect 只認 prompt；列表畫面判否", () => {
    const { core, enqueued } = makeCore();
    new MarkAllRead(core).start();
    expect(enqueued[0].expect(null, listFrame())).toBe(false);
    expect(enqueued[0].expect(null, promptFrame())).toBe(true);
  });

  test("v 沒進 prompt（onFail）→ 絕不送第二步、錯誤提示、解除在途", () => {
    const { core, enqueued, hints } = makeCore();
    new MarkAllRead(core).start();
    enqueued[0].onFail("timeout");
    expect(enqueued).toHaveLength(1);
    expect(core.markAllReadInFlight).toBe(false);
    expect(hints.at(-1).level).toBe(HINT_ERROR);
  });

  test("prompt 落地才送 v⏎（getdata 整行輸入）；回顯幀不算完成，列表重畫才算", () => {
    const { core, enqueued, hints } = makeCore();
    new MarkAllRead(core).start();
    expect(enqueued[0].expect(null, promptFrame())).toBe(true);
    enqueued[0].onDone(true);
    expect(enqueued.map((c) => c.keys)).toEqual(["v", "v\r"]);
    const apply = enqueued[1];
    expect(apply.expect(null, promptFrame("v"))).toBe(false);
    expect(apply.expect(null, listFrame())).toBe(true);
    apply.onDone(true);
    expect(core.markAllReadInFlight).toBe(false);
    expect(hints.at(-1).m).toBe("已將本板所有文章設為已讀");
  });
});

// 列表好讀接管中：交給列表 session 的凍結交易（落地即回好讀，不切原生鏡像）。
// 少了 resumeOnLanding 就退回「切原生 → 空等靜置探針 → 切回」，畫面翻面兩次
// （體感延遲）。
describe("列表好讀接管中", () => {
  test("交給列表 session，並要求落地即回好讀", () => {
    const { core, enqueued } = makeCore();
    const calls = [];
    core.activeListSession = () => ({
      state: "active",
      _renderMode: "buffer",
      _beginPassthroughBytes: (steps, opts) => calls.push({ steps, opts }),
    });
    expect(new MarkAllRead(core).start()).toBe(true);
    expect(enqueued).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0].steps.map((s) => s.keys)).toEqual(["v", "v\r"]);
    expect(calls[0].opts.resumeOnLanding).toBe(true);
  });
});

describe("不適用／忙碌時不送鍵但不靜默", () => {
  test("不在文章列表（主功能表）→ 提示、不送", () => {
    const { core, enqueued, hints } = makeCore(
      listFrame({ 0: "【主功能表】    批踢踢實業坊", 23: "" }),
    );
    const m = new MarkAllRead(core);
    expect(m.available()).toBe(false);
    expect(m.start()).toBe(false);
    expect(enqueued).toEqual([]);
    expect(hints.at(-1).m).toContain("只有在文章列表");
  });

  // #252: the mailbox's title row names the board last visited, but it is no
  // article list: `v` there is not "mark all read".
  test("信箱列表 → 不可用、拒絕並提示、不送鍵", () => {
    const { core, enqueued, hints } = makeCore(
      listFrame({ 0: "【郵件選單】     批踢踢實業坊      看板《Test》", 23: " 信件列表  (y)回信 (d)刪信 (←)離開 " }),
    );
    const m = new MarkAllRead(core);
    expect(m.available()).toBe(false);
    expect(m.start()).toBe(false);
    expect(enqueued).toEqual([]);
    expect(hints.at(-1)).toEqual({ m: UNSUPPORTED_KEY_HINT, level: HINT_ERROR });
  });

  test("沒連線 → 不可用", () => {
    const { core } = makeCore();
    core.conn.isConnected = false;
    expect(new MarkAllRead(core).available()).toBe(false);
  });

  test("文章列表 → 可用", () => {
    const { core } = makeCore();
    expect(new MarkAllRead(core).available()).toBe(true);
  });

  test("別的序列化操作在途 → 提示、不送", () => {
    const { core, enqueued, hints } = makeCore();
    core.unreadJumpInFlight = true;
    expect(new MarkAllRead(core).start()).toBe(false);
    expect(enqueued).toEqual([]);
    expect(hints.at(-1).m).toBe("正在找第一篇未讀，請稍候…");
  });
});

// #299: the three answers of PTT's `v` prompt are one operation.
describe("三個答案共用一條序列（#299）", () => {
  test("答案表：U／V 有提示字，W 交給列表 session", () => {
    expect(Object.keys(MARK_READ_ANSWERS)).toEqual(["U", "V", "W"]);
    expect(MARK_READ_ANSWERS.U.letter).toBe("u");
    expect(MARK_READ_ANSWERS.V.letter).toBe("v");
    expect(MARK_READ_ANSWERS.W.letter).toBe("w");
  });

  test("start('U')：同樣先 v 等 prompt，第二步是 u⏎，完成提示說未讀", () => {
    const { core, enqueued, hints } = makeCore();
    expect(new MarkAllRead(core).start("U")).toBe(true);
    expect(enqueued.map((c) => c.keys)).toEqual(["v"]);
    expect(enqueued[0].expect(null, listFrame())).toBe(false);
    expect(enqueued[0].expect(null, promptFrame())).toBe(true);
    enqueued[0].onDone(true);
    expect(enqueued.map((c) => c.keys)).toEqual(["v", "u\r"]);
    expect(enqueued[1].expect(null, promptFrame("u"))).toBe(false);
    expect(enqueued[1].expect(null, listFrame())).toBe(true);
    enqueued[1].onDone(true);
    expect(core.markAllReadInFlight).toBe(false);
    expect(hints.at(-1).m).toBe("已將本板所有文章設為未讀");
  });

  test("U 沒開出 prompt → 不送第二步，提示說設為全部未讀失敗", () => {
    const { core, enqueued, hints } = makeCore();
    new MarkAllRead(core).start("U");
    enqueued[0].onFail();
    expect(enqueued.map((c) => c.keys)).toEqual(["v"]);
    expect(hints.at(-1)).toEqual({ m: "設為全部未讀失敗：沒有出現 PTT 的設定提示", level: HINT_ERROR });
  });

  test("未知的答案、W 不走 start：不送鍵", () => {
    const { core, enqueued } = makeCore();
    const m = new MarkAllRead(core);
    expect(m.start("Q")).toBe(false);
    expect(m.start("W")).toBe(false);
    expect(enqueued).toEqual([]);
  });

  test("startAnswer 大小寫都收，U／V 走 start", () => {
    for (const [a, want] of [["u", "u\r"], ["V", "v\r"]]) {
      const { core, enqueued } = makeCore();
      expect(new MarkAllRead(core).startAnswer(a)).toBe(true);
      enqueued[0].onDone(true);
      expect(enqueued.at(-1).keys).toBe(want);
    }
  });

  test("startAnswer('W')：交給列表 session 的「前已讀後未讀」，帶游標那篇的編號", () => {
    const { core, enqueued } = makeCore();
    const before = vi.fn(() => true);
    core.listSession = { markReadCursorNum: () => 42, markReadUnreadBefore: before };
    expect(new MarkAllRead(core).startAnswer("w")).toBe(true);
    expect(before).toHaveBeenCalledWith(42);
    expect(enqueued).toEqual([]);
  });

  test("W 沒有可當參考點的文章（置底文／沒選取）→ 提示、不送", () => {
    const { core, enqueued, hints } = makeCore();
    const before = vi.fn(() => true);
    core.listSession = { markReadCursorNum: () => null, markReadUnreadBefore: before };
    expect(new MarkAllRead(core).startAnswer("W")).toBe(false);
    expect(before).not.toHaveBeenCalled();
    expect(enqueued).toEqual([]);
    expect(hints.at(-1).level).toBe(HINT_ERROR);
  });

  test("W 時別的操作在途 → 提示、不呼叫 session", () => {
    const { core, hints } = makeCore();
    core.unreadJumpInFlight = true;
    const before = vi.fn(() => true);
    core.listSession = { markReadCursorNum: () => 42, markReadUnreadBefore: before };
    expect(new MarkAllRead(core).startAnswer("W")).toBe(false);
    expect(before).not.toHaveBeenCalled();
    expect(hints.at(-1).m).toBe("正在找第一篇未讀，請稍候…");
  });

  test("W 時 session 沒接管（原生）→ 說明，不猜著送", () => {
    const { core, enqueued, hints } = makeCore();
    core.listSession = { markReadCursorNum: () => 42, markReadUnreadBefore: () => false };
    expect(new MarkAllRead(core).startAnswer("W")).toBe(false);
    expect(enqueued).toEqual([]);
    expect(hints.at(-1).level).toBe(HINT_ERROR);
  });
});

describe("ask()：開選擇 sheet，什麼都不送", () => {
  test("文章列表 → 開 sheet", () => {
    const { core, enqueued } = makeCore();
    core.openMarkReadChoice = vi.fn(() => true);
    expect(new MarkAllRead(core).ask()).toBe(true);
    expect(core.openMarkReadChoice).toHaveBeenCalledTimes(1);
    expect(enqueued).toEqual([]);
  });

  test("忙碌 → 提示、不開", () => {
    const { core, hints } = makeCore();
    core.openMarkReadChoice = vi.fn(() => true);
    core.unreadJumpInFlight = true;
    expect(new MarkAllRead(core).ask()).toBe(false);
    expect(core.openMarkReadChoice).not.toHaveBeenCalled();
    expect(hints.at(-1).m).toBe("正在找第一篇未讀，請稍候…");
  });

  test("不在文章列表／信箱 → 提示、不開", () => {
    const main = makeCore(listFrame({ 0: "【主功能表】    批踢踢實業坊", 23: "" }));
    main.core.openMarkReadChoice = vi.fn(() => true);
    expect(new MarkAllRead(main.core).ask()).toBe(false);
    expect(main.hints.at(-1).m).toContain("只有在文章列表");
    const mail = makeCore(
      listFrame({ 0: "【郵件選單】     批踢踢實業坊      看板《Test》", 23: " 信件列表  (y)回信 (d)刪信 (←)離開 " }),
    );
    mail.core.openMarkReadChoice = vi.fn(() => true);
    expect(new MarkAllRead(mail.core).ask()).toBe(false);
    expect(mail.hints.at(-1)).toEqual({ m: UNSUPPORTED_KEY_HINT, level: HINT_ERROR });
    expect(main.core.openMarkReadChoice).not.toHaveBeenCalled();
    expect(mail.core.openMarkReadChoice).not.toHaveBeenCalled();
  });

  test("sheet 沒掛上 → 說明，不靜默", () => {
    const { core, hints } = makeCore();
    expect(new MarkAllRead(core).ask()).toBe(false);
    expect(hints.at(-1).level).toBe(HINT_ERROR);
  });
});
