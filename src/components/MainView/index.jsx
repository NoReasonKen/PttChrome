import { useLayoutEffect, useRef, useState } from "react";
import HomeDashboard from "../HomeDashboard";
import { titleTapped } from "../../js/app_bar_scroll_top";
import { useMobile } from "../useMobile";
import { MainViewTabs } from "./MainViewTabs";
import { useMainView } from "./useMainView";
import "./MainView.css";

// The main view's pages (js/main_view.js, docs/home-dashboard.md "Main view"): the home
// dashboard, and a page of its size for every other tab. The shown page is in its place,
// the others wait beside it off the screen. With the dashboard alone it is drawn bare.
//
// Mouse events as on the dashboard: they neither take the focus from #t nor reach the
// app's own listeners on window.
const keepFocus = (e) => {
  e.preventDefault();
  e.stopPropagation();
};
const swallow = (e) => {
  e.stopPropagation();
};

function TabPage({ pttchrome, tab, layer, mobile, hidden, ...page }) {
  const { mainView } = pttchrome;
  const ref = useRef(null);
  useLayoutEffect(() => {
    if (layer) return undefined;
    const el = ref.current;
    mainView.attachPage(tab.id, el);
    return () => mainView.detachPage(tab.id, el);
  }, [mainView, tab.id, layer]);
  return (
    <div
      ref={ref}
      className={"mainViewPage" + (layer ? "" : " mainViewReal")}
      data-mobile={mobile ? "" : undefined}
      data-hidden={hidden ? "" : undefined}
      onMouseDown={keepFocus}
      onMouseUp={swallow}
      onClick={swallow}
      {...page}
    >
      <tab.View pttchrome={pttchrome} layer={layer} mobile={mobile} />
    </div>
  );
}

// `layer`: the live copy under a page opened from the main view, always drawn as shown;
// `home` is then what its dashboard talks to instead of the app.
export const MainView = ({ pttchrome, home = pttchrome, layer = false }) => {
  const { mainView } = pttchrome;
  const { tabs, shown, visible } = useMainView(mainView);
  const mobile = useMobile(pttchrome);
  // The other tabs' pages stay once drawn, hidden while the main view is: each keeps
  // its place in it by itself.
  const [drawn, setDrawn] = useState(layer);
  if (visible && !drawn) setDrawn(true);

  const hidden = !layer && !visible;
  const at = tabs.findIndex((tab) => tab.id === shown);
  const pageOf = (tab, i) =>
    tabs.length < 2
      ? undefined
      : {
          "data-main-view-page": tab.id,
          "data-side": i < at ? "left" : i > at ? "right" : undefined,
          inert: i !== at || hidden,
          role: "tabpanel",
        };
  return (
    <>
      {tabs.length > 1 && (layer || (!mobile && !hidden)) && (
        <MainViewTabs
          mainView={mainView}
          className={layer ? "mainViewTabs--layer" : "mainViewTabs--desktop"}
          onShownTap={() => titleTapped(pttchrome)}
        />
      )}
      <HomeDashboard
        key="home"
        pttchrome={home}
        layer={layer}
        page={pageOf(tabs[0], 0)}
      />
      {(drawn ? tabs.slice(1) : []).map((tab, i) => (
        <TabPage
          key={tab.id}
          pttchrome={pttchrome}
          tab={tab}
          layer={layer}
          mobile={mobile}
          hidden={hidden}
          {...pageOf(tab, i + 1)}
        />
      ))}
    </>
  );
};

export default MainView;
