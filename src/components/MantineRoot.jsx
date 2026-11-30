import {
  MantineProvider,
  createTheme,
  Button,
  ActionIcon,
  Menu,
} from "@mantine/core";
import { RIPPLE_CLASS } from "../js/ripple";

// A Select's list: Mantine's own height limit, the gap kept to the screen's
// edges, and the variable its scrolling part reads its height from.
const SELECT_LIST_MAX_PX = 220;
const SCREEN_MARGIN_PX = 8;
const SELECT_ROOM_VAR = "--select-list-room";

// floating-ui's size middleware: the room on the chosen side, less the list's
// own padding and border, caps the scrolling part.
function fitSelectList({ availableHeight, elements }) {
  const list = elements.floating;
  // Not laid out yet (the first pass, before the options render): a height
  // fitted to that pass's side would always fit it, and flip would never move
  // the list to the side with more room.
  if (!list.offsetHeight) return;
  const style = getComputedStyle(list);
  const frame = [
    "paddingTop",
    "paddingBottom",
    "borderTopWidth",
    "borderBottomWidth",
  ]
    .map((key) => parseFloat(style[key]) || 0)
    .reduce((a, b) => a + b, 0);
  const room = Math.floor(
    Math.min(SELECT_LIST_MAX_PX, availableHeight - frame),
  );
  list.style.setProperty(SELECT_ROOM_VAR, `${Math.max(0, room)}px`);
}

// 全 app 共用的 Mantine 主題。app 多個獨立 React root（#cmenuReact、#reactAlert）
// 各自掛一層 MantineProvider；預設暗色，但保留切換能力（defaultColorScheme="dark"
// → Mantine 預設 localStorageColorSchemeManager 監聽 storage event，多 root 共用
// 同 key 自動同步）。
const theme = createTheme({
  // 對齊終端機字型偏好（與 pref 的 fontFace 無關，這是 UI chrome 的字型）。
  fontFamily:
    "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
  // 按下的波紋回饋（src/js/ripple.js 的委派只處理帶這個 class 的元素）：桌機與手機的
  // 對話框按鈕、圖示按鈕、右鍵選單項目。
  components: {
    Button: Button.extend({ classNames: { root: RIPPLE_CLASS } }),
    ActionIcon: ActionIcon.extend({ classNames: { root: RIPPLE_CLASS } }),
    Menu: Menu.extend({ classNames: { item: RIPPLE_CLASS } }),
    // A Select's list (width "target") is first placed at its natural width,
    // centred on the input, so for a moment it reaches past the screen's right
    // edge. On the phone the page can zoom, so that overflow widens the layout
    // viewport; the fixed sheet or modal holding the input widens with it, the
    // list follows the wider input, and the loop runs until Mantine hides the
    // list as detached, then starts again (the send sheet's signature list
    // flickered open and shut). A fixed list adds no scrollable overflow, so
    // nothing widens.
    //
    // The list also fits the screen: below the input when it fits there, else
    // on the side with more room (Mantine kept it below when neither side
    // held its full height: past the bottom edge of a phone turned on its
    // side, where the last options could not be reached), and its scrolling
    // part is no taller than that side's room. Right for every Select (the
    // app's Selects are plain lists and none sets its own height).
    // A plain entry, not Select.extend: importing Select here would pull it into the entry bundle; only the lazy modals use it.
    Select: {
      defaultProps: {
        maxDropdownHeight: `var(${SELECT_ROOM_VAR}, ${SELECT_LIST_MAX_PX}px)`,
        comboboxProps: {
          floatingStrategy: "fixed",
          middlewares: {
            flip: { fallbackStrategy: "bestFit", padding: SCREEN_MARGIN_PX },
            size: { padding: SCREEN_MARGIN_PX, apply: fitSelectList },
          },
        },
      },
    },
  },
});

export const MantineRoot = ({ children }) => (
  <MantineProvider theme={theme} defaultColorScheme="dark">
    {children}
  </MantineProvider>
);

export default MantineRoot;
