// tests/e2e/helpers/poll_pager.js for a test that runs in the browser, which takes no
// CommonJS module: the files' own text, each run as one.
import pollPager from '../../e2e/helpers/poll_pager.js?raw';
import pmoreSim from '../../e2e/helpers/pmore_sim.js?raw';

function run(text, require) {
  const module = { exports: {} };
  new Function('module', 'exports', 'require', text)(module, module.exports, require);
  return module.exports;
}

export const { createPollPager, pollReport } = run(pollPager, () => run(pmoreSim));
