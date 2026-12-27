import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { i18n } from "../../js/i18n";
import { HOME_DASHBOARD_ID } from "../../js/home_dashboard";
import "./HomeDashboard.css";

// 首頁儀表板的外殼（邏輯與送鍵在 js/home_dashboard.js，設計見 docs/home-dashboard.md）。
// 狀態只從 pttchrome.homeDashboard.onChange 來，這裡照畫。
//
// 事件規則同 AidBackButton／MobileToolbar：mousedown preventDefault（不搶 #t 焦點 ⇒
// 鍵盤留在 #t，由 home_dashboard.takeKey 判定）、mousedown／mouseup／click stopPropagation（App 的滑鼠入口在 window）。
// 滾輪由 App._onUploadLayer 放過（它認 #homeDashboard），面板自己捲。
// 捲動位置屬於閱讀紀錄（home 紀錄）：每次畫完交給 applyPendingViewport 套用待還原錨。
const keepFocus = (e) => {
  e.preventDefault();
  e.stopPropagation();
};
const swallow = (e) => {
  e.stopPropagation();
};

const fmt = (key, vars) =>
  String(i18n(key) || "").replace(/\{(\w+)\}/g, (m, k) =>
    vars && vars[k] != null ? String(vars[k]) : m,
  );

const clock = (t) => {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, "0");
  return p(d.getHours()) + ":" + p(d.getMinutes());
};

function Button({ className, onClick, children, ...rest }) {
  return (
    <button
      type="button"
      className={"homeButton " + (className || "")}
      onMouseDown={keepFocus}
      onMouseUp={swallow}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      {...rest}
    >
      {children}
    </button>
  );
}

// `layer`: a second render kept under an article list entered from it (#31).
// It is not the dashboard the app talks to: no id, no root registration.
// `page`: its place among the main view's tabs (MainView/index.jsx), which name it
// instead of its heading; none while it is the only one.
export const HomeDashboard = ({ pttchrome, layer = false, page }) => {
  const home = pttchrome && pttchrome.homeDashboard;
  const [state, setState] = useState(() => (home ? home.state : null));
  const [mobile, setMobile] = useState(() => !!(pttchrome && pttchrome.mobile));
  const rootRef = useRef(null);

  useEffect(() => {
    if (!home || typeof home.onChange !== "function") return undefined;
    let visible = home.state.visible;
    return home.onChange((s) => {
      const changed = s.visible !== visible;
      visible = s.visible;
      // Terminal pages present synchronously. Hide/show the covering dashboard
      // in the same turn, including when a batch skips intermediate screens.
      if (changed) flushSync(() => setState(s));
      else setState(s);
    });
  }, [home]);
  useEffect(() => {
    if (!pttchrome || typeof pttchrome.onMobileChange !== "function")
      return undefined;
    return pttchrome.onMobileChange((m) => setMobile(!!m));
  }, [pttchrome]);

  // The controller finds the dashboard through this registration, never by id.
  useLayoutEffect(() => {
    if (layer || !home || typeof home.attachRoot !== "function")
      return undefined;
    const el = rootRef.current;
    home.attachRoot(el);
    return () => home.detachRoot(el);
  }, [home, layer, state && state.visible]);

  useLayoutEffect(() => {
    if (
      !layer &&
      rootRef.current &&
      home &&
      typeof home.applyPendingViewport === "function"
    )
      home.applyPendingViewport(rootRef.current);
  }, [home, layer, state]);

  if (!state || !state.visible) return null;
  const boards = state.boards;
  const pinnedCount = state.recentHistory?.pinned.length || 0;
  const status = state.fetching
    ? i18n("home_updating")
    : state.savedAt
      ? fmt("home_updatedAt", { time: clock(state.savedAt) })
      : "";

  let favBody;
  if (boards && boards.length) {
    favBody = (
      <div className="homeBoardGrid" data-home-favorites>
        {boards.map((b) => (
          <Button
            key={b.name}
            className="homeBoardCard"
            data-home-board={b.name}
            data-unread={b.unread ? "" : undefined}
            title={b.desc || b.name}
            onClick={() => home.openBoard(b.name)}
          >
            <span className="homeBoardName">
              {b.name}
              {b.unread && (
                <span className="homeUnread">{i18n("home_unread")}</span>
              )}
            </span>
            {b.desc && <span className="homeBoardDesc">{b.desc}</span>}
          </Button>
        ))}
      </div>
    );
  } else if (boards) {
    favBody = <p className="homeEmpty">{i18n("home_noFavorites")}</p>;
  } else {
    favBody = (
      <p className="homeEmpty" data-home-not-loaded>
        {i18n("home_notLoaded")}
      </p>
    );
  }

  return (
    <div
      id={layer ? undefined : HOME_DASHBOARD_ID}
      ref={rootRef}
      className="homeDashboard"
      data-mobile={mobile ? "" : undefined}
      onMouseDown={keepFocus}
      onMouseUp={swallow}
      onClick={swallow}
      {...page}
    >
      <div className="homeInner">
        {/* 手機：標題「首頁」在 App Bar（MobileAppBar），這一行只放「開信箱」鈕。
          「開信箱」一直都在（#196，進列表好讀的信箱），有新信時只標紅並閃動（#325，文字不變）。 */}
        <div className="homeHeader">
          {!mobile && !page && (
            <h2 className="homeTitle">{i18n("home_title")}</h2>
          )}
          <Button
            className="homeMail"
            data-home-mail
            data-new-mail={state.newMail ? "" : undefined}
            onClick={() => home.openMail()}
          >
            {i18n("home_openMail")}
          </Button>
        </div>
        <section className="homeSection">
          <div className="homeSectionHead">
            <h3>{i18n("home_favorites")}</h3>
            <span className="homeStatus" data-home-status>
              {status}
            </span>
            <Button
              data-home-refresh
              disabled={state.fetching}
              onClick={() => home.refresh("button")}
            >
              {boards ? i18n("home_refresh") : i18n("home_load")}
            </Button>
          </div>
          {favBody}
        </section>
        {state.recents && state.recents.length > 0 && (
          <section className="homeSection">
            <div className="homeSectionHead">
              <h3>{i18n("home_recents")}</h3>
            </div>
            <div className="homeChips" data-home-recents>
              {state.recents.map((name, index) => (
                <Button
                  key={name}
                  className="homeChip"
                  data-home-recent={name}
                  data-pinned={index < pinnedCount ? "" : undefined}
                  onClick={() => home.openBoard(name)}
                >
                  {name}
                </Button>
              ))}
            </div>
          </section>
        )}
        <section className="homeSection">
          <div className="homeSectionHead">
            <h3>{i18n("home_browse")}</h3>
          </div>
          <div className="homeChips">
            <Button
              className="homeChip"
              data-home-board-groups
              onClick={() => home.openBoardGroups()}
            >
              {i18n("home_boardGroups")}
            </Button>
            {/* 線上使用者（#199）：Ctrl+Z u，列表好讀接手使用者列表。 */}
            <Button
              className="homeChip"
              data-home-users
              onClick={() => home.openUsers()}
            >
              {i18n("home_users")}
            </Button>
          </div>
        </section>
        {!mobile && <p className="homeHint">{i18n("home_hint")}</p>}
      </div>
    </div>
  );
};

export default HomeDashboard;
