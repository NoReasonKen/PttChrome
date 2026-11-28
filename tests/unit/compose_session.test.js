// @unit-env browser
// The compose session (src/js/compose_session.js) against upstream pttbbs
// screens: a fake queue answers each key sequence with the scene's next frame
// when the keys are the ones the scene sent, so a session that sends anything
// else gets no answer.

import { loadBig5Tables } from "./helpers/load_big5_tables";
import { screenAt } from "./helpers/src_screens";
import { ComposeSession, COMPOSE_FAIL } from "../../src/js/compose_session";
import { classifyComposeScreen } from "../../src/js/compose_screen";
import postFx from "./fixtures/ptt_src_screens/compose_flow_post.json";
import replyFx from "./fixtures/ptt_src_screens/compose_flow_reply.json";
import abortFx from "./fixtures/ptt_src_screens/compose_flow_abort.json";
import reservedFx from "./fixtures/ptt_src_screens/compose_post_reserved.json";

beforeAll(() => loadBig5Tables());

// PTT replaying a scene from the frame named `from`.
function replay(fx, from) {
  let at = fx.frames.findIndex((f) => f.name === from);
  let rows = screenAt(fx, at).rowTexts;
  const sent = [];
  let pending = null;
  const buf = {
    rows: fx.rows,
    cols: fx.cols,
    getRowText: (i) => rows[i] || "",
  };
  const queue = {
    enqueue(cmd) {
      sent.push(cmd.keys);
      const next = fx.frames[at + 1];
      if (!next) return cmd.onFail("timeout");
      if (next.keys !== cmd.keys) {
        pending = cmd;
        return;
      }
      at += 1;
      rows = screenAt(fx, at).rowTexts;
      const result = cmd.expect(null, { rowTexts: rows });
      if (result) cmd.onDone(result);
      else cmd.onFail("timeout");
    },
    flush() {
      const cmd = pending;
      pending = null;
      if (cmd && cmd.onFlushed) cmd.onFlushed();
    },
  };
  const core = { buf };
  return { core, buf, queue, sent, frame: () => fx.frames[at].name };
}

const sessionOn = (ptt) => new ComposeSession(ptt.core, null, ptt.buf, ptt.queue);

test("a post goes through every screen to the list", () => {
  const ptt = replay(postFx, "list");
  const onResult = vi.fn();
  const labels = classifyComposeScreen(screenAt(postFx, "category").rowTexts).labels;
  const session = sessionOn(ptt);
  session.start(
    { kind: "post", title: "Hello", text: "line one\nline two", category: "1" },
    { categories: labels },
    onResult,
  );
  expect(onResult).toHaveBeenCalledWith({ kind: "done" });
  expect(ptt.frame()).toBe("list-after");
  expect(session.active).toBe(false);
});

test("a reply from the article goes to the board", () => {
  const ptt = replay(replyFx, "article");
  const onResult = vi.fn();
  sessionOn(ptt).start(
    { kind: "reply", title: "Re: [問題] 第一篇測試文章", text: "answer", destination: "board" },
    {},
    onResult,
  );
  expect(onResult).toHaveBeenCalledWith({ kind: "done" });
  expect(ptt.frame()).toBe("list-after");
});

test("the probe reads the board's categories and leaves PTT's flow", () => {
  const ptt = replay(abortFx, "list");
  const onAnswer = vi.fn();
  sessionOn(ptt).probe(onAnswer);
  expect(ptt.sent).toEqual(["\x10", "\x03", "\x03"]);
  expect(onAnswer).toHaveBeenCalledWith({
    blocked: false,
    categories: ["問題", "建議", "討論", "心得", "閒聊", "請益", "情報", "公告"],
  });
  expect(ptt.frame()).toBe("post-left");
});

test("PTT's refusal is passed on in its own words, after leaving", () => {
  const ptt = replay(reservedFx, "list");
  const onResult = vi.fn();
  sessionOn(ptt).start(
    { kind: "post", title: "x", text: "x", category: "8" },
    { categories: ["問題", "建議", "討論", "心得", "閒聊", "請益", "情報", "公告"] },
    onResult,
  );
  expect(ptt.sent).toEqual(["\x10", "8\r", "\x03"]);
  expect(onResult).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "fail", source: "ptt", reason: "reservedCategory" }),
  );
});

test("cancel before PTT answers leaves from the screen shown", () => {
  const ptt = replay(abortFx, "list");
  const onResult = vi.fn();
  const session = sessionOn(ptt);
  session.start({ kind: "post", title: "x", text: "x", category: "1" }, { categories: ["問題"] }, onResult);
  // PTT shows the category; the answer to "1⏎" has not come.
  expect(ptt.sent).toEqual(["\x10", "1\r"]);
  expect(session.active).toBe(true);
  session.cancel();
  expect(ptt.sent).toEqual(["\x10", "1\r", "\x03", "\x03"]);
  expect(onResult).toHaveBeenCalledWith({
    kind: "cancel",
    source: "client",
    reason: COMPOSE_FAIL.cancelled,
    message: "",
  });
  expect(session.active).toBe(false);
});

test("a second start while one runs is refused", () => {
  const ptt = replay(abortFx, "list");
  const session = sessionOn(ptt);
  session.start({ kind: "post", title: "x", text: "x" }, {}, () => {});
  expect(session.start({ kind: "post", title: "y", text: "y" }, {}, () => {})).toBe(false);
  expect(session.probe(() => {})).toBe(false);
});
