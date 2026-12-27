// 水球收件匣回覆「最新一位以外的寄件人」（src/js/waterball_reply.js）。
// 畫面照 mbbsd/wmsg.c 的版型寫（讀碼，見檔頭）：
//   一對一模式 ofo_my_write：row 0 `丟<id>:`、row 1 col 29 「 ↑反擊對象↓ 」、row 2 起名單。
//   一般模式：第一下 row 0 `訊息傳過去: `；第二下起 row 1 回顧面板標題、row 2 分頁、
//   row 3 起最近的水球（選中那則行首 `>`）。
import {
  classifyReplyScreen,
  nextReplyStep,
  startWaterballReply,
  MAX_SWITCH_STEPS,
  MAX_CHAT_SWITCH_STEPS,
} from "../../src/js/waterball_reply";
import { PttLine, SILENCE_MS } from "../../src/js/ptt_line";
import { STEP_MAX_MS } from "../../src/js/command_queue";

// Since pttbbs d5d1a743 (chat.c#chat_ui_write): one full-screen window. Row 0 the
// 訊息對話 header (vs_draw_hdr2), row 1 the tabs, the prompt `丟<id>: ` on the
// second-to-last row (write_ui_prompt), the 訊息對話 footer on the last row.
const chatWindow = (id, rows = 24) => {
  const screen = Array.from({ length: rows }, () => "");
  screen[0] = ` 訊息對話  ${id}`;
  screen[1] = `  全部  [${id}]  zzz*`;
  screen[2] = "[12/12 05:00] zzz: 你好";
  screen[rows - 3] = "──────────── ^Z 說明 ^C 離開 ";
  screen[rows - 2] = `丟${id}: `;
  screen[rows - 1] = " 訊息對話  (Tab/S-Tab)切換對象 (PgUp/PgDn)回顧 (^Z)說明     (^C/空行)離開 ";
  return screen;
};

const OFO_LIST = "                             ↑反擊對象↓ ";
const ofo = (id) => [`丟${id}:`, OFO_LIST, "                            > aaa", "                              bbb"];
const firstDefault = () => ["訊息傳過去: ", "", "", "★bbb 二"];
const PANEL_TITLE = "───────訊─息─回─顧──用[Ctrl-R Tab/S-Tab Ctrl-F Ctrl-G]鍵切換───";
const panel = (selectedIdx, senders) => [
  "訊息傳過去: ",
  PANEL_TITLE,
  "  全部   bbb          aaa",
  ...senders.map((id, i) => (i === selectedIdx ? ">" : " ") + id + " 訊息內容" + i),
  "───────────────────────────────────────",
];

describe("classifyReplyScreen", () => {
  test("一對一模式：row 0 的對象", () => {
    expect(classifyReplyScreen(ofo("bbb"))).toEqual({ mode: "ofo", selected: "bbb", panel: false });
  });

  test("一般模式第一下：還沒有回顧面板", () => {
    expect(classifyReplyScreen(firstDefault())).toEqual({ mode: "default", selected: null, panel: false });
  });

  test("一般模式回顧面板：行首 > 那則的寄件人", () => {
    expect(classifyReplyScreen(panel(1, ["bbb", "aaa", "ccc"]))).toEqual({
      mode: "default",
      selected: "aaa",
      panel: true,
    });
  });

  test("chat window: the prompt above the footer names the reply target", () => {
    expect(classifyReplyScreen(chatWindow("bbb"))).toEqual({ mode: "chat", selected: "bbb", panel: false });
    expect(classifyReplyScreen(chatWindow("bbb", 40))).toEqual({ mode: "chat", selected: "bbb", panel: false });
  });

  test("chat window since pttbbs 4c674d34: 聊天訊息 caption, `<me> → <peer>` header, `傳給<id>:` prompt", () => {
    const rows = chatWindow("bbb");
    rows[0] = " 聊天訊息 tester → bbb";
    rows[rows.length - 2] = "傳給bbb:";
    rows[rows.length - 1] = " 聊天訊息 (Tab/S-Tab)切換對象 (PgUp/PgDn)回顧 (^Z)說明 (^C/空行)離開 ";
    expect(classifyReplyScreen(rows)).toEqual({ mode: "chat", selected: "bbb", panel: false });
  });

  test.each([
    ["chat window without the 訊息對話 header", ["作者 someone", ...chatWindow("aaa").slice(1)]],
    ["chat window without the 訊息對話 footer", [...chatWindow("aaa").slice(0, 23), "請按任意鍵繼續"]],
    ["chat window whose prompt is not 丟<id>: (an angel's)", [...chatWindow("aaa").slice(0, 22), "問小天使: ", chatWindow("aaa")[23]]],
  ])("not recognized: %s", (_name, rows) => {
    expect(classifyReplyScreen(rows)).toBeNull();
  });

  test.each([
    ["文章內文剛好有「丟xxx:」但沒有反擊對象名單", ["丟aaa: 這是內文", "作者 someone"]],
    ["一般畫面", ["【主功能表】", "", ""]],
    ["小天使的提示（不是 PROMPT_OFO／PROMPT_TO）", ["問小天使: ", OFO_LIST]],
    ["提示不在行首", [" 訊息傳過去: ", PANEL_TITLE, "", ">aaa x"]],
    ["回顧面板看不到選中的那則", panel(-1, ["bbb", "aaa"])],
    ["兩列都像選中", ["訊息傳過去: ", PANEL_TITLE, "", ">aaa x", ">bbb y"]],
  ])("認不出：%s", (_name, rows) => {
    expect(classifyReplyScreen(rows)).toBeNull();
  });
});

describe("nextReplyStep", () => {
  test("對上了就停手", () => {
    expect(nextReplyStep({ mode: "ofo", selected: "aaa" }, "aaa", "bbb", 1)).toBe("done");
    expect(nextReplyStep({ mode: "default", selected: "aaa", panel: true }, "aaa", "bbb", 2)).toBe("done");
  });

  test("一般模式第一下：對象是最新一位才算對上，否則再按（開回顧面板）", () => {
    const first = { mode: "default", selected: null, panel: false };
    expect(nextReplyStep(first, "bbb", "bbb", 0)).toBe("done");
    expect(nextReplyStep(first, "aaa", "bbb", 0)).toBe("next");
  });

  test("換滿一輪還找不到 ⇒ 停手", () => {
    expect(nextReplyStep({ mode: "ofo", selected: "bbb" }, "aaa", "bbb", MAX_SWITCH_STEPS - 1)).toBe("next");
    expect(nextReplyStep({ mode: "ofo", selected: "bbb" }, "aaa", "bbb", MAX_SWITCH_STEPS)).toBe("stop");
  });

  test("chat window: done once the prompt names the target, whoever is newest", () => {
    expect(nextReplyStep({ mode: "chat", selected: "aaa", panel: false }, "aaa", "bbb", 1)).toBe("done");
    // The window may open on another tab (the one last written to): switch even for the newest sender.
    expect(nextReplyStep({ mode: "chat", selected: "aaa", panel: false }, "bbb", "bbb", 0)).toBe("next");
  });

  test("chat window: gives up after every tab (16 senders and [全部]) went by", () => {
    const s = { mode: "chat", selected: "bbb", panel: false };
    expect(MAX_CHAT_SWITCH_STEPS).toBe(17);
    expect(nextReplyStep(s, "aaa", "bbb", MAX_CHAT_SWITCH_STEPS - 1)).toBe("next");
    expect(nextReplyStep(s, "aaa", "bbb", MAX_CHAT_SWITCH_STEPS)).toBe("stop");
  });

  test("認不出 ⇒ 等（不送鍵）", () => {
    expect(nextReplyStep(null, "aaa", "bbb", 0)).toBe("wait");
  });
});

describe("startWaterballReply", () => {
  function setup() {
    const sent = [];
    const buf = Object.assign(new EventTarget(), { rows: 24, screen: [] });
    buf.getRowText = (i) => buf.screen[i] || "";
    const show = (rows) => {
      buf.screen = rows;
      buf.dispatchEvent(new CustomEvent("screenSettled"));
    };
    const view = { sendKeyAsUser: (k, m) => sent.push(k + (m && m.ctrlKey ? "^" : "")) };
    const ends = [];
    const line = new PttLine();
    const core = { buf, view, pttLine: line };
    // PTT takes `ms`, then its bytes arrive and `rows` settles.
    const answers = (ms, rows) => {
      vi.advanceTimersByTime(ms);
      line.noteReceived();
      show(rows);
    };
    return { core, line, buf, view, sent, show, answers, ends, onEnd: (o) => ends.push(o) };
  }

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("一般模式：第一下 → 開回顧面板 → 往舊的選到 aaa 為止", () => {
    const t = setup();
    startWaterballReply(t.core, "aaa", "bbb", { onEnd: t.onEnd });
    expect(t.sent).toEqual(["r^"]);
    t.show(firstDefault());
    expect(t.sent).toHaveLength(2);
    t.show(panel(0, ["bbb", "ccc", "aaa"]));
    t.show(panel(1, ["bbb", "ccc", "aaa"]));
    t.show(panel(2, ["bbb", "ccc", "aaa"]));
    expect(t.sent).toHaveLength(4);
    expect(t.ends).toEqual(["done"]);
    // 結束後不再理畫面
    t.show(panel(0, ["bbb", "ccc", "aaa"]));
    expect(t.sent).toHaveLength(4);
  });

  test("一對一模式：換到對象為止", () => {
    const t = setup();
    startWaterballReply(t.core, "ccc", "aaa", { onEnd: t.onEnd });
    t.show(ofo("aaa"));
    t.show(ofo("bbb"));
    t.show(ofo("ccc"));
    expect(t.sent).toEqual(["r^", "r^", "r^"]);
    expect(t.ends).toEqual(["done"]);
  });

  test("chat window: Tab to the next sender's tab until the prompt names the target", () => {
    const t = setup();
    startWaterballReply(t.core, "aaa", "ccc", { onEnd: t.onEnd });
    t.show(chatWindow("ccc"));
    t.show(chatWindow("bbb"));
    t.show(chatWindow("aaa"));
    expect(t.sent).toEqual(["r^", "Tab", "Tab"]);
    expect(t.ends).toEqual(["done"]);
  });

  test("chat window: the target is not among the tabs ⇒ stop after one round", () => {
    const t = setup();
    startWaterballReply(t.core, "zzz", "aaa", { onEnd: t.onEnd });
    for (let i = 0; i < 40 && !t.ends.length; i++) t.show(chatWindow(i % 2 ? "bbb" : "aaa"));
    expect(t.ends).toEqual(["stop"]);
    expect(t.sent).toEqual(["r^", ...Array(MAX_CHAT_SWITCH_STEPS).fill("Tab")]);
  });

  test("按下第一下時先停一次舊畫面（好讀切原生鏡像）：不送鍵，等 PTT 的回應", () => {
    const t = setup();
    startWaterballReply(t.core, "aaa", "bbb", { onEnd: t.onEnd });
    t.show(["作者 someone 看板 Test", "標題 hello"]);
    expect(t.sent).toEqual(["r^"]);
    t.show(ofo("aaa"));
    expect(t.ends).toEqual(["done"]);
  });

  test("一直認不出（例如小天使提示）⇒ 逾時收手，一個鍵都不多送", () => {
    const t = setup();
    startWaterballReply(t.core, "aaa", "bbb", { onEnd: t.onEnd });
    t.show(["問小天使: ", OFO_LIST]);
    vi.advanceTimersByTime(SILENCE_MS);
    expect(t.ends).toEqual(["timeout"]);
    expect(t.sent).toEqual(["r^"]);
  });

  test("對象不在名單裡（離線、超過回顧則數）⇒ 換滿一輪就停手", () => {
    const t = setup();
    startWaterballReply(t.core, "zzz", "aaa", { onEnd: t.onEnd });
    for (let i = 0; i < 20 && !t.ends.length; i++) t.show(ofo(i % 2 ? "bbb" : "aaa"));
    expect(t.ends).toEqual(["stop"]);
    expect(t.sent).toHaveLength(MAX_SWITCH_STEPS + 1);
  });

  test("按了沒有反應（名單只有一人時 ofo_switch_user 不重畫）⇒ 逾時收手", () => {
    const t = setup();
    startWaterballReply(t.core, "aaa", "bbb", { onEnd: t.onEnd });
    t.show(ofo("bbb"));
    expect(t.sent).toHaveLength(2);
    vi.advanceTimersByTime(SILENCE_MS);
    expect(t.ends).toEqual(["timeout"]);
    expect(t.sent).toHaveLength(2);
  });

  test("cancel：之後的畫面不再送鍵", () => {
    const t = setup();
    const cancel = startWaterballReply(t.core, "aaa", "bbb", { onEnd: t.onEnd });
    cancel();
    t.show(ofo("bbb"));
    expect(t.sent).toEqual(["r^"]);
    expect(t.ends).toEqual(["cancel"]);
  });

  test("PTT answering every 4 s: every key is waited for", () => {
    const t = setup();
    startWaterballReply(t.core, "aaa", "ccc", { onEnd: t.onEnd });
    t.answers(4000, chatWindow("ccc"));
    t.answers(4000, chatWindow("bbb"));
    t.answers(4000, chatWindow("aaa"));
    expect(t.sent).toEqual(["r^", "Tab", "Tab"]);
    expect(t.ends).toEqual(["done"]);
  });

  test("given up after 4.5 s of silence, bytes starting the silence anew", () => {
    const t = setup();
    startWaterballReply(t.core, "aaa", "bbb", { onEnd: t.onEnd });
    vi.advanceTimersByTime(SILENCE_MS - 1);
    t.line.noteReceived();
    vi.advanceTimersByTime(SILENCE_MS - 1);
    expect(t.ends).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(t.ends).toEqual(["timeout"]);
    t.show(ofo("bbb"));
    expect(t.sent).toEqual(["r^"]);
  });

  test("PTT sending something else for 30 s: given up", () => {
    const t = setup();
    startWaterballReply(t.core, "aaa", "bbb", { onEnd: t.onEnd });
    for (let at = 0; at < STEP_MAX_MS; at += 4000) t.answers(4000, ["問小天使: ", OFO_LIST]);
    expect(t.ends).toEqual(["timeout"]);
    expect(t.sent).toEqual(["r^"]);
  });

  test.each([
    ["a reply that found its sender", (t) => t.show(ofo("aaa")), "done"],
    ["a cancelled one", (t, cancel) => cancel(), "cancel"],
  ])("no late give-up after %s", (_name, end, outcome) => {
    const t = setup();
    const cancel = startWaterballReply(t.core, "aaa", "bbb", { onEnd: t.onEnd });
    end(t, cancel);
    vi.advanceTimersByTime(2 * STEP_MAX_MS);
    expect(t.ends).toEqual([outcome]);
  });
});

// An angel's tab in the chat window prompts with angel.c#angel_wmsg_reply's
// PROMPT_ANGEL_AGAIN (to one's angel) or PROMPT_ANGEL_ANSWER (to a master), not
// `丟<id>: `: the reply does not know whom a line goes to there and sends nothing.
describe("the chat window on an angel's tab", () => {
  const angelTab = (prompt) => {
    const rows = chatWindow("bbb");
    rows[22] = prompt;
    return rows;
  };

  test.each(["再問一次: ", "回答小主人: "])("prompt %s is not a reply target", (prompt) => {
    expect(classifyReplyScreen(angelTab(prompt))).toBeNull();
  });

  test("opening on it: no further key, the reply gives up once PTT is silent", () => {
    vi.useFakeTimers();
    try {
      const sent = [];
      const ends = [];
      const buf = Object.assign(new EventTarget(), { rows: 24, screen: [] });
      buf.getRowText = (i) => buf.screen[i] || "";
      startWaterballReply({ buf, view: { sendKeyAsUser: (k) => sent.push(k) }, pttLine: new PttLine() }, "aaa", "aaa", {
        onEnd: (o) => ends.push(o),
      });
      buf.screen = angelTab("再問一次: ");
      buf.dispatchEvent(new CustomEvent("screenSettled"));
      vi.advanceTimersByTime(SILENCE_MS - 1);
      expect(ends).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(ends).toEqual(["timeout"]);
      expect(sent).toEqual(["r"]);
    } finally {
      vi.useRealTimers();
    }
  });
});
