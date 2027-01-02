// The main view (主畫面, #596): tabs side by side over PTT's main menu, the home
// dashboard first (docs/home-dashboard.md, "Main view"). It is shown while the
// dashboard's controller says PTT is home; that controller keeps PTT, the keys and the
// favorites, whichever tab is shown. This one holds the tabs, which of them is shown,
// and the motion between two pages. ArticleGestures owns the finger.
//
// A tab is one registration, and the frame needs no change for another:
//   id      its name in the app
//   title   the i18n key of its name in the strip
//   icon    the path of its 24x24 icon
//   View    its page, a React component given { pttchrome, layer, mobile }. `layer`: a
//           live copy under a page opened from here. What the reader changes on the page
//           is kept by the tab's own controller, so the copy and the real page draw the
//           same. A row that can hold the reading position carries
//           data-main-view-row="<its identity>".
//   entered optional: called as the reader comes to the tab, with how: 'switch', from
//           another tab, or 'shown', when the main view is shown again with this one, as
//           after a page opened from it. Only a switch may change what the page shows
//           (CONCEPTS.md, "A page changes only when the reader refreshes").
//   refresh what a pull, the toolbar and F5 do on it, given where the refresh came from.
//           PTT's busy line and cooldown do not hold it.
//   tapOf   optional: what a tap on `target` opens when that needs PTT, as
//           { opens: 'page' | 'result' | null, run }, or null (Handoff.remember). On the
//           live copy the tap waits for PTT and then runs; without this the page's own
//           handlers take every tap there.
//
// The live copy (stack_home_layer.js) draws the same tabs from the same state, so it
// shows the tab the reader left, and a switch made on it stands when the real page
// takes over.
import { TabSlide } from './tab_slide';
import { HOME_DASHBOARD_ID } from './home_dashboard';

export const HOME_TAB = 'home';
const HOME_ICON = 'M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z';

// Whether `el` is on a page of the main view: the real dashboard, or another tab's
// page, its live copy included.
export function isMainViewPage(el) {
  return !!el?.closest?.(`#${HOME_DASHBOARD_ID}, .mainViewPage`);
}

// The app's pointer entrances (window mouse handlers) leave the main view alone: a
// click on it is no click on the terminal.
export function isMainViewTarget(el) {
  return isMainViewPage(el) || !!el?.closest?.('.mainViewTabs');
}

export class MainView {
  constructor(core) {
    this._core = core;
    this._listeners = new Set();
    // The other tabs' real pages, by id. The dashboard's controller has its own.
    this._pages = new Map();
    this._slide = null;
    this._state = {
      visible: false,
      shown: HOME_TAB,
      tabs: [{ id: HOME_TAB, title: 'home_title', icon: HOME_ICON }]
    };
    core.homeDashboard.onChange(({ visible }) => {
      if (visible === this._state.visible) return;
      // A slide of the live copy goes on while the real page comes behind it.
      if (!visible) this.land();
      this._set({ visible });
    });
  }

  get state() {
    return this._state;
  }

  onChange(fn) {
    this._listeners.add(fn);
    fn(this._state);
    return () => this._listeners.delete(fn);
  }

  _set(patch) {
    const how = patch.shown ? 'switch' : patch.visible ? 'shown' : null;
    this._state = { ...this._state, ...patch };
    this._listeners.forEach(fn => fn(this._state));
    if (how && this._onScreen()) this.shownTab.entered?.(how);
  }

  register(tab) {
    if (this._tab(tab.id)) throw new Error(`main view tab registered twice: ${tab.id}`);
    this._set({ tabs: [...this._state.tabs, tab] });
  }

  _tab(id) {
    return this._state.tabs.find(tab => tab.id === id) || null;
  }

  // Whether there is a choice of tabs: with the dashboard alone the main view is the
  // dashboard, with no strip and no swipe.
  get tabbed() {
    return this._state.tabs.length > 1;
  }

  get shownTab() {
    return this._tab(this._state.shown);
  }

  // The tab `step` places to the right of the shown one, or null past the ends.
  neighbour(step) {
    const { tabs, shown } = this._state;
    return tabs[tabs.findIndex(tab => tab.id === shown) + step] || null;
  }

  // ---- The pages on the screen ----

  attachPage(id, el) {
    this._pages.set(id, el);
  }

  detachPage(id, el) {
    if (this._pages.get(id) === el) this._pages.delete(id);
  }

  // The real page of tab `id`, or null.
  mainViewPage(id) {
    return (id === HOME_TAB ? this._core.homeDashboard.rootElement() : this._pages.get(id)) || null;
  }

  // What draws the main view the reader sees: the live copy a Back revealed, the real
  // one, or null when another page is shown.
  _onScreen() {
    const layer = this._core.navigationStack?.shownLayer();
    if (layer) return layer.mainViewPage ? layer : null;
    return this._state.visible ? this : null;
  }

  // The shown tab's page, which scrolls by itself, or null.
  rootElement() {
    return this._onScreen()?.mainViewPage(this._state.shown) || null;
  }

  // ---- Which tab is shown ----

  // Shows tab `id`: on the phone its page slides in from its side. Returns whether it
  // was another one.
  switchTo(id) {
    if (id === this._state.shown || !this._tab(id)) return false;
    this.land();
    const place = tabId => this._state.tabs.findIndex(tab => tab.id === tabId);
    const slide = this._core.mobile && this._begin(id, place(id) > place(this._state.shown) ? 1 : -1);
    this._set({ shown: id });
    if (slide) slide.settle(true);
    return true;
  }

  // Back on any other tab shows the first one and asks PTT nothing. Returns whether it
  // took the Back.
  back() {
    return !!this._onScreen() && this.switchTo(this._state.tabs[0].id);
  }

  // A Back key, while the keys are the dashboard's to judge.
  takeBackKey() {
    return this._core.homeDashboard.ownsInput() && this.back();
  }

  // The tab a refresh acts on, or null: the dashboard's refresh reads PTT and has its
  // own way (screen_refresh.js), and off the screen there is none.
  refreshTarget() {
    return this._state.shown !== HOME_TAB && this._onScreen() ? this.shownTab : null;
  }

  // ---- A finger on a page (ArticleGestures) ----

  // The sides a swipe that begins on `target` can go to, or null when it is no swipe
  // between tabs.
  swipe(target) {
    if (!this._core.mobile || !this.tabbed || !this.rootElement()?.contains(target)) return null;
    return { prev: !!this.neighbour(-1), next: !!this.neighbour(1) };
  }

  // The finger has pulled the page `step` to the right of the shown one `distance` px in.
  drag(step, distance) {
    const beside = this.neighbour(step);
    const slide = this._slide || (beside && this._begin(beside.id, step));
    if (slide) slide.paint(distance);
  }

  // The finger lifts: the page it pulled in is shown from here on when `commit`.
  release(commit) {
    const slide = this._slide;
    if (!slide) return;
    if (commit) this._set({ shown: slide.id });
    slide.settle(commit);
  }

  // A slide under way ends in place, before a new touch, another width or another page.
  land() {
    this._slide?.end();
  }

  // The motion between the shown page and tab `id`'s, or null when they are not drawn.
  // The real page does not take over from the live copy meanwhile.
  _begin(id, step) {
    const screen = this._onScreen();
    const from = screen?.mainViewPage(this._state.shown);
    const to = screen?.mainViewPage(id);
    if (!from || !to) return null;
    const release = this._core.navigationStack?.holdSwap();
    this._slide = new TabSlide(from, to, step, () => {
      this._slide = null;
      release?.();
    });
    this._slide.id = id;
    return this._slide;
  }
}
