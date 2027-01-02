import { useCallback, useLayoutEffect, useSyncExternalStore } from "react";
import { Stack, Text } from "@mantine/core";
import { arranged, settingSections } from "../../js/headline_boards";
import { i18n } from "../../js/i18n";
import HistoryManager from "./HistoryManager";

const LABELS = {
  pinned: "headlineBoardsManager_shown",
  recent: "headlineBoardsManager_hidden",
  pin: "headlineBoardsManager_show",
  unpin: "headlineBoardsManager_hide",
};
const WHY = {
  waiting: "headlines_loading",
  slow: "headlines_loadingSlow",
  failed: "headlineBoardsManager_failed",
};
const entriesOf = (names) => names.map((text) => ({ text }));
const namesOf = (entries) => entries.map(({ text }) => text);

// The boards the service no longer fetches, to read only: nothing here can be chosen.
const Retired = ({ names }) => (
  <div data-manager-retired>
    <div className="searchHistoryManagerHeading">
      <Text fw={600} size="sm">
        {i18n("headlineBoardsManager_retired")}
      </Text>
    </div>
    <Text size="xs" c="dimmed" py="xs">
      {i18n("headlineBoardsManager_retiredHelp")}
    </Text>
    <Stack gap={8}>
      {names.map((name) => (
        <Text key={name} size="sm" c="dimmed" data-retired-board={name}>
          {name}
        </Text>
      ))}
    </Stack>
  </div>
);

// 管理頭條看板 (docs/home-dashboard.md, "Which boards the page shows"): the boards the
// headline page shows are the first section, the others the service fetches the second.
export default function HeadlineBoardsManager({
  boards,
  headlines,
  toolbarTarget = null,
}) {
  const subscribe = useCallback(
    (notify) => headlines.onChange(notify),
    [headlines],
  );
  const { asking, newest } = useSyncExternalStore(
    subscribe,
    () => headlines.state,
  );
  useLayoutEffect(() => headlines.wantsBoards(), [headlines]);

  const sections = settingSections(boards.names, newest);
  const { shown, retired } = sections;
  // A list about to be replaced would move its rows from under a finger.
  const hidden =
    asking === "waiting" || asking === "slow" ? [] : sections.hidden;
  const history = { pinned: entriesOf(shown), recent: entriesOf(hidden) };
  const onChange = (change) => {
    const next = namesOf(change(history).pinned);
    boards.change((names) => arranged(names, shown, next));
  };
  return (
    <HistoryManager
      history={history}
      onChange={onChange}
      helpKey="headlineBoardsManager_help"
      emptyKey={null}
      labels={LABELS}
      noteKey={
        WHY[asking] || (hidden.length ? null : "headlineBoardsManager_noOthers")
      }
      limit={Infinity}
      removable={false}
      counted={false}
      caseInsensitive
      after={retired.length > 0 && <Retired names={retired} />}
      toolbarTarget={toolbarTarget}
      data-headline-boards-manager
    />
  );
}
