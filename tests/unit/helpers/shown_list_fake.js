// A fake list session for the next-article card and the split reader
// (shown_list.js, #361): it holds the rows of each list page the reader is
// shown, the way the held list reads them in (held_list.js). A page of the
// same list joins it; another list, or a `fresh` read (entering a board, a
// refresh, a new search), starts it again. Pages PTT paints while an open
// travels or looks for a row (`travel`) are shown to nobody and change nothing.
import { listEntryOf } from "../../../src/js/split_reader";
import { parseBoardName } from "../../../src/js/screen_titles";
import { isSubListFooter } from "../../../src/js/screen_captions";
import { isPinnedListRow } from "../../../src/js/comment_parse";
import { ShownList } from "../../../src/js/shown_list";

export function rowOf(text) {
  return text.split("").map((c) => ({ ch: c, isLeadByte: false }));
}

// A list session page (ListSession.listPage) holding `rows`, [num, text]
// pairs, by their list numbers.
export function heldPage(rows, o = {}) {
  return {
    buffer: { numMap: new Map(rows.map(([num, text]) => [num, rowOf(text)])) },
    boardName: o.board || "C_Chat",
    selectMode: !!o.selectMode,
    edgeDown: !!o.edgeDown,
    selectedNum: o.selectedNum ?? null,
    numberOffset: o.numberOffset || 0,
  };
}

function readIn(held, rowTexts, fresh) {
  const rows = rowTexts.length;
  const board = parseBoardName(rowTexts[0]);
  const selectMode = isSubListFooter(rowTexts[rows - 1]);
  const same = held && !fresh && held.boardName === board && held.selectMode === selectMode;
  const out = same
    ? { ...held, numMap: new Map(held.numMap) }
    : { boardName: board, selectMode, numMap: new Map(), edgeDown: false, selectedNum: null };
  let last = -1;
  for (let r = 3; r < rows - 1; r++) {
    const e = listEntryOf(rowTexts[r]);
    if (!e) continue;
    out.numMap.set(e.num, rowOf(rowTexts[r]));
    if (/^>/.test(rowTexts[r])) out.selectedNum = e.num;
    last = r;
  }
  const after = last >= 0 && last + 1 < rows - 1 ? rowTexts[last + 1] || "" : null;
  if (after != null && (!after.trim() || isPinnedListRow(after))) out.edgeDown = true;
  return out;
}

// listSession: the fake's shownListPage; show(frame, { travel, fresh }) before
// the frame's settle.
export function fakeListSession() {
  let held = null;
  let state = "idle";
  return {
    listSession: {
      shownListPage: () =>
        state === "active" && held
          ? {
              buffer: { numMap: new Map(held.numMap) },
              boardName: held.boardName,
              selectMode: held.selectMode,
              edgeDown: held.edgeDown,
              selectedNum: held.selectedNum,
              numberOffset: 0,
              search: held.search ?? null,
            }
          : null,
    },
    // `search`: the search that found these results (ListSession.listPage).
    show(frame, { travel = false, fresh = false, search } = {}) {
      if (frame.pageState === 2 && !travel) {
        state = "active";
        held = readIn(held, frame.rowTexts, fresh);
        if (search !== undefined) held.search = search;
      } else {
        state = "suspended";
      }
    },
  };
}

// The list rows `texts` as the list the article was opened from (a phone's
// list layer below the article), selected on its first row and read to its
// end: core.shownList finds it. Call before the controllers are made.
export function keepShownList(core, texts) {
  const rows = texts.map((t) => [listEntryOf(t).num, t]);
  const page = heldPage(rows, { selectedNum: rows[0][0], edgeDown: true });
  core.navigationStack = { articleListLayer: () => ({ listPage: { session: page } }) };
  // The page is found through the stack, so no settle of the fake buf is taken.
  core.shownList = new ShownList(Object.create(core, { buf: { value: null } }));
  return page;
}
