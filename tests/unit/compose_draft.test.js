// @unit-env browser
// Drafts of replies and posts (src/js/compose_draft.js).

import {
  composeDraftKey,
  readComposeDraft,
  writeComposeDraft,
  clearComposeDraft,
  listComposeDrafts,
  MAX_DRAFTS,
} from "../../src/js/compose_draft";

beforeEach(() => localStorage.clear());

describe("composeDraftKey", () => {
  test("a reply belongs to its article, a post to its board", () => {
    expect(composeDraftKey({ kind: "reply", board: "Test", aid: "#1AbCdEfG" })).toBe(
      "reply:test:#1AbCdEfG",
    );
    expect(composeDraftKey({ kind: "reply", board: "Test", title: "Hello" })).toBe(
      "reply:test:Hello",
    );
    expect(composeDraftKey({ kind: "post", board: "Test", aid: "#x" })).toBe("post:test");
  });

  test("one new-mail draft; a mail reply belongs to recipient and title", () => {
    expect(composeDraftKey({ kind: "mail", recipient: "alice" })).toBe("mail:");
    expect(composeDraftKey({ kind: "mailReply", recipient: "alice", title: "Hello" })).toBe(
      "mail-reply:alice:Hello",
    );
  });
});

describe("the store", () => {
  test("write, read and clear one draft", () => {
    writeComposeDraft({ key: "post:test", kind: "post", title: "t", text: "body" }, 1000);
    expect(readComposeDraft("post:test")).toEqual({
      key: "post:test",
      kind: "post",
      title: "t",
      text: "body",
      savedAt: 1000,
    });
    clearComposeDraft("post:test");
    expect(readComposeDraft("post:test")).toBe(null);
  });

  test("a mail draft keeps its recipient and keepCopy", () => {
    writeComposeDraft(
      { key: "mail:", kind: "mail", recipient: "alice", keepCopy: true, title: "t", text: "x" },
      5,
    );
    expect(readComposeDraft("mail:")).toMatchObject({ recipient: "alice", keepCopy: true });
  });

  test("a draft without text is removed, a title alone is not kept", () => {
    writeComposeDraft({ key: "reply:test:a", title: "Re: a", text: "x" });
    writeComposeDraft({ key: "reply:test:a", title: "Re: a", text: "  \n" });
    expect(readComposeDraft("reply:test:a")).toBe(null);
  });

  test("most recent first, at most MAX_DRAFTS", () => {
    for (let i = 0; i < MAX_DRAFTS + 3; ++i)
      writeComposeDraft({ key: "post:b" + i, text: "t" + i }, i);
    const drafts = listComposeDrafts();
    expect(drafts).toHaveLength(MAX_DRAFTS);
    expect(drafts[0].key).toBe("post:b" + (MAX_DRAFTS + 2));
    writeComposeDraft({ key: "post:b5", text: "again" }, 99);
    expect(listComposeDrafts()[0]).toMatchObject({ key: "post:b5", text: "again" });
  });

  test("broken storage reads as empty", () => {
    localStorage.setItem("pttchrome.compose.drafts.v1", "{not json");
    expect(listComposeDrafts()).toEqual([]);
    expect(readComposeDraft("post:test")).toBe(null);
  });

  test("kept outside the preferences", () => {
    writeComposeDraft({ key: "post:test", text: "body" });
    expect(localStorage.getItem("pttchrome.pref.v1")).toBe(null);
  });
});
