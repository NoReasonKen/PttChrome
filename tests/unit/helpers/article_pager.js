// Reading an article page by page: the real EasyReading and the real
// TermView.accumulatePageLines over a pmore that pages by its own rules
// (tests/e2e/helpers/pmore_sim.js), one frame at a time. Fake timers and a real
// ptt_line: the caller says when PTT answers.
import { TermView } from "../../../src/js/term_view";
import { EasyReading } from "../../../src/js/easy_reading";
import { PttLine } from "../../../src/js/ptt_line";
import { isErrorHint } from "../../../src/js/status_hint";
import { rowToText } from "../../../src/js/comment_parse";
import { createPmoreSim } from "../../e2e/helpers/pmore_sim.js";

const ROWS = 24;
export const PGDN = "\x1b[6~";
export const PGUP = "\x1b[5~";
export const END = "\x1b[4~";
export const HOME = "\x1b[1~";

const cell = (ch) => ({ ch, isLeadByte: false, getFg: () => 7, getBg: () => 0 });
export const cells = (text) => {
  const row = [];
  for (let i = 0; i < 80; ++i) row.push(cell(text[i] || " "));
  return row;
};

export function readArticle(simOpts) {
  vi.useFakeTimers();
  const sim = createPmoreSim(simOpts);
  const wire = []; // 已送出、尚未被回應的鍵
  const sent = [];
  let overlaps = 0; // 送鍵當下線上已有未回應的鍵（P4）
  const logs = [];
  const messages = []; // every one shown to the reader: { text, error }
  const core = {
    connectedUrl: { easyReadingSupported: true },
    pttLine: new PttLine({ onGiveUp: (step) => logs.push({ type: "pttLine.gaveUp", step }) }),
    debugRecorder: { log: (type, payload) => logs.push({ type, ...payload }) },
    sendMachineBytes(d) {
      if (wire.length) ++overlaps;
      sent.push(d);
      wire.push(d);
      return true;
    },
  };
  const view = Object.create(TermView.prototype);
  let er;
  const buf = {
    rows: ROWS,
    cols: 80,
    cur_y: ROWS - 1,
    cur_x: 79,
    lines: [],
    pageLines: [],
    prevPageState: 0,
    pageState: 3,
    easyReadingPendingReset: false,
    lineChangeds: new Array(ROWS).fill(false),
    changed: false,
    // 真 TermBuf：bytes 寫進 lines 之後，要等 30ms 的 notify 計時器跑 updateCharAttr
    // 才標 isLeadByte；這段空窗 getRowText 回的是沒解碼的 Big5（全形字變兩個亂碼）。
    stale: false,
    getRowText(r) {
      const t = rowToText(this.lines[r]);
      return this.stale ? t.replace(/[^\x00-\x7f]/g, "\u00a1\u00b0") : t;
    },
    addEventListener() {},
    // 與 term_buf.notify 同序：'change' → view.update（redraw → accumulate）→ 'viewUpdate'
    notify() {
      this.stale = false;
      this.changed = false;
      er._onChanged();
      if (er._functionMode) {
        // functionMode：redraw 鏡像原生畫面，不累積
      } else {
        view.accumulatePageLines();
        view.renderArticleRows();
        this.prevPageState = 3;
      }
      er._onViewUpdated();
    },
  };
  view.buf = buf;
  view.bbscore = core;
  view.mainContainer = null;
  view.mainDisplay = { scrollTop: 0, scrollHeight: 100000, clientHeight: 600 };
  view.chh = 20;
  view._accEndRow = null;
  view._lastAccumulatedSig = null;
  view._articleInstanceId = 0;
  view._reverse = null;
  view._reverseResult = null;
  view._mirrorStatusRowToFooter = () => {};
  view.flashListHint = (text, ms, level) => messages.push({ text, error: isErrorHint(level) });
  // The line where the text stopped, as the renderer is asked to draw it: null
  // or { text, at }. No layout here: whether it is in view is the caller's.
  let stopLine = null;
  view.renderArticleRows = () => { stopLine = view._pageRenderOverrides().stopLine || null; };
  view.stopLineInView = () => false;
  er = core.easyReading = new EasyReading(core, view, buf);
  er._enabled = true;

  const writeFrame = (f) => {
    buf.lines = f.texts.map(cells);
    buf.cur_y = f.cursor.y;
    buf.cur_x = f.cursor.x;
    buf.lineChangeds.fill(true);
    buf.changed = true;
  };
  const deliverFrame = (f) => {
    writeFrame(f);
    buf.notify();
  };
  // 回應線上最早的那個鍵，但**不** notify：停在「bytes 已寫入、notify 計時器還沒跑」。
  const stepUnflushed = () => {
    const resp = sim.press(wire.shift());
    resp.frames.forEach(writeFrame);
    buf.stale = true;
  };
  // 回應線上最早的那個鍵；回傳是否有回應。
  const step = () => {
    const k = wire.shift();
    if (k === undefined) return false;
    const resp = sim.press(k);
    if (!resp) return true;
    core.pttLine.noteReceived();
    resp.frames.forEach(deliverFrame);
    return true;
  };
  // PTT reads the keys on the line, and shows only what the last one leads to:
  // it does not draw while more of them wait (P4).
  const stepSkipping = () => {
    let last = null;
    while (wire.length) last = sim.press(wire.shift()) || last;
    if (!last) return;
    core.pttLine.noteReceived();
    last.frames.forEach(deliverFrame);
  };
  const pump = (max = 2000) => {
    let i = 0;
    while (wire.length && i++ < max) step();
  };
  const open = () => deliverFrame(sim.screen());
  const key = (k) =>
    er._onKeyDownProcessUI({ key: k, ctrlKey: false, altKey: false, preventDefault() {} });
  const texts = () => buf.pageLines.map((r) => rowToText(r).replace(/\s+$/, ""));
  const expected = () => sim.allRows();
  return { sim, er, core, view, buf, wire, sent, logs, messages, step, stepUnflushed, stepSkipping, pump, open, key, texts, expected,
    get overlaps() { return overlaps; }, get stopLine() { return stopLine; } };
}
