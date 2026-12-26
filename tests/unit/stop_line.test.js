// @unit-env browser
// The app's line where a page's text stopped (src/render/stop_line.js), and its
// place in an article (render/screen.js, `enhance.stopLine`).
import mainCss from "../../src/css/main.css?raw";
import { row, seg } from "./helpers/screen_fixtures";
import { ScreenController } from "../../src/render/screen";
import { createStopLine } from "../../src/render/stop_line";

const undo = [];
afterEach(() => {
  while (undo.length) undo.pop()();
});
function mounted() {
  const style = document.createElement("style");
  style.textContent = mainCss;
  document.head.appendChild(style);
  const root = document.createElement("div");
  root.className = "main";
  root.style.cssText = "position:fixed;top:0;left:0;height:400px;overflow-y:auto;width:800px;line-height:20px;font-size:20px";
  document.body.appendChild(root);
  undo.push(() => { root.remove(); style.remove(); });
  return root;
}

describe("the line itself", () => {
  test("stands where it is put, says what it is told, and goes away", () => {
    const root = mounted();
    root.innerHTML = "<p>a</p><p>b</p>";
    const [a, b] = root.children;
    const line = createStopLine();
    line.show(root, b, "stopped");
    expect([...root.children].map((n) => n.textContent)).toEqual(["a", "stopped", "b"]);
    line.show(root, null, "still");
    expect([...root.children].map((n) => n.textContent)).toEqual(["a", "b", "still"]);
    line.hide();
    line.hide();
    expect([...root.children]).toEqual([a, b]);
  });

  test("is in view only when all it says is", () => {
    const root = mounted();
    root.innerHTML = '<div style="height:380px"></div>';
    const line = createStopLine();
    expect(line.inView({ top: 0, bottom: 400 })).toBe(false);
    line.show(root, null, "stopped");
    expect(line.inView({ top: 0, bottom: 380 })).toBe(false);
    expect(line.inView({ top: 0, bottom: 2000 })).toBe(true);
    root.scrollTop = 0;
    expect(line.inView({ top: 390, bottom: 2000 })).toBe(false);
    // The blank below the words may be covered.
    const { bottom } = root.lastChild.getBoundingClientRect();
    expect(line.inView({ top: 0, bottom: bottom - 2 })).toBe(true);
  });

  test("is no part of what the reader selects", () => {
    const root = mounted();
    root.innerHTML = "<p>a</p><p>b</p>";
    createStopLine().show(root, root.lastChild, "stopped");
    expect(getComputedStyle(root.children[1]).userSelect).toBe("none");
    getSelection().selectAllChildren(root);
    expect(getSelection().toString()).not.toContain("stopped");
    getSelection().removeAllRanges();
  });
});

describe("in an article", () => {
  const lines = (n) => Array.from({ length: n }, (_, i) => row(seg(`line ${i}`)));
  const props = (rows, extra) => ({
    lines: rows,
    forceWidth: 20,
    enableLinkInlinePreview: false,
    enableLinkHoverPreview: false,
    enhance: { blacklist: new Set(), titleBlacklist: [], pageState: 3, easyReading: true, stableRows: true, articleId: "a1", ...extra },
  });
  const article = () => {
    const controller = new ScreenController(mounted());
    undo.push(() => controller.destroy());
    const read = () => {
      const all = [...controller.container.querySelectorAll('[type="bbsrow"], .stopLine')];
      const at = all.findIndex((n) => n.className === "stopLine");
      const srow = (n) => (n ? Number(n.getAttribute("srow")) : null);
      return { rows: all.length - (at < 0 ? 0 : 1), at: at < 0 ? null : [srow(all[at - 1]), srow(all[at + 1])] };
    };
    return { controller, read };
  };
  const END = { stopLine: { text: "stopped", at: "end" } };
  const GAP = { reverseJunction: 150, stopLine: { text: "stopped", at: "gap" } };

  test("below the last row, on every drawing, and gone without a trace", () => {
    const { controller, read } = article();
    const rows = lines(230);
    controller.update(props(rows, END));
    expect(read()).toEqual({ rows: 230, at: [229, null] });
    const nodes = [...controller.container.querySelectorAll('[type="bbsrow"]')];
    controller.update(props(rows, END));
    expect(read()).toEqual({ rows: 230, at: [229, null] });
    controller.update(props(rows));
    expect(read()).toEqual({ rows: 230, at: null });
    expect([...controller.container.querySelectorAll('[type="bbsrow"]')].every((n, i) => n === nodes[i])).toBe(true);
    controller.update(props(rows.concat(lines(22))));
    expect(read()).toEqual({ rows: 252, at: null });
  });

  test("at the gap: above the first row of the part read from the end", () => {
    const { controller, read } = article();
    const rows = lines(230);
    controller.update(props(rows, GAP));
    expect(read()).toEqual({ rows: 230, at: [149, 150] });
    controller.update(props(rows, { reverseJunction: 150 }));
    expect(read().at).toBeNull();
  });

  test("it leaves with the article", () => {
    const { controller, read } = article();
    controller.update(props(lines(30), END));
    controller.update(props(lines(24), { easyReading: false, stableRows: false }));
    expect(read()).toEqual({ rows: 24, at: null });
  });
});
