import {
  useEffect,
  useId,
  useInsertionEffect,
  useRef,
  useState,
  useCallback,
} from "react";
import {
  Drawer,
  convertCssVariables,
  defaultCssVariablesResolver,
  useMantineTheme,
} from "@mantine/core";
import { useReducedMotion } from "@mantine/hooks";
import "./MobileSheet.css";

// 手機 bottom sheet（docs/mobile.md「Bottom sheet」）：「更多」、長按選單、搜尋彈窗在手機上
// 的外殼。底層是 Mantine Drawer（position bottom）：遮罩點了就收、slide-up 動畫
// （prefers-reduced-motion 時不動）。
//
// 三條規則：
//   1. 開著＝modal：經 App.setModalOpen 具名來源（每個實例自己一個 id）推導，不直接寫
//      modalShown。遮罩是一般 div，點下去的 click 會到 window 上的 App 滑鼠入口 ——
//      靠 modalShown 早退，才不會被當成點終端機（送鍵給 PTT）。
//   2. 系統返回（邊緣滑動／返回鍵）＝收起 sheet：開著時向 App.registerSheetDismiss 登記，
//      history_back_guard 在送 ← 之前先問 App.dismissTopSheet()。接住原生返回，不自己模擬。
//   3. 拖曳把手往下拉超過 SHEET_DISMISS_DRAG_PX 收起；只有把手區接手勢，內容照常捲動。
// float：長按選單不貼底，改浮在長按的那一列旁邊（js/sheet_placement.js#floatMenuPlacement
// 的結果）——手指移動距離短、也不蓋住那一列。浮動時沒有拖曳把手（遮罩／返回照樣收起）。
// fill：貼底 sheet 一開就是最高（內容晚到也不長高，說明選單 #222）。
// footer：固定在捲動區下方的列（送出鍵），內容再長、鍵盤再高都看得到，不必先收鍵盤
// 才點得到（LongPushModal 手機版）。
// z-index 高於底部工具列（2500）與 App Bar：sheet 開著時兩條 bar 都在遮罩下面。
export const SHEET_Z_INDEX = 3000;
export const SHEET_DISMISS_DRAG_PX = 80;
const CONTROL_TAP_SLOP_PX = 10;
// What a tap in a sheet can act on. A text field keeps the browser's own
// click: only that click places the caret.
const SHEET_CONTROLS = 'button, a[href], label, input[type="checkbox"]';
const controlAt = (target) => target.closest(SHEET_CONTROLS);
// sheet 外殼恆為暗色（同 App Bar／底部導覽列，MobileSheet.css），裡面的 Mantine 元件（搜尋框、
// 指令面板、按鈕…）也要照暗色畫：淺色主題時它們跟著 <html data-mantine-color-scheme="light">
// 變淺，選中項成了淺灰底配 sheet 繼承的淺色字，幾乎看不見。做法：.mobileSheet 掛
// data-mantine-color-scheme="dark"，並把 Mantine 的暗色 CSS 變數掛在這個選擇器上（Mantine 自己
// 產 :root 那份的同一組函式）。元件 CSS 的明暗兩條規則特異度相同、一律先淺後暗 ⇒ 子樹裡暗色勝出；
// 這個順序由 tests/unit/mobile_sheet_dark_scope.test.js 守。
export const SHEET_DARK_VARS_ID = "mobileSheetDarkVars";
export function sheetDarkVarsCss(theme) {
  const { dark } = defaultCssVariablesResolver(theme);
  return convertCssVariables(
    { variables: {}, dark, light: {} },
    ".mobileSheet",
  );
}
function ensureSheetDarkVars(theme) {
  if (
    typeof document === "undefined" ||
    document.getElementById(SHEET_DARK_VARS_ID)
  )
    return;
  const style = document.createElement("style");
  style.id = SHEET_DARK_VARS_ID;
  style.textContent = sheetDarkVarsCss(theme);
  document.head.appendChild(style);
}

// 與 MobileSheet.css .mobileSheet 的 max-height 同一式（inline maxHeight 要跟它取 min）。
const SHEET_CSS_MAX_HEIGHT = "calc(100dvh - 48px - var(--vv-kb-inset, 0px))";

function RestoreTerminalFocus({ pttchrome }) {
  // Passive cleanup follows removal of the animated contents. A close callback
  // still sees their focused input; the core correctly preserves that focus.
  useEffect(() => () => pttchrome?.setInputAreaFocus?.(), [pttchrome]);
  return null;
}

export const MobileSheet = ({
  pttchrome,
  opened,
  onClose,
  title,
  children,
  sheetKey,
  float = null,
  footer = null,
  closeOnClickOutside = true,
  fill = false,
}) => {
  const reduceMotion = useReducedMotion();
  const theme = useMantineTheme();
  useInsertionEffect(() => ensureSheetDarkVars(theme), [theme]);
  const id = useId();
  const [drag, setDrag] = useState(0);
  const startY = useRef(null);
  const controlContact = useRef(null);

  // The control under the finger when it goes down is the one that runs. Keep
  // native clicks normally; Chromium gives the click to whatever is under a
  // still finger when it lifts, which is another control, or none, once the
  // sheet has slid or its contents have moved in between.
  const rememberControlContact = (event) => {
    if (event.pointerType !== "touch") {
      controlContact.current = null;
      return;
    }
    // A new primary contact replaces any previous completed/cancelled touch.
    // Additional fingers cancel the action instead of choosing another control.
    if (!event.isPrimary) {
      if (controlContact.current) controlContact.current.cancelled = true;
      return;
    }
    // A disabled control is remembered too: what moves under the finger in its
    // place does not run.
    const control = controlAt(event.target);
    controlContact.current = control
      ? {
          control,
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          cancelled: false,
        }
      : null;
  };
  const moveControlContact = (event) => {
    const contact = controlContact.current;
    if (
      contact?.id === event.pointerId &&
      Math.hypot(event.clientX - contact.x, event.clientY - contact.y) >
        CONTROL_TAP_SLOP_PX
    ) {
      contact.cancelled = true;
    }
  };
  const cancelControlContact = () => {
    if (controlContact.current) {
      controlContact.current.cancelled = true;
    }
  };
  const preserveControlClick = (event) => {
    const contact = controlContact.current;
    if (
      !contact ||
      event.nativeEvent.pointerType !== "touch" ||
      event.nativeEvent.pointerId !== contact.id
    )
      return;
    controlContact.current = null;
    if (!contact.cancelled && controlAt(event.target) === contact.control)
      return;
    event.preventDefault();
    event.stopPropagation();
    if (
      !contact.cancelled &&
      contact.control.isConnected &&
      event.currentTarget.contains(contact.control) &&
      !contact.control.disabled
    ) {
      contact.control.click();
    }
  };

  useEffect(() => {
    if (!pttchrome || typeof pttchrome.setModalOpen !== "function")
      return undefined;
    const source = "mobileSheet" + id;
    pttchrome.setModalOpen(source, !!opened);
    return () => pttchrome.setModalOpen(source, false);
  }, [pttchrome, opened, id]);

  useEffect(() => {
    if (
      !opened ||
      !pttchrome ||
      typeof pttchrome.registerSheetDismiss !== "function"
    )
      return undefined;
    return pttchrome.registerSheetDismiss(onClose);
  }, [pttchrome, opened, onClose]);

  useEffect(() => {
    if (!opened) {
      setDrag(0);
      controlContact.current = null;
    }
  }, [opened]);

  const onPointerDown = useCallback((e) => {
    startY.current = e.clientY;
    if (e.currentTarget.setPointerCapture)
      e.currentTarget.setPointerCapture(e.pointerId);
  }, []);
  const onPointerMove = useCallback((e) => {
    if (startY.current == null) return;
    setDrag(Math.max(0, e.clientY - startY.current));
  }, []);
  const onPointerEnd = useCallback(
    (e) => {
      if (startY.current == null) return;
      const dy = e.clientY - startY.current;
      startY.current = null;
      setDrag(0);
      if (dy > SHEET_DISMISS_DRAG_PX) onClose();
    },
    [onClose],
  );

  const handle = (
    <div
      className="mobileSheetHandle"
      data-sheet-handle
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
    >
      <span />
    </div>
  );

  return (
    <Drawer
      opened={!!opened}
      onClose={onClose}
      closeOnClickOutside={closeOnClickOutside}
      position="bottom"
      size="auto"
      withCloseButton={false}
      zIndex={SHEET_Z_INDEX}
      lockScroll={false}
      returnFocus={false}
      transitionProps={{
        // 浮動選單從貼著對象的那個角長出來（像原生浮動選單），貼底 sheet 照舊往上滑。
        transition: float
          ? float.side === "above"
            ? "pop-bottom-left"
            : "pop-top-left"
          : "slide-up",
        duration: reduceMotion ? 0 : float ? 120 : 200,
      }}
      classNames={{
        inner: "mobileSheetInner" + (float ? " mobileSheetInnerFloat" : ""),
        content:
          "mobileSheetContent" + (float ? " mobileSheetContentFloat" : ""),
        body: "mobileSheetBody",
      }}
      styles={
        float
          ? {
              content: {
                top: float.top != null ? `${float.top}px` : "auto",
                bottom: float.bottom != null ? `${float.bottom}px` : "auto",
                left: `${float.left}px`,
                width: `${float.width}px`,
              },
            }
          : undefined
      }
    >
      <div
        className="mobileSheet nomouse_command"
        data-mantine-color-scheme="dark"
        data-sheet={sheetKey}
        onPointerDownCapture={rememberControlContact}
        onPointerMoveCapture={moveControlContact}
        onPointerUpCapture={moveControlContact}
        onPointerCancelCapture={cancelControlContact}
        onClickCapture={preserveControlClick}
        data-position={float ? "float" : "bottom"}
        data-fill={fill && !float ? "" : undefined}
        data-float-side={float ? float.side : undefined}
        style={{
          ...(drag ? { transform: `translateY(${drag}px)` } : null),
          // CSS 的上限（扣鍵盤）照樣算：取兩者較小者。
          ...(float
            ? {
                maxHeight: `min(${Math.round(float.maxHeight)}px, ${SHEET_CSS_MAX_HEIGHT})`,
              }
            : null),
        }}
      >
        <RestoreTerminalFocus pttchrome={pttchrome} />
        {float ? null : handle}
        {title ? <div className="mobileSheetTitle">{title}</div> : null}
        <div className="mobileSheetScroll">{children}</div>
        {footer ? <div className="mobileSheetFooter">{footer}</div> : null}
      </div>
    </Drawer>
  );
};

export default MobileSheet;
