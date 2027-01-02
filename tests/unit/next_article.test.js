// Read on to the next article (src/js/next_article.js, docs/next-article.md): the
// next article is the row after this one in the list the reader saw (read.c's
// crs_ln + 1), never in a page PTT paints on the way (#361). It shows only at
// the end of an easy-reading article; tapping it opens it through openRow,
// which finds the row by its identity (author | date | title) in PTT's list
// now and only then sends Enter. List rows follow bbs.c#readdoent's columns
// (as split_reader.test.js).
const prefOverride = vi.hoisted(() => ({}));
vi.mock("../../src/js/pref_storage", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, readValuesWithDefault: () => ({ ...real.readValuesWithDefault(), ...prefOverride }) };
});
import { rowIdentity } from "../../src/js/row_identity";
import { NextArticle, nextEntryAfter, listEndsAfter } from "../../src/js/next_article";
import { ShownList, shownListEntries } from "../../src/js/shown_list";
import { fakeListSession, heldPage } from "./helpers/shown_list_fake";
import { parseBlacklist, parseTitleBlacklist } from "../../src/js/comment_parse";
import { RESTORE_TABLE } from "../../src/js/reading_record";
import { HINT_ERROR } from "../../src/js/status_hint";
import { OpenOwner } from "../../src/js/open_owner";
import { PttLine, SILENCE_MS } from "../../src/js/ptt_line";
import { pttAnswers } from "./helpers/ptt_line";
import { setupI18n, i18n } from "../../src/js/i18n";

// Hints are real text (an empty one would read as "not busy").
beforeAll(() => setupI18n());

const ROWS = 24;

function listRow(num, author, title, o = {}) {
  const seq = o.cursor ? ">" + String(num).padStart(6) : String(num).padStart(7);
  // bbs.c#readdoent lists a reply as "R: " before its subject.
  const reply = /^Re: /.test(title);
  return (
    seq + " " + (o.type || " ") + (o.push || "  ") + " 9/01 " + author.padEnd(13).slice(0, 13) +
    (o.mark || (reply ? "R:" : "□")) + " " + title.replace(/^Re: /, "")
  );
}
const PINNED_ROW = "    ★ " + " " + " " + "  " + " 9/01 " + "sysop".padEnd(13) + "□ 公告";
const DELETED_ROW = (num) => listRow(num, "-", "(本文已被刪除) [someone]");

const PLAIN_CAPTION = " 文章選讀  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面 ";
const SELECT_CAPTION = " 系列文章  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面 ";

function listScreen(rows, { board = "C_Chat", caption = PLAIN_CAPTION } = {}) {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  rowTexts[0] = "【板主:someone】                  看板《" + board + "》";
  rowTexts[1] = "[←]離開 [→]閱讀 [Ctrl-P]發表文章 [d]刪除 [z]精華區 [i]看板資訊/設定 [h]說明";
  rowTexts[2] = "   編號    日 期 作  者       文  章  標  題                       人氣:123";
  rows.forEach((t, i) => (rowTexts[3 + i] = t));
  rowTexts[ROWS - 1] = caption;
  return { rowTexts, pageState: 2 };
}

function articleScreen() {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  rowTexts[ROWS - 1] = "  瀏覽 第 3/3 頁 (100%)  目前顯示: 第 45~66 行  (y)回應(X%)推文(h)說明(←)離開 ";
  return { rowTexts, pageState: 3 };
}

const PAGE = (opts) =>
  listScreen(
    [
      listRow(101, "alice", "[閒聊] 第一篇", { type: "+" }),
      listRow(102, "bob", "[問題] 第二篇", { push: " 5", cursor: true }),
      DELETED_ROW(103),
      listRow(104, "carol", "Re: [閒聊] 第一篇", { push: "爆" }),
      PINNED_ROW,
    ],
    opts
  );

// ── 純判讀 ────────────────────────────────────────────────────────────────
describe("nextEntryAfter：列表順序的下一列", () => {
  const entries = [
    { num: 101, title: "a" },
    { num: 102, title: "b" },
    { num: 103, title: "(本文已被刪除)", deleted: true },
    { num: 104, title: "d" },
    { num: 110, title: "z" },
  ];
  test("編號接著的那一篇", () => {
    expect(nextEntryAfter(entries, 101).num).toBe(102);
  });
  test("被刪的跳過", () => {
    expect(nextEntryAfter(entries, 102).num).toBe(104);
  });
  test("下一號沒看過（還沒載入的頁／最後一篇後面是置底文）⇒ null", () => {
    expect(nextEntryAfter(entries, 104)).toBeNull();
    expect(nextEntryAfter(entries, 110)).toBeNull();
  });
  test("沒有列表或不知道這篇 ⇒ null", () => {
    expect(nextEntryAfter(null, 101)).toBeNull();
    expect(nextEntryAfter(entries, null)).toBeNull();
  });
  test("黑名單命中的（看列原文）跟被刪的一樣跳過，並回報跳過了誰、為什麼", () => {
    const withText = [
      { num: 101, text: listRow(101, "alice", "[閒聊] a") },
      { num: 102, text: listRow(102, "bob", "[問題] b") },
      { num: 103, text: listRow(103, "carol", "[公告] 抽獎") },
      { num: 104, text: listRow(104, "dave", "[閒聊] d") },
    ];
    const filter = { blacklist: parseBlacklist("Bob"), titleKeywords: parseTitleBlacklist("抽獎") };
    const skipped = [];
    expect(nextEntryAfter(withText, 101, filter, skipped).num).toBe(104);
    expect(skipped).toEqual([
      { num: 102, why: "author" },
      { num: 103, why: "title" },
    ]);
    expect(nextEntryAfter(withText, 101, { blacklist: null, titleKeywords: null }).num).toBe(102);
  });
});

describe("shownListEntries：讀者看到的列表的條目", () => {
  test("照列表自己的編號（不是列原文上的編號）排序；置底文不在裡面", () => {
    // held_list.js "Numbers": a row read in later keeps the list's number.
    const page = heldPage([
      [12, listRow(11, "carol", "[閒聊] c")],
      [10, listRow(10, "alice", "[閒聊] a")],
      [11, listRow(11, "bob", "[問題] b")],
    ]);
    const { entries, endNum } = shownListEntries(page);
    expect(entries.map((e) => [e.num, e.author])).toEqual([
      [10, "alice"],
      [11, "bob"],
      [12, "carol"],
    ]);
    expect(endNum).toBeNull();
    expect(shownListEntries(page)).toBe(shownListEntries(page));
  });
  test("列表讀到底（edgeDown）⇒ endNum＝最後一篇", () => {
    const page = heldPage([[7, listRow(7, "a", "[閒聊] x")], [8, listRow(8, "b", "[閒聊] y")]], { edgeDown: true });
    expect(shownListEntries(page).endNum).toBe(8);
  });
});

describe("listEndsAfter", () => {
  test("listEndsAfter：下一號到盡頭每一號都看過才算到底", () => {
    const e = [{ num: 1 }, { num: 2 }, { num: 3 }, { num: 5 }];
    expect(listEndsAfter(e, 3, 3)).toBe(true);
    expect(listEndsAfter(e, 2, 3)).toBe(true); // 3 看過（被跳過）
    expect(listEndsAfter(e, 3, 5)).toBe(false); // 缺 4
    expect(listEndsAfter(e, 3, null)).toBe(false);
    expect(listEndsAfter(e, 6, 5)).toBe(false);
  });
});

test("閱讀紀錄：next-article 不還原（同雙欄閱讀的換文）", () => {
  expect(RESTORE_TABLE["next-article"]).toEqual(RESTORE_TABLE["split-open"]);
});

// ── 控制器：假 App ─────────────────────────────────────────────────────────
// show(frame, { travel, fresh }): helpers/shown_list_fake.js says which pages
// join the list the reader saw.
function makeCore() {
  let frame = PAGE();
  const settled = [];
  const hints = [];
  const starts = [];
  const subStarts = [];
  let queueIdle = true;
  const fake = fakeListSession();
  const easyReading = { _enabled: true, _functionMode: false, _reverse: null, easyReadingReachedPageEnd: true };
  const core = {
    easyReading,
    pttLine: new PttLine(),
    buf: {
      rows: ROWS,
      cols: 80,
      cur_y: null,
      pageLines: [],
      get pageState() {
        return frame.pageState;
      },
      getRowText: (r) => frame.rowTexts[r],
      addEventListener: (name, fn) => name === "screenSettled" && settled.push(fn),
      whenSettled: (fn) => fn(),
    },
    view: {
      _articleBoard: null,
      _articleAuthor: null,
      _articleTitle: null,
      flashListHint: (m, ms, level) => hints.push({ m, level }),
    },
    commandQueue: {
      get idle() {
        return queueIdle;
      },
    },
    listSession: fake.listSession,
    aidNavigation: {
      active: false,
      // 完整列表的開文記在 starts，搜尋結果的記在 subStarts。
      openRow(board, row, onEnd) {
        (row.list === "results" ? subStarts : starts).push({ board, ...row, onEnd });
        return true;
      },
    },
  };
  core.shownList = new ShownList(core);
  const next = new NextArticle(core);
  const show = (f, opts) => {
    frame = f;
    fake.show(f, opts);
    if (f.pageState !== 3) {
      core.view._articleBoard = null;
      core.view._articleAuthor = null;
      core.view._articleTitle = null;
      core.buf.pageLines = [];
    }
    settled.forEach((fn) => fn());
  };
  const read = (board, author, title) => {
    core.view._articleBoard = board;
    core.view._articleAuthor = author;
    core.view._articleTitle = title;
    core.buf.pageLines = [[]];
    show(articleScreen());
  };
  return { core, easyReading, next, hints, starts, subStarts, show, read, busyQueue: (v) => (queueIdle = !v) };
}

describe("NextArticle：何時出現", () => {
  test("從完整列表進文章、讀到文末 ⇒ 出現下一篇（取自讀者看到的列表）", () => {
    const { next, show, read } = makeCore();
    show(PAGE());
    read("C_Chat", "alice", "[閒聊] 第一篇");
    expect(next.state.visible).toBe(true);
    expect(next.state.entry).toMatchObject({ num: 102, author: "bob", title: "[問題] 第二篇", recommend: "5" });
  });
  test("下一列被刪 ⇒ 跳過它", () => {
    const { next, show, read } = makeCore();
    show(PAGE());
    read("C_Chat", "bob", "[問題] 第二篇");
    expect(next.state.entry.num).toBe(104);
  });
  // 卡片顯示過黑名單作者的下一篇。列表好讀不開黑名單列（list_row_filter#isUnopenableListText），
  // 卡片要跟使用者在列表上點得開的一樣：跳過它，接著找下一列。
  test("下一列的作者在黑名單 ⇒ 跳過它（不分大小寫）", () => {
    const { core, next, show, read } = makeCore();
    core.view.blacklist = parseBlacklist("Bob");
    show(PAGE());
    read("C_Chat", "alice", "[閒聊] 第一篇");
    expect(next.state.entry.num).toBe(104);
  });
  test("下一列的標題命中標題黑名單 ⇒ 跳過它", () => {
    const { core, next, show, read } = makeCore();
    core.view.titleBlacklist = parseTitleBlacklist("第二篇");
    show(PAGE());
    read("C_Chat", "alice", "[閒聊] 第一篇");
    expect(next.state.entry.num).toBe(104);
  });
  test("黑名單是讀到文末那一刻的設定（看過列表之後才加的也算）", () => {
    const { core, next, show, read } = makeCore();
    show(PAGE());
    core.view.blacklist = parseBlacklist("bob");
    read("C_Chat", "alice", "[閒聊] 第一篇");
    expect(next.state.entry.num).toBe(104);
  });
  test("後面看過的列全被擋、接著就是置底文 ⇒ 終點卡「已無下一篇」（不能點）", () => {
    const { core, next, show, read, starts } = makeCore();
    core.view.blacklist = parseBlacklist("bob\ncarol");
    show(PAGE());
    read("C_Chat", "alice", "[閒聊] 第一篇");
    expect(next.state).toMatchObject({ visible: true, entry: null, end: "last" });
    expect(next.open()).toBe(false);
    expect(starts).toEqual([]);
  });
  test("後面看過的列全被擋，但列表排到畫面最底（看不出盡頭）⇒ 終點卡「已到文末」", () => {
    const { core, next, show, read } = makeCore();
    core.view.blacklist = parseBlacklist("bob");
    const rows = Array.from({ length: ROWS - 4 }, (_, i) =>
      listRow(101 + i, i === 0 ? "alice" : "bob", "[閒聊] 第 " + (101 + i) + " 篇", { cursor: i === 0 })
    );
    show(listScreen(rows));
    read("C_Chat", "alice", "[閒聊] 第 101 篇");
    expect(next.state).toMatchObject({ visible: true, entry: null, end: "unknown" });
  });
  test("錄製中 ⇒ 記下挑了哪篇、跳過誰（結果沒變不重記）", () => {
    const { core, next, show, read } = makeCore();
    const logs = [];
    core.debugRecorder = { log: (tag, info) => logs.push({ tag, info }) };
    core.view.blacklist = parseBlacklist("bob");
    show(PAGE());
    read("C_Chat", "alice", "[閒聊] 第一篇");
    read("C_Chat", "alice", "[閒聊] 第一篇");
    expect(next.state.entry.num).toBe(104);
    expect(logs.filter((l) => l.tag === "nextArticle.pick")).toEqual([
      {
        tag: "nextArticle.pick",
        info: {
          current: 101,
          next: 104,
          skipped: [
            { num: 102, why: "author" },
            { num: 103, why: "deleted" },
          ],
        },
      },
    ]);
  });
  test("下一列是鎖文（開不了）⇒ 跳過它", () => {
    const { next, show, read } = makeCore();
    show(
      listScreen([
        listRow(101, "alice", "[閒聊] 第一篇", { cursor: true }),
        listRow(102, "bob", "[問題] 鎖起來", { push: "--", mark: "鎖" }),
        listRow(103, "carol", "[閒聊] 第三篇"),
      ])
    );
    read("C_Chat", "alice", "[閒聊] 第一篇");
    expect(next.state.entry.num).toBe(103);
  });
  // 使用者回報：最後一篇讀到底什麼都沒有，以為功能壞了 ⇒ 改成明講「已無下一篇」。
  test("最後一篇（下一列是置底文）⇒ 終點卡「已無下一篇」，點了不送鍵", () => {
    const { next, show, read, starts } = makeCore();
    show(PAGE());
    read("C_Chat", "carol", "Re: [閒聊] 第一篇");
    expect(next.state).toMatchObject({ visible: true, entry: null, end: "last" });
    expect(next.open()).toBe(false);
    expect(starts).toEqual([]);
  });
  test("最後一篇（下面是空列，沒有置底文）⇒ 也是「已無下一篇」", () => {
    const { next, show, read } = makeCore();
    show(listScreen([listRow(101, "alice", "[閒聊] 第一篇", { cursor: true })]));
    read("C_Chat", "alice", "[閒聊] 第一篇");
    expect(next.state).toMatchObject({ visible: true, entry: null, end: "last" });
  });
  test("這頁最底一列就是這篇（下一號在還沒看過的頁）⇒「已到文末」；回列表翻過下一頁 ⇒ 換成下一篇", () => {
    const { next, show, read } = makeCore();
    const page1 = Array.from({ length: ROWS - 4 }, (_, i) =>
      listRow(101 + i, "u" + i, "[閒聊] 第 " + (101 + i) + " 篇", { cursor: i === ROWS - 5 })
    );
    show(listScreen(page1));
    read("C_Chat", "u19", "[閒聊] 第 120 篇");
    expect(next.state).toMatchObject({ visible: true, entry: null, end: "unknown" });
    show(listScreen([listRow(121, "zed", "[閒聊] 第 121 篇", { cursor: true }), PINNED_ROW]));
    show(listScreen(page1));
    read("C_Chat", "u19", "[閒聊] 第 120 篇");
    expect(next.state).toMatchObject({ visible: true, end: null });
    expect(next.state.entry.num).toBe(121);
  });
  // CONCEPTS.md "A page changes only when the reader refreshes": a new
  // article past the list's end joins it only by a refresh.
  test("列表讀到底之後有新文章 ⇒ 重新整理之前還是「已無下一篇」，重新整理後才接到新文", () => {
    const { next, show, read } = makeCore();
    show(PAGE()); // 盡頭 104
    read("C_Chat", "carol", "Re: [閒聊] 第一篇");
    expect(next.state).toMatchObject({ entry: null, end: "last" });
    const rows = [
      listRow(101, "alice", "[閒聊] 第一篇"),
      listRow(102, "bob", "[問題] 第二篇"),
      DELETED_ROW(103),
      listRow(104, "carol", "Re: [閒聊] 第一篇", { cursor: true }),
      listRow(105, "dave", "[閒聊] 新文"),
      PINNED_ROW,
    ];
    // PTT paints the new article on the way to another one: not the list shown.
    show(listScreen(rows), { travel: true });
    read("C_Chat", "carol", "Re: [閒聊] 第一篇");
    expect(next.state).toMatchObject({ entry: null, end: "last" });
    show(listScreen(rows), { fresh: true }); // pull-to-refresh on the list
    read("C_Chat", "carol", "Re: [閒聊] 第一篇");
    expect(next.state.entry.num).toBe(105);
  });
  test("還沒讀到文末、反向讀取中、切原生（functionMode）、好讀關 ⇒ 不出現", () => {
    const { next, easyReading, show, read } = makeCore();
    show(PAGE());
    for (const patch of [
      { easyReadingReachedPageEnd: false },
      { _reverse: {} },
      { _functionMode: true },
      { _enabled: false },
    ]) {
      const saved = { ...easyReading };
      Object.assign(easyReading, patch);
      read("C_Chat", "alice", "[閒聊] 第一篇");
      expect(next.state.visible).toBe(false);
      Object.assign(easyReading, saved);
    }
    read("C_Chat", "alice", "[閒聊] 第一篇");
    expect(next.state.visible).toBe(true);
  });
  // Owner decision: an article reached by its code (a jump by AID from
  // another article, the jump sheet, a link) was opened from no list, even
  // when a list of its board was seen and lists it.
  test("用文章代碼跳到的文章（不是從列表開的）⇒ 不出現；回到從列表開的那篇 ⇒ 再出現", () => {
    const t = makeCore();
    let jumped = true;
    t.core.navigationStack = { openedByCode: () => jumped };
    t.show(PAGE());
    t.read("C_Chat", "alice", "[閒聊] 第一篇");
    expect(t.next.state.visible).toBe(false);
    jumped = false;
    t.read("C_Chat", "alice", "[閒聊] 第一篇");
    expect(t.next.state.visible).toBe(true);
  });
  test("別的板、沒看過列表、清單上找不到這篇 ⇒ 不出現", () => {
    let t = makeCore();
    t.show(PAGE());
    t.read("Gossiping", "alice", "[閒聊] 第一篇");
    expect(t.next.state.visible).toBe(false);

    t = makeCore();
    t.read("C_Chat", "alice", "[閒聊] 第一篇");
    expect(t.next.state.visible).toBe(false);

    t = makeCore();
    t.show(PAGE());
    t.read("C_Chat", "dave", "[閒聊] 不在清單上");
    expect(t.next.state.visible).toBe(false);
  });
  // 錄製檔：Android 板 48405，列表「[請益] Pokemon GO一直更新失敗無法安裝」、檔頭「[請益] Pokemon
  // GO一直更新」。PTT 的 T（bbs.c edit_title）只改 .DIR、不改文章檔頭 ⇒ 主題永遠比不上。
  test("改過標題的文章（列表≠檔頭）從列表游標進 ⇒ 照樣出現下一篇", () => {
    const { next, show, read } = makeCore();
    show(PAGE()); // 游標在 102（bob）
    read("C_Chat", "bob", "[問題] 第二");
    expect(next.state.visible).toBe(true);
    expect(next.state.entry.num).toBe(104);
  });
  test("看過列表之後在文章裡換到別篇（原生鍵，沒經過列表）⇒ 舊游標不可信，主題又對不上 ⇒ 不出現", () => {
    const { next, show, read } = makeCore();
    show(PAGE());
    read("C_Chat", "bob", "[問題] 第二");
    read("C_Chat", "bob", "[問題] 我的另一篇");
    expect(next.state.visible).toBe(false);
  });
  test("第一篇沒讀到文末就換篇，第二篇讀到底 ⇒ 仍認得出游標不可信", () => {
    const { next, easyReading, show, read } = makeCore();
    show(PAGE());
    easyReading.easyReadingReachedPageEnd = false;
    read("C_Chat", "bob", "[問題] 第二");
    easyReading.easyReadingReachedPageEnd = true;
    read("C_Chat", "bob", "[問題] 我的另一篇");
    expect(next.state.visible).toBe(false);
  });
  test("回到列表 ⇒ 收起", () => {
    const { next, show, read } = makeCore();
    show(PAGE());
    read("C_Chat", "alice", "[閒聊] 第一篇");
    show(PAGE());
    expect(next.state.visible).toBe(false);
  });
  test("好讀關 ⇒ 不出現", () => {
    prefOverride.enableEasyReading = false;
    try {
      const { next, show, read } = makeCore();
      show(PAGE());
      read("C_Chat", "alice", "[閒聊] 第一篇");
      expect(next.state.visible).toBe(false);
    } finally {
      delete prefOverride.enableEasyReading;
    }
  });
});

describe("NextArticle：點卡片換文", () => {
  test("走 openRow(板, 卡片那一列)：完整列表、那一列的原文與編號；開好了 ⇒ 沒有提示", () => {
    const { next, show, read, starts, hints } = makeCore();
    show(PAGE());
    read("C_Chat", "alice", "[閒聊] 第一篇");
    expect(next.open()).toBe(true);
    expect(starts).toEqual([
      expect.objectContaining({
        board: "C_Chat",
        list: "full",
        num: 102,
        text: listRow(102, "bob", "[問題] 第二篇", { push: " 5", cursor: true }),
      }),
    ]);
    expect(next.state.pending).toBe(true);
    show(PAGE(), { travel: true });
    expect(next.state.visible).toBe(false);
    read("C_Chat", "bob", "[問題] 第二篇");
    starts[0].onEnd({ ok: true });
    expect(next.state.pending).toBe(false);
    expect(hints).toEqual([]);
    // 換過去之後：卡片換成再下一篇。
    read("C_Chat", "bob", "[問題] 第二篇");
    expect(next.state.entry.num).toBe(104);
  });
  // 錄製檔：Browsers 板 24967 → 24968，列表「[-GC-] YOUTUBE影片會瞬間卡頓(更新GPU驅動)」、檔頭
  // 「[-GC-] YOUTUBE影片會瞬間卡頓」。開之前已經在 PTT 的列表上對過那一列，落地後不再拿檔頭比。
  test("下一篇改過標題（列表≠檔頭）⇒ 沒有提示，接著出現再下一篇", () => {
    const { next, show, read, starts, hints } = makeCore();
    show(PAGE());
    read("C_Chat", "alice", "[閒聊] 第一篇");
    next.open();
    read("C_Chat", "bob", "[問題] 第二");
    starts[0].onEnd({ ok: true });
    expect(hints).toEqual([]);
    read("C_Chat", "bob", "[問題] 第二");
    expect(next.state).toMatchObject({ visible: true, entry: expect.objectContaining({ num: 104 }) });
  });
  // A row of the same author and title that was gone and skipped names the
  // article shown as well as the row opened does.
  test("the row opened tells where to read on, not an earlier row of the same author and title", () => {
    const t = makeCore();
    t.show(
      listScreen([
        listRow(101, "alice", "[閒聊] 第一篇", { cursor: true }),
        listRow(102, "bob", "[閒聊] 重複發文"),
        listRow(103, "carol", "[閒聊] 第三篇"),
        listRow(104, "bob", "[閒聊] 重複發文"),
        listRow(105, "dave", "[閒聊] 第五篇"),
        PINNED_ROW,
      ])
    );
    t.read("C_Chat", "carol", "[閒聊] 第三篇");
    t.next.open();
    expect(t.starts[0]).toMatchObject({ num: 104, shown: { num: 104 } });
    t.starts[0].onEnd({ ok: true });
    t.read("C_Chat", "bob", "[閒聊] 重複發文");
    expect(t.next.state.entry.num).toBe(105);
  });
  // One of two adjacent twin articles is gone and nothing says which: the row
  // after both is the next article either way.
  test("opened as one of two adjacent twins: reads on after both; twins apart from each other give no card", () => {
    const run = (rows) => {
      const t = makeCore();
      t.show(listScreen([listRow(101, "alice", "[閒聊] 第一篇", { cursor: true }), ...rows, PINNED_ROW]));
      t.read("C_Chat", "alice", "[閒聊] 第一篇");
      t.next.open();
      const { page, num } = t.starts[0].shown;
      t.core.shownList.entering(page, num, false);
      t.starts[0].onEnd({ ok: true });
      t.read("C_Chat", "bob", "[閒聊] 重複發文");
      return t.next.state;
    };
    const twin = (n) => listRow(n, "bob", "[閒聊] 重複發文");
    expect(run([twin(102), twin(103), listRow(104, "dave", "[閒聊] 第四篇")]).entry.num).toBe(104);
    expect(run([twin(102), listRow(103, "dave", "[閒聊] 第四篇"), twin(104)]).visible).toBe(false);
  });
  test("失敗 ⇒ 清掉開啟中", () => {
    const { next, show, read, starts } = makeCore();
    show(PAGE());
    read("C_Chat", "alice", "[閒聊] 第一篇");
    next.open();
    starts[0].onEnd({ ok: false });
    expect(next.state.pending).toBe(false);
  });
  test("線路忙、換文途中、沒出現 ⇒ 不送", () => {
    const t = makeCore();
    expect(t.next.open()).toBe(false);
    t.show(PAGE());
    t.read("C_Chat", "alice", "[閒聊] 第一篇");
    t.busyQueue(true);
    expect(t.next.open()).toBe(false);
    t.busyQueue(false);
    expect(t.next.open()).toBe(true);
    expect(t.next.open()).toBe(false);
    expect(t.starts).toHaveLength(1);
  });
  test("openRow 拒絕 ⇒ 不留開啟中", () => {
    const t = makeCore();
    t.core.aidNavigation.openRow = () => false;
    t.show(PAGE());
    t.read("C_Chat", "alice", "[閒聊] 第一篇");
    expect(t.next.open()).toBe(false);
    expect(t.next.state.pending).toBe(false);
  });
  test("PTT 每個答案要 4 秒、整段超過 45 秒 ⇒ 照樣開", () => {
    vi.useFakeTimers();
    try {
      const t = makeCore();
      t.show(PAGE());
      t.read("C_Chat", "alice", "[閒聊] 第一篇");
      t.next.open();
      pttAnswers(t.core.pttLine, 60000);
      expect(t.next.state.pending).toBe(true);
      t.starts[0].onEnd({ ok: true });
      expect(t.next.state.pending).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ── 搜尋結果／文摘 ─────────────────────────────────────────────────────────
// C_Chat 搜標題「史萊姆」，從結果開第 317 篇、讀到文末，
// 卡片沒出現（舊版只認完整列表的快照）。原生「看完按空白」在搜尋結果裡是結果的下一筆
// （read.c READ_NEXT 的 crs_ln + 1 走的是子列表的 remap），編號也是結果自己的空間。
describe("NextArticle：搜尋結果裡的下一篇", () => {
  const SEARCH = (rows = null) =>
    listScreen(
      rows || [
        listRow(316, "lity3426", "[26秋] 史萊姆邊吃邊開會 02"),
        listRow(317, "hanx5566", "[閒聊] 持續狩獵史萊姆300年 10月最終卷", { cursor: true }),
        listRow(318, "defenser", "[26秋] 轉生史萊姆 五期 03", { push: "12" }),
      ],
      { caption: SELECT_CAPTION }
    );
  const READ_317 = (t) => t.read("C_Chat", "hanx5566", "[閒聊] 持續狩獵史萊姆300年 10月最終卷");

  test("從搜尋結果進的文章讀到文末 ⇒ 卡片是結果的下一筆", () => {
    const t = makeCore();
    t.show(PAGE()); // 搜尋前看過完整列表：那一份的編號不能拿來用
    t.show(SEARCH());
    READ_317(t);
    expect(t.next.state.visible).toBe(true);
    expect(t.next.state.entry).toMatchObject({ num: 318, author: "defenser", title: "[26秋] 轉生史萊姆 五期 03" });
  });

  test("點卡片走 openRow(板, 搜尋結果那一列)：結果自己的編號、那一列的原文", () => {
    const t = makeCore();
    t.show(SEARCH());
    READ_317(t);
    expect(t.next.open()).toBe(true);
    expect(t.starts).toEqual([]);
    expect(t.subStarts).toEqual([
      expect.objectContaining({
        board: "C_Chat",
        list: "results",
        num: 318,
        text: listRow(318, "defenser", "[26秋] 轉生史萊姆 五期 03", { push: "12" }),
      }),
    ]);
    const { onEnd } = t.subStarts[0];
    // 落地：卡片那篇 ⇒ 沒有提示，接著（結果還有下一筆的話）再出現。
    t.read("C_Chat", "defenser", "[26秋] 轉生史萊姆 五期 03");
    onEnd({ ok: true });
    expect(t.hints).toEqual([]);
    expect(t.next.state.pending).toBe(false);
  });

  // PTT may have left the results by the time the card opens (a jump by
  // article code from the article goes through the board's full list):
  // openRow runs their search again there, so it gets it from the list the
  // reader saw.
  test("點卡片時把這份結果的搜尋一起交給 openRow（PTT 離開結果時重新搜尋）", () => {
    const t = makeCore();
    const search = { board: "C_Chat", filters: [{ kind: "title", value: "史萊姆" }] };
    t.show(SEARCH(), { search });
    READ_317(t);
    expect(t.next.open()).toBe(true);
    expect(t.subStarts).toEqual([expect.objectContaining({ list: "results", num: 318, search })]);
  });

  test("結果的最後一筆（下面是空列）⇒ 終點卡「已無下一篇」，不送鍵", () => {
    const t = makeCore();
    t.show(SEARCH());
    t.read("C_Chat", "defenser", "[26秋] 轉生史萊姆 五期 03");
    expect(t.next.state).toMatchObject({ visible: true, entry: null, end: "last" });
    expect(t.next.open()).toBe(false);
    expect(t.subStarts).toEqual([]);
  });

  test("回過完整列表之後再從那裡開文 ⇒ 跟著完整列表（搜尋結果那一份不再用）", () => {
    const t = makeCore();
    t.show(SEARCH());
    t.show(PAGE());
    t.read("C_Chat", "alice", "[閒聊] 第一篇");
    expect(t.next.state.entry.num).toBe(102);
    t.next.open();
    expect(t.starts).toHaveLength(1);
    expect(t.subStarts).toEqual([]);
  });

  test("換了搜尋條件（同一個編號變成別篇）⇒ 舊結果整份丟掉，不拿舊的下一筆", () => {
    const t = makeCore();
    t.show(SEARCH());
    // 增加條件後的結果（新的搜尋：列表重新讀進來）：317 還在（游標）、318 沒看過；316 換成別篇。
    t.show(
      SEARCH([
        listRow(316, "other", "[問題] 別的條件"),
        listRow(317, "hanx5566", "[閒聊] 持續狩獵史萊姆300年 10月最終卷", { cursor: true }),
      ]),
      { fresh: true }
    );
    READ_317(t);
    // 新結果到 317 就結束（下面是空列）：不拿舊結果的 318。
    expect(t.next.state).toMatchObject({ entry: null, end: "last" });
    expect(t.next.open()).toBe(false);
    expect(t.subStarts).toEqual([]);
  });
});


// ── #361: the list the reader saw, not PTT's list now ──────────────────────
// PTT re-queries search results and renumbers its list while the reader reads.
// The next article is the row after this one in the rows the reader was shown.
describe("NextArticle：跟著讀者看到的列表（#361）", () => {
  const SHOWN = [
    listRow(316, "lity3426", "[26秋] 史萊姆邊吃邊開會 02"),
    listRow(317, "hanx5566", "[閒聊] 持續狩獵史萊姆300年 10月最終卷", { cursor: true }),
    listRow(318, "defenser", "[26秋] 轉生史萊姆 五期 03", { push: "12" }),
    listRow(319, "zzz", "[閒聊] 史萊姆第四篇"),
  ];
  // PTT's results now: an article joined them after the search, renumbering every later one.
  const REQUERIED = [
    listRow(316, "lity3426", "[26秋] 史萊姆邊吃邊開會 02"),
    listRow(317, "hanx5566", "[閒聊] 持續狩獵史萊姆300年 10月最終卷"),
    listRow(318, "newbie", "[閒聊] 剛發的史萊姆", { cursor: true }),
    listRow(319, "defenser", "[26秋] 轉生史萊姆 五期 03", { push: "12" }),
    listRow(320, "zzz", "[閒聊] 史萊姆第四篇"),
  ];
  const results = (rows) => listScreen(rows, { caption: SELECT_CAPTION });

  test("搜尋結果在搜尋之後多了一篇：PTT 換文途中畫的結果不算，下一篇照讀者看到的那幾列走，連開幾篇都一樣", () => {
    const t = makeCore();
    t.show(results(SHOWN));
    t.read("C_Chat", "hanx5566", "[閒聊] 持續狩獵史萊姆300年 10月最終卷");
    expect(t.next.state.entry).toMatchObject({ num: 318, author: "defenser" });
    t.next.open();
    // openRow walks PTT's re-queried results (← then locate): pages nobody is shown.
    t.show(results(REQUERIED), { travel: true });
    t.read("C_Chat", "defenser", "[26秋] 轉生史萊姆 五期 03");
    t.subStarts[0].onEnd({ ok: true });
    t.read("C_Chat", "defenser", "[26秋] 轉生史萊姆 五期 03");
    // Not "newbie" (PTT's 318 now), and the row after defenser in the shown list.
    expect(t.next.state.entry).toMatchObject({ num: 319, author: "zzz" });
    t.next.open();
    expect(t.subStarts[1]).toMatchObject({ list: "results", num: 319, text: SHOWN[3] });
    t.show(results(REQUERIED), { travel: true });
    t.read("C_Chat", "zzz", "[閒聊] 史萊姆第四篇");
    t.subStarts[1].onEnd({ ok: true });
    t.read("C_Chat", "zzz", "[閒聊] 史萊姆第四篇");
    // The shown results end after zzz (a blank row below it): PTT's list is not asked.
    expect(t.next.state).toMatchObject({ visible: true, entry: null, end: "last" });
  });

  test("完整列表：PTT 刪文重新編號，下一篇照讀者看到的那幾列（不是 PTT 現在的下一號）", () => {
    const t = makeCore();
    t.show(PAGE());
    t.read("C_Chat", "alice", "[閒聊] 第一篇");
    t.next.open();
    // PTT's list on the way: an article above was deleted and bob moved up to
    // 101, carol to 103; dave posted 104. Nobody is shown this page.
    t.show(
      listScreen([
        listRow(101, "bob", "[問題] 第二篇", { cursor: true }),
        DELETED_ROW(102),
        listRow(103, "carol", "Re: [閒聊] 第一篇"),
        listRow(104, "dave", "[閒聊] 新文"),
      ]),
      { travel: true }
    );
    t.read("C_Chat", "bob", "[問題] 第二篇");
    t.starts[0].onEnd({ ok: true });
    t.read("C_Chat", "bob", "[問題] 第二篇");
    expect(t.next.state.entry).toMatchObject({ num: 104, author: "carol" });
    t.next.open();
    // The number is only where locate starts; the row is carol's as shown.
    expect(t.starts[1]).toMatchObject({ num: 104, text: listRow(104, "carol", "Re: [閒聊] 第一篇", { push: "爆" }) });
  });

  test("文章底下那一層列表（手機，返回會露出來的那一層）優先於最後看過的列表", () => {
    const t = makeCore();
    t.show(PAGE());
    const kept = heldPage(
      [
        [101, listRow(101, "alice", "[閒聊] 第一篇")],
        [102, listRow(102, "erin", "[閒聊] 層裡的下一篇")],
      ],
      { selectedNum: 101 }
    );
    t.core.navigationStack = { articleListLayer: () => ({ listPage: { session: kept } }) };
    t.read("C_Chat", "alice", "[閒聊] 第一篇");
    expect(t.next.state.entry).toMatchObject({ num: 102, author: "erin" });
    // Another board's layer is not this article's list.
    t.core.navigationStack = { articleListLayer: () => ({ listPage: { session: { ...kept, boardName: "Gossiping" } } }) };
    t.read("C_Chat", "alice", "[閒聊] 第一篇");
    expect(t.next.state.entry).toMatchObject({ num: 102, author: "bob" });
  });

  test("openRow 的編號是 PTT 讀進那一列時的編號（列表編號扣掉位移）", () => {
    const t = makeCore();
    const page = heldPage(
      [
        [101, listRow(99, "alice", "[閒聊] 第一篇")],
        [102, listRow(100, "bob", "[問題] 第二篇")],
      ],
      { selectedNum: 101, numberOffset: 2 }
    );
    t.core.navigationStack = { articleListLayer: () => ({ listPage: { session: page } }) };
    t.read("C_Chat", "alice", "[閒聊] 第一篇");
    t.next.open();
    expect(t.starts[0]).toMatchObject({ num: 100, text: listRow(100, "bob", "[問題] 第二篇") });
  });
});

// ── A row PTT no longer lists ──────────────────────────────────────────────
// aid_navigation holds this article quietly (quietGone) and PTT stays on its
// list; the card skips to the row after the gone one at once, at most
// GONE_SKIP_MAX rows per pull, with a hint counting them once one opens.
describe("NextArticle：卡片那一列 PTT 已經沒有了 ⇒ 略過，開下一列", () => {
  const LONG = () =>
    listScreen([
      listRow(101, "alice", "[閒聊] 第一篇", { cursor: true }),
      listRow(102, "bob", "[問題] 第二篇"),
      listRow(103, "carol", "[閒聊] 第三篇"),
      listRow(104, "dave", "[閒聊] 第四篇"),
      listRow(105, "erin", "[閒聊] 第五篇"),
      listRow(106, "frank", "[閒聊] 第六篇"),
      PINNED_ROW,
    ]);

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function heldCore(frame, author, title) {
    const t = makeCore();
    const hold = { held: false, cover: null, recovered: vi.fn(() => Object.assign(hold, { held: false, cover: null })), retryWith: vi.fn() };
    t.core.articleHold = hold;
    t.show(frame);
    t.read("C_Chat", author, title);
    // aid_navigation._fail: the article is held quietly (a cover up), then
    // the run ends; the card's next open starts on the next timer turn.
    const gone = (i) => {
      Object.assign(hold, { held: true, cover: { el: null, appendEnd: () => {} } });
      t.starts[i].onEnd({ ok: false, missed: true });
      vi.advanceTimersByTime(0);
    };
    return { ...t, hold, gone };
  }
  const goneNotices = (t) => t.hints.filter((h) => h.m === i18n("stack_articleGone"));
  const skippedHint = (n) => i18n("next_article_skipped_gone").replace("{0}", String(n));

  test("被刪的那列略過，馬上開下一列；開成功後提示略過了幾篇（不是錯誤）", () => {
    const t = heldCore(LONG(), "alice", "[閒聊] 第一篇");
    expect(t.next.open()).toBe(true);
    expect(t.starts[0]).toMatchObject({ num: 102, quietGone: true });
    // The card's row with its context in the list the reader saw, which tells
    // twin articles apart (twin_rows.js).
    const { around } = t.starts[0];
    expect(around.keys[around.at]).toBe(rowIdentity(t.starts[0].text).key);
    t.gone(0);
    expect(t.starts[1]).toMatchObject({ list: "full", num: 103, text: listRow(103, "carol", "[閒聊] 第三篇") });
    expect(t.hold.recovered).toHaveBeenCalledTimes(1);
    expect(t.next.state.pending).toBe(true);
    t.starts[1].onEnd({ ok: true });
    expect(t.hints.at(-1)).toEqual({ m: skippedHint(1), level: undefined });
    expect(goneNotices(t)).toHaveLength(0);
  });

  test("連續好幾列都沒了 ⇒ 一直略過，提示算總數", () => {
    const t = heldCore(LONG(), "alice", "[閒聊] 第一篇");
    t.next.open();
    t.gone(0);
    t.gone(1);
    expect(t.starts.map((s) => s.num)).toEqual([102, 103, 104]);
    t.starts[2].onEnd({ ok: true });
    expect(t.hints.at(-1).m).toBe(skippedHint(2));
  });

  test("一次拉最多略過 3 列：第 4 列也沒了 ⇒ 停在這篇、錯誤提示，卡片給下一列；再拉一次重新算", () => {
    const t = heldCore(LONG(), "alice", "[閒聊] 第一篇");
    t.next.open();
    t.gone(0);
    t.gone(1);
    t.gone(2);
    t.gone(3);
    expect(t.starts.map((s) => s.num)).toEqual([102, 103, 104, 105]);
    expect(t.next.state).toMatchObject({ visible: true, pending: false, entry: expect.objectContaining({ num: 106 }) });
    expect(goneNotices(t)).toEqual([{ m: i18n("stack_articleGone"), level: HINT_ERROR }]);
    // PTT's list settles under the held article: the card stays.
    t.show(listScreen([listRow(105, "erin", "[閒聊] 第五篇", { cursor: true })]), { travel: true });
    expect(t.next.state.entry.num).toBe(106);
    const before = t.hints.length;
    expect(t.next.open()).toBe(true);
    expect(t.starts[4]).toMatchObject({ num: 106 });
    expect(t.hold.recovered).toHaveBeenCalledTimes(4);
    t.starts[4].onEnd({ ok: true });
    // A new pull: nothing skipped this time, no hint.
    expect(t.hints.slice(before)).toEqual([]);
  });

  test("略過到列表讀到的最後一列 ⇒ 終點卡、錯誤提示", () => {
    const t = heldCore(PAGE(), "bob", "[問題] 第二篇");
    t.next.open();
    t.gone(0);
    expect(t.starts).toHaveLength(1);
    expect(t.next.state).toMatchObject({ visible: true, entry: null, end: "last" });
    expect(goneNotices(t)).toHaveLength(1);
  });

  test("別人的 hold（不是這張卡的）⇒ 照樣擋，不送", () => {
    const t = heldCore(LONG(), "alice", "[閒聊] 第一篇");
    t.next.open();
    [0, 1, 2, 3].forEach(t.gone);
    t.hold.cover = { el: null, appendEnd: () => {} }; // another operation's hold now
    expect(t.next.open()).toBe(false);
    expect(t.starts).toHaveLength(4);
  });

  test("hold 被重新整理放掉 ⇒ 卡片回到一般規則（列表上收起）", () => {
    const t = heldCore(LONG(), "alice", "[閒聊] 第一篇");
    t.next.open();
    [0, 1, 2, 3].forEach(t.gone);
    Object.assign(t.hold, { held: false, cover: null });
    t.show(LONG());
    expect(t.next.state.visible).toBe(false);
  });

  // The run that found the row gone may still be ending when the skip's
  // open comes, or another operation may hold the wire: the skip waits under
  // its veil, then opens; it never ends silently.
  test("略過時線路還忙 ⇒ 遮罩不拿、不提示，線路空了就開下一列", () => {
    const t = heldCore(LONG(), "alice", "[閒聊] 第一篇");
    t.next.open();
    t.busyQueue(true);
    t.core.aidNavigation.active = true;
    t.gone(0);
    pttAnswers(t.core.pttLine, 12000);
    expect(t.starts).toHaveLength(1);
    expect(t.hints).toEqual([]);
    expect(t.hold.retryWith).not.toHaveBeenCalled();
    t.core.aidNavigation.active = false;
    vi.advanceTimersByTime(200);
    expect(t.starts).toHaveLength(1);
    t.busyQueue(false);
    vi.advanceTimersByTime(100);
    expect(t.starts[1]).toMatchObject({ num: 103, quietGone: true });
    t.starts[1].onEnd({ ok: true });
    expect(t.hints.at(-1).m).toBe(skippedHint(1));
    expect(goneNotices(t)).toHaveLength(0);
  });

  test("線路忙著、PTT 沒有回應 ⇒ 停在這篇、錯誤提示，下拉重新整理重開這篇", () => {
    const t = heldCore(LONG(), "alice", "[閒聊] 第一篇");
    t.next.open();
    t.busyQueue(true);
    t.gone(0);
    vi.advanceTimersByTime(SILENCE_MS + 100);
    expect(t.starts).toHaveLength(1);
    expect(goneNotices(t)).toEqual([{ m: i18n("stack_articleGone"), level: HINT_ERROR }]);
    expect(t.hold.retryWith).toHaveBeenCalledWith(expect.any(Function));
    expect(t.next.state).toMatchObject({ visible: true, pending: false, entry: expect.objectContaining({ num: 103 }) });
    // The pull-to-refresh retry opens this article again by its row.
    t.busyQueue(false);
    t.hold.retryWith.mock.calls[0][0]();
    expect(t.starts[1]).toMatchObject({ list: "full", num: 101, text: listRow(101, "alice", "[閒聊] 第一篇", { cursor: true }) });
  });

  test("等線路時讀者已經離開這篇（返回放掉了 hold）⇒ 不再開，不提示", () => {
    const t = heldCore(LONG(), "alice", "[閒聊] 第一篇");
    t.next.open();
    t.busyQueue(true);
    t.gone(0);
    Object.assign(t.hold, { held: false, cover: null });
    t.busyQueue(false);
    vi.advanceTimersByTime(SILENCE_MS + 100);
    expect(t.starts).toHaveLength(1);
    expect(goneNotices(t)).toHaveLength(0);
  });

  test("其他失敗（分不出是哪一篇、逾時）⇒ 不略過、不改卡片", () => {
    const t = heldCore(PAGE(), "alice", "[閒聊] 第一篇");
    t.next.open();
    Object.assign(t.hold, { held: true, cover: { el: null, appendEnd: () => {} } });
    t.starts[0].onEnd({ ok: false });
    vi.advanceTimersByTime(0);
    expect(t.starts).toHaveLength(1);
    expect(t.next.state.entry.num).toBe(102);
    expect(t.next.open()).toBe(false);
  });
});

// ── Back during the open (#361, docs/next-article.md "Back during the open") ──
// A Back made while the next article opens leaves for the list below at once
// (article_gestures.js#leaveHeld): the article is held, the run in flight
// opens nothing more (aid_navigation.js#abandon), and the exit's Back waits
// for the open to settle (its OpenOwner, whenAbandonSettled): 'left' when PTT
// shows the list below, 'elsewhere' when it shows another screen, 'failed' when
// it did not answer (#454).
// real-input: tests/e2e/offline/mobile_next_article_back.offline.spec.js
describe("NextArticle：開下一篇途中按返回", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const BELOW = { layer: {}, board: "C_Chat", list: "full" };
  function backCore() {
    const t = makeCore();
    const backs = [];
    const hold = {
      held: false,
      cover: null,
      hold: vi.fn((o) => Object.assign(hold, { held: true, cover: { el: null, appendEnd: () => {} }, opts: o })),
      layerBelow: () => (hold.held ? BELOW : null),
      // Whether PTT shows that list (article_hold.js#listBelow).
      onList: false,
      listBelow: vi.fn((below) => (hold.onList ? below : null)),
      backToList: vi.fn((below, onList, onFail) => backs.push({ onList, onFail })),
      recovered: vi.fn(() => Object.assign(hold, { held: false, cover: null })),
      retryWith: vi.fn(),
    };
    t.core.articleHold = hold;
    t.core.aidNavigation.abandon = vi.fn(() => t.core.aidNavigation.active);
    t.show(PAGE());
    t.read("C_Chat", "alice", "[閒聊] 第一篇");
    return { ...t, hold, backs };
  }

  test("沒在開 ⇒ 不接", () => {
    const t = backCore();
    expect(t.next.opening).toBe(false);
    expect(t.next.abandon()).toBe(null);
    expect(t.hold.hold).not.toHaveBeenCalled();
  });

  test("PTT 還在路上 ⇒ hold 住這篇（不當 bug、不提示）、叫停這一趟；停在列表上 ⇒ 不送鍵就結束", () => {
    const t = backCore();
    expect(t.next.open()).toBe(true);
    t.core.aidNavigation.active = true;
    expect(t.next.opening).toBe(true);
    const owner = t.next.abandon();
    expect(owner).toBeInstanceOf(OpenOwner);
    expect(owner.pending).toBe(true);
    expect(t.hold.opts).toMatchObject({ source: "nextArticle", bug: false, quiet: true, parked: true });
    expect(t.core.aidNavigation.abandon).toHaveBeenCalledTimes(1);
    expect(t.next.opening).toBe(false);
    const after = vi.fn();
    expect(t.next.whenAbandonSettled(after)).toBe(true);
    const before = t.hints.length;
    t.core.aidNavigation.active = false;
    t.hold.onList = true;
    t.starts[0].onEnd({ ok: false, error: "abandoned" });
    expect(after).toHaveBeenCalledWith({ on: "left" });
    expect(t.hold.listBelow).toHaveBeenCalledWith(BELOW);
    expect(t.hold.backToList).not.toHaveBeenCalled();
    expect(t.hold.recovered).not.toHaveBeenCalled();
    expect(t.hints.slice(before)).toEqual([]);
    expect(t.next.state.pending).toBe(false);
    expect(t.next.whenAbandonSettled(() => {})).toBe(false);
  });

  test("Enter 已經送出、文章開了 ⇒ ← 回列表，PTT 回到列表才放行", () => {
    const t = backCore();
    t.next.open();
    t.core.aidNavigation.active = true;
    t.next.abandon();
    const after = vi.fn();
    t.next.whenAbandonSettled(after);
    t.core.aidNavigation.active = false;
    t.starts[0].onEnd({ ok: false, error: "abandoned", opened: true });
    expect(t.hold.backToList).toHaveBeenCalledWith(BELOW, expect.any(Function), expect.any(Function));
    expect(after).not.toHaveBeenCalled();
    // The article PTT shows until then is no page the reader reached.
    expect(t.next.leaving).toBe(true);
    t.hold.onList = true;
    t.backs[0].onList();
    expect(after).toHaveBeenCalledWith({ on: "left" });
    expect(t.next.leaving).toBe(false);
  });

  // The Back's handoff has hidden the list layer from the hold by then
  // (article_hold.js#layerBelow): the list read at the Back is used.
  test("Back 之後 handoff 已經把列表層藏起來 ⇒ 仍用按返回時的列表送 ← 回去", () => {
    const t = backCore();
    t.next.open();
    t.core.aidNavigation.active = true;
    t.next.abandon();
    t.hold.layerBelow = () => null;
    t.core.aidNavigation.active = false;
    t.starts[0].onEnd({ ok: false, error: "abandoned", opened: true });
    expect(t.hold.backToList).toHaveBeenCalledWith(BELOW, expect.any(Function), expect.any(Function));
  });

  test.each([
    ["PTT 停在別的畫面", "miss", "elsewhere"],
    ["PTT 沒回應", "timeout", "failed"],
  ])("← 之後%s ⇒ 不算回到列表", (_, reason, on) => {
    const t = backCore();
    t.next.open();
    t.core.aidNavigation.active = true;
    const owner = t.next.abandon();
    const after = vi.fn();
    owner.whenAbandonSettled(after);
    t.core.aidNavigation.active = false;
    t.starts[0].onEnd({ ok: false, error: "abandoned", opened: true });
    t.backs[0].onFail(reason);
    expect(after).toHaveBeenCalledWith({ on });
    expect(owner.pending).toBe(false);
    expect(t.next.whenAbandonSettled(() => {})).toBe(false);
  });

  // PTT left the open's last key (its Enter) unanswered: the screen shown
  // predates it, so one repaint asks where PTT is before anything is decided.
  function unanswered() {
    const t = backCore();
    const probes = [];
    t.core.commandQueue.enqueue = vi.fn((cmd) => probes.push(cmd));
    t.next.open();
    t.core.aidNavigation.active = true;
    const owner = t.next.abandon();
    const after = vi.fn();
    owner.whenAbandonSettled(after);
    t.core.aidNavigation.active = false;
    t.hold.onList = true;
    t.starts[0].onEnd({ ok: false, error: "已離開", unanswered: true });
    expect(after).not.toHaveBeenCalled();
    expect(probes).toHaveLength(1);
    expect(probes[0]).toMatchObject({ keys: "", fullRepaint: true });
    return { ...t, probes, after };
  }

  test("PTT 沒回應最後一鍵 ⇒ 先重畫一次看 PTT 在哪；PTT 其實開了那篇 ⇒ ← 回列表再結算", () => {
    const t = unanswered();
    t.hold.onList = false;
    t.probes[0].onDone({ article: true });
    expect(t.hold.backToList).toHaveBeenCalledWith(BELOW, expect.any(Function), expect.any(Function));
    t.hold.onList = true;
    t.backs[0].onList();
    expect(t.after).toHaveBeenCalledWith({ on: "left" });
  });

  test("PTT 沒回應最後一鍵 ⇒ 重畫後 PTT 在列表上 ⇒ 不送 ←，結算 left", () => {
    const t = unanswered();
    t.probes[0].onDone({ article: false });
    expect(t.hold.backToList).not.toHaveBeenCalled();
    expect(t.after).toHaveBeenCalledWith({ on: "left" });
  });

  test("PTT 沒回應最後一鍵 ⇒ 重畫後 PTT 在別的畫面 ⇒ 不送 ←，結算 elsewhere", () => {
    const t = unanswered();
    t.hold.onList = false;
    t.probes[0].onDone({ article: false });
    expect(t.hold.backToList).not.toHaveBeenCalled();
    expect(t.after).toHaveBeenCalledWith({ on: "elsewhere" });
  });

  test("PTT 連重畫都不回 ⇒ 畫面是舊的、不算停在列表上，結算 failed、不送 ←", () => {
    const t = unanswered();
    t.probes[0].onFail("timeout");
    expect(t.hold.backToList).not.toHaveBeenCalled();
    expect(t.after).toHaveBeenCalledWith({ on: "failed" });
  });

  test("略過被刪的那列、下一列還沒開 ⇒ 不再開，馬上放行", () => {
    const t = backCore();
    t.next.open();
    t.core.aidNavigation.active = true;
    // aid_navigation._fail: the article is held quietly, then the run ends.
    Object.assign(t.hold, { held: true, cover: { el: null, appendEnd: () => {} } });
    t.core.aidNavigation.active = false;
    t.starts[0].onEnd({ ok: false, missed: true });
    expect(t.next.opening).toBe(true);
    expect(t.next.abandon()).toBeInstanceOf(OpenOwner);
    expect(t.core.aidNavigation.abandon).not.toHaveBeenCalled();
    expect(t.hold.hold).not.toHaveBeenCalled();
    expect(t.next.whenAbandonSettled(() => {})).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(t.starts).toHaveLength(1);
  });

  // PTT's rows just written are not decoded yet, and look like no list (#433).
  test("按返回時 PTT 的重畫還沒進畫面 ⇒ 等畫面穩定才判斷 PTT 在不在列表上", () => {
    const t = backCore();
    t.next.open();
    Object.assign(t.hold, { held: true, cover: { el: null, appendEnd: () => {} } });
    t.starts[0].onEnd({ ok: false, missed: true });
    const settles = [];
    t.core.buf.whenSettled = (fn) => settles.push(fn);
    const owner = t.next.abandon();
    const after = vi.fn();
    owner.whenAbandonSettled(after);
    expect(after).not.toHaveBeenCalled();
    t.hold.onList = true;
    settles.forEach((fn) => fn());
    expect(after).toHaveBeenCalledWith({ on: "left" });
  });

  // The connection may close first: the settle then comes late, and is the
  // earlier Back's alone.
  test("等畫面穩定的途中又開一篇、又按返回 ⇒ 晚到的穩定只結算前一次，不碰後一次", () => {
    const t = backCore();
    t.next.open();
    Object.assign(t.hold, { held: true, cover: { el: null, appendEnd: () => {} } });
    t.starts[0].onEnd({ ok: false, missed: true });
    const settles = [];
    t.core.buf.whenSettled = (fn) => settles.push(fn);
    const first = t.next.abandon();
    expect(first.pending).toBe(true);
    Object.assign(t.hold, { held: false, cover: null });
    t.next.open();
    t.core.aidNavigation.active = true;
    const second = t.next.abandon();
    expect(second).toBeInstanceOf(OpenOwner);
    settles.forEach((fn) => fn());
    expect(first.result).toEqual({ on: "elsewhere" });
    expect(second.pending).toBe(true);
  });

  test("下拉重新整理重開這篇的途中 ⇒ 叫停，不放掉 hold", () => {
    const t = backCore();
    t.next.open();
    Object.assign(t.hold, { held: true, cover: { el: null, appendEnd: () => {} } });
    t.starts[0].onEnd({ ok: false });
    t.hold.retryWith.mock.calls.at(-1)[0]();
    t.core.aidNavigation.active = true;
    expect(t.next.opening).toBe(true);
    expect(t.next.abandon()).toBeInstanceOf(OpenOwner);
    expect(t.core.aidNavigation.abandon).toHaveBeenCalledTimes(1);
    t.core.aidNavigation.active = false;
    t.starts[1].onEnd({ ok: false, error: "abandoned" });
    expect(t.hold.recovered).not.toHaveBeenCalled();
    expect(t.hold.held).toBe(true);
  });
});
