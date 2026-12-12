// The new-mail adverse condition (tests/e2e/helpers/offline_new_mail.js): which
// runs turn it on, and the premises its E2E bucket rests on. The rewrite itself
// is helpers/new_mail_notice.js#withNewMailNotice; the page evaluates that file's
// own source, so these checks run it the same way.
import fs from "fs";
import path from "path";
import { newMailFromProjectName, noticeModuleSource, resolveNewMail } from "../e2e/helpers/offline_new_mail.js";
import { NOTICE, withNewMailNotice } from "../e2e/helpers/new_mail_notice.js";

const CASSETTES = path.join(__dirname, "..", "e2e", "cassettes");
const frames = (name) =>
  JSON.parse(fs.readFileSync(path.join(CASSETTES, name + ".json"), "utf8"))
    .steps.filter((step) => step.recv)
    .map((step) => Buffer.from(step.recv, "base64").toString("latin1"));

// The page's copy of the rewrite, built as installNewMail builds it.
function pageRewrite() {
  const module = { exports: {} };
  new Function("module", "exports", noticeModuleSource())(module, module.exports);
  return module.exports.withNewMailNotice;
}

// The title row's cells the notice covers, from the cursor move the rewrite adds.
function noticeCells(frame, drawn) {
  if (drawn === frame) return null;
  const moves = [...drawn.matchAll(/\x1b7\x1b\[1;(\d+)H/g)];
  const start = Number(moves[moves.length - 1][1]) - 1;
  return { start, end: start + NOTICE.length - 1 };
}

describe("resolveNewMail", () => {
  test("only the new-mail projects turn it on", () => {
    expect(newMailFromProjectName("offline-new-mail")).toBe(true);
    expect(newMailFromProjectName("offline-mobile-new-mail")).toBe(true);
    for (const name of ["offline", "offline-mobile", "offline-slow", "offline-firefox", undefined]) {
      expect(newMailFromProjectName(name)).toBe(false);
    }
  });

  test("env OFFLINE_NEW_MAIL overrides the project either way", () => {
    expect(resolveNewMail({ env: { OFFLINE_NEW_MAIL: "1" }, projectName: "offline-mobile" })).toBe(true);
    expect(resolveNewMail({ env: { OFFLINE_NEW_MAIL: "0" }, projectName: "offline-new-mail" })).toBe(false);
    expect(resolveNewMail({ env: {}, projectName: "offline-new-mail" })).toBe(true);
    expect(resolveNewMail({ env: {}, projectName: "offline" })).toBe(false);
  });
});

describe("the page's rewrite", () => {
  test("the notice module needs nothing but its own source in the page", () => {
    expect(noticeModuleSource()).not.toMatch(/\brequire\(/);
    const frame = frames("scn-stack-home-board").find((f) => withNewMailNotice(f) !== f);
    expect(pageRewrite()(frame, 80)).toBe(withNewMailNotice(frame, 80));
  });

  // The bucket's premise: on the recorded C_Chat title the notice reaches the
  // part of the title bar the app reads to tell a list from other pages.
  test.each(["scn-stack-home-board", "scn-stack-home-article-back", "scn-stack-article-reopen", "scn-list-bracket"])(
    "%s: a list title row carries the notice past col 60",
    (name) => {
      const ends = frames(name)
        .map((frame) => noticeCells(frame, withNewMailNotice(frame)))
        .filter(Boolean)
        .map((cells) => cells.end);
      expect(Math.max(...ends)).toBeGreaterThanOrEqual(60);
    }
  );

  test("article screens pass unchanged", () => {
    for (const frame of frames("cchat-caption")) expect(withNewMailNotice(frame)).toBe(frame);
  });

  test("a frame drawn twice gets one notice", () => {
    const frame = frames("scn-stack-home-board").find((f) => withNewMailNotice(f) !== f);
    const once = withNewMailNotice(frame);
    expect(withNewMailNotice(once)).toBe(once);
  });
});
