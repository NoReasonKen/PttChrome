// @unit-env browser
// The compose session (src/js/compose_session.js) against upstream pttbbs
// screens: a fake queue answers each key sequence with the scene's next frame
// when the keys are the ones the scene sent, so a session that sends anything
// else gets no answer.

import { loadBig5Tables } from "./helpers/load_big5_tables";
import { screenAt } from "./helpers/src_screens";
import { ComposeSession, COMPOSE_FAIL } from "../../src/js/compose_session";
import { classifyComposeScreen } from "../../src/js/compose_screen";
import { classifyListScreen } from "../../src/js/list_session";
import postFx from "./fixtures/ptt_src_screens/compose_flow_post.json";
import replyFx from "./fixtures/ptt_src_screens/compose_flow_reply.json";
import abortFx from "./fixtures/ptt_src_screens/compose_flow_abort.json";
import reservedFx from "./fixtures/ptt_src_screens/compose_post_reserved.json";
import replyCancelFx from "./fixtures/ptt_src_screens/compose_flow_reply_cancel.json";

beforeAll(() => loadBig5Tables());

// PTT replaying a scene from the frame named `from`.
function replay(fx, from) {
  let at = fx.frames.findIndex((f) => f.name === from);
  let shown = screenAt(fx, at);
  const sent = [];
  let pending = null;
  const facts = () => ({ ...shown.facts, kind: classifyListScreen(shown.facts).kind });
  const buf = {
    rows: fx.rows,
    cols: fx.cols,
    getRowText: (i) => shown.rowTexts[i] || "",
    get pageState() {
      return facts().kind === "article" ? 3 : 2;
    },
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
      shown = screenAt(fx, at);
      const result = cmd.expect(null, facts());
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
  sessionOn(ptt).probe("post", onAnswer);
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
  expect(session.probe("post", () => {})).toBe(false);
});

test("the reply probe reads the destinations and opens the article again", () => {
  const ptt = replay(abortFx, "article");
  const onAnswer = vi.fn();
  const session = sessionOn(ptt);
  session.probe("reply", onAnswer);
  expect(ptt.sent).toEqual(["y", "q\r", "\r"]);
  expect(onAnswer).toHaveBeenCalledWith({ blocked: false, mail: true });
  expect(ptt.frame()).toBe("reopened");
  expect(session.active).toBe(false);
});

test("a reply cancelled in the editor leaves PTT's flow and opens the article again", () => {
  const ptt = replay(replyCancelFx, "article");
  const onResult = vi.fn();
  const session = sessionOn(ptt);
  session.start(
    { kind: "reply", title: "Re: [問題] 第一篇測試文章", text: "answer", destination: "board" },
    {},
    onResult,
  );
  // The text is in; the save (^X) has no answer yet.
  expect(ptt.sent.slice(-2)).toEqual(["answer", "\x18"]);
  session.cancel();
  expect(ptt.sent.slice(-4)).toEqual(["\x11", "y", " ", "\r"]);
  expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ kind: "cancel" }));
  expect(ptt.frame()).toBe("reopened");
});

test("a reply is only started in an article", () => {
  const ptt = replay(abortFx, "list");
  expect(sessionOn(ptt).probe("reply", () => {})).toBe(false);
  expect(ptt.sent).toEqual([]);
});

test("a reset on disconnect drops the run without a key, a hold or a report", () => {
  const ptt = replay(abortFx, "list");
  ptt.core.articleHold = { run: vi.fn(), done: vi.fn(), fail: vi.fn() };
  const onResult = vi.fn();
  const onChange = vi.fn();
  const session = sessionOn(ptt);
  session.onChange = onChange;
  session.start({ kind: "post", title: "x", text: "x", category: "1" }, { categories: ["問題"] }, onResult);
  expect(ptt.sent).toEqual(["\x10", "1\r"]);
  session.reset();
  expect(session.active).toBe(false);
  expect(onChange).toHaveBeenLastCalledWith(null);
  // The App flushes the queue after the reset: the step in flight gives way.
  ptt.queue.flush();
  expect(ptt.sent).toEqual(["\x10", "1\r"]);
  expect(onResult).not.toHaveBeenCalled();
  expect(ptt.core.articleHold.fail).not.toHaveBeenCalled();
});
