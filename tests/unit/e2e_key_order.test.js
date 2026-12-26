// A guard against a fake PTT that answers keys out of order. A test that wants
// PTT late replaces `window.__stubWSSent`; one that sends only some keys later
// lets the others overtake them, which PTT, reading its keys in order, never
// does (#581). The shared helpers of helpers/stack_routes.js keep the order.
//
// A static scan, like e2e_swipe_count.test.js. It reads each function assigned
// to `__stubWSSent` and flags one that hands a key on at once in one place and
// later in another: in a setTimeout, as a stored `() => send(key)`, or in a
// list that is sent on afterwards. A function that only records or drops keys,
// answers one itself, or delays every key alike is fine.
//
// It does not see a function defined elsewhere and assigned by name, or a key
// handed to another function that delays it.
import fs from "fs";
import path from "path";
import { E2E_DIR } from "../../scripts/e2e-project-files.mjs";

const files = ["offline", "usage", "helpers"].flatMap((dir) =>
  fs.readdirSync(path.join(E2E_DIR, dir)).filter((f) => f.endsWith(".js")).map((f) => `${dir}/${f}`));

// These hold the keys behind the first one held, too: read there, not here.
const KEEPS_ORDER = "helpers/stack_routes.js";
const ADVICE = `sends one key later while others go straight on, which PTT never does: use holdBackReply, holdLeaves or holdSends of ${KEEPS_ORDER}`;

const CLOSES = { "(": ")", "[": "]", "{": "}" };
const escaped = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The end of the expression at `start`: its first `;`, `,` or closing bracket
// outside any bracket, or a line end after a function's body.
function expressionEnd(src, start) {
  const open = [];
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (CLOSES[c]) open.push(CLOSES[c]);
    else if (c === open.at(-1)) {
      open.pop();
    } else if (!open.length && /[;,)\]}]/.test(c)) return i;
    else if (!open.length && c === "\n" && src.slice(start, i).trimEnd().endsWith("}")) return i;
  }
  return src.length;
}

// `src` without its calls to `callee`, and those calls.
function takeCalls(src, callee) {
  const taken = [];
  let rest = "";
  let from = 0;
  for (const call of src.matchAll(callee)) {
    if (call.index < from) continue;
    const args = call.index + call[0].length;
    const end = expressionEnd(src.slice(0, args) + src.slice(args).replace(/,/g, " "), args);
    rest += src.slice(from, call.index);
    taken.push({ name: call[1], args: src.slice(args, end) });
    from = end + 1;
  }
  return { rest: rest + src.slice(from), taken };
}

// Comments and what strings say, blanked: their words and brackets are not code.
const TEXT = /\/\/.*|\/\*[^]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g;
const codeOf = (source) => source.replace(TEXT, (text) => text.replace(/[^\n]/g, " "));

// The lines (1-based) of the functions that send some keys later than others.
function overtakes(source) {
  const src = codeOf(source);
  // The names the replaced function goes by.
  const names = [...src.matchAll(/([\w$]+)\s*=\s*window\.__stubWSSent\b(?!\s*=)/g)].map((m) => m[1]);
  if (!names.length) return [];
  const send = `(?:${[...new Set(names)].map(escaped).join("|")})`;
  const sends = new RegExp(`(?<![\\w$])${send}(?:\\?\\.)?\\(`);
  const out = [];
  for (const assigned of src.matchAll(/__stubWSSent\s*=\s*(?=(?:\([^)]*\)|[\w$]+)\s*=>|function\b)/g)) {
    const start = assigned.index + assigned[0].length;
    const body = src.slice(start, expressionEnd(src, start));
    const timers = takeCalls(body, /()\bsetTimeout\(/g);
    const pushes = takeCalls(timers.rest, /([\w$]+)\.push\(/g);
    // A list whose keys are sent on somewhere in the file.
    const sentOn = (list) => new RegExp(
      `(?<![\\w$])${escaped(list)}\\b(?:\\.splice\\([^)]*\\))?\\.forEach\\(\\s*(?:(\\w+)\\s*=>\\s*)?${send}\\b|` +
      `(?<![\\w$])${send}\\(\\s*(?:window\\.)?${escaped(list)}\\b`).test(src);
    const later = timers.taken.some((c) => sends.test(c.args)) ||
      pushes.taken.some((c) => sends.test(c.args) || sentOn(c.name));
    if (later && sends.test(pushes.rest)) out.push(src.slice(0, assigned.index).split("\n").length);
  }
  return out;
}

const install = (fn) => `const send = window.__stubWSSent;\nwindow.__stubWSSent = ${fn};`;

describe("a test that makes PTT late keeps the order of its keys", () => {
  test("the scan reads the specs and helpers that replace it", () => {
    const replacing = files.filter((f) => /__stubWSSent\s*=/.test(fs.readFileSync(path.join(E2E_DIR, f), "utf8")));
    expect(replacing.length).toBeGreaterThan(50);
    expect(replacing).toContain("offline/mobile_stack_article_list.offline.spec.js");
    expect(replacing).toContain(KEEPS_ORDER);
  });

  test.each([
    ["a timer for one key", "data => {\n  if (data.indexOf('\\x1b[D') < 0) return send(data);\n  setTimeout(() => send(data), 700);\n}"],
    ["a timer in one branch", "bytes => bytes.includes('\\x1b[D') ? setTimeout(() => send(bytes), delay) : send(bytes)"],
    ["a stored call", "data => {\n  if (!match.test(data)) return send(data);\n  window.__held.push(() => send(data));\n}"],
    ["a list sent on by a loop", "data => {\n  if (released) return send(data);\n  held.push(data);\n};\nconst go = () => held.forEach(data => send(data))"],
    ["a list sent on by name", "function (data) {\n  if (released) send(data);\n  else held.push(data);\n}\nwindow.go = () => held.splice(0).forEach(send)"],
    ["a list sent on one by one", "data => (data === 'Q' ? held.push(data) : send(data));\nwindow.go = () => { while (held.length) send(held.shift()); }"],
  ])("flags %s", (_, fn) => {
    expect(overtakes(install(fn))).toEqual([2]);
  });

  test.each([
    ["records and sends", "data => {\n  window.__sent.push(data);\n  return send(data);\n}"],
    ["drops a key", "data => { if (data.indexOf('\\x1b[D') < 0) send(data); }"],
    ["records a key it drops", "data => (data === 'Q' ? window.__keys.push(data) : send(data))"],
    ["delays every key", "data => setTimeout(() => send(data), 100)"],
    ["holds every key", "data => { held.push(data); };\nwindow.go = () => held.splice(0).forEach(send)"],
    ["answers a key itself", "data => {\n  if (data !== 'h') return send(data);\n  setTimeout(() => window.__app.onData(screen), 300);\n}"],
    ["names a key with a bracket", "data => {\n  if (data === '\\x1b[6~') return;\n  send(data);\n};\nsetTimeout(() => send(''), 700)"],
    ["is described in a comment", "data => {\n  // not setTimeout(() => send(data), 700)\n  send(data);\n}"],
  ])("accepts one that %s", (_, fn) => {
    expect(overtakes(install(fn))).toEqual([]);
  });

  test("no spec or helper lets a key overtake another", () => {
    const offenders = files.filter((f) => f !== KEEPS_ORDER)
      .flatMap((f) => overtakes(fs.readFileSync(path.join(E2E_DIR, f), "utf8")).map((line) => `${f}:${line} ${ADVICE}`));
    expect(offenders).toEqual([]);
  });
});
