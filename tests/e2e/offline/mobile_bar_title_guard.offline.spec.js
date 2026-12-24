// The App Bar title guard installed by installReplay (tests/e2e/helpers/page_bars.js):
// a title the reader can see that is a raw PTT header row is a hit, on the page
// on top or on a live layer, however briefly it shows. A title that merely holds
// 【】 is not. PTT is the controlled PTT of helpers/phone_ptt.js.
const { test, expect } = require('@playwright/test');
const ptt = require('../helpers/ptt');
const { installBarTitleGuard, barTitleJudged, isRawTitle } = require('../helpers/page_bars');
const { bootPhonePtt, appBar, tapCard, cardWith, quiet } = require('../helpers/phone_ptt');

const BRACKETS = '【討論】請問【板主】徵求中？';
const WORLD = { board: 'Plain', boards: { Plain: { size: 5, pinned: [BRACKETS] } } };

test.use({ viewport: { width: 411, height: 840 } });

const hits = page => page.evaluate(() => window.__barTitleGuard.log);

// The title the bar, or a live layer's heading, shows for one task only: a
// state no later look at the page finds.
const flash = (page, title, { layer = false, hidden = false } = {}) => page.evaluate(async ({ title, layer, hidden }) => {
  const shown = document.createElement('div');
  if (layer) shown.className = 'stackUnderlay';
  if (hidden) shown.style.visibility = 'hidden';
  const line = document.createElement('div');
  line.className = 'mobileAppBarTitle';
  line.textContent = title;
  shown.appendChild(line);
  document.body.appendChild(shown);
  await new Promise(resolve => setTimeout(resolve));
  shown.remove();
}, { title, layer, hidden });

const RAW = [
  '【板主:alice/bob】閒聊 看板《Plain》',
  '【徵求中】',
  '板主:alice/bob..',
  '徵求中',
  '【主功能表】          批踢踢實業坊',
  '【看板列表】',
  '【精華文章】 某某  看板《Plain》'
];
const NOT_RAW = [BRACKETS, '【公告】板規', 'Re: 【板主:alice】請假', '[公告] 板主:換人', '徵求中古相機', '看板列表', 'Plain', '主功能表'];

test.describe('App Bar title guard', () => {
  test('a PTT header row is told from a title that holds brackets', () => {
    expect(RAW.filter(title => !isRawTitle(title))).toEqual([]);
    expect(NOT_RAW.filter(isRawTitle)).toEqual([]);
  });

  test('a board and its article titled with brackets are no hit', async ({ page }) => {
    await bootPhonePtt(page, WORLD);
    await tapCard(page, cardWith(page, BRACKETS));
    await expect.poll(async () => (await appBar(page)).title, { timeout: 10000 }).toBe(BRACKETS);
    await quiet(page);
    expect(await hits(page)).toEqual([]);
  });

  test('a raw title is recorded with when and where it showed, unless the reader cannot see it', async ({ page }) => {
    await installBarTitleGuard(page, { mode: 'off' });
    await bootPhonePtt(page, WORLD);
    await flash(page, '板主:hidden', { hidden: true });
    await flash(page, '板主:alice');
    await flash(page, '【徵求中】', { layer: true });
    expect(await hits(page)).toEqual([
      expect.objectContaining({ title: '板主:alice', where: 'the page on top', msAfterLoad: expect.any(Number),
        page: expect.objectContaining({ bar: 'list', terminalRow0: expect.stringContaining('《Plain》') }) }),
      expect.objectContaining({ title: '【徵求中】', where: 'the live layer under a slide' })
    ]);
    await ptt.applyPrefs(page, { enableEasyReading: false });
    await flash(page, '板主:bob');
    expect(await hits(page)).toHaveLength(2);
  });

  // The default on the phone projects: a hit fails the test.
  test('a raw title on the bar fails the test', async ({ page }) => {
    test.fail();
    await bootPhonePtt(page, WORLD);
    const judged = barTitleJudged(page);
    await flash(page, '板主:alice');
    await judged;
  });
});
