// A key the reading keys did not take, while an article is open in easy
// reading (#160): a help or reply key keeps the native route, every other PTT command
// is refused, and keys PTT never sees are left to the browser or the app.
import { EasyReading, articleLeftoverKey, articleReadingKey, articleWouldRefuse } from "../../src/js/easy_reading";
import { showArticlePostInfo } from "../../src/js/post_info";

vi.mock("../../src/js/post_info", () => ({ showArticlePostInfo: vi.fn(() => true) }));

const ev = (key, mods = {}) => ({
  key,
  code: mods.code || (key.length === 1 ? "Key" + key.toUpperCase() : key),
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  ...mods
});

test("help and reply keys keep the native route", () => {
  for (const k of ["h", "H", "?", "y", "Y", "r", "R"]) expect(articleLeftoverKey(ev(k))).toBe("native");
});

test("other PTT command keys are refused", () => {
  for (const k of ["s", "#", "/", ";", ":", "E", "T", "v", "o", "5", "c"])
    expect(articleLeftoverKey(ev(k))).toBe("refuse");
  for (const k of ["Escape", "Delete", "Insert"]) expect(articleLeftoverKey(ev(k))).toBe("refuse");
});

test("Ctrl and Alt letter combinations are PTT commands too", () => {
  expect(articleLeftoverKey(ev("r", { ctrlKey: true }))).toBe("refuse");
  expect(articleLeftoverKey(ev("u", { ctrlKey: true }))).toBe("refuse");
  expect(articleLeftoverKey(ev("p", { altKey: true }))).toBe("refuse");
  // Ctrl+Y is not a reply.
  expect(articleLeftoverKey(ev("y", { ctrlKey: true }))).toBe("refuse");
});

test("clipboard and browser shortcuts are left alone", () => {
  expect(articleLeftoverKey(ev("c", { ctrlKey: true }))).toBe(null);
  expect(articleLeftoverKey(ev("a", { ctrlKey: true }))).toBe(null);
  expect(articleLeftoverKey(ev("v", { ctrlKey: true }))).toBe(null);
  expect(articleLeftoverKey(ev("Insert", { shiftKey: true }))).toBe(null);
  expect(articleLeftoverKey(ev("c", { metaKey: true }))).toBe(null);
  expect(articleLeftoverKey(ev("ArrowLeft", { altKey: true }))).toBe(null);
});

test("keys that send PTT nothing are not commands", () => {
  for (const k of ["CapsLock", "F5", "Shift", "NumLock"]) expect(articleLeftoverKey(ev(k))).toBe(null);
});

// #222: the help menu sheet offers a row only when typing its key would do
// something in the article.
describe("articleWouldRefuse (help menu rows over an article)", () => {
  const prefs = {};
  test("reading keys, push keys, reply and help are kept", () => {
    for (const key of ["ArrowDown", "ArrowUp", "PageDown", "PageUp", " ", "Home", "End", "0", "$", "g", "G", "j", "k", "ArrowLeft", "Enter", "a", "=", "[", "]", "X", "%", "y", "r", "h", "s"])
      expect([key, articleWouldRefuse({ key }, prefs)]).toEqual([key, false]);
    expect(articleWouldRefuse({ key: "f", ctrlKey: true }, prefs)).toBe(false);
    expect(articleWouldRefuse({ key: "b", ctrlKey: true }, prefs)).toBe(false);
  });

  test("refused, swallowed and find keys are not", () => {
    for (const key of ["E", "c", "Tab", "/"]) expect([key, articleWouldRefuse({ key }, prefs)]).toEqual([key, true]);
    expect(articleWouldRefuse({ key: "x", ctrlKey: true }, prefs)).toBe(true);
    expect(articleWouldRefuse({ key: "u", ctrlKey: true }, prefs)).toBe(true);
  });

  test("articleReadingKey names what the article does with a key", () => {
    expect(articleReadingKey(ev("PageDown"))).toBe("pageDown");
    expect(articleReadingKey(ev("f", { ctrlKey: true }))).toBe("scrollPageDown");
    expect(articleReadingKey(ev("=", { code: "Equal" }))).toBe("threadJump");
    // Switch board (#262): the article opens the board sheet for it.
    expect(articleReadingKey(ev("s"))).toBe("switchBoard");
    expect(articleReadingKey(ev("s", { ctrlKey: true }))).not.toBe("switchBoard");
  });
});

// #222: the help key opens the help sheet at once (help_menu.expect), a modal
// before the key's own keypress, which the modal would keep from PTT: the help
// key goes out from the keydown, and the keydown is stopped.
describe("the help key while the help sheet opens", () => {
  const article = (phaseAfter) => {
    const sent = [];
    const core = { helpMenu: { phase: "idle" }, view: { _send: (b) => sent.push(b) } };
    const er = Object.create(EasyReading.prototype);
    er._core = core;
    er.enterNativeRoute = () => {
      core.helpMenu.phase = phaseAfter;
    };
    return { er, sent };
  };

  test("the sheet is loading ⇒ the key is sent now and the keydown stopped", () => {
    for (const k of ["h", "H", "?"]) {
      const { er, sent } = article("loading");
      expect(er._leftoverKey(ev(k))).toBe(true);
      expect(sent).toEqual([k]);
    }
  });

  test("no sheet (popup off) or a reply key ⇒ left to the keypress as before", () => {
    const off = article("idle");
    expect(off.er._leftoverKey(ev("h"))).toBe(false);
    expect(off.sent).toEqual([]);
    const reply = article("loading");
    expect(reply.er._leftoverKey(ev("y"))).toBe(false);
    expect(reply.sent).toEqual([]);
  });
});

// #196: a mail read in easy reading. The reply keys of mail.c#mail_read_cmds
// (y Y r R) open the mail reply's compose page (#230) and have no native
// route; the same-thread jumps are refused, which easy reading presents for a
// board's articles only. Help keeps the native route.
describe("a mail open in easy reading", () => {
  const mail = { mail: true };
  test("reply keys answer the mail, help keeps the native route", () => {
    for (const k of ["y", "Y", "r", "R"]) expect([k, articleLeftoverKey(ev(k), mail)]).toEqual([k, "mail-reply"]);
    for (const k of ["h", "H", "?"]) expect(articleLeftoverKey(ev(k), mail)).toBe("native");
  });

  test("the help sheet's rows follow (articleWouldRefuse)", () => {
    // Switch board is refused over a mail: RMAIL would take the board name's keys as shortcuts (#262).
    for (const key of ["=", "[", "a", "f", "s"]) expect([key, articleWouldRefuse({ key }, {}, mail)]).toEqual([key, true]);
    for (const key of ["ArrowDown", "PageDown", " ", "ArrowLeft", "End", "h", "y", "r"])
      expect([key, articleWouldRefuse({ key }, {}, mail)]).toEqual([key, false]);
  });

  test("the reader knows a mail by the list it was opened from", () => {
    const er = Object.create(EasyReading.prototype);
    er._core = { listSession: { state: "suspended", isMailList: () => true } };
    expect(er._readingMail()).toBe(true);
    er._core.listSession.isMailList = () => false;
    expect(er._readingMail()).toBe(false);
    er._core = { listSession: { state: "idle", isMailList: () => true } };
    expect(er._readingMail()).toBe(false);
  });

  test("a reply key no compose page takes over a mail is refused with the hint, never native", () => {
    const hints = [];
    const er = Object.create(EasyReading.prototype);
    er._core = { listSession: { state: "suspended", isMailList: () => true } };
    er._view = { flashListHint: (...a) => hints.push(a) };
    er.enterNativeRoute = () => { throw new Error("no native route for a mail reply"); };
    expect(er._leftoverKey(ev("y"))).toBe(true);
    expect(hints).toHaveLength(1);
  });
});

// #262: `s` over an article opens the board switch sheet; over a mail it is
// refused with the hint and nothing is sent.
describe("switch board over an article (#262)", () => {
  const make = (mail, open) => {
    const hints = [];
    const er = Object.create(EasyReading.prototype);
    er._core = { openBoardSwitch: open, listSession: { state: mail ? "suspended" : "idle", isMailList: () => mail } };
    er._view = { flashListHint: (...a) => hints.push(a) };
    er._bottomStick = null;
    return { er, hints };
  };
  const press = (er) => {
    const e = { ...ev("s"), preventDefault: vi.fn() };
    er._onKeyDownProcessUI(e);
    return e;
  };

  test("opens the sheet and swallows the key", () => {
    const open = vi.fn(() => true);
    const { er, hints } = make(false, open);
    const e = press(er);
    expect(open).toHaveBeenCalledTimes(1);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(hints).toEqual([]);
  });

  test("refuses with the hint when the sheet is not there", () => {
    const { er, hints } = make(false, vi.fn(() => false));
    const e = press(er);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(hints).toHaveLength(1);
  });

  test("over a mail it never opens the sheet", () => {
    const open = vi.fn(() => true);
    const { er, hints } = make(true, open);
    const e = press(er);
    expect(open).not.toHaveBeenCalled();
    expect(e.preventDefault).toHaveBeenCalled();
    expect(hints).toHaveLength(1);
  });
});

// #261: Q shows the article's information (post_info.js); a mail has none, and
// refuses it with the hint.
describe("Q over an article", () => {
  beforeEach(() => showArticlePostInfo.mockClear());
  const reader = (mail) => {
    const hints = [];
    const er = Object.create(EasyReading.prototype);
    er._core = { listSession: { state: "suspended", isMailList: () => mail } };
    er._view = { flashListHint: (...a) => hints.push(a) };
    er.enterNativeRoute = () => { throw new Error("Q has no native route"); };
    return { er, hints };
  };

  test("Q is the article information, and the help sheet offers it", () => {
    expect(articleLeftoverKey(ev("Q"))).toBe("post-info");
    expect(articleWouldRefuse({ key: "Q" }, {})).toBe(false);
    const { er, hints } = reader(false);
    expect(er._leftoverKey(ev("Q"))).toBe(true);
    expect(showArticlePostInfo).toHaveBeenCalledWith(er._core);
    expect(hints).toEqual([]);
  });

  test("Ctrl-Q is not it", () => {
    expect(articleLeftoverKey(ev("q", { ctrlKey: true }))).toBe("refuse");
  });

  test("p and P play the article's animation (#300), over a mail too; the help sheet offers them", () => {
    for (const mail of [false, true]) {
      for (const k of ["p", "P"]) expect(articleLeftoverKey(ev(k), { mail })).toBe("movie");
      expect(articleWouldRefuse({ key: "p" }, {}, { mail })).toBe(false);
      const { er, hints } = reader(mail);
      er._core.articleMovie = { start: vi.fn(() => true) };
      expect(er._leftoverKey(ev("p"))).toBe(true);
      expect(er._core.articleMovie.start).toHaveBeenCalledTimes(1);
      expect(hints).toEqual([]);
    }
    expect(articleLeftoverKey(ev("p", { ctrlKey: true }))).toBe("refuse");
  });

  test("a mail refuses Q with the hint", () => {
    expect(articleLeftoverKey(ev("Q"), { mail: true })).toBe("refuse");
    expect(articleWouldRefuse({ key: "Q" }, {}, { mail: true })).toBe(true);
    const { er, hints } = reader(true);
    expect(er._leftoverKey(ev("Q"))).toBe(true);
    expect(showArticlePostInfo).not.toHaveBeenCalled();
    expect(hints).toHaveLength(1);
  });
});

// #281: `#` over an article opens the input of the jump by code, as it does on
// the article list; a mail or the digest area (no board PTT's `#` could search)
// refuses it with the hint and sends nothing.
describe("jump by code over an article (#281)", () => {
  const make = ({ mail = false, board = "Test" } = {}) => {
    const hints = [];
    const er = Object.create(EasyReading.prototype);
    er._enabled = true;
    er.startedEasyReading = true;
    er._functionMode = false;
    er._core = {
      openAidJumpModal: vi.fn(() => true),
      view: { flashListHint: (...a) => hints.push(a) },
      aidNavigation: { active: false, readingBoard: () => board },
      listSession: { state: mail ? "suspended" : "idle", isMailList: () => mail, aidJumpBoard: () => null }
    };
    er._core.easyReading = er;
    er._view = { flashListHint: (...a) => hints.push(a) };
    er._bottomStick = null;
    return { er, hints };
  };
  const press = (er) => {
    const e = { ...ev("#", { code: "Digit3", shiftKey: true }), preventDefault: vi.fn() };
    er._onKeyDownProcessUI(e);
    return e;
  };

  test("# is the article's jump by code, offered by the help sheet except over a mail", () => {
    expect(articleReadingKey(ev("#"))).toBe("aidJump");
    expect(articleWouldRefuse({ key: "#" }, {})).toBe(false);
    expect(articleWouldRefuse({ key: "#" }, {}, { mail: true })).toBe(true);
  });

  test("opens the input on the article's board and swallows the key", () => {
    const { er, hints } = make();
    expect(er.aidJumpBoard()).toBe("Test");
    const e = press(er);
    expect(er._core.openAidJumpModal).toHaveBeenCalledTimes(1);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(hints).toEqual([]);
  });

  test("over a mail it is refused with the hint and opens nothing", () => {
    const { er, hints } = make({ mail: true });
    expect(er.aidJumpBoard()).toBe(null);
    const e = press(er);
    expect(er._core.openAidJumpModal).not.toHaveBeenCalled();
    expect(e.preventDefault).toHaveBeenCalled();
    expect(hints).toHaveLength(1);
  });

  test("in the digest area (no board PTT's # could search) it is refused too", () => {
    const { er, hints } = make({ board: null });
    press(er);
    expect(er._core.openAidJumpModal).not.toHaveBeenCalled();
    expect(hints).toHaveLength(1);
  });

  test("a pasted code over the article runs the jump instead of the refusal", () => {
    const { er, hints } = make();
    er._core.aidNavigation.jumpFromArticle = vi.fn(() => true);
    expect(er.refuseText("#1AbCdEfG", "paste")).toBe(true);
    expect(er._core.aidNavigation.jumpFromArticle.mock.calls[0].slice(0, 2)).toEqual(["Test", "1AbCdEfG"]);
    expect(hints).toEqual([]);
  });

  test("other pasted text, and a code pasted over a mail, keep the refusal", () => {
    const plain = make();
    plain.er._core.aidNavigation.jumpFromArticle = vi.fn(() => true);
    expect(plain.er.refuseText("hello world", "paste")).toBe(true);
    expect(plain.er._core.aidNavigation.jumpFromArticle).not.toHaveBeenCalled();
    expect(plain.hints).toHaveLength(1);
    const mail = make({ mail: true });
    mail.er._core.aidNavigation.jumpFromArticle = vi.fn(() => true);
    expect(mail.er.refuseText("#1AbCdEfG", "paste")).toBe(true);
    expect(mail.er._core.aidNavigation.jumpFromArticle).not.toHaveBeenCalled();
    expect(mail.hints).toHaveLength(1);
  });
});

// #208: the reply keys open the compose page first; the native route stays the
// fallback when the core has none or declines.
describe("reply keys over an article and the compose page", () => {
  const article = (openCompose, { mail = false } = {}) => {
    const er = Object.create(EasyReading.prototype);
    er._enabled = true;
    er.startedEasyReading = true;
    er._functionMode = false;
    er._core = { openCompose, listSession: mail ? { state: "suspended", isMailList: () => true } : null };
    er._view = { flashListHint: vi.fn() };
    er.enterNativeRoute = vi.fn();
    return er;
  };

  test("a taken compose stops the key and skips the native route", () => {
    for (const k of ["y", "Y", "r", "R"]) {
      const openCompose = vi.fn(() => true);
      const er = article(openCompose);
      expect(er._leftoverKey(ev(k))).toBe(true);
      expect(openCompose).toHaveBeenCalledWith("reply");
      expect(er.enterNativeRoute).not.toHaveBeenCalled();
    }
  });

  test("a declined or missing compose keeps the native route", () => {
    for (const openCompose of [vi.fn(() => false), undefined]) {
      const er = article(openCompose);
      expect(er._leftoverKey(ev("y"))).toBe(false);
      expect(er.enterNativeRoute).toHaveBeenCalledWith("y");
    }
  });

  test("help keys never ask for compose", () => {
    const openCompose = vi.fn(() => true);
    const er = article(openCompose);
    er._core.helpMenu = { phase: "idle" };
    er._leftoverKey(ev("h"));
    expect(openCompose).not.toHaveBeenCalled();
  });

  test("a mail's reply keys open the compose page (#230)", () => {
    for (const k of ["y", "Y", "r", "R"]) {
      const openCompose = vi.fn(() => true);
      const er = article(openCompose, { mail: true });
      expect(er._leftoverKey(ev(k))).toBe(true);
      expect(openCompose).toHaveBeenCalledWith("reply");
      expect(er._view.flashListHint).not.toHaveBeenCalled();
      expect(er.enterNativeRoute).not.toHaveBeenCalled();
    }
  });

  test("a mail reply the core declines is refused with the hint, never PTT's native route", () => {
    for (const openCompose of [vi.fn(() => false), undefined]) {
      const er = article(openCompose, { mail: true });
      expect(er._leftoverKey(ev("y"))).toBe(true);
      expect(er._view.flashListHint).toHaveBeenCalledTimes(1);
      expect(er.enterNativeRoute).not.toHaveBeenCalled();
    }
  });

  test("the footer's reply button over a mail: the compose page or the hint", () => {
    const er = article(vi.fn(() => false), { mail: true });
    expect(er.openReplyCompose("y")).toBe(true);
    expect(er._view.flashListHint).toHaveBeenCalledTimes(1);
    const taken = article(vi.fn(() => true), { mail: true });
    expect(taken.openReplyCompose("y")).toBe(true);
    expect(taken._view.flashListHint).not.toHaveBeenCalled();
    // A native mirror over a mail is PTT's: nothing is taken there.
    taken._functionMode = true;
    expect(taken.openReplyCompose("y")).toBe(false);
  });

  test("openReplyCompose serves the footer button and is a no-op in a native mirror", () => {
    const openCompose = vi.fn(() => true);
    const er = article(openCompose);
    expect(er.openReplyCompose("y")).toBe(true);
    er._functionMode = true;
    expect(er.openReplyCompose("y")).toBe(false);
    er._functionMode = false;
    expect(er.openReplyCompose("s")).toBe(false);
    expect(openCompose).toHaveBeenCalledTimes(1);
  });
});
