// @unit-env browser
// The compose screens' React layer (src/components/ComposePage/ComposeLayer)
// over a real ComposeController and a fake session.
import mantineCss from "@mantine/core/styles.css?raw";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import ComposeLayer from "../../src/components/ComposePage/ComposeLayer";
import { ComposeController } from "../../src/js/compose_controller";
import { setupI18n, i18n } from "../../src/js/i18n";
// Preloads the chunk ComposeLayer loads with React.lazy: otherwise the first test
// to open the page pays for that module graph inside waitFor's 1 s limit.
import "../../src/components/ComposePage/index";

beforeAll(() => {
  loadBig5Tables();
  setupI18n();
  const style = document.createElement("style");
  style.textContent = mantineCss;
  document.head.appendChild(style);
});

beforeEach(() => localStorage.clear());

function fakeCore() {
  let report = null;
  const session = {
    active: false,
    onChange: null,
    get busy() {
      return this.active;
    },
    probe: vi.fn((kind, cb) => {
      session.active = true;
      report = cb;
      return true;
    }),
    start: vi.fn((payload, request, cb) => {
      session.active = true;
      report = cb;
      return true;
    }),
    cancel: vi.fn(),
    answer(outcome) {
      session.active = false;
      if (session.onChange) session.onChange(null);
      report(outcome);
    },
  };
  const listSession = {
    aidJumpBoard: () => "Test",
    isUserList: () => false,
    isGemList: () => false,
    isMailList: () => false,
  };
  const core = {
    view: { useEasyReadingMode: true, flashListHint: vi.fn() },
    buf: { pageState: 2 },
    listSession,
    activeListSession: () => listSession,
    setModalOpen: vi.fn(),
    compose: session,
  };
  core.composeController = new ComposeController(core);
  return core;
}

const renderLayer = (core) =>
  render(
    <MantineProvider>
      <ComposeLayer pttchrome={core} mobile={false} />
    </MantineProvider>,
  );

test("the page opens after the probe and its send goes to the session", async () => {
  const core = fakeCore();
  renderLayer(core);
  act(() => {
    expect(core.composeController.open("post")).toBe(true);
  });
  expect(await screen.findByTestId("composeProgressStatus")).toHaveTextContent(
    i18n("composePage_progressProbe"),
  );
  act(() => core.compose.answer({ blocked: false, categories: [] }));
  // The page is a lazy chunk: wait for it to mount.
  await waitFor(() => expect(document.querySelector('[name="composeTitle"]')).not.toBeNull());
  const title = document.querySelector('[name="composeTitle"]');
  const text = document.querySelector('[name="composeText"]');
  fireEvent.change(title, { target: { value: "Hello" } });
  fireEvent.change(text, { target: { value: "body" } });
  fireEvent.click(screen.getByRole("button", { name: i18n("composePage_send") }));
  // Send opens the options step; its confirm hands the text to the session.
  fireEvent.click(await screen.findByRole("button", { name: i18n("composePage_sendConfirm") }));
  expect(core.compose.start).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "post", title: "Hello", text: "body", draftKey: "post:test" }),
    expect.objectContaining({ kind: "post", board: "Test" }),
    expect.any(Function),
  );
});

test("a refusal shows PTT's words, marked as PTT's", async () => {
  const core = fakeCore();
  renderLayer(core);
  act(() => {
    core.composeController.open("post");
  });
  act(() =>
    core.compose.answer({ blocked: true, source: "ptt", reason: "refused", message: "此看板禁止發文" }),
  );
  expect(await screen.findByTestId("composeNoticeMessage")).toHaveTextContent("此看板禁止發文");
  expect(screen.getByTestId("composeNoticeSource")).toHaveTextContent(i18n("composePage_sourcePtt"));
  expect(screen.queryByRole("button", { name: i18n("composePage_noticeEdit") })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: i18n("composePage_noticeClose") }));
  expect(core.composeController.mode).toBe("idle");
});

test("without a controller the layer renders nothing", () => {
  renderLayer({});
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.querySelector('[name="composeText"]')).toBeNull();
});
