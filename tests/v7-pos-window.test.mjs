import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { setImmediate as tick } from "node:timers/promises";

const source = readFileSync(new URL("../desktop/main.cjs", import.meta.url), "utf8");
const handler = source.match(/function approvedPOS\(target\)\{[\s\S]*?\n\}/)[0];
const origin = "https://store.example.invalid";
const target = origin + "/v7/pos#ticket=single_use";

// Only the Electron window-opening function runs, with no OS or network access.
function open(locale = "ar") {
  const alerts = [], calls = [];
  const { promise, resolve, reject } = Promise.withResolvers();
  const windows = [];
  let alarm;
  class FakeWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} });
    constructor(config) { super(); this.visible = config.show; windows.push(this); }
    loadURL(url) { calls.push(url); return promise; }
    show() { this.visible = true; }
    isDestroyed() { return !!this.closed; }
    destroy() { this.closed = true; this.emit("closed"); }
  }
  const launch = runInNewContext(handler + "\napprovedPOS", {
    URL, process: { env: { ALKARNA_V7_ORIGIN: origin } }, crypto: { randomUUID: () => "mock" },
    BrowserWindow: FakeWindow, window: { isDestroyed: () => false }, quitting: false,
    session: { fromPartition: () => ({ setPermissionRequestHandler() {} }) },
    dialog: { showMessageBox: async (_, opts) => { alerts.push(opts.message); } },
    currentLocale: async () => locale, PRODUCT_NAME: "Trial",
    setTimeout(fn, ms) { assert.equal(ms, 15000); alarm = fn; return 1; },
    clearTimeout() { alarm = undefined; },
  });
  assert.equal(launch(target), true);
  assert.equal(windows[0].visible, false);
  return { resolve, reject, pos: windows[0], alerts, calls, timeout: () => alarm?.() };
}

test("first navigation timeout closes only the pending window and never replays a ticket", async () => {
  const h = open();
  h.timeout();
  h.resolve();
  await tick();
  assert.ok(h.pos.isDestroyed());
  assert.equal(h.pos.visible, false);
  assert.deepEqual(h.calls, [target]);
  assert.equal(h.alerts.length, 1);
  assert.match(h.alerts[0], /تحقّق من اتصال الإنترنت/);
  assert.doesNotMatch(h.alerts[0], /ticket|single_use/);
});

test("HTTP and network failures report once in the selected language", async () => {
  for (const http of [false, true]) {
    const h = open("fr");
    if (http) h.pos.webContents.emit("did-navigate", {}, target, 503);
    h.reject(new Error("connection failed"));
    await tick();
    h.timeout();
    assert.ok(h.pos.isDestroyed());
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0], /Vérifiez la connexion/);
  }
});

test("a loaded checkout stays open and closing a pending one is silent", async () => {
  const h = open();
  h.resolve();
  await tick();
  h.timeout();
  h.pos.webContents.emit("did-navigate", {}, target, 502);
  assert.equal(h.pos.visible, true);
  assert.equal(h.pos.isDestroyed(), false);
  assert.deepEqual(h.alerts, []);
  const closed = open();
  closed.pos.destroy();
  closed.reject(new Error("cancelled"));
  await tick();
  closed.timeout();
  assert.deepEqual(closed.alerts, []);
});
