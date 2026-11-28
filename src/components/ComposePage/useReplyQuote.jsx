import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
} from "react";
import { Alert, Button, Group, Loader, Text } from "@mantine/core";
import { i18n } from "../../js/i18n";

// A reply's quote on the writing page (#208 stage 2). The quote is PTT's own,
// fetched by the compose controller from PTT's editor (snapshot().quote:
// { quote, all }, each { status: 'idle'|'loading'|'ready'|'failed', text,
// message }); onQuote(mode) asks for a mode not fetched yet, or again after a
// failure. Nothing is built locally: until PTT's quote is here the page says
// so in its place, and Send waits.
//
//   choose(mode)  the quote question's answer, 'quote' or 'all' ('none' needs
//                 nothing): the quote goes at the top of the text. When it is
//                 still on its way the reader may write meanwhile; it goes in
//                 above their text without moving their caret.
//   insert(mode)  the More options buttons: the quote goes at the caret.
//   waiting       a chosen quote is not in the text yet (Send stays off).
//   status        what to show above the text while waiting, or null.
export function useReplyQuote({
  show,
  quote,
  onQuote,
  formRef,
  formText,
  update,
  textareaRef,
  caretRef,
  insertAtCursor,
}) {
  // { mode, place: 'top' | 'cursor' } while a chosen quote is on its way.
  const [pending, setPending] = useState(null);
  const keepRef = useRef(null);
  const stateOf = useCallback(
    (mode) =>
      (quote && quote[mode]) || { status: "idle", text: "", message: "" },
    [quote],
  );

  // A new opening of the page starts with no quote waiting.
  useEffect(() => {
    if (show) setPending(null);
  }, [show]);

  const ask = useCallback(
    (mode, place) => {
      const q = stateOf(mode);
      if (q.status === "ready") return q.text;
      if (onQuote) onQuote(mode);
      setPending({ mode, place });
      return null;
    },
    [stateOf, onQuote],
  );

  const choose = useCallback(
    (mode) => {
      if (mode !== "quote" && mode !== "all") return;
      const text = ask(mode, "top");
      if (text) {
        caretRef.current = text.length;
        update({ text: text + formRef.current.text });
      }
    },
    [ask, caretRef, update, formRef],
  );

  const insert = useCallback(
    (mode) => {
      const text = ask(mode, "cursor");
      if (text) insertAtCursor(text);
    },
    [ask, insertAtCursor],
  );

  // The quote arrived: in at the top, the reader's caret and selection kept
  // where they are in their own text (no focus taken); or at the caret.
  const arrived = pending ? stateOf(pending.mode) : null;
  useEffect(() => {
    if (!pending || !arrived || arrived.status !== "ready") return;
    setPending(null);
    const text = arrived.text;
    if (!text) return;
    if (pending.place === "cursor") return insertAtCursor(text);
    const el = textareaRef.current;
    if (el && typeof document !== "undefined" && document.activeElement === el)
      keepRef.current = [
        el.selectionStart + text.length,
        el.selectionEnd + text.length,
      ];
    update({ text: text + formRef.current.text });
  }, [pending, arrived, insertAtCursor, textareaRef, update, formRef]);

  useLayoutEffect(() => {
    const keep = keepRef.current;
    if (!keep) return;
    keepRef.current = null;
    const el = textareaRef.current;
    if (el && el.setSelectionRange) el.setSelectionRange(keep[0], keep[1]);
  }, [formText, textareaRef]);

  const retry = useCallback(() => {
    if (pending && onQuote) onQuote(pending.mode);
  }, [pending, onQuote]);
  const skip = useCallback(() => setPending(null), []);

  let status = null;
  if (pending && arrived && arrived.status === "failed") {
    status = (
      <Alert color="red" variant="light" data-testid="composeQuoteFailed">
        <Text size="sm" style={{ whiteSpace: "pre-wrap" }}>
          {i18n("composePage_quoteFailed")}
          {arrived.message ? "\n" + arrived.message : ""}
        </Text>
        <Group gap="xs" mt="xs">
          <Button size="xs" onClick={retry}>
            {i18n("composePage_quoteRetry")}
          </Button>
          <Button size="xs" variant="default" onClick={skip}>
            {i18n("composePage_quoteNone")}
          </Button>
        </Group>
      </Alert>
    );
  } else if (pending) {
    status = (
      <Group gap="xs" data-testid="composeQuoteLoading">
        <Loader size="xs" />
        <Text size="sm" c="dimmed">
          {i18n("composePage_quoteLoading")}
        </Text>
      </Group>
    );
  }

  return { choose, insert, waiting: !!pending, status };
}

export default useReplyQuote;
