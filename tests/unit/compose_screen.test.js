// Screen recognition for the reply and post flow (src/js/compose_screen.js).
// Strings follow upstream pttbbs and the owner's recordings of one post and one
// reply on an 80x45 terminal; names are invented. A wrong kind makes the compose
// session type into the wrong prompt, so 'other' is the answer for anything else.

import { classifyComposeScreen, parseCategories } from "../../src/js/compose_screen";

const screen = (rows, lines) => {
  const out = new Array(rows).fill("");
  for (const k of Object.keys(lines)) {
    const i = Number(k);
    out[i < 0 ? rows + i : i] = lines[k];
  }
  return out;
};
const kindOf = (rows, lines) => classifyComposeScreen(screen(rows, lines)).kind;

const POST_NOTE = {
  16: "法律小常識 轉錄文章  請注意智慧財產權 標明[轉錄]並註名文章出處",
  19: "發表文章於【 Test 】 [測試] 每週定期清除本板文章 看板",
};
const CATEGORY_ROW =
  "種類：1.測試 2.色彩 3.控制 4.簽名 5.  圖 6.動畫 7.互動 8.公告 (1-8或不選)";
const EDITOR_STATUS =
  " 編輯文章  (^X)存檔 (^C)色碼         (Esc-h)按鍵 (^Z)說明║插入│aipr║  1:  1";
const PAUSE_BAR = " ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄";

describe("post (Ctrl-P), as recorded", () => {
  test("category: the board's own labels, in order", () => {
    const r = classifyComposeScreen(screen(45, { ...POST_NOTE, 21: CATEGORY_ROW }));
    expect(r).toEqual({
      kind: "category",
      labels: ["測試", "色彩", "控制", "簽名", "圖", "動畫", "互動", "公告"],
    });
  });

  test("title: the category row stays above it with the answer typed", () => {
    const r = classifyComposeScreen(
      screen(45, { ...POST_NOTE, 21: CATEGORY_ROW + "1", 22: "標題：[測試]" }),
    );
    expect(r).toEqual({ kind: "title", value: "[測試]" });
  });

  test("a moderator-only category", () => {
    expect(
      kindOf(24, { ...POST_NOTE, 21: CATEGORY_ROW + "8", 22: "抱歉，公告 保留給板主使用。" }),
    ).toBe("reservedCategory");
  });

  test("editor: mode, flags and position from the status line", () => {
    const r = classifyComposeScreen(
      screen(45, { 0: "Hello World", [-1]: EDITOR_STATUS.replace("1:  1", "1: 12") }),
    );
    expect(r).toEqual({
      kind: "editor",
      insert: true,
      ansi: false,
      autoIndent: false,
      phone: false,
      raw: false,
      line: 1,
      col: 12,
    });
  });

  test("editor flags are upper case when on", () => {
    const r = classifyComposeScreen(
      screen(24, { [-1]: EDITOR_STATUS.replace("插入│aipr", "取代│AIpr") }),
    );
    expect(r).toMatchObject({ insert: false, ansi: true, autoIndent: true });
  });

  // The fourth flag was raw mode (r/R) until pttbbs 803c4c33 and is Markdown
  // (m/M) since.
  test.each([
    ["aipr", false],
    ["aipR", true],
    ["aipm", false],
    ["aipM", false],
  ])("editor with flags %s: raw is %s", (flags, raw) => {
    const r = classifyComposeScreen(screen(45, { [-1]: EDITOR_STATUS.replace("aipr", flags) }));
    expect(r).toMatchObject({ kind: "editor", ansi: false, autoIndent: false, phone: false, raw });
  });

  test("text typed in the editor never reads as a prompt", () => {
    expect(
      kindOf(45, {
        0: "順利貼出佈告，本篇文章不列入記錄",
        1: "請選擇簽名檔 (1-9, 0=不加 x=隨機)[x]:",
        [-1]: EDITOR_STATUS,
      }),
    ).toBe("editor");
  });

  test("save menu for a new post", () => {
    const r = classifyComposeScreen(
      screen(45, {
        0: "【檔案處理】",
        1: "[S/V]發文 (U)上傳資料 (T)改標題 (A)放棄 (E)繼續 (R/W/D)讀寫刪暫存檔",
        2: "確定要儲存檔案嗎？",
        4: "注意：您即將 發表 新文章至看板上",
      }),
    );
    expect(r).toEqual({
      kind: "saveMenu",
      action: "發文",
      target: "post",
      canChangeTitle: true,
      noSelfDelete: false,
    });
  });

  test("signature: the prompt on row 0 above the listed files", () => {
    const r = classifyComposeScreen(
      screen(45, {
        0: "請選擇簽名檔 (1-9, 0=不加 x=隨機)[x]:",
        2: "【 簽名檔.1 】",
        3: "first signature line",
        5: "【 簽名檔.3 】",
      }),
    );
    expect(r).toEqual({ kind: "signature", defaultChoice: "x", paged: false, files: [1, 3] });
  });

  test("signature: the default is the last choice; a paged list", () => {
    const r = classifyComposeScreen(
      screen(24, { 0: "請選擇簽名檔 (1-9, 0=不加 n=翻頁 x=隨機)[1]:" }),
    );
    expect(r).toMatchObject({ kind: "signature", defaultChoice: "1", paged: true });
  });

  test("posted: the signature answer stays on row 0 above the result", () => {
    const r = classifyComposeScreen(
      screen(45, {
        0: "請選擇簽名檔 (1-9, 0=不加 x=隨機)[x]: 1",
        1: "順利貼出佈告，本篇文章不列入記錄，敬請包涵。",
        [-1]: PAUSE_BAR,
      }),
    );
    expect(r).toEqual({ kind: "posted", credited: false });
  });

  test("posted with credit", () => {
    expect(
      classifyComposeScreen(
        screen(24, {
          0: "順利貼出佈告，",
          1: "這是您的第 12 篇有效文章，獲得稿酬 10 Ptt幣",
          [-1]: PAUSE_BAR,
        }),
      ),
    ).toEqual({ kind: "posted", credited: true });
  });
});

describe("reply (y), as recorded", () => {
  const article = { 0: " 作者  someone (Someone) 看板  Test", 10: "回應至 (F)看板 in the article text" };

  test("destination on b_lines-1 under the article", () => {
    const r = classifyComposeScreen(
      screen(45, { ...article, 43: "▲ 回應至 (F)看板 (M)作者信箱 (B)二者皆是 (Q)取消？[F]" }),
    );
    expect(r).toEqual({
      kind: "replyDestination",
      board: true,
      mail: true,
      both: true,
      boardBlocked: false,
    });
  });

  test("destination without mail permission", () => {
    expect(
      classifyComposeScreen(screen(24, { 22: "▲ 回應至 (F)看板 (Q)取消？[F]" })),
    ).toMatchObject({ board: true, mail: false, both: false });
  });

  test("the board refuses replies; mail is offered", () => {
    expect(
      classifyComposeScreen(
        screen(24, { 22: "▲ 無法回應至看板。 改回應至 (M)作者信箱 (Q)取消？[Q]" }),
      ),
    ).toMatchObject({ kind: "replyDestination", board: false, mail: true, boardBlocked: true });
  });

  test("a board without replies", () => {
    expect(kindOf(24, { 23: "很抱歉, 本板不開放回覆文章，要改回信給作者嗎？ [y/N]: " })).toBe(
      "noReply",
    );
  });

  test("article text alone is not a destination prompt", () => {
    expect(kindOf(45, article)).toBe("other");
  });

  test("keep the proposed title", () => {
    const r = classifyComposeScreen(
      screen(45, {
        ...POST_NOTE,
        20: "原標題: Re: [測試] Hello World",
        21: "採用原標題[Y/n]?",
      }),
    );
    expect(r).toEqual({ kind: "keepTitle", original: "Re: [測試] Hello World" });
  });

  test("a new title after n, prefilled with the proposed one", () => {
    expect(
      classifyComposeScreen(
        screen(24, { ...POST_NOTE, 20: "原標題: Re: x", 21: "新標題：Re: x" }),
      ),
    ).toEqual({ kind: "newTitle", value: "Re: x" });
  });

  test("quote prompt below the title rows", () => {
    expect(
      kindOf(45, {
        ...POST_NOTE,
        20: "原標題: Re: [測試] Hello World",
        21: "採用原標題[Y/n]?",
        43: "請問要引用原文嗎(Y/N/All/Repost)？[Y]",
      }),
    ).toBe("quote");
  });

  test("save menu for a reply, and for reply plus mail", () => {
    const menu = (notice) =>
      classifyComposeScreen(
        screen(45, {
          0: "【檔案處理】",
          1: "[S/V]發文 (U)上傳資料 (T)改標題 (A)放棄 (E)繼續 (R/W/D)讀寫刪暫存檔",
          2: "確定要儲存檔案嗎？",
          4: notice,
        }),
      );
    expect(menu("注意：您即將 回覆 文章至看板上").target).toBe("reply");
    expect(menu("注意：您即將 回信給原作者 並同時 回覆文章至看板上").target).toBe(
      "replyAndMail",
    );
  });
});

describe("source-only screens", () => {
  test("refusals are vmsg banners with PTT's own words", () => {
    expect(
      classifyComposeScreen(
        screen(24, { 23: " ◆ 無法發文: 看板唯讀                     [按任意鍵繼續]" }),
      ),
    ).toEqual({ kind: "refused", message: "無法發文: 看板唯讀" });
  });

  test("a closed post asks before replying", () => {
    expect(kindOf(24, { 23: " ◆ 此篇文章已結案, 是否真的要回應?(y/N)" })).toBe("closedReply");
  });

  test("leaving the editor without saving asks first", () => {
    expect(kindOf(24, { 23: " ◆ 結束但不儲存 [y/N]? " })).toBe("abortConfirm");
  });

  test("too much quoted text, drawn over the save menu", () => {
    expect(
      kindOf(24, {
        0: "【檔案處理】",
        1: "[S/V]發文 (T)改標題 (A)放棄 (E)繼續 (R/W/D)讀寫刪暫存檔",
        2: "確定要儲存檔案嗎？ s",
        4: "本篇文章的引言比例超過 80%，請您做些微的修正：",
        12: "            (E)繼續編輯 (W)強制寫入？[E]",
      }),
    ).toBe("quoteRatio");
  });

  test("save menu for editing an existing post", () => {
    expect(
      classifyComposeScreen(
        screen(45, {
          0: "【檔案處理】",
          1: "[S/V]儲存 (U)上傳資料 (T)改標題 (A)放棄 (E)繼續 (R/W/D)讀寫刪暫存檔",
          2: "確定要儲存檔案嗎？",
          6: "注意: 此看板禁止自刪文章，發出後將只有板主以上才能刪文!!!",
        }),
      ),
    ).toMatchObject({ action: "儲存", target: null, noSelfDelete: true });
  });

  test("not saved", () => {
    expect(kindOf(24, { 0: "文章 沒有 存入", [-1]: PAUSE_BAR })).toBe("notSaved");
  });

  test("a bare pause bar, and an empty frame", () => {
    expect(kindOf(24, { [-1]: PAUSE_BAR })).toBe("pause");
    expect(classifyComposeScreen([]).kind).toBe("other");
    expect(classifyComposeScreen(null).kind).toBe("other");
  });
});

describe("parseCategories", () => {
  test("default labels and a typed answer", () => {
    expect(
      parseCategories("種類：1.問題 2.建議 3.討論 4.心得 5.閒聊 6.請益 7.情報 8.公告 (1-8或不選)3"),
    ).toEqual(["問題", "建議", "討論", "心得", "閒聊", "請益", "情報", "公告"]);
  });

  test("a short list", () => {
    expect(parseCategories("種類：1.閒聊 2.情報 (1-2或不選)")).toEqual(["閒聊", "情報"]);
  });

  test("not a category row", () => {
    expect(parseCategories("標題：x")).toBe(null);
  });
});

// Mail screens (#230), laid out as upstream mbbsd/mail.c draws them on 24 rows:
// vs_hdr titles on row 0, getdata fields at the rows named in the source, vmsg
// banners on the last row, hold_mail_prompt on b_lines-1.
describe("mail (m_send, mail_reply, mailbox_reply, hold_mail_prompt)", () => {
  const BANNER = (msg) => ` ◆ ${msg}                     [按任意鍵繼續]`;
  const REPLY_HEAD = {
    0: "【回  信】",
    3: "原標題: Re: Hello",
  };

  test("recipient: the typed id after the prompt", () => {
    expect(
      classifyComposeScreen(screen(24, { 0: "【站內寄信】", 1: "請輸入使用者代號: alice" })),
    ).toEqual({ kind: "recipient", value: "alice" });
    expect(
      classifyComposeScreen(screen(24, { 0: "【站內寄信】", 1: "請輸入使用者代號: " })),
    ).toEqual({ kind: "recipient", value: "" });
  });

  test("recipient: the completion list below does not change the reading", () => {
    expect(
      classifyComposeScreen(
        screen(24, { 0: "【站內寄信】", 1: "請輸入使用者代號: al", 3: "alice  alan  albert" }),
      ),
    ).toEqual({ kind: "recipient", value: "al" });
  });

  test("recipient: needs its own header", () => {
    expect(kindOf(24, { 1: "請輸入使用者代號: alice" })).toBe("other");
    expect(kindOf(24, { 0: "【檔案處理】", 1: "請輸入使用者代號: alice" })).toBe("other");
  });

  test("mail title: row 2 under the mail header, recipient row still above", () => {
    expect(
      classifyComposeScreen(
        screen(24, { 0: "【站內寄信】", 1: "請輸入使用者代號: alice", 2: "主題：Hello" }),
      ),
    ).toEqual({ kind: "title", value: "Hello" });
    expect(
      classifyComposeScreen(
        screen(24, { 0: "【站內寄信】", 1: "請輸入使用者代號: alice", 2: "主題：" }),
      ),
    ).toEqual({ kind: "title", value: "" });
  });

  test("mail title: not without the mail header", () => {
    expect(kindOf(24, { 2: "主題：Hello" })).toBe("other");
  });

  test("mail reply: keep the title on rows 3-4 under 【回  信】", () => {
    expect(
      classifyComposeScreen(screen(24, { ...REPLY_HEAD, 4: "採用原標題[Y/n]? " })),
    ).toEqual({ kind: "keepTitle", original: "Re: Hello" });
  });

  test("mail reply: the new title prefilled with the old one", () => {
    expect(
      classifyComposeScreen(screen(24, { ...REPLY_HEAD, 4: "新標題：Re: Hello" })),
    ).toEqual({ kind: "newTitle", value: "Re: Hello" });
  });

  test("mail reply: the rows after the title step are not a prompt", () => {
    expect(
      kindOf(24, { ...REPLY_HEAD, 4: "採用原標題[Y/n]? y", 5: "收信人: alice", 6: "主  題: Re: Hello" }),
    ).toBe("keepTitle");
  });

  test("mail reply: keepTitle and newTitle are not read without the 【回  信】 header", () => {
    expect(kindOf(24, { 3: "原標題: Re: Hello", 4: "採用原標題[Y/n]? " })).toBe("other");
    expect(kindOf(24, { 4: "新標題：Re: Hello" })).toBe("other");
  });

  test("mail reply: a board title on rows 19-22 still reads as before", () => {
    expect(
      classifyComposeScreen(
        screen(24, { 0: "【回  信】", 20: "原標題: Re: x", 21: "採用原標題[Y/n]?" }),
      ),
    ).toEqual({ kind: "other" });
    expect(kindOf(24, { ...POST_NOTE, 21: CATEGORY_ROW + "1", 22: "標題：[測試]" })).toBe("title");
    expect(
      classifyComposeScreen(
        screen(24, { 20: "原標題: Re: x", 21: "採用原標題[Y/n]?" }),
      ),
    ).toEqual({ kind: "keepTitle", original: "Re: x" });
  });

  test("a board title step is not stolen by the mail rows", () => {
    expect(
      classifyComposeScreen(
        screen(24, { 0: "【站內寄信】", 22: "標題：Hello" }),
      ),
    ).toEqual({ kind: "title", value: "Hello" });
  });

  test("group reply: the choice on row 2 under 【群組信件】", () => {
    expect(
      kindOf(24, {
        0: "【群組信件】",
        2: "請問要回信給原發信人(r)還是群組寄信(a)，或離開(q) [r/a/q]? ",
      }),
    ).toBe("groupReply");
    expect(
      kindOf(24, {
        0: "【群組信件】",
        2: "請問要回信給原發信者(r)還是全部的人(a)，或離開(q) [r/a/q]? ",
      }),
    ).toBe("groupReply");
    expect(kindOf(24, { 2: "請問要回信給原發信人(r)還是群組寄信(a)，或離開(q) [r/a/q]? " })).toBe(
      "other",
    );
  });

  test("confirm recipient: the warning rows and the prompt", () => {
    const r = classifyComposeScreen(
      screen(24, {
        0: "【回  信】",
        2: "警告: 此篇文章的原作者帳號已被重新註冊，您的信可能被無關的新使用者收到",
        3: "      由於 BBS 的帳號過期後可被重新註冊，",
        7: "確定仍然要寄信給對方嗎[y/N]? ",
      }),
    );
    expect(r.kind).toBe("confirmRecipient");
    expect(r.message).toContain("警告: 此篇文章的原作者帳號已被重新註冊");
    expect(r.message).toContain("確定仍然要寄信給對方嗎[y/N]?");
    expect(kindOf(24, { 7: "確定仍然要寄信給此人嗎[y/N]? " })).toBe("confirmRecipient");
  });

  test("confirm recipient: only on rows 2-10", () => {
    expect(kindOf(24, { 15: "確定仍然要寄信給此人嗎[y/N]? " })).toBe("other");
    expect(kindOf(24, { 1: "確定仍然要寄信給此人嗎[y/N]? " })).toBe("other");
  });

  test("a missing author: the banner after the notice is a refusal", () => {
    expect(
      classifyComposeScreen(
        screen(24, { 0: "【回  信】", 2: "已找不到此使用者。", [-1]: BANNER("取消寄信。") }),
      ),
    ).toEqual({ kind: "refused", message: "取消寄信。" });
  });

  test("mail fee prompt on b_lines-1", () => {
    const r = classifyComposeScreen(
      screen(24, {
        0: "【站內寄信】",
        22: "今日免費額度(5封)已滿，寄此封信需 5 Ptt幣，確定繼續？[y/N] ",
      }),
    );
    expect(r).toEqual({
      kind: "mailFee",
      message: "今日免費額度(5封)已滿，寄此封信需 5 Ptt幣，確定繼續？[y/N]",
    });
    expect(
      kindOf(45, { 0: "【回  信】", 43: "今日免費額度(5封)已滿，寄此封信需 5 Ptt幣，確定繼續？[y/N] " }),
    ).toBe("mailFee");
  });

  test("mail fee: not above b_lines-1", () => {
    expect(
      kindOf(24, { 10: "今日免費額度(5封)已滿，寄此封信需 5 Ptt幣，確定繼續？[y/N] " }),
    ).toBe("other");
  });

  test("recipient refusals are banners with PTT's own words", () => {
    for (const msg of [
      "這裡沒有這個人啦！",
      "使用者 [bob] 無法收信",
      "使用者 [bob] 信箱已滿，無法收信",
      "使用者 [bob] 拒收您的信件",
      "今日免費寄信額度(5封)已滿，寄信需 5 Ptt幣，您的現金不足！",
      "取消。",
      "取消寄信。",
      "無法回信。",
    ]) {
      expect(classifyComposeScreen(screen(24, { 0: "【站內寄信】", [-1]: BANNER(msg) }))).toEqual({
        kind: "refused",
        message: msg,
      });
    }
  });

  test("keep a copy: the default in the brackets, a typed answer after them", () => {
    expect(
      classifyComposeScreen(screen(24, { 22: "已順利寄出，是否自存底稿(Y/N)？[N] " })),
    ).toEqual({ kind: "keepCopy", defaultChoice: "N" });
    expect(
      classifyComposeScreen(screen(45, { 43: "已順利寄出，是否自存底稿(Y/N)？[Y] n" })),
    ).toEqual({ kind: "keepCopy", defaultChoice: "Y" });
  });

  test("keep a copy: wins over the signature prompt still on row 0", () => {
    expect(
      kindOf(24, {
        0: "請選擇簽名檔 (1-9, 0=不加 x=隨機)[x]: 1",
        22: "已順利寄出，是否自存底稿(Y/N)？[N] ",
      }),
    ).toBe("keepCopy");
  });

  test("keep a copy: not from article text or the wrong rows", () => {
    expect(kindOf(24, { 5: "已順利寄出，是否自存底稿(Y/N)？[N] " })).toBe("other");
  });

  // Text on b_lines-1 that only looks like either question: the editor (the
  // reader's text, PTT's quote of a mail) and a mail read in the pager. The
  // flow would type y or n plus Enter into it.
  const KEEP_COPY_TEXT = "已順利寄出，是否自存底稿(Y/N)？[N] ";
  const FEE_TEXT = "今日免費額度(5封)已滿，寄此封信需 5 Ptt幣，確定繼續？[y/N] ";
  const PAGER_STATUS = "  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~22 行  (y)回應(X%)推文(h)說明(←)離開 ";

  test.each([
    ["keep a copy", KEEP_COPY_TEXT],
    ["the mail fee", FEE_TEXT],
  ])("an editor frame whose b_lines-1 holds %s is the editor", (_, line) => {
    expect(kindOf(24, { 22: line, [-1]: EDITOR_STATUS })).toBe("editor");
    expect(kindOf(24, { 0: "【站內寄信】", 22: ": " + line, [-1]: EDITOR_STATUS })).toBe("editor");
    expect(kindOf(45, { 43: line, [-1]: EDITOR_STATUS })).toBe("editor");
  });

  test.each([
    ["keep a copy", KEEP_COPY_TEXT],
    ["the mail fee", FEE_TEXT],
  ])("a mail in the pager whose b_lines-1 holds %s is no question", (_, line) => {
    expect(
      kindOf(24, { 0: " 作者  alice (Alice)", 1: " 標題  Hello", 22: line, [-1]: PAGER_STATUS }),
    ).toBe("other");
    expect(kindOf(24, { 3: "body", 22: line, [-1]: PAGER_STATUS })).toBe("other");
  });

  test("mail sent: the vmsg after the copy question", () => {
    expect(
      classifyComposeScreen(screen(24, { 22: "已順利寄出，是否自存底稿(Y/N)？[N] n", [-1]: BANNER("信件已寄出") })),
    ).toEqual({ kind: "mailSent" });
  });

  test("a mail aborted in the editor or the save menu is a refusal banner", () => {
    expect(classifyComposeScreen(screen(24, { [-1]: BANNER("取消。") })).kind).toBe("refused");
  });

  test("the save menu for a mail", () => {
    expect(
      classifyComposeScreen(
        screen(24, {
          0: "【檔案處理】",
          1: "[S/V]發信 (T)改標題 (A)放棄 (E)繼續 (R/W/D)讀寫刪暫存檔",
          2: "確定要儲存檔案嗎？",
          4: "注意：您即將 寄出 私人信件",
        }),
      ),
    ).toMatchObject({ kind: "saveMenu", action: "發信", target: "mail" });
  });

  test("article or editor text holding mail strings is not a mail prompt", () => {
    expect(
      kindOf(24, {
        0: "【站內寄信】 請輸入使用者代號: bob",
        1: "已順利寄出，是否自存底稿(Y/N)？[N]",
        2: "確定仍然要寄信給對方嗎[y/N]?",
        [-1]: EDITOR_STATUS,
      }),
    ).toBe("editor");
  });
});
