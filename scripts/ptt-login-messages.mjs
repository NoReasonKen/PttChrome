// The login messages PTT's login daemon can draw: every `#define *_MSG` of upstream pttbbs
// daemon/logind/logind.c, compared with the copy in tests/unit/fixtures/ptt_login_messages.json.
// Run by the "login-messages" job of .github/workflows/ptt-src-screens.yml. No compiler, no npm.
//
//   node scripts/ptt-login-messages.mjs <pttbbs dir> [copy]           compare
//   node scripts/ptt-login-messages.mjs --write <pttbbs dir> [copy]   rewrite the copy
//
// Compare exits 0 whether or not there is a difference; an error (no file, no message) exits 1.
// With GITHUB_OUTPUT set it also writes the outputs `changed`, `hash` and `report` (Markdown).
//
// How a text is read (both files are Big5 and decoded before parsing):
// - string literals and references to macros of logind.c or include/common.h are joined;
// - ANSI_* macros are dropped;
// - a macro defined more than once (#if/#else; the condition is not evaluated) shows every
//   distinct text as {first|second}, e.g. {，或以 guest 參觀|} for MSG_GUEST;
// - a macro neither file defines (site configuration such as GUEST_URL) stays as {NAME}.
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const LOGIND = "daemon/logind/logind.c";
const COMMON = "include/common.h";

const STRING = String.raw`"(?:\\.|[^"\\\n])*"`;
const ESCAPES = { n: "\n", r: "\r", t: "\t", '"': '"', "\\": "\\" };

const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// name -> the value tokens of each of its definitions, in source order.
function parseDefines(buffer) {
  const code = new TextDecoder("big5")
    .decode(buffer)
    .replace(/\\\r?\n/g, "")
    .replace(new RegExp(String.raw`(${STRING}|'(?:\\.|[^'\\\n])*')|\/\*[\s\S]*?\*\/|\/\/[^\n]*`, "g"), (m, literal) =>
      literal || " ",
    );
  const defines = new Map();
  const token = new RegExp(String.raw`${STRING}|[A-Za-z_]\w*(?:\([^()"]*\))?|\S`, "g");
  for (const [, name, value] of code.matchAll(/^[ \t]*#[ \t]*define[ \t]+(\w+)(?![\w(])(.*)$/gm)) {
    if (!defines.has(name)) defines.set(name, []);
    defines.get(name).push(value.match(token) || []);
  }
  return defines;
}

function expand(name, lookup, seen) {
  const texts = lookup(name).map((tokens) =>
    tokens
      .map((t) => {
        if (t.startsWith('"')) return t.slice(1, -1).replace(/\\(.)/g, (m, c) => ESCAPES[c] ?? m);
        if (t.startsWith("ANSI_")) return "";
        if (lookup(t) && !seen.has(t)) return expand(t, lookup, new Set([...seen, t]));
        return `{${t}}`;
      })
      .join(""),
  );
  const distinct = [...new Set(texts)];
  return distinct.length > 1 ? `{${distinct.join("|")}}` : distinct[0];
}

const sorted = (messages) =>
  Object.fromEntries(Object.keys(messages).sort(byName).map((name) => [name, messages[name]]));

// logind, common: the two files' bytes. Returns { NAME_MSG: text }, sorted by name.
export function parseLoginMessages({ logind, common }) {
  const local = parseDefines(logind);
  const shared = parseDefines(common);
  const lookup = (name) => local.get(name) || shared.get(name);
  const names = [...local.keys()].filter((name) => name.endsWith("_MSG"));
  if (!names.length) throw new Error(`no *_MSG definition found in ${LOGIND}`);
  return sorted(Object.fromEntries(names.map((name) => [name, expand(name, lookup, new Set([name]))])));
}

export function renderCopy(messages) {
  return `${JSON.stringify(sorted(messages), null, 2)}\n`;
}

// A fenced block the text cannot close; JSON keeps line breaks and trailing spaces visible.
function block(label, text) {
  const line = JSON.stringify(text);
  const longest = Math.max(0, ...(line.match(/`+/g) || []).map((m) => m.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return [label, fence, line, fence];
}

// Both are { NAME: text }. Returns { changed, hash (of upstream), report (Markdown, "" if unchanged) }.
export function compareLoginMessages({ upstream, committed }) {
  const lines = [];
  for (const name of [...new Set([...Object.keys(upstream), ...Object.keys(committed)])].sort(byName)) {
    const before = committed[name];
    const after = upstream[name];
    if (before === after) continue;
    const kind = before === undefined ? "新增" : after === undefined ? "移除" : "修改";
    lines.push(`### ${kind} \`${name}\``);
    if (before !== undefined) lines.push(...block("舊：", before));
    if (after !== undefined) lines.push(...block("新：", after));
    lines.push("");
  }
  return {
    changed: lines.length > 0,
    hash: createHash("sha256").update(renderCopy(upstream)).digest("hex").slice(0, 16),
    report: lines.join("\n").trimEnd(),
  };
}

function main(argv, env) {
  const write = argv.includes("--write");
  const [dir, copy = fileURLToPath(new URL("../tests/unit/fixtures/ptt_login_messages.json", import.meta.url))] =
    argv.filter((a) => a !== "--write");
  if (!dir) throw new Error("usage: ptt-login-messages.mjs [--write] <pttbbs dir> [copy]");
  const upstream = parseLoginMessages({
    logind: fs.readFileSync(path.join(dir, LOGIND)),
    common: fs.readFileSync(path.join(dir, COMMON)),
  });
  if (write) {
    fs.writeFileSync(copy, renderCopy(upstream));
    console.log(`wrote ${Object.keys(upstream).length} login messages`);
    return;
  }
  const result = compareLoginMessages({ upstream, committed: JSON.parse(fs.readFileSync(copy, "utf8")) });
  console.log(
    result.changed
      ? `login messages changed (hash ${result.hash}):\n\n${result.report}`
      : `login messages unchanged (${Object.keys(upstream).length} messages, hash ${result.hash})`,
  );
  if (env.GITHUB_OUTPUT) {
    const delimiter = `REPORT_${randomUUID()}`;
    fs.appendFileSync(
      env.GITHUB_OUTPUT,
      `changed=${result.changed}\nhash=${result.hash}\nreport<<${delimiter}\n${result.report}\n${delimiter}\n`,
    );
  }
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) main(process.argv.slice(2), process.env);
