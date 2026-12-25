// The offline harness pays the app's Ctrl-Ls for the fake PTTs that hold fixed
// screens (tests/e2e/helpers/owed_redraws.js), one screen clear each.
import { defineOwedRedraws } from "../e2e/helpers/owed_redraws.js";

const clears = data => data.split("\x1b[2J").length - 1;

describe("owed_redraws", () => {
  const realWindow = globalThis.window;
  let got;
  let app;
  const owed = () => window.__owedRedraws;
  beforeEach(() => {
    globalThis.window = {};
    defineOwedRedraws();
    got = [];
    app = { onData: data => got.push(data) };
    window.__app = app;
    window.__app.onData("\x1b[H\x1b[2Jtitle");
  });
  afterEach(() => { globalThis.window = realWindow; });

  it("data passes unchanged when no Ctrl-L was sent", () => {
    window.__app.onData("\x1b[2;1Hrow");
    expect(got[1]).toBe("\x1b[2;1Hrow");
  });

  it("an answer without a clear is led by one clear a Ctrl-L and the screen as drawn", () => {
    window.__app.onData("\x1b[2;1Hrow");
    owed().sent("5\r\f\f");
    window.__app.onData("\x1b[3;1H>");
    expect(clears(got[2])).toBe(2);
    expect(got[2].endsWith("\x1b[2Jtitle\x1b[2;1Hrow\x1b[3;1H>")).toBe(true);
  });

  it("an answer that brings its clears pays with them", () => {
    owed().sent("5\r\f");
    window.__app.onData("\x1b[H\x1b[2Jnext");
    expect(got[1]).toBe("\x1b[H\x1b[2Jnext");
    window.__app.onData("");
    expect(got[2]).toBe("");
  });

  it("empty data redraws the screen for the Ctrl-Ls alone", () => {
    owed().sent("\f");
    window.__app.onData("");
    expect(got[1]).toBe("\x1b[m\x1b[H\x1b[2Jtitle");
  });

  it("a new connection owes nothing", () => {
    owed().sent("\f");
    owed().connected();
    window.__app.onData("hi");
    expect(got[1]).toBe("hi");
  });

  it("a fake PTT that pays for itself is left alone", () => {
    window.__pttPaysRedraws = true;
    owed().sent("\f");
    window.__app.onData("hi");
    expect(got[1]).toBe("hi");
  });
});
