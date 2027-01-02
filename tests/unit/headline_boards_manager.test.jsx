// @unit-env browser
// real-input: tests/e2e/usage/headline_boards.usage.spec.js
// 管理頭條看板 (src/components/ContextMenu/HeadlineBoardsManager.jsx, #600): the reader
// chooses which boards the headline page shows and in what order. Same component and
// controls as 管理最近看板, with 顯示 and 隱藏 for its two sections. The service and the
// storage are fakes.
import { act, fireEvent, render } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import HeadlineBoardsManager from "../../src/components/ContextMenu/HeadlineBoardsManager";
import { HeadlineBoards } from "../../src/js/headline_boards";
import { Headlines } from "../../src/js/headlines";
import { i18n, setupI18n } from "../../src/js/i18n";

beforeAll(() => setupI18n());

const listOf = (...names) => ({
  boards: names.map((board) => ({ board, title: "", updated: "2026-12-27T08:00:41Z", items: [] })),
});
const withRetired = (list, ...names) => ({ ...list, retired: names.map((board) => ({ board, title: "◎[x] y" })) });
const MANY = ["Gossiping", "Stock", "LoL", "C_Chat", "Movie", "Baseball"];

function open({ stored = {} } = {}) {
  const storage = { getItem: (key) => (stored[key] ? JSON.stringify(stored[key]) : null), setItem() {} };
  let respond;
  const boards = new HeadlineBoards({ storage, changed: () => headlines.boardsChanged() });
  const headlines = new Headlines({
    storage,
    boards: () => boards.names,
    fetch: () => new Promise((resolve) => (respond = resolve)),
  });
  const manager = () => (
    <MantineProvider>
      <HeadlineBoardsManager boards={boards} headlines={headlines} />
    </MantineProvider>
  );
  const view = render(manager());
  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  return {
    boards,
    headlines,
    view,
    answer: async (json) => { respond({ ok: true, json: async () => json }); await settle(); },
    fail: async () => { respond({ ok: false }); await settle(); },
  };
}

const section = (name) => document.querySelector(`[data-manager-section="${name}"]`);
const entries = (name) => [...section(name).querySelectorAll("[data-manager-entry]")].map((e) => e.dataset.managerEntry);
const row = (name) => document.querySelector(`[data-manager-entry="${name}"] input`);
const action = (name) => document.querySelector(`[data-manager-action="${name}"]`);
const note = () => document.querySelector("[data-manager-note]")?.textContent;
const pick = (...names) => names.forEach((name) => fireEvent.click(row(name)));

test("顯示 and 隱藏 with the buttons of the other managers, without delete, counts or limits", async () => {
  const s = open();
  await s.answer(listOf(...MANY));
  expect(section("pinned").textContent).toContain(i18n("headlineBoardsManager_shown"));
  expect(section("recent").textContent).toContain(i18n("headlineBoardsManager_hidden"));
  expect(entries("pinned")).toEqual(["Gossiping", "C_Chat", "Stock", "NBA", "Baseball"]);
  expect(entries("recent")).toEqual(["LoL", "Movie"]);
  expect([...document.querySelectorAll("[data-manager-action]")].map((b) => b.textContent)).toEqual(
    ["searchHistoryManager_moveUp", "searchHistoryManager_moveDown", "headlineBoardsManager_show", "headlineBoardsManager_hide"].map((key) => i18n(key)),
  );
  expect(document.querySelector("[data-manager-uses], [data-manager-auto]")).toBeNull();
  expect(note()).toBeUndefined();
});

test("show, move and hide change the page's boards at once and keep the selection", async () => {
  const s = open();
  await s.answer(listOf(...MANY));
  pick("Movie", "LoL");
  fireEvent.click(action("pin"));
  // In 隱藏's order, whichever was picked first.
  expect(s.headlines.state.boards).toEqual(["Gossiping", "C_Chat", "Stock", "NBA", "Baseball", "LoL", "Movie"]);
  expect(entries("recent")).toEqual([]);
  expect(row("LoL").checked && row("Movie").checked).toBe(true);
  fireEvent.click(action("up"));
  expect(s.headlines.state.boards).toEqual(["Gossiping", "C_Chat", "Stock", "NBA", "LoL", "Movie", "Baseball"]);
  fireEvent.click(action("down"));
  fireEvent.click(action("unpin"));
  expect(s.headlines.state.boards).toEqual(["Gossiping", "C_Chat", "Stock", "NBA", "Baseball"]);
  expect(entries("recent")).toEqual(["LoL", "Movie"]);
});

test("more than ten boards can be shown", async () => {
  const s = open();
  const names = Array.from({ length: 14 }, (_, i) => "Board" + i);
  await s.answer(listOf(...names));
  fireEvent.click(document.querySelector('[data-manager-select-all="recent"]'));
  fireEvent.click(action("pin"));
  expect(s.boards.names).toHaveLength(19);
  expect(entries("pinned")).toHaveLength(19);
});

test("a board hidden goes back to its place in 隱藏", async () => {
  const s = open();
  await s.answer(listOf(...MANY));
  pick("Stock", "Gossiping");
  fireEvent.click(action("unpin"));
  expect(entries("recent")).toEqual(["Gossiping", "Stock", "LoL", "Movie"]);
  fireEvent.click(action("pin"));
  expect(s.boards.names).toEqual(["C_Chat", "NBA", "Baseball", "Gossiping", "Stock"]);
});

test("while it waits and when it fails 隱藏 says why it is empty, and 顯示 can be edited", async () => {
  const s = open();
  expect(note()).toBe(i18n("headlines_loading"));
  act(() => s.headlines._set({ asking: "slow" }));
  expect(note()).toBe(i18n("headlines_loadingSlow"));
  pick("NBA");
  fireEvent.click(action("unpin"));
  expect(s.boards.names).toEqual(["Gossiping", "C_Chat", "Stock", "Baseball"]);
  expect(entries("recent")).toEqual([]);
  await s.fail();
  expect(note()).toBe(i18n("headlineBoardsManager_failed"));
  expect(entries("recent")).toEqual([]);
  pick("Stock");
  fireEvent.click(action("up"));
  expect(s.boards.names).toEqual(["Gossiping", "Stock", "C_Chat", "Baseball"]);
});

test("with every board of the list shown 隱藏 says so", async () => {
  const s = open();
  await s.answer(listOf("Gossiping", "Stock"));
  expect(entries("recent")).toEqual([]);
  expect(note()).toBe(i18n("headlineBoardsManager_noOthers"));
});

const retired = () => document.querySelector("[data-manager-retired]");
const retiredNames = () => [...retired().querySelectorAll("[data-retired-board]")].map((e) => e.textContent);

test("boards no longer fetched are in a section of their own, to read only", async () => {
  const s = open();
  await s.answer(withRetired(listOf("Gossiping", "C_Chat", "Stock", "Baseball", "LoL"), "NBA", "Movie"));
  expect(entries("pinned")).toEqual(["Gossiping", "C_Chat", "Stock", "Baseball"]);
  expect(entries("recent")).toEqual(["LoL"]);
  expect(retiredNames()).toEqual(["NBA", "Movie"]);
  expect(retired().textContent).toContain(i18n("headlineBoardsManager_retired"));
  expect(retired().textContent).toContain(i18n("headlineBoardsManager_retiredHelp"));
  expect(retired().querySelectorAll("input, button, [role=checkbox], [tabindex]")).toHaveLength(0);
  fireEvent.click(retired().querySelector("[data-retired-board]"));
  document.querySelectorAll("[data-manager-action]").forEach((button) => expect(button.disabled).toBe(true));
  // Hiding the boards around it leaves it its place.
  pick("Stock", "Baseball");
  fireEvent.click(action("up"));
  expect(s.boards.names).toEqual(["Gossiping", "Stock", "Baseball", "NBA", "C_Chat"]);
});

test("without such boards the section is not there", async () => {
  const s = open();
  expect(retired()).toBeNull();
  await s.answer(withRetired(listOf(...MANY)));
  expect(retired()).toBeNull();
});

test("while it waits and when it fails, the boards known as retired are not in 顯示", async () => {
  const s = open({
    stored: { "pttchrome.headlines.v1": { at: 0, ...withRetired(listOf("Gossiping", "C_Chat", "LoL"), "Stock") } },
  });
  expect(entries("pinned")).toEqual(["Gossiping", "C_Chat", "NBA", "Baseball"]);
  expect(entries("recent")).toEqual([]);
  expect(retiredNames()).toEqual(["Stock"]);
  await s.fail();
  expect(entries("recent")).toEqual(["LoL"]);
  expect(retiredNames()).toEqual(["Stock"]);
});

test("a board of the set without an article now is one to choose like any other, not a retired one", async () => {
  const s = open();
  const list = withRetired(listOf("Gossiping", "C_Chat", "Stock", "Baseball", "LoL", "Movie"), "NBA");
  const article = { aid: "AAAAAAAA", title: "t", author: "a", createdAt: "2026-12-27T07:00:00Z", nrec: 5 };
  for (const board of list.boards) if (!["Stock", "Movie"].includes(board.board)) board.items = [article];
  await s.answer(list);
  expect(entries("pinned")).toEqual(["Gossiping", "C_Chat", "Stock", "Baseball"]);
  expect(entries("recent")).toEqual(["LoL", "Movie"]);
  expect(retiredNames()).toEqual(["NBA"]);
  pick("Stock", "Movie");
  fireEvent.click(action("pin"));
  fireEvent.click(action("unpin"));
  expect(entries("recent")).toEqual(["Stock", "LoL", "Movie"]);
});
