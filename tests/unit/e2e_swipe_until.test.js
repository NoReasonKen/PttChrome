// What helpers/phone_ptt.js#swipeUntil says when its swipes run out. The page
// is a stand-in holding one list of two article cards.
import { swipeUntil } from "../e2e/helpers/phone_ptt";

const card = (num, title, top) => ({
  textContent: `${num} ${title}`,
  hasAttribute: () => false,
  querySelector: (sel) =>
    ({
      ".listCardNum": { textContent: num },
      ".listCardAuthor": { textContent: "author" },
      ".listCardTitleText": { textContent: title },
    })[sel] ?? null,
  querySelectorAll: () => [],
  getBoundingClientRect: () => ({ top, bottom: top + 50 }),
});

const cards = [card("2981", "first", 0), card("2982", "last", 50)];
const view = {
  scrollTop: 812.4,
  querySelectorAll: () => cards,
  getBoundingClientRect: () => ({ top: 0, bottom: 100 }),
};
const main = { querySelector: () => view };
const page = {
  locator: (selector) => ({
    first() {
      return this;
    },
    evaluate: async (fn) => fn(selector.endsWith(".listBodyView") ? view : main),
  }),
};

describe("swipeUntil", () => {
  test("out of swipes: what was awaited, how many swipes, what the list held", async () => {
    await expect(
      swipeUntil(page, 600, async () => false, "older rows come", { max: 0 }),
    ).rejects.toThrow(
      /^older rows come: not after 0 swipes of 600 px\. The list held 2 rows, .*"first".* to .*"last".*, scrolled to 812 px with .*"2981".* on top$/,
    );
  });

  test("a condition that already holds takes no swipe", async () => {
    expect(await swipeUntil(page, 600, async () => true, "nothing")).toBe(0);
  });
});
