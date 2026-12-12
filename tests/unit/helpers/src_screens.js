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

// The bytes a key leaves as through view.sendKeyAsUser (the keys a reply sends).
function keyBytes(key, mods) {
  if (mods && mods.ctrlKey && key.length === 1) return String.fromCharCode(key.toUpperCase().charCodeAt(0) - 64);
  if (key === "Tab") return "\t";
  return key;
}

// PTT played back from a scene: the screen starts as frame `from`, and a key
// equal to the next frame's recorded keys makes PTT draw that frame. Any other
// key draws nothing (the scene does not say what PTT would do), so a reply that
// strays from the recorded path stalls and times out. Each drawn frame settles
// once, after the key that asked for it has returned (`step` draws the oldest
// answer, `settle` all of them); `type` is the reader typing on PTT's screen.
export function scenePlayer(fx, from) {
  let at = typeof from === "number" ? from : fx.frames.findIndex((f) => f.name === from);
  if (at < 0) throw new Error(`fixture 沒有名為 ${from} 的幀`);
  let rows = screenAt(fx, at).rowTexts;
  const pending = [];
  const sent = [];
  const buf = Object.assign(new EventTarget(), { rows: fx.rows });
  buf.getRowText = (y) => rows[y] || "";
  const answer = (keys) => {
    const next = fx.frames[at + 1];
    if (next && next.keys === keys) pending.push(++at);
  };
  const settled = () => buf.dispatchEvent(new CustomEvent("screenSettled"));
  const player = {
    buf,
    sent,
    view: {
      sendKeyAsUser(key, mods) {
        const bytes = keyBytes(key, mods);
        sent.push(bytes);
        answer(bytes);
      },
    },
    // The frame PTT is on (drawn, though maybe not settled yet).
    get frame() {
      return fx.frames[at].name;
    },
    step() {
      if (!pending.length) return false;
      rows = screenAt(fx, pending.shift()).rowTexts;
      settled();
      return true;
    },
    settle() {
      while (player.step());
    },
    // The screen settles again with nothing new drawn.
    settleAgain: settled,
    type(keys) {
      const was = at;
      answer(keys);
      if (at === was) throw new Error(`the scene has no frame for ${JSON.stringify(keys)} after ${fx.frames[at].name}`);
      player.settle();
    },
  };
  return player;
}
