import { i18n } from "../../js/i18n";
import { useMainView } from "./useMainView";
import "./MainView.css";

const keepFocus = (e) => {
  e.preventDefault();
  e.stopPropagation();
};
const swallow = (e) => {
  e.stopPropagation();
};

// The main view's tabs (docs/home-dashboard.md "Main view"): the shown one with its icon,
// name and underline, the others their icon. In the App Bar on the phone, in place of the
// title; on top of the page on a desktop; on top of the live copy of the main view.
// `onShownTap`: a tap on the tab already shown.
export function MainViewTabs({ mainView, className = "", onShownTap }) {
  const { tabs, shown } = useMainView(mainView);
  return (
    <div
      className={"mainViewTabs " + className}
      role="tablist"
      onMouseDown={keepFocus}
      onMouseUp={swallow}
      onClick={swallow}
    >
      {tabs.map((tab) => {
        const current = tab.id === shown;
        return (
          <button
            key={tab.id}
            type="button"
            className="mainViewTab"
            role="tab"
            data-main-view-tab={tab.id}
            aria-selected={current}
            aria-label={i18n(tab.title)}
            onClick={() =>
              current ? onShownTap?.() : mainView.switchTo(tab.id)
            }
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d={tab.icon} />
            </svg>
            {current && (
              <span className="mobileAppBarTitle">{i18n(tab.title)}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
