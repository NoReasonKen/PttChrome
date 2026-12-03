import { useState, useEffect, useCallback, Suspense, lazy } from "react";
import {
  Modal,
  Button,
  Group,
  Text,
  Stack,
  Progress,
  Alert,
} from "@mantine/core";
import { i18n } from "../../js/i18n";
import { composeKindKey } from "../../js/compose_kind";
import { useDialogBack } from "../useDialogBack";

// The writing page pulls in Select / SegmentedControl, so it loads on first use
// as its own chunk (tests/unit/lazy_modal_chunks.test.js).
const ComposePage = lazy(() => import("./index"));

// The compose screens (#208) as js/compose_controller.js shows them: the
// writing page, the overlay while PTT is driven, and the notice telling why
// nothing was sent. Mounted once beside the other app-level dialogs
// (ContextMenu); the controller is pttchrome.composeController.

const IDLE = {
  mode: "idle",
  kind: null,
  request: null,
  progress: null,
  notice: null,
  quote: null,
  canCancel: false,
};

// Subscribe to the controller's snapshots.
export function useComposeSnapshot(pttchrome) {
  const ctrl = pttchrome ? pttchrome.composeController : null;
  const [snap, setSnap] = useState(() => (ctrl ? ctrl.snapshot() : IDLE));
  useEffect(() => {
    if (!ctrl) return undefined;
    setSnap(ctrl.snapshot());
    return ctrl.subscribe(setSnap);
  }, [ctrl]);
  return snap;
}

const progressText = (snap) => {
  const p = snap.progress || {};
  if (p.phase === "probe") return i18n("composePage_progressProbe");
  if (p.phase === "leaving") return i18n("composePage_progressLeaving");
  return i18n("composePage_progressSending");
};

const ComposeProgress = ({ pttchrome, snap, onCancel }) => {
  // leaving: the page was cancelled during a quote fetch (PTT's editor is
  // left first).
  const opened =
    snap.mode === "probe" || snap.mode === "sending" || snap.mode === "leaving";
  useDialogBack(pttchrome, opened);
  const sending = snap.mode === "sending";
  return (
    <Modal
      opened={opened}
      onClose={() => {}}
      title={i18n(composeKindKey(snap.kind, "title"))}
      centered
      size="md"
      withCloseButton={false}
      closeOnClickOutside={false}
      closeOnEscape={false}
    >
      <Stack gap="sm">
        <Text size="sm" data-testid="composeProgressStatus">
          {progressText(snap)}
        </Text>
        <Progress value={100} animated />
        {sending && (
          <Text size="xs" c="dimmed">
            {i18n(
              snap.canCancel
                ? "composePage_progressNote"
                : "composePage_progressSaved",
            )}
          </Text>
        )}
        <Group justify="flex-end">
          <Button
            variant="default"
            onClick={onCancel}
            disabled={!snap.canCancel}
          >
            {i18n("composePage_progressCancel")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
};

const ComposeNotice = ({ pttchrome, snap, onClose }) => {
  const notice = snap.mode === "notice" ? snap.notice : null;
  const close = useCallback(() => onClose(false), [onClose]);
  useDialogBack(pttchrome, !!notice, close);
  return (
    <Modal
      opened={!!notice}
      onClose={close}
      title={notice ? notice.title : ""}
      centered
      size="md"
    >
      {notice && (
        <Stack gap="xs">
          <Alert color="red" variant="light">
            <Text
              data-testid="composeNoticeMessage"
              style={{ whiteSpace: "pre-wrap" }}
            >
              {notice.message}
            </Text>
          </Alert>
          <Text size="xs" c="dimmed" data-testid="composeNoticeSource">
            {notice.source === "ptt"
              ? i18n("composePage_sourcePtt")
              : i18n("composePage_sourceClient")}
          </Text>
          {notice.editable && (
            <Text size="sm">{i18n("composePage_draftKept")}</Text>
          )}
          <Group justify="flex-end" mt="sm">
            <Button variant="default" onClick={close}>
              {i18n("composePage_noticeClose")}
            </Button>
            {notice.editable && (
              <Button onClick={() => onClose(true)}>
                {i18n("composePage_noticeEdit")}
              </Button>
            )}
          </Group>
        </Stack>
      )}
    </Modal>
  );
};

export const ComposeLayer = ({ pttchrome, mobile }) => {
  const snap = useComposeSnapshot(pttchrome);
  const ctrl = pttchrome ? pttchrome.composeController : null;
  const onCancel = useCallback(() => ctrl && ctrl.cancelPage(), [ctrl]);
  const onSend = useCallback((payload) => ctrl && ctrl.send(payload), [ctrl]);
  const onQuote = useCallback((mode) => ctrl && ctrl.fetchQuote(mode), [ctrl]);
  const onCancelRun = useCallback(() => ctrl && ctrl.cancelRun(), [ctrl]);
  const onKeepEditing = useCallback(() => ctrl && ctrl.keepEditing(), [ctrl]);
  const onCloseNotice = useCallback(
    (edit) => ctrl && ctrl.closeNotice(edit),
    [ctrl],
  );
  if (!ctrl) return null;
  return (
    <>
      {snap.request && (
        <Suspense fallback={null}>
          <ComposePage
            mobile={mobile}
            pttchrome={pttchrome}
            show={snap.mode === "writing"}
            request={snap.request}
            imageUpload={pttchrome.imageUpload}
            onCancel={onCancel}
            onSend={onSend}
            quote={snap.quote}
            onQuote={onQuote}
            leaveAsked={snap.leaveAsked || 0}
            onKeepEditing={onKeepEditing}
          />
        </Suspense>
      )}
      <ComposeProgress
        pttchrome={pttchrome}
        snap={snap}
        onCancel={onCancelRun}
      />
      <ComposeNotice
        pttchrome={pttchrome}
        snap={snap}
        onClose={onCloseNotice}
      />
    </>
  );
};

export default ComposeLayer;
