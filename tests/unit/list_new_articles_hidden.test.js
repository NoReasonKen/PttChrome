import { describe, expect, test } from "vitest";
import { ListSession, listModeOf } from "../../src/js/list_session";
import { pageArticleNums } from "../../src/js/comment_parse";

// #238: Back onto PTT's list after reading an article. The new-articles notice
// compares PTT's landing page with the newest article the kept layer shows;
// a row the list hides is not a new article to the reader.
const ROWS = 24;
const visible = (num) => `  ${num} + 3 9/23 someone      □ an article`;
const deleted = (num) => `  ${num}     9/23 -            □ (本文已被刪除) [someone]`;

function landing(rows) {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  rows.forEach((text, i) => (rowTexts[3 + i] = text));
  return { kind: "clean-list", boardName: "Steam", rows: ROWS, rowTexts, nums: pageArticleNums(rowTexts, 3) };
}

function lands(facts, newest, view = {}) {
  const session = {
    state: "suspended",
    _view: view,
    _answersBack: ListSession.prototype._answersBack,
    _keptLayer: () => ({ listPage: { newestNum: () => newest } })
  };
  return ListSession.prototype._landsNewerArticles.call(session, facts);
}

describe("new-articles notice and rows the list hides", () => {
  test("the fixture rows carry their numbers", () => {
    expect(landing([visible(62348), deleted(62349)]).nums.slice(3, 5)).toEqual([62348, 62349]);
  });

  test("a newer deleted row alone raises no notice", () => {
    expect(lands(landing([visible(62348), deleted(62349)]), 62348)).toBe(false);
  });

  test("a newer row of a blacklisted author raises no notice", () => {
    const view = { blacklist: new Set(["someone"]) };
    expect(lands(landing([visible(62348), visible(62349)]), 62348, view)).toBe(false);
  });

  test("a newer visible row still raises it, with a deleted row beside it", () => {
    expect(lands(landing([visible(62348), deleted(62349), visible(62350)]), 62348)).toBe(true);
  });
});

// #303: Back from search results to the full list's live layer. Until PTT
// shows that list, a frame of the results being left (a cursor-sync jump
// settles on them) numbers its rows by result, not by article: it tells
// nothing of articles newer than the layer's.
describe("new-articles notice while search results are being left", () => {
  const RESULTS_FOOTER = " 系列文章  [←]離開 [→]閱讀  [Ctrl-P]發表文章 [d]刪除 [z]精華區 [i]看板資訊/設定 [h]說明";
  function leaving(facts, newest, selectMode = false) {
    const handoff = {};
    const session = {
      state: "functionMode",
      _view: {},
      _core: { navigationStack: { handoff } },
      _leaveHandoff: handoff,
      _answersBack: ListSession.prototype._answersBack,
      _keptLayer: () => ({ listPage: { selectMode, newestNum: () => newest } })
    };
    return ListSession.prototype._landsNewerArticles.call(session, facts);
  }

  test("a frame of the results being left raises no notice", () => {
    const results = landing([visible(21), visible(22), visible(23)]);
    results.rowTexts[ROWS - 1] = RESULTS_FOOTER;
    expect(listModeOf(results)).toBe("select");
    expect(leaving(results, 20)).toBe(false);
  });

  test("the full list PTT shows for the leave still raises it", () => {
    expect(leaving(landing([visible(20), visible(21)]), 20)).toBe(true);
  });

  test("a list of results, as a layer of results shows, still raises it", () => {
    const results = landing([visible(20), visible(21)]);
    results.rowTexts[ROWS - 1] = RESULTS_FOOTER;
    expect(leaving(results, 20, true)).toBe(true);
  });
});
