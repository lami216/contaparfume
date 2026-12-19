import assert from "node:assert/strict";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { closeDatabase, databasePath, getDatabase, openLocalDatabase } from "../lib/sqlite.ts";
import { withCloudScope } from "../lib/cloud-runtime.ts";
import { createSession, verifySession } from "../lib/auth.ts";
import { disconnectMirror, linkMirror, mirrorBinding, remaining } from "../lib/mirror-outbox.ts";
import {
  activeProfileId, hasFreshShop, isFreshShop, resumeFreshShop,
  returnToOriginalShop, switchToFreshShop,
} from "../lib/store-profile.ts";

const binding = { origin: "https://example.invalid", deviceId: "TEST", shopId: "shop-a",
  shopName: "Shop", storeId: "local", keyHash: "synthetic" };
const link = db => linkMirror(db, binding);

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "alkarna-profile-"));
  const path = join(root, "data", "alkarna-perfume.sqlite");
  const values = { ALKARNA_USER_DATA: root, ALKARNA_DESKTOP: "1", ALKARNA_DATABASE_PATH: path };
  const old = { ...process.env };
  closeDatabase();
  Object.assign(process.env, values);
  t.after(async () => {
    closeDatabase();
    for (const key of Object.keys(values)) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
    await rm(root, { recursive: true, force: true });
  });
  const db = getDatabase();
  await db.collection("products").insertOne({ _id: "old", id: "old", sku: "1", name: "Local data" });
  await db.collection("users").insertOne({ _id: "owner", id: "owner", name: "Old owner", passwordHash: "unchanged" });
  return { root, path, db };
}

test("starting fresh isolates the mirror, preserves the original and allows explicit switching after unlink", async t => {
  const { db, path } = await fixture(t);
  assert.equal(isFreshShop(), false);
  assert.equal(hasFreshShop(), false);
  assert.equal(activeProfileId(), "");
  const oldSession = createSession();
  assert.equal(verifySession(oldSession), true);
  await switchToFreshShop(binding.shopId, async fresh => {
    assert.equal(getDatabase(), db);
    assert.equal(await fresh.collection("products").countDocuments(), 0);
    assert.equal(await fresh.collection("users").countDocuments(), 0);
    await link(fresh);
    assert.equal(remaining(fresh), 0);
  });
  assert.equal(db.native.open, false);
  assert.equal(verifySession(oldSession), false);
  const freshSession = createSession();
  const freshEpoch = activeProfileId(), freshPath = databasePath();
  assert.ok(freshEpoch);
  assert.notEqual(freshPath, path);
  assert.equal(process.env.ALKARNA_DATABASE_PATH, path);
  assert.equal(getDatabase().native.name, freshPath);
  await getDatabase().collection("products").insertOne({ _id: "new", id: "new", sku: "1", name: "New store" });
  closeDatabase();
  assert.equal(getDatabase().native.name, freshPath);
  assert.equal(verifySession(freshSession), true);
  assert.equal(mirrorBinding(getDatabase()).shopId, binding.shopId);
  await assert.rejects(returnToOriginalShop());
  disconnectMirror(getDatabase());
  await returnToOriginalShop();
  assert.equal(verifySession(oldSession), false);
  assert.equal(verifySession(freshSession), false);
  assert.equal(hasFreshShop(), true);
  assert.equal(isFreshShop(), false);
  assert.notEqual(activeProfileId(), freshEpoch);
  assert.equal(databasePath(), path);
  assert.equal((await getDatabase().collection("users").findOne({ id:"owner" })).passwordHash, "unchanged");
  assert.equal((await getDatabase().collection("products").findOne({ sku:"1" })).id, "old");
  assert.equal(mirrorBinding(getDatabase()), null);
  await assert.rejects(switchToFreshShop(binding.shopId, link));
  await resumeFreshShop();
  assert.equal(verifySession(freshSession), false);
  assert.notEqual(activeProfileId(), freshEpoch);
  assert.equal(databasePath(), freshPath);
  assert.equal((await getDatabase().collection("products").findOne({ sku:"1" })).id, "new");
  assert.equal(mirrorBinding(getDatabase()), null);
});

test("failed, wrongly targeted and concurrent setup cannot publish a blank or overwritten store", async t => {
  const { db, path } = await fixture(t);
  await assert.rejects(switchToFreshShop(binding.shopId, async fresh => {
    await link(fresh);
    throw new Error("setup failed");
  }), /setup failed/);
  await assert.rejects(switchToFreshShop("other-shop", link));
  assert.equal(getDatabase(), db);
  assert.equal(databasePath(), path);
  assert.equal(hasFreshShop(), false);
  const results = await Promise.allSettled([
    switchToFreshShop(binding.shopId, link), switchToFreshShop(binding.shopId, link),
  ]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(isFreshShop(), true);
  assert.equal(mirrorBinding(getDatabase()).shopId, binding.shopId);
});

test("non-desktop, linked and frozen sources cannot be replaced", async t => {
  const { db } = await fixture(t);
  process.env.ALKARNA_DESKTOP = "0";
  await assert.rejects(switchToFreshShop(binding.shopId, link));
  process.env.ALKARNA_DESKTOP = "1";
  await link(db);
  await assert.rejects(switchToFreshShop(binding.shopId, link));
  assert.deepEqual(mirrorBinding(db), binding);
  disconnectMirror(db);
  db.native.exec("CREATE TABLE v7_transfer(id INTEGER PRIMARY KEY)");
  await assert.rejects(switchToFreshShop(binding.shopId, link));
  assert.equal(hasFreshShop(), false);
});

test("a missing file or invalid selector never falls back to another shop or creates an empty one", async t => {
  const { root } = await fixture(t);
  await switchToFreshShop(binding.shopId, link);
  const selected = databasePath(), marker = join(root, "config", "store-profile.json");
  closeDatabase();
  await rename(selected, selected + ".saved");
  assert.throws(() => getDatabase());
  await assert.rejects(readFile(selected), { code: "ENOENT" });
  await rename(selected + ".saved", selected);
  const state = JSON.parse(await readFile(marker, "utf8"));
  await writeFile(marker, JSON.stringify({ ...state, folder: "../escape" }));
  assert.throws(() => getDatabase());
});

test("cloud requests cannot switch local profiles or share their database with concurrent local requests", async t => {
  const { db, root } = await fixture(t);
  const cloud = openLocalDatabase(join(root, "server.sqlite"), false);
  try {
    const inside = withCloudScope({ db: cloud, principal: { principalType: "local" } }, async () => {
      await Promise.resolve();
      assert.equal(getDatabase(), cloud);
      assert.equal(await getDatabase().collection("products").countDocuments(), 0);
      await assert.rejects(switchToFreshShop(binding.shopId, link));
      assert.throws(() => databasePath());
    });
    assert.equal(getDatabase(), db);
    assert.equal(await getDatabase().collection("products").countDocuments(), 1);
    await inside;
    assert.equal(getDatabase(), db);
    assert.equal(hasFreshShop(), false);
  } finally { cloud.close(); }
});
