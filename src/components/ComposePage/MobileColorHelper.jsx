import { useState } from "react";
import { i18n } from "../../js/i18n";
import { sendColorCommand } from "../ContextMenu/colorCommand";
import { SYMBOLS, EMOTICONS } from "../ContextMenu/helperSymbols";

// The phone's input helper (#208): a panel docked under the text box, above
// the keyboard, in three rows. The first picks colours, symbols or emoticons
// and closes; the second holds the colour switches (foreground/background,
// bold, blink, reset) or the symbol or emoticon groups; the third scrolls
// sideways through the swatches, symbols or emoticons. A tap inserts at the
// caret. Every press is kept from taking the focus (pointer/mouse down
// default prevented) so the text box keeps the caret and the keyboard stays
// up.
//
// onCmdSend(cmd): the code as sendColorCommand builds it (\x15 for ESC), the
// same call the desktop helper makes. onReset(): the reset code.
// onInsert(text): a symbol or an emoticon.
// What the inserted ␛ is, where the codes are made.
const noteStyle = {
  fontSize: "var(--mantine-font-size-xs)",
  color: "var(--mantine-color-dimmed)",
  lineHeight: 1.3,
};
const SWATCHES = Array.from({ length: 16 }, (_, n) => n);

const keepFocus = (event) => event.preventDefault();

const panelStyle = {
  display: "flex",
  flexDirection: "column",
  // The text box gives up its room instead: every row stays whole.
  flexShrink: 0,
  gap: 6,
  // The same room above its border as the tools row has over the text box
  // (the page's xs gap), so that row sits evenly between the two.
  marginTop: "var(--mantine-spacing-xs)",
  padding: "6px 0 2px",
  borderTop: "1px solid var(--mantine-color-default-border)",
};
const rowStyle = { display: "flex", alignItems: "center", gap: 6 };
const scrollRowStyle = { ...rowStyle, overflowX: "auto" };
const itemStyle = {
  flex: "none",
  minHeight: 34,
  padding: "0 8px",
  borderRadius: 4,
  border: "1px solid var(--mantine-color-default-border)",
  background: "transparent",
  color: "inherit",
  fontSize: 16,
  whiteSpace: "pre",
};
const buttonStyle = (on) => ({
  flex: "none",
  minHeight: 32,
  padding: "0 10px",
  borderRadius: 4,
  border: "1px solid var(--mantine-color-default-border)",
  background: on ? "var(--mantine-primary-color-filled)" : "transparent",
  color: on ? "var(--mantine-color-white)" : "inherit",
  fontSize: 14,
});
const swatchStyle = {
  flex: "none",
  width: 34,
  height: 34,
  padding: 0,
  borderRadius: 4,
  border: "1px solid var(--mantine-color-default-border)",
};

const firstGroup = (table) => Object.keys(table)[0];

export const MobileColorHelper = ({
  onCmdSend,
  onReset,
  onInsert,
  onClose,
}) => {
  // "colors" | "symbols" | "emoticons"
  const [tab, setTab] = useState("colors");
  const [symGroup, setSymGroup] = useState(firstGroup(SYMBOLS));
  const [emoGroup, setEmoGroup] = useState(firstGroup(EMOTICONS));
  const [layer, setLayer] = useState("foreground");
  const [bold, setBold] = useState(false);
  const [blink, setBlink] = useState(false);
  const background = layer === "background";

  const pick = (n) => {
    if (background)
      sendColorCommand(
        { fg: 7, bg: n, isBlink: false },
        onCmdSend,
        "background",
      );
    // Bold is the bright half of the palette (the code's "1;").
    else
      sendColorCommand(
        { fg: bold && n < 8 ? n + 8 : n, bg: 0, isBlink: blink },
        onCmdSend,
        "foreground",
      );
  };

  const toggle = (value, label, on, set) => (
    <button
      type="button"
      aria-pressed={on}
      style={buttonStyle(on)}
      onClick={() => set(value)}
    >
      {label}
    </button>
  );

  const tabButton = (value, label) => (
    <button
      type="button"
      aria-pressed={tab === value}
      style={buttonStyle(tab === value)}
      onClick={() => setTab(value)}
    >
      {label}
    </button>
  );

  const groupRow = (table, prefix, group, setGroup) => (
    <div style={scrollRowStyle}>
      {Object.keys(table).map((g) => (
        <button
          key={g}
          type="button"
          aria-pressed={g === group}
          style={buttonStyle(g === group)}
          onClick={() => setGroup(g)}
        >
          {i18n(`${prefix}_${g}`)}
        </button>
      ))}
    </div>
  );

  const itemRow = (items) => (
    <div style={scrollRowStyle} data-testid="composeHelperItems">
      {items.map((it, index) => (
        <button
          key={index}
          type="button"
          style={itemStyle}
          onClick={() => onInsert(it)}
        >
          {it}
        </button>
      ))}
    </div>
  );

  return (
    <div
      data-testid="composeColorHelper"
      style={panelStyle}
      // Touch and mouse both: the browser's focus change follows either.
      onPointerDown={keepFocus}
      onMouseDown={keepFocus}
    >
      <div style={rowStyle}>
        {tabButton("colors", i18n("colorTitle"))}
        {tabButton("symbols", i18n("symTitle"))}
        {tabButton("emoticons", i18n("emoTitle"))}
        <button
          type="button"
          aria-label={i18n("composePage_helperClose")}
          style={{ ...buttonStyle(false), marginLeft: "auto" }}
          onClick={onClose}
        >
          ✕
        </button>
      </div>
      {tab === "colors" && (
        <>
          <div style={scrollRowStyle}>
            <button
              type="button"
              aria-pressed={!background}
              style={buttonStyle(!background)}
              onClick={() => setLayer("foreground")}
            >
              {i18n("composePage_helperFg")}
            </button>
            <button
              type="button"
              aria-pressed={background}
              style={buttonStyle(background)}
              onClick={() => setLayer("background")}
            >
              {i18n("composePage_helperBg")}
            </button>
            {toggle(!bold, i18n("composePage_helperBold"), bold, setBold)}
            {toggle(!blink, i18n("composePage_helperBlink"), blink, setBlink)}
            <button type="button" style={buttonStyle(false)} onClick={onReset}>
              {i18n("composePage_helperReset")}
            </button>
          </div>
          <div style={scrollRowStyle}>
            {SWATCHES.map((n) => {
              // PTT has no bright background: swatches 8-15 only work as foreground.
              const off = background && n > 7;
              return (
                <button
                  key={n}
                  type="button"
                  className={"b" + n}
                  disabled={off}
                  data-color={n}
                  aria-label={i18n("composePage_helperSwatch").replace(
                    "#n#",
                    n,
                  )}
                  style={{ ...swatchStyle, opacity: off ? 0.25 : 1 }}
                  onClick={() => pick(n)}
                />
              );
            })}
          </div>
          <div style={noteStyle}>{i18n("composePage_colorNote")}</div>
        </>
      )}
      {tab === "symbols" && (
        <>
          {groupRow(SYMBOLS, "symTitle", symGroup, setSymGroup)}
          {itemRow(SYMBOLS[symGroup])}
        </>
      )}
      {tab === "emoticons" && (
        <>
          {groupRow(EMOTICONS, "emoTitle", emoGroup, setEmoGroup)}
          {itemRow(EMOTICONS[emoGroup])}
        </>
      )}
    </div>
  );
};

export default MobileColorHelper;
