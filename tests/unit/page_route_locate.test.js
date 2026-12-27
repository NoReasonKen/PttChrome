// @unit-env browser
// Row locating (src/js/page_route.js, PageRoute.locate, #357) at its
// interface: bring PTT's cursor to an article row of the list PTT shows, by
// the row's identity, over the recorded-screen port, and check the keys sent,
// where the run stops and its result.
import { PageRoute, commandQueuePort, NOT_ARRIVED } from "../../src/js/page_route";
import { CommandQueue } from "../../src/js/command_queue";
import { classifyListScreen } from "../../src/js/list_session";
import { pageArticleNums } from "../../src/js/comment_parse";
import { rowIdentity } from "../../src/js/row_identity";
import { placeOf } from "../../src/js/article_position";
import { recordedPttPort } from "./helpers/recorded_ptt_port";
import { stillLine } from "./helpers/ptt_line";
import { screenAt } from "./helpers/src_screens";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import aidMissFx from "./fixtures/ptt_src_screens/aid_miss.json";
import searchRefineFx from "./fixtures/ptt_src_screens/search_refine.json";
import searchCassette from "./fixtures/replay/cchat-list-search.page.json";

loadBig5Tables();

const LEFT = "\x1b[D";
const ROWS = 24;

// A settled screen's facts, as list_session builds them for the queue.
function listFacts(rowTexts, curY, curX = 0) {
  const base = { rowTexts, rows: rowTexts.length, curX, curY, row0Reversed: true, row2Reversed: true };
  const { kind, boardName } = classifyListScreen(base);
  return { ...base, kind, boardName, cursorRowNum: pageArticleNums(rowTexts, curY)[curY] ?? null };
}

// An upstream pttbbs screen (tools/ptt-src-screens) of the board Test.
const src = (fx, name) => {
  const { facts } = screenAt(fx, name);
  return listFacts(facts.rowTexts, facts.curY, facts.curX);
};

// C_Chat's search results as PTT showed them (cassette cchat-list-search):
// its title, header and footer rows, and its 20 results 65605-65624 by text
// after the number.
const RESULTS = searchCassette.pageScreens[2];
const resultArticles = RESULTS.slice(3, 23).map(text => text.slice(7));
const FILLER = n => ` +   7/07 filler${String(n).padEnd(7)}R: [閒聊] 新加入的結果 ${n}`;

// PTT's page of `articles` (number → text after it) holding `cursor`, the
// cursor on it: pages of 20 from 1, as i_read pages them.
function listPage(head, articles, cursor, footer) {
  const top = Math.floor((cursor - 1) / 20) * 20 + 1;
  const rowTexts = head.slice();
  for (let n = top; n < top + 20; n++) {
    const text = articles.get(n);
    rowTexts.push(text == null ? "" : (n === cursor ? ">" : " ") + String(n).padStart(6) + text);
  }
  rowTexts.push(footer);
  return listFacts(rowTexts, 3 + cursor - top);
}

const resultsPage = (articles, cursor) => listPage(RESULTS.slice(0, 3), articles, cursor, RESULTS[23]);

// The results numbered from `first`, after `before` new results above them.
function results(first, before = 0) {
  const articles = new Map();
  for (let i = 0; i < before; i++) articles.set(first + i, FILLER(i));
  resultArticles.forEach((text, i) => articles.set(first + before + i, text));
  return articles;
}

const identityOf = (articles, num) => rowIdentity("       " + articles.get(num));

function locate(port, target) {
  const route = new PageRoute(port);
  const ended = [];
  const started = route.locate(target, r => ended.push(r));
  return { route, ended, started };
}

describe("PageRoute.locate: search results", () => {
  const was = results(65605);
  // pickchu22001's reply, result 65619: two more results share its title.
  const target = { board: "C_Chat", list: "results", row: identityOf(was, 65619), lastNum: 65619 };

  it("confirms the row on the cursor where the number still holds it", () => {
    const port = recordedPttPort({ screen: resultsPage(was, 65624), answers: { "65619\r": resultsPage(was, 65619) } });
    const { ended, started } = locate(port, target);
    expect(started).toBe(true);
    expect(port.sent).toEqual(["65619\r"]);
    expect(ended).toEqual([{ arrived: true, num: 65619, pinned: false, acted: null }]);
  });

  it("finds a result renumbered by +4 on the next page and confirms it there", () => {
    const now = results(65605, 4);
    const port = recordedPttPort({
      screen: resultsPage(was, 65624),
      answers: {
        // The old number now holds another result; the target moved to the
        // next page, the higher numbers first.
        "65619\r": resultsPage(now, 65619),
        // Past the last result, PTT puts the cursor on the last one.
        "65639\r": resultsPage(now, 65628),
        "65623\r": resultsPage(now, 65623)
      }
    });
    const { ended } = locate(port, target);
    expect(port.sent).toEqual(["65619\r", "65639\r", "65623\r"]);
    expect(ended).toEqual([{ arrived: true, num: 65623, pinned: false, acted: null }]);
    // Never # (MODE_SELECT refuses it) and never ← (it leaves the results).
    expect(port.sent.some(keys => keys.startsWith("#") || keys.includes(LEFT))).toBe(false);
  });

  it("is gone when no page near the number has the row", () => {
    // Result 65619 was deleted: the later results moved up by one.
    const gone = new Map([...was].filter(([n]) => n !== 65619).map(([n, text]) => [n < 65619 ? n : n - 1, text]));
    for (let n = 65561; n < 65605; n++) gone.set(n, FILLER(n));
    const port = recordedPttPort({
      screen: resultsPage(was, 65624),
      answers: {
        "65619\r": resultsPage(gone, 65619),
        // Past the last result, PTT puts the cursor on the last one.
        "65639\r": resultsPage(gone, 65623),
        "65659\r": resultsPage(gone, 65623),
        "65599\r": resultsPage(gone, 65599),
        "65579\r": resultsPage(gone, 65579)
      }
    });
    const { ended } = locate(port, target);
    // Two pages each way, the higher numbers first.
    expect(port.sent).toEqual(["65619\r", "65639\r", "65659\r", "65599\r", "65579\r"]);
    expect(ended).toEqual([{ arrived: false, reason: NOT_ARRIVED.GONE, stoppedAt: "scan" }]);
  });

  it("tells two rows of one author and title apart by their date", () => {
    const twins = new Map(was);
    twins.set(65620, twins.get(65619).replace(" 7/07 ", " 7/06 "));
    const port = recordedPttPort({ screen: resultsPage(twins, 65624), answers: { "65619\r": resultsPage(twins, 65619) } });
    expect(locate(port, target).ended[0]).toMatchObject({ arrived: true, num: 65619 });
  });

  it("is ambiguous when two rows share every known fact and no context tells them apart, and sends nothing more", () => {
    const twins = new Map(was);
    twins.set(65620, twins.get(65619));
    const port = recordedPttPort({ screen: resultsPage(twins, 65624), answers: { "65619\r": resultsPage(twins, 65619) } });
    const { ended } = locate(port, { ...target, act: { keys: "y", kind: "locate-act", expect: () => true } });
    expect(port.sent).toEqual(["65619\r"]);
    expect(ended).toEqual([{ arrived: false, reason: NOT_ARRIVED.AMBIGUOUS, stoppedAt: "jump" }]);
  });

  it("sends no act its caller no longer wants (when), and ends superseded at the act", () => {
    const port = recordedPttPort({ screen: resultsPage(was, 65624), answers: { "65619\r": resultsPage(was, 65619) } });
    const { ended } = locate(port, { ...target, act: { keys: "\r", kind: "locate-act", expect: () => true, when: () => false } });
    expect(port.sent).toEqual(["65619\r"]);
    expect(ended).toEqual([{ arrived: false, reason: NOT_ARRIVED.SUPERSEDED, stoppedAt: "act" }]);
  });

  it("searches the confirm's page once more when PTT renumbered again, and no more", () => {
    const now = results(65605, 4);
    const again = results(65605, 5);
    const port = recordedPttPort({
      screen: resultsPage(was, 65624),
      answers: {
        "65619\r": resultsPage(now, 65619),
        "65639\r": resultsPage(now, 65628),
        // One more result joined: 65623 is now the reply before it.
        "65623\r": resultsPage(again, 65623),
        "65624\r": resultsPage(again, 65624)
      }
    });
    expect(locate(port, target).ended).toEqual([{ arrived: true, num: 65624, pinned: false, acted: null }]);
    expect(port.sent).toEqual(["65619\r", "65639\r", "65623\r", "65624\r"]);
  });

  it("verifies the screen first: a list that is not the results gets no key", () => {
    const port = recordedPttPort({ screen: listFacts(searchCassette.pageScreens[0], 19) });
    const { ended } = locate(port, target);
    expect(port.sent).toEqual([]);
    expect(ended).toEqual([{ arrived: false, reason: NOT_ARRIVED.UNEXPECTED, stoppedAt: "verify" }]);
  });

  it("verifies on a \\f answer when commands are queued ahead", () => {
    const port = recordedPttPort({ screen: resultsPage(was, 65624), busy: true, answers: { "\f": resultsPage(was, 65624), "65619\r": resultsPage(was, 65619) } });
    expect(locate(port, target).ended[0]).toMatchObject({ arrived: true, num: 65619 });
    expect(port.sent).toEqual(["\f", "65619\r"]);
    // The \f goes behind the queued commands; every later step to the head.
    expect(port.steps.map(s => !!s.next)).toEqual([false, true]);
    expect(port.steps[0].fullRepaint).toBe(false);
  });

  // A waterball or a broadcast over the results' footer (outmsg) leaves the
  // results' title, header and rows: the run asks PTT for its repaint.
  const underMessage = facts => {
    const rowTexts = facts.rowTexts.slice();
    rowTexts[rowTexts.length - 1] = "★friend01 晚上吃飯嗎";
    return listFacts(rowTexts, facts.curY);
  };

  it("verifies on a \\f answer when PTT wrote a message over the idle results' footer", () => {
    const port = recordedPttPort({ screen: underMessage(resultsPage(was, 65624)), answers: { "\f": resultsPage(was, 65624), "65619\r": resultsPage(was, 65619) } });
    expect(locate(port, target).ended[0]).toMatchObject({ arrived: true, num: 65619 });
    expect(port.sent).toEqual(["\f", "65619\r"]);
  });

  it("sends nothing more when the message is still over the footer on the \\f answer", () => {
    const port = recordedPttPort({ screen: underMessage(resultsPage(was, 65624)), answers: { "\f": underMessage(resultsPage(was, 65624)) } });
    expect(locate(port, target).ended).toEqual([{ arrived: false, reason: NOT_ARRIVED.UNEXPECTED, stoppedAt: "verify" }]);
    expect(port.sent).toEqual(["\f"]);
  });

  it("reads the results of an upstream pttbbs search as results", () => {
    const shown = src(searchRefineFx, "result");
    const num = shown.cursorRowNum;
    const row = rowIdentity(shown.rowTexts[shown.curY]);
    const port = recordedPttPort({ screen: shown, answers: { [num + "\r"]: shown } });
    expect(locate(port, { board: "Test", list: "results", row, lastNum: num }).ended[0]).toMatchObject({ arrived: true, num });
  });
});

// Rows PTT added, removed or posted again since the reader saw the list, twin
// articles first: two rows of PTT's page share every fact of the tapped row's
// identity. The list the reader saw (target.around, article_position.js)
// tells them apart by the articles around them; nothing else is sent for it.
describe("PageRoute.locate: twin articles", () => {
  // Pages of 30 rows (a 34-row terminal), as the phone's taller screen shows.
  const SIZE = 30;
  const UNIQ = n => ` +   7/07 ${("u" + n).padEnd(13)}R: [閒聊] 結果 ${n}`;
  const TWIN = ` +   7/07 ${"dup".padEnd(13)}[閒聊] 重複發文`;
  const line = (articles, n, cursor) => (n === cursor ? ">" : " ") + String(n).padStart(6) + articles.get(n);
  function bigPage(articles, cursor) {
    const top = Math.floor((cursor - 1) / SIZE) * SIZE + 1;
    const rowTexts = RESULTS.slice(0, 3);
    for (let n = top; n < top + SIZE; n++) rowTexts.push(articles.has(n) ? line(articles, n, cursor) : "");
    rowTexts.push(RESULTS[23]);
    return listFacts(rowTexts, 3 + cursor - top);
  }
  // Results `from`..`to`, the twins at `twins`, unique articles elsewhere
  // (named by `nameOf`, so a renumbered list keeps each article's name).
  function list(from, to, twins, nameOf = n => n) {
    const articles = new Map();
    for (let n = from; n <= to; n++) articles.set(n, twins.includes(n) ? TWIN : UNIQ(nameOf(n)));
    return articles;
  }
  // The context of the twin `num` in the list the reader saw.
  const around = (articles, num) => {
    const nums = [...articles.keys()].sort((a, b) => a - b);
    return placeOf(nums.map(n => line(articles, n, null)), nums.indexOf(num));
  };
  const enter = { keys: "\r", kind: "locate-act", expect: facts => facts.kind === "article" && "opened" };
  const ARTICLE = { kind: "article" };
  // The recording: C_Chat's search results, twins 21 rows apart on one page.
  const seen = list(23101, 23180, [23135, 23156]);
  const tap = num => ({ board: "C_Chat", list: "results", row: rowIdentity(line(seen, num, null)), lastNum: num, around: around(seen, num), act: enter });

  it("opens the tapped twin where the number still holds it, either twin", () => {
    for (const num of [23135, 23156]) {
      const port = recordedPttPort({ screen: bigPage(seen, 23180), answers: { [num + "\r"]: bigPage(seen, num), "\r": ARTICLE } });
      const { ended } = locate(port, tap(num));
      expect(port.sent).toEqual([num + "\r", "\r"]);
      expect(ended).toEqual([{ arrived: true, num, pinned: false, acted: "opened" }]);
    }
  });

  it("goes to the tapped twin when articles that joined put the cursor on the other", () => {
    // Push-count search results: five articles joined above the first twin
    // and two between the twins, so the second twin's old number now holds
    // the first one, where the cursor lands.
    const was = list(23101, 23180, [23133, 23138]);
    const joins = n => (n < 23133 ? 0 : n < 23138 ? 5 : 7);
    const now = new Map();
    for (const [n, text] of was) now.set(n + joins(n), text);
    for (let n = 23101; n <= 23187; n++) if (!now.has(n)) now.set(n, UNIQ("new" + n));
    expect([now.get(23138), now.get(23145)]).toEqual([TWIN, TWIN]);
    const port = recordedPttPort({
      screen: bigPage(was, 23180),
      answers: { "23138\r": bigPage(now, 23138), "23145\r": bigPage(now, 23145), "\r": ARTICLE }
    });
    const { ended } = locate(port, { ...tap(23138), row: rowIdentity(line(was, 23138, null)), around: around(was, 23138) });
    expect(port.sent).toEqual(["23138\r", "23145\r", "\r"]);
    expect(ended).toEqual([{ arrived: true, num: 23145, pinned: false, acted: "opened" }]);
  });

  it("checks the twins again on the confirm's page and goes on to the tapped one", () => {
    // An article joined between the twins before the jump, and one more
    // before the confirm: the confirm lands on another article, and its page
    // shows the tapped twin a row lower.
    const once = new Map([...seen].map(([n, text]) => [n <= 23140 ? n : n + 1, text]));
    once.set(23141, UNIQ("new1"));
    const twice = new Map([...once].map(([n, text]) => [n < 23140 ? n : n + 1, text]));
    twice.set(23140, UNIQ("new2"));
    expect(once.get(23157)).toBe(TWIN);
    expect(twice.get(23158)).toBe(TWIN);
    const port = recordedPttPort({
      screen: bigPage(seen, 23180),
      answers: { "23156\r": bigPage(once, 23156), "23157\r": bigPage(twice, 23157), "23158\r": bigPage(twice, 23158), "\r": ARTICLE }
    });
    const { ended } = locate(port, tap(23156));
    expect(port.sent).toEqual(["23156\r", "23157\r", "23158\r", "\r"]);
    expect(ended).toEqual([{ arrived: true, num: 23158, pinned: false, acted: "opened" }]);
  });

  it("opens adjacent twins by their order, and is ambiguous once a third appears", () => {
    const pair = list(23101, 23180, [23140, 23141]);
    const at = num => ({ ...tap(num), row: rowIdentity(line(pair, num, null)), around: around(pair, num) });
    const port = recordedPttPort({ screen: bigPage(pair, 23180), answers: { "23141\r": bigPage(pair, 23141), "\r": ARTICLE } });
    expect(locate(port, at(23141)).ended).toEqual([{ arrived: true, num: 23141, pinned: false, acted: "opened" }]);
    // The cursor on the first, the tapped second one confirmed by its order.
    const lower = new Map([...pair].map(([n, text]) => [n > 23130 ? n - 1 : n, text]));
    const port2 = recordedPttPort({ screen: bigPage(pair, 23180), answers: { "23141\r": bigPage(lower, 23141), "23140\r": bigPage(lower, 23140), "\r": ARTICLE } });
    expect(locate(port2, at(23141)).ended).toEqual([{ arrived: true, num: 23140, pinned: false, acted: "opened" }]);
    expect(port2.sent).toEqual(["23141\r", "23140\r", "\r"]);
    // A third twin joined beside them: nothing tells which one was tapped.
    const three = new Map(pair);
    three.set(23142, TWIN);
    const port3 = recordedPttPort({ screen: bigPage(pair, 23180), answers: { "23141\r": bigPage(three, 23141), "\r": ARTICLE } });
    expect(locate(port3, at(23141)).ended).toEqual([{ arrived: false, reason: NOT_ARRIVED.AMBIGUOUS, stoppedAt: "jump" }]);
    expect(port3.sent).toEqual(["23141\r"]);
  });

  it("is ambiguous without the list the reader saw, and sends nothing more", () => {
    const port = recordedPttPort({ screen: bigPage(seen, 23180), answers: { "23135\r": bigPage(seen, 23135), "\r": ARTICLE } });
    const { ended } = locate(port, { ...tap(23135), around: undefined });
    expect(port.sent).toEqual(["23135\r"]);
    expect(ended).toEqual([{ arrived: false, reason: NOT_ARRIVED.AMBIGUOUS, stoppedAt: "jump" }]);
  });

  // Twins the reader saw on one page; PTT's page shows only one of them: the
  // other may be on PTT's next page. The one shown is refused only when the
  // articles around it say it is the other twin (article_position.js#findOnPttPage).
  describe("one twin on PTT's page", () => {
    // The reader saw twins 23140 and 23155 on one page of 30.
    const was = list(23061, 23180, [23140, 23155]);
    const at = num => ({ ...tap(num), row: rowIdentity(line(was, num, null)), around: around(was, num) });
    // Articles joined between the twins (after 23140): the second twin moves
    // to PTT's next page.
    function joined(count) {
      const now = new Map();
      for (const [n, text] of was) now.set(n > 23140 ? n + count : n, text);
      for (let n = 23141; n <= 23140 + count; n++) now.set(n, UNIQ("new" + n));
      return now;
    }

    it("refuses the other twin and opens the tapped one found on the next page", () => {
      const now = joined(8);
      expect([now.get(23140), now.get(23163)]).toEqual([TWIN, TWIN]);
      const port = recordedPttPort({
        screen: bigPage(was, 23180),
        answers: { "23155\r": bigPage(now, 23155), "23185\r": bigPage(now, 23185), "23163\r": bigPage(now, 23163), "\r": ARTICLE }
      });
      const { ended } = locate(port, at(23155));
      // The landed page shows only the first twin: the scan goes on, the
      // higher numbers first, and finds the tapped one.
      expect(port.sent).toEqual(["23155\r", "23185\r", "23163\r", "\r"]);
      expect(ended).toEqual([{ arrived: true, num: 23163, pinned: false, acted: "opened" }]);
    });

    it("opens the one shown when the articles around it agree", () => {
      // The first twin alone on its page: the tapped one, opened at once.
      const apart = list(23061, 23180, [23125, 23140]);
      const port = recordedPttPort({ screen: bigPage(apart, 23180), answers: { "23140\r": bigPage(apart, 23140), "\r": ARTICLE } });
      const { ended } = locate(port, { ...at(23140), row: rowIdentity(line(apart, 23140, null)), around: around(apart, 23140) });
      expect(port.sent).toEqual(["23140\r", "\r"]);
      expect(ended).toEqual([{ arrived: true, num: 23140, pinned: false, acted: "opened" }]);
    });

    it("opens the one shown, as before, when nothing around it is known", () => {
      const now = joined(8);
      // A context whose other rows PTT's page does not show: no anchors.
      const strangers = new Map([...was].map(([n, text]) => [n, text === TWIN ? TWIN : UNIQ("old" + n)]));
      const port = recordedPttPort({ screen: bigPage(was, 23180), answers: { "23155\r": bigPage(now, 23155), "23140\r": bigPage(now, 23140), "\r": ARTICLE } });
      const { ended } = locate(port, { ...at(23155), around: around(strangers, 23155) });
      expect(port.sent).toEqual(["23155\r", "23140\r", "\r"]);
      expect(ended).toEqual([{ arrived: true, num: 23140, pinned: false, acted: "opened" }]);
    });

    const leftList = (all, num) => new Map([...all].filter(([n]) => n !== num).map(([n, text]) => [n < num ? n : n - 1, text]));

    it("is gone at once when PTT's page shows its place empty, whatever the other twin does", () => {
      const port = recordedPttPort({ screen: bigPage(was, 23180), answers: { "23155\r": bigPage(leftList(was, 23155), 23155), "\r": ARTICLE } });
      const { ended } = locate(port, at(23155));
      expect(port.sent).toEqual(["23155\r"]);
      expect(ended).toEqual([{ arrived: false, reason: NOT_ARRIVED.GONE, stoppedAt: "jump" }]);
    });

    it("is ambiguous, not gone, when the scan finds no twin it can open and its place spans two pages", () => {
      // The tapped twin left the results from the edge of PTT's pages: the
      // articles on its two sides show on different pages.
      const apart = list(23061, 23180, [23140, 23161]);
      const left = leftList(apart, 23161);
      const port = recordedPttPort({
        screen: bigPage(apart, 23180),
        answers: {
          "23161\r": bigPage(left, 23161),
          // Past the last result, PTT puts the cursor on the last one.
          "23191\r": bigPage(left, 23179),
          "23221\r": bigPage(left, 23179),
          "23131\r": bigPage(left, 23131),
          "23101\r": bigPage(left, 23101),
          "\r": ARTICLE
        }
      });
      const { ended } = locate(port, { ...at(23155), row: rowIdentity(line(apart, 23161, null)), lastNum: 23161, around: around(apart, 23161) });
      expect(port.sent).not.toContain("\r");
      expect(ended).toEqual([{ arrived: false, reason: NOT_ARRIVED.AMBIGUOUS, stoppedAt: "scan" }]);
    });

    it("refuses the other twin under the confirm's cursor too, and scans on", () => {
      // Twins on two pages of 30: 23125 and the tapped 23140.
      const apart = list(23061, 23180, [23125, 23140]);
      const tapped = { ...at(23140), row: rowIdentity(line(apart, 23140, null)), around: around(apart, 23140) };
      // Two articles joined before the tapped twin: the scan sees it alone at 23142.
      const once = new Map([...apart].map(([n, text]) => [n > 23130 ? n + 2 : n, text]));
      once.set(23131, UNIQ("j1"));
      once.set(23132, UNIQ("j2"));
      // Then 17 joined before the first twin and 2 between the twins: the
      // confirm's cursor lands on the first twin, the tapped one at 23161.
      const twice = new Map();
      for (const [n, text] of once) twice.set(n < 23125 ? n : n < 23131 ? n + 17 : n + 19, text);
      for (let n = 23125; n < 23142; n++) twice.set(n, UNIQ("k" + n));
      twice.set(23148, UNIQ("m1"));
      twice.set(23149, UNIQ("m2"));
      expect([once.get(23125), once.get(23142), twice.get(23142), twice.get(23161)]).toEqual([TWIN, TWIN, TWIN, TWIN]);
      expect(twice.get(23143)).not.toBe(TWIN);
      const port = recordedPttPort({
        screen: bigPage(apart, 23180),
        answers: {
          "23140\r": bigPage(once, 23140),
          "23142\r": bigPage(twice, 23142),
          "23170\r": bigPage(twice, 23170),
          "23161\r": bigPage(twice, 23161),
          "\r": ARTICLE
        }
      });
      const { ended } = locate(port, tapped);
      expect(port.sent).toEqual(["23140\r", "23142\r", "23170\r", "23161\r", "\r"]);
      expect(ended).toEqual([{ arrived: true, num: 23161, pinned: false, acted: "opened" }]);
    });
  });

  // One article of the author, date and title in the list the reader saw, and
  // one on PTT's page, but not the same: the tapped one was deleted and
  // posted again, and stands after the articles that followed it.
  describe("a row deleted and posted again", () => {
    const once = list(23151, 23180, [23160]);
    const target = { ...tap(23135), row: rowIdentity(line(once, 23160, null)), lastNum: 23160, around: around(once, 23160) };
    const without = nums => {
      const left = [...once].filter(([n]) => !nums.includes(n)).map(([, text]) => text).concat(nums.map(n => once.get(n)));
      return new Map(left.map((text, i) => [23151 + i, text]));
    };

    it("at the end of the list is refused, and gone: its own place is empty", () => {
      const now = without([23160]);
      expect(now.get(23180)).toBe(TWIN);
      const port = recordedPttPort({
        screen: bigPage(once, 23180),
        answers: { "23160\r": bigPage(now, 23160), "\r": ARTICLE }
      });
      const { ended } = locate(port, target);
      expect(port.sent).toEqual(["23160\r"]);
      expect(ended).toEqual([{ arrived: false, reason: NOT_ARRIVED.GONE, stoppedAt: "jump" }]);
    });

    it("opens a row that stayed while its two neighbours were posted again", () => {
      const now = without([23158, 23159]);
      expect(now.get(23158)).toBe(TWIN);
      const port = recordedPttPort({
        screen: bigPage(once, 23180),
        answers: { "23160\r": bigPage(now, 23160), "23158\r": bigPage(now, 23158), "\r": ARTICLE }
      });
      const { ended } = locate(port, target);
      expect(port.sent).toEqual(["23160\r", "23158\r", "\r"]);
      expect(ended).toEqual([{ arrived: true, num: 23158, pinned: false, acted: "opened" }]);
    });
  });

  it("tells the caller, as Enter goes out, whether the row is surely the one tapped", () => {
    const pair = list(23151, 23180, [23158, 23159]);
    const one = new Map([...pair].filter(([n]) => n !== 23159));
    const run = now => {
      const found = [];
      const when = f => found.push(f);
      const port = recordedPttPort({ screen: bigPage(pair, 23180), answers: { "23158\r": bigPage(now, 23158), "\r": ARTICLE } });
      locate(port, { ...tap(23135), row: rowIdentity(line(pair, 23158, null)), lastNum: 23158, around: around(pair, 23158), act: { ...enter, when } });
      expect(port.sent).toEqual(["23158\r", "\r"]);
      return found;
    };
    expect(run(pair)).toEqual([{ num: 23158, pinned: false, sure: true }]);
    expect(run(one)).toEqual([{ num: 23158, pinned: false, sure: false }]);
  });

  it("ignores a context built for another row", () => {
    const port = recordedPttPort({ screen: bigPage(seen, 23180), answers: { "23135\r": bigPage(seen, 23135), "\r": ARTICLE } });
    const { ended } = locate(port, { ...tap(23135), around: around(seen, 23136) });
    expect(ended).toEqual([{ arrived: false, reason: NOT_ARRIVED.AMBIGUOUS, stoppedAt: "jump" }]);
  });
});

describe("PageRoute.locate: the full list", () => {
  const LIST = searchCassette.pageScreens[0];
  const full = () => listFacts(LIST, 18);
  // The article code's landing: the cursor on row y, the footer cleared.
  const landed = (y, text = LIST[y]) => {
    const rowTexts = LIST.slice();
    rowTexts[18] = " 351282" + LIST[18].slice(6);
    rowTexts[y] = ">" + text.slice(1);
    rowTexts[23] = "";
    return listFacts(rowTexts, y);
  };
  const row = y => ({ ...rowIdentity(LIST[y]), code: "1gIeu-3A" });

  it("goes by the article code when it is known", () => {
    const port = recordedPttPort({ screen: full(), answers: { "#1gIeu-3A\r": landed(10) } });
    const { ended } = locate(port, { board: "C_Chat", list: "full", row: row(10), lastNum: 351200 });
    expect(port.sent).toEqual(["#1gIeu-3A\r"]);
    expect(ended).toEqual([{ arrived: true, num: 351274, pinned: false, acted: null }]);
  });

  it("tells two rows of one author and title apart by the code", () => {
    // PTT's row 11 repeats row 10's facts: the code lands on one of them.
    const twin = landed(11, LIST[10].replace("351274", "351275"));
    const port = recordedPttPort({ screen: full(), answers: { "#1gIeu-3A\r": twin } });
    expect(locate(port, { board: "C_Chat", list: "full", row: row(10), lastNum: 351274 }).ended[0]).toMatchObject({ arrived: true, num: 351275 });
  });

  it("stops unexpected when the code lands on a row showing another article", () => {
    const port = recordedPttPort({ screen: full(), answers: { "#1gIeu-3A\r": landed(12) } });
    expect(locate(port, { board: "C_Chat", list: "full", row: row(10), lastNum: 351274 }).ended).toEqual([
      { arrived: false, reason: NOT_ARRIVED.UNEXPECTED, stoppedAt: "article-code" }
    ]);
  });

  it("lands on a pinned row without a number", () => {
    const port = recordedPttPort({ screen: full(), answers: { "#1gIeu-3A\r": landed(20) } });
    expect(locate(port, { board: "C_Chat", list: "full", row: row(20) }).ended).toEqual([
      { arrived: true, num: null, pinned: true, acted: null }
    ]);
  });

  it("is gone when PTT finds no such code, with its box closed", () => {
    const shown = src(aidMissFx, "list");
    const port = recordedPttPort({
      screen: shown,
      answers: { "#1AAAAAAA\r": src(aidMissFx, "not-found"), " ": src(aidMissFx, "back") }
    });
    const row = { ...rowIdentity(shown.rowTexts[shown.curY]), code: "1AAAAAAA" };
    const { ended } = locate(port, { board: "Test", list: "full", row, lastNum: 2 });
    expect(port.sent).toEqual(["#1AAAAAAA\r", " "]);
    expect(ended).toEqual([{ arrived: false, reason: NOT_ARRIVED.GONE, stoppedAt: "article-code" }]);
  });

  it("is refused when PTT refuses the code search, with its box closed", () => {
    const rowTexts = LIST.slice();
    rowTexts[22] = "此狀態下無法使用搜尋文章代碼(AID)功能";
    rowTexts[23] = "                    請按任意鍵繼續";
    const port = recordedPttPort({ screen: full(), answers: { "#1gIeu-3A\r": listFacts(rowTexts, 23), " ": full() } });
    const { ended } = locate(port, { board: "C_Chat", list: "full", row: row(10) });
    expect(port.sent).toEqual(["#1gIeu-3A\r", " "]);
    expect(ended).toEqual([{ arrived: false, reason: NOT_ARRIVED.REFUSED, stoppedAt: "article-code" }]);
  });

  it("without the code, jumps by number and looks at the lower numbers first", () => {
    // Twenty articles above it were deleted: 351274 now shows another
    // article, and the target is 351254, a page lower.
    const now = new Map();
    for (let n = 351230; n <= 351282; n++) now.set(n, FILLER(n));
    now.set(351254, LIST[10].slice(7));
    const page = cursor => listPage(LIST.slice(0, 3), now, cursor, "");
    const port = recordedPttPort({ screen: full(), answers: { "351274\r": page(351274), "351254\r": page(351254) } });
    const { ended } = locate(port, { board: "C_Chat", list: "full", row: rowIdentity(LIST[10]), lastNum: 351274 });
    expect(port.sent).toEqual(["351274\r", "351254\r"]);
    expect(ended).toEqual([{ arrived: true, num: 351254, pinned: false, acted: null }]);
  });
});

describe("PageRoute.locate: what it refuses and what supersedes it", () => {
  const was = results(65605);
  const screen = () => resultsPage(was, 65624);

  it("sends nothing for a row with no identity, a mail list or an invalid board", () => {
    const port = recordedPttPort({ screen: screen() });
    const route = new PageRoute(port);
    const row = identityOf(was, 65619);
    expect(route.locate({ board: "C_Chat", list: "results", row: null, lastNum: 65619 }, () => {})).toBe(false);
    expect(route.locate({ board: "C_Chat", list: "results", row: rowIdentity("  1234 -    7/07 -            (本文已被刪除)"), lastNum: 1 }, () => {})).toBe(false);
    expect(route.locate({ board: "C_Chat", list: "results", row, lastNum: null }, () => {})).toBe(false);
    expect(route.locate({ board: "C_Chat", list: "mail", row, lastNum: 3 }, () => {})).toBe(false);
    expect(route.locate({ board: "no such board!", list: "results", row, lastNum: 3 }, () => {})).toBe(false);
    // A code alone locates only in the full list.
    expect(route.locate({ board: "C_Chat", list: "results", row: { code: "1gIeu-3A" }, lastNum: 3 }, () => {})).toBe(false);
    expect(port.sent).toEqual([]);
  });

  it("does not locate in the old digest list: gem rows have no row identity", () => {
    const port = recordedPttPort({ screen: screen() });
    const route = new PageRoute(port);
    const row = identityOf(was, 65619);
    expect(route.locate({ board: "C_Chat", list: "digest", row, lastNum: 3 }, () => {})).toBe(false);
    expect(port.sent).toEqual([]);
  });

  it("is superseded by a newer run, which starts once PTT has answered the step in flight", () => {
    const port = recordedPttPort({
      screen: screen(),
      answers: { "65619\r": resultsPage(was, 65619), "65610\r": resultsPage(was, 65610) },
      manual: true
    });
    const route = new PageRoute(port);
    const first = [];
    const second = [];
    route.locate({ board: "C_Chat", list: "results", row: identityOf(was, 65619), lastNum: 65619 }, r => first.push(r));
    route.locate({ board: "C_Chat", list: "results", row: identityOf(was, 65610), lastNum: 65610 }, r => second.push(r));
    expect(first).toEqual([{ arrived: false, reason: NOT_ARRIVED.SUPERSEDED, stoppedAt: "jump" }]);
    expect(port.sent).toEqual(["65619\r"]);
    port.reply();
    expect(port.sent).toEqual(["65619\r", "65610\r"]);
    port.reply();
    expect(first).toHaveLength(1);
    expect(second).toEqual([{ arrived: true, num: 65610, pinned: false, acted: null }]);
  });

  it("goes on while PTT answers, however long the steps take together", () => {
    const now = results(65605, 4);
    let clock = 1000;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => clock);
    try {
      const port = recordedPttPort({
        screen: screen(),
        answers: { "65619\r": resultsPage(now, 65619), "65639\r": resultsPage(now, 65628), "65623\r": resultsPage(now, 65623) },
        manual: true
      });
      const { ended } = locate(port, { board: "C_Chat", list: "results", row: identityOf(was, 65619), lastNum: 65619 });
      for (let i = 0; i < 3; i++) {
        clock += 4000;
        port.reply();
      }
      expect(ended).toEqual([{ arrived: true, num: 65623, pinned: false, acted: null }]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("PageRoute.locate over the real command queue", () => {
  it("sends the caller's act right after the confirmation, ahead of commands queued meanwhile", () => {
    const was = results(65605);
    const wire = [];
    const queue = new CommandQueue({ line: stillLine(), send: keys => wire.push(keys) });
    const buf = { rows: ROWS, cols: 80, cur_y: 0, pageState: 2, getRowText: () => "" };
    const route = new PageRoute(commandQueuePort({ queue, buf, post: () => null, connected: () => true }));
    const background = keys => ({ keys, kind: "prefetch-down", expect: (snap, facts) => facts.answer === keys });
    queue.enqueue(background("A"));
    queue.enqueue(background("B"));
    const ended = [];
    const started = route.locate(
      {
        board: "C_Chat",
        list: "results",
        row: identityOf(was, 65619),
        lastNum: 65610,
        act: { keys: "y", kind: "locate-act", expect: facts => facts.answer === "reply" && "replying" }
      },
      r => ended.push(r)
    );
    expect(started).toBe(true);
    const settle = facts => queue.onSettle({}, facts);
    settle({ answer: "A" });
    settle({ answer: "B" });
    // The \f verifies the screen the queued commands left.
    expect(wire).toEqual(["A", "B", "\f"]);
    settle(resultsPage(was, 65624));
    expect(wire.at(-1)).toBe("65610\r\f");
    // A background command queued while the jump is on the wire.
    queue.enqueue(background("C"));
    settle(resultsPage(was, 65610));
    expect(wire.at(-1)).toBe("65619\r\f");
    queue.enqueue(background("D"));
    // The confirmation's answer: the act goes out at once, before C and D.
    settle(resultsPage(was, 65619));
    expect(wire.slice(-1)).toEqual(["y\f"]);
    settle({ ...resultsPage(was, 65619), answer: "reply" });
    expect(ended).toEqual([{ arrived: true, num: 65619, pinned: false, acted: "replying" }]);
    expect(wire.slice(-1)).toEqual(["C"]);
  });

  it("a queued step another owner's flush dropped holds no later run back", () => {
    const was = results(65605);
    const wire = [];
    const queue = new CommandQueue({ line: stillLine(), send: keys => wire.push(keys) });
    const buf = { rows: ROWS, cols: 80, cur_y: 0, pageState: 2, getRowText: () => "" };
    const route = new PageRoute(commandQueuePort({ queue, buf, post: () => null, connected: () => true }));
    queue.enqueue({ keys: "A", kind: "prefetch-down", expect: (snap, facts) => facts.answer === "A" });
    const target = { board: "C_Chat", list: "results", row: identityOf(was, 65619), lastNum: 65619 };
    const ended = [];
    route.locate(target, r => ended.push(r));
    // The \f verify waits behind A; the list's next transaction drops it.
    queue.flushPending();
    queue.onSettle({}, { answer: "A" });
    expect(wire).toEqual(["A"]);
    queue.enqueue({ keys: "B", kind: "prefetch-down", expect: (snap, facts) => facts.answer === "B" });
    route.locate(target, r => ended.push(r));
    expect(ended).toEqual([{ arrived: false, reason: NOT_ARRIVED.SUPERSEDED, stoppedAt: "verify" }]);
    queue.onSettle({}, { answer: "B" });
    expect(wire).toEqual(["A", "B", "\f"]);
    queue.onSettle({}, resultsPage(was, 65624));
    expect(wire.at(-1)).toBe("65619\r\f");
    queue.onSettle({}, resultsPage(was, 65619));
    expect(ended.at(-1)).toEqual({ arrived: true, num: 65619, pinned: false, acted: null });
  });
});
