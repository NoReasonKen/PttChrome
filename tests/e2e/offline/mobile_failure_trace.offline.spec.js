// The failure trace (helpers/ptt_trace.js) on the phone: a Back's handoff, whose
// marks the app itself writes only while it records. The rest of the trace is
// tested in harness.offline.spec.js.
const { test, expect } = require('@playwright/test');
const { bootPhonePtt, androidBack, tapCardPart, quiet, MAIN } = require('../helpers/phone_ptt');
const { articleCard, articleBodyText, articlesInView } = require('../usage/article_journeys');
const { traceRecords } = require('../helpers/ptt_trace');

test('the trace has the tap, the keys it sent and each mark of the Back after it', async ({ page }) => {
  await bootPhonePtt(page, { board: 'Large', boards: { Large: { size: 300 } } });
  const id = (await articlesInView(page)).at(-1);
  await tapCardPart(page, articleCard(page, id), '.listCardTitleText');
  await expect(page.locator(MAIN).first()).toContainText(articleBodyText(id));
  await quiet(page);
  await androidBack(page);
  await expect.poll(async () => (await traceRecords(page, 'stack.handoff')).map(r => JSON.parse(r.text).mark)).toContain('end');

  const records = await traceRecords(page);
  expect(records.filter(r => /^trace\./.test(r.tag)), 'a name of the app the trace uses is gone').toEqual([]);
  const at = (tag, text) => records.findIndex(r => r.tag === tag && r.text.includes(text));
  const steps = [at('pointerdown', `"card":"${id}"`), at('sent', 'open-enter'), at('stack.handoff', '"sent"'), at('stack.handoff', '"end"')];
  expect(steps, JSON.stringify(steps)).not.toContain(-1);
  expect(steps).toEqual([...steps].sort((a, b) => a - b));
  expect(records.filter(r => r.tag === 'stack.handoff' && r.text.includes('"end"')), 'each mark once').toHaveLength(1);
});
