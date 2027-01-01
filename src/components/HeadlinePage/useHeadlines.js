import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { applyHomeAnchor, homeAnchorOf } from "../../js/home_dashboard";

// The page that scrolls, which the main view gives every tab (MainView/index.jsx).
export const scrollerOf = (el) => el.closest(".mainViewPage");

// The button of the section `next` closes, or null.
function closedButton(page, { expanded }, next) {
  const closed = [...expanded].find((board) => !next.expanded.has(board));
  const section = closed && `[data-headline-section="${closed}" i]`;
  return section ? page.querySelector(`${section} .headlinesMore`) : null;
}

// The controller's state (js/headlines.js). When the list changes, the row the reader has
// at the top of the page stays where it is, as after a refresh of the dashboard; at the top
// the page stays there, and it goes there when that row is gone. When a section closes, its
// button stays where it is, so the reader is not thrown into another section.
export function useHeadlines(headlines, ref) {
  const [state, setState] = useState(headlines.state);
  // Where the reader was in the list last shown, while the page says it loads.
  const left = useRef(null);
  useEffect(() => {
    let last = headlines.state;
    setState(last);
    return headlines.onChange((next) => {
      const before = last;
      const { list } = before;
      last = next;
      const page = scrollerOf(ref.current);
      if (next.list === list) {
        const button = closedButton(page, before, next);
        if (!button) return setState(next);
        const top = () => button.getBoundingClientRect().top;
        const at = top();
        flushSync(() => setState(next));
        page.scrollTop += top() - at;
        return;
      }
      if (list) left.current = { list, at: homeAnchorOf(page) };
      flushSync(() => setState(next));
      if (!next.list) return;
      const same = list || next.list === left.current?.list;
      if (!same || !applyHomeAnchor(page, left.current.at)) page.scrollTop = 0;
    });
  }, [headlines, ref]);
  return state;
}
