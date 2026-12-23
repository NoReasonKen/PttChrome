// Where an article stands in a list (src/js/article_position.js): found,
// absent or unsure, on PTT's page before Enter goes out (findOnPttPage) and in
// the list the reader saw once the article shows (findInShownList). Rows
// follow bbs.c#readdoent's columns.
import { placeOf, placeOfRow, findOnPttPage, findInShownList, postedAt } from "../../src/js/article_position";
import { listEntryOf } from "../../src/js/split_reader";
import { rowIdentity } from "../../src/js/row_identity";

const listRow = (num, author, title, date = "11/20") =>
  `${String(num).padStart(7)} + ${date.padStart(6)} ${author.padEnd(13)}${title.startsWith("Re: ") ? "R: " + title.slice(4) : "□ " + title}`;
const DELETED = num => `${String(num).padStart(7)}   11/20 -            □ (本文已被刪除) [someone]`;

// PTT's page of `rows` ([author, title, date] each, null a blank row), numbered from
// `first`, the cursor on row `cursor` of them.
function pttPage(rows, first = 101, cursor = 0) {
  const rowTexts = ["title", "keys", "columns"];
  rows.forEach((r, i) => rowTexts.push(r == null ? "" : r === "gone" ? DELETED(first + i) : listRow(first + i, ...r)));
  rowTexts.push(" 文章列表 ");
  return { rowTexts, rows: rowTexts.length, curY: 3 + cursor };
}
const u = name => ["u" + name, "[Talk] " + name];
const uniq = (prefix, n) => Array.from({ length: n }, (_, i) => u(prefix + i));
const placeIn = (rows, at) => placeOf(rows.map((r, i) => (r === "gone" ? DELETED(101 + i) : listRow(101 + i, ...r))), at);
const ME = ["dave", "[Talk] Mine"];

describe("findOnPttPage: the row before Enter", () => {
  const seen = [...uniq("a", 5), ME, ...uniq("b", 5)];
  const place = placeIn(seen, 5);

  test("found by its identity, whatever its number is now", () => {
    expect(findOnPttPage(place, pttPage(seen))).toEqual({ found: "row", y: 8, num: 106, sure: true });
    // Two articles above it were deleted, one joined below.
    const now = [...uniq("a", 5).slice(2), ME, u("new"), ...uniq("b", 5)];
    expect(findOnPttPage(place, pttPage(now))).toEqual({ found: "row", y: 6, num: 104, sure: true });
  });

  test("absent on a page without it: nothing says it stands elsewhere", () => {
    expect(findOnPttPage(place, pttPage([...uniq("a", 5), ...uniq("b", 5)]))).toEqual({ found: "absent", elsewhere: null, gone: true });
    expect(findOnPttPage(place, pttPage([...uniq("a", 5), "gone", ...uniq("b", 5)]))).toEqual({ found: "absent", elsewhere: null, gone: true });
  });

  test("a row deleted and posted again at the end is refused: it is another article", () => {
    const now = [...uniq("a", 5), ...uniq("b", 5), ME];
    expect(findOnPttPage(place, pttPage(now))).toEqual({ found: "absent", elsewhere: "repost", gone: true });
  });

  test("two neighbours deleted and posted again at the end do not refuse a row that never moved", () => {
    const [a0, a1, a2, a3, a4] = uniq("a", 5);
    const now = [a0, a1, a2, ME, ...uniq("b", 5), a3, a4];
    expect(findOnPttPage(place, pttPage(now))).toMatchObject({ found: "row", num: 104, sure: true });
  });

  test("one article on the wrong side is not enough to refuse a row", () => {
    const now = [...uniq("a", 5), u("b0"), ME];
    expect(findOnPttPage(place, pttPage(now))).toMatchObject({ found: "row", num: 107 });
  });

  test("the row alone, without the list the reader saw: a single match is it, two are unsure", () => {
    const alone = placeOfRow(rowIdentity(listRow(9, ...ME)));
    expect(findOnPttPage(alone, pttPage(seen))).toMatchObject({ found: "row", num: 106, sure: true });
    expect(findOnPttPage(alone, pttPage([ME, u("x"), ME]))).toEqual({ found: "unsure" });
  });

  test("a row that shows no article has no place", () => {
    expect(placeOf([DELETED(101)], 0)).toBe(null);
  });

  // PTT keeps the order of its rows: between the articles that stood on
  // either side of it, or nowhere.
  describe("its place shown empty: gone from every page", () => {
    const without = seen.filter(r => r !== ME);

    test("when the articles on both sides of it are on the page", () => {
      expect(findOnPttPage(place, pttPage(without))).toEqual({ found: "absent", elsewhere: null, gone: true });
      expect(findOnPttPage(place, pttPage([...uniq("a", 5), u("new"), ...uniq("b", 5)]))).toMatchObject({ gone: true });
    });

    test("a neighbour that left or was retitled only widens the place", () => {
      const rows = change => without.flatMap((r, i) => (i in change ? change[i] : [r]));
      for (const change of [{ 4: [] }, { 5: [] }, { 4: [["ua4", "[Talk] New name"]], 5: ["gone"] }]) {
        expect(findOnPttPage(place, pttPage(rows(change)))).toMatchObject({ found: "absent", gone: true });
        const still = rows({ ...change, 5: [ME, ...(change[5] || [without[5]])] });
        expect(findOnPttPage(place, pttPage(still))).toMatchObject({ found: "row", sure: true });
      }
    });

    test("not when the page ends before the next article, or the order there is no longer the reader's", () => {
      expect(findOnPttPage(place, pttPage(uniq("a", 5)))).toMatchObject({ found: "absent", gone: false });
      expect(findOnPttPage(place, pttPage(uniq("b", 5)))).toMatchObject({ found: "absent", gone: false });
      expect(findOnPttPage(place, pttPage([...uniq("a", 4), ...uniq("b", 5), u("a4")]))).toMatchObject({ found: "absent", gone: false });
      expect(findOnPttPage(placeOfRow(rowIdentity(listRow(1, ...ME))), pttPage(without))).toMatchObject({ gone: false });
    });
  });

  describe("twin articles", () => {
    const between = [...uniq("a", 5), ME, ...uniq("b", 6), ME, ...uniq("c", 5)];
    const twins = [5, 12].map(at => placeIn(between, at));

    test("both on PTT's page: the one tapped is told apart by the articles between them", () => {
      expect(findOnPttPage(twins[0], pttPage(between))).toMatchObject({ found: "row", num: 106, sure: true });
      expect(findOnPttPage(twins[1], pttPage(between))).toMatchObject({ found: "row", num: 113, sure: true });
    });

    test("the other one alone on PTT's page is refused, as twins", () => {
      const now = between.slice(0, 12);
      expect(findOnPttPage(twins[1], pttPage(now))).toMatchObject({ found: "absent", elsewhere: "twin" });
      expect(findOnPttPage(twins[0], pttPage(now))).toMatchObject({ found: "row", num: 106, sure: true });
    });

    test("one article between them is enough to tell which one is left", () => {
      const pair = [...uniq("a", 5), ME, u("x"), ME, ...uniq("b", 5)];
      const [first, second] = [5, 7].map(at => placeIn(pair, at));
      const firstGone = [...uniq("a", 5), u("x"), ME, ...uniq("b", 5)];
      const secondGone = [...uniq("a", 5), ME, u("x"), ...uniq("b", 5)];
      expect(findOnPttPage(first, pttPage(firstGone))).toMatchObject({ found: "absent", elsewhere: "twin" });
      expect(findOnPttPage(second, pttPage(firstGone))).toMatchObject({ found: "row", num: 107, sure: true });
      expect(findOnPttPage(first, pttPage(secondGone))).toMatchObject({ found: "row", num: 106, sure: true });
      expect(findOnPttPage(second, pttPage(secondGone))).toMatchObject({ found: "absent", elsewhere: "twin" });
    });

    test("one of three whose place is empty is gone, not another of them", () => {
      const three = [...uniq("a", 3), ME, u("x"), ME, u("y"), ME, ...uniq("b", 3)];
      const now = three.filter((_, i) => i !== 5);
      expect(findOnPttPage(placeIn(three, 5), pttPage(now))).toEqual({ found: "absent", elsewhere: "twin", gone: true });
    });

    test("adjacent twins with one gone: the one left opens, but nobody knows which it is", () => {
      const pair = [...uniq("a", 5), ME, ME, ...uniq("b", 5)];
      const now = [...uniq("a", 5), ME, ...uniq("b", 5)];
      for (const at of [5, 6])
        expect(findOnPttPage(placeIn(pair, at), pttPage(now))).toEqual({ found: "row", y: 8, num: 106, sure: false });
    });

    test("three where the reader saw two, side by side: unsure", () => {
      const pair = [...uniq("a", 5), ME, ME, ...uniq("b", 5)];
      const now = [...uniq("a", 5), ME, ME, ME, ...uniq("b", 5)];
      expect(findOnPttPage(placeIn(pair, 5), pttPage(now))).toEqual({ found: "unsure" });
    });
  });
});

describe("findInShownList: the row of the article shown", () => {
  // The rows of the list the reader left, `at` their place on the frame.
  const listOf = (texts, leftAt) => ({ entries: texts.map((text, i) => ({ ...listEntryOf(text), at: 3 + i })), leftAt });
  const nums = got => (got.found === "row" ? got.row.num : got.found === "unsure" ? got.rows.map(r => r.num) : null);
  const openedAt = (texts, num, sure = true) => {
    const text = texts.find(t => listEntryOf(t).num === num);
    return { opened: { num, key: rowIdentity(text).key, sure } };
  };

  describe("the row PTT confirmed and entered", () => {
    test("is the article, whatever title its header still has", () => {
      const texts = [listRow(1, "alice", "[Talk] One"), listRow(2, "bob", "[Talk] New title"), listRow(3, "carol", "[Talk] Three")];
      const got = findInShownList(listOf(texts), { author: "Bob", title: "[Talk] Old title" }, openedAt(texts, 2));
      expect(got).toMatchObject({ found: "row" });
      expect(nums(got)).toBe(2);
    });

    test("not another article of the author whose title equals the header's", () => {
      const texts = [listRow(1, "bob", "[Talk] Old title"), listRow(2, "bob", "[Talk] New title")];
      expect(nums(findInShownList(listOf(texts), { author: "bob", title: "[Talk] Old title" }, openedAt(texts, 2)))).toBe(2);
    });

    test("not a gone row of the same author and title that was skipped", () => {
      const texts = [listRow(1, "bob", "[Talk] Same"), listRow(2, "eve", "[Talk] Else"), listRow(3, "bob", "[Talk] Same")];
      expect(nums(findInShownList(listOf(texts), { author: "bob", title: "[Talk] Same" }, openedAt(texts, 3)))).toBe(3);
    });

    test("unsure when the article names another author: that row alone may be it", () => {
      const texts = [listRow(1, "bob", "[Talk] Forwarded"), listRow(2, "eve", "[Talk] Forwarded")];
      const got = findInShownList(listOf(texts), { author: "eve", title: "[Talk] Forwarded" }, openedAt(texts, 1));
      expect(got.found).toBe("unsure");
      expect(nums(got)).toEqual([1]);
      expect(got.retake.map(r => r.num)).toEqual([1]);
    });

    test("unsure when the open could not tell twins: both may be it, and none is asked of PTT again", () => {
      const texts = [listRow(1, "bob", "[Talk] Twice"), listRow(2, "bob", "[Talk] Twice"), listRow(3, "eve", "[Talk] Else")];
      const got = findInShownList(listOf(texts), { author: "bob", title: "[Talk] Twice" }, openedAt(texts, 2, false));
      expect(got.found).toBe("unsure");
      expect(nums(got)).toEqual([1, 2]);
      expect(got.retake).toEqual([]);
    });

    test("unsure when its number holds another article on this list", () => {
      const texts = [listRow(1, "bob", "[Talk] One"), listRow(2, "bob", "[Talk] Two")];
      const got = findInShownList(listOf(texts), { author: "bob", title: "[Talk] One" }, { opened: { num: 2, key: "bob|11/20|else", sure: true } });
      expect(got).toEqual({ found: "unsure", rows: [], retake: [] });
    });
  });

  describe("the row the list had selected", () => {
    const texts = [listRow(1, "bob", "[Talk] New title"), listRow(2, "alice", "[Talk] Two")];
    test("is the article while the author agrees; else the header's own facts tell it", () => {
      expect(nums(findInShownList(listOf(texts), { author: "bob", title: "[Talk] Old title" }, { selected: { num: 1, sure: true } }))).toBe(1);
      expect(nums(findInShownList(listOf(texts), { author: "alice", title: "[Talk] Two" }, { selected: { num: 1, sure: true } }))).toBe(2);
      expect(findInShownList(listOf(texts), { author: "eve", title: "[Talk] Two" }, { selected: { num: 1, sure: true } }).found).toBe("absent");
    });
  });

  describe("PTT's selection moved within the thread", () => {
    const REPLY = { author: "dave", title: "Re: [Talk] Far topic" };
    const replies = listOf([1, 2, 3].map(n => listRow(n, "dave", "Re: [Talk] Far topic")).concat(listRow(4, "dave", "[Talk] Other topic")));
    const moved = (from, up = null, first = false) => ({ moved: { from, up, first } });

    test("to the nearest row naming the article in that direction, or the topmost for the thread's first", () => {
      expect(nums(findInShownList(replies, REPLY, moved(5, true)))).toBe(2);
      expect(nums(findInShownList(replies, REPLY, moved(3, false)))).toBe(2);
      expect(findInShownList(replies, REPLY, moved(3, true)).found).not.toBe("row");
      expect(nums(findInShownList(replies, REPLY, moved(5, true, true)))).toBe(1);
    });

    test("without a direction, only a single row besides the one it left", () => {
      const pair = listOf([listRow(1, "dave", "Re: [Talk] Far topic"), listRow(2, "dave", "Re: [Talk] Far topic")]);
      expect(nums(findInShownList(pair, REPLY, moved(4)))).toBe(1);
      expect(nums(findInShownList(pair, REPLY, moved(3)))).toBe(2);
      expect(findInShownList(pair, REPLY, moved(-1)).found).toBe("unsure");
    });

    test("the row that names it, its title cut short by the list included", () => {
      const list = listOf([listRow(1101, "alice", "[Talk] Far topic"), listRow(1110, "bob", "Re: [Talk] Far topic"), listRow(7, "carol", "[Talk] A very long title cut …")]);
      expect(nums(findInShownList(list, { author: "bob", title: "Re: [Talk] Far topic" }, moved(-1)))).toBe(1110);
      expect(nums(findInShownList(list, { author: "Alice", title: "[Talk] Far topic" }, moved(-1)))).toBe(1101);
      expect(nums(findInShownList(list, { author: "carol", title: "[Talk] A very long title cut short by the list" }, moved(-1)))).toBe(7);
      expect(findInShownList(list, { author: "erin", title: "Re: [Talk] Far topic" }, moved(-1))).toEqual({ found: "absent" });
    });
  });

  describe("the article's own facts alone", () => {
    test("author and subject, then reply or not, then post date", () => {
      const list = listOf([listRow(1, "dave", "[Talk] Far topic", "11/18"), listRow(2, "dave", "Re: [Talk] Far topic", "11/19"),
        listRow(3, "dave", "Re: [Talk] Far topic", "11/20"), listRow(4, "erin", "Re: [Talk] Far topic", "11/20")]);
      expect(nums(findInShownList(list, { author: "dave", title: "[Talk] Far topic", time: "Wed Nov 18 10:00:00 2026" }))).toBe(1);
      expect(nums(findInShownList(list, { author: "dave", title: "Re: [Talk] Far topic", time: "Fri Nov 20 10:00:00 2026" }))).toBe(3);
      expect(nums(findInShownList(list, { author: "Erin", title: "Re: [Talk] Far topic", time: null }))).toBe(4);
    });

    test("unsure among rows it cannot be told from: PTT is asked again, except about twins", () => {
      const article = { author: "dave", title: "Re: [Talk] Far topic", time: "Sat Nov 21 10:00:00 2026" };
      const apart = findInShownList(listOf([listRow(1, "dave", "Re: [Talk] Far topic", "11/19"), listRow(2, "dave", "Re: [Talk] Far topic", "11/20")]), article);
      expect(apart.found).toBe("unsure");
      expect(nums(apart)).toEqual([1, 2]);
      expect(apart.retake.map(r => r.num)).toEqual([1, 2]);
      const twins = findInShownList(listOf([listRow(1, "dave", "Re: [Talk] Far topic"), listRow(2, "dave", "Re: [Talk] Far topic")]), article);
      expect(nums(twins)).toEqual([1, 2]);
      expect(twins.retake).toEqual([]);
    });

    // A retitled article reached without the list may name another post of its
    // author by its header's title.
    test("a single row of another date, or a reply where it is none, is not proven: PTT is asked again", () => {
      const list = listOf([listRow(1, "dave", "[Talk] Far topic", "11/18"), listRow(2, "erin", "Re: [Talk] Far topic", "11/20")]);
      for (const [article, row] of [
        [{ author: "dave", title: "[Talk] Far topic", time: "Fri Nov 20 10:00:00 2026" }, 1],
        [{ author: "dave", title: "Re: [Talk] Far topic", time: "Wed Nov 18 10:00:00 2026" }, 1],
        [{ author: "erin", title: "[Talk] Far topic", time: null }, 2]
      ]) {
        const got = findInShownList(list, article);
        expect(got.found).toBe("unsure");
        expect(nums(got)).toEqual([row]);
        expect(got.retake.map(r => r.num)).toEqual([row]);
      }
    });

    test("a header without a readable time is not held against the row's date", () => {
      const list = listOf([listRow(1, "dave", "[Talk] Far topic", "11/18")]);
      for (const time of [null, "garbled"]) expect(nums(findInShownList(list, { author: "dave", title: "[Talk] Far topic", time }))).toBe(1);
    });

    test("absent when no row has its author and subject, or it has none", () => {
      const list = listOf([listRow(1, "dave", "[Talk] One"), DELETED(2)]);
      for (const article of [{ author: "dave", title: "[Talk] Other" }, { author: "eve", title: "[Talk] One" }, { author: null, title: "[Talk] One" }, { author: "dave", title: null }])
        expect(findInShownList(list, article)).toEqual({ found: "absent" });
    });
  });

  // Header times are Taiwan time; the list was left at 12:00:00 there.
  describe("an article posted after the list was left", () => {
    const leftAt = Date.UTC(2026, 10, 20, 4, 0, 0);
    const texts = [listRow(1, "bob", "[Talk] Same")];
    const at = time => ({ author: "bob", title: "[Talk] Same", time });
    test("is not on it past the two minutes the clocks may differ, whatever else names a row", () => {
      for (const evidence of [{}, { moved: { from: -1, up: null } }, { selected: { num: 1, sure: true } }, openedAt(texts, 1)]) {
        expect(findInShownList(listOf(texts, leftAt), at("Fri Nov 20 12:02:01 2026"), evidence)).toEqual({ found: "absent" });
        expect(findInShownList(listOf(texts, leftAt), at("Fri Nov 20 12:01:59 2026"), evidence).found).toBe("row");
      }
    });
    test("is judged by its other facts when either time is unknown", () => {
      expect(findInShownList(listOf(texts), at("Fri Nov 20 12:30:00 2026")).found).toBe("row");
      expect(findInShownList(listOf(texts, leftAt), at(null)).found).toBe("row");
    });
  });
});

test("postedAt: a header's Taiwan time as epoch milliseconds, or null", () => {
  expect(postedAt("Fri Nov 20 08:00:00 2026")).toBe(Date.UTC(2026, 10, 20, 0, 0, 0));
  expect(postedAt("not a time")).toBe(null);
  expect(postedAt(null)).toBe(null);
});
