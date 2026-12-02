// Page addresses (src/js/page_address.js): the facts that bring PTT back to
// a page, never a row number.
import {
  articleAddress,
  articleListAddress,
  homeAddress,
  pageAddress,
  sameAddress
} from "../../src/js/page_address";

test("an article list is a board's full list, with an optional anchor article", () => {
  expect(articleListAddress("C_Chat")).toEqual({ kind: "articleList", board: "C_Chat", anchor: null, list: "full" });
  expect(articleListAddress("C_Chat", "1gIeu-3A").anchor).toBe("1gIeu-3A");
  expect(articleListAddress("C_Chat", "not a code").anchor).toBeNull();
});

test("only boards and article codes make addresses", () => {
  expect(articleListAddress("【信件列表】")).toBeNull();
  expect(articleListAddress(null)).toBeNull();
  expect(articleAddress("C_Chat", "1gIeu-3A")).toEqual({ kind: "article", board: "C_Chat", aid: "1gIeu-3A" });
  expect(articleAddress("C_Chat", null)).toBeNull();
  expect(articleAddress("bad board!", "1gIeu-3A")).toBeNull();
});

test("two addresses name the same page whatever the board's case and the list's anchor", () => {
  expect(sameAddress(homeAddress(), homeAddress())).toBe(true);
  expect(sameAddress(articleListAddress("c_chat"), articleListAddress("C_Chat", "1gIeu-3A"))).toBe(true);
  expect(sameAddress(articleAddress("C_Chat", "1gIeu-3A"), articleAddress("c_chat", "1gIeu-3A"))).toBe(true);
  expect(sameAddress(articleAddress("C_Chat", "1gIeu-3A"), articleAddress("C_Chat", "1gIeu-3B"))).toBe(false);
  expect(sameAddress(articleListAddress("C_Chat"), homeAddress())).toBe(false);
  expect(sameAddress(null, homeAddress())).toBe(false);
});

test("a stacked page's address", () => {
  expect(pageAddress({ kind: "home", board: "C_Chat" })).toEqual(homeAddress());
  expect(pageAddress({ kind: "articleList", board: "C_Chat", layer: true })).toEqual(articleListAddress("C_Chat"));
  expect(pageAddress({ kind: "article", board: "C_Chat", id: "x", aid: "1gIeu-3A" })).toEqual(articleAddress("C_Chat", "1gIeu-3A"));
  expect(pageAddress({ kind: "articleList", board: "C_Chat", results: true })).toBeNull();
  expect(pageAddress({ kind: "boardList", board: "C_Chat" })).toBeNull();
  expect(pageAddress(null)).toBeNull();
});
