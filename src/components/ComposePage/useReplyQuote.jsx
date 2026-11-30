import { useState, useEffect, useCallback } from "react";
import { Alert, Button, Group, Loader, Text } from "@mantine/core";
import { i18n } from "../../js/i18n";

// A reply's quote on the writing page (#208 stage 2). The quote is PTT's own,
// fetched by the compose controller from PTT's editor (snapshot().quote:
// { quote, all }, each { status: 'idle'|'loading'|'ready'|'failed', text,
// message }); onQuote(mode) asks for a mode not fetched yet, or again after a
// failure. Nothing is built locally: until PTT's quote is here the page says
// so in its place, and Send stays off while a pressed button waits.
//
//   insert(mode)  the quote buttons under the text: the quote goes in at the
//                 caret, at once when it is here, else on arrival (the reader
//                 may write meanwhile). 'quote' (Y) is fetched at open, so it
//                 usually is here; 'all' is fetched when first asked for.
//   waiting       a pressed button's quote is not in the text yet.
//   status        what to show above the text while waiting, or null.
export function useReplyQuote({ show, quote, onQuote, insertAtCursor }) {
  // { mode } while a pressed button's quote is on its way.
  const [pending, setPending] = useState(null);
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
    (mode) => {
      const q = stateOf(mode);
      if (q.status === "ready") return q.text;
      if (onQuote) onQuote(mode);
      setPending({ mode });
      return null;
    },
    [stateOf, onQuote],
  );

  const insert = useCallback(
    (mode) => {
      const text = ask(mode);
      if (text) insertAtCursor(text);
    },
    [ask, insertAtCursor],
  );

  // The quote arrived: in at the caret.
  const arrived = pending ? stateOf(pending.mode) : null;
  useEffect(() => {
    if (!pending || !arrived || arrived.status !== "ready") return;
    setPending(null);
    if (arrived.text) insertAtCursor(arrived.text);
  }, [pending, arrived, insertAtCursor]);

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

  return { insert, waiting: !!pending, status };
}

export default useReplyQuote;
