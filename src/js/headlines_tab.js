// The headline page as a tab of the main view (main_view.js): its controller
// (headlines.js), its page, and what it says over the page.
import { HeadlinePage } from '../components/HeadlinePage';
import { HeadlinePictures } from './headline_pictures';
import { HeadlineBoards } from './headline_boards';
import { Headlines } from './headlines';
import { i18n } from './i18n';
import { HINT_ERROR } from './status_hint';

export const HEADLINES_TAB = 'headlines';
const ICON = 'M4 6H2v14a2 2 0 0 0 2 2h14v-2H4zm16-4H8a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zm-1 9H9V9h10zm-4 4H9v-2h6zm4-8H9V5h10z';

// What is said while a refresh runs (Headlines, `notify`).
const WAITS = { updating: 'headlines_updating', slow: 'headlines_slow' };

// Adds the tab to `core.mainView`, with the boards it shows in `core.headlineBoards`.
// `opts`: what a test puts in place of the service, the device's storage and the pictures'
// addresses.
export function installHeadlines(core, { addressesOf, ...opts } = {}) {
  // The reader has the page in front of them.
  const watching = () => core.mainView.refreshTarget()?.id === HEADLINES_TAB;
  let endHint = () => {};
  // A failure the reader was not there to be told of.
  let untold = false;
  const notify = kind => {
    endHint();
    endHint = () => {};
    untold = kind === 'failed' && !watching();
    if (!watching()) return;
    if (kind === 'failed') core.view.flashListHint(i18n('headlines_updateFailed'), 3000, HINT_ERROR);
    if (WAITS[kind]) endHint = core.view.holdListHint(i18n(WAITS[kind]), watching);
  };
  const boards = core.headlineBoards = new HeadlineBoards({ storage: opts.storage, changed: () => headlines.boardsChanged() });
  const headlines = core.headlines = new Headlines({
    ...opts, boards: () => boards.names, notify, pictures: new HeadlinePictures(addressesOf)
  });
  core.mainView.register({
    id: HEADLINES_TAB,
    title: 'headlines_title',
    icon: ICON,
    View: HeadlinePage,
    entered: how => {
      headlines.entered(how);
      // Still so: the page shows the older list.
      if (untold && headlines.state.failed) notify('failed');
    },
    refresh: () => headlines.refresh()
  });
  core.mainView.onChange(() => {
    if (!watching()) endHint();
  });
}
