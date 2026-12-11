// Upstream pttbbs screens (tests/unit/fixtures/ptt_src_screens, made by
// tools/ptt-src-screens) through the app's own AnsiParser and TermBuf.
import { TermBuf } from "../../../src/js/term_buf";
import { AnsiParser } from "../../../src/js/ansi_parser";
import { titleRowReversed } from "../../../src/js/screen_titles";

// 場景的第 0..i 幀依序餵進同一個 TermBuf（每幀只是上一幀之後 server 多吐的位元組），
// 拍下「名為 name 的那一幀畫完」的畫面（name 也可以是幀的索引）。
export function screenAt(fx, name) {
  const idx = typeof name === "number" ? name : fx.frames.findIndex((f) => f.name === name);
  if (idx < 0) throw new Error(`fixture 沒有名為 ${name} 的幀`);
  const buf = new TermBuf(fx.cols, fx.rows);
  buf.setView({
    update() {},
    updateCursorPos() {},
    refreshCursorVisibility() {},
    blinkOn: false,
  });
  buf.useMouseBrowsing = false;
  const parser = new AnsiParser(buf);
  for (let i = 0; i <= idx; ++i) parser.feed(fx.frames[i].bytes);
  buf.notify(); // updateCharAttr＋pageState
  clearTimeout(buf.timerUpdate);
  if (buf._settleTimer) clearTimeout(buf._settleTimer);
  const rowTexts = Array.from({ length: buf.rows }, (_, y) => buf.getRowText(y, 0, buf.cols));
  return {
    buf,
    rowTexts,
    facts: {
      rowTexts,
      rows: buf.rows,
      curX: buf.cur_x,
      curY: buf.cur_y,
      // 同 easy_reading.js／board_note_skip.js 的呼叫端
      row0Reversed: titleRowReversed(buf),
      row2Reversed: buf.isUnicolor(2, 0, buf.cols - 10),
    },
  };
}
