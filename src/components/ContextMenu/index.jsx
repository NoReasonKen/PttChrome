import {
  Fragment,
  Suspense,
  lazy,
  useState,
  useRef,
  useCallback,
  useEffect,
} from "react";
import { i18n } from "../../js/i18n";
import DropdownMenu from "./DropdownMenu";
import ContextSheet from "./ContextSheet";
import { useMobile } from "../useMobile";
import TitleBlacklistModal from "./TitleBlacklistModal";
import LongPushProgressModal from "./LongPushProgressModal";
import LongPushErrorModal from "./LongPushErrorModal";
import AidBoardChoiceModal from "./AidBoardChoiceModal";
import PostInfoModal from "./PostInfoModal";
import BoardInfoModal from "./BoardInfoModal";
import ComposeLayer, { useComposeSnapshot } from "../ComposePage/ComposeLayer";
import WhereAmIModal from "./WhereAmIModal";
import FavSortModal from "./FavSortModal";
import MarkReadChoiceModal from "./MarkReadChoiceModal";
import PixivLookup from "../PixivLookup";

// 用到才開的大彈窗拆成獨立 chunk，不進主 bundle（手機冷啟動少解析一截）。
// 仍在 ContextMenu 掛載時就 render ⇒ chunk 在開站時背景載入、元件照舊常駐，
// 開關語意與拆檔前一致（PrefModal 靠 show 由 false→true 重讀 prefs 也照舊；
// 載入前就被打開的話，掛載當下 show 已是 true，mount effect 一樣會重讀）。
// 名單與量測見 docs/build-modernization.md「主 bundle 拆檔」，守護
// tests/unit/lazy_modal_chunks.test.js。
const PrefModal = lazy(() => import("./PrefModal"));
const CommandPalette = lazy(() => import("./CommandPalette"));
const SearchModal = lazy(() => import("./SearchModal"));
const InputHelperModal = lazy(() => import("./InputHelperModal"));
const LiveHelperModal = lazy(() => import("./LiveHelperModal"));
const LongPushModal = lazy(() => import("./LongPushModal"));
import { pixivLookupAvailable } from "../../js/pixiv_lookup";
import { currentBoardOption, openAidLink } from "../../js/aid_board_choice";
import { refuseAidLink, startAidJump } from "../../js/aid_jump";
import { shownLocalPage } from "../../js/input_page";
import AidJumpModal from "./AidJumpModal";
import DebugRecordNotice from "../DebugRecordNotice";
import MobileToolbar from "../MobileToolbar";
import MobileAppBar from "../MobileAppBar";
import MainView from "../MainView";
import SplitReader from "../SplitReader";
import ArticleTools from "../ArticleTools";
import CommentBar from "../CommentBar";
import AidBackButton from "../AidBackButton";
import MessageInbox from "../MessageInbox";
import HelpMenu from "../HelpMenu";
import { AppUpdates } from "../AppUpdates";
import { onPrefSaveImpl } from "./pref_save";
import {
  easyReadingOn,
  readValuesWithDefault,
  writeValues,
} from "../../js/pref_storage";
import * as prefSync from "../../js/pref_sync";
import {
  cloudSyncSetupRequested,
  cloudSyncUiPolicy,
} from "../../js/cloud_sync_setup";
import {
  parseBlacklist,
  listColRegion,
  appendBlacklistEntry,
  COMMENT_USERID_COL,
  isBlacklistableUserId,
} from "../../js/comment_parse";
import {
  externalSearchQueryFor,
  visibleExternalSearchItems,
  buildExternalSearchUrl,
} from "../../js/external_search";
import {
  isAidLinkAnchor,
  articleTargetFromAnchor,
} from "../../js/article_link_target";
import {
  menuTargetFlags,
  isTouchContextMenu,
  contextMenuDisposition,
  shouldClearTouchSelection,
  listBlacklistTargets,
  copyTextFor,
  copyPreviews,
  replyTargetId,
} from "../../js/context_menu_items";
import { isNativeMenuTarget } from "../../js/preview_targets";
import { isHomeNativeMenuTarget } from "../../js/home_dashboard";
import { isMainViewTarget } from "../../js/main_view";
import { pushMaxBytes } from "../../js/long_push";
import { longPushAvailable } from "../../js/long_push_gate";
import { holdsLostOpen } from "../../js/open_owner";
import { clearDraft, writeDraft } from "../../js/long_push_draft";
import { quickPushPlan } from "../../js/comment_bar";
import { serializedOpHint } from "../../js/serialized_op_gate";
import {
  availableSearchKinds,
  searchFailureHint,
  searchModeOf,
  cursorSubject,
  searchSheetKinds,
  withBoardJump,
  startFilter,
  normalizeSearchText,
  shownPageFacts,
  submitSearch,
} from "../../js/article_search";
import { refreshOffered } from "../../js/screen_refresh";
import { userListToggleTarget } from "../../js/user_list";
import { rememberSearch } from "../../js/search_history";
import { promptUserQuery, queryAuthor } from "../../js/user_query";
import { showBoardNotes } from "../../js/board_notes";
import { showPollResults } from "../../js/poll_results";
import { showArticleMovie } from "../../js/article_movie";
import { showArticlePostInfo, showListPostInfo } from "../../js/post_info";
import { showBoardInfo } from "../../js/board_info";
import { showWhereAmI } from "../../js/whereami";
import { BoardSearchBridge } from "../../js/board_search_bridge";
import { readSelectionText } from "../../render/screen_chunk";
import { commentCardCopyText } from "../../render/comment_card";
import { HINT_ERROR } from "../../js/status_hint";
import {
  menuTargetFromElement,
  setMenuTargetHighlight,
} from "../../js/menu_target_highlight";
import { menuAnchorRect } from "../../js/sheet_placement";
import { realEntryRow } from "../../js/stack_list_layer";

function noop() {}

// 探路中的遮罩（LongPushProgressModal）。
const PREFLIGHT_PROGRESS = {
  index: 0,
  total: 0,
  phase: "preflight",
  waitSec: 0,
  message: "",
};

const EVENT_KEY_BY_HOT_KEY = {
  ["C".charCodeAt(0)]: "copy",
  ["E".charCodeAt(0)]: "copyLinkUrl",
  ["P".charCodeAt(0)]: "paste",
  ["T".charCodeAt(0)]: "openUrlNewTab",
};

// Quick-add one blacklist entry (author id or title keyword) through the SAME
// persist pipeline the settings modal uses: localStorage → cloud sync (no-op when
// signed out) → onValuesPrefChange (re-parse + redraw). NOT onPrefSaveImpl — that
// carries settings-modal-only side effects (modalShown/easy-reading re-entry).
// appendBlacklistEntry returns null when the entry is already present/empty →
// skip the whole pipeline (no updatedAt bump pinging other devices for nothing).
const quickAddBlacklist = (pttchrome, prefKey, entry) => {
  const values = readValuesWithDefault();
  const appended = appendBlacklistEntry(values[prefKey], entry);
  if (appended === null) return;
  const newValues = { ...values, [prefKey]: appended };
  writeValues(newValues);
  prefSync.savePrefs(newValues);
  pttchrome.onValuesPrefChange(newValues);
};

// The command palette turns easy reading on or off through the settings page's
// save pipeline (localStorage, cloud sync, onValuesPrefChange), then reapplies
// easy reading as closing the settings page does. Not onPrefSaveImpl: that path
// carries fromPrefModal and would fill the login cache from stored credentials.
const setEasyReading = (pttchrome, on) => {
  const values = readValuesWithDefault();
  if (!!values.enableEasyReading === on) return;
  const newValues = { ...values, enableEasyReading: on };
  writeValues(newValues);
  prefSync.savePrefs(newValues);
  try {
    pttchrome.onValuesPrefChange(newValues);
    pttchrome.switchToEasyReadingMode?.(pttchrome.view.useEasyReadingMode);
  } catch (e) {
    console.error("command palette: failed to apply easy reading", e);
  }
};

const menuHandlerByEventKey = {
  addAuthorBlacklist: (pttchrome, { blacklistAuthorTarget }) =>
    quickAddBlacklist(pttchrome, "blacklist", blacklistAuthorTarget),
  // 列表好讀模式：把游標下那一列設成「以前已讀、以後未讀」的分界。整條序列
  //（真游標跳號 → v → w+Enter）由 listSession 序列化，這裡只傳目標序號。
  markReadUnread: (pttchrome, { markReadTarget }) =>
    pttchrome.listSession.markReadUnreadBefore(markReadTarget.num),
  // 設為全部已讀（v → v⏎）：序列與可用判定都在 js/mark_all_read.js。
  markAllRead: (pttchrome) => pttchrome.markAllRead.start(),
  // The board list's view switches (#221): the same entrance as the `c` and `S` keys.
  boardCounts: (pttchrome) => pttchrome.boardListSession?.toggleCounts(),
  boardSort: (pttchrome) => pttchrome.boardListSession?.toggleSort(),
  // 線上使用者列表的好友／全部切換（#199）：送 f，與實體鍵盤同一條分派。
  userListToggle: (pttchrome) => pttchrome.view.sendKeyAsUser("f"),
  // 查詢網友（線上使用者列表，#199）：開輸入 sheet，送出才問 PTT（js/user_query.js）。
  userQuery: (pttchrome) => promptUserQuery(pttchrome),
  // The board entry screen (#292): the same entrance as `b` (js/board_notes.js).
  boardNotes: (pttchrome) => showBoardNotes(pttchrome),
  // An article's animation (#300): the same entrance as `p` (js/article_movie.js).
  pollResults: (pttchrome) => showPollResults(pttchrome),
  articleMovie: (pttchrome) => showArticleMovie(pttchrome),
  // 查詢作者（文章列表，#254）：選取那一列再送 Ctrl-Q（js/user_query.js）。
  queryAuthor: (pttchrome, { authorQueryTarget }) =>
    queryAuthor(pttchrome, authorQueryTarget),
  // 文章資訊（#261）：文章列表那一列（先選取再送 Q），或文章本身（js/post_info.js）。
  postInfo: (pttchrome, { postInfoTarget }) =>
    showListPostInfo(pttchrome, postInfoTarget),
  articlePostInfo: (pttchrome) => showArticlePostInfo(pttchrome),
  // 看板資訊（#288）：整個看板的，不是那一列的（js/board_info.js）。
  boardInfo: (pttchrome) => showBoardInfo(pttchrome),
  // 我在哪（#293）：Ctrl-W（js/whereami.js）。
  whereAmI: (pttchrome) => showWhereAmI(pttchrome, 23),
  // 看板列表：把右鍵那一列的看板設為已讀（跳號 → v）。目標在開選單當下就算好了。
  boardMarkRead: (pttchrome, { boardMarkReadTarget }) =>
    pttchrome.boardMarkRead.start(boardMarkReadTarget),
  copy: (pttchrome, { selectedText }) => pttchrome.doCopy(selectedText),
  copyAnsi: (pttchrome) => pttchrome.doCopyAnsi(),
  paste: (pttchrome) => pttchrome.doPaste(),
  openUrlNewTab: (pttchrome, { aElement }) =>
    pttchrome.doOpenUrlNewTab(aElement),
  // 三個「內容當下算得出來」的複製項一律走 copyTextFor —— 選單裡畫的預覽用的是
  // 同一個函式，使用者看到什麼就複製到什麼。
  copyLinkUrl: (pttchrome, state) =>
    pttchrome.doCopy(copyTextFor("copyLinkUrl", state)),
  // 「本篇」刻意不走 copyTextFor：讀不到「※ 文章網址」那行時要按 Q 問 PTT，還要
  // 自己回原處（見 deep_link_controller）。copyTextFor 那條只服務預覽。
  copyArticleLink: (pttchrome) =>
    pttchrome.deepLinkController.copyCurrentPostLink(),
  // 游標下那篇（不是「本篇」）：文章代碼與分享連結。target 在開選單當下就算好了。
  copyArticleAid: (pttchrome, state) =>
    pttchrome.doCopy(copyTextFor("copyArticleAid", state)),
  copyArticleDeepLink: (pttchrome, state) =>
    pttchrome.doCopy(copyTextFor("copyArticleDeepLink", state)),
  // 手機推文卡片：長按那一則／整段合併推文（預覽與複製同源，同上）。
  copyComment: (pttchrome, state) =>
    pttchrome.doCopy(copyTextFor("copyComment", state)),
  copyCommentAll: (pttchrome, state) =>
    pttchrome.doCopy(copyTextFor("copyCommentAll", state)),
  // 回覆這則推文：推文列切成 →、預填「帳號 」並叫出輸入框。只是預填，送出照推文列。
  replyComment: (pttchrome, { replyCommentTarget }) =>
    pttchrome.commentBar?.prefill?.({
      type: "arrow",
      text: replyCommentTarget + " ",
    }),
  selectAll: (pttchrome) => pttchrome.doSelectAll(),
  // 圖片上傳（urusai）：開檔案選擇器／開上傳紀錄面板。實作在
  // js/image_upload_controller.js，App 在建構時掛成 pttchrome.imageUpload。
  uploadImage: (pttchrome) => pttchrome.imageUpload.openFilePicker(),
  uploadHistory: (pttchrome) => pttchrome.imageUpload.openPanel(),
};

// Menu actions on an entry of a list shown again from its live layer (#124).
// They act through PTT or on the list, so they wait until PTT shows the real
// list, then act on the same entry there, found by identity. Other items, such
// as copying, do not need PTT and run at once.
const layerEntryHandlerByEventKey = {
  addAuthorBlacklist: menuHandlerByEventKey.addAuthorBlacklist,
  markReadUnread: (pttchrome, { layerEntry }) => {
    const row = realEntryRow(pttchrome, layerEntry);
    const target =
      row != null && pttchrome.listSession.markReadTargetAtRow(row);
    if (target) pttchrome.listSession.markReadUnreadBefore(target.num);
  },
  boardMarkRead: (pttchrome, { layerEntry }) => {
    const row = realEntryRow(pttchrome, layerEntry);
    const target = row != null && pttchrome.boardMarkRead.targetAtRow(row);
    if (target) pttchrome.boardMarkRead.start(target);
  },
};

// Of those, the writes: one dropped before PTT could run it is named.
const MARK_READ_KEYS = new Set(["markReadUnread", "boardMarkRead"]);

const initialState = {
  // --- Menu state ---
  open: false,
  pageX: 0,
  pageY: 0,
  contextOnUrl: "",
  onHomeDashboard: false,
  aElement: undefined,
  // 游標下的連結指向哪一篇文章（{ board, aid }）；null → 兩個文章選項不出現。
  contextArticle: null,
  // 「本篇」是哪一篇（aidNavigation.findLocalPostAid()，零副作用）。只用來算
  // 「複製本篇文章連結」的預覽；null → 那一項不畫預覽，但照樣可點。
  currentArticle: null,
  // eventKey → 已截斷的預覽字串（context_menu_items.copyPreviews 算好的）。
  previews: {},
  // 長按的推文卡片內容（render/comment_card.commentCardCopyText；null ＝ 不在卡片上）。
  commentCopy: null,
  selectedText: "",
  urlEnabled: false,
  normalEnabled: false,
  selEnabled: false,
  // Quick-add blacklist targets under the right-click cursor (null → item hidden).
  blacklistAuthorTarget: null,
  blacklistAuthorExists: false,
  blacklistTitleTarget: null,
  // 長按／右鍵的推文是誰推的（「回覆這則」；推文列沒出現或開關關掉 ⇒ null）。
  replyCommentTarget: null,
  // 列表好讀模式下，右鍵那一列可不可以做「前已讀後未讀」（{ num } / null）。
  // 判定全在 listSession.markReadTargetAtRow（狀態、置底文、header 列）。
  markReadTarget: null,
  // 「設為全部已讀」出不出現（文章列表才有，markAllRead.available）。
  markAllReadEnabled: false,
  // 「看板資訊」出不出現（好讀文章列表才有，boardInfo.available，#288）。
  boardInfoEnabled: false,
  // 「我在哪」出不出現（好讀文章列表才有，whereAmI.available，#293）。
  whereAmIEnabled: false,
  // The board list's view switches ({ counts } or null, boardListSession.listToggles).
  boardToggles: null,
  // 線上使用者列表上 `f` 會切到的視圖（'friends'／'all'），其他畫面 null（#199）。
  userListToggle: null,
  // 「查詢網友」出不出現（線上使用者列表才有，userQuery.available）。
  userQueryEnabled: false,
  // Whether 進板畫面 shows (a board's article list, boardNotes.available, #292).
  boardNotesEnabled: false,
  // 「查詢作者」的對象（{ num, pinnedKey, author } / null，#254）：
  // listSession.authorQueryTargetAtRow。
  authorQueryTarget: null,
  // 「文章資訊」的文章列（{ num, pinnedKey, title } / null，#261）：
  // listSession.postInfoTargetAtRow。
  postInfoTarget: null,
  // 文章畫面的「文章資訊」出不出現（postInfo.articleAvailable，#261）。
  articlePostInfoEnabled: false,
  // Whether 播放動畫 shows (an article, articleMovie.available, #300).
  articleMovieEnabled: false,
  // Whether 投票結果 shows (the article list, not the digest list, #301).
  pollResultsEnabled: false,
  // 看板列表右鍵那一列的看板（{ num, name } / null），boardMarkRead.targetAtRow。
  boardMarkReadTarget: null,
  // The live layer's entry the menu was opened on (#124; NavigationStack
  // layerEntryAt), or null when it was opened on the screen PTT shows.
  layerEntry: null,
  // 選單作用的那篇文章（列表列／手機卡片；js/menu_target_highlight.js）。選單開著
  // 時在畫面上標出來，避免對錯的文章操作。null ＝ 不是在文章列上開的。
  menuTarget: null,
  // 長按的對象（那一列／卡片／觸點）的 client 矩形 { top, bottom, x }：手機選單據此
  // 浮在它旁邊、不蓋住它（js/sheet_placement.js）。與 highlightMenuTarget 無關。
  menuAnchor: null,
  // 右鍵當下是不是在文章畫面（決定「複製本篇連結」出不出現）。
  articleLinkEnabled: false,
  // External search items shown for the current selection (already filtered by the
  // enabled flag + each item's match rule), and the normalized query they use.
  externalSearchItems: [],
  externalSearchQuery: "",
  // 圖片上傳總開關（enableImageUpload），開選單當下現讀。
  imageUploadEnabled: false,
  // 兩個小幫手的顯示開關（預設關），同樣開選單當下現讀。
  inputHelperEnabled: false,
  liveArticleHelperEnabled: false,
  // 指令面板的選單項（enableCommandPalette）與它顯示在右邊的快捷鍵，開選單當下現讀。
  commandPaletteEnabled: false,
  commandPaletteKey: "",
  // 長推文一鍵發送：好讀開關＋「現在這個畫面按 X 推得了文嗎」。
  longPushEnabled: false,
  // 輸入框顯示「會分成幾則」用的**預估**上限；真正送出時由 LongPushSession 依
  // 推文輸入列的 prompt（自己的帳號）與畫面上的推文列（有沒有 IP 欄）校正。
  // 這個保守初值只在「輸入框還沒開過」時成立——開的那一刻 openLongPush 會現算。
  longPushMaxBytes: pushMaxBytes({}),
  // --- Modal state ---
  showsInputHelper: false,
  showsTitleBlacklist: false,
  titleBlacklistDraft: "",
  showsLongPush: false,
  // 探路（startPreflight）從 PTT 畫面讀回來的事實，交給輸入框顯示：禁不禁噓、
  // 這次會不會被降級成 →、目前在不在冷卻。null ＝ 沒探過路。
  longPushPreflight: null,
  // LongPushSession 的進度快照（null ＝ 沒在送，遮罩不出現）。探路期間也用它
  // （phase: 'preflight'），使用者按下 X 之後才不會什麼都沒有。
  longPushProgress: null,
  // 推不出去的終局（探路被擋／送出中止／取消）。內含 PTT 的原文訊息與還沒送出
  // 的內容，null ＝ 沒有錯誤框。
  longPushError: null,
  showsLiveArticleHelper: false,
  showsSettings: false,
  // 搜尋彈窗（docs/article-search.md）：種類＝觸發的鍵／工具列選的那項；
  // searchKinds＝開的當下這個畫面能用的種類（切換用）。
  showsSearch: false,
  searchKind: "title",
  searchKinds: [],
  searchExclude: false,
  searchExcludeAllowed: false,
  searchSameTitle: null,
  // Opened on a page revealed during a handoff (#119): the search waits for
  // the real page, and the board kind opens no native prompt meanwhile.
  searchHeld: false,
  aidJumpHeld: null,
  // The sheet is the board switch of an easy-reading article (#262): no background
  // `s` prompt, the board is entered through aidNavigation.startBoard.
  searchSwitchBoard: false,
  // 沒寫看板的 #AID（js/aid_board_choice.js）：aidChoice＝二選一彈窗 { aid, currentBoard }；
  // 選「指定看板」後搜尋彈窗以看板種類開啟，searchAidTarget＝{ aid } 讓它只挑板名。
  aidChoice: null,
  searchAidTarget: null,
  // Article information (#261, js/post_info.js): the box PTT drew, read
  // ({ aid, board, url, urlNote, details }); null = closed.
  postInfo: null,
  // Board information (#288, js/board_info.js): the rows PTT's `i` drew
  // ({ board, moderators, items }); null = closed.
  boardInfo: null,
  // Where the board is (#293, js/whereami.js): the screen PTT's Ctrl-W drew
  // ({ levels, path }); null = closed.
  whereAmI: null,
  // Reordering the favorites (#221, board_list_session._askFavSort): the
  // confirmation sheet before PTT's `S` prompt.
  showsFavSort: false,
  // `v` on the easy-reading article list (#299, mark_all_read.ask): the
  // read-state choice sheet.
  showsMarkReadChoice: false,
  showsAidJump: false,
  // 指令面板（js/command_palette.js）：paletteCtx＝開的當下量好的「這一刻能做什麼」。
  showsPalette: false,
  paletteCtx: null,
  // 從指令面板挑了某個設定項：設定頁開啟後跳到那一項（PrefModal jumpTarget）。
  prefJump: null,
  // --- LiveHelper state ---
  liveHelperEnabled: false,
  liveHelperSec: 1,
};

export const ContextMenu = ({ pttchrome }) => {
  const [state, setState] = useState(initialState);
  const [pixivQuery, setPixivQuery] = useState(null);
  const closePixiv = useCallback(() => setPixivQuery(null), []);
  useEffect(() => {
    pttchrome.openPixivLookup = (query) => {
      if (
        pttchrome.modalShown ||
        !pixivLookupAvailable() ||
        !pttchrome.view?.enablePixivLookup ||
        !/^[1-9][0-9]{0,14}$/.test(query)
      )
        return false;
      setPixivQuery(query);
      return true;
    };
    return () => {
      pttchrome.openPixivLookup = noop;
    };
  }, [pttchrome]);
  // Debug 模式（設定→關於）：獨立 useState、不進 initialState —— onMenuSelect 等
  // 路徑會 update(initialState) 全量 reset，混進去會被誤關。runtime-only：不進
  // pref_storage/pref_sync，重新整理即重設為關閉。
  const [debugMode, setDebugMode] = useState(false);
  // 設定頁窄版在某個分類裡時登記：系統返回先回分類清單（App.dismissTopSheet）。
  const registerSettingsBack = useCallback(
    (fn) =>
      typeof pttchrome.registerSheetDismiss === "function"
        ? pttchrome.registerSheetDismiss(fn)
        : undefined,
    [pttchrome],
  );
  // 手機版面：長按選單與搜尋改成 bottom sheet（components/MobileSheet）。
  const mobile = useMobile(pttchrome);
  // Several handlers both read state for a side-effect AND set it, so we mirror
  // state into a ref (synced every render) and read stateRef.current in
  // callbacks to avoid stale closures.
  const stateRef = useRef(state);
  stateRef.current = state;
  const menuDiag = useRef({ open: false, reason: "dismiss" });
  useEffect(() => {
    const previous = menuDiag.current;
    if (previous.open !== state.open) {
      pttchrome.debugRecorder?.log(
        state.open ? "contextMenu.open" : "contextMenu.close",
        {
          reason: state.open ? "contextmenu" : previous.reason,
        },
      );
      previous.open = state.open;
      previous.reason = "dismiss";
    }
  }, [pttchrome, state.open]);
  useEffect(
    () => () => {
      if (menuDiag.current.open)
        pttchrome.debugRecorder?.log("contextMenu.close", {
          reason: "unmount",
        });
    },
    [pttchrome],
  );
  // 底部推文列交給探路的那一則（{ text, type }）；onPreflight 一回來就取走清空。
  const quickPushRef = useRef(null);
  const backWhenPaletteCloses = useRef(false);
  // Shallow-merge a partial into state; undefined → no-op.
  const update = useCallback((partial) => {
    if (partial !== undefined) setState((s) => ({ ...s, ...partial }));
  }, []);
  useEffect(() => {
    const openUpdates = (event) =>
      update({
        showsSettings: true,
        prefJump: {
          tab: "about",
          key: "section:about_update_title",
          showUpdateOffer: !!event.detail?.showOffer,
          n: Date.now(),
        },
      });
    window.addEventListener("pttchrome:open-updates", openUpdates);
    return () =>
      window.removeEventListener("pttchrome:open-updates", openUpdates);
  }, [update]);

  // pttchrome.modalShown（終端機鍵盤／焦點的總閘門）由 render state **推導**，不由各個
  // 事件處理器手動兩邊維護：任何一條關閉路徑中途 throw／early-return，都不會留下
  // 「畫面上有對話框、app 卻以為沒有」的失同步 —— 那個失同步會讓 term_view 的 keyup
  // 與 pttchrome 的 mouseover/mouseup 永久把焦點搶回隱藏 input #t，整頁只能重整才能
  // 打字。回歸守護：tests/e2e/offline/connect_failure.offline.spec.js。
  //
  // 界線（刻意維持現狀，勿順手擴大）：showsInputHelper／showsLiveArticleHelper 一直
  // 都不算 modal（終端機在它們開著時仍收鍵盤），ui_behavior.offline.spec.js 的
  // 「點到 Mantine 圖示(SVG) 不崩潰」正是靠 InputHelper 屬「非 modal 浮層」才測得到。
  //
  // 長推文的兩層都算 modal：輸入框要收鍵盤（同標題黑名單），送出中的進度遮罩更
  // 是**必須**——整段序列都在程式化地按 PTT 的鍵，使用者這時打字會插進 X → 型別
  // → 內容 的中間，pttbbs 的 typeahead 會把中間那幀吞掉（command_queue.js 檔頭）。
  const modalOpen =
    !!pixivQuery ||
    state.showsSettings ||
    state.showsTitleBlacklist ||
    state.showsLongPush ||
    state.showsSearch ||
    state.showsPalette ||
    !!state.aidChoice ||
    !!state.postInfo ||
    !!state.boardInfo ||
    !!state.whereAmI ||
    state.showsFavSort ||
    state.showsMarkReadChoice ||
    state.showsAidJump ||
    !!state.longPushProgress ||
    !!state.longPushError;
  // The compose screens (#208) hold their own modal source; the toolbar only
  // hides under them.
  const composeShown = useComposeSnapshot(pttchrome).mode !== "idle";
  useEffect(() => {
    pttchrome.setModalOpen("contextMenu", modalOpen);
    if (!modalOpen && backWhenPaletteCloses.current) {
      backWhenPaletteCloses.current = false;
      pttchrome.aidNavigation?.backFromButton();
    }
  }, [pttchrome, modalOpen]);

  // 送出進度由 LongPushSession 推上來（它是純 JS，不認得 React）。
  useEffect(() => {
    const session = pttchrome.longPush;
    if (!session) return undefined;
    session.onChange = (progress) => update({ longPushProgress: progress });
    // 探路的結果。遮罩收掉與「開輸入框／開錯誤框」**必須在同一次 update**：分兩次
    // 的話 modalOpen 會 true→false→true，中間那一幀終端機會把焦點搶回隱藏 input #t
    // （modal_shown_sources.test.js / connect_failure.offline.spec.js 守的那個坑）。
    session.onPreflight = (result) => {
      // 底部推文列（comment_bar.js）來的：沒有要使用者先看一眼的事就直接送，不開輸入框。
      const quick = quickPushRef.current;
      quickPushRef.current = null;
      if (quick && !result.blocked) {
        const maxBytes = result.maxBytes || stateRef.current.longPushMaxBytes;
        const plan = quickPushPlan(result, quick, maxBytes);
        if (plan.direct) {
          // 遮罩不收：探路那層直接接到送出的進度（modalOpen 不閃 false，理由同上）。
          update({
            showsLongPush: false,
            longPushPreflight: null,
            longPushMaxBytes: maxBytes,
            longPushProgress: PREFLIGHT_PROGRESS,
          });
          // 不在這裡同步重入 session：此刻還在它的 _preflightDone 裡。
          setTimeout(() => {
            if (!session.start({ text: plan.text, type: quick.type, maxBytes }))
              update({ longPushProgress: null });
          }, 0);
          return;
        }
      }
      update(
        result.blocked
          ? {
              longPushProgress: null,
              showsLongPush: false,
              longPushPreflight: null,
              longPushError: result,
            }
          : {
              longPushProgress: null,
              showsLongPush: true,
              longPushPreflight: result,
              longPushMaxBytes:
                result.maxBytes || stateRef.current.longPushMaxBytes,
            },
      );
    };
    // 送出階段的終局（失敗／取消）。成功不走這裡（session 自己閃一則 toast）。
    session.onResult = (result) =>
      update({ longPushProgress: null, longPushError: result });
    // 整段成功送完＝草稿唯一該清的時機。送到一半失敗／取消都刻意留著，使用者才
    // 有機會把沒送出去的那段救回來（long_push_draft.js 檔頭）。
    session.onSent = () => clearDraft();
    return () => {
      session.onChange = null;
      session.onPreflight = null;
      session.onResult = null;
      session.onSent = null;
    };
  }, [pttchrome, update]);

  const onContextMenu = useCallback(
    (event) => {
      // **preventDefault 不可以再無條件放在最前面**：壓在內嵌預覽圖上時要整個放行
      // 瀏覽器原生選單（另存圖片／複製圖片／以智慧鏡頭搜尋）——那是唯一入口，沒有
      // 任何網頁 API 叫得出來。三個分支的**順序**由 contextMenuDisposition 決定
      // （純函式，守護 tests/unit/context_menu_disposition.test.js）。
      const { CmdHandler } = pttchrome;
      const touch = isTouchContextMenu(event);
      const disposition = contextMenuDisposition({
        nativeTarget:
          isNativeMenuTarget(event.target) ||
          (isMainViewTarget(event.target) &&
            isHomeNativeMenuTarget(event.target)),
        doDOMMouseScroll: CmdHandler.getAttribute("doDOMMouseScroll") === "1",
        // 不帶 touch：拖選取把手後補發的 contextmenu 沒有觸控標記（見該函式註解）。
        mobile: pttchrome.mobile,
        selectMode: pttchrome.mobileSelectMode,
      });
      pttchrome.debugRecorder?.log("contextMenu.process", {
        disposition,
        touch,
      });
      if (disposition === "swallow") {
        // 「按住右鍵滾輪翻頁」放開右鍵時補發的那一次，照舊吞掉。
        event.stopPropagation();
        event.preventDefault();
        CmdHandler.setAttribute("doDOMMouseScroll", "0");
        return;
      }
      if (disposition === "native") return; // 一個 preventDefault 都不准叫
      event.stopPropagation();
      event.preventDefault();
      pttchrome.contextMenuShown = true;
      // 清掉之前先記下長按自動選起來的那個詞：外部搜尋要拿它當關鍵字
      // （external_search.externalSearchQueryFor）。
      let longPressWord = "";
      if (
        shouldClearTouchSelection({
          mobile: pttchrome.mobile,
          touch,
          selectMode: pttchrome.mobileSelectMode,
        })
      ) {
        longPressWord = readSelectionText();
        window.getSelection().removeAllRanges();
      }
      // just in case the selection get de-selected
      if (window.getSelection().isCollapsed) {
        pttchrome.lastSelection = null;
      } else {
        pttchrome.lastSelection = pttchrome.view.getSelectionColRow();
      }

      const target = event.target;
      let contextOnUrl = "";
      // closest 而非「只看 parentElement」：連結內部最深可到 a > span > span
      // （LinkSegmentBuilder 的 TwoColorWord / ForceWidthWord），只找一層的舊寫法
      // 在 DBCS 雙色字上會漏判 ⇒ 對那種連結按右鍵時「複製連結網址」「複製文章
      // 代碼」整組不出現。與 pttchrome.jsx#isAnchorTarget 同一個修法。
      const aElement = target.closest ? target.closest("a") : null;
      // 文章代碼連結的 href 是佔位用的 "#"（導航靠 onClick + preventDefault），
      // 不是一條真的網址 —— 當成 URL 的話「複製連結網址」會複製到一個孤零零的
      // '#'，而且 urlEnabled 變 true 會讓整組 normalEnabled 項目（含「複製本篇
      // 文章連結」）全部消失。改由 contextArticle 那兩個專用項目服務它。
      if (
        aElement &&
        !isAidLinkAnchor(aElement) &&
        !aElement.hasAttribute("data-pixiv-id")
      )
        contextOnUrl = aElement.getAttribute("href");
      // 游標下的連結指向哪一篇（文章代碼連結 or 內文裡的 ptt.cc 文章網址）。
      // 沒寫看板的 #AID 用目前文章的看板遞補 —— 與 pttchrome.jsx 的點擊路徑同一套。
      const contextArticle = articleTargetFromAnchor(
        aElement,
        pttchrome.view && pttchrome.view._articleBoard,
      );

      // replace the &nbsp;
      // readSelectionText：長頁分塊的閉塊要先展開，Firefox 才不會漏字（render/screen_chunk.js）。
      const selectedText = readSelectionText().replace(/ /g, " ");
      // 三個旗標的定義集中在 context_menu_items.menuTargetFlags（selEnabled 曾被
      // 寫成 normalEnabled 的補集 ⇒ 在連結上沒選取也畫出點了沒作用的「複製」）。
      const { urlEnabled, normalEnabled, selEnabled } = menuTargetFlags({
        contextOnUrl,
        selectionCollapsed: window.getSelection().isCollapsed,
        touchLongPress: touch,
      });
      // 偏好一次讀完給下面幾個判定共用（外部搜尋／黑名單／選單開關）。
      const prefs = readValuesWithDefault();
      // 底列（pmore 的 footer / prompt）——長推文的 gating 要靠它分辨站內信。
      // 讀 buf 不讀 DOM（DOM 慢一幀，見 docs/enhanced-addon.md 踩坑 A）。
      const buf = pttchrome.buf;
      const lastRowText = buf.getRowText(buf.rows - 1, 0, buf.cols);

      // 「複製本篇文章連結」的預覽：只走**免費**路徑（讀畫面上的「※ 文章網址:」
      // 那行換算，零副作用、增量掃描有快取）。絕不為了畫一行預覽去按 Q —— 那會被
      // FULLUPDATE 抛回文章列表，理由同 deep_link_controller._syncAddressBar。
      const nav = pttchrome.aidNavigation;
      const currentArticle =
        (normalEnabled &&
          nav &&
          nav.findLocalPostAid &&
          nav.findLocalPostAid()) ||
        null;
      // 手機推文卡片：長按的那則推文（不必拉選取把手到螢幕左緣）。桌機沒有卡片 ⇒ null。
      const commentCopy = commentCardCopyText(target);
      const previews = copyPreviews({
        contextOnUrl,
        contextArticle,
        currentArticle,
        commentCopy,
      });

      // 外部搜尋：每次開選單「現讀」偏好（同下面黑名單判定的手法）→ 設定改完立刻
      // 生效，不必在 pttchrome.jsx#onPrefChange 掛 case。適用條件（純數字）不符的
      // 項目在這裡就被濾掉，DropdownMenu 只負責畫。
      const externalSearchQuery = externalSearchQueryFor({
        selEnabled,
        selectedText,
        longPressWord,
      });
      const externalSearchItems = externalSearchQuery
        ? visibleExternalSearchItems(prefs, externalSearchQuery)
        : [];

      // Quick-add blacklist: which author/title region (if any) sits under the
      // cursor. The ROW comes from the DOM (data-pusher / data-list-author /
      // data-list-title — easy reading is one long accumulated page, so a visual
      // y→buf row mapping would be wrong there); the COLUMN comes from
      // clientToPos (fixed screen cells, x is mode-independent). Comment rows:
      // only the id cells [3, 3+id.length). List rows: author field vs title
      // region per listColRegion.
      //
      // 格子座標算一次共用（黑名單看 col、下面的「前已讀後未讀」看 row）。
      // clientToPos 已處理列表好讀 body 的捲動偏移，row 就是 render row。
      const pos = normalEnabled
        ? pttchrome.clientToPos(event.clientX, event.clientY)
        : null;
      // A list shown again from its live layer while PTT has not caught up
      // (#124): the menu acts on the layer's card, not on the screen PTT
      // still shows below it.
      const layerEntry =
        (normalEnabled && pttchrome.navigationStack?.layerEntryAt?.(target)) ||
        null;
      let blacklistAuthorTarget = null;
      let blacklistAuthorExists = false;
      let blacklistTitleTarget = null;
      const rowElement =
        target.closest &&
        target.closest("[data-pusher], [data-list-author], [data-list-title]");
      if (rowElement && normalEnabled) {
        const col = pos.col;
        const pusher = rowElement.getAttribute("data-pusher");
        const listAuthor = rowElement.getAttribute("data-list-author");
        const listTitle = rowElement.getAttribute("data-list-title");
        // 小天使匿名推文（「<暱稱>小天使」）不是帳號，不給加黑名單。
        if (pusher && isBlacklistableUserId(pusher)) {
          // 手機換行版面（term_view.reflow）一列會折成好幾行，col 對不上畫面上的字
          // ⇒ 整列推文都算 id 區（該列的作者只有一個，不會加錯人）。
          if (
            pttchrome.view.reflow ||
            (col >= COMMENT_USERID_COL &&
              col < COMMENT_USERID_COL + pusher.length)
          ) {
            blacklistAuthorTarget = pusher;
          }
        } else {
          // 手機卡片（view.listCards）：整張卡片＝同一組，作者與標題一起給
          // （context_menu_items.listBlacklistTargets）；桌機看 col 落在哪一欄。
          const cards = !!layerEntry || !!pttchrome.view.listCards;
          const t = listBlacklistTargets({
            cards,
            region: cards ? null : listColRegion(col),
            listAuthor,
            listTitle,
          });
          blacklistAuthorTarget = t.author;
          blacklistTitleTarget = t.title;
        }
        if (blacklistAuthorTarget) {
          blacklistAuthorExists = parseBlacklist(prefs.blacklist).has(
            blacklistAuthorTarget.toLowerCase(),
          );
        }
      }
      // 「回覆這則」：整列推文都算（一列只有一個推文者）；推文列要看得到才給（它在
      // 好讀文章裡、好讀開著才出現 ⇒ 不另判）。小天使匿名推文不是帳號。
      const replyPusher = rowElement && rowElement.getAttribute("data-pusher");
      const replyCommentTarget =
        normalEnabled &&
        prefs.commentReplyMenu &&
        replyPusher &&
        isBlacklistableUserId(replyPusher) &&
        pttchrome.commentBar?.state?.available
          ? replyTargetId(rowElement.textContent, replyPusher)
          : null;

      // 「前已讀後未讀」（列表好讀）：只要列號，可行與否由 listSession 判定
      // ——它一併擋掉非 active／非 buffer、header 列、空白列與置底文。
      const markReadTarget = layerEntry
        ? layerEntry.markRead || null
        : (normalEnabled &&
            pttchrome.listSession &&
            pttchrome.listSession.markReadTargetAtRow(pos.row)) ||
          null;
      const onScreen = !layerEntry;
      // Not under a page held after an open PTT lost.
      const pttArticleShown =
        onScreen && pttchrome.buf.pageState === 3 && !holdsLostOpen(pttchrome);

      update({
        open: true,
        pageX: event.pageX,
        pageY: event.pageY,
        contextOnUrl,
        // 首頁上沒有可選的文字（面板 user-select:none），全選只會選到藏在後面的
        // 終端機格子 ⇒ 不給這一項。
        onHomeDashboard: isMainViewTarget(target),
        aElement,
        contextArticle,
        currentArticle,
        previews,
        commentCopy,
        selectedText,
        urlEnabled,
        normalEnabled,
        selEnabled,
        blacklistAuthorTarget,
        blacklistAuthorExists,
        blacklistTitleTarget,
        replyCommentTarget,
        markReadTarget,
        boardMarkReadTarget: layerEntry
          ? layerEntry.boardMarkRead || null
          : (normalEnabled &&
              pttchrome.boardMarkRead &&
              pttchrome.boardMarkRead.targetAtRow(pos.row)) ||
            null,
        layerEntry,
        markAllReadEnabled:
          onScreen &&
          !!normalEnabled &&
          !!pttchrome.markAllRead &&
          pttchrome.markAllRead.available(),
        boardInfoEnabled:
          onScreen && !!normalEnabled && !!pttchrome.boardInfo?.available?.(),
        whereAmIEnabled:
          onScreen && !!normalEnabled && !!pttchrome.whereAmI?.available?.(),
        boardToggles:
          (onScreen &&
            normalEnabled &&
            pttchrome.boardListSession?.listToggles?.()) ||
          null,
        userListToggle:
          onScreen && normalEnabled
            ? userListToggleTarget(shownPageFacts(pttchrome))
            : null,
        userQueryEnabled:
          onScreen &&
          !!normalEnabled &&
          !!pttchrome.userQuery &&
          pttchrome.userQuery.available(),
        boardNotesEnabled:
          onScreen && !!normalEnabled && !!pttchrome.boardNotes?.available?.(),
        authorQueryTarget:
          (onScreen &&
            normalEnabled &&
            pttchrome.userQuery?.authorAvailable?.() &&
            pttchrome.listSession.authorQueryTargetAtRow(pos.row)) ||
          null,
        postInfoTarget:
          (onScreen &&
            normalEnabled &&
            pttchrome.postInfo?.listAvailable?.() &&
            pttchrome.listSession.postInfoTargetAtRow(pos.row)) ||
          null,
        articlePostInfoEnabled:
          onScreen &&
          !!normalEnabled &&
          !!pttchrome.postInfo?.articleAvailable?.(),
        pollResultsEnabled:
          onScreen && !!normalEnabled && !!pttchrome.pollResults?.available?.(),
        articleMovieEnabled:
          onScreen && !!normalEnabled && !!pttchrome.articleMovie?.offered?.(),
        menuTarget:
          normalEnabled && prefs.highlightMenuTarget
            ? menuTargetFromElement(target)
            : null,
        menuAnchor: menuAnchorRect(target, event.clientY, event.clientX),
        externalSearchItems,
        externalSearchQuery,
        // 「複製本篇連結」只在文章畫面有意義（要按 Q 問文章資訊框）。pageState 3
        // = READING，與 term_view 判「可切回好讀模式」用的是同一個值。
        articleLinkEnabled: pttArticleShown,
        // 圖片上傳與兩個小幫手的選項各自跟著自己的開關走（同樣是現讀）。
        imageUploadEnabled: !!prefs.enableImageUpload,
        inputHelperEnabled: !!prefs.enableInputHelper,
        liveArticleHelperEnabled: !!prefs.enableLiveArticleHelper,
        // 長推文要真的按得到 X。判準與「攔截推文鍵」共用**同一個**函式，兩處不可能
        // 分歧（見 long_push_gate.js；push_screen 的分歧是前車之鑑）。攔截那邊多一
        // 道 atPagerStatusRow 是刻意的不對稱：吞掉按鍵比多畫一個選單項嚴重。
        longPushEnabled:
          pttArticleShown &&
          longPushAvailable({
            prefs,
            pageState: pttchrome.buf.pageState,
            lastRowText,
          }),
        commandPaletteEnabled: !!prefs.enableCommandPalette,
        commandPaletteKey: prefs.commandPaletteKey || "",
      });
    },
    [pttchrome, update],
  );

  // Close ONLY the context menu — never the modal flags. Mantine Menu's
  // closeOnItemClick/closeOnClickOutside fire onChange(false) → onHide after a
  // menu item runs, so resetting the whole state here (old initialState reset,
  // which relied on the items' event.stopPropagation to suppress it) would wipe
  // the showsSettings/showsInputHelper flag the click just set and the modal
  // would never open. The modals have their own hide handlers.
  const onHide = useCallback(() => {
    if (stateRef.current.open) {
      pttchrome.contextMenuShown = false;
      menuDiag.current.reason = "dismiss";
      update({
        open: false,
        contextOnUrl: "",
        onHomeDashboard: false,
        aElement: undefined,
        currentArticle: null,
        previews: {},
        commentCopy: null,
        selectedText: "",
        urlEnabled: false,
        normalEnabled: false,
        selEnabled: false,
        blacklistAuthorTarget: null,
        blacklistAuthorExists: false,
        blacklistTitleTarget: null,
        markReadTarget: null,
        markAllReadEnabled: false,
        boardInfoEnabled: false,
        whereAmIEnabled: false,
        boardToggles: null,
        userListToggle: null,
        userQueryEnabled: false,
        boardNotesEnabled: false,
        authorQueryTarget: null,
        postInfoTarget: null,
        articlePostInfoEnabled: false,
        articleMovieEnabled: false,
        pollResultsEnabled: false,
        boardMarkReadTarget: null,
        layerEntry: null,
        menuTarget: null,
        menuAnchor: null,
        externalSearchItems: [],
        externalSearchQuery: "",
      });
    }
  }, [pttchrome, update]);

  // 選中文章的標示跟著 render state 走（同 modalOpen 的推導手法）：關選單的路徑
  // 不只一條（onHide、onMenuSelect、各 modal 入口的 update(initialState)），由
  // state 推導就不會漏清。
  const menuTargetShown = state.open ? state.menuTarget : null;
  useEffect(() => {
    setMenuTargetHighlight(menuTargetShown);
    return () => setMenuTargetHighlight(null);
  }, [menuTargetShown]);

  const onMenuSelect = useCallback(
    (eventKey, event) => {
      const state = stateRef.current;
      const onLayer = state.layerEntry && layerEntryHandlerByEventKey[eventKey];
      if (onLayer)
        pttchrome.navigationStack.whenReady(() => onLayer(pttchrome, state), {
          lost: MARK_READ_KEYS.has(eventKey) ? "markRead" : null,
          request: eventKey + " " + state.layerEntry.id,
        });
      else menuHandlerByEventKey[eventKey](pttchrome, state);
      event.stopPropagation();
      pttchrome.contextMenuShown = false;
      menuDiag.current.reason = "action";
      update(initialState);
    },
    [pttchrome, update],
  );

  const onInputHelperClick = useCallback(
    (event) => {
      event.stopPropagation();
      pttchrome.contextMenuShown = false;
      menuDiag.current.reason = "action";
      update({ ...initialState, showsInputHelper: true });
    },
    [pttchrome, update],
  );

  // Title quick-add opens an editable prompt (prefilled with the full title)
  // instead of writing immediately. showsTitleBlacklist 會被上方的 useEffect 推導成
  // modalShown=true，讓終端機鍵盤處理器讓位給 TextInput（打字不會驅動 BBS session）。
  const onTitleBlacklistClick = useCallback(
    (event) => {
      event.stopPropagation();
      pttchrome.contextMenuShown = false;
      menuDiag.current.reason = "action";
      update({
        ...initialState,
        showsTitleBlacklist: true,
        titleBlacklistDraft: stateRef.current.blacklistTitleTarget || "",
      });
    },
    [pttchrome, update],
  );
  const onTitleBlacklistHide = useCallback(() => {
    update({ showsTitleBlacklist: false, titleBlacklistDraft: "" });
  }, [update]);
  const onTitleBlacklistConfirm = useCallback(
    (keyword) => {
      quickAddBlacklist(pttchrome, "titleBlacklist", keyword);
      onTitleBlacklistHide();
    },
    [pttchrome, onTitleBlacklistHide],
  );

  // 長推文：探路 → 開輸入框 → 按下送出後交給 LongPushSession，遮罩由它推上來的
  // 進度驅動。
  //
  // 這個是**唯一**的入口函式，右鍵選單與「攔截推文鍵」共用。它先啟動探路
  // （送一個 X 問 PTT 推不推得了），輸入框要等 onPreflight 回來才開——不能推的話
  // 開的是錯誤框。**回 true 的意思是「我接手了這次按鍵」**（見 openLongPushModal
  // 的合約註解），不是「輸入框已經開了」。
  //
  // maxBytes 在這一刻現算當**預估**：攔截那條沒有「開右鍵選單」那一刻，沿用開選單
  // 時算好的值會拿到 initialState 的保守預設，「會分成幾則」就明顯高估。探路回來時
  // 若讀到了自己的帳號／IP 欄，會再用準的值蓋過去。
  const openLongPush = useCallback(() => {
    const prefs = readValuesWithDefault();
    const estimate = pushMaxBytes({ userId: prefs.autoLoginUser });
    const session = pttchrome.longPush;
    // 測試替身／還沒建好 session：退回探路上線前的行為，直接開輸入框。
    if (!session || !session.startPreflight) {
      update({
        ...initialState,
        showsLongPush: true,
        longPushMaxBytes: estimate,
      });
      return true;
    }
    // **順序不可換**：startPreflight 內部的 _emit 會先經 onChange 寫一次
    // longPushProgress，接著的 update({...initialState}) 會把它蓋掉，所以那個
    // 值要在這裡補回去。
    if (!session.startPreflight({ maxBytes: estimate })) return false;
    update({
      ...initialState,
      longPushMaxBytes: estimate,
      longPushProgress: {
        index: 0,
        total: 0,
        phase: "preflight",
        waitSec: 0,
        message: "",
      },
    });
    return true;
  }, [pttchrome, update]);
  const onLongPushClick = useCallback(
    (event) => {
      event.stopPropagation();
      pttchrome.contextMenuShown = false;
      menuDiag.current.reason = "action";
      // 接不下來（線路上已經有別的序列化操作）就要說一聲，不能默默沒反應。
      if (!openLongPush())
        pttchrome.view?.flashListHint?.(
          serializedOpHint(pttchrome) || i18n("longPushError_busy"),
          3000,
        );
    },
    [pttchrome, openLongPush],
  );
  // App → React 的注入，比照 onToggleLiveHelperModalState。**不掛 pref 當
  // dependency**：能不能攔是每次按鍵現算的（pageState／底列，見 long_push_gate），
  // 綁上去會做出「改完設定要重開選單才生效」的怪行為。
  useEffect(() => {
    pttchrome.openLongPushModal = openLongPush;
    return () => {
      pttchrome.openLongPushModal = noop;
    };
  }, [pttchrome, openLongPush]);
  // 好讀文章底部常駐推文列按 Enter（components/CommentBar → App.openQuickPush）。
  // 同一條探路；探路回來由 onPreflight 依 quickPushPlan 決定直接送，或退回輸入框。
  // 內容先寫進草稿：退回輸入框時打開就是它，送到一半失敗也救得回來（整段送完才清）。
  const openQuickPush = useCallback(
    ({ text, type } = {}) => {
      const body = String(text || "");
      if (!body.trim()) return false;
      writeDraft(body);
      // An article shown from its live layer (#121): nothing is sent when the
      // source cannot be confirmed. Before PTT takes over, the comment is
      // remembered and sent once it does (the last one wins); on a timeout, a
      // notice says it was not sent.
      const held = pttchrome.navigationStack?.holdComment?.(() =>
        pttchrome.openQuickPush({ text: body, type }),
      );
      if (held === "refused") return false;
      if (held === "held") return true;
      const session = pttchrome.longPush;
      if (session && session.startPreflight)
        quickPushRef.current = { text: body, type: type || "push" };
      if (!openLongPush()) {
        quickPushRef.current = null;
        pttchrome.view?.flashListHint?.(
          serializedOpHint(pttchrome) || i18n("longPushError_busy"),
          3000,
        );
        return false;
      }
      return true;
    },
    [pttchrome, openLongPush],
  );
  useEffect(() => {
    pttchrome.openQuickPush = openQuickPush;
    return () => {
      pttchrome.openQuickPush = noop;
    };
  }, [pttchrome, openQuickPush]);
  // 關掉輸入框＝這次不推了：探路成果（錨點／閱讀位置／AID）沒有用了，留著只會
  // 讓下一次 start() 拿舊錨點去比對新畫面。
  const onLongPushHide = useCallback(() => {
    update({ showsLongPush: false, longPushPreflight: null });
    pttchrome.longPush?.disarm();
  }, [pttchrome, update]);
  const onLongPushErrorHide = useCallback(
    () => update({ longPushError: null }),
    [update],
  );
  // 剩餘內容由使用者自己按（舊版是偷偷蓋掉他的剪貼簿）。
  const onLongPushCopyRest = useCallback(
    (text) => pttchrome.doCopy(text),
    [pttchrome],
  );
  const onLongPushConfirm = useCallback(
    ({ text, type }) => {
      update({ showsLongPush: false, longPushPreflight: null });
      if (pttchrome.longPush)
        pttchrome.longPush.start({
          text,
          type,
          maxBytes: stateRef.current.longPushMaxBytes,
        });
    },
    [pttchrome, update],
  );
  const onLongPushCancel = useCallback(() => {
    if (pttchrome.longPush) pttchrome.longPush.cancel();
  }, [pttchrome]);

  // 搜尋彈窗的唯一入口（鍵盤攔截經 pttchrome.openSearchModal、手機工具列直接呼叫）。
  // 回傳值是合約（同 openLongPushModal）：true ＝我接手了這次按鍵。可用種類每次現算
  // （availableSearchKinds，與工具列同一個判準）。
  const openSearch = useCallback(
    (kind, opts) => {
      const stack = pttchrome.navigationStack;
      const whenReady = stack?.deferRevealedAction();
      if (!whenReady && serializedOpHint(pttchrome)) return false;
      const available = whenReady
        ? stack.toolbarContext()?.search || []
        : availableSearchKinds(shownPageFacts(pttchrome));
      // The board jump opens its own sheet (the native completion bridge, its
      // history), also over an article list, whose sheet lists only filters.
      const kinds = searchSheetKinds(available, kind);
      if (!kinds.length) return false;
      // The other filters of the article list (#298): `!` is the title kind's
      // exclude box (enabled only inside a search, where PTT accepts it), and
      // same title shows the article it will match.
      const articleList = !whenReady && kinds.indexOf("price") >= 0;
      const mode = articleList ? searchModeOf(pttchrome) : null;
      update({
        ...initialState,
        showsSearch: true,
        searchKind: kind,
        searchKinds: kinds,
        searchHeld: whenReady,
        searchExclude: !!opts?.exclude,
        searchExcludeAllowed: !!mode?.select,
        searchSameTitle: articleList ? cursorSubject(pttchrome) : null,
      });
      return true;
    },
    [pttchrome, update],
  );
  useEffect(() => {
    pttchrome.openSearchModal = openSearch;
    return () => {
      pttchrome.openSearchModal = noop;
    };
  }, [pttchrome, openSearch]);
  // `s` over an easy-reading article (#262, easy_reading.switchBoard). The same
  // sheet as the board search, but without the bridge: PTT's own prompt would
  // leave the article, and cancelling here must send nothing. Contract as
  // openSearch: true = the sheet took the key.
  const openBoardSwitch = useCallback(() => {
    const whenReady = pttchrome.navigationStack?.deferRevealedAction();
    const busy = !whenReady && serializedOpHint(pttchrome);
    if (busy) {
      pttchrome.view?.flashListHint?.(busy, 3000);
      return true;
    }
    update({
      ...initialState,
      showsSearch: true,
      searchKind: "board",
      searchKinds: ["board"],
      searchSwitchBoard: true,
      searchHeld: whenReady,
    });
    return true;
  }, [pttchrome, update]);
  useEffect(() => {
    pttchrome.openBoardSwitch = openBoardSwitch;
    return () => {
      pttchrome.openBoardSwitch = noop;
    };
  }, [pttchrome, openBoardSwitch]);
  // 沒寫看板的 #AID 點擊（App.onAidClick）。合約同 openSearch：true ＝我接手了。
  const openAidBoardChoice = useCallback(
    (aid, currentBoard) => {
      update({
        ...initialState,
        aidChoice: { aid, currentBoard: currentBoardOption(currentBoard) },
      });
      return true;
    },
    [update],
  );
  useEffect(() => {
    pttchrome.openAidBoardChoice = openAidBoardChoice;
    return () => {
      pttchrome.openAidBoardChoice = noop;
    };
  }, [pttchrome, openAidBoardChoice]);
  // Article information (js/post_info.js, #261): the box PTT drew, read.
  const openPostInfo = useCallback(
    (info) => {
      update({ ...initialState, postInfo: info });
      return true;
    },
    [update],
  );
  useEffect(() => {
    pttchrome.openPostInfo = openPostInfo;
    return () => {
      pttchrome.openPostInfo = noop;
    };
  }, [pttchrome, openPostInfo]);
  const onPostInfoHide = useCallback(
    () => update({ postInfo: null }),
    [update],
  );
  // Board information (js/board_info.js, #288): the rows PTT's `i` drew.
  const openBoardInfo = useCallback(
    (info) => {
      update({ ...initialState, boardInfo: info });
      return true;
    },
    [update],
  );
  useEffect(() => {
    pttchrome.openBoardInfo = openBoardInfo;
    return () => {
      pttchrome.openBoardInfo = noop;
    };
  }, [pttchrome, openBoardInfo]);
  const onBoardInfoHide = useCallback(
    () => update({ boardInfo: null }),
    [update],
  );
  // Where the board is (js/whereami.js, #293): the screen PTT's Ctrl-W drew.
  const openWhereAmI = useCallback(
    (where) => {
      update({ ...initialState, whereAmI: where });
      return true;
    },
    [update],
  );
  useEffect(() => {
    pttchrome.openWhereAmI = openWhereAmI;
    return () => {
      pttchrome.openWhereAmI = noop;
    };
  }, [pttchrome, openWhereAmI]);
  const onWhereAmIHide = useCallback(
    () => update({ whereAmI: null }),
    [update],
  );
  // `S` on the easy-reading favorites (board_list_session._askFavSort): true =
  // the sheet took it.
  const openFavSortChoice = useCallback(() => {
    update({ ...initialState, showsFavSort: true });
    return true;
  }, [update]);
  useEffect(() => {
    pttchrome.openFavSortChoice = openFavSortChoice;
    return () => {
      pttchrome.openFavSortChoice = null;
    };
  }, [pttchrome, openFavSortChoice]);
  const onFavSortHide = useCallback(
    () => update({ showsFavSort: false }),
    [update],
  );
  const onFavSortPick = useCallback(
    (order) => {
      update({ showsFavSort: false });
      // The reader asked for an irreversible action: say so when it is not done.
      if (!pttchrome.boardListSession?.reorderFavorites(order))
        pttchrome.view?.flashListHint?.(i18n("favSort_gone"), 4000, HINT_ERROR);
    },
    [pttchrome, update],
  );
  // `v` on the easy-reading article list and the More sheet's entry (#299,
  // mark_all_read.ask): true = the sheet took it.
  const openMarkReadChoice = useCallback(() => {
    update({ ...initialState, showsMarkReadChoice: true });
    return true;
  }, [update]);
  useEffect(() => {
    pttchrome.openMarkReadChoice = openMarkReadChoice;
    return () => {
      pttchrome.openMarkReadChoice = null;
    };
  }, [pttchrome, openMarkReadChoice]);
  const onMarkReadChoiceHide = useCallback(
    () => update({ showsMarkReadChoice: false }),
    [update],
  );
  const onMarkReadChoicePick = useCallback(
    (answer) => {
      update({ showsMarkReadChoice: false });
      // The sheet's closing is the only thing between the pick and the keys:
      // startAnswer hints by itself when it sends nothing.
      pttchrome.markAllRead?.startAnswer(answer);
    },
    [pttchrome, update],
  );
  // `#` on the easy-reading article list and the More sheet's entry (#253,
  // js/aid_jump.js): true = the input opened.
  const openAidJump = useCallback(() => {
    update({
      ...initialState,
      showsAidJump: true,
      aidJumpHeld: pttchrome.navigationStack?.deferRevealedAction(),
    });
    return true;
  }, [pttchrome, update]);
  useEffect(() => {
    pttchrome.openAidJumpModal = openAidJump;
    return () => {
      pttchrome.openAidJumpModal = noop;
    };
  }, [pttchrome, openAidJump]);
  const onAidJumpHide = useCallback(
    () => update({ showsAidJump: false, aidJumpHeld: null }),
    [update],
  );
  const onAidJumpConfirm = useCallback(
    (text) => {
      update({ showsAidJump: false, aidJumpHeld: null });
      const jump = () => startAidJump(pttchrome, text);
      if (state.aidJumpHeld) state.aidJumpHeld(jump);
      else jump();
    },
    [pttchrome, state.aidJumpHeld, update],
  );
  const onAidChoiceHide = useCallback(
    () => update({ aidChoice: null }),
    [update],
  );
  const onAidChoiceCurrent = useCallback(
    (choice) => {
      update({ aidChoice: null });
      // The app's own work can have started under the sheet (#533).
      if (refuseAidLink(pttchrome)) return;
      if (choice && choice.currentBoard)
        openAidLink(pttchrome, choice.aid, choice.currentBoard);
    },
    [pttchrome, update],
  );
  // 開 `s` 補全的那一刻就離開文章 ⇒ 返回錨要先記（preparePicked），記不了就不開。
  const onAidChoicePick = useCallback(
    (choice) => {
      const failed = () =>
        pttchrome.view?.flashListHint?.(
          i18n("aidBoardChoice_failed"),
          3000,
          HINT_ERROR,
        );
      update({ aidChoice: null });
      if (refuseAidLink(pttchrome)) return;
      const pick = (token) => {
        if (!token) return failed();
        update({
          showsSearch: true,
          searchKind: "board",
          searchKinds: ["board"],
          searchAidTarget: { aid: choice.aid, token },
        });
      };
      const local = shownLocalPage(pttchrome);
      const started = local
        ? local.pickBoard(choice.aid, pick)
        : pttchrome.aidNavigation.preparePicked(choice.aid, pick);
      if (!started) failed();
    },
    [pttchrome, update],
  );
  // 查詢網友的輸入 sheet（user_query.promptUserQuery 經 pttchrome.openUserQuerySheet）：
  // 同一個搜尋外殼，種類 user。合約同 openSearch：true ＝開了。
  const openUserQuerySheet = useCallback(() => {
    update({
      ...initialState,
      showsSearch: true,
      searchKind: "user",
      searchKinds: ["user"],
    });
    return true;
  }, [update]);
  useEffect(() => {
    pttchrome.openUserQuerySheet = openUserQuerySheet;
    return () => {
      pttchrome.openUserQuerySheet = noop;
    };
  }, [pttchrome, openUserQuerySheet]);
  const onSearchHide = useCallback(
    () => update({ showsSearch: false, searchHeld: false }),
    [update],
  );

  // 指令面板的唯一入口（快捷鍵經 pttchrome.openCommandPalette、右鍵／長按選單）。
  // 合約同 openSearch：true ＝我接手了這次按鍵。「這一刻能做什麼」在這裡現量，判準
  // 與右鍵選單／手機工具列共用同一組函式（列出來就一定能按）。
  const openPalette = useCallback(() => {
    const prefs = readValuesWithDefault();
    if (!prefs.enableCommandPalette) return false;
    const busy = !!serializedOpHint(pttchrome);
    update({
      ...initialState,
      showsPalette: true,
      paletteCtx: {
        hiddenSettingKeys: cloudSyncUiPolicy(
          prefSync.canSync(),
          cloudSyncSetupRequested(),
        ).hiddenSearchKeys,
        searchKinds: busy
          ? []
          : withBoardJump(availableSearchKinds(shownPageFacts(pttchrome))),
        refresh: refreshOffered(pttchrome.screenRefresh?.target?.()),
        unreadJump: !!pttchrome.unreadJump?.available?.(),
        markAllRead: !!pttchrome.markAllRead?.available?.(),
        boardToggles: pttchrome.boardListSession?.listToggles?.() || null,
        userListToggle: busy
          ? null
          : userListToggleTarget(shownPageFacts(pttchrome)),
        userQuery: !!pttchrome.userQuery?.available?.(),
        copyLink:
          !!pttchrome.deepLinkController &&
          pttchrome.buf?.pageState === 3 &&
          !holdsLostOpen(pttchrome),
        back: !!pttchrome.aidNavigation?.canGoBack?.(),
        easyReading: easyReadingOn(prefs),
        quickBoards: prefs.paletteQuickBoards
          ? pttchrome.homeDashboard?.quickBoards?.() || null
          : null,
      },
    });
    return true;
  }, [pttchrome, update]);
  useEffect(() => {
    pttchrome.openCommandPalette = openPalette;
    return () => {
      pttchrome.openCommandPalette = noop;
    };
  }, [pttchrome, openPalette]);
  const onPaletteHide = useCallback(
    () => update({ showsPalette: false }),
    [update],
  );
  const onCommandPaletteClick = useCallback(
    (event) => {
      event.stopPropagation();
      pttchrome.contextMenuShown = false;
      menuDiag.current.reason = "action";
      openPalette();
    },
    [pttchrome, openPalette],
  );
  // 看板種類的原生補全橋接（board_search_bridge.js）：彈窗切到看板時才建立。
  // 替 #AID 挑看板時（searchAidTarget）：取消＝原生 `s` 取消落在文章列表 ⇒ 重開原文、
  // 閱讀紀錄還原原列（aid_navigation.reopenPicked）。
  const pickTarget = state.searchAidTarget;
  const searchHeld = state.searchHeld;
  const createBoardSearch = useCallback(
    (onUpdate) => {
      if (!pickTarget) return new BoardSearchBridge(pttchrome, onUpdate);
      const nav = pttchrome.aidNavigation;
      const token = pickTarget.token;
      const bridge = new BoardSearchBridge(pttchrome, onUpdate, {
        onCancel: {
          onDone: () => {
            if (!nav.reopenPicked(token))
              pttchrome.view?.flashListHint?.(
                i18n("aidBoardChoice_reopenFailed"),
                3000,
                HINT_ERROR,
              );
          },
          onFail: (reason) => {
            if (!bridge.unanswered || !nav.losePicked(token))
              nav.endPicked(token, reason === "no-prompt");
          },
        },
      });
      return bridge;
    },
    [pttchrome, pickTarget],
  );
  const onSearchConfirm = useCallback(
    ({ kind, text, bridge, aidTarget, switchBoard }) => {
      update({ showsSearch: false, searchHeld: false });
      // 查詢網友：沒有搜尋紀錄，送出就問 PTT（不行時 user_query 自己給提示）。
      if (kind === "user") {
        if (text) pttchrome.userQuery?.query(text);
        return;
      }
      const value = normalizeSearchText(kind, text);
      if (!value && !["sameTitle", "newPost"].includes(kind)) return;
      rememberSearch(kind, value);
      const hint = (msg, level) =>
        pttchrome.view?.flashListHint?.(msg, 3000, level);
      // The board switch of an article (#262): the safe `s<board>` navigation.
      if (switchBoard) {
        const switchToBoard = () => {
          if (!pttchrome.aidNavigation?.switchBoard(value))
            hint(
              serializedOpHint(pttchrome) || i18n("searchModal_busy"),
              HINT_ERROR,
            );
        };
        if (searchHeld) searchHeld(switchToBoard);
        else switchToBoard();
        return;
      }
      // 替 #AID 挑看板：背景的 `s` prompt 照常送出進板，落地後由 aidNavigation 接手
      // #AID（返回錨在開彈窗前已記下，aid_navigation.preparePicked）。
      if (aidTarget) {
        const nav = pttchrome.aidNavigation;
        const cb = {
          onDone: () => {
            if (!nav.continuePicked(aidTarget.token, value))
              hint(i18n("aidBoardChoice_failed"), HINT_ERROR);
          },
          onFail: (reason) => {
            if (bridge.unanswered && nav.losePicked(aidTarget.token)) return;
            nav.endPicked(aidTarget.token, reason === "no-prompt");
            hint(i18n("aidBoardChoice_failed"), HINT_ERROR);
          },
        };
        if (bridge && bridge.submit(value, cb)) return;
        if (bridge?.unanswered && nav.losePicked(aidTarget.token)) return;
        // prompt 沒開出來 ⇒ 人還在文章裡：走一般的 AID 跳轉（s<板> 由它自己送）。
        nav.endPicked(aidTarget.token, true);
        openAidLink(pttchrome, aidTarget.aid, value);
        return;
      }
      const cb = {
        onFail: (reason) => hint(searchFailureHint(reason), HINT_ERROR),
      };
      // 背景的看板 prompt 已經開著：直接在上面送出。開不出來／已丟失才走一般兩步。
      if (bridge && bridge.submit(value, cb)) return;
      const submit = () => {
        // Without that prompt, a board named on the dashboard opens as from
        // its card: with a loading page, once PTT is on the main menu (#446).
        if (kind === "board" && pttchrome.homeDashboard?.state?.visible) {
          pttchrome.homeDashboard.openBoard(value, { typed: true });
          return;
        }
        const sent = submitSearch(pttchrome, kind, value, cb);
        if (!sent)
          hint(serializedOpHint(pttchrome) || i18n("searchModal_busy"));
      };
      if (searchHeld) searchHeld(submit);
      else submit();
    },
    [pttchrome, update, searchHeld],
  );

  // 指令面板挑了一項：每一類都接到既有入口（送鍵、閱讀紀錄、忙碌提示由它們負責）。
  const runPaletteItem = useCallback(
    (item) => {
      const hint = (msg, level) =>
        pttchrome.view?.flashListHint?.(msg, 3000, level);
      if (item.kind === "setting" || item.action === "settings") {
        pttchrome.onDisableLiveHelperModalState?.();
        // 同一次 update 關面板、開設定頁：分兩次的話 modalOpen 會 true→false→true，
        // 中間那一幀終端機把焦點搶回 #t（modal_shown_sources.test.js 守的那個坑）。
        update({
          showsPalette: false,
          showsSettings: true,
          prefJump:
            item.kind === "setting"
              ? { tab: item.tab, key: item.settingKey, n: Date.now() }
              : null,
        });
        return;
      }
      update({ showsPalette: false });
      if (typeof pttchrome.noteUserAction === "function")
        pttchrome.noteUserAction();
      switch (item.kind) {
        case "article":
          if (
            !pttchrome.deepLinkController?.request(item.target, {
              source: "app",
            })
          )
            hint(i18n("palette_failed"), HINT_ERROR);
          return;
        case "board":
          onSearchConfirm({ kind: "board", text: item.text });
          return;
        case "search":
          onSearchConfirm({ kind: item.searchKind, text: item.text });
          return;
        default:
          break;
      }
      switch (item.action) {
        case "refresh":
          pttchrome.screenRefresh?.refresh("palette");
          return;
        case "unreadJump":
          pttchrome.unreadJump?.start();
          return;
        case "markAllRead":
          pttchrome.markAllRead?.start();
          return;
        case "boardCounts":
        case "boardNumbers":
          pttchrome.boardListSession?.toggleCounts();
          return;
        case "boardSort":
        case "favSort":
          pttchrome.boardListSession?.toggleSort();
          return;
        case "userListFriends":
        case "userListAll":
          pttchrome.view.sendKeyAsUser("f");
          return;
        case "userQuery":
          promptUserQuery(pttchrome);
          return;
        case "copyLink":
          pttchrome.deepLinkController?.copyCurrentPostLink();
          return;
        case "back":
          backWhenPaletteCloses.current = true;
          return;
        case "easyReadingOn":
        case "easyReadingOff":
          setEasyReading(pttchrome, item.action === "easyReadingOn");
          hint(
            i18n(
              item.action === "easyReadingOn"
                ? "palette_easyReadingOnDone"
                : "palette_easyReadingOffDone",
            ),
          );
          return;
        default:
          return;
      }
    },
    [pttchrome, update, onSearchConfirm],
  );

  const onLiveArticleHelperClick = useCallback(
    (event) => {
      event.stopPropagation();
      pttchrome.contextMenuShown = false;
      menuDiag.current.reason = "action";
      update({ ...initialState, showsLiveArticleHelper: true });
    },
    [pttchrome, update],
  );

  const onSettingsClick = useCallback(
    (event) => {
      event.stopPropagation();
      pttchrome.contextMenuShown = false;
      menuDiag.current.reason = "action";
      pttchrome.onDisableLiveHelperModalState();
      update({ ...initialState, showsSettings: true });
    },
    [pttchrome, update],
  );

  // 手機底部工具列（MobileToolbar）的兩個入口：與鍵盤／右鍵選單同一個實作。
  const onToolbarSearch = useCallback(
    (kind) => {
      if (!openSearch(kind))
        pttchrome.view?.flashListHint?.(
          serializedOpHint(pttchrome) || i18n("searchModal_busy"),
          3000,
        );
    },
    [pttchrome, openSearch],
  );
  // The More sheet's digest entry (#298): the key's own entrance (Tab).
  const onToolbarFilter = useCallback(
    (kind) => {
      if (!startFilter(pttchrome, kind))
        pttchrome.view?.flashListHint?.(
          serializedOpHint(pttchrome) || i18n("searchModal_busy"),
          3000,
        );
    },
    [pttchrome],
  );
  const onToolbarSettings = useCallback(() => {
    pttchrome.onDisableLiveHelperModalState();
    update({ ...initialState, showsSettings: true });
  }, [pttchrome, update]);

  const onExternalSearchSelect = useCallback(
    (item, event) => {
      const url = buildExternalSearchUrl(
        item.urlTemplate,
        stateRef.current.externalSearchQuery,
      );
      window.open(url, "_blank", "noopener");
      event.stopPropagation();
      pttchrome.contextMenuShown = false;
      update(initialState);
    },
    [pttchrome, update],
  );

  const onInputHelperHide = useCallback(
    () => update({ showsInputHelper: false }),
    [update],
  );
  const onInputHelperReset = useCallback(() => {
    if (pttchrome.view.refusesHelperText("\x15[m")) return;
    pttchrome.conn.send("\x15[m");
  }, [pttchrome]);
  const onInputHelperCmdSend = useCallback(
    (cmd) => {
      // Same gate as typed and pasted text (#242): easy reading refuses it
      // wherever it presents no place to type.
      if (pttchrome.view.refusesHelperText(cmd)) return;
      if (!window.getSelection().isCollapsed && pttchrome.buf.pageState == 6) {
        // something selected
        var sel = pttchrome.view.getSelectionColRow();
        var y = pttchrome.buf.cur_y;
        var selCmd = "";
        // move cursor to end and send reset code
        selCmd += "\x1b[H";
        if (y > sel.end.row) {
          selCmd += "\x1b[A".repeat(y - sel.end.row);
        } else if (y < sel.end.row) {
          selCmd += "\x1b[B".repeat(sel.end.row - y);
        }
        var repeats = pttchrome.buf.getRowText(
          sel.end.row,
          0,
          sel.end.col,
        ).length;
        selCmd += "\x1b[C".repeat(repeats) + "\x15[m";

        // move cursor to start and send color code
        y = sel.end.row;
        selCmd += "\x1b[H";
        if (y > sel.start.row) {
          selCmd += "\x1b[A".repeat(y - sel.start.row);
        } else if (y < sel.start.row) {
          selCmd += "\x1b[B".repeat(sel.start.row - y);
        }
        repeats = pttchrome.buf.getRowText(
          sel.start.row,
          0,
          sel.start.col,
        ).length;
        selCmd += "\x1b[C".repeat(repeats);
        cmd = selCmd + cmd;
      }
      pttchrome.conn.send(cmd);
    },
    [pttchrome],
  );
  const onInputHelperConvSend = useCallback(
    (value) => {
      if (pttchrome.view.refusesHelperText(value)) return;
      pttchrome.conn.convSend(value);
    },
    [pttchrome],
  );

  const onLiveHelperHide = useCallback(() => {
    pttchrome.setAutoPushthreadUpdate(-1);
    update({
      showsLiveArticleHelper: false,
      liveHelperEnabled: false,
    });
  }, [pttchrome, update]);
  const onLiveHelperChange = useCallback(
    (nextState) => {
      if (nextState.enabled) {
        // cancel easy reading mode first — always through the single exit entry point
        // (exitEasyReading), never by flipping useEasyReadingMode by hand: the exit
        // recipe also clears sendCommandAfterUpdate/pageLines and restores the overlay
        // rows. Guarded by easy-reading.offline.spec.js「LiveHelper 启用 → 关好读单一出口」.
        pttchrome.easyReading.exitEasyReading();
        pttchrome.setAutoPushthreadUpdate(nextState.sec);
      } else {
        pttchrome.setAutoPushthreadUpdate(-1);
      }
      update({
        liveHelperEnabled: nextState.enabled,
        liveHelperSec: nextState.sec,
      });
    },
    [pttchrome, update],
  );

  // 錄製鈕在「⋯」浮動工具裡（純 JS 渲染鏈），由 App 的 debugMode 決定出不出現；
  // 關閉時若仍在錄製，App.setDebugMode 會先停止並下載（不丟資料）。
  const onDebugModeChange = useCallback(
    (enabled) => {
      pttchrome.setDebugMode(enabled);
      setDebugMode(enabled);
    },
    [pttchrome],
  );

  const onPrefSave = useCallback(
    (values) => {
      update(onPrefSaveImpl(pttchrome, values));
    },
    [pttchrome, update],
  );
  const onPrefReset = useCallback(
    (values) => {
      pttchrome.view.redraw(true);
      update(onPrefSaveImpl(pttchrome, values));
    },
    [pttchrome, update],
  );

  // Expose the live-helper toggle/disable hooks on pttchrome (used by term_view's
  // End handler). Re-bind whenever the enabled flag flips. (The recompose version
  // referenced an out-of-scope `state` here and would ReferenceError if the toggle
  // ever ran; read the current flags from stateRef instead.)
  const liveHelperEnabled = state.liveHelperEnabled;
  useEffect(() => {
    if (liveHelperEnabled) {
      pttchrome.onToggleLiveHelperModalState = () => {
        onLiveHelperChange({
          enabled: !stateRef.current.liveHelperEnabled,
          sec: stateRef.current.liveHelperSec,
        });
        // Signal to term_view's End handler that the key was consumed; the noop
        // bound below (helper inactive) returns undefined so End falls through.
        return true;
      };
      pttchrome.onDisableLiveHelperModalState = () => {
        onLiveHelperChange({
          enabled: false,
          sec: stateRef.current.liveHelperSec,
        });
      };
    } else {
      pttchrome.onToggleLiveHelperModalState =
        pttchrome.onDisableLiveHelperModalState = noop;
    }
  }, [liveHelperEnabled, pttchrome, onLiveHelperChange]);

  // Global listeners for opening/closing the menu and its hotkeys. Mounted once;
  // the callbacks are stable (deps are pttchrome + the stable `update`).
  useEffect(() => {
    const bbsWindow = document.getElementById("BBSWindow");
    const contextMenuHandler = (event) => onContextMenu(event);
    bbsWindow.addEventListener("contextmenu", contextMenuHandler, true);
    // 首頁儀表板在 #cmenuReact（#BBSWindow 的兄弟），右鍵到不了上面那個監聽 ⇒ 另掛
    // 一份，走同一條處理。只限桌機：手機的工具列已能進設定，長按另有專屬處理。
    const dashboardRoot = document.getElementById("cmenuReact");
    const dashboardHandler = (event) => {
      if (pttchrome.mobile || !isMainViewTarget(event.target)) return;
      onContextMenu(event);
    };
    dashboardRoot?.addEventListener("contextmenu", dashboardHandler, true);
    // 面板自己 stopPropagation（不讓點擊漏給終端機），window 的 click 收不到 ⇒
    // 在 capture 階段先關選單；面板的點擊照常處理，不放行給終端機。
    const dashboardClickHandler = (event) => {
      if (isMainViewTarget(event.target)) onHide();
    };
    dashboardRoot?.addEventListener("click", dashboardClickHandler, true);

    const clickHandler = () => onHide();
    window.addEventListener("click", clickHandler, false);

    const hotKeyUpHandler = (event) => {
      if (!stateRef.current.open) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        onHide();
        return;
      }
      if (event.altKey || event.ctrlKey || event.shiftKey) {
        return;
      }
      const eventKey = EVENT_KEY_BY_HOT_KEY[event.keyCode];
      if (eventKey) {
        onMenuSelect(eventKey, event);
      }
    };
    window.addEventListener("keyup", hotKeyUpHandler, false);

    return () => {
      window.removeEventListener("keyup", hotKeyUpHandler, false);
      window.removeEventListener("click", clickHandler, false);
      bbsWindow.removeEventListener("contextmenu", contextMenuHandler, true);
      dashboardRoot?.removeEventListener("contextmenu", dashboardHandler, true);
      dashboardRoot?.removeEventListener("click", dashboardClickHandler, true);
    };
  }, [onContextMenu, onHide, onMenuSelect]);

  const {
    pageX,
    pageY,
    open,
    urlEnabled,
    onHomeDashboard,
    normalEnabled,
    selEnabled,
    blacklistAuthorTarget,
    blacklistAuthorExists,
    blacklistTitleTarget,
    markReadTarget,
    markAllReadEnabled,
    boardInfoEnabled,
    whereAmIEnabled,
    boardToggles,
    userListToggle,
    userQueryEnabled,
    boardNotesEnabled,
    authorQueryTarget,
    postInfoTarget,
    articlePostInfoEnabled,
    articleMovieEnabled,
    pollResultsEnabled,
    boardMarkReadTarget,
    layerEntry,
    replyCommentTarget,
    articleLinkEnabled,
    contextArticle,
    previews,
    externalSearchItems,
    externalSearchQuery,
    imageUploadEnabled,
    inputHelperEnabled,
    liveArticleHelperEnabled,
    longPushEnabled,
    longPushMaxBytes,
    showsLongPush,
    longPushPreflight,
    longPushProgress,
    longPushError,
    showsInputHelper,
    showsTitleBlacklist,
    titleBlacklistDraft,
    showsLiveArticleHelper,
    showsSettings,
    showsSearch,
    searchKind,
    searchKinds,
    searchExclude,
    searchExcludeAllowed,
    searchSameTitle,
    aidChoice,
    postInfo,
    boardInfo,
    whereAmI,
    searchAidTarget,
    searchSwitchBoard,
    showsFavSort,
    showsMarkReadChoice,
    showsAidJump,
    showsPalette,
    paletteCtx,
    prefJump,
    commandPaletteEnabled,
    commandPaletteKey,
    liveHelperSec,
    menuAnchor,
  } = state;

  // 長按／右鍵選單的外殼：手機＝bottom sheet，桌機＝游標旁的 Mantine Menu。項目清單
  // 與所有判斷共用（context_menu_entries.js、上面的 onContextMenu）。
  const MenuShell = mobile ? ContextSheet : DropdownMenu;

  return (
    <Fragment>
      <MenuShell
        pttchrome={pttchrome}
        open={open}
        onHide={onHide}
        pageX={pageX}
        pageY={pageY}
        urlEnabled={urlEnabled}
        onHomeDashboard={onHomeDashboard}
        normalEnabled={normalEnabled}
        pasteEnabled={!layerEntry}
        selEnabled={selEnabled}
        externalSearchItems={externalSearchItems}
        externalSearchQuery={externalSearchQuery}
        authorBlacklistId={blacklistAuthorTarget}
        authorBlacklistExists={blacklistAuthorExists}
        titleBlacklistText={blacklistTitleTarget}
        replyCommentTarget={replyCommentTarget}
        markReadTarget={markReadTarget}
        markAllReadEnabled={markAllReadEnabled}
        boardInfoEnabled={boardInfoEnabled}
        whereAmIEnabled={whereAmIEnabled}
        boardToggles={boardToggles}
        userListToggle={userListToggle}
        userQueryEnabled={userQueryEnabled}
        boardNotesEnabled={boardNotesEnabled}
        authorQueryTarget={authorQueryTarget}
        postInfoTarget={postInfoTarget}
        articlePostInfoEnabled={articlePostInfoEnabled}
        articleMovieEnabled={articleMovieEnabled}
        pollResultsEnabled={pollResultsEnabled}
        boardMarkReadTarget={boardMarkReadTarget}
        menuAnchor={menuAnchor}
        articleLinkEnabled={articleLinkEnabled}
        imageUploadEnabled={imageUploadEnabled}
        inputHelperEnabled={inputHelperEnabled}
        liveArticleHelperEnabled={liveArticleHelperEnabled}
        longPushEnabled={longPushEnabled}
        contextArticle={contextArticle}
        previews={previews}
        onTitleBlacklistClick={onTitleBlacklistClick}
        onLongPushClick={onLongPushClick}
        onMenuSelect={onMenuSelect}
        onInputHelperClick={onInputHelperClick}
        onLiveArticleHelperClick={onLiveArticleHelperClick}
        onSettingsClick={onSettingsClick}
        commandPaletteEnabled={commandPaletteEnabled}
        commandPaletteKey={commandPaletteKey}
        onCommandPaletteClick={onCommandPaletteClick}
        onExternalSearchSelect={onExternalSearchSelect}
      />
      <Suspense fallback={null}>
        <InputHelperModal
          show={showsInputHelper}
          onHide={onInputHelperHide}
          onReset={onInputHelperReset}
          onCmdSend={onInputHelperCmdSend}
          onConvSend={onInputHelperConvSend}
        />
      </Suspense>
      <Suspense fallback={null}>
        <LiveHelperModal
          show={showsLiveArticleHelper}
          onHide={onLiveHelperHide}
          enabled={liveHelperEnabled}
          sec={liveHelperSec}
          onChange={onLiveHelperChange}
        />
      </Suspense>
      <TitleBlacklistModal
        pttchrome={pttchrome}
        show={showsTitleBlacklist}
        draft={titleBlacklistDraft}
        onHide={onTitleBlacklistHide}
        onConfirm={onTitleBlacklistConfirm}
      />
      <Suspense fallback={null}>
        <LongPushModal
          show={showsLongPush}
          maxBytes={longPushMaxBytes}
          preflight={longPushPreflight}
          imageUpload={pttchrome.imageUpload}
          onHide={onLongPushHide}
          onConfirm={onLongPushConfirm}
          mobile={mobile}
          pttchrome={pttchrome}
        />
      </Suspense>
      <LongPushProgressModal
        pttchrome={pttchrome}
        progress={longPushProgress}
        onCancel={onLongPushCancel}
      />
      <LongPushErrorModal
        pttchrome={pttchrome}
        error={longPushError}
        onHide={onLongPushErrorHide}
        onCopy={onLongPushCopyRest}
      />
      <Suspense fallback={null}>
        <SearchModal
          show={showsSearch}
          kind={searchKind}
          kinds={searchKinds}
          exclude={searchExclude}
          excludeAllowed={searchExcludeAllowed}
          sameTitle={searchSameTitle}
          onHide={onSearchHide}
          onConfirm={onSearchConfirm}
          createBoardSearch={
            searchHeld || searchSwitchBoard ? null : createBoardSearch
          }
          aidTarget={searchAidTarget}
          switchBoard={searchSwitchBoard}
          mobile={mobile}
          pttchrome={pttchrome}
        />
      </Suspense>
      <AidBoardChoiceModal
        choice={aidChoice}
        onHide={onAidChoiceHide}
        onCurrent={onAidChoiceCurrent}
        onPickBoard={onAidChoicePick}
        mobile={mobile}
        pttchrome={pttchrome}
      />
      <AidJumpModal
        show={showsAidJump}
        onHide={onAidJumpHide}
        onConfirm={onAidJumpConfirm}
        mobile={mobile}
        pttchrome={pttchrome}
      />
      <PostInfoModal
        info={postInfo}
        onHide={onPostInfoHide}
        mobile={mobile}
        pttchrome={pttchrome}
      />
      <BoardInfoModal
        info={boardInfo}
        onHide={onBoardInfoHide}
        mobile={mobile}
        pttchrome={pttchrome}
      />
      <WhereAmIModal
        where={whereAmI}
        onHide={onWhereAmIHide}
        mobile={mobile}
        pttchrome={pttchrome}
      />
      <FavSortModal
        opened={showsFavSort}
        onHide={onFavSortHide}
        onPick={onFavSortPick}
        mobile={mobile}
        pttchrome={pttchrome}
      />
      <MarkReadChoiceModal
        opened={showsMarkReadChoice}
        onHide={onMarkReadChoiceHide}
        onPick={onMarkReadChoicePick}
        mobile={mobile}
        pttchrome={pttchrome}
      />
      <HelpMenu pttchrome={pttchrome} mobile={mobile} />
      <ComposeLayer pttchrome={pttchrome} mobile={mobile} />
      <Suspense fallback={null}>
        <PrefModal
          show={showsSettings}
          onSave={onPrefSave}
          onReset={onPrefReset}
          debugMode={debugMode}
          onDebugModeChange={onDebugModeChange}
          jumpTarget={showsSettings ? prefJump : null}
          registerBack={registerSettingsBack}
          homeDashboard={pttchrome.homeDashboard}
          headlines={pttchrome.headlines}
          headlineBoards={pttchrome.headlineBoards}
        />
      </Suspense>
      <Suspense fallback={null}>
        <CommandPalette
          show={showsPalette}
          ctx={paletteCtx}
          onHide={onPaletteHide}
          onRun={runPaletteItem}
          mobile={mobile}
          pttchrome={pttchrome}
        />
      </Suspense>
      <DebugRecordNotice pttchrome={pttchrome} />
      <AppUpdates pttchrome={pttchrome} />
      {pixivQuery && (
        <PixivLookup
          core={pttchrome}
          query={pixivQuery}
          onClose={closePixiv}
          mobile={mobile}
        />
      )}
      <MainView pttchrome={pttchrome} />
      <SplitReader pttchrome={pttchrome} />
      <ArticleTools pttchrome={pttchrome} />
      <CommentBar pttchrome={pttchrome} />
      <MobileAppBar pttchrome={pttchrome} />
      <AidBackButton pttchrome={pttchrome} />
      <MessageInbox pttchrome={pttchrome} />
      <MobileToolbar
        pttchrome={pttchrome}
        hidden={modalOpen || composeShown}
        onOpenSearch={onToolbarSearch}
        onOpenFilter={onToolbarFilter}
        onOpenSettings={onToolbarSettings}
      />
    </Fragment>
  );
};

export default ContextMenu;
