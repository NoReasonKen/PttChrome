// upstream pttbbs 原始碼畫面的場景表：每個場景＝一次 driver（入口＋列數）＋一串按鍵，
// 每送一次鍵就切一幀。產出 tests/unit/fixtures/ptt_src_screens/<file>.json，由
// tests/unit/ptt_src_screens.test.js 依幀名斷言。
//
// 規則：
//   - 第一幀不送鍵（入口畫完的畫面）；之後每幀的 keys 是「送出後畫出這一幀」的鍵。
//   - 只有要斷言的幀才取 name；中途的幀（例：跳號的 prompt）也照樣存，重放時要從頭疊。
//   - 場景彼此獨立（各自一個暫存 BBSHOME），一條路徑壞掉不會連坐其他畫面。
//   - 鍵序列只用 upstream 鍵表（bbs.c read_comms／psb.c）裡的鍵；upstream 改鍵會讓斷言紅，
//     那正是要抓的。
export const COLS = 80;

// One reply in the chat window (waterball_chat_replies): ^R unless the window is
// already open, then one Tab per further tab; `write` sends a line, `exit` leaves
// with an empty line. Frames are named <reply>-<tab> (the tab the prompt is on
// by upstream's logic; the test checks it), <reply>-sent and <reply>-exit.
function chatReply(reply, tabs, { write = false, exit = false, open = false } = {}) {
  const steps = tabs.map((tab, i) => ({ keys: i === 0 && !open ? '\x12' : '\t', name: `${reply}-${tab}` }));
  if (write) steps.push({ keys: 'hi\r', name: `${reply}-sent` });
  if (exit) steps.push({ keys: '\r', name: `${reply}-exit` });
  return steps;
}

// #208 stage 2 (compose_quote.js): reply, keep the title, answer the quote
// prompt, read the editor (`reading` holds the keys that page or move the
// margin), then leave without saving and open the article again.
function quoteFetch(answer, reading = []) {
  return [
    { keys: 'y', name: 'destination' },
    { keys: 'f\r', name: 'keep-title' },
    { keys: 'y\r', name: 'quote' },
    { keys: answer, name: 'editor' },
    ...reading,
    { keys: '\x11', name: 'abort-confirm' },
    { keys: 'y', name: 'aborted' },
    { keys: ' ', name: 'list-after' },
    { keys: '\r', name: 'reopened' },
  ];
}

// Board Quote, only for the compose_quote scenes (a scene's own seed keeps
// every other fixture as it was). Article 1 runs past three editor windows;
// article 2 has lines wider than the screen (the quote adds ": ", so a body
// column c is editor column c + 2).
const LONG_BODY = Array.from({ length: 50 }, (_, i) => {
  const n = i + 1;
  if (n === 10) return '';
  if (n === 20) return ': an earlier quote';
  if (n === 21) return ': : a quote two levels up';
  return `第 ${n} 行：引文要一字不差。`;
});
const WIDE_BODY = [
  'wide lines',
  '0123456789'.repeat(10),
  'b'.repeat(76) + '中文寬字跨過畫面右緣的一行',
  'c'.repeat(69) + '中文跨過第七十二欄的邊界還要再長一點才會超過八十欄',
  'd'.repeat(76) + ' a space at the edge and more words after it',
  'f'.repeat(141) + '長'.repeat(28),
  'the end',
];
const QUOTE_SEED = [
  'B\tQuote\t測試\t引文測試\tsysop',
  'A\tquinn\t10/08\t0\t\t[問題] 很長的一篇',
  ...LONG_BODY.map((l) => `L\t${l}`),
  'L\t--',
  'L\tquinn 的簽名檔',
  'A\tquinn\t10/09\t0\t\t[問題] 很寬的一篇',
  ...WIDE_BODY.map((l) => `L\t${l}`),
];
// #230: the mailbox of the mail entry. tester's mailbox holds an older mail from
// tester itself and, last (under PTT's cursor), an ordinary mail from alice; alice
// and bob exist, so they can be written to. Only the mail scenes carry these rows.
const MAIL_SEED = [
  'U\talice',
  'U\tbob',
  'M\ttester\t10/02\tr\t[備忘] 寄給自己的信',
  'L\t記得買牛奶。',
  'M\talice\t10/05\t\t[問題] 想請教一件事',
  'L\t哈囉，',
  'L\t想請教一件事，謝謝。',
];

// #324: a board reply sent to the author's mailbox. alice (the Test board's
// first article's author) exists, so mail.c#mail_reply finds her account.
const AUTHOR_SEED = ['U\talice'];
// #324: board NoReply has replies closed (BRD_NOREPLY): bbs.c#do_reply asks
// whether to mail the author instead. Its one article is under PTT's cursor.
const NOREPLY_SEED = [
  'B\tNoReply\t測試\t不開放回覆\tsysop\tr',
  'A\talice\t10/05\t0\t\t[問題] 不開放回覆的文章',
  ...AUTHOR_SEED,
];

// 2026-12 (upstream 661b8651): mbbsd turns OSC 8 hyperlinks on only after the client
// answers its probe (`ESC[H ESC]8;;ESC\ ESC[6n`, drawn with the first frame) with
// `ESC[1;1R`. Board Link has one article whose body holds a URL longer than 80 columns,
// so it wraps over two rows; OSC 8 carries the whole address for both. Only the two
// article_osc8* scenes carry these rows.
export const LONG_URL =
  'https://example.com/a/very/long/path/that/keeps/going/and/going/until/it/wraps/over/two/rows?query=value&more=1234567890';
const LINK_SEED = [
  'B\tLink\t測試\t長網址測試\tsysop',
  'A\tquinn\t10/10\t0\t\t[問題] 很長的網址',
  `L\t${LONG_URL}`,
  'L\tthe end',
];
// What the app answers the probe with (wire_charset.cursorPositionReply on Big5).
const OSC8_ANSWER = '\x1b[1;1R';

// The cursor moves compose_quote.js makes on the wide article's editor.
const DOWN = '\x1b[B';
const RIGHT = '\x1b[C';
const WIDE_MOVES = [
  // Line 3 (the digits) shows text in column 78: the cursor goes to column 79.
  { keys: '\x01' + DOWN.repeat(2) + RIGHT.repeat(79), name: 'margin-72' },
  // Line 7 still shows text in the margin's last column: past column 144,
  // over the wide character cut at that margin (columns 143-144).
  { keys: '\x01' + DOWN.repeat(4) + RIGHT.repeat(144), name: 'margin-144' },
];

export const SCENES = [
  {
    // 文章列表：一般列、m 標記、Re:、長標題截斷、置底 ★。
    file: 'article_list',
    entry: 'read:Test',
    rows: 24,
    steps: [{ name: 'list' }],
  },
  {
    // 列數 > 24（固定字體大小模式送的 NAWS；欄數恆 80，見 docs/terminal-size.md）。
    // Long 板 50 篇：一頁 rows-4 列全滿，量得到 p_lines 跟著列數走。
    file: 'article_list_tall',
    entry: 'read:Long',
    rows: 40,
    steps: [{ name: 'list' }],
  },
  {
    // 跳到第 1 篇開文 ⇒ pmore 狀態列。
    file: 'article',
    entry: 'read:Test',
    rows: 24,
    steps: [{ name: 'list' }, { keys: '1' }, { keys: '\r', name: 'list-jumped' }, { keys: '\r', name: 'article' }],
  },
  {
    // pmore 自己的 getdata prompt（pmore.c#pmore_do_goto、pmore_search_keyword）畫在 b_lines-1，
    // **狀態列留在底列**：`:` 跳行 → 2⏎ 落地 → `/` 搜尋 → 打 X。
    file: 'article_prompts',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '1' },
      { keys: '\r' },
      { keys: '\r', name: 'article' },
      { keys: ':', name: 'goto' },
      { keys: '2\r', name: 'landed' },
      { keys: '/', name: 'search' },
      { keys: 'X', name: 'search-typed' },
    ],
  },
  {
    // 文章列表的 h：新版說明選單（psb.c#cmd_show_help_layers_inner）。
    file: 'help_menu',
    entry: 'read:Test',
    rows: 24,
    steps: [{ name: 'list' }, { keys: 'h', name: 'help' }],
  },
  {
    // 有進板畫面的看板：Read() 先 more(notes) 再 pressanykey，按空白進文章列表。
    file: 'board_note',
    entry: 'read:Notes',
    rows: 24,
    steps: [{ name: 'note' }, { keys: ' ', name: 'list' }],
  },
  {
    // 我的最愛（看板列表 fav 變體）。
    file: 'board_list',
    entry: 'fav',
    rows: 24,
    steps: [{ name: 'fav' }],
  },
  {
    // 我的最愛按 y 列出全部看板（caption 不變，只能靠提示分 fav／all）、再按 y 回最愛，
    // c 切成顯示文章總數（row 2「總數」）。
    file: 'board_list_toggles',
    entry: 'fav',
    rows: 24,
    steps: [
      { name: 'fav' },
      { keys: 'y', name: 'all' },
      { keys: 'y', name: 'fav-again' },
      { keys: 'c', name: 'newflag' },
    ],
  },
  {
    // 看板列表的重新整理（screen_refresh.buildBoardListRefreshSteps）：/ 開「請輸入看板中文關鍵字」
    // prompt（board.c），⏎ 用原關鍵字送出＝重讀列表。
    file: 'board_list_refresh',
    entry: 'fav',
    rows: 24,
    steps: [{ name: 'fav' }, { keys: '/', name: 'keyword' }, { keys: '\r', name: 'reloaded' }],
  },
  {
    // 主功能表。
    file: 'main_menu',
    entry: 'menu',
    rows: 24,
    steps: [{ name: 'menu' }],
  },
  {
    // 有新信的主功能表（標題列中段「你有新信件」）。
    file: 'main_menu_newmail',
    entry: 'menu:newmail',
    rows: 24,
    steps: [{ name: 'menu' }],
  },
  {
    // 文章列表按 X 推文（bbs.c#recommend）：先問推／噓／→ 註解，選 3 是 → 輸入列。
    file: 'push',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: 'X', name: 'menu' },
      { keys: '3', name: 'push-1' },
      { keys: '1', name: 'push-2' },
    ],
  },
  {
    // 推文走完：輸入 → 確定[y/N] → y⏎ 寫進文章 → 開文看到那一則推文列（帶時間戳，long_push 判 IP 記錄板用）。
    file: 'push_flow',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: 'X', name: 'menu' },
      { keys: '1', name: 'input' },
      { keys: 'hello\r', name: 'confirm' },
      { keys: 'y\r', name: 'done' },
      { keys: '\r', name: 'article' },
    ],
  },
  {
    // 文章列表的搜尋 prompt（read.c#ask_filter_predicate、bbs.c#do_select）：每種開一次，
    // 空白 ⏎ 取消回列表再開下一種；最後 s 選看板停在兩段式 prompt。
    file: 'search_prompts',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '/', name: 'title' },
      { keys: '\r' },
      { keys: 'a', name: 'author' },
      { keys: '\r' },
      { keys: 'Z', name: 'push' },
      { keys: '\r' },
      { keys: 's', name: 'board' },
    ],
  },
  {
    // 文章列表的 #AID 跳文找不到（read.c 的 AID 搜尋）：格式對但沒有這篇 ⇒「找不到這個文章代碼」，
    // 格式錯 ⇒「不合法的文章代碼」；兩者都是 vmsg（按任意鍵）。aid_navigation／long_push_session 認這兩句。
    file: 'aid_miss',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '#', name: 'prompt' },
      { keys: '1AAAAAAA\r', name: 'not-found' },
      { keys: ' ', name: 'back' },
      { keys: '#' },
      { keys: '!!\r', name: 'invalid' },
    ],
  },
  {
    // 已在搜尋結果裡（MODE_SELECT）再搜 ⇒「增加條件 …」。
    file: 'search_refine',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '/' },
      { keys: 'Re\r', name: 'result' },
      { keys: '/', name: 'title' },
    ],
  },
  {
    // 文章列表的 v（bbs.c#b_mark_read_unread）：getdata prompt「設定所有文章 (U)未讀 (V)已讀 …」。
    file: 'mark_read_prompt',
    entry: 'read:Test',
    rows: 24,
    steps: [{ name: 'list' }, { keys: 'v', name: 'prompt' }],
  },
  {
    // 主功能表 G⏎ 離站（xyz.c#Goodbye）：確認 getdata，y⏎ 之後 vmsg 停留時間（pressanykey）。
    // 再按一鍵就 u_exit 關線，所以停在 pressanykey。
    file: 'goodbye',
    entry: 'menu',
    rows: 24,
    steps: [{ name: 'menu' }, { keys: 'G\r', name: 'confirm' }, { keys: 'y\r', name: 'pause' }],
  },
  {
    // 主功能表的 s：同一個選看板 prompt。
    file: 'menu_search',
    entry: 'menu',
    rows: 24,
    steps: [{ name: 'menu' }, { keys: 's', name: 'board' }],
  },
  {
    // 一般水球模式回水球：收了 alice、bob、carol 三顆。舊介面（wmsg.c#wmsg_handle_ctrl_r_default，
    // 至 ptt/pttbbs d5d1a743 前）第一下 ^R 回最新一位（carol）的 prompt，再按 ^R 出訊息回顧、每按
    // 一下往舊的選一則。d5d1a743 起 ^R 開統一的聊天視窗（chat.c#chat_ui_write），停在最新未讀那位
    // （carol）的分頁；在對象分頁再按 ^R 不重畫（空幀，capture 當失敗），所以先 ^G 回 [全部]，在那裡
    // 每按一下 ^R 往舊的選一則訊息當回覆對象（write_ui_select_prev_incoming）。
    file: 'waterball_default',
    entry: 'wmsg:default',
    rows: 24,
    steps: [
      { name: 'menu' },
      { keys: '\x12', name: 'prompt' },
      { keys: '\x07' },
      { keys: '\x12', name: 'panel-1' },
      { keys: '\x12', name: 'panel-2' },
      { keys: '\x12', name: 'panel-3' },
    ],
  },
  {
    // 一對一模式（UF_PAGER_OFO，wmsg.c#ofo_my_write）：^R 開「↑反擊對象↓」名單，
    // 預設選最新一位，每按一下 ^R 換下一位（ofo_switch_user(1)）。d5d1a743 起沒有這個模式：
    // ^R 開統一的聊天視窗、停在最新一位的分頁，換對象改用 Tab（write_ui_switch_tab）。
    // 6116f8a2 把它以 UF_CHAT_OFO 加回來，driver 的 wmsg:ofo 會設這個旗標。
    file: 'waterball_ofo',
    entry: 'wmsg:ofo',
    rows: 24,
    steps: [
      { name: 'menu' },
      { keys: '\x12', name: 'ofo-1' },
      { keys: '\t', name: 'ofo-2' },
      { keys: '\t', name: 'ofo-3' },
    ],
  },
  {
    // The chat window across replies from the inbox (waterball_reply.js), each
    // step the key the app or the reader sends. Senders alice, bob, carol (seed
    // order, carol newest). rN-* is the Nth reply: ^R opens the window on the
    // newest unread sender's tab, else on the tab it was left on (chat.c#
    // chat_ui_write); Tab moves one tab on, [全部] after the last sender; the
    // reader writes `hi` (the sender's tab moves first) and leaves with an empty
    // line. r7 and r8 start with the window still open after writing.
    file: 'waterball_chat_replies',
    entry: 'wmsg:default',
    rows: 24,
    steps: [
      { name: 'menu' },
      ...chatReply('r1', ['open', 'bob'], { write: true, exit: true }),
      ...chatReply('r2', ['open', 'all', 'bob', 'carol'], { write: true, exit: true }),
      ...chatReply('r3', ['open', 'bob', 'alice'], { write: true, exit: true }),
      ...chatReply('r4', ['open', 'carol'], { exit: true }),
      ...chatReply('r5', ['open', 'bob', 'all'], { write: true, exit: true }),
      ...chatReply('r6', ['open', 'alice', 'carol', 'bob'], { write: true }),
      ...chatReply('r7', ['alice', 'carol'], { write: true, open: true }),
      ...chatReply('r8', ['bob', 'alice'], { open: true }),
    ],
  },
  {
    // More senders than the chat window keeps: 14 more after the shared seed's
    // three, so the window holds the 16 newest (chat.c#CHAT_MAX_PEERS) and alice,
    // the oldest, has no tab. ^R opens peer14's tab; 17 Tabs go once around the
    // 16 tabs and [全部] back to it.
    file: 'waterball_chat_full',
    entry: 'wmsg:default',
    rows: 24,
    seed: Array.from({ length: 14 }, (_, i) => `W\tpeer${String(i + 1).padStart(2, '0')}\tmsg ${i + 1}`),
    steps: [
      { name: 'menu' },
      { keys: '\x12', name: 'open' },
      ...Array.from({ length: 17 }, (_, i) => ({ keys: '\t', name: `tab-${i + 1}` })),
    ],
  },
  {
    // Post from the article list (#208, bbs.c#do_post_article): ^P → category →
    // title prefilled with the category → editor → ^X save menu → save →
    // result and pause → back on the list.
    file: 'compose_post',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '\x10', name: 'category' },
      { keys: '1\r', name: 'title' },
      { keys: 'Hello\r', name: 'editor' },
      { keys: 'text', name: 'editor-typed' },
      { keys: '\x18', name: 'save-menu' },
      { keys: 's\r', name: 'posted' },
      { keys: ' ', name: 'list-after' },
    ],
  },
  {
    // A moderator-only category chosen by a reader who is not one.
    file: 'compose_post_reserved',
    entry: 'read:Test',
    rows: 24,
    steps: [{ name: 'list' }, { keys: '\x10' }, { keys: '8\r', name: 'reserved' }],
  },
  {
    // Reply from inside the article (bbs.c#do_reply): destination → keep the
    // title → quote (default Y: the editor opens holding the quote) → ^X →
    // save → result and pause → the article list, not the article.
    file: 'compose_reply',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '1' },
      { keys: '\r' },
      { keys: '\r', name: 'article' },
      { keys: 'y', name: 'destination' },
      { keys: '\r', name: 'keep-title' },
      { keys: '\r', name: 'quote' },
      { keys: '\r', name: 'editor' },
      { keys: '\x18', name: 'save-menu' },
      { keys: 's\r', name: 'posted' },
      { keys: ' ', name: 'list-after' },
    ],
  },
  {
    // Reply from the list with a new title and no quote, then text that is all
    // quote: the quote-ratio warning (edit.c#check_quote) → back to the editor
    // → ^Q abort → confirm → pause → the list.
    file: 'compose_reply_abort',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '1' },
      { keys: '\r' },
      { keys: 'y' },
      { keys: '\r' },
      { keys: 'n\r', name: 'new-title' },
      { keys: '\r', name: 'quote' },
      { keys: 'n\r', name: 'editor' },
      { keys: ': q\r'.repeat(9), name: 'editor-typed' },
      { keys: '\x18' },
      { keys: 's\r', name: 'quote-ratio' },
      { keys: 'e\r', name: 'editor-again' },
      { keys: '\x11', name: 'abort-confirm' },
      { keys: 'y', name: 'aborted' },
      { keys: ' ', name: 'list-after' },
    ],
  },
  {
    // #208: the keys compose_flow.js sends for a post with a category. Every
    // answer is explicit; the title field is cleared (^Y) and typed whole, then
    // checked before Enter. The title is Big5 bytes ([問題] Hello).
    file: 'compose_flow_post',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '\x10', name: 'category' },
      { keys: '1\r', name: 'title' },
      { keys: '\x19[\xb0\xdd\xc3D] Hello', name: 'title-typed' },
      { keys: '\r', name: 'editor' },
      { keys: 'line one\rline two', name: 'editor-typed' },
      { keys: '\x18', name: 'save-menu' },
      { keys: 's\r', name: 'posted' },
      { keys: ' ', name: 'list-after' },
    ],
  },
  {
    // #208: the keys compose_flow.js sends for a reply to the board without
    // PTT's quote (the quote is in the reader's text already).
    file: 'compose_flow_reply',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '1' },
      { keys: '\r' },
      { keys: '\r', name: 'article' },
      { keys: 'y', name: 'destination' },
      { keys: 'f\r', name: 'keep-title' },
      { keys: 'y\r', name: 'quote' },
      { keys: 'n\r', name: 'editor' },
      { keys: 'answer', name: 'editor-typed' },
      { keys: '\x18', name: 'save-menu' },
      { keys: 's\r', name: 'posted' },
      { keys: ' ', name: 'list-after' },
    ],
  },
  {
    // #208: compose_flow.js#abortKeys leaving before the editor: ^C at the
    // category (none) and at the title (empty: do_post_article gives up), then
    // q at a reply's destination.
    file: 'compose_flow_abort',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '\x10', name: 'category' },
      { keys: '\x03', name: 'title' },
      { keys: '\x03', name: 'post-left' },
      { keys: '1' },
      { keys: '\r' },
      { keys: '\r', name: 'article' },
      { keys: 'y', name: 'destination' },
      { keys: 'q\r', name: 'reply-left' },
      { keys: '\r', name: 'reopened' },
    ],
  },
  {
    // #208: a reply cancelled in the editor, as compose_session leaves it:
    // ^Q, confirm, the pause, then the article opened again from the list.
    file: 'compose_flow_reply_cancel',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '1' },
      { keys: '\r' },
      { keys: '\r', name: 'article' },
      { keys: 'y', name: 'destination' },
      { keys: 'f\r', name: 'keep-title' },
      { keys: 'y\r', name: 'quote' },
      { keys: 'n\r', name: 'editor' },
      { keys: 'answer', name: 'editor-typed' },
      { keys: '\x11', name: 'abort-confirm' },
      { keys: 'y', name: 'aborted' },
      { keys: ' ', name: 'list-after' },
      { keys: '\r', name: 'reopened' },
    ],
  },
  {
    // #208 stage 2: compose_quote.js fetching PTT's own Y quote. The reply runs
    // to the editor answering the quote prompt y, the editor holds the quote,
    // then the run leaves without saving and opens the article again.
    file: 'compose_quote_reply',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '1' },
      { keys: '\r' },
      { keys: '\r', name: 'article' },
      ...quoteFetch('y\r'),
    ],
  },
  {
    // #208 stage 2: the same with PTT's All quote (a): the header and the
    // signature are quoted too.
    file: 'compose_quote_all',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '1' },
      { keys: '\r' },
      { keys: '\r', name: 'article' },
      ...quoteFetch('a\r'),
    ],
  },
  {
    // #208 stage 2: a quote longer than the editor window. compose_quote.js
    // pages with ^A^F until a ~ row shows the end of the text.
    file: 'compose_quote_long',
    entry: 'read:Quote',
    rows: 24,
    seed: QUOTE_SEED,
    steps: [
      { name: 'list' },
      { keys: '1' },
      { keys: '\r' },
      { keys: '\r', name: 'article' },
      ...quoteFetch('y\r', [
        { keys: '\x01\x06', name: 'page-2' },
        { keys: '\x01\x06', name: 'page-3' },
      ]),
    ],
  },
  {
    // #208 stage 2: quote lines wider than the screen. The editor shows 79
    // columns from a margin that follows the cursor (edit.c#edit_margin), so
    // compose_quote.js moves the cursor past the edge to see each next margin.
    file: 'compose_quote_wide',
    entry: 'read:Quote',
    rows: 24,
    seed: QUOTE_SEED,
    steps: [
      { name: 'list' },
      { keys: '2' },
      { keys: '\r' },
      { keys: '\r', name: 'article' },
      ...quoteFetch('y\r', WIDE_MOVES),
    ],
  },
  {
    // #230: a new mail, the keys compose_flow.js sends: ^P in the mailbox list, the
    // recipient typed whole, the title, the text, the save menu, keep-copy answered.
    file: 'compose_mail_new',
    entry: 'mail',
    rows: 24,
    seed: MAIL_SEED,
    steps: [
      { name: 'list' },
      { keys: '\x10', name: 'recipient' },
      { keys: 'alice', name: 'recipient-typed' },
      { keys: '\r', name: 'title' },
      { keys: '\x19Hello mail', name: 'title-typed' },
      { keys: '\r', name: 'editor' },
      { keys: 'answer', name: 'editor-typed' },
      { keys: '\x18', name: 'save-menu' },
      { keys: 's\r', name: 'keep-copy' },
      { keys: 'n\r', name: 'sent' },
      { keys: ' ', name: 'list-after' },
    ],
  },
  {
    // #230: a new mail given up at the recipient prompt (^C), then an id nobody has.
    file: 'compose_mail_new_abort',
    entry: 'mail',
    rows: 24,
    seed: MAIL_SEED,
    steps: [
      { name: 'list' },
      { keys: '\x10', name: 'recipient' },
      { keys: '\x03', name: 'cancelled' },
      { keys: '\x10', name: 'recipient-again' },
      { keys: 'nobody', name: 'recipient-typed' },
      { keys: '\r', name: 'unknown' },
      { keys: ' ', name: 'list-after' },
    ],
  },
  {
    // #230: a reply to the mail being read, the keys compose_flow.js sends: the title
    // kept, PTT's quote declined, the text, the save menu, a copy kept.
    file: 'compose_mail_reply',
    entry: 'mail',
    rows: 24,
    seed: MAIL_SEED,
    steps: [
      { name: 'list' },
      { keys: '\r', name: 'mail' },
      { keys: 'y', name: 'keep-title' },
      { keys: 'y\r', name: 'quote' },
      { keys: 'n\r', name: 'editor' },
      { keys: 'answer', name: 'editor-typed' },
      { keys: '\x18', name: 'save-menu' },
      { keys: 's\r', name: 'keep-copy' },
      { keys: 'y\r', name: 'sent' },
      { keys: ' ', name: 'list-after' },
    ],
  },
  {
    // #230: compose_flow.js#abortKeys on a mail reply: ^C at the title question keeps
    // the title, ^C at the quote question declines it, then ^Q and y in the editor.
    file: 'compose_mail_reply_abort',
    entry: 'mail',
    rows: 24,
    seed: MAIL_SEED,
    steps: [
      { name: 'list' },
      { keys: '\r', name: 'mail' },
      { keys: 'y', name: 'keep-title' },
      { keys: '\x03', name: 'quote' },
      { keys: '\x03', name: 'editor' },
      { keys: '\x11', name: 'abort-confirm' },
      { keys: 'y', name: 'aborted' },
      { keys: ' ', name: 'list-after' },
      { keys: '\r', name: 'reopened' },
    ],
  },
  {
    // #230: compose_quote.js fetching PTT's own quote of a mail: the editor holds it,
    // then the run leaves without saving and opens the mail again.
    file: 'compose_mail_quote',
    entry: 'mail',
    rows: 24,
    seed: MAIL_SEED,
    steps: [
      { name: 'list' },
      { keys: '\r', name: 'mail' },
      { keys: 'y', name: 'keep-title' },
      { keys: 'y\r', name: 'quote' },
      { keys: 'y\r', name: 'editor' },
      { keys: '\x11', name: 'abort-confirm' },
      { keys: 'y', name: 'aborted' },
      { keys: ' ', name: 'list-after' },
      { keys: '\r', name: 'reopened' },
    ],
  },
  {
    // #324: a board reply sent to the author's mailbox only (m at the
    // destination): mail.c#mail_reply's title question under 【回  信】, the
    // quote question, the editor, the mail's save menu, the keep-a-copy
    // question, 信件已寄出, then do_reply's article list.
    file: 'compose_reply_author',
    entry: 'read:Test',
    rows: 24,
    seed: AUTHOR_SEED,
    steps: [
      { name: 'list' },
      { keys: '1' },
      { keys: '\r' },
      { keys: '\r', name: 'article' },
      { keys: 'y', name: 'destination' },
      { keys: 'm\r', name: 'keep-title' },
      { keys: 'y\r', name: 'quote' },
      { keys: 'n\r', name: 'editor' },
      { keys: 'answer', name: 'editor-typed' },
      { keys: '\x18', name: 'save-menu' },
      { keys: 's\r', name: 'keep-copy' },
      { keys: 'n\r', name: 'sent' },
      { keys: ' ', name: 'list-after' },
    ],
  },
  {
    // #324: a reply on a board with replies closed, as the compose session
    // runs it: the probe (y, n⏎ declines the mail, Enter opens the article
    // again), the quote fetch through mail_reply (y⏎, keep the title, quote,
    // read, ^Q y, 取消。, the list, the article again), then the mail sent.
    file: 'compose_noreply',
    entry: 'read:NoReply',
    rows: 24,
    seed: NOREPLY_SEED,
    steps: [
      { name: 'list' },
      { keys: '\r', name: 'article' },
      { keys: 'y', name: 'no-reply' },
      { keys: 'n\r', name: 'list-left' },
      { keys: '\r', name: 'reopened' },
      { keys: 'y', name: 'quote-no-reply' },
      { keys: 'y\r', name: 'quote-keep-title' },
      { keys: 'y\r', name: 'quote-quote' },
      { keys: 'y\r', name: 'quote-editor' },
      { keys: '\x11', name: 'quote-abort-confirm' },
      { keys: 'y', name: 'quote-aborted' },
      { keys: ' ', name: 'quote-list-after' },
      { keys: '\r', name: 'quote-reopened' },
      { keys: 'y', name: 'send-no-reply' },
      { keys: 'y\r', name: 'keep-title' },
      { keys: 'y\r', name: 'quote' },
      { keys: 'n\r', name: 'editor' },
      { keys: 'answer', name: 'editor-typed' },
      { keys: '\x18', name: 'save-menu' },
      { keys: 's\r', name: 'keep-copy' },
      { keys: 'n\r', name: 'sent' },
      { keys: ' ', name: 'list-after' },
    ],
  },
  {
    // The app's answer to mbbsd's OSC 8 probe is the first thing sent (consumed by
    // io.c#vkey_decode, so it draws nothing and rides with the ⏎ that opens the article):
    // the long URL's cells on both wrapped rows carry the whole address in `hyperlink`.
    file: 'article_osc8',
    entry: 'read:Link',
    rows: 24,
    seed: LINK_SEED,
    steps: [{ name: 'list' }, { keys: `${OSC8_ANSWER}\r`, name: 'article' }],
  },
  {
    // The same article when the probe goes unanswered: PTT draws the URL as plain text.
    file: 'article_osc8_unanswered',
    entry: 'read:Link',
    rows: 24,
    seed: LINK_SEED,
    steps: [{ name: 'list' }, { keys: '\r', name: 'article' }],
  },
];
