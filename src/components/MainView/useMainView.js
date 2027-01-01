import { useEffect, useState } from "react";
import { flushSync } from "react-dom";

// Without a controller there are no tabs, and the dashboard is drawn alone.
const NO_TABS = { tabs: [], shown: null, visible: false };

// The main view's state (js/main_view.js).
export function useMainView(mainView) {
  const [state, setState] = useState(() => mainView?.state || NO_TABS);
  useEffect(() => {
    if (!mainView) return undefined;
    let last = mainView.state;
    return mainView.onChange((next) => {
      const moved = next.shown !== last.shown || next.visible !== last.visible;
      last = next;
      // A slide starts, and the terminal's page presents, in the same turn.
      if (moved) flushSync(() => setState(next));
      else setState(next);
    });
  }, [mainView]);
  return state;
}
