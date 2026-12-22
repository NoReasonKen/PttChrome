// The search sheet of the mobile toolbar's Search key (SearchModal in a
// MobileSheet), used the way a reader does.
const { expect } = require('@playwright/test');
const { tapAt } = require('./phone_ptt');

// Open Search and tap its field once the sheet rests on the screen's bottom
// edge. tapAt taps where the field was measured: while the sheet still slides
// up, the tap lands on another part of the page and takes away the focus the
// sheet gives its field on opening, and what is typed next is lost. The slide
// is on the sheet, so the field itself reports no animation.
async function openSearchField(page) {
  await tapAt(page, page.locator('[data-key="__search"]'));
  const sheet = page.locator('.mobileSheet[data-sheet="search"]');
  await expect.poll(() => sheet.evaluate(el => Math.abs(el.getBoundingClientRect().bottom - innerHeight)),
    'the search sheet has slid up').toBeLessThan(0.5);
  const input = sheet.locator('input[name="searchKeyword"]');
  await tapAt(page, input);
  await expect(input, 'the tap leaves the focus in the search field').toBeFocused();
  return input;
}

module.exports = { openSearchField };
