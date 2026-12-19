import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";

const require = createRequire(import.meta.url);
const { createCloseFlow } = require("../desktop/close-flow.cjs");
const { localBackupContext, registerNativeBackupHandler } = require("../desktop/native-backup.cjs");
const source = readFileSync(new URL("../desktop/main.cjs", import.meta.url), "utf8");
const origin = "http://127.0.0.1:12453";
const ticket = "https://store.example.invalid/v7/pos#ticket=single_use";

function desktop() {
  const local = [], external = [], requests = [];
  const contents = Object.assign(new EventEmitter(), {
    account: "cloud.example",
    mainFrame: { url: origin + "/" },
    async loadURL(url) { local.push(url); },
    setWindowOpenHandler(fn) { this.open = url => fn({url}).action; },
    session: { cookies: { get: async () => contents.account ?
      [{ name: "conta_session", value: contents.account, httpOnly: true }] : [] } },
  });
  const owner = { webContents: contents, isDestroyed: () => false };
  const code = source.match(/function bindAppNavigation\(contents, origin\)\{[\s\S]*?async function fetchBackup\(context,signal\)\{[\s\S]*?\n\}/)[0];
  const api = runInNewContext(code + "\n({bindAppNavigation, exitBackupContext, fetchBackup})", {
    URL, window: owner, serverUrl: origin, localBackupContext, desktopToken: "desktop-test",
    shell: { openExternal: async url => external.push(url) },
    fetch: async (url, init) => { requests.push([url, init]); return { ok: true }; },
  });
  api.bindAppNavigation(contents, origin);
  return { local, external, requests, owner, contents, ...api };
}

test("the sole sandboxed app window handles local links and never opens a ticket", () => {
  assert.equal((source.match(/new BrowserWindow\(/g) ?? []).length, 1);
  assert.doesNotMatch(source, /approvedPOS|session\.fromPartition|#ticket=/);
  assert.match(source, /nodeIntegration:false,contextIsolation:true,sandbox:true/);
  const { contents, local, external } = desktop();
  for (const url of [ticket, origin + "/v7/pos#ticket=other", origin + "/#ticket=other",
    "javascript:alert(1)", "file:///test", "https://payzone.store/#ticket=other"]) {
    assert.equal(contents.open(url), "deny");
    for (const name of ["will-navigate", "will-redirect"]) {
      let denied = false;
      contents.emit(name, { preventDefault() { denied = true; } }, url);
      assert.equal(denied, true);
    }
  }
  assert.deepEqual(local, []);
  assert.deepEqual(external, []);
  assert.equal(contents.open(origin + "/login"), "deny");
  assert.deepEqual(local, [origin + "/login"]);
  assert.equal(contents.open("https://payzone.store"), "deny");
  assert.deepEqual(external, ["https://payzone.store/"]);
});

function closeHarness(app, onPrompt = () => {}) {
  const actions = [];
  const flow = createCloseFlow({
    dialog: { showMessageBox: async (_, opts) => {
      actions.push(opts.type);
      if (opts.type === "question") onPrompt();
      return { response: 0 };
    } },
    window: () => app.owner, getBackupContext: app.exitBackupContext,
    saveBackup: app.fetchBackup, approveQuit: async () => actions.push("quit"),
    onFailure: async () => actions.push("failure"),
  });
  return { flow, actions };
}

test("cloud exit and signed-out login never offer or request a local backup", async () => {
  for (const loggedOut of [false, true]) {
    const app = desktop();
    if (loggedOut) { app.contents.mainFrame.url = origin + "/login"; app.contents.account = ""; }
    const { flow, actions } = closeHarness(app);
    assert.equal(await flow.requestClose(), true);
    assert.equal(await flow.requestClose(), true);
    assert.deepEqual(actions, ["quit"]);
    assert.deepEqual(app.requests, []);
  }
});

test("local close preserves direct-mode and signed-in backup, and rejects a session switch", async () => {
  for (const account of ["", "ordinary.signature"]) {
    const app = desktop();
    app.contents.account = account;
    const { flow, actions } = closeHarness(app);
    assert.equal(await flow.requestClose(), true);
    assert.deepEqual(actions, ["question", "quit"]);
    assert.equal(app.requests[0][0], origin + "/api/desktop/backup");
    assert.equal(app.requests[0][1].headers["x-alkarna-desktop-token"], "desktop-test");
    assert.equal(app.requests[0][1].headers.cookie, account ? "conta_session=" + account : "");
  }
  const app = desktop();
  app.contents.account = "ordinary.signature";
  const { flow, actions } = closeHarness(app, () => { app.contents.account = "cloud.changed"; });
  assert.equal(await flow.requestClose(), false);
  assert.deepEqual(actions, ["question", "failure", "error"]);
  assert.deepEqual(app.requests, []);
});

test("backup IPC checks the session before opening the picker and before requesting bytes", async () => {
  const app = desktop();
  let save, pickers = 0;
  registerNativeBackupHandler({
    ipcMain: { handle: (_, listener) => { save = listener; } },
    getOrigin: () => origin, getWindow: () => app.owner,
    service: { isActive: () => false, save: fn => {
      pickers++;
      app.contents.account = "cloud.changed";
      return fn();
    } },
    fetchResponse: async url => app.requests.push(url),
  });
  const event = {sender: app.contents, senderFrame: app.contents.mainFrame};
  assert.equal((await save(event)).status, 403);
  assert.equal(pickers, 0);
  app.contents.account = "ordinary.signature";
  assert.equal((await save(event)).status, 403);
  assert.equal(pickers, 1);
  assert.deepEqual(app.requests, []);
});
