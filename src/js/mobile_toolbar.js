// 手機底部導覽（components/MobileToolbar）該顯示哪些動作 —— 純函式，讀 buf 不讀 DOM。
// App 在每次 screenSettled 算一次、有變才通知元件（App.onScreenContextChange）。
//
//   pager  ：pageState 3 且**這一幀**底列真的是 pager 狀態列（prompt 幀會沿用舊的
//            pageState，見 long_push_gate.atPagerStatusRow），且游標不在輸入欄。
//   mail   ：pager 是站內信（parsePagerFooterContext）。信件的 X 是別的鍵、沒有看板 ⇒
//            不給推／分享／同主題；y 的 label 是「回信」（mail.c 的 pager）。
//   push   ：pager && !mail，送 X（mbbsd/more.c pager_common_cmds 'X'）。
//   reply  ：pager，送 y（同表 'y'＝回文；信件 pager 由 mail.c 接成回信）。
//   share  ：pager && !mail（deep link 需要看板，見 deep_link_controller.shareCurrentPostLink）。
//            放在「更多」裡（工具列本身留給高頻動作）。
//   refresh：這一幀重整得了（screen_refresh.refreshTargetFromFacts，與 F5 攔截同一個判準）。
//   end    ：pager／文章列表／看板列表，送 End（文末／最後一筆；pmore 與列表的 KEY_END）。
//   threadNav：pager && !mail，「更多」裡的同主題前／下／首篇（[ ] =）與列表前／下篇（b f），
//            同表 'pager_common_cmds'。
//   post   ：文章列表（列表好讀 session 持有，或 《看板》＋文章列表 footer），送 Ctrl+P
//            （mbbsd/bbs.c 的 bbs_cmd_new_post）。游標在輸入欄（prompt 開著）時不給。
//            Also on the mailbox list (postMail: labelled 寫信; Ctrl+P is mail.c#m_send, #230).
//   postMail: the post slot writes a mail (the mailbox list).
//   unreadJump：文章列表（同 post 的判準），「更多」裡的「跳到第一篇未讀」（unread_jump.js）。
//   markAllRead：文章列表（同 post 的判準），「更多」裡的「已讀／未讀設定…」，開 `v` 的選擇 sheet（mark_all_read.ask，#299）。
//   boardCountsSwitch / boardCounts / boardSort: the easy-reading board list puts
//            PTT's view switches in More (#221). boardCountsSwitch: favorites and a
//            class's boards can show article counts / board numbers (PTT's `c`);
//            boardCounts: the number column shows article totals now (the label
//            follows). boardSort: PTT's `S` is offered; boardSortFavorites: on
//            the favorites, where it reorders them through a confirmation
//            sheet (the label says so), else PTT's by-name / by-class switch.
//            The session answers (board_list_session.listToggles), not the screen:
//            with easy reading off, PTT's keys work as they always did.
//   userListToggle：好讀拿著線上使用者列表時，`f` 會切到的視圖（'friends'／'all'，
//            user_list.userListToggleTarget），否則 null；「更多」裡的「只看好友」／
//            「顯示全部使用者」送 f（#199）。使用者列表沒有 post／unreadJump／markAllRead。
//   userQuery：列表好讀呈現線上使用者列表且閒置（user_query.UserQuery.available，與右鍵選單、
//            指令面板同一個判準），「更多」裡的「查詢網友」（#199）。
//   postInfo：好讀呈現看板文章且閒置（post_info.PostInfo.articleAvailable，與右鍵選單同一個
//            判準），「更多」裡的「文章資訊」（#261）。
//   boardInfo：列表好讀呈現看板的文章列表且閒置（board_info.BoardInfo.available，與右鍵選單、
//            `i` 同一個判準），「更多」裡的「看板資訊」（#288）。
//   boardNotes: easy reading presents a board's article list and is idle
//            (board_notes.BoardNotes.available, the predicate of `b` and the
//            context menu): 進板畫面 in More (#292).
//   pollResults: the same without the digest list (poll_results.PollResults.available,
//            the predicate of `R` and the context menu): 投票結果 in More (#301).
//   articleMovie: easy reading presents an article PTT takes for an animation
//            and nothing runs over it (article_movie.ArticleMovie.offered, the
//            predicate of the context menu too): 播放動畫 in More (#300, #551).
//   whereAmI：列表好讀呈現看板的文章列表（或文摘）且閒置（whereami.WhereAmI.available，與右鍵選單、
//            Ctrl-W 同一個判準），「更多」裡的「我在哪」（#293）。
//   queryPage：使用者查詢頁（user_query）顯示中：按鍵與「更多」可用（頁面接手按鍵），
//            其餘動作都針對頁面底下被拿著的列表，一律關掉；「更多」裡的登出（PTT 被查詢佔線，送不出去）反灰。
//            A page of PTT's own screen (screen_page.js: the board entry
//            screen, #292; an article's animation, #300) shows the same way.
//   help   ：底列寫著 `(h)說明`／`(h)按鍵說明`（看板列表／文章列表／主功能表 footer、
//            pager 狀態列；vs_footer 與 pmore.c 的提示都在 b_lines），「更多」裡的「操作說明」送 h
//            ⇒ 新版說明選單（好讀開著時是 help_menu.js 的 bottom sheet）。手機上這些畫面的底列
//            常被收起（卡片／好讀文章），點不到原生的 (h)說明。游標在輸入欄時不給；主功能表（含子選單）
//            也不給，理由同 contentTools（sheet 再多一列就把整個選單蓋住、遮罩點不到）。
//   contentTools：「更多」裡的全選／上傳圖片／圖片上傳紀錄。主功能表（含子選單）不給：那裡沒有
//            內容可選、上傳也只能退回複製到剪貼簿，卻會把 sheet 撐到蓋住整個選單（遮罩點不到）。
//   search ：可開的搜尋種類，與鍵盤攔截同一個判準（article_search.availableSearchKinds）。
//   digest ：文摘（Tab，#298）不是搜尋：「更多」裡一項 'digest'，文章列表才有。文摘是精華區
//            的一個目錄（#325），用返回離開，沒有「離開文摘」。
//   held   ：the page shown is kept while a run drives PTT elsewhere (heldPageContext): every slot
//            keeps its action, greyed.
//   appBar ：頂部 App Bar 的標題（mobile_app_bar.js），同一次計算、同一個通知。
// 判準刻意不看好讀開關：推鈕送的是 X，好讀關掉時就是 PTT 原生推文。

import { parsePagerFooterContext } from './string_util';
import { atPagerStatusRow } from './long_push_gate';
import { availableSearchKinds, digestKindOf, shownPageFacts } from './article_search';
import { boardListContextKind, classifyBoardListScreen } from './board_list_parse';
import { refreshTargetFromFacts, refreshOffered, homeDashboardShown } from './screen_refresh';
import { isGemListTitleRow, isMailListTitleRow } from './screen_titles';
import { isGemListFooter } from './screen_captions';
import { OWNER_ARTICLE_LIST } from './list_render_owner';
import { appBarFromFacts, sameAppBar, EMPTY_APP_BAR } from './mobile_app_bar';
import { MOBILE_KEYPAD_PUSH_KEY } from './mobile_layout';
import { userListToggleTarget } from './user_list';
import { serializedOpHint } from './serialized_op_gate';
import { screenPages, shownLocalPage } from './input_page';

export const EMPTY_TOOLBAR_CONTEXT = Object.freeze({
  push: false, reply: false, mail: false, share: false, threadNav: false, post: false, postMail: false,
  unreadJump: false, aidJump: false, markAllRead: false, boardCountsSwitch: false, boardCounts: false, boardSort: false, boardSortFavorites: false, help: false, contentTools: false, refresh: false, end: false,
  userListToggle: null, gemList: false, gemArticle: false, gemOrigin: false, userQuery: false, postInfo: false, boardInfo: false, boardNotes: false, whereAmI: false, pollResults: false, articleMovie: false, queryPage: false, search: [], digest: null, boardJump: false, appBar: EMPTY_APP_BAR, locked: false, held: false
});

// 送鍵表：key 是 term_view.sendKeyAsUser 的 keyName（單字元或 KeyMap 裡的具名鍵），
// mods 是修飾鍵。Ctrl+P 走 Alt remap（mobile_layout.mobileCtrlKey 同理）：Alt+字母的 byte
// 與 Ctrl 相同，但不會被瀏覽器當成「列印」。
export const TOOLBAR_KEYS = Object.freeze({
  push: { key: MOBILE_KEYPAD_PUSH_KEY },
  reply: { key: 'y' },
  post: { key: 'p', mods: { altKey: true } },
  end: { key: 'End' },
  help: { key: 'h' },
  userListToggle: { key: 'f' }
});

// The toolbar buttons that open the compose page (#208), by compose kind.
const TOOLBAR_COMPOSE_KINDS = Object.freeze({ reply: 'reply', post: 'post' });

// Reply and post open the compose page when the core takes the action; false
// (no compose, or it declined) leaves the button to send its key as before.
// That key reaches the entrance its keyboard key has, which owns what a
// declined compose means: over a mail (easy_reading.openReplyCompose) or the
// mailbox (list_session's 'compose-post') it is refused there with the
// unsupported hint, never PTT's own mail screens (#230).
export function openToolbarCompose(core, name) {
  const kind = TOOLBAR_COMPOSE_KINDS[name];
  if (!kind || !core || typeof core.openCompose !== 'function') return false;
  return !!core.openCompose(kind);
}

// 底列有沒有「(h)說明」這顆提示（文字判準，不看 pageState：主功能表、看板列表、文章列表、
// pager 都適用；說明選單自己的 `(h)小天使` 不算）。
const HELP_HINT_RE = /\(h\)(?:按鍵)?說明/;
export function hasHelpHint(lastRowText) {
  return HELP_HINT_RE.test(lastRowText || '');
}

// 工具列的固定格位。**每一格的位置不隨畫面變**：按鈕依畫面有條件出現時，flex 等寬
// 會讓同一顆按鈕在不同畫面跑到不同位置（使用者回報「搜尋／到底有時在中間有時在旁邊」）。
//   第 1 格：主要動作 —— 文章＝推、列表／主功能表＝搜尋
//   第 2 格：次要動作 —— 文章／信件＝回文（回信）、文章列表＝發文
//            (the mailbox list: write a mail, 寫信, #230)
//   第 3～6 格：重整、到底、按鍵、更多，**永遠都在**；不能用時反灰（不藏）。
// null ＝這個畫面沒有這一格的動作，畫一個空格佔位（寬度照算）。
export const TOOLBAR_SLOT_COUNT = 6;
export function toolbarSlots(c) {
  const ctx = c || EMPTY_TOOLBAR_CONTEXT;
  // A gem item (#325) is read-only: push and reply keep their places, greyed.
  // A gem directory keeps the post slot, greyed.
  const first = ctx.push || ctx.gemArticle ? 'push' : ctx.search && ctx.search.length ? 'search' : null;
  const second = ctx.reply || ctx.gemArticle ? 'reply' : ctx.post || ctx.gemList ? 'post' : null;
  return [first, second, 'refresh', 'end', 'keys', 'more'];
}

// 「更多」裡的文章導覽（label 是 i18n key）。
export const THREAD_NAV_KEYS = Object.freeze([
  { key: '[', label: 'mobileToolbar_threadPrev' },
  { key: ']', label: 'mobileToolbar_threadNext' },
  { key: '=', label: 'mobileToolbar_threadFirst' },
  { key: 'b', label: 'mobileToolbar_articlePrev' },
  { key: 'f', label: 'mobileToolbar_articleNext' }
]);

// The article keys a gem item (#325) takes in gem.c's pager
// (more_list_nav_cmds): the previous and next item. The thread keys are greyed.
export const GEM_NAV_KEYS = Object.freeze(['b', 'f']);

// The mailbox is a list (End, help work) but no article list: its title row
// names the board last visited, and the article list's entrances (post, jump
// to unread, mark all read, refresh) are not offered there (#252).
function isMailList(facts) {
  return !facts.inputField && isMailListTitleRow((facts.rowTexts || [])[0]);
}

function isArticleList(facts) {
  if (facts.inputField || isMailList(facts)) return false;
  return facts.listOwner === OWNER_ARTICLE_LIST || boardListContextKind(facts) === 'article-list';
}

// opts：appBarFromFacts 的 opts（pageState 以外的 articleTitle／articleBoard／prev）。
export function toolbarContextFromFacts(facts, pageState, opts) {
  if (!facts) return EMPTY_TOOLBAR_CONTEXT;
  const last = (facts.rowTexts || [])[facts.rows - 1] || '';
  // 游標在輸入欄＝pmore 自己的 prompt（`/` 搜尋、`:` 跳行…）開著：它畫在倒數第二列、
  // 狀態列留著，光看底列還是 pager；這時推／回文／到底按下去只會打進 prompt。
  const pager = pageState === 3 && !facts.inputField && atPagerStatusRow(last);
  const mail = pager && parsePagerFooterContext(last) === 'mail';
  const o = opts || {};
  // A gem item read over its directory (#325, opts.gemArticle): a read-only
  // copy of a post. A gem directory: the board's digest or one in it.
  const gemArticle = pager && !mail && !!o.gemArticle;
  const gemList = !pager && !facts.inputField && isGemListTitleRow((facts.rowTexts || [])[0] || '') && isGemListFooter(last);
  const article = pager && !mail && !gemArticle;
  const lists = !facts.inputField && (isArticleList(facts) || isMailList(facts) || !!classifyBoardListScreen(facts));
  const menu = boardListContextKind(facts) === 'menu';
  const userListToggle = pager ? null : userListToggleTarget(facts);
  // The user list (#199) is held like an article list, but has no posts.
  const articles = !pager && !userListToggle && !gemList && isArticleList(facts);
  // The mailbox's post slot writes a new mail (#230).
  const mailbox = !pager && isMailList(facts);
  return {
    push: article,
    reply: pager && !gemArticle,
    mail: mail,
    share: article || gemArticle,
    switchBoard: article,
    threadNav: article || gemArticle,
    gemArticle: gemArticle,
    gemList: gemList,
    // 到原文 needs the core's say (mobileToolbarContext): the item's URL line.
    gemOrigin: false,
    post: articles || mailbox,
    postMail: mailbox,
    unreadJump: articles,
    // Needs the list session's say (mobileToolbarContext): a search result set
    // or the mailbox takes no jump by code.
    aidJump: false,
    markAllRead: articles,
    boardCountsSwitch: !pager && !!o.boardToggles && o.boardToggles.counts != null,
    boardCounts: !pager && !!(o.boardToggles && o.boardToggles.counts),
    boardSort: !pager && !!(o.boardToggles && o.boardToggles.sort),
    boardSortFavorites: !pager && !!(o.boardToggles && o.boardToggles.sort === 'favorites'),
    userListToggle: userListToggle,
    help: !facts.inputField && !menu && hasHelpHint(last),
    contentTools: !menu,
    refresh: !!o.connected && refreshOffered(refreshTargetFromFacts(facts, pageState, {
      articleBoard: o.articleBoard,
      listOpened: o.listOpened,
      home: o.home
    })),
    end: pager || lists,
    search: availableSearchKinds(facts),
    // The digest entry (More sheet): 'digest', never over a mailbox.
    digest: articles ? digestKindOf(facts) : null,
    // Going to a board is navigation, no search kind of the article list's sheet.
    boardJump: articles,
    appBar: appBarFromFacts(facts, { ...(opts || {}), pageState: pageState })
  };
}

// The page's own bars while a run drives PTT through screens the reader never
// sees: its title and its toolbar entries, greyed in their places until the
// run ends. `context` is what the page showed before the run.
export function heldPageContext(context) {
  return { ...EMPTY_TOOLBAR_CONTEXT, ...context, locked: true, held: true };
}

const PAGE_BARS = ['list', 'boards', 'gem', 'article'];

// The view keeps a list or an article shown for a run (term_view.keepsPage).
function keptPageContext(core) {
  const shown = core && core._screenContext;
  if (!shown || !shown.appBar || PAGE_BARS.indexOf(shown.appBar.kind) < 0) return null;
  return core.view && core.view.keepsPage && core.view.keepsPage() ? heldPageContext(shown) : null;
}

// A list held after a failure (listSession.failed) stays the page shown,
// whatever PTT shows by then, such as a message box over the board's title:
// its bars stay with it, and refresh retries (screen_refresh 'list-retry').
function failedListContext(core) {
  const shown = core && core._screenContext;
  const kind = shown && shown.appBar && shown.appBar.kind;
  const session = kind === 'boards' ? core.boardListSession : kind === 'list' || kind === 'gem' ? core.listSession : null;
  if (!session || !session.failed || !session.failed() || homeDashboardShown(core)) return null;
  return { ...shown, refresh: true, locked: false, held: false };
}

export function mobileToolbarContext(core) {
  // A page revealed during a handoff, until its real page takes over.
  const revealed = core && core.navigationStack && core.navigationStack.toolbarContext();
  if (revealed) return revealed;
  // A page over the list or the article (a user query, #199; a page of PTT's
  // own screen, screen_page.js): the App Bar of what is under it until the
  // page shows, then the page's. Before the article's cover below: the
  // article's animation runs as an operation over the article (article_movie.js).
  const over = core && [core.userQuery, ...screenPages(core)].find((p) => p && p.appBar());
  // While the page shows, Keys and More work over it (its keys go to the page,
  // its takeKey), and every entry that acts on what is held under it stays
  // off (the empty context). Until then the whole bar is locked.
  if (over) {
    const shown = over.pageShown;
    return {
      ...EMPTY_TOOLBAR_CONTEXT, appBar: over.appBar(), locked: !shown, queryPage: shown,
      // A page the app holds itself is asked for again at its reader's refresh.
      refresh: over === shownLocalPage(core),
      // By the page's own word, whatever kind it is: the key it takes.
      end: !!over.scrollsBy?.(TOOLBAR_KEYS.end)
    };
  }
  // A far thread jump keeps its source article on screen until it lands, so
  // does the reopen that reads a headerless article's list row, and so does a
  // shortcut search until its results show.
  // A failed one holds that article, with refresh to retry (#193).
  const covered = core && ((core.articleHold && core.articleHold.toolbarContext()) ||
    (core.threadJump && core.threadJump.toolbarContext()) ||
    (core.headerlessReopen && core.headerlessReopen.toolbarContext()) ||
    (core.articleShortcutSearch && core.articleShortcutSearch.toolbarContext()));
  if (covered) return covered;
  // PTT's screens on the way are not the page the reader sees.
  // A failed list is still held for a page PTT may show the screens of (#546): nothing
  // runs over it then, and refresh is the reader's way on.
  const failed = failedListContext(core);
  const ctx = pageToolbarContext(core, failed);
  // A tab of the main view that PTT is not behind (#596) refreshes without PTT.
  return core?.screenRefresh?.shownTab?.() ? { ...ctx, refresh: true } : ctx;
}

function pageToolbarContext(core, failed) {
  const kept = (!serializedOpHint(core) && failed) || keptPageContext(core) || failed;
  if (kept) return kept;
  const facts = shownPageFacts(core);
  const view = (core && core.view) || {};
  const prev = core && core._screenContext && core._screenContext.appBar;
  const ls = core && core.listSession;
  const gemArticle = !!(ls && ls.gemArticleShown && ls.gemArticleShown());
  // The main menu's page state, for a dashboard held over another screen.
  const pageState = core?.homeDashboard?.holdsLostOpen?.() ? 1 : core?.buf ? core.buf.pageState : null;
  const ctx = toolbarContextFromFacts(facts, pageState, {
    gemArticle: gemArticle,
    articleTitle: view._articleTitle,
    articleBoard: view._articleBoard,
    articleTime: view._articleTime,
    articleByline: view._articleByline,
    prev: prev,
    // The gem directory the stack knows is shown (#325): its title, while
    // 你有新信件 hides it from PTT's title row.
    gemTitle: (core && core.navigationStack && core.navigationStack.shownGemTitle &&
      core.navigationStack.shownGemTitle()) || '',
    connected: !!(core && core.conn && core.conn.isConnected),
    listOpened: !!(ls && ls.currentAnchor && ls.currentAnchor()),
    home: homeDashboardShown(core),
    boardToggles: (core && core.boardListSession && core.boardListSession.listToggles &&
      core.boardListSession.listToggles()) || null
  });
  const withQuery = core && core.userQuery && core.userQuery.available() ? { ...ctx, userQuery: true } : ctx;
  const withPostInfo = core && core.postInfo && core.postInfo.articleAvailable() ? { ...withQuery, postInfo: true } : withQuery;
  const withInfo = core && core.boardInfo && core.boardInfo.available() ? { ...withPostInfo, boardInfo: true } : withPostInfo;
  const withWhere = core && core.whereAmI && core.whereAmI.available() ? { ...withInfo, whereAmI: true } : withInfo;
  const withNotes = core && core.boardNotes && core.boardNotes.available() ? { ...withWhere, boardNotes: true } : withWhere;
  const withPoll = core && core.pollResults && core.pollResults.available() ? { ...withNotes, pollResults: true } : withNotes;
  const withMovie = core && core.articleMovie && core.articleMovie.offered() ? { ...withPoll, articleMovie: true } : withPoll;
  // The jump by code: the article list's (#253), or the article's (#281).
  const er = core && core.easyReading;
  const aidJump = (ctx.post && ls && ls.aidJumpBoard && ls.aidJumpBoard()) ||
    (ctx.switchBoard && er && er.aidJumpBoard && er.aidJumpBoard());
  const withAid = aidJump ? { ...withMovie, aidJump: true } : withMovie;
  const gemOrigin = ctx.gemArticle && core.aidNavigation && core.aidNavigation.gemOriginTarget &&
    !!core.aidNavigation.gemOriginTarget();
  return gemOrigin ? { ...withAid, gemOrigin: true } : withAid;
}

const FLAGS = [
  'push', 'reply', 'mail', 'share', 'switchBoard', 'threadNav', 'post', 'postMail', 'unreadJump', 'aidJump', 'markAllRead', 'boardCountsSwitch', 'boardCounts', 'boardSort', 'boardSortFavorites', 'help', 'contentTools', 'refresh', 'end',
  'boardJump', 'userQuery', 'postInfo', 'boardInfo', 'boardNotes', 'whereAmI', 'pollResults', 'articleMovie', 'queryPage', 'locked', 'held', 'gemList', 'gemArticle', 'gemOrigin'
];

export function sameToolbarContext(a, b) {
  if (!a || !b) return a === b;
  for (const f of FLAGS) if (!!a[f] !== !!b[f]) return false;
  if ((a.userListToggle || null) !== (b.userListToggle || null)) return false;
  return (a.search || []).join(',') === (b.search || []).join(',') &&
    (a.digest || null) === (b.digest || null) &&
    sameAppBar(a.appBar || EMPTY_APP_BAR, b.appBar || EMPTY_APP_BAR);
}
