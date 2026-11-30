'use strict';

// Key premises the offline specs rely on, in one place.
//
// A spec that needs "a key that does nothing in easy reading" breaks silently
// when a feature gives that key a role: only the PR's CI used to notice.
// tests/unit/e2e_key_premises.test.js checks every value here against the real
// key handling (list_session.js, easy_reading.js), so the unit suite goes red
// locally the moment a premise stops holding. Change a value here, never a
// copy of it inside a spec.

// Playwright key names the easy-reading article list refuses: nothing is sent
// and the reader is told (list_session.js _classifyKey 'unsupported').
const LIST_REFUSED_KEYS = ['z', 'Alt+t', 'c'];

// A single printable character an open easy-reading article hands to PTT
// natively (easy_reading.js articleLeftoverKey 'native'), when the writing page
// declines it: y opens the writing page for a reply (#208), so a spec that
// needs the native route (the mirror of PTT's own prompt) first makes
// core.openCompose return false, then presses this key.
const ARTICLE_NATIVE_KEY = 'y';

module.exports = { LIST_REFUSED_KEYS, ARTICLE_NATIVE_KEY };
