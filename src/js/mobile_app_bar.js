// 手機頂部 App Bar（components/MobileAppBar）的標題 —— 純函式，讀 facts 不讀 DOM。
// 與底部工具列同一次計算（mobile_toolbar.mobileToolbarContext，screenSettled 時、有變才通知）。
// docs/mobile.md「App Bar」。
//
// kind（判斷順序就是優先序）：
//   article  pageState 3：標題＝文章（或信件）檔頭的「標題」列，副標＝看板，同一行靠右＝
//            檔頭的時間，第三行＝作者 ID（暱稱）（#66）。
//            檔頭只在第一頁 ⇒ 由 term_view 跟著 _articleAuthor 一起記（_articleTitle）。
//   list     文章列表（《看板》＋文章列表 footer，或列表好讀 session 持有）：標題＝看板名。
//            row 0 也是 `【板主:xxx】` 形狀 ⇒ 必須先於 menu 判。
//            A prompt or box over a list keeps that row: still the list, never a menu.
//   gem      a gem directory (#325): 文摘 or the directory's title, the board
//            under it (gemBar).
//   boards   看板列表（我的最愛／分類／全部看板）：標題＝row 0 的【X】。
//   menu     其他 row 0 是【X】的畫面（主功能表、所有 domenu 子選單、精華區…）。
// 都不是（prompt、編輯器、半繪的過渡幀）⇒ 沿用上一個（prev），避免標題閃爍。
// The new-mail hint is not part of it: MobileAppBar reads the mail state live from
// the inbox (message_inbox.js, #325), so no page's copy of the App Bar keeps it.
// 沒有返回鍵：返回交給系統邊緣滑動（history_back_guard.js 把返回轉成 ←）。

import { boardListContextKind } from './board_list_parse';
import { OWNER_ARTICLE_LIST } from './list_render_owner';
import { boardNameFromKey, gemTitleOfRow, isBoardTitleRow, parseBoardKey, parseBoardName, parseHeaderTitle, isGemListTitleRow, isMailListTitleRow, MAIL_LIST } from './screen_titles';
import { isGemListFooter } from './screen_captions';
import { i18n } from './i18n';

// The digest's own title in gem.c (bbs.c#enter_digest: GEM_DIGEST_TITLE).
const DIGEST_MENU_TITLE_RE = /^(?:◆\s*)?\[文摘\]$/;

// A gem directory's App Bar (#325): 文摘 for the board's digest, the
// directory's title for a directory in it, the board under it. The middle of
// PTT's title row says 你有新信件 instead while new mail waits: the title is
// then `gemTitle`, the one the page stack knows for the directory shown, or
// else the title shown before.
function gemBar(row0, prev, gemTitle) {
  const board = parseBoardName(row0) || '';
  const mid = gemTitleOfRow(row0) || gemTitle || '';
  if (!mid) return prev.kind === 'gem' && prev.subtitle === board ? prev : bar('gem', i18n('mobileToolbar_digest'), board);
  if (DIGEST_MENU_TITLE_RE.test(mid)) return bar('gem', i18n('mobileToolbar_digest'), board);
  return bar('gem', mid.replace(/^◆\s*/, ''), board);
}

export const EMPTY_APP_BAR = Object.freeze({
  kind: 'other', title: '', subtitle: '', time: '', byline: ''
});

// time／byline：只有文章有（#66：看板同一行靠右的時間、第三行的作者＋暱稱）。
function bar(kind, title, subtitle, time, byline) {
  return {
    kind: kind, title: title || '', subtitle: subtitle || '',
    time: time || '', byline: byline || ''
  };
}

// facts：article_search.searchGateFacts 的形狀（rowTexts/rows/listOwner…）。
// opts：{ pageState, articleTitle, articleBoard, articleTime, articleByline, prev, gemTitle }。
export function appBarFromFacts(facts, opts) {
  const o = opts || {};
  const prev = o.prev || EMPTY_APP_BAR;
  if (!facts) return prev;
  const rowTexts = facts.rowTexts || [];
  const row0 = rowTexts[0] || '';

  if (o.pageState === 3) {
    return bar('article', o.articleTitle, o.articleBoard, o.articleTime, o.articleByline);
  }
  // The mail list's title row names the board last visited (#252).
  if (isMailListTitleRow(row0)) return bar('list', MAIL_LIST, '');
  if (isGemListTitleRow(row0) && isGemListFooter(rowTexts[(facts.rows || rowTexts.length) - 1])) return gemBar(row0, prev, o.gemTitle);
  const ctx = boardListContextKind(facts);
  if (facts.listOwner === OWNER_ARTICLE_LIST || ctx === 'article-list') {
    const board = parseBoardName(row0) || (prev.kind === 'list' ? prev.title : '');
    return bar('list', board, '');
  }
  const head = parseHeaderTitle(row0);
  if (ctx === 'brdlist' || ctx === 'brdlist-other') {
    return bar('boards', head || (prev.kind === 'boards' ? prev.title : ''), '');
  }
  // A prompt or a message box over a board's list (a search, a jump by code)
  // leaves the board's title row: its 【板主:x】 names no menu.
  if (isBoardTitleRow(row0)) {
    const board = boardNameFromKey(parseBoardKey(row0));
    return board ? bar('list', board, '') : prev;
  }
  if (head) return bar('menu', head, '');
  return prev;
}

export function sameAppBar(a, b) {
  if (!a || !b) return a === b;
  return a.kind === b.kind && a.title === b.title &&
    a.subtitle === b.subtitle && a.time === b.time && a.byline === b.byline;
}
