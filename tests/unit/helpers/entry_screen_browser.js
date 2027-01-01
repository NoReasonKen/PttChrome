// tests/e2e/helpers/entry_screen.js for a test that runs in the browser, which takes no
// CommonJS module.
import source from '../../e2e/helpers/entry_screen.js?raw';

const module = { exports: {} };
new Function('module', 'exports', 'require', source)(module, module.exports, () => ({}));
export const { createEntryScreen } = module.exports;
