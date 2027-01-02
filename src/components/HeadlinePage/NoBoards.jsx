import { i18n } from "../../js/i18n";

// The labels the reader goes by from the main view to 管理頭條看板.
const wayToTheSetting = (mobile) =>
  [
    ...(mobile
      ? ["mobileToolbar_more", "mobileToolbar_settings"]
      : ["cmenu_settings"]),
    "options_local",
    "headlineBoardsManager_title",
  ]
    .map((key) => i18n(key))
    .join(" → ");

// The page when the reader has hidden every board.
export const NoBoards = ({ mobile }) => (
  <p className="headlinesNone">
    {i18n("headlines_noBoards").replace("{0}", wayToTheSetting(mobile))}
  </p>
);
