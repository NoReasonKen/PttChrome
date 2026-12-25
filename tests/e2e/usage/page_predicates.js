// What the usage journeys wait for in the page, as real functions.
//
// `watchFor(page, name, predicate, { arg })` (helpers/phone_ptt.js) runs a
// predicate in the page, one animation frame at a time. A predicate sees
// only the page's globals (`window.__readerSees`, `window.__homeSees`,
// `document`, ...) and its one argument, which travels as data: never a
// closure over a Node variable, never a value spliced into source text.
// tests/unit/e2e_no_code_from_strings.test.js keeps it that way.

// The reader sees a list (easy-reading cards, not a blank page)
// with a row that contains `text`.
const readerHasRow = text => {
  const s = window.__readerSees();
  return !s.blank && s.rows.length > 0 && s.rows.some(r => r.includes(text));
};

// ... whose first row is exactly `row`.
const readerTopRowIs = row => {
  const s = window.__readerSees();
  return !s.blank && s.rows.length > 0 && s.rows[0] === row;
};

// ... with a row matching the regular expression whose source is `pattern`.
const readerHasRowMatching = pattern => {
  const s = window.__readerSees();
  const re = new RegExp(pattern);
  return !s.blank && s.rows.some(r => re.test(r));
};

// The home dashboard on top shows `board` as its first board button.
const homeTopBoardIs = board => {
  const h = window.__homeSees();
  return !!h && h.boards.length > 0 && h.boards[0] === board;
};

// The page a Back revealed shows at the point `at`.
const layerAt = at => !!document.elementFromPoint(at.x, at.y)?.closest('[data-stack-layer]');

// The page on top shows `text` (an article's body).
const pageShows = text => window.__pageSees().includes(text);

// The page on top does not show `text`: blank, or another page or screen.
const pageLacks = text => !window.__pageSees().includes(text);

// The connection alert is on screen.
const alertShown = () => {
  const alert = document.querySelector('#reactAlert .PageTopAlert');
  return !!alert && alert.getClientRects().length > 0;
};

// The list's status hint is on screen with some text.
const hintShown = () => {
  const h = document.querySelector('.ListHint');
  return !!h && h.isConnected && h.style.opacity !== '0' && h.style.display !== 'none' && h.textContent.trim().length > 0;
};

// ... and its text holds `text`.
const hintSays = text => {
  const h = document.querySelector('.ListHint');
  return !!h && h.isConnected && h.style.opacity !== '0' && h.style.display !== 'none' && h.textContent.includes(text);
};

// PTT's poll question is on top as a prompt with each of its choices
// (`labels`) as a visible button.
const choicesShown = labels => {
  if (window.__readerSees().blank) return false;
  const shown = label => [...document.querySelectorAll('button, [role="button"], [data-key]')]
    .some(b => b.textContent.includes(label) && b.getClientRects().length > 0);
  return labels.every(shown);
};

module.exports = { readerHasRow, readerTopRowIs, readerHasRowMatching, homeTopBoardIs, layerAt, pageShows, pageLacks, alertShown, hintShown, hintSays, choicesShown };
