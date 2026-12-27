// The motion between stacked pages (#25): the real screen and its title bar
// slide over an underlay that shows the lower page, while the bottom toolbar
// stays fixed. Leaving an article slides them away (#20, #28); opening a page
// slides them in (#36).
import { ARTICLE_SETTLE_MS } from './article_horizontal_gesture';
import { shownSurface } from './input_page';
import { afterTransition } from './transition_end';

export const slideDuration = () => matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : ARTICLE_SETTLE_MS;

// The lines of the App Bar `appBar` ({ byline, subtitle, time }) under its
// title, as MobileAppBar lays them out.
function appBarLines(heading, appBar) {
  const line = (tag, className, text) => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  };
  if (appBar?.byline) heading.appendChild(line('div', 'mobileAppBarByline', appBar.byline));
  if (appBar?.subtitle || appBar?.time) {
    const subline = line('div', 'mobileAppBarSubline', '');
    subline.appendChild(line('span', 'mobileAppBarSubtitle', appBar.subtitle || ''));
    if (appBar.time) subline.appendChild(line('span', 'mobileAppBarTime', appBar.time));
    heading.appendChild(subline);
  }
}

// The lower page's App Bar: the title bar slides with the page above, and this
// stays until the lower page takes over.
export function lowerAppBar(title, appBar) {
  const heading = document.createElement('div');
  heading.className = 'stackUnderlayTitle';
  const text = document.createElement('div');
  text.className = 'mobileAppBarText';
  const titleLine = document.createElement('div');
  titleLine.className = 'mobileAppBarTitle';
  titleLine.textContent = title;
  text.appendChild(titleLine);
  appBarLines(text, appBar);
  heading.appendChild(text);
  heading.style.height = (document.getElementById('mobileAppBar')?.getBoundingClientRect().height || 0) + 'px';
  return heading;
}

// What shows under the real screen while it slides: the lower page's live
// layer under that page's title and the rest of its App Bar, or the dark
// fallback without one.
export function createUnderlay(core, layer, title, appBar = null) {
  const underlay = document.createElement('div');
  underlay.className = 'stackUnderlay';
  underlay.setAttribute('aria-hidden', 'true');
  underlay.inert = true;
  if (layer) {
    underlay.appendChild(lowerAppBar(title, appBar));
    layer.show(false);
  }
  const toolbar = document.getElementById('mobileToolbar');
  underlay.style.height = (toolbar?.getBoundingClientRect().top ?? window.innerHeight) + 'px';
  core.view.mainDisplay.parentNode.appendChild(underlay);
  return underlay;
}

// The area between the App Bar and the toolbar, where a page shows.
export function pageArea() {
  const bar = document.getElementById('mobileAppBar')?.getBoundingClientRect();
  const toolbar = document.getElementById('mobileToolbar')?.getBoundingClientRect();
  return { left: 0, top: bar?.bottom ?? 0, right: window.innerWidth, bottom: toolbar?.top ?? window.innerHeight };
}

// The real screen's box where it is drawn, apart from any slide it is on.
export function screenBox(main) {
  const box = main.getBoundingClientRect();
  const shift = parseFloat(getComputedStyle(main).translate) || 0;
  return { left: box.left - shift, top: box.top, right: box.right - shift, bottom: box.bottom, width: box.width, height: box.height };
}

// The page shown, PTT's or one the app holds itself, and its title bar, raised over
// the underlay to slide.
export function holdSurfaces(core) {
  return raiseSurfaces([shownSurface(core), document.getElementById('mobileAppBar')]);
}

// `nodes`, raised over the underlay to slide.
export function raiseSurfaces(nodes) {
  const surfaces = nodes.filter(Boolean).map(node => ({
    node, translate: node.style.translate, transition: node.style.transition, zIndex: node.style.zIndex
  }));
  for (const { node } of surfaces) {
    node.classList.add('stackMoving');
    node.style.zIndex = '152';
  }
  return surfaces;
}

// A page that leaves keeps no scroll of its own (#119): a fling still running
// on it would outlive it, and the next tap on the page shown would only stop
// that fling, with no click. Its scrollers stay where they are until the
// surfaces holding it are released.
export function freezeScroll(node) {
  node?.classList.add('stackLeaving');
}

export function releaseSurfaces(surfaces) {
  for (const surface of surfaces) {
    surface.node.classList.remove('stackLeaving');
    surface.node.style.translate = surface.translate;
    surface.node.style.transition = surface.transition;
    surface.node.style.zIndex = surface.zIndex;
    surface.node.classList.remove('stackMoving');
  }
}

export function paintSurfaces(surfaces, distance) {
  for (const { node } of surfaces) node.style.translate = `${distance}px 0`;
}

// Slides `surfaces` to `distance` from where they are; `done` runs once they
// are there. Returns the function that gives `done` up (afterTransition).
export function slideSurfaces(surfaces, distance, done, easing = 'ease-out') {
  const duration = slideDuration();
  const nodes = surfaces.map(({ node }) => node);
  for (const node of nodes) node.style.transition = `translate ${duration}ms ${easing}`;
  paintSurfaces(surfaces, distance);
  return afterTransition(nodes, duration, done);
}
