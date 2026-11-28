import { useState } from "react";
import { i18n } from "../../js/i18n";
import { sendColorCommand } from "../ContextMenu/colorCommand";

// The phone's colour helper (#208): a panel docked under the text box, above
// the keyboard, in two rows: foreground/background, bold, blink, reset, close;
// then the 16 swatches. A tap inserts the code at the caret. Every press is
// kept from taking the focus (pointer/mouse down default prevented) so the
// text box keeps the caret and the keyboard stays up.
//
// onCmdSend(cmd): the code as sendColorCommand builds it (\x15 for ESC), the
// same call the desktop helper makes. onReset(): the reset code.
const SWATCHES = Array.from({ length: 16 }, (_, n) => n);

const keepFocus = (event) => event.preventDefault();

const panelStyle = {
  display: "flex",
  flexDirection: "column",
  // The text box gives up its room instead: both rows stay whole.
  flexShrink: 0,
  gap: 6,
  padding: "6px 0 2px",
  borderTop: "1px solid var(--mantine-color-default-border)",
};
const rowStyle = { display: "flex", alignItems: "center", gap: 6 };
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

export const MobileColorHelper = ({ onCmdSend, onReset, onClose }) => {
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

  return (
    <div
      data-testid="composeColorHelper"
      style={panelStyle}
      // Touch and mouse both: the browser's focus change follows either.
      onPointerDown={keepFocus}
      onMouseDown={keepFocus}
    >
      <div style={rowStyle}>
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
        <button
          type="button"
          aria-label={i18n("composePage_helperClose")}
          style={{ ...buttonStyle(false), marginLeft: "auto" }}
          onClick={onClose}
        >
          ✕
        </button>
      </div>
      <div style={{ ...rowStyle, overflowX: "auto" }}>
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
              aria-label={i18n("composePage_helperSwatch").replace("#n#", n)}
              style={{ ...swatchStyle, opacity: off ? 0.25 : 1 }}
              onClick={() => pick(n)}
            />
          );
        })}
      </div>
    </div>
  );
};

export default MobileColorHelper;
