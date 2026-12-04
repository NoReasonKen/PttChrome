// PTT's cursor synced to the row selected in a gem directory (#325): the row
// is checked by its title before anything acts on it. A row action fails the
// way an article row's does when PTT's row there is another; a plain Back
// (leave, align) goes on without a notice, as on an article list.
import { ListSession } from "../../src/js/list_session";
import { textCellWidth } from "../../src/js/string_util";
import { GEM_LIST_KEY_PREFIX } from "../../src/js/screen_titles";

const pad = (text, cells) => text + " ".repeat(Math.max(0, cells - textCellWidth(text)));
// gem.c#announce_renderer's row: cursor, number, title column, 編選, date.
const gemRow = (num, title, cursor) =>
  (cursor ? ">" : " ") + String(num).padStart(6) + ".  " + pad("◇ " + title, 46) + pad("someone", 13) + "[09/01/26]";

function session() {
  const commands = [];
  const ls = Object.assign(Object.create(ListSession.prototype), {
    _queue: { enqueue: command => commands.push(command) },
    _view: { flashListHint: vi.fn() },
    _fail: vi.fn()
  });
  return { ls, commands };
}

// PTT's cursor lands on row 2, titled `title`.
function land(command, title) {
  const rowTexts = new Array(24).fill("");
  rowTexts[4] = gemRow(2, title, true);
  const facts = { cursorRowNum: 2, curY: 4, curX: 0, rows: 24, rowTexts };
  expect(command.expect(null, facts)).toBe(true);
  command.onDone();
}

const ANCHOR = { gem: { num: 2, title: "Delta topic", dir: false } };

describe("a gem row PTT's cursor was synced to", () => {
  test("the row chosen goes on", () => {
    const { ls, commands } = session();
    const synced = vi.fn();
    ls._enqueueCursorJump(2, ANCHOR, "inplace-sync-jump", synced, vi.fn());
    land(commands[0], "Delta topic");
    expect(synced).toHaveBeenCalled();
    expect(ls._fail).not.toHaveBeenCalled();
  });

  test("another row there fails a row action with the list-changed reason, not a timeout", () => {
    const { ls, commands } = session();
    const synced = vi.fn();
    const failed = vi.fn();
    ls._enqueueCursorJump(2, ANCHOR, "inplace-sync-jump", synced, failed);
    land(commands[0], "Beta topic");
    expect(synced).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    expect(ls._fail).toHaveBeenCalledTimes(1);
    const [reason, opts] = ls._fail.mock.calls[0];
    expect(reason).toMatch(/列表已變動/);
    expect(opts.message).toMatch(/^精華區已更新/);
  });

  // A native key whose caller is told of the failure (onSyncFail): the
  // list's message names the gem area all the same.
  test("another row there under a native key names the gem area", () => {
    const { ls } = session();
    let moved = null;
    Object.assign(ls, {
      state: "active", _boardName: GEM_LIST_KEY_PREFIX + "Test", _selectedNum: 2,
      _cursorOnSelection: () => false, _freezeForTransaction: vi.fn(),
      _enqueueCursorSyncJump: (kind, done, fail, onMoved) => { moved = onMoved; }
    });
    const syncFail = vi.fn();
    ls._beginPassthroughBytes("x", { onSyncFail: syncFail, hint: null });
    moved();
    expect(syncFail).toHaveBeenCalled();
    const [reason, opts] = ls._fail.mock.calls[0];
    expect(reason).toMatch(/列表已變動/);
    expect(opts.message).toMatch(/^精華區已更新/);
  });

  test.each(["leave-sync-jump", "align-sync-jump"])("another row there on a plain Back (%s) goes on with no notice", kind => {
    const { ls, commands } = session();
    const next = vi.fn();
    ls._enqueueCursorJump(2, ANCHOR, kind, next, next, next);
    land(commands[0], "Beta topic");
    expect(next).toHaveBeenCalledTimes(1);
    expect(ls._view.flashListHint).not.toHaveBeenCalled();
    expect(ls._fail).not.toHaveBeenCalled();
  });
});
