// @unit-env browser
// A same-author or same-title search PTT went silent on
// (src/js/article_shortcut_search.js): the article it was made on stays, held.
// tests/e2e/offline/mobile_search_waits.offline.spec.js runs it on the
// simulated PTT.
import { ArticleShortcutSearch } from "../../src/js/article_shortcut_search";
import { StackArticleLayer } from "../../src/js/stack_article_layer";
import { PttLine, SILENCE_MS } from "../../src/js/ptt_line";
import { readValuesWithDefault, writeValues } from "../../src/js/pref_storage";
import { pttAnswers } from "./helpers/ptt_line";

const cover = { destroy: vi.fn(), show() {}, el: document.createElement("div") };

const AID = "1gIeu-3A";

function searching({ easyReading = true } = {}) {
  writeValues({ ...readValuesWithDefault(), enableEasyReading: easyReading });
  const events = [];
  let steps = null;
  const core = {
    buf: { rows: 24, cols: 80, pageState: 3, getRowText: () => "", addEventListener() {} },
    view: {
      _articleBoard: "Test", _articleAuthor: "alice", _articleTitle: "[Talk] Alpha topic",
      flashListHint: vi.fn(), navigationEnded: () => events.push("ended")
    },
    conn: { isConnected: true },
    pttLine: new PttLine(),
    commandQueue: { enqueue: vi.fn(), idle: true },
    easyReading: { _enterFunctionMode() {}, settleFunctionMode() {} },
    articleGestures: { captureArticleLayer: () => null, dropPendingLayer: vi.fn() },
    articleHold: { hold: vi.fn(() => events.push("held")) },
    aidNavigation: {
      active: false, resolvePostAid: s => { steps = s; }, currentPostAid: () => null,
      recoverBy: vi.fn(), selectArticle: vi.fn(() => true)
    }
  };
  const search = core.articleShortcutSearch = new ArticleShortcutSearch(core);
  expect(search.start("author")).toBe(true);
  return { core, search, events, steps };
}

beforeEach(() => {
  vi.useFakeTimers();
  cover.destroy.mockClear();
  vi.spyOn(StackArticleLayer, "capture").mockReturnValue(cover);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

test("the article stays held under its message, before PTT's screen can show", () => {
  const { core, search, events, steps } = searching();
  steps.onFail("timeout");
  expect(core.articleHold.hold).toHaveBeenCalledWith(expect.objectContaining({
    cover, message: "articleShortcutSearch_unanswered", parked: true
  }));
  expect(events).toEqual(["held", "ended"]);
  expect(cover.destroy).not.toHaveBeenCalled();
  expect(search.active).toBe(false);
  expect(core.articleGestures.dropPendingLayer).toHaveBeenCalled();
});

test("a refresh of the held article has its code once the search had read it", () => {
  const { core, steps } = searching();
  steps.onDone({ aid: AID, board: "Test" }, { boxOpen: false });
  const [, , ended] = core.aidNavigation.selectArticle.mock.calls.at(-1);
  ended({ ok: false, lost: true });
  expect(core.articleHold.hold).toHaveBeenCalledTimes(1);
  expect(core.aidNavigation.recoverBy).toHaveBeenCalledWith(
    expect.objectContaining({ aid: AID, board: "Test" }), expect.objectContaining({ feature: "article-shortcut-search" }));
});

test("an answer that is no success ends the search as before", () => {
  const { core, steps } = searching();
  steps.onFail("miss");
  expect(core.articleHold.hold).not.toHaveBeenCalled();
  expect(cover.destroy).toHaveBeenCalledTimes(1);
});

test("with easy reading off, PTT's screen shows again", () => {
  const { core, steps } = searching({ easyReading: false });
  steps.onFail("timeout");
  expect(core.articleHold.hold).not.toHaveBeenCalled();
  expect(cover.destroy).toHaveBeenCalledTimes(1);
});

test("results that take PTT long to list stay under the article until PTT is silent", () => {
  const { core, search } = searching();
  search.active = false;
  search._uncoverOnResults();
  pttAnswers(core.pttLine, 20000);
  expect(cover.destroy).not.toHaveBeenCalled();
  vi.advanceTimersByTime(SILENCE_MS);
  expect(cover.destroy).toHaveBeenCalledTimes(1);
});
