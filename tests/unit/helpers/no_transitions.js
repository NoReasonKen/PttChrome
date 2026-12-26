// CSS transitions of no length, for a test that moves fake timers: what follows
// a slide waits for the real transition, which a fake clock does not move
// (transition_end.js, #543). The styles the source sets stay readable. Call in
// `beforeEach`; returns the function that undoes it.
export function noTransitions() {
  const style = document.createElement('style');
  style.textContent = '* { transition: none !important; }';
  document.head.appendChild(style);
  return () => style.remove();
}
