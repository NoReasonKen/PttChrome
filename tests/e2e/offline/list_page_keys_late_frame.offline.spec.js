// A paging key moves the view with the selection however late the browser
// draws the first frame of the scroll (#514), in both kinds of list.
const { test } = require('@playwright/test');
const { LISTS, bootDesktopList, expectPagesDespiteLateFrames } = require('../helpers/late_list_frames');

for (const [name, list] of Object.entries(LISTS)) {
  for (const key of ['PageUp', 'PageDown']) {
    test(`${name}: ${key} shows the page it selects although its frames come late`, async ({ page }) => {
      test.setTimeout(120000);
      await bootDesktopList(page, list);
      await expectPagesDespiteLateFrames(page, key);
    });
  }
}
