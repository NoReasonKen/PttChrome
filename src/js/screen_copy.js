// A live copy of PTT's own 80-column screen on a page of the app's: how it is drawn, and
// what a key or a tap on it means. Two pages show one: the page of PTT's screen
// (screen_page.js), and a page the app holds itself while an animation plays in its
// text's place (local_page_view.js).
import { keyEventPredatesModalClose } from './modal_key_gate';
import { UNSUPPORTED_KEY_HINT } from './unsupported_hint';
import { renderScreen } from './term_ui';
import { cloneRow } from './comment_parse';
import { gridCellPx } from './mobile_layout';
import { altRemapCharCode, isAltRemapEvent, isBrowserClipboardEvent, keyEventToBytes } from './term_keyboard';

// The keys that leave the page and never reach PTT as typed.
const LEAVE_KEYS = ['ArrowLeft', 'Escape', 'q'];
// The renderer's options: PTT's screen as it is, without the article page's floating
// tools.
const SCREEN_ENHANCE = {
  pageState: 0, debugRecordButton: false, lightsButton: false, mergeCaptionButton: false
};

// The copy's element. `source` marks it for what tells PTT's own grid from a page's.
export function createScreenCopy(source) {
  const root = document.createElement('div');
  root.className = 'main screenPageScreen';
  root.setAttribute('data-stack-layer', source);
  return root;
}

// The cell the copy is drawn at: the terminal's own on a desktop; on a phone the cell
// that fits PTT's 80 columns and rows in `page`.
function cellPx({ view, mobile, buf }, page) {
  if (!mobile || !page) return view.chh;
  const { width, height } = page.getBoundingClientRect();
  return gridCellPx({ width, height, rows: buf.rows, dpr: window.devicePixelRatio || 1 }) || view.chh;
}

// PTT's screen as it is now, in `root` on the element `page`. The rows are copied:
// PTT's buffer is written in place as the next frame comes. Returns the renderer's
// controller (stack_layer.releaseScreenLater), or null when there is no screen.
export function drawScreenCopy(core, root, page) {
  const { buf, view } = core;
  if (!buf || !buf.lines) return null;
  if (buf.changed && typeof buf.updateCharAttr === 'function') buf.updateCharAttr();
  const chh = cellPx(core, page);
  const text = (view.textFontPx ? view.textFontPx(chh) : chh) + 'px';
  root.style.fontSize = text;
  root.style.lineHeight = text;
  root.style.setProperty('--cell-h', chh + 'px');
  root.style.width = (chh / 2) * buf.cols + 'px';
  // The terminal's font (the fontFace pref, set inline on the real screen): its ASCII
  // advance is the half cell the copy's columns are laid out on.
  const face = view.mainDisplay && view.mainDisplay.style.getPropertyValue('font-family');
  if (face) root.style.setProperty('font-family', face, 'important');
  return renderScreen(buf.lines.map(cloneRow), chh, false, false, root, SCREEN_ENHANCE);
}

// Whether a click only ended a text selection: no tap on the page.
export function endsSelection() {
  const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
  return !!sel && !sel.isCollapsed && String(sel).length > 0;
}

// The bytes a key on the page means to PTT, or null when it means none (a modifier
// alone, an F-key). Alt+letter is the app's Ctrl+letter.
export function screenPageKeyBytes(e) {
  if (isAltRemapEvent(e)) return String.fromCharCode(altRemapCharCode(e));
  return keyEventToBytes(e);
}

// A key on the copy: the keyboard's, or one that is no keydown on window
// (term_view.sendKeyAsUser: the toolbar keypad's keys and a character the soft keyboard
// typed: `synthetic`). `e` needs key and the modifier flags. Returns whether the page
// took it. The page:
//   ended()       PTT's screen is no longer the page's: no key goes to PTT
//   anyKey()      PTT waits for any key, which leaves the page
//   leave()
//   refuse(text)
//   failed        the words for a key that could not go out
export function takeScreenKey(core, e, synthetic, page) {
  // A key that closed a sheet over the page (Esc on the More sheet) is already answered.
  if (!synthetic && keyEventPredatesModalClose(e.timeStamp, core.anyModalClosedAt)) return false;
  // The browser's: its clipboard keys, Meta combos.
  if (e.metaKey || (!synthetic && isBrowserClipboardEvent(e))) return false;
  const plain = !e.ctrlKey && !e.altKey;
  if (plain && LEAVE_KEYS.includes(e.key)) {
    page.leave();
    return true;
  }
  const bytes = screenPageKeyBytes(e);
  // A modifier alone, an F-key, Alt+← (the browser's Back): the browser's.
  if (bytes == null && !synthetic) return false;
  if (bytes == null || page.ended()) page.refuse(UNSUPPORTED_KEY_HINT);
  else if (page.anyKey()) page.leave();
  else if (!core.sendMachineBytes || !core.sendMachineBytes(bytes)) page.refuse(page.failed);
  return true;
}
