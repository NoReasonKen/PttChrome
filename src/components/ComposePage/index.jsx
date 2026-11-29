import {
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef,
  useId,
  lazy,
  Suspense,
} from "react";
import {
  Modal,
  Textarea,
  TextInput,
  Button,
  Group,
  Stack,
  Text,
  Alert,
  Select,
  SegmentedControl,
  Checkbox,
  Drawer,
  Box,
} from "@mantine/core";
import { i18n } from "../../js/i18n";
import {
  toEditorKeys,
  fitsLineLimit,
  marksToEsc,
  escToMarks,
  replyTitle,
  MAX_EDIT_LINE,
  MAX_EDIT_LINE_LARGE,
} from "../../js/compose_text";
import {
  composeDraftKey,
  readComposeDraft,
  writeComposeDraft,
  clearComposeDraft,
} from "../../js/compose_draft";
import { composeKindKey, isMailKind, isReplyKind } from "../../js/compose_kind";
import { USER_ID_RE } from "../../js/user_list";
import { useDialogBack } from "../useDialogBack";
import MobileColorHelper from "./MobileColorHelper";
import { useReplyQuote } from "./useReplyQuote";

const InputHelperModal = lazy(() => import("../ContextMenu/InputHelperModal"));

// The writing page for a reply or a new post (#208). The reader writes here
// while PTT sits idle; nothing is sent from this page. Send hands the finished
// text and choices to the compose session (onSend), which answers PTT's
// prompts and types the text into PTT's editor.
//
// request (from the compose session's probe):
//   kind          'reply', 'post', 'mail' (new mail) or 'mailReply'
//   board         the board name (board kinds)
//   recipient     the PTT id: typed by the reader (mail), read-only (mailReply)
//   aid           the article's AID (reply), for the draft key
//   title         the article's title (reply)
//   categories    the board's category labels (post), in PTT's order
//   mailAllowed   the destination prompt offers the author's mailbox (reply)
//   largeBoard    the board allows long posts (MAX_EDIT_LINE_LARGE)
//
// onSend({ kind, draftKey, title, text, category, destination, signature }),
// plus recipient and keepCopy (a boolean: keep a copy in my mailbox) for the
// mail kinds:
//   text          with colour codes as ESC (compose_text.toEditorKeys input)
//   category      '0' none, or the 1-based number of the label (post)
//   destination   'board' or 'both' (reply)
//   signature     'default' (PTT's own default), '0' none, '1'-'9', 'x' random
// The draft stays until the caller clears it after a successful send
// (clearComposeDraft(draftKey)); cancelling asks first (keep, discard or continue); keeping leaves it.

const SIGNATURES = [
  "default",
  "0",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "x",
];

// The soft keyboard floats over the page: App._onVisualViewport writes its
// height to --vv-kb-inset (also for a textarea inside a dialog, and from the
// APK's native report), so the page watches that variable.
const KB_INSET_VAR = "--vv-kb-inset";
const readKeyboardInset = () => {
  try {
    return (
      parseFloat(
        document.documentElement.style.getPropertyValue(KB_INSET_VAR),
      ) || 0
    );
  } catch {
    return 0;
  }
};

function useKeyboardUp(enabled) {
  const [up, setUp] = useState(() => enabled && readKeyboardInset() > 0);
  useEffect(() => {
    if (!enabled) {
      setUp(false);
      return undefined;
    }
    const sync = () => setUp(readKeyboardInset() > 0);
    sync();
    // The variable is an inline style on <html>: a style mutation is the one
    // signal that works for the web (visualViewport) and the APK (native IME).
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style"],
    });
    return () => observer.disconnect();
  }, [enabled]);
  return up;
}

// A tap on a tool must not move the focus: the keyboard stays up and the caret stays.
const keepFocus = (event) => event.preventDefault();

const replaceI18n = (id, replacements) =>
  i18n(id)
    .split(/#(\S+)#/gi)
    .map((it, index) =>
      index % 2 === 1 && it in replacements ? replacements[it] : it,
    )
    .join("");

const signatureLabel = (value) => {
  if (value === "default") return i18n("composePage_sigDefault");
  if (value === "0") return i18n("composePage_sigNone");
  if (value === "x") return i18n("composePage_sigRandom");
  return replaceI18n("composePage_sigN", { n: value });
};

function initialForm(request, draft) {
  const replyLike = isReplyKind(request.kind);
  const base = {
    title: replyLike ? replyTitle(request.title) : "",
    text: "",
    category: "0",
    destination: "board",
    signature: "default",
  };
  if (isMailKind(request.kind)) {
    base.recipient = request.recipient || "";
    base.keepCopy = false;
  }
  if (draft)
    return {
      ...base,
      ...draft,
      // A reply's recipient is the mail's author, not whatever a draft holds.
      ...(request.kind === "mailReply" ? { recipient: base.recipient } : null),
      destination:
        draft.destination === "both" && request.mailAllowed ? "both" : "board",
    };
  return base;
}

// Which field takes the focus when the page opens: the first empty one above
// the text (a reply starts on the text).
function openFocus(request, form) {
  if (isReplyKind(request.kind)) return "text";
  if (request.kind === "mail" && !String(form.recipient || "").trim())
    return "recipient";
  if (!String(form.title || "").trim()) return "title";
  return "text";
}

export const ComposePage = ({
  mobile,
  pttchrome,
  show,
  request,
  imageUpload,
  onCancel,
  onSend,
  quote,
  onQuote,
}) => {
  const req = request || { kind: "post" };
  // A board reply or a mail reply: PTT's quote, the Re: title.
  const replyLike = isReplyKind(req.kind);
  const boardReply = req.kind === "reply";
  const mail = isMailKind(req.kind);
  const draftKey = useMemo(
    () =>
      composeDraftKey({
        kind: req.kind,
        board: req.board,
        aid: req.aid,
        title: req.title,
        recipient: req.recipient,
      }),
    [req.kind, req.board, req.aid, req.title, req.recipient],
  );

  const [form, setForm] = useState(() => initialForm(req, null));
  const formRef = useRef(form);
  formRef.current = form;
  // Asking for the quote mode comes first for a new reply; a restored draft
  // already has its text.
  const [askQuote, setAskQuote] = useState(false);
  const [restored, setRestored] = useState(false);
  const [helperOpen, setHelperOpen] = useState(false);
  // The send options step (category, destination, signature) opens on send.
  const [sendOpen, setSendOpen] = useState(false);
  // A post with no title yet opens on the title (a new mail with no recipient,
  // on the recipient): the soft keyboard pushes the page, so those fields
  // would otherwise be out of view.
  const [focusField, setFocusField] = useState(() =>
    openFocus(req, initialForm(req, null)),
  );
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [textFocused, setTextFocused] = useState(false);
  const textareaRef = useRef(null);
  const caretRef = useRef(null);

  // While the keyboard is up and the text has the focus, the fields above the
  // text fold away so the text gets the room.
  const keyboardUp = useKeyboardUp(!!mobile && show);
  const compact = !!mobile && keyboardUp && textFocused;

  // Cancel, Back and Escape ask first when there is text; an empty page just
  // closes. The draft is already saved on every change.
  const confirmOpenRef = useRef(false);
  confirmOpenRef.current = confirmOpen;
  const requestCancel = useCallback(() => {
    if (confirmOpenRef.current) return;
    if (formRef.current.text.trim()) setConfirmOpen(true);
    else onCancel();
  }, [onCancel]);
  const keepDraft = useCallback(() => {
    setConfirmOpen(false);
    onCancel();
  }, [onCancel]);
  const discardDraft = useCallback(() => {
    clearComposeDraft(draftKey);
    setConfirmOpen(false);
    onCancel();
  }, [draftKey, onCancel]);
  const continueEditing = useCallback(() => setConfirmOpen(false), []);

  useDialogBack(pttchrome, show, requestCancel);
  // Registered after the page's own entry, so Back reaches it first.
  useDialogBack(pttchrome, show && confirmOpen, continueEditing);

  // The page stays mounted across opens: load the draft, or start afresh, each
  // time it opens or its target changes.
  useEffect(() => {
    if (!show) return;
    const draft = readComposeDraft(draftKey);
    setForm(initialForm(req, draft));
    setRestored(!!draft);
    setAskQuote(!draft && replyLike);
    setFocusField(openFocus(req, initialForm(req, draft)));
    setSendOpen(false);
    setHelperOpen(false);
    setConfirmOpen(false);
    setTextFocused(false);
    // req is read only at open; draftKey covers the target.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show, draftKey]);

  // Every change is saved as it happens (no debounce: closing the page or the
  // app must not lose the last keystrokes).
  const update = useCallback(
    (patch) => {
      const next = { ...formRef.current, ...patch };
      formRef.current = next;
      setForm(next);
      setRestored(false);
      // A mail draft keeps recipient and keepCopy (they are in the form).
      writeComposeDraft({
        key: draftKey,
        kind: req.kind,
        board: req.board,
        ...next,
      });
    },
    [draftKey, req.kind, req.board],
  );

  const onDiscardDraft = useCallback(() => {
    clearComposeDraft(draftKey);
    const fresh = initialForm(req, null);
    formRef.current = fresh;
    setForm(fresh);
    setRestored(false);
    setAskQuote(replyLike);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, replyLike]);

  // Insert at the caret (symbols, colour codes, uploaded image links, quotes).
  const insertAtCursor = useCallback(
    (chunk) => {
      const el = textareaRef.current;
      const prev = formRef.current.text;
      const start =
        el && el.selectionStart != null ? el.selectionStart : prev.length;
      const end = el && el.selectionEnd != null ? el.selectionEnd : prev.length;
      caretRef.current = start + chunk.length;
      update({ text: prev.slice(0, start) + chunk + prev.slice(end) });
    },
    [update],
  );

  // The caret moves after the commit; set earlier, the re-render resets it.
  useEffect(() => {
    const caret = caretRef.current;
    if (caret == null) return;
    caretRef.current = null;
    const el = textareaRef.current;
    if (!el || !el.setSelectionRange) return;
    el.focus();
    el.setSelectionRange(caret, caret);
  }, [form.text]);

  // PTT's own quote (quote, onQuote: the compose controller's fetch).
  const replyQuote = useReplyQuote({
    show,
    quote,
    onQuote,
    formRef,
    formText: form.text,
    update,
    textareaRef,
    caretRef,
    insertAtCursor,
  });
  const onChooseQuote = useCallback(
    (mode) => {
      setAskQuote(false);
      replyQuote.choose(mode);
    },
    [replyQuote.choose],
  );

  const uploadEnabled = !!(
    imageUpload &&
    imageUpload.enabled &&
    imageUpload.enabled()
  );
  useEffect(() => {
    if (!show || !uploadEnabled) return undefined;
    const target = { insert: (url) => insertAtCursor(url) };
    imageUpload.setInsertTarget(target);
    return () => imageUpload.clearInsertTarget(target);
  }, [show, uploadEnabled, imageUpload, insertAtCursor]);

  const onPaste = useCallback(
    (event) => {
      if (uploadEnabled) imageUpload.tryClipboardImage(event);
    },
    [uploadEnabled, imageUpload],
  );

  const parsed = useMemo(
    () => toEditorKeys(marksToEsc(form.text)),
    [form.text],
  );
  const maxLines = req.largeBoard ? MAX_EDIT_LINE_LARGE : MAX_EDIT_LINE;
  const tooManyLines = !fitsLineLimit(parsed.lines.length, req.largeBoard);
  const recipientValue = String(form.recipient || "").trim();
  const recipientValid = !mail || USER_ID_RE.test(recipientValue);
  const canSend =
    !askQuote &&
    recipientValid &&
    !replyQuote.waiting &&
    !!form.title.trim() &&
    !!form.text.trim() &&
    !tooManyLines;

  // Send validates first, then opens the options step; the step's confirm sends.
  const trySend = useCallback(() => {
    if (!canSend) return;
    setSendOpen(true);
  }, [canSend]);

  const doSend = useCallback(() => {
    setSendOpen(false);
    if (!canSend) return;
    const f = formRef.current;
    onSend({
      kind: req.kind,
      draftKey,
      title: f.title.trim(),
      text: marksToEsc(f.text),
      category: replyLike ? "0" : f.category,
      destination: boardReply ? f.destination : "board",
      signature: f.signature,
      ...(mail
        ? {
            recipient: String(f.recipient || "").trim(),
            keepCopy: !!f.keepCopy,
          }
        : null),
    });
  }, [canSend, onSend, req.kind, draftKey, replyLike, boardReply, mail]);

  const backToEdit = useCallback(() => setSendOpen(false), []);
  useDialogBack(pttchrome, show && sendOpen, backToEdit);

  const onSubmit = useCallback(
    (event) => {
      event.preventDefault();
      trySend();
    },
    [trySend],
  );

  // Ctrl+Enter (⌘+Enter) sends, as in the long comment box; Enter inside the
  // text is a new line, and an Enter that belongs to the IME is left alone.
  const onKeyDown = useCallback(
    (event) => {
      if (event.key !== "Enter" || (!event.ctrlKey && !event.metaKey)) return;
      if (event.nativeEvent?.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      trySend();
    },
    [trySend],
  );

  const formId = "composeForm" + useId().replace(/:/g, "");
  const categories = req.categories || [];

  const actions = (
    <Group justify="space-between" wrap="nowrap" data-testid="composeActions">
      <Button variant="default" onClick={requestCancel}>
        {i18n("composePage_cancel")}
      </Button>
      <Text fw={600} truncate>
        {i18n(composeKindKey(req.kind, "title"))}
        {mail
          ? recipientValue
            ? " · " + recipientValue
            : ""
          : req.board
            ? " · " + req.board
            : ""}
      </Text>
      <Button
        type="submit"
        form={formId}
        disabled={!canSend}
        aria-keyshortcuts="Control+Enter Meta+Enter"
      >
        {i18n("composePage_send")}
      </Button>
    </Group>
  );

  const sendOptions = (
    <Stack gap="xs">
      {req.kind === "post" && categories.length > 0 && (
        <Select
          label={i18n("composePage_category")}
          name="composeCategory"
          value={form.category}
          allowDeselect={false}
          onChange={(value) => update({ category: value || "0" })}
          data={[
            { value: "0", label: i18n("composePage_categoryNone") },
            ...categories.map((label, i) => ({
              value: String(i + 1),
              label: i + 1 + ". " + label,
            })),
          ]}
        />
      )}
      {boardReply && req.mailAllowed && (
        <Stack gap={4}>
          <Text size="sm">{i18n("composePage_destination")}</Text>
          <SegmentedControl
            name="composeDestination"
            value={form.destination}
            onChange={(value) => update({ destination: value })}
            data={[
              { value: "board", label: i18n("composePage_destBoard") },
              { value: "both", label: i18n("composePage_destBoth") },
            ]}
          />
        </Stack>
      )}
      <Select
        label={i18n("composePage_signature")}
        name="composeSignature"
        value={form.signature}
        allowDeselect={false}
        onChange={(value) => update({ signature: value || "default" })}
        data={SIGNATURES.map((value) => ({
          value,
          label: signatureLabel(value),
        }))}
      />
      {mail && (
        <Checkbox
          label={i18n("composePage_keepCopy")}
          name="composeKeepCopy"
          checked={!!form.keepCopy}
          onChange={(event) =>
            update({ keepCopy: event.currentTarget.checked })
          }
        />
      )}
    </Stack>
  );

  const tools = (
    <Group gap={6} data-testid="composeTools">
      {replyLike && (
        <>
          <Button
            onMouseDown={keepFocus}
            onPointerDown={keepFocus}
            variant="default"
            size="compact-sm"
            onClick={() => replyQuote.insert("quote")}
          >
            {i18n("composePage_insertQuote")}
          </Button>
          <Button
            onMouseDown={keepFocus}
            onPointerDown={keepFocus}
            variant="default"
            size="compact-sm"
            onClick={() => replyQuote.insert("all")}
          >
            {i18n("composePage_insertQuoteAll")}
          </Button>
        </>
      )}
      <Button
        onMouseDown={keepFocus}
        onPointerDown={keepFocus}
        variant="default"
        size="compact-sm"
        onClick={() => setHelperOpen((v) => !v)}
      >
        {i18n(mobile ? "composePage_colorsOnly" : "composePage_colors")}
      </Button>
      {uploadEnabled && (
        <Button
          onMouseDown={keepFocus}
          onPointerDown={keepFocus}
          variant="default"
          size="compact-sm"
          onClick={() => imageUpload.openFilePicker()}
        >
          {i18n("composePage_upload")}
        </Button>
      )}
    </Group>
  );

  const sendBody = (
    <Stack gap="sm" data-testid="composeSendStep">
      {sendOptions}
      <Button data-autofocus onClick={doSend}>
        {i18n("composePage_sendConfirm")}
      </Button>
      <Button variant="default" onClick={backToEdit}>
        {i18n("composePage_backToEdit")}
      </Button>
    </Stack>
  );
  // A bottom sheet on the phone (reachable by thumb), a modal on desktop.
  const sendStepProps = {
    opened: show && sendOpen,
    onClose: backToEdit,
    title: i18n("composePage_sendTitle"),
    closeOnClickOutside: false,
    withCloseButton: false,
  };
  const sendStep = mobile ? (
    <Drawer {...sendStepProps} position="bottom" size="auto">
      {sendBody}
    </Drawer>
  ) : (
    <Modal {...sendStepProps} centered size="sm">
      {sendBody}
    </Modal>
  );

  const body = askQuote ? (
    <Stack gap="sm" data-testid="composeQuoteAsk">
      <Text size="sm">{i18n("composePage_quoteAsk")}</Text>
      <Group gap="xs">
        <Button onClick={() => onChooseQuote("quote")}>
          {i18n("composePage_quote")}
        </Button>
        <Button variant="default" onClick={() => onChooseQuote("none")}>
          {i18n("composePage_quoteNone")}
        </Button>
        <Button variant="default" onClick={() => onChooseQuote("all")}>
          {i18n("composePage_quoteAll")}
        </Button>
      </Group>
    </Stack>
  ) : (
    <Stack gap="xs" style={mobile ? { flex: 1, minHeight: 0 } : undefined}>
      <Box display={compact ? "none" : undefined}>
        {mail && (
          <TextInput
            data-autofocus={focusField === "recipient" || undefined}
            label={i18n("composePage_recipient")}
            placeholder={i18n("composePage_recipientPlaceholder")}
            name="composeRecipient"
            value={form.recipient || ""}
            readOnly={req.kind === "mailReply"}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            mb="xs"
            error={
              req.kind === "mail" && recipientValue && !recipientValid
                ? i18n("composePage_recipientInvalid")
                : undefined
            }
            onChange={(event) => update({ recipient: event.target.value })}
          />
        )}
        <TextInput
          data-autofocus={focusField === "title" || undefined}
          label={i18n("composePage_subject")}
          name="composeTitle"
          value={form.title}
          onChange={(event) => update({ title: event.target.value })}
          leftSection={
            !replyLike &&
            form.category !== "0" &&
            categories[form.category - 1] ? (
              <Text size="sm" c="dimmed" data-testid="composeCategoryPrefix">
                [{categories[form.category - 1]}]
              </Text>
            ) : null
          }
          leftSectionWidth={
            !replyLike && form.category !== "0" ? 64 : undefined
          }
        />
      </Box>
      {replyQuote.status}
      <Textarea
        data-autofocus={focusField === "text" || undefined}
        ref={textareaRef}
        label={i18n("composePage_text")}
        name="composeText"
        // Desktop grows with the text; the phone's box fills the room above the
        // keyboard and scrolls inside, so the caret line stays visible.
        autosize={!mobile}
        minRows={mobile ? 3 : 14}
        maxRows={mobile ? undefined : 28}
        value={form.text}
        onChange={(event) => update({ text: event.target.value })}
        onPaste={onPaste}
        onFocus={() => setTextFocused(true)}
        onBlur={() => setTextFocused(false)}
        styles={
          mobile
            ? {
                root: {
                  flex: 1,
                  // Keeps a few lines when the room above the keyboard is small; the
                  // page body scrolls instead. The colour helper's two rows take
                  // some of them.
                  minHeight: helperOpen ? "3rem" : "6rem",
                  display: "flex",
                  flexDirection: "column",
                },
                wrapper: { flex: 1, minHeight: 0 },
                input: {
                  fontFamily: "monospace",
                  height: "100%",
                  resize: "none",
                },
              }
            : { input: { fontFamily: "monospace" } }
        }
      />
      {restored && (
        <Group gap="xs" align="center" data-testid="composeDraftNote">
          <Text size="xs" c="dimmed">
            {i18n("composePage_draftNote")}
          </Text>
          <Button size="compact-xs" variant="subtle" onClick={onDiscardDraft}>
            {i18n("composePage_draftDiscard")}
          </Button>
        </Group>
      )}
      {parsed.dropped.length > 0 && (
        <Alert color="yellow" variant="light" data-testid="composeDropped">
          {replaceI18n("composePage_dropped", {
            chars: Array.from(new Set(parsed.dropped)).join(" "),
          })}
        </Alert>
      )}
      {parsed.longLines.length > 0 && (
        <Text size="xs" c="dimmed" data-testid="composeLongLines">
          {replaceI18n("composePage_longLines", { n: parsed.longLines.length })}
        </Text>
      )}
      {tooManyLines && (
        <Alert color="red" variant="light" data-testid="composeTooManyLines">
          {replaceI18n("composePage_tooManyLines", {
            n: parsed.lines.length,
            max: maxLines,
          })}
        </Alert>
      )}
      {tools}
      {/* The phone's colour helper carries this note itself. */}
      {!mobile && (
        <Text size="xs" c="dimmed">
          {i18n("composePage_colorNote")}
        </Text>
      )}
    </Stack>
  );

  // The helper panel sits outside the Modal: inside, the Modal's transformed
  // content would become the reference of its fixed position.
  return (
    <>
      <Modal
        opened={show}
        onClose={requestCancel}
        closeOnEscape={!confirmOpen && !sendOpen}
        fullScreen={mobile}
        size="xl"
        withCloseButton={false}
        // A tap outside (or on the image upload layer, another React root) must
        // not throw away what was written; leaving is the cancel button or back.
        closeOnClickOutside={false}
        padding={mobile ? "sm" : "md"}
        // The phone page is exactly the area above the keyboard (the layout
        // does not shrink for it) and never reaches above the screen top.
        styles={
          mobile
            ? {
                content: {
                  height: "calc(100dvh - var(--vv-kb-inset, 0px))",
                  maxHeight: "calc(100dvh - var(--vv-kb-inset, 0px))",
                  display: "flex",
                  flexDirection: "column",
                  overflow: "hidden",
                },
                body: {
                  flex: 1,
                  minHeight: 0,
                  display: "flex",
                  flexDirection: "column",
                  overflowY: "auto",
                },
              }
            : undefined
        }
      >
        <form
          id={formId}
          onSubmit={onSubmit}
          onKeyDown={onKeyDown}
          style={
            mobile
              ? {
                  flex: 1,
                  minHeight: 0,
                  display: "flex",
                  flexDirection: "column",
                }
              : undefined
          }
        >
          <Stack
            gap="sm"
            style={mobile ? { flex: 1, minHeight: 0 } : undefined}
          >
            {actions}
            {body}
          </Stack>
        </form>
        {mobile && helperOpen && (
          <MobileColorHelper
            onCmdSend={(cmd) =>
              insertAtCursor(escToMarks(cmd.split("\x15").join("\x1b")))
            }
            onReset={() => insertAtCursor(escToMarks("\x1b[m"))}
            onInsert={insertAtCursor}
            onClose={() => setHelperOpen(false)}
          />
        )}
      </Modal>
      {sendStep}
      <Modal
        opened={show && confirmOpen}
        onClose={continueEditing}
        title={i18n("composePage_confirmTitle")}
        centered
        size="sm"
        withCloseButton={false}
        closeOnClickOutside={false}
      >
        <Stack gap="sm" data-testid="composeConfirm">
          <Text size="sm">{i18n("composePage_confirmText")}</Text>
          <Button onClick={keepDraft}>{i18n("composePage_keepDraft")}</Button>
          <Button variant="default" onClick={discardDraft}>
            {i18n("composePage_discardDraft")}
          </Button>
          <Button variant="default" onClick={continueEditing}>
            {i18n("composePage_continueEditing")}
          </Button>
        </Stack>
      </Modal>
      <Suspense fallback={null}>
        {show && helperOpen && !mobile && (
          <InputHelperModal
            show={helperOpen}
            initialPos={mobile ? { top: 56, left: 8 } : undefined}
            onHide={() => setHelperOpen(false)}
            onReset={() => insertAtCursor(escToMarks("\x1b[m"))}
            onCmdSend={(cmd) =>
              insertAtCursor(escToMarks(cmd.split("\x15").join("\x1b")))
            }
            onConvSend={(value) => insertAtCursor(value)}
          />
        )}
      </Suspense>
    </>
  );
};

export default ComposePage;
