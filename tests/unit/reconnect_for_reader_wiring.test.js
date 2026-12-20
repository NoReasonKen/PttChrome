// Only reader input reconnects after the connection alert was closed (#469).
// App.reconnectForReader is called from the reader's input entries; a machine
// send path calling it would bring the alert back by itself, which is the bug
// again. Static scan, in the style of tests/unit/user_key_send_wiring.test.js.
import fs from "node:fs";
import path from "node:path";

const SRC = path.join(process.cwd(), "src");

function readAll(dir = SRC) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return readAll(file);
    if (!/\.(js|jsx)$/.test(entry.name)) return [];
    return [[path.relative(SRC, file).split(path.sep).join("/"), fs.readFileSync(file, "utf8")]];
  });
}

const callers = () =>
  readAll()
    .filter(([, text]) => /reconnectForReader\s*(\?\.)?\(/.test(text))
    .map(([file]) => file)
    .sort();

test("only the reader's input entries call reconnectForReader", () => {
  // pttchrome.jsx: the terminal taps (onMouse_click, the menu cards, a box's
  // dismiss) and the function-key buttons. term_view.js: the keyboard's sends
  // and text for PTT. stack_handoff.js: every action and key made on the page
  // kept over a disconnect. screen_refresh.js: pull-to-refresh, F5 and the
  // refresh buttons.
  expect(callers()).toEqual([
    "js/pttchrome.jsx",
    "js/screen_refresh.js",
    "js/stack_handoff.js",
    "js/term_view.js",
  ]);
});

test("no machine send path calls it", () => {
  const machine = [
    "js/easy_reading.js",
    "js/command_queue.js",
    "js/page_route.js",
    "js/auto_login.js",
    "js/help_menu.js",
    "js/reconnect_resume.js",
    "js/list_session.js",
    "js/board_list_session.js",
    "js/aid_navigation.js",
    "js/home_dashboard.js",
  ];
  const files = new Map(readAll());
  for (const file of machine) {
    expect(files.has(file), file).toBe(true);
    expect(files.get(file), file).not.toMatch(/reconnectForReader/);
  }
});
