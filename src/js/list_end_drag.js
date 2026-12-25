// A finger dragging a list past the end it already stands at. The browser has
// nothing left to scroll and sends no scroll event, so a list whose last read
// toward that end went unanswered (unanswered_read.js) would not hear the
// reader ask again. Once a touch, past the slop, it is told here. The mouse
// wheel has the same gap (App.mouse_scroll, onWheelAtEdge).
const SLOP_PX = 8;

export function installListEndDrag(core, doc) {
  const d = doc || document;
  let start = null;
  const onStart = e => {
    const view = core.mobile && e.touches?.length === 1 && e.target?.closest?.('.listBodyView');
    start = view && !view.closest('[data-stack-layer]') ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
  };
  const onMove = e => {
    if (!start) return;
    if (e.touches?.length !== 1) {
      start = null;
      return;
    }
    const dx = e.touches[0].clientX - start.x;
    const dy = e.touches[0].clientY - start.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP_PX) return;
    start = null;
    if (Math.abs(dy) > Math.abs(dx)) core.activeListSession()?.onDragAtEnd(dy > 0 ? -1 : 1);
  };
  const onEnd = () => { start = null; };
  const listeners = { touchstart: onStart, touchmove: onMove, touchend: onEnd, touchcancel: onEnd };
  const opts = { passive: true, capture: true };
  for (const [type, fn] of Object.entries(listeners)) d.addEventListener(type, fn, opts);
  return () => {
    for (const [type, fn] of Object.entries(listeners)) d.removeEventListener(type, fn, opts);
  };
}
