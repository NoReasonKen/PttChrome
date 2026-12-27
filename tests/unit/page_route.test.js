// The page route (src/js/page_route.js) at its interface: bring PTT to a page
// address over the recorded-screen port and check the keys sent, where the
// route stops and its result; derive the address of the page PTT shows.
import { PageRoute, commandQueuePort } from "../../src/js/page_route";
import { articleAddress, articleListAddress, homeAddress } from "../../src/js/page_address";
import { recordedPttPort } from "./helpers/recorded_ptt_port";

const LEFT = "\x1b[D";
const READING_FOOTER = "  瀏覽 第 1/2 頁 ( 45%)  目前顯示: 第 1~23 行  (y)回應(X%)推文(h)說明(←)離開 ";
const MAIL_FOOTER = "  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~18 行  (y)回信 (h)說明 (←/q)離開 ";
const LIST_TITLE = "【板主:someone】     看板《Test》";

function facts(kind, over = {}, rows = {}) {
  const rowTexts = new Array(24).fill("");
  for (const [r, text] of Object.entries(rows)) rowTexts[r] = text;
  return { kind, boardName: null, cursorRowNum: null, rows: 24, rowTexts, curX: 0, curY: 0, ...over };
}

const mainMenu = () => facts("menu", {}, { 0: "【主功能表】", 5: "  (M)ail   【 私人信件區 】" });
const reading = (mark = "文章內文") => facts("article", { pageState: 3 }, { 5: mark, 23: READING_FOOTER });
const mailArticle = () => facts("article", {}, { 5: "信件內文", 23: MAIL_FOOTER });
const mailList = () => facts("clean-list", {}, { 0: "【郵件選單】", 23: " 鴻雁往返 " });
const boardList = (over = {}) =>
  facts("clean-list", { boardName: "Test", curY: 20, cursorRowNum: 200, pageState: 2, ...over },
    { 0: LIST_TITLE, 20: "   200 + 1/01 someone    □ the newest", 23: " 文章選讀  (y)回應 " });
const results = () =>
  facts("clean-list", { boardName: "Test", curY: 4 }, { 0: "【板主:someone】     系列《Test》", 23: " 系列文章  (y)回應 (←)離開 " });
const entryScreen = () => facts("article", {}, { 3: "看板公告", 23: "                    請按任意鍵繼續" });
const pollQuestion = () =>
  facts("prompt", { curX: 48, curY: 22 }, {
    0: "本看板正在進行以下投票：",
    2: "(1) Test 板規修訂意見調查",
    22: "現在可以投票嗎？ (y)投票 (s)不要再問 [N]晚點再說 : "
  });
const CTRL_C = "\x03";
const codeLanded = () =>
  facts("transient", { boardName: "Test", curY: 10, cursorRowNum: 101 },
    { 0: LIST_TITLE, 10: ">  101 + 1/01 someone    □ the target", 23: "" });
const notFound = () =>
  facts("transient", { boardName: "Test", curY: 23 }, {
    0: LIST_TITLE,
    22: "找不到這個文章代碼(AID)，可能是文章已消失，或是你找錯看板了",
    23: "                    請按任意鍵繼續"
  });
const searchRefused = () =>
  facts("transient", { boardName: "Test", curY: 23 }, {
    0: LIST_TITLE,
    22: "此狀態下無法使用搜尋文章代碼(AID)功能",
    23: "                    請按任意鍵繼續"
  });
const opened = () => facts("article", {}, { 1: " 標題 the target", 23: READING_FOOTER });

const ARTICLE = articleAddress("Test", "1gIeu-3A");

function bring(port, address) {
  const route = new PageRoute(port);
  const results = [];
  const started = route.bring(address, r => results.push(r));
  return { route, results, started };
}

describe("PageRoute.bring: the home dashboard", () => {
  it("has arrived at the main menu without a key", () => {
    const port = recordedPttPort({ screen: mainMenu() });
    const { results } = bring(port, homeAddress());
    expect(port.sent).toEqual([]);
    expect(results).toEqual([{ arrived: true, address: homeAddress(), landing: null }]);
  });

  // PTT's own prompt takes ← as an edit of the text typed.
  it("leaves PTT's board prompt with its abort key", () => {
    const prompt = facts("prompt", { curX: 34, curY: 1 }, { 0: "【 選擇看板 】", 1: "請輸入看板名稱(按空白鍵自動搜尋): " });
    const port = recordedPttPort({ screen: prompt, answers: { [CTRL_C]: [boardList()], [LEFT]: [mainMenu()] } });
    const { results } = bring(port, homeAddress());
    expect(port.sent).toEqual([CTRL_C, LEFT]);
    expect(results[0]).toMatchObject({ arrived: true });
  });

  it("backs out with ← until the main menu", () => {
    const port = recordedPttPort({ screen: mailArticle(), answers: { [LEFT]: [mailList(), mainMenu()] } });
    const { results } = bring(port, homeAddress());
    expect(port.sent).toEqual([LEFT, LEFT]);
    expect(results[0]).toMatchObject({ arrived: true, address: { kind: "home" } });
  });

  it("stops when ← keeps changing the screen without reaching the menu", () => {
    const screens = [1, 2, 3, 4, 5, 6, 7].map(n => facts("clean-list", {}, { 5: "level " + n }));
    const port = recordedPttPort({ screen: mailArticle(), answers: { [LEFT]: screens } });
    const { results } = bring(port, homeAddress());
    expect(port.sent).toEqual(new Array(6).fill(LEFT));
    expect(results).toEqual([{ arrived: false, reason: "unexpected", stoppedAt: "escape" }]);
  });

  it("stops when ← does not change the screen", () => {
    const port = recordedPttPort({ screen: mailArticle(), answers: { [LEFT]: mailArticle() } });
    const { results } = bring(port, homeAddress());
    expect(results).toEqual([{ arrived: false, reason: "unexpected", stoppedAt: "escape" }]);
  });
});

describe("PageRoute.bring: an article", () => {
  it("goes from the main menu by board, article code and Enter", () => {
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: { "sTest\r": boardList(), "#1gIeu-3A\r": codeLanded(), "\r": opened() }
    });
    const { results, started } = bring(port, ARTICLE);
    expect(started).toBe(true);
    expect(port.sent).toEqual(["sTest\r", "#1gIeu-3A\r", "\r"]);
    expect(results).toEqual([{
      arrived: true,
      address: ARTICLE,
      landing: { titleRow: LIST_TITLE, cursorRow: ">  101 + 1/01 someone    □ the target" }
    }]);
  });

  it("jumps from an article PTT shows as a board's, without backing out", () => {
    const port = recordedPttPort({
      screen: reading(),
      answers: { "sTest\r": boardList(), "#1gIeu-3A\r": codeLanded(), "\r": opened() }
    });
    const { results } = bring(port, ARTICLE);
    expect(port.sent).toEqual(["sTest\r", "#1gIeu-3A\r", "\r"]);
    expect(results[0].arrived).toBe(true);
  });

  it("backs out of a mail first, then dismisses the board's entry screen", () => {
    const port = recordedPttPort({
      screen: mailArticle(),
      answers: { [LEFT]: [mailList(), mainMenu(), boardList()], "sTest\r": entryScreen(), "#1gIeu-3A\r": codeLanded(), "\r": opened() }
    });
    const { results } = bring(port, ARTICLE);
    expect(port.sent).toEqual([LEFT, LEFT, "sTest\r", LEFT, "#1gIeu-3A\r", "\r"]);
    expect(results[0].arrived).toBe(true);
  });

  // #430: PTT's poll question is declined with Ctrl-C (晚點再說), never ←.
  it("declines the poll question after the notes, then goes on to the article", () => {
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: { "sTest\r": entryScreen(), [LEFT]: pollQuestion(), [CTRL_C]: boardList(), "#1gIeu-3A\r": codeLanded(), "\r": opened() }
    });
    const { results } = bring(port, ARTICLE);
    expect(port.sent).toEqual(["sTest\r", LEFT, CTRL_C, "#1gIeu-3A\r", "\r"]);
    expect(results[0]).toMatchObject({ arrived: true, declinedPoll: true });
  });

  it("declines the poll question the jump from an article meets", () => {
    const port = recordedPttPort({
      screen: reading(),
      answers: { "sTest\r": pollQuestion(), [CTRL_C]: boardList(), "#1gIeu-3A\r": codeLanded(), "\r": opened() }
    });
    const { results } = bring(port, ARTICLE);
    expect(port.sent).toEqual(["sTest\r", CTRL_C, "#1gIeu-3A\r", "\r"]);
    expect(results[0]).toMatchObject({ arrived: true, declinedPoll: true });
  });

  it("ends on the list after declining, and says so", () => {
    const port = recordedPttPort({ screen: mainMenu(), answers: { "sTest\r": pollQuestion(), [CTRL_C]: boardList() } });
    const { results } = bring(port, articleListAddress("Test"));
    expect(port.sent).toEqual(["sTest\r", CTRL_C]);
    expect(results[0]).toMatchObject({ arrived: true, declinedPoll: true });
  });

  it("leaves search results for the full list before the article code", () => {
    const port = recordedPttPort({
      screen: reading(),
      answers: { "sTest\r": results(), [LEFT]: boardList(), "#1gIeu-3A\r": codeLanded(), "\r": opened() }
    });
    const { results: ended } = bring(port, ARTICLE);
    expect(port.sent).toEqual(["sTest\r", LEFT, "#1gIeu-3A\r", "\r"]);
    expect(ended[0].arrived).toBe(true);
  });

  // Under the legacy caption every list shares, the title's tail tells the
  // results (#372): # is never sent inside them.
  it("leaves search results under the legacy caption, told by their title, before the article code", () => {
    const legacyResults = facts("clean-list", { boardName: "Test", curY: 4 },
      { 0: "【板主:someone】     系列《Test》", 23: " 文章選讀  (y)回應 " });
    const port = recordedPttPort({
      screen: reading(),
      answers: { "sTest\r": legacyResults, [LEFT]: boardList(), "#1gIeu-3A\r": codeLanded(), "\r": opened() }
    });
    const { results: ended } = bring(port, ARTICLE);
    expect(port.sent).toEqual(["sTest\r", LEFT, "#1gIeu-3A\r", "\r"]);
    expect(ended[0].arrived).toBe(true);
  });

  it("is gone when PTT answers that the code finds no article, after closing that box over the list", () => {
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: { "sTest\r": boardList(), "#1gIeu-3A\r": notFound(), " ": boardList() }
    });
    const { results } = bring(port, ARTICLE);
    expect(port.sent).toEqual(["sTest\r", "#1gIeu-3A\r", " "]);
    expect(results).toEqual([{ arrived: false, reason: "gone", stoppedAt: "article-code" }]);
  });

  it("stops unexpected when the not-found box does not close onto the list", () => {
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: { "sTest\r": boardList(), "#1gIeu-3A\r": notFound(), " ": notFound() }
    });
    expect(bring(port, ARTICLE).results).toEqual([{ arrived: false, reason: "unexpected", stoppedAt: "article-code" }]);
  });

  it("is refused when PTT will not search by code there, with its box closed", () => {
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: { "sTest\r": boardList(), "#1gIeu-3A\r": searchRefused(), " ": boardList() }
    });
    expect(bring(port, ARTICLE).results).toEqual([{ arrived: false, reason: "refused", stoppedAt: "article-code" }]);
    // Space closes PTT's pressanykey box, so the board's list shows again.
    expect(port.sent).toEqual(["sTest\r", "#1gIeu-3A\r", " "]);
  });

  it("is refused when PTT stays on the main menu instead of opening the board", () => {
    const port = recordedPttPort({ screen: mainMenu(), answers: { "sTest\r": mainMenu() } });
    expect(bring(port, ARTICLE).results).toEqual([{ arrived: false, reason: "refused", stoppedAt: "board" }]);
  });

  it("stops on an unexpected screen when Enter does not open the article", () => {
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: { "sTest\r": boardList(), "#1gIeu-3A\r": codeLanded(), "\r": boardList() }
    });
    expect(bring(port, ARTICLE).results).toEqual([{ arrived: false, reason: "unexpected", stoppedAt: "open" }]);
  });

  it("times out when PTT does not answer", () => {
    const port = recordedPttPort({ screen: mainMenu(), answers: { "sTest\r": "timeout" } });
    expect(bring(port, ARTICLE).results).toEqual([{ arrived: false, reason: "timeout", stoppedAt: "board" }]);
  });

  it("is disconnected when the connection goes away mid-route", () => {
    const port = recordedPttPort({ screen: mainMenu(), answers: { "sTest\r": boardList() }, manual: true });
    const { results } = bring(port, ARTICLE);
    port.reply();
    port.disconnect();
    expect(port.sent).toEqual(["sTest\r", "#1gIeu-3A\r"]);
    expect(results).toEqual([{ arrived: false, reason: "disconnected", stoppedAt: "article-code" }]);
  });

  it("is superseded when its step is dropped while still connected", () => {
    const port = recordedPttPort({ screen: mainMenu(), answers: { "sTest\r": "flushed" } });
    expect(bring(port, ARTICLE).results).toEqual([{ arrived: false, reason: "superseded", stoppedAt: "board" }]);
  });
});

describe("PageRoute.bring: an article list", () => {
  it("arrives on the board's full list", () => {
    const port = recordedPttPort({ screen: mainMenu(), answers: { "sTest\r": boardList() } });
    const { results } = bring(port, articleListAddress("Test"));
    expect(port.sent).toEqual(["sTest\r"]);
    expect(results[0]).toMatchObject({ arrived: true, address: { kind: "articleList", board: "Test", anchor: null, list: "full" } });
  });

  it("places the selection on its anchor article without opening it", () => {
    const port = recordedPttPort({ screen: mainMenu(), answers: { "sTest\r": boardList(), "#1gIeu-3A\r": codeLanded() } });
    const { results } = bring(port, articleListAddress("Test", "1gIeu-3A"));
    expect(port.sent).toEqual(["sTest\r", "#1gIeu-3A\r"]);
    expect(results[0].arrived).toBe(true);
  });

  it("still arrives on the list when its anchor article is gone, with PTT's not-found box closed", () => {
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: { "sTest\r": boardList(), "#1gIeu-3A\r": notFound(), " ": boardList() }
    });
    const { results } = bring(port, articleListAddress("Test", "1gIeu-3A"));
    expect(port.sent).toEqual(["sTest\r", "#1gIeu-3A\r", " "]);
    expect(results).toEqual([
      { arrived: true, address: articleListAddress("Test", "1gIeu-3A"), landing: null }
    ]);
  });
});

describe("PageRoute.bring: supersede and refusals", () => {
  it("ends the earlier route as superseded and starts the next once PTT answers its step", () => {
    const port = recordedPttPort({
      screen: mainMenu(),
      answers: { "sTest\r": boardList(), "sOther\r": boardList({ boardName: "Other" }) },
      manual: true
    });
    const route = new PageRoute(port);
    const first = [];
    const second = [];
    route.bring(ARTICLE, r => first.push(r));
    expect(port.sent).toEqual(["sTest\r"]);
    route.bring(articleListAddress("Other"), r => second.push(r));
    expect(first).toEqual([{ arrived: false, reason: "superseded", stoppedAt: "board" }]);
    // Nothing new on the wire while PTT still owes the first step its answer.
    expect(port.sent).toEqual(["sTest\r"]);
    port.reply();
    // The answer to the superseded step went nowhere; the next route starts
    // from the screen PTT now shows (a list, where s works directly).
    expect(port.sent).toEqual(["sTest\r", "sOther\r"]);
    port.reply();
    expect(first).toHaveLength(1);
    expect(second[0]).toMatchObject({ arrived: true, address: { board: "Other" } });
  });

  it("refuses an address it cannot bring PTT to", () => {
    const port = recordedPttPort({ screen: mainMenu() });
    const route = new PageRoute(port);
    expect(route.bring(null, () => {})).toBe(false);
    expect(route.bring({ kind: "boardList", board: "Test" }, () => {})).toBe(false);
    expect(route.bring({ kind: "article", board: "Test", aid: "not a code" }, () => {})).toBe(false);
    expect(port.sent).toEqual([]);
  });
});

describe("PageRoute.addressOf", () => {
  const of = (screen, post = null) => new PageRoute(recordedPttPort({ screen, post })).addressOf();

  it("is the home dashboard on the main menu", () => {
    expect(of(mainMenu())).toEqual(homeAddress());
  });

  it("is the article whose code PTT proved", () => {
    expect(of(reading(), { board: "Test", aid: "1gIeu-3A" })).toEqual(ARTICLE);
    expect(of(reading())).toBe(null);
  });

  it("is a board's full article list", () => {
    expect(of(boardList())).toEqual(articleListAddress("Test"));
  });

  it("has none for search results, the mail list or an unproven screen", () => {
    expect(of({ ...results(), pageState: 2 })).toBe(null);
    expect(of({ ...mailList(), pageState: 2 })).toBe(null);
    expect(of(facts("transient"))).toBe(null);
  });
});

describe("commandQueuePort", () => {
  function port() {
    const cmds = [];
    const buf = { rows: 2, cols: 80, cur_y: 1, pageState: 2, getRowText: r => "row " + r };
    let up = true;
    const p = commandQueuePort({
      queue: { enqueue: cmd => cmds.push(cmd) },
      buf,
      post: () => null,
      connected: () => up
    });
    return { p, cmds, drop: () => { up = false; } };
  }

  it("reads the terminal buffer", () => {
    expect(port().p.screen()).toEqual({ rowTexts: ["row 0", "row 1"], rows: 2, curY: 1, pageState: 2 });
  });

  it("sends each step as a full-repaint command without a limit of its own", () => {
    const { p, cmds } = port();
    const seen = [];
    p.send({ keys: "#x\r", kind: "k", expect: f => f.ok && "yes" }, { done: v => seen.push(["done", v]), fail: r => seen.push(["fail", r]) });
    p.send({ keys: "sX\r", kind: "b", fullRepaint: false, askRedrawSoon: true, expect: () => false }, { done: () => {}, fail: r => seen.push(["fail", r]) });
    expect(cmds[0]).toMatchObject({ keys: "#x\r", fullRepaint: true, askRedrawSoon: false });
    expect(cmds[1]).toMatchObject({ keys: "sX\r", fullRepaint: false, askRedrawSoon: true });
    expect(cmds[0].expect({}, { ok: true })).toBe("yes");
    cmds[0].onDone("yes");
    cmds[0].onFail("timeout");
    cmds[1].onFlushed();
    expect(seen).toEqual([["done", "yes"], ["fail", "timeout"], ["fail", "flushed"]]);
  });
});
