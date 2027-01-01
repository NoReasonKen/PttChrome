// A page the app holds itself (local_page.js) over the real list of list_reader.js,
// with PTT behind it, one answer at a time.
//
//   screens   PTT's own screens behind the list: press(keys), screen(), left
//   make      the page's controller for the app, and where the app keeps it
import { rowToText } from '../../../src/js/comment_parse';
import { listScreen, reader } from './list_reader';

export function connectLocalPage({ results = false, screens, name, make }) {
  const r = reader({ results });
  const wire = [];
  const sent = [];
  r.sent.mockImplementation(keys => { wire.push(keys); sent.push(keys); });
  const home = document.createElement('div');
  r.app.view.mainDisplay = home.appendChild(document.createElement('div'));
  document.body.append(home);
  r.app.view.syncLocalPageSurface = () => {};
  r.app.view.renderReadingPage = (root, rows, id, endLine) => {
    root.replaceChildren(...rows.map(row => {
      const el = document.createElement('p');
      el.textContent = rowToText(row).trimEnd();
      return el;
    }));
    if (endLine) root.appendChild(document.createElement('div')).textContent = endLine;
  };
  const page = r.app[name] = make(r.app);
  const show = () => {
    if (screens.left) return r.shows(listScreen({ results }));
    const { texts, cursor } = screens.screen();
    r.shows(texts, cursor.y, cursor.x);
  };
  const ptt = {
    ...r, page, sent, wire, show,
    before: r.shown(),
    // PTT reads the oldest key and draws its answer.
    answer() {
      const keys = wire.shift();
      if (keys !== '\f') screens.press(keys);
      show();
    },
    // Until nothing more is sent.
    run() {
      for (let i = 0; wire.length && i < 50; ++i) ptt.answer();
      expect(wire).toEqual([]);
    },
    silence: () => vi.advanceTimersByTime(4600),
    rows: () => [...page.element.querySelectorAll('p')].map(p => p.textContent),
    end: () => page.element.querySelector('div')?.textContent || '',
    hints: () => r.app.view.flashListHint.mock.calls.map(([text]) => text),
    given: () => expect(r.shown()).toEqual(ptt.before),
    // What the reader's Back does on a phone while PTT is asked
    // (article_gestures.js#leaveHeld): the open is abandoned, and the list goes on once
    // PTT is there. Returns what is told where PTT ended.
    leave() {
      const settled = vi.fn();
      const owner = page.asking;
      expect(owner.abandon()).toBe(true);
      owner.whenAbandonSettled(({ on }) => {
        settled(on);
        if (on === 'left') owner.resumeLeft();
      });
      return settled;
    }
  };
  return ptt;
}
