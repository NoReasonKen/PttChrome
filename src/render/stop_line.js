// The line that says a page's text stops here because PTT did not answer.
//
// It is the app's own line, not a row of PTT's: it carries none of a row's
// attributes, so nothing counts, copies, records or restores a position by it,
// and the page's rows and their numbers are the same with and without it.
// Whoever draws the page places it anew after each drawing; the text and the
// place are the caller's. It only informs: the reader's refresh reads on. Drawn for an article by render/screen.js
// (`enhance.stopLine`).
import { el } from "./dom";

export const STOP_LINE_CLASS = "stopLine";

export function createStopLine() {
  const words = el("span");
  const node = el("div", { class: STOP_LINE_CLASS });
  node.appendChild(words);
  return {
    // In `parent`, right above its child `before` (null: below everything).
    show(parent, before, text) {
      if (words.textContent !== text) words.textContent = text;
      if (node.parentNode !== parent || node.nextSibling !== before)
        parent.insertBefore(node, before);
    },
    hide() {
      node.remove();
    },
    // Whether all it says lies between `top` and `bottom` of the window.
    inView({ top, bottom }) {
      if (!node.isConnected) return false;
      const box = words.getBoundingClientRect();
      return box.height > 0 && box.top >= top && box.bottom <= bottom;
    },
  };
}
