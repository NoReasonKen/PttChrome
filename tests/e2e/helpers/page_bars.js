// Every state of the page's bars over a stretch of a test, not one look at
// its end: the App Bar's title and subtitle, and the toolbar's six slots, as
// the reader could see them (MutationObserver: one entry per change of the
// DOM). A page kept on screen while the app drives PTT elsewhere keeps its
// bars (docs/mobile.md, "The page's bars during a run").
const { expect } = require('@playwright/test');

// Starts recording, or starts over. The first entry is what shows now:
// { title, subtitle, slots: [key, or null for an empty slot], off: [greyed keys] }.
// The toolbar is unmounted while a sheet's text field has the keyboard: start
// before the sheet opens; the moments without both bars are no states.
async function recordBars(page) {
  await page.evaluate(() => {
    window.__bars?.observer.disconnect();
    const read = () => {
      const bar = document.getElementById('mobileAppBar');
      const slots = [...document.querySelectorAll('#mobileToolbar .mobileToolbarBar > *')];
      if (!bar || !slots.length) return null;
      return {
        title: bar.querySelector('.mobileAppBarTitle')?.textContent.trim() || '',
        subtitle: bar.querySelector('.mobileAppBarSubtitle')?.textContent.trim() || '',
        slots: slots.map(el => el.getAttribute('data-key')),
        off: slots.filter(el => el.disabled || el.getAttribute('aria-disabled') === 'true').map(el => el.getAttribute('data-key'))
      };
    };
    const first = read();
    if (!first) throw new Error('recordBars: the page shows no bars');
    const states = [first];
    const observer = new MutationObserver(() => {
      const now = read();
      if (now && JSON.stringify(now) !== JSON.stringify(states[states.length - 1])) states.push(now);
    });
    observer.observe(document.body, {
      subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-key', 'disabled', 'aria-disabled']
    });
    window.__bars = { states, observer };
  });
}

const barStates = page => page.evaluate(() => window.__bars.states);

const name = s => [s.title, s.subtitle].filter(Boolean).join(' / ');
const changes = list => list.filter((v, i) => i === 0 || v !== list[i - 1]);

// The bars stayed the shown page's from the recording's start: its title and
// subtitle, and each entry in its slot. An entry may be greyed meanwhile.
async function expectBarsKept(page, what) {
  const states = await barStates(page);
  expect(changes(states.map(name)), `the App Bar's titles, ${what}`).toEqual([name(states[0])]);
  expect(changes(states.map(s => s.slots.join(' '))), `the toolbar's entries, ${what}`).toEqual([states[0].slots.join(' ')]);
  return states;
}

// The jump opened another page: the page left keeps its title until that page's.
async function expectBarsPassTo(page, title, what) {
  const states = await barStates(page);
  const names = changes(states.map(s => s.title));
  expect(names, `the App Bar's titles, ${what}`).toEqual([states[0].title, expect.stringContaining(title)]);
  return states;
}

module.exports = { recordBars, barStates, expectBarsKept, expectBarsPassTo };
