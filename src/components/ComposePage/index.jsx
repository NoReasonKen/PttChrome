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
  Collapse,
} from "@mantine/core";
import { i18n } from "../../js/i18n";
import {
  buildQuote,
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
import { useDialogBack } from "../useDialogBack";

const InputHelperModal = lazy(() => import("../ContextMenu/InputHelperModal"));

// The writing page for a reply or a new post (#208). The reader writes here
// while PTT sits idle; nothing is sent from this page. Send hands the finished
// text and choices to the compose session (onSend), which answers PTT's
// prompts and types the text into PTT's editor.
//
// request (from the compose session's probe):
//   kind          'reply' or 'post'
//   board         the board name
//   aid           the article's AID (reply), for the draft key
//   title         the article's title (reply)
//   articleRows   the article as easy reading holds it (reply), for the quote
//   author        the article's author id (reply), when it has no header
//   categories    the board's category labels (post), in PTT's order
//   mailAllowed   the destination prompt offers the author's mailbox (reply)
//   largeBoard    the board allows long posts (MAX_EDIT_LINE_LARGE)
//
// onSend({ kind, draftKey, title, text, category, destination, signature }):
//   text          with colour codes as ESC (compose_text.toEditorKeys input)
//   category      '0' none, or the 1-based number of the label (post)
//   destination   'board' or 'both' (reply)
//   signature     'default' (PTT's own default), '0' none, '1'-'9', 'x' random
// The draft stays until the caller clears it after a successful send
// (clearComposeDraft(draftKey)); cancelling keeps it.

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
  const reply = request.kind === "reply";
  const base = {
    title: reply ? replyTitle(request.title) : "",
    text: "",
    category: "0",
    destination: "board",
    signature: "default",
  };
  if (draft)
    return {
      ...base,
      ...draft,
      destination:
        draft.destination === "both" && request.mailAllowed ? "both" : "board",
    };
  return base;
}

export const ComposePage = ({
  mobile,
  pttchrome,
  show,
  request,
  imageUpload,
  onCancel,
  onSend,
}) => {
  const req = request || { kind: "post" };
  const reply = req.kind === "reply";
  const draftKey = useMemo(
    () =>
      composeDraftKey({
        kind: req.kind,
        board: req.board,
        aid: req.aid,
        title: req.title,
      }),
    [req.kind, req.board, req.aid, req.title],
  );

  const [form, setForm] = useState(() => initialForm(req, null));
  const formRef = useRef(form);
  formRef.current = form;
  // Asking for the quote mode comes first for a new reply; a restored draft
  // already has its text.
  const [askQuote, setAskQuote] = useState(false);
  const [restored, setRestored] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [helperOpen, setHelperOpen] = useState(false);
  const textareaRef = useRef(null);
  const caretRef = useRef(null);

  useDialogBack(pttchrome, show, onCancel);

  // The page stays mounted across opens: load the draft, or start afresh, each
  // time it opens or its target changes.
  useEffect(() => {
    if (!show) return;
    const draft = readComposeDraft(draftKey);
    setForm(initialForm(req, draft));
    setRestored(!!draft);
    setAskQuote(
      !draft && reply && !!(req.articleRows && req.articleRows.length),
    );
    setMoreOpen(false);
    setHelperOpen(false);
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
    setAskQuote(reply && !!(req.articleRows && req.articleRows.length));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, reply]);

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

  const quoteText = useCallback(
    (mode) => {
      const lines = buildQuote(req.articleRows || [], mode, req.author);
      return lines.length ? lines.join("\n") + "\n" : "";
    },
    [req.articleRows, req.author],
  );

  const onChooseQuote = useCallback(
    (mode) => {
      setAskQuote(false);
      const quote = mode === "none" ? "" : escToMarks(quoteText(mode));
      if (quote) {
        caretRef.current = quote.length;
        update({ text: quote + formRef.current.text });
      }
    },
    [quoteText, update],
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
  const canSend =
    !askQuote && !!form.title.trim() && !!form.text.trim() && !tooManyLines;

  const trySend = useCallback(() => {
    if (!canSend) return;
    const f = formRef.current;
    onSend({
      kind: req.kind,
      draftKey,
      title: f.title.trim(),
      text: marksToEsc(f.text),
      category: reply ? "0" : f.category,
      destination: reply ? f.destination : "board",
      signature: f.signature,
    });
  }, [canSend, onSend, req.kind, draftKey, reply]);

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
      <Button variant="default" onClick={onCancel}>
        {i18n("composePage_cancel")}
      </Button>
      <Text fw={600} truncate>
        {i18n(reply ? "composePage_titleReply" : "composePage_titlePost")}
        {req.board ? " · " + req.board : ""}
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

  const more = (
    <Stack gap="xs">
      {!reply && categories.length > 0 && (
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
      {reply && req.mailAllowed && (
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
      <Group gap="xs">
        {reply && req.articleRows && req.articleRows.length > 0 && (
          <>
            <Button
              variant="default"
              size="xs"
              onClick={() => insertAtCursor(escToMarks(quoteText("quote")))}
            >
              {i18n("composePage_insertQuote")}
            </Button>
            <Button
              variant="default"
              size="xs"
              onClick={() => insertAtCursor(escToMarks(quoteText("all")))}
            >
              {i18n("composePage_insertQuoteAll")}
            </Button>
          </>
        )}
        <Button variant="default" size="xs" onClick={() => setHelperOpen(true)}>
          {i18n("composePage_colors")}
        </Button>
        {uploadEnabled && (
          <Button
            variant="default"
            size="xs"
            onClick={() => imageUpload.openFilePicker()}
          >
            {i18n("composePage_upload")}
          </Button>
        )}
      </Group>
      <Text size="xs" c="dimmed">
        {i18n("composePage_colorNote")}
      </Text>
    </Stack>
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
    <Stack gap="xs">
      <TextInput
        label={i18n("composePage_subject")}
        name="composeTitle"
        value={form.title}
        onChange={(event) => update({ title: event.target.value })}
        leftSection={
          !reply && form.category !== "0" && categories[form.category - 1] ? (
            <Text size="sm" c="dimmed" data-testid="composeCategoryPrefix">
              [{categories[form.category - 1]}]
            </Text>
          ) : null
        }
        leftSectionWidth={!reply && form.category !== "0" ? 64 : undefined}
      />
      <Textarea
        data-autofocus
        ref={textareaRef}
        label={i18n("composePage_text")}
        name="composeText"
        autosize
        minRows={mobile ? 8 : 14}
        maxRows={mobile ? 16 : 28}
        value={form.text}
        onChange={(event) => update({ text: event.target.value })}
        onPaste={onPaste}
        styles={{ input: { fontFamily: "monospace" } }}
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
      <Button
        variant="subtle"
        size="compact-sm"
        onClick={() => setMoreOpen((v) => !v)}
        aria-expanded={moreOpen}
        style={{ alignSelf: "flex-start" }}
      >
        {i18n("composePage_more")}
      </Button>
      <Collapse expanded={moreOpen}>{more}</Collapse>
    </Stack>
  );

  // The helper panel sits outside the Modal: inside, the Modal's transformed
  // content would become the reference of its fixed position.
  return (
    <>
      <Modal
        opened={show}
        onClose={onCancel}
        fullScreen={mobile}
        size="xl"
        withCloseButton={false}
        // A tap outside (or on the image upload layer, another React root) must
        // not throw away what was written; leaving is the cancel button or back.
        closeOnClickOutside={false}
        padding={mobile ? "sm" : "md"}
      >
        <form id={formId} onSubmit={onSubmit} onKeyDown={onKeyDown}>
          <Stack gap="sm">
            {actions}
            {body}
          </Stack>
        </form>
      </Modal>
      <Suspense fallback={null}>
        {show && helperOpen && (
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
