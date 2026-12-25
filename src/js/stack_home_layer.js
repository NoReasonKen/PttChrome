// The home dashboard kept underneath an article list entered from it (#31).
// The dashboard is a client view, so its layer is a second live render of the
// same view over the same controller state, forced visible. Its actions are not
// performed: a tapped board is only remembered for after the swap.
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { HomeDashboard as HomeDashboardView } from '../components/HomeDashboard/index.jsx';
import { applyHomeAnchor, homeAnchorOf } from './home_dashboard';
import { i18n } from './i18n';
import { setUsable, STACK_NOTICE_MS } from './stack_layer';
import { PAGE } from './page_stack';

const BOARD_ENTRY = '[data-home-board], [data-home-recent]';
const REFRESH = '[data-home-refresh]';
// The buttons that open a page of their own, and the dashboard's method.
const PAGE_ENTRIES = {
  '[data-home-mail]': 'openMail',
  '[data-home-users]': 'openUsers',
  '[data-home-board-groups]': 'openBoardGroups'
};

function boardOf(entry) {
  return entry.getAttribute('data-home-board') ?? entry.getAttribute('data-home-recent');
}

export class StackHomeLayer {
  // Render the shown dashboard as a layer, or null when it is not shown.
  // `deferred`: called from a React effect (the search sheet opening, #224),
  // where React cannot render it at once; it renders in a later task.
  static capture(core, deferred = false) {
    const home = core.homeDashboard;
    const real = home?.rootElement();
    if (!home?.state.visible || !real) return null;
    return new StackHomeLayer(core, home, real, deferred);
  }

  constructor(core, home, real, deferred) {
    this.parent = core.view.mainDisplay.parentNode;
    // Beside the terminal's surfaces, under the page that slides away from it.
    // The real dashboard sits above the terminal, so it is held hidden while
    // this copy is shown (`stackHoldHome`).
    this.el = document.createElement('div');
    setUsable(this.el, false);
    Object.assign(this.el.style, { position: 'fixed', left: '0', top: '0', width: '0', height: '0', zIndex: '2' });
    const view = {
      get state() {
        return { ...home.state, visible: true };
      },
      onChange: fn => home.onChange(state => fn({ ...state, visible: true })),
      openBoard: () => false,
      openMail: () => false,
      openUsers: () => false,
      openBoardGroups: () => false,
      dismiss: () => {},
      refresh: () => false
    };
    const host = { homeDashboard: view, mobile: core.mobile, onMobileChange: fn => core.onMobileChange(fn) };
    this.reactRoot = createRoot(this.el);
    const render = () => this.reactRoot.render(createElement(HomeDashboardView, { pttchrome: host, layer: true }));
    if (deferred) render();
    else flushSync(render);
    this._root = null;
    this.anchor = homeAnchorOf(real);
  }

  // The copy's dashboard root, once React has rendered it (a deferred copy
  // renders before anything can reveal it: PTT has not answered yet).
  get root() {
    if (!this._root) {
      this._root = this.el.querySelector('.homeDashboard');
      this._root?.setAttribute('data-stack-layer', PAGE.HOME);
    }
    return this._root;
  }

  // The dashboard is a live view laid out by CSS: it follows a width change by
  // itself, and its position is restored by entry when shown.
  fitViewport() {
    return true;
  }

  // Visible, and usable when `usable`: it scrolls, and its input stays local.
  show(usable) {
    if (!this.el.isConnected) {
      this.parent.appendChild(this.el);
      if (this.root) applyHomeAnchor(this.root, this.anchor);
    }
    document.body.classList.add('stackHoldHome');
    setUsable(this.el, usable);
  }

  hide() {
    if (this.el.isConnected) document.body.classList.remove('stackHoldHome');
    this.el.remove();
    setUsable(this.el, false);
  }

  // The board, the page's button (#474) or 更新 (#471) a tap on `target`
  // chooses, or null.
  tapOf(target) {
    const update = target.closest?.(REFRESH);
    if (update) return update.disabled ? null : { refresh: true };
    const entry = target.closest?.(BOARD_ENTRY);
    if (entry) return { board: boardOf(entry) };
    const button = Object.keys(PAGE_ENTRIES).find(selector => target.closest?.(selector));
    return button ? { open: PAGE_ENTRIES[button] } : null;
  }

  // What a tap on `target` opens (Handoff.remember's `opens`): a board and
  // the board groups have a loading page, the mailbox and the online users
  // not (HomeDashboard._openPage). 更新 opens nothing.
  opensOf(target) {
    const { board, open, refresh } = this.tapOf(target);
    if (refresh) return null;
    return board != null || open === 'openBoardGroups' ? 'page' : 'result';
  }

  // Put the real dashboard at this layer's reading position. It is also the
  // position a pending restore of the dashboard returns to, since the reader
  // has used this layer since then.
  alignReal(core) {
    if (!this.root) return false;
    const record = homeAnchorOf(this.root);
    core.homeDashboard.requestViewportRestore(record);
    return applyHomeAnchor(core.homeDashboard.rootElement(), record);
  }

  // The board must still be on the real dashboard. A refused open gives the
  // dashboard's own notice.
  openTapped(core, id) {
    const home = core.homeDashboard;
    if (id.open) return void home[id.open]();
    const shown = [...(home.rootElement()?.querySelectorAll(BOARD_ENTRY) || [])].some(entry => boardOf(entry) === id.board);
    if (!shown) return core.view.flashListHint?.(i18n('stack_boardGone'), STACK_NOTICE_MS);
    home.openBoard(id.board);
  }

  // Unmounted once the current task's code has run: React refuses to unmount
  // a root while it renders, and a layer may go from a layout effect.
  destroy() {
    this.hide();
    const root = this.reactRoot;
    queueMicrotask(() => root.unmount());
  }
}
