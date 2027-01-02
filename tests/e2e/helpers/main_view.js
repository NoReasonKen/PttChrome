// The main view with a tab beside the home dashboard (src/js/main_view.js). The tab is
// registered from the page as a feature's own would be: 60 rows, each opening nothing,
// and a count of the refreshes and entries it was given, in `window.__secondTab`. It takes the
// place of the app's own tabs, which have journeys of their own.
const { touchDrag } = require('./real_input');

const TAB = 'second';
const ICON = 'M4 6H2v14a2 2 0 0 0 2 2h14v-2H4zm16-4H8a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zm-1 9H9V9h10zm-4 4H9v-2h6zm4-8H9V5h10z';

async function addTab(page, id = TAB) {
  await page.evaluate(({ id, icon }) => {
    const calls = window.__secondTab = { refreshes: [], entered: 0, taps: [] };
    // The app's React is not on the page: this is what its JSX makes.
    const element = (type, props) => ({ $$typeof: Symbol.for('react.transitional.element'), type, key: null, ref: null, props, _owner: null, _store: {} });
    const rows = Array.from({ length: 60 }, (_, i) =>
      `<p data-main-view-row="${i + 1}" style="margin:0;padding:14px 16px;border-bottom:1px solid #26262c">Headline ${i + 1}</p>`).join('');
    const { mainView } = window.__app;
    mainView._set({ tabs: mainView.state.tabs.slice(0, 1) });
    mainView.register({
      id,
      title: 'home_recents',
      icon,
      View: () => element('div', {
        onClick: event => calls.taps.push(event.target.textContent),
        dangerouslySetInnerHTML: { __html: rows }
      }),
      refresh: source => calls.refreshes.push(source),
      entered: () => calls.entered++
    });
  }, { id, icon: ICON });
}

// What the reader sees of the main view, or null when another page is on top: the tab
// whose page is under the middle of the screen, whether that is the live copy, the
// first row or board wholly shown and its distance from the page's top, the names in
// the strip on top, and whether both pages are at rest.
const mainViewSees = page => page.evaluate(() => {
  const shown = document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('[data-main-view-page]');
  if (!shown) return null;
  const box = shown.getBoundingClientRect();
  const row = [...shown.querySelectorAll('[data-main-view-row], [data-home-board]')]
    .find(r => r.getBoundingClientRect().top >= box.top - 1);
  const strip = document.elementFromPoint(innerWidth / 2, 40)?.closest('.mainViewTabs, #mobileAppBar');
  return {
    tab: shown.dataset.mainViewPage,
    layer: shown.hasAttribute('data-stack-layer'),
    left: Math.round(box.left),
    first: row && (row.dataset.mainViewRow || row.dataset.homeBoard),
    offset: row && Math.round(row.getBoundingClientRect().top - box.top),
    current: strip?.querySelector('[aria-selected="true"]')?.dataset.mainViewTab ?? null,
    names: strip ? [...strip.querySelectorAll('[role="tab"]')].map(t => t.textContent) : [],
    resting: !document.querySelector('.mainViewMoving')
  };
});

// A finger across the page at `y`, `dx` px to the right (< 0 left).
async function swipeAcross(page, dx, { y = 420, dy = 0, steps = 10, restMs = 0 } = {}) {
  const { width } = page.viewportSize();
  const x = dx < 0 ? width - 60 : 60;
  await touchDrag(page, { x, y }, { x: x + dx, y: y + dy }, steps, { restMs });
}

const tabCalls = page => page.evaluate(() => window.__secondTab);
const stripTab = (page, id) => page.locator(`#mobileAppBar [data-main-view-tab="${id}"], [data-stack-layer="home"] [data-main-view-tab="${id}"]`);

module.exports = { TAB, addTab, mainViewSees, swipeAcross, tabCalls, stripTab };
