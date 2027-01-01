// The page over easy reading that takes the keys and the typed text now, or
// null: the user query page (#199, user_query.js) or a page of PTT's own
// screen (screen_page.js: an animated board entry screen, #292; an article's
// animation, #300). Each answers ownsInput(), takeKey(e, synthetic) and
// refuseText(text, what). The terminal's input entrances (term_view) and the
// soft keyboard button (App.toggleSoftKeyboard) ask here.
import { PAGE } from './page_stack';

export function inputPage(core) {
  if (!core) return null;
  for (const page of [core.userQuery, ...screenPages(core)]) {
    if (page && page.ownsInput()) return page;
  }
  return null;
}

// The pages of PTT's own screen on the core, one per kind (screen_page.js), and those
// the app holds itself (local_page.js).
// Those that ask them all (term_view, the toolbar, the list session, the
// serialized-operation gate) go through here.
const SCREEN_PAGES = ['boardNotes', 'boardMovie', 'pollResults', 'articleMovie'];

export function screenPages(core) {
  return core ? SCREEN_PAGES.map((name) => core[name]).filter(Boolean) : [];
}

// Whether a page of PTT's own screen holds what is under it now: term_view
// draws none of PTT's frames, and the list does not take them for its own.
export function screenPageHolding(core) {
  return screenPages(core).some((p) => p.holding);
}

// Whether what PTT shows now is a page's that lies over a list, its pager
// included: easy reading must not take it for an article (article easy reading
// stays on after the first article, over the list too). Each page says what it
// lies over (`over`); one over an article ('article') leaves the article easy
// reading's.
export function listScreenPageHolding(core) {
  return screenPages(core).some((p) => p.holding && p.over !== 'article');
}

// The page the app holds itself (local_page.js, #546) that is the page shown
// now, or null: its controller, whose localPage() describes it as a page of the
// stack (page_stack.js).
export function shownLocalPage(core) {
  return screenPages(core).find((p) => p.localPage?.()) || null;
}

// The page the app holds itself that PTT is asked for from the list shown, while
// the reader can still leave the open of it, or null.
export function askedLocalPage(core) {
  return screenPages(core).find((p) => p.asking && !p.asking.abandoned) || null;
}

// Whether such a page, or the live layer of one a Back shows, lies over the list PTT
// presents: the reader sees nothing of that list yet.
export function underLocalPage(core) {
  return !!shownLocalPage(core) || core?.navigationStack?.handoff?.target === PAGE.LOCAL;
}

// Whether PTT's screens are such a page's: it is shown, or the list under it is still
// held for it. Whatever PTT shows then, its main menu or a board list too, is no page
// the reader is on.
export function localPageHolding(core) {
  return underLocalPage(core) || screenPages(core).some((p) => p.localPage && p.holding);
}

// The element of the page shown over easy reading: the terminal's, or that of
// a page the app holds itself, over it. What slides, scrolls and takes the
// reader's finger is this one.
export function shownSurface(core) {
  return shownLocalPage(core)?.element || core.view.mainDisplay;
}
