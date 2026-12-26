// scripts/debug-screens.mjs（`yarn debug:screens`）：把 debug 錄製檔解回畫面／時間軸。
//
// 為什麼要守：這是分析使用者回報的主要工具，它錯了會**看起來像 PTT 送了那些東西**
// （2026-09-24 臨時手寫的迷你 VT 把 `351661` 解成 `2026661`、多出 `116;18H…` 殘渣）。
// 所以兩件事一定要成立：
//   1. 錄製檔格式跟 recorder 同源 —— 測試素材一律由 app 自己的 serializeRecording
//      產生，recorder 改格式時這裡會紅，而不是工具默默解出空畫面。
//   2. 畫面走 app 自己的 TermBuf/AnsiParser（Big5 → Unicode 與 getRowText 同一條路）。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { serializeRecording } from "../../src/js/debug_recorder_logic";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildMismatch,
  decodeRecording,
  escapeBytes,
  formatScreen,
  formatSummary,
  formatTimeline,
  parseArgs,
  replayScreens,
} from "../../scripts/debug-screens.mjs";
import { loadBig5Tables } from "./helpers/load_big5_tables";

loadBig5Tables();

// Unicode → Big5 位元組（latin1 字串），用 app 那份轉碼表。
function big5(str) {
  let out = "";
  for (const ch of str) {
    const c = ch.charCodeAt(0);
    if (c < 0x80) out += ch;
    else
      out +=
        String.fromCharCode(globalThis.lib.u2bArray[2 * c]) +
        String.fromCharCode(globalThis.lib.u2bArray[2 * c + 1]);
  }
  return out;
}

function recording(events, rows = 28) {
  return JSON.parse(serializeRecording({ events, rows, meta: { build: "test" } }));
}

const deps = { TermBuf, AnsiParser };

describe("decodeRecording", () => {
  test("列數取自 cassette.rows（28 列終端機），--rows 可覆寫", () => {
    const rec = recording([{ t: 0, dir: "recv", data: "x" }], 28);
    expect(decodeRecording(rec).rows).toBe(28);
    expect(decodeRecording(rec, { rows: 30 }).rows).toBe(30);
  });

  test("recv/send 解回原始位元組（一字元一位元組）", () => {
    const bytes = "\x1b[2J" + big5("看板");
    const rec = decodeRecording(recording([{ t: 5, dir: "recv", data: bytes }]));
    expect(rec.events[0].bytes).toBe(bytes);
  });
});

describe("replayScreens（真 TermBuf/AnsiParser）", () => {
  test("在指定時間點拍畫面：只餵到 t ≤ 該時間點的 recv，中文與游標正確", () => {
    const rec = decodeRecording(
      recording([
        { t: 10, dir: "recv", data: "\x1b[2J\x1b[1;1H" + big5("第一幀") },
        { t: 20, dir: "send", data: "v" },
        {
          t: 30,
          dir: "recv",
          data: "\x1b[2J\x1b[4;1H" + big5(">351746 ~   9/23 w790818      □ [死神] 聲優") + "\x1b[4;1H",
        },
      ])
    );
    const [a, b] = replayScreens(rec, [15, 30], deps);
    expect(a.rows[0].trimEnd()).toBe("第一幀");
    expect(a.lastRecvT).toBe(10);
    expect(b.lastRecvT).toBe(30);
    expect(b.rows[0].trim()).toBe("");
    expect(b.rows[3]).toContain("351746");
    expect(b.rows[3]).toContain("[死神] 聲優");
    expect(b.curY).toBe(3);
    expect(b.curX).toBe(0);
    expect(b.rows).toHaveLength(28);
  });

  test("時間點比所有事件都晚 ⇒ 拍的是最後的畫面；傳入順序不影響", () => {
    const rec = decodeRecording(
      recording([
        { t: 10, dir: "recv", data: "A" },
        { t: 20, dir: "recv", data: "B" },
      ])
    );
    const shots = replayScreens(rec, [99, 10], deps);
    expect(shots.map((s) => s.at)).toEqual([10, 99]);
    expect(shots[0].rows[0].trimEnd()).toBe("A");
    expect(shots[1].rows[0].trimEnd()).toBe("AB");
  });

  test("formatScreen 標出游標列與時間", () => {
    const rec = decodeRecording(recording([{ t: 1, dir: "recv", data: "\x1b[2;1Hhi" }]));
    const text = formatScreen(replayScreens(rec, [1], deps)[0]);
    expect(text).toContain("t=1");
    expect(text).toMatch(/^ 1>\|hi/m);
  });
});

describe("時間軸", () => {
  test("send 解成可讀字串、log 附 info、連續 recv 摺成一行", () => {
    const rec = decodeRecording(
      recording([
        { t: 1, dir: "recv", data: "aa" },
        { t: 2, dir: "recv", data: "bbb" },
        { t: 3, dir: "send", data: "351746\r\f" },
        { t: 4, dir: "log", tag: "queue.done", info: { kind: "x" } },
      ])
    );
    const out = formatTimeline(rec);
    expect(out).toContain("recv ×2（5 bytes）");
    expect(out).toContain("send 351746\\r\\f");
    expect(out).toContain('log  queue.done {"kind":"x"}');
  });

  test("--from/--to 只留該區間", () => {
    const rec = decodeRecording(
      recording([
        { t: 1, dir: "send", data: "a" },
        { t: 50, dir: "send", data: "b" },
        { t: 99, dir: "send", data: "c" },
      ])
    );
    const out = formatTimeline(rec, { from: 10, to: 60 });
    expect(out).toContain("send b");
    expect(out).not.toContain("send a");
    expect(out).not.toContain("send c");
  });

  test("escapeBytes：控制字元具名、高位元組 \\xNN", () => {
    expect(escapeBytes("\x1b[6~")).toBe("\\e[6~");
    expect(escapeBytes("\x15\x7f")).toBe("^U\\x7f");
    expect(escapeBytes("\xa4\xa4")).toBe("\\xa4\\xa4");
  });
});

describe("parseArgs", () => {
  test("檔名＋時間點＋選項", () => {
    expect(parseArgs(["f.json", "13417", "--rows", "30", "13891"])).toEqual({
      file: "f.json",
      times: [13417, 13891],
      rows: 30,
      from: null,
      to: null,
      expect: null,
    });
  });

  test("--summary asks for the overview", () => {
    expect(parseArgs(["f.json", "--summary"]).summary).toBe(true);
  });

  test("--expect names the build the capture should come from", () => {
    expect(parseArgs(["f.json", "--expect", "claude/topic"]).expect).toBe("claude/topic");
  });

  test("看不懂的參數直接報錯（不可默默忽略成空結果）", () => {
    expect(() => parseArgs(["f.json", "abc"])).toThrow();
  });
});

describe("formatSummary", () => {
  const summary = (events, opts) => formatSummary(decodeRecording(recording(events)), opts);
  const send = (t, data) => ({ t, dir: "send", data });
  const recv = (t, data = "xx") => ({ t, dir: "recv", data });
  const log = (t, tag, info) => ({ t, dir: "log", tag, info });
  const touch = (t, type, x, y, n = type === "touchstart" ? 1 : 0) => log(t, "touch", { type, n, x, y });
  const linesWith = (out, text) => out.split("\n").filter((line) => line.includes(text));

  test("consecutive scroll and move events collapse into one line with span and count", () => {
    const out = summary([
      log(100, "list.scroll", { top: 0 }),
      log(116, "touch", { type: "touchmove", n: 1, x: 1, y: 1 }),
      log(120, "queue.done", { kind: "x" }),
      log(132, "main.scroll", { top: 40 }),
      send(200, "a"),
      log(300, "list.scroll", { top: 80 }),
    ]);
    expect(linesWith(out, "scroll/move")).toEqual([
      expect.stringMatching(/100-132 +scroll\/move ×3/),
      expect.stringMatching(/300 +scroll\/move ×1/),
    ]);
    expect(out).not.toContain("list.scroll");
    expect(out).toContain("omitted diagnostics: queue ×1");
  });

  test("one line per contact: tap, long press, swipe, with what was hit", () => {
    const out = summary([
      touch(10, "touchstart", 100, 100),
      touch(90, "touchend", 101, 101),
      log(95, "toolbar.input", { type: "click", key: "reply", disabled: false }),
      log(96, "listTap", { outcome: "card" }),
      touch(1000, "touchstart", 100, 100),
      touch(1700, "touchend", 100, 100),
      touch(3000, "touchstart", 300, 100),
      touch(3150, "touchend", 100, 110),
      log(5000, "backGuard.sent"),
    ]);
    expect(linesWith(out, "tap")).toEqual([expect.stringMatching(/10 +tap \(100,100\) toolbar:reply list:card/)]);
    expect(out).toMatch(/1000 +long press 700ms/);
    expect(out).toMatch(/3000 +swipe left 200px 150ms/);
    expect(out).toMatch(/5000 +Back/);
    expect(out).not.toContain("omitted");
  });

  // The button a tap removed gets no touchend in the recording.
  test("a contact whose end was not recorded does not swallow the next one", () => {
    const click = { type: "click", key: "search" };
    const out = summary([
      touch(10, "touchstart", 40, 800),
      log(30, "toolbar.input", click),
      log(31, "toolbar.input", click),
      touch(1000, "touchstart", 130, 340),
      touch(1050, "touchend", 130, 340),
    ]);
    expect(out).toMatch(/10 +touch \(40,800\), no end recorded toolbar:search\n/);
    expect(out).toMatch(/1000 +tap \(130,340\)$/);
  });

  test("measures the wait for the first and the last data of each send or burst", () => {
    const out = summary([
      send(100, "a"),
      send(110, "b"),
      recv(350),
      recv(500),
      send(1000, "c"),
      recv(1050),
    ]);
    expect(out).toMatch(/100 +send a b -> first 250ms, last 400ms \(recv ×2, 4 bytes\)/);
    expect(out).toMatch(/1000 +send c -> first 50ms, last 50ms/);
    expect(out).toContain("first data: n=2 median 150ms longest 250ms");
    expect(out).toContain("last data: median 225ms longest 400ms");
    expect(out).toContain("longest waits: 250ms @100, 50ms @1000");
  });

  test("data after a pause, or before any send, is shown as unsolicited", () => {
    const out = summary([recv(5), send(100, "a"), recv(150), recv(5000, "xyz")]);
    expect(out).toMatch(/ 5 +data without a send ×1 \(2 bytes\)/);
    expect(out).toMatch(/100 +send a -> first 50ms, last 50ms \(recv ×1/);
    expect(out).toMatch(/5000 +data without a send ×1 \(3 bytes\)/);
  });

  test("a send PTT did not answer says so and is not counted as a wait", () => {
    const out = summary([send(100, "a"), send(3100, "b"), recv(3200), send(4000, "c")]);
    expect(out).toMatch(/100 +send a -> no data for 3000ms, then the next send/);
    expect(out).toMatch(/4000 +send c -> no data before the recording ends/);
    expect(out).toContain("first data: n=1 median 100ms longest 100ms");
    expect(out).toContain("unanswered sends: 2 @100, @4000");
  });

  test("failures, hints and bug events are each shown in full", () => {
    const detail = "d".repeat(300);
    const out = summary([
      log(1, "bug", { source: "s", reason: detail }),
      log(2, "error", { kind: "uncaught", message: detail }),
      log(3, "queue.fail", { kind: "prefetch-up" }),
      log(4, "queue.fail", { kind: "prefetch-up" }),
      log(5, "stack.action", { outcome: "dropped", reason: "moved" }),
      log(6, "toolbar.refresh", { outcome: "unsupported" }),
      log(7, "listSession.noAnchor", {}),
    ]);
    expect(linesWith(out, detail)).toHaveLength(2);
    expect(linesWith(out, "queue.fail")).toHaveLength(2);
    expect(out).toContain('stack.action {"outcome":"dropped","reason":"moved"}');
    expect(out).toContain('toolbar.refresh {"outcome":"unsupported"}');
    expect(out).toContain("listSession.noAnchor");
  });

  test("an unknown event kind is shown, not dropped", () => {
    const out = summary([
      log(1, "queue.somethingNew", { a: 1 }),
      log(2, "brandNew.event", { text: "y".repeat(300) }),
      { t: 3, dir: "log", tag: "plain" },
    ]);
    expect(out).toContain('queue.somethingNew {"a":1}');
    expect(linesWith(out, "brandNew.event")[0].length).toBeLessThan(160);
    expect(out).toContain("plain");
  });

  test("--from/--to narrow the lines and the waits, keeping each send's answer", () => {
    const out = summary(
      [send(100, "a"), recv(400), send(1000, "b"), recv(1020), log(2000, "bug", { source: "late" })],
      { from: 900, to: 1010 }
    );
    expect(out).toMatch(/1000 +send b -> first 20ms/);
    expect(out).not.toContain("send a");
    expect(out).not.toContain("without a send");
    expect(out).not.toContain("late");
    expect(out).toContain("first data: n=1 median 20ms");
  });
});

// A device capture from another build than the one under test sends the
// analysis after a bug that build does not have.
describe("buildMismatch", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "debug-screens-build-"));
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo })
      .toString().trim();
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "older");
  const older = git("rev-parse", "--short", "HEAD");
  git("commit", "-q", "--allow-empty", "-m", "tested");
  const tested = git("rev-parse", "--short", "HEAD");
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

  test("a capture from the expected commit or a later one passes", () => {
    expect(buildMismatch(tested, tested, { cwd: repo })).toBeNull();
    expect(buildMismatch(tested, older, { cwd: repo })).toBeNull();
  });

  test("a capture from an older build warns", () => {
    expect(buildMismatch(older, tested, { cwd: repo })).toMatch(/does not include/);
  });

  test("a build missing from the capture or this checkout warns", () => {
    expect(buildMismatch(undefined, tested, { cwd: repo })).toMatch(/unknown/);
    expect(buildMismatch("1234567", tested, { cwd: repo })).toMatch(/not in this checkout/);
  });
});
