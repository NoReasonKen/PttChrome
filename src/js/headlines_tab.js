// The headline page as a tab of the main view (main_view.js): its controller
// (headlines.js), its page, and what it says over the page.
import { HeadlinePage } from '../components/HeadlinePage';
import { HeadlinePictures } from './headline_pictures';
import { Headlines } from './headlines';
import { i18n } from './i18n';
import { HINT_ERROR } from './status_hint';

export const HEADLINES_TAB = 'headlines';
const ICON = 'M4 6H2v14a2 2 0 0 0 2 2h14v-2H4zm16-4H8a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zm-1 9H9V9h10zm-4 4H9v-2h6zm4-8H9V5h10z';

// Adds the tab to `core.mainView`. `opts`: what a test puts in place of the service, the
// device's storage and the pictures' addresses.
export function installHeadlines(core, { addressesOf, ...opts } = {}) {
  let endSlow = () => {};
  // The reader has the page in front of them; off it, its top line says how it went.
  const watching = () => core.mainView.refreshTarget()?.id === HEADLINES_TAB;
  const notify = kind => {
    endSlow();
    if (kind === 'slow' && watching()) endSlow = core.view.holdListHint(i18n('headlines_slow'), watching);
    if (kind === 'failed' && watching()) core.view.flashListHint(i18n('headlines_updateFailed'), 3000, HINT_ERROR);
  };
  const headlines = core.headlines = new Headlines({ ...opts, notify, pictures: new HeadlinePictures(addressesOf) });
  core.mainView.register({
    id: HEADLINES_TAB,
    title: 'headlines_title',
    icon: ICON,
    View: HeadlinePage,
    entered: how => headlines.entered(how),
    refresh: () => headlines.refresh()
  });
}
