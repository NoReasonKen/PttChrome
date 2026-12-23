// Twin articles (src/js/twin_rows.js): two or more rows of PTT's page share
// every fact of the tapped row's identity; the tapped one is told apart by the
// order of the articles around it in the list the reader saw, tolerating
// articles that joined or left the list since.
import { pickTwin, rowRefused, twinContext, TWIN_CONTEXT_ROWS } from "../../src/js/twin_rows";

const T = "op|7/07|[閒聊] 重複發文";
const key = name => "u" + name + "|7/07|" + name;
// The held context: `names` in list order, `T` for a twin, the tapped one
// the `ordinal`-th twin (0-based).
function held(names, ordinal = 0) {
  const keys = names.map(n => (n === "T" ? T : n == null ? null : key(n)));
  const at = keys.map((k, i) => (k === T ? i : -1)).filter(i => i >= 0)[ordinal];
  return { keys, at };
}
// PTT's page: `names` top to bottom, numbered from `first`, rows from y 3.
function page(names, first = 100) {
  return names.map((n, i) => ({ y: 3 + i, num: first + i, key: n === "T" ? T : n == null ? null : key(n) }));
}
const range = (prefix, n) => Array.from({ length: n }, (_, i) => prefix + i);

describe("pickTwin", () => {
  // The recording's shape: twins 21 rows apart on one page of PTT's list.
  const names = [...range("a", 5), "T", ...range("b", 20), "T", ...range("c", 5)];

  it("picks the tapped twin by the articles between them, either twin", () => {
    const shown = page(names);
    expect(pickTwin(held(names, 0), shown, T)).toMatchObject({ num: 105 });
    expect(pickTwin(held(names, 1), shown, T)).toMatchObject({ num: 126 });
  });

  it("tolerates articles that joined between and around the twins", () => {
    // Push-count search results: articles join anywhere, the numbers move.
    const now = ["n0", ...range("a", 5), "n1", "T", "n2", ...range("b", 10), "n3", "n4", ...range("b", 20).slice(10), "T", "n5", ...range("c", 5)];
    const shown = page(now);
    expect(pickTwin(held(names, 0), shown, T)).toMatchObject({ y: 3 + now.indexOf("T") });
    expect(pickTwin(held(names, 1), shown, T)).toMatchObject({ y: 3 + now.lastIndexOf("T") });
  });

  it("tolerates rows that left, were deleted in place, or changed their title", () => {
    const now = names.slice();
    now[now.indexOf("b3")] = null; // deleted in place: (本文已被刪除)
    now.splice(now.indexOf("b7"), 1); // left the results
    now[now.indexOf("b9")] = "b9-edited"; // its title edited
    const shown = page(now);
    expect(pickTwin(held(names, 1), shown, T)).toMatchObject({ y: 3 + now.lastIndexOf("T") });
  });

  it("tolerates one anchor PTT shows on the wrong side", () => {
    // Another article shares b2's identity far from here: PTT's b2 sits below
    // the second twin, a disagreement the margin absorbs.
    const now = names.filter(n => n !== "b2");
    now.splice(now.lastIndexOf("T") + 1, 0, "b2");
    expect(pickTwin(held(names, 1), page(now), T)).toMatchObject({ y: 3 + now.lastIndexOf("T") });
  });

  it("picks adjacent twins by their order between the same anchors", () => {
    const adj = ["a0", "a1", "T", "T", "b0", "b1"];
    expect(pickTwin(held(adj, 0), page(adj), T)).toMatchObject({ num: 102 });
    expect(pickTwin(held(adj, 1), page(adj), T)).toMatchObject({ num: 103 });
    // Articles joining outside the pair do not matter.
    const now = ["n0", "a0", "n1", "a1", "T", "T", "n2", "b0", "b1"];
    expect(pickTwin(held(adj, 1), page(now), T)).toMatchObject({ y: 3 + now.lastIndexOf("T") });
  });

  it("is ambiguous when one more twin appears with no article between them", () => {
    const adj = ["a0", "a1", "T", "T", "b0", "b1"];
    const now = ["a0", "a1", "T", "T", "T", "b0", "b1"];
    expect(pickTwin(held(adj, 0), page(now), T)).toBeNull();
    expect(pickTwin(held(adj, 1), page(now), T)).toBeNull();
  });

  it("picks the tapped one when its twin appeared after the list was read", () => {
    const was = ["a0", "a1", "T", "b0", "b1", "b2"];
    // Two anchors between them.
    const far = ["a0", "a1", "T", "b0", "b1", "T", "b2"];
    expect(pickTwin(held(was), page(far), T)).toMatchObject({ num: 102 });
    // One anchor between them: the twins between the same anchors.
    const near = ["a0", "a1", "T", "b0", "T", "b1", "b2"];
    expect(pickTwin(held(was), page(near), T)).toMatchObject({ num: 102 });
    // None between them.
    const adjacent = ["a0", "a1", "T", "T", "b0", "b1", "b2"];
    expect(pickTwin(held(was), page(adjacent), T)).toBeNull();
  });

  it("is ambiguous without a context, or a context of another row", () => {
    const shown = page(names);
    expect(pickTwin(null, shown, T)).toBeNull();
    expect(pickTwin({ keys: [key("a0")], at: 0 }, shown, T)).toBeNull();
  });

  it("never takes the twin's own identity, a deleted row or a repeated one as an anchor", () => {
    // Nothing unique around the twins: nothing tells them apart.
    const same = ["x", "T", "x", "x", "T", "x"];
    expect(pickTwin(held(same, 0), page(["x", "T", "x", "T", "x", "x"]), T)).toBeNull();
    const deleted = [null, "T", null, null, "T", null];
    expect(pickTwin(held(deleted, 0), page([null, "T", null, "T", null, null]), T)).toBeNull();
  });
});

// PTT's page shows one row of the identity: it may be the other of twin
// articles (the tapped one on PTT's next page), or the article deleted and
// posted again. It is refused only on clear evidence that it is not the
// tapped one.
describe("rowRefused", () => {
  const names = [...range("a", 5), "T", ...range("b", 10), "T", ...range("c", 5)];

  it("refuses the other twin when the anchors between the twins put it on the wrong side", () => {
    // The second twin was tapped; joins pushed it to PTT's next page.
    const shown = page([...range("a", 3).slice(1), "a3", "a4", "T", ...range("b", 10), "n0", "n1"]);
    expect(rowRefused(held(names, 1), shown, T)).toBe(true);
  });

  it("keeps the tapped twin shown without the other", () => {
    expect(rowRefused(held(names, 1), page([...range("b", 10).slice(5), "T", ...range("c", 5)]), T)).toBe(false);
    expect(rowRefused(held(names, 0), page([...range("a", 5), "T", ...range("b", 10)]), T)).toBe(false);
  });

  const once = ["a0", "a1", "T", "b0", "b1", "b2"];

  it("refuses a row without twins that stands where PTT never moves one: a repost", () => {
    expect(rowRefused(held(once), page(["a0", "a1", "b0", "b1", "b2", "T"]), T)).toBe(true);
    expect(rowRefused(held(once), page(["T", "a0", "a1", "b0", "b1", "b2"]), T)).toBe(true);
  });

  it("keeps a row whose neighbours were posted again, not itself: they disagree with every place on the page", () => {
    expect(rowRefused(held(once), page(["T", "b0", "b1", "b2", "a0", "a1"]), T)).toBe(false);
  });

  it("keeps the row without a context or without anchors", () => {
    expect(rowRefused(null, page(["a0", "T", "b0"]), T)).toBe(false);
    expect(rowRefused(held(names, 1), page(["x0", "x1", "T", "x2", "x3"]), T)).toBe(false);
  });

  it("keeps it on a single disagreement, below the margin", () => {
    expect(rowRefused(held(names, 1), page(["a4", "T", "b0", "n0", "n1"]), T)).toBe(false);
  });

  it("leaves two or more rows of the identity to pickTwin", () => {
    expect(rowRefused(held(names, 1), page(["T", ...range("b", 10), "T"]), T)).toBe(false);
  });
});

describe("twinContext", () => {
  const row = (author, title) => `  12345 +   7/07 ${author.padEnd(13)}${title}`;
  const texts = [row("a0", "□ [閒聊] 一"), "  12346     7/07 -            □ (本文已被刪除) [a1]", row("op", "□ [閒聊] 重複發文"), row("b0", "□ [閒聊] 二")];

  it("keys the held rows around the tapped one, a deleted row keyed null", () => {
    const around = twinContext(texts, 2);
    expect(around.at).toBe(2);
    expect(around.keys).toEqual(["a0|7/07|□ [閒聊] 一", null, "op|7/07|□ [閒聊] 重複發文", "b0|7/07|□ [閒聊] 二"]);
  });

  it("keeps at most TWIN_CONTEXT_ROWS rows on each side", () => {
    const many = Array.from({ length: 3 * TWIN_CONTEXT_ROWS }, (_, i) => row("u" + i, "□ [閒聊] " + i));
    const around = twinContext(many, TWIN_CONTEXT_ROWS + 5);
    expect(around.keys).toHaveLength(2 * TWIN_CONTEXT_ROWS + 1);
    expect(around.at).toBe(TWIN_CONTEXT_ROWS);
    expect(around.keys[around.at]).toBe("u" + (TWIN_CONTEXT_ROWS + 5) + "|7/07|□ [閒聊] " + (TWIN_CONTEXT_ROWS + 5));
  });

  it("maps rows to their text, and has no context for a row without an identity", () => {
    const rows = texts.map(text => ({ text }));
    expect(twinContext(rows, 0, r => r.text).keys[0]).toBe("a0|7/07|□ [閒聊] 一");
    expect(twinContext(texts, 1)).toBeNull();
    expect(twinContext(texts, 9)).toBeNull();
  });
});
