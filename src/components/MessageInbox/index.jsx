import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { i18n } from "../../js/i18n";
import { MESSAGE_INBOX_ID, isMessageInboxTarget } from "../../js/message_inbox";
import "./MessageInbox.css";

// 通知（水球、系統廣播、新信）的鈴鐺＋清單（邏輯在 js/message_inbox.js，設計見 docs/message-inbox.md）。
// 狀態只從 pttchrome.messageInbox.onChange 來，這裡照畫。還沒收到任何一則就不畫
// （平常畫面上什麼都不多）。
//
// 位置：桌機貼視窗右上角（文章工具側欄展開時讓到它左邊）；手機放進 App Bar 右端
// （MobileAppBar 以 inline 渲染，浮動版在手機上不畫）。The writing page covers
// both, so it shows its own (placement "compose", in its action row, #325):
// the new-mail item is tappable from there too.
//
// The new-mail item opens the mailbox list (inbox.openMail → js/mail_jump.js).
// It is one item, with the newest mails' unread count once known, and Clear
// leaves it (#325): 清空 shows only with other items to clear.
//
// 不是 modal：焦點留在 #t，鍵盤照常送 PTT。事件規則同其他浮層：mousedown
// preventDefault（不搶 #t 焦點）、mousedown／mouseup／click stopPropagation（App 的
// 滑鼠入口在 window）；滾輪由 App._onUploadLayer 放過（它認 #messageInbox）。
const keepFocus = (e) => {
  e.preventDefault();
  e.stopPropagation();
};
const swallow = (e) => {
  e.stopPropagation();
};

const fmt = (key, vars) =>
  String(i18n(key) || "").replace(/\{(\w+)\}/g, (m, k) =>
    vars && vars[k] != null ? String(vars[k]) : m,
  );

const pad2 = (n) => (n < 10 ? "0" : "") + n;
const clock = (ms) => {
  const d = new Date(ms);
  return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
};

function Button({ className, onClick, children, ...rest }) {
  return (
    <button
      type="button"
      className={className}
      onMouseDown={keepFocus}
      onMouseUp={swallow}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      {...rest}
    >
      {children}
    </button>
  );
}

export const MessageInbox = ({ pttchrome, inline = false, placement }) => {
  const compose = placement === "compose";
  const inbox = pttchrome && pttchrome.messageInbox;
  const [state, setState] = useState(() => (inbox ? inbox.state : null));
  const [mobile, setMobile] = useState(() => !!(pttchrome && pttchrome.mobile));
  const [toolsWidth, setToolsWidth] = useState(0);

  useEffect(() => {
    if (!inbox || typeof inbox.onChange !== "function") return undefined;
    return inbox.onChange((s) => setState(s));
  }, [inbox]);

  useEffect(() => {
    if (!pttchrome || typeof pttchrome.onMobileChange !== "function")
      return undefined;
    setMobile(!!pttchrome.mobile);
    return pttchrome.onMobileChange((m) => setMobile(!!m));
  }, [pttchrome]);

  // 文章工具側欄佔住右邊時，鈴鐺讓到它左邊（不蓋住側欄的收合鈕）。
  useEffect(() => {
    const tools = pttchrome && pttchrome.articleTools;
    if (inline || compose || !tools || typeof tools.onChange !== "function")
      return undefined;
    return tools.onChange((s) =>
      setToolsWidth(s && s.visible && !s.collapsed ? s.width || 0 : 0),
    );
  }, [pttchrome, inline, compose]);

  // 點清單外面就收起（不吞那一下：該點到什麼照常點到）。
  const open = !!(state && state.open);
  // The writing page's panel hangs under its bell, whose place moves with the
  // action row: fixed to the screen's right edge (width capped to the viewport
  // in CSS), so it is always fully on screen (#325).
  const rootRef = useRef(null);
  const panelRef = useRef(null);
  const [panelStyle, setPanelStyle] = useState(undefined);
  useLayoutEffect(() => {
    if (!compose || !open) {
      setPanelStyle(undefined);
      return undefined;
    }
    const place = () => {
      const root = rootRef.current;
      if (!root) return;
      const top = Math.round(root.getBoundingClientRect().bottom) + 6;
      setPanelStyle({
        position: "fixed",
        top,
        right: 8,
        left: "auto",
        maxHeight: Math.max(120, window.innerHeight - top - 8),
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [compose, open]);
  useEffect(() => {
    if (!open || !inbox) return undefined;
    const onDown = (e) => {
      if (!isMessageInboxTarget(e.target)) inbox.setOpen(false);
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("touchstart", onDown, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("touchstart", onDown, true);
    };
  }, [open, inbox]);

  if (!state) return null;
  const newMail = !!state.mail;
  // New mail shows the bell even with no list item (the inbox off): a tap then
  // opens the mailbox directly.
  if (!state.items.length && !newMail) return null;
  if (!compose && inline !== mobile) return null;
  // The writing page's bell only appears with something new (or while open).
  if (compose && !open && !state.unread && !newMail) return null;

  const unread = state.unread;
  const baseLabel = unread
    ? fmt("inbox_open", { count: unread })
    : i18n("inbox_title");
  // The bell carries new mail by flashing only; the name says it for readers.
  const label = newMail
    ? i18n("mobileAppBar_newMail") + " · " + baseLabel
    : baseLabel;
  const style = inline || compose ? undefined : { right: 8 + toolsWidth };
  const placementClass = compose
    ? " messageInboxCompose"
    : inline
      ? " messageInboxInline"
      : "";

  return (
    <div
      id={compose ? undefined : MESSAGE_INBOX_ID}
      data-message-inbox=""
      ref={rootRef}
      className={"messageInbox" + placementClass}
      style={style}
      onMouseDown={keepFocus}
      onMouseUp={swallow}
      onClick={swallow}
    >
      <Button
        className="inboxBell"
        data-inbox-bell=""
        data-new-mail={newMail ? "" : undefined}
        aria-label={label}
        aria-expanded={open}
        title={label}
        onClick={() => (state.items.length ? inbox.toggle() : inbox.openMail())}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
          <path
            fill="currentColor"
            d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22zm7-6V11a7 7 0 0 0-5.5-6.84V3.5a1.5 1.5 0 0 0-3 0v.66A7 7 0 0 0 5 11v5l-2 2v1h18v-1l-2-2z"
          />
        </svg>
        {unread && !compose ? (
          <span className="inboxBadge" data-inbox-unread={unread}>
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
      </Button>
      {open ? (
        <section
          className="inboxPanel"
          ref={panelRef}
          style={panelStyle}
          role="dialog"
          aria-label={i18n("inbox_title")}
        >
          <header className="inboxHeader">
            <span className="inboxTitle">{i18n("inbox_title")}</span>
            {state.items.some((item) => item.kind !== "mail") ? (
              <Button
                className="inboxAction"
                data-inbox-clear=""
                onClick={() => inbox.clear()}
              >
                {i18n("inbox_clear")}
              </Button>
            ) : null}
          </header>
          <ol className="inboxList">
            {state.items.map((item) => (
              <li
                key={item.id}
                className={
                  "inboxItem" + (item.kind === "mail" ? " inboxItemMail" : "")
                }
                data-inbox-kind={item.kind}
                // The new-mail item is a tap target as a whole: it opens the
                // mailbox list (#325).
                {...(item.kind === "mail"
                  ? {
                      role: "button",
                      tabIndex: 0,
                      title: i18n("inbox_openMail_title"),
                      "data-inbox-open-mail": "",
                      onClick: (e) => {
                        e.stopPropagation();
                        inbox.openMail();
                      },
                      onKeyDown: (e) => {
                        if (e.key !== "Enter" && e.key !== " ") return;
                        e.preventDefault();
                        inbox.openMail();
                      },
                    }
                  : null)}
              >
                <div className="inboxMeta">
                  <span className="inboxFrom">
                    {item.kind === "broadcast"
                      ? i18n("inbox_broadcast")
                      : item.kind === "mail"
                        ? i18n("inbox_mail")
                        : item.from}
                  </span>
                  <time className="inboxTime">{clock(item.at)}</time>
                  {item.kind === "mail" ? (
                    <span className="inboxAction" aria-hidden="true">
                      {i18n("inbox_openMail")}
                    </span>
                  ) : null}
                  {inbox.canReply(item) ? (
                    <Button
                      className="inboxAction"
                      data-inbox-reply=""
                      title={fmt("inbox_reply_title", { id: item.from })}
                      onClick={() => inbox.reply(item)}
                    >
                      {i18n("inbox_reply")}
                    </Button>
                  ) : null}
                </div>
                <div className="inboxText">{item.text}</div>
                {item.kind === "mail" && item.recent ? (
                  <div className="inboxDetail" data-inbox-recent="">
                    {fmt("inbox_newMailRecent", {
                      count: item.recent.unread,
                      range: item.recent.range,
                    })}
                  </div>
                ) : null}
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </div>
  );
};

export default MessageInbox;
