import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { getDatabase, openLocalDatabase, selectLocalDatabase, type SqliteDatabase } from "./sqlite.ts";
import { mirrorBinding } from "./mirror-outbox.ts";
import { cloudScope } from "./cloud-runtime.ts";

type Profile = { version: 1; original: string; folder: string; fresh: boolean; epoch: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const invalid = () => new Error("تعذّر فتح بيانات المتجر المحدد. لم يتم إنشاء بديل فارغ.");
const unavailable = () => new Error("تعذّر تبديل المتجر. تأكد من فصل الربط وانتهاء العمليات الجارية.");

function paths() {
  const root = process.env.ALKARNA_USER_DATA;
  const original = process.env.ALKARNA_DATABASE_PATH || join(root || join(process.cwd(), ".dev-data"), "data", "alkarna.sqlite");
  const desktop = process.env.ALKARNA_DESKTOP === "1" && !cloudScope() && root;
  return { original, config: desktop ? join(desktop, "config") : "", data: desktop ? join(desktop, "data") : "" };
}

function readProfile(): Profile | undefined {
  const { config, original } = paths();
  if (!config) return;
  let raw: string;
  try {
    raw = readFileSync(join(config, "store-profile.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw invalid();
  }
  const state: Profile = JSON.parse(raw);
  if (!state || state.version !== 1 || state.original !== basename(original) ||
      typeof state.fresh !== "boolean" || typeof state.folder !== "string" || !uuid.test(state.folder) ||
      typeof state.epoch !== "string" || !uuid.test(state.epoch)) throw invalid();
  return state;
}

function shopFolder(folder: string) { return join(paths().data, "shop-" + folder); }
function shopFile(folder: string) { return join(shopFolder(folder), basename(paths().original)); }

// The marker never supplies an arbitrary database path. A missing selected file
// is an error, even on first launch after an interrupted switch or a restore.
function selectedFile(state: Profile) {
  const file = state.fresh ? shopFile(state.folder) : paths().original;
  if (state.fresh && !lstatSync(shopFolder(state.folder)).isDirectory()) throw invalid();
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size === 0) throw invalid();
  return file;
}

export function localDatabaseSelection() {
  if (cloudScope()) throw unavailable();
  const state = readProfile();
  return { file: state ? selectedFile(state) : paths().original, required: !!state };
}

export function activeProfileId() { return readProfile()?.epoch ?? ""; }
export function isFreshShop() { return readProfile()?.fresh ?? false; }
export function hasFreshShop() { return !!readProfile(); }

function assertAvailable(db: SqliteDatabase) {
  if (!db.native.open || db.native.inTransaction || mirrorBinding(db) ||
      db.native.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='v7_transfer'").get()) throw unavailable();
}

function publish(next: Profile, previous: string) {
  const { config } = paths();
  if (!config || activeProfileId() !== previous) throw unavailable();
  mkdirSync(config, { recursive: true });
  const temp = join(config, "store-profile-" + next.epoch + ".tmp");
  try {
    writeFileSync(temp, JSON.stringify(next), { flag: "wx", mode: 0o600, flush: true });
    renameSync(temp, join(config, "store-profile.json"));
  } catch (error) {
    try { unlinkSync(temp); } catch { /* may not have been created */ }
    throw error;
  }
}

// Only one companion is allowed. Once created it can be reopened, never silently
// replaced. The launcher still owns the original path and the shared device license.
export async function switchToFreshShop(shopId: string, link: (db: SqliteDatabase) => Promise<void>) {
  const { config, data, original } = paths();
  if (!config || !shopId.trim() || hasFreshShop()) throw unavailable();
  const current = getDatabase();
  assertAvailable(current);
  const next: Profile = { version: 1, original: basename(original), folder: randomUUID(), fresh: true, epoch: randomUUID() };
  mkdirSync(data, { recursive: true });
  const folder = shopFolder(next.folder), file = shopFile(next.folder);
  mkdirSync(folder, { mode: 0o700 });
  let fresh: SqliteDatabase | undefined;
  try {
    fresh = openLocalDatabase(file, false);
    await link(fresh);
    if (mirrorBinding(fresh)?.shopId !== shopId || fresh.native.inTransaction) throw unavailable();
    assertAvailable(current);
    selectLocalDatabase(current, fresh, () => publish(next, ""));
  } catch (error) {
    fresh?.close();
    // Only remove an unpublished database created by this request.
    for (const suffix of ["-wal", "-shm", "-journal", ""]) {
      try { unlinkSync(file + suffix); } catch { /* file may not exist */ }
    }
    try { rmdirSync(folder); } catch { /* leave unknown files untouched */ }
    throw error;
  }
}

function activateSavedShop(fresh: boolean) {
  const state = readProfile();
  if (!state || state.fresh === fresh) throw unavailable();
  const current = getDatabase();
  assertAvailable(current);
  const next = { ...state, fresh, epoch: randomUUID() };
  const ready = openLocalDatabase(selectedFile(next), true);
  try {
    assertAvailable(ready);
    selectLocalDatabase(current, ready, () => publish(next, state.epoch));
  } catch (error) {
    ready.close();
    throw error;
  }
}

export async function returnToOriginalShop() { activateSavedShop(false); }
export async function resumeFreshShop() { activateSavedShop(true); }
