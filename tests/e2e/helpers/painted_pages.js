// What a phone reader's painted frames show, one after another, for the
// specs of the home dashboard over the controlled PTT (phone_ptt.js): a page
// that must never show, or must stay, is judged over the whole run. A frame
// counts as the page at the middle of the reading area.

// From now on, each page the painted frames show, in order, without repeats:
// - 'home', the dashboard, live or its layer; 'updating', the same while it
//   says 「更新中」;
// - 'loading', a page sliding in, blank;
// - 'sheet', the command palette or a bottom sheet over the page;
// - 'blank', nothing at all;
// - 'list' or 'article', as easy reading draws them;
// - 'favorites', PTT's own 原生我的最愛 drawn as a board list;
// - 'grid', anything else in the reading area: PTT's own screen.
async function watchPages(page) {
  await page.evaluate(() => {
    const app = window.__app;
    const homeIn = root => /更新中|Updating/.test(root?.querySelector('[data-home-status]')?.textContent || '') ? 'updating' : 'home';
    // The lower page while the page over it slides: inert, so a hit test
    // passes it by, though the reader sees it.
    const lower = () => {
      const layer = document.querySelector('[data-stack-layer]:not([data-stack-parked]):not(.mainViewTabs)');
      const kind = layer?.getAttribute('data-stack-layer');
      if (!kind) return 'blank';
      if (kind === 'home') return homeIn(layer);
      return /article$/i.test(kind) ? 'article' : 'list';
    };
    const shown = () => {
      const home = window.__homeSees();
      if (home) return homeIn(document.querySelector(home.layer === 'live' ? '#homeDashboard' : '[data-stack-layer="home"][data-main-view-page="home"]'));
      const sees = window.__readerSees();
      if (!sees.page) return document.querySelector('[data-command-palette], [data-sheet]') ? 'sheet' : lower();
      if (sees.blank) return 'loading';
      if (sees.rows.length)
        return sees.page === 'main' && app.buf.listRenderOwner === 'board-list' && app.boardListSession._variant === 'fav' ? 'favorites' : 'list';
      return document.querySelector('.main:not([data-stack-layer]) .screenChunk') ? 'article' : 'grid';
    };
    window.__pages = [];
    cancelAnimationFrame(window.__pagesFrame);
    const look = () => {
      const now = shown();
      if (window.__pages.at(-1) !== now) window.__pages.push(now);
      window.__pagesFrame = requestAnimationFrame(look);
    };
    look();
  });
}
const pagesSeen = page => page.evaluate(() => window.__pages.slice());

module.exports = { watchPages, pagesSeen };
