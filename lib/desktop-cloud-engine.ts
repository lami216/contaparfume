import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { CAPABILITIES, type Principal } from "./auth.ts";
import { SqliteDatabase, ensureDatabaseSchema, type SqliteSession } from "./sqlite.ts";
import { withCloudScope } from "./cloud-runtime.ts";
import { activityAuditCursor } from "./activity.ts";
import { createBackupAccess, validateBackup, backupProjection, type BackupContext, type BackupTransaction } from "./desktop-cloud-backup.ts";
import { toMirrorEvents } from "./mirror-outbox.ts";
import type { ActivityRow } from "../app/activity-types.ts";
import { GET as bootstrap } from "../app/api/bootstrap/route.ts";
import { POST as command } from "../app/api/command/route.ts";
import { GET as reports } from "../app/api/reports/route.ts";
import { GET as history } from "../app/api/history/route.ts";
import { GET as activity } from "../app/api/activity/route.ts";
import { GET as health } from "../app/api/accounting-health/route.ts";
import { GET as opening } from "../app/api/product-opening/route.ts";
import { PUT as branding } from "../app/api/settings/branding/route.ts";
import { PUT as currency } from "../app/api/settings/currency/route.ts";
import { GET as notices, POST as acknowledge } from "../app/api/invoice-date-alerts/route.ts";
import { GET as owners } from "../app/api/owners/route.ts";

// This module is imported by the authenticated V7 service, never by an app route.
// Keep the allowlist closed. In particular no license, local users, backup or restore.
const edition = "perfume";
const routes = new Map<string, (request: Request) => Promise<Response>>([
  ["GET /api/bootstrap", bootstrap],
  ["POST /api/command", command],
  ["GET /api/reports", reports],
  ["GET /api/history", history],
  ["GET /api/activity", activity],
  ["GET /api/accounting-health", health],
  ["GET /api/product-opening", opening],
  ["PUT /api/settings/branding", branding],
  ["PUT /api/settings/currency", currency],
  ["GET /api/owners", owners],
  ["GET /api/invoice-date-alerts", notices],
  ["POST /api/invoice-date-alerts", acknowledge],
]);

export type DesktopContext = {
  shopId: string; shopName: string; edition: string; deviceId: string;
  deviceRef?: string; actor: string; authorize: () => void;
};
export type DesktopInput = {
  path: string; method: string; body?: string; revision?: number; key?: string; review?: string;
};
type Event = ReturnType<typeof toMirrorEvents>[number] & { deviceRef: string };
type Reply = {
  status: number; body: unknown; revision: number; epoch?: string; events?: Event[];
  ack?: (acceptedIds: string[]) => Promise<void>;
};
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const fail = (status: number, error: string, revision = 0): Reply => ({ status, body: { error }, revision });
const invalid = "طلب المتجر غير صالح";
const stale = "تغيّرت بيانات المتجر على جهاز آخر. حدّث البيانات وراجع العملية قبل الحفظ.";

// Each API dispatch gets a dedicated outer transaction. The native command's
// own transaction uses a savepoint so a rejected command can never commit
// separately from its cloud revision, receipt and manager events.
class CloudDatabase extends SqliteDatabase {
  private sequence = 0;
  override async transaction<T>(work: (session: SqliteSession) => Promise<T>) {
    if (!this.native.inTransaction) throw new Error("No active shop request");
    const point = "native_" + ++this.sequence;
    this.native.exec("SAVEPOINT " + point);
    try {
      const result = await work({});
      this.native.exec("RELEASE " + point);
      return result;
    } catch (error) {
      if (this.native.inTransaction) this.native.exec("ROLLBACK TO " + point + "; RELEASE " + point);
      throw error;
    }
  }
}

function openShop(file: string, tenant: string) {
  const native = new Database(file, { timeout: 2000 });
  try {
    native.pragma("journal_mode = WAL");
    native.pragma("synchronous = FULL");
    native.pragma("foreign_keys = ON");
    native.exec(`
      CREATE TABLE IF NOT EXISTS desktop_shop (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), tenant TEXT NOT NULL, edition TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0)
      );
      CREATE TABLE IF NOT EXISTS desktop_receipts (
        id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, status INTEGER NOT NULL, response TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS desktop_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, payload TEXT NOT NULL
      );
    `);
    native.prepare("INSERT OR IGNORE INTO desktop_shop(singleton,tenant,edition) VALUES(1,?,?)").run(tenant,edition);
    if (!native.prepare("SELECT 1 FROM desktop_shop WHERE tenant=? AND edition=?").get(tenant,edition)) {
      throw new Error("Wrong shop or edition");
    }
    // Add metadata to older tenants without changing business tables or accepting a second generation.
    native.transaction(() => {
      const cols = new Set((native.prepare("PRAGMA table_info(desktop_shop)").all() as {name:string}[]).map(c=>c.name));
      if (!cols.has("epoch")) native.exec("ALTER TABLE desktop_shop ADD COLUMN epoch TEXT NOT NULL DEFAULT ''");
      if (!cols.has("revision_at")) native.exec("ALTER TABLE desktop_shop ADD COLUMN revision_at TEXT NOT NULL DEFAULT ''");
      native.prepare("UPDATE desktop_shop SET epoch=? WHERE singleton=1 AND epoch=''").run("initial");
      native.prepare("UPDATE desktop_shop SET revision_at=? WHERE singleton=1 AND revision_at=''").run(new Date().toISOString());
      const receipts = new Set((native.prepare("PRAGMA table_info(desktop_receipts)").all() as {name:string}[]).map(c=>c.name));
      if (!receipts.has("stale")) native.exec("ALTER TABLE desktop_receipts ADD COLUMN stale INTEGER NOT NULL DEFAULT 0 CHECK(stale IN (0,1))");
      native.exec("CREATE TABLE IF NOT EXISTS desktop_backup_restores (epoch TEXT PRIMARY KEY, prior_epoch TEXT NOT NULL, revision INTEGER NOT NULL, backup_id TEXT NOT NULL, recovery_id TEXT NOT NULL, actor TEXT NOT NULL, restored_at TEXT NOT NULL)");
    })();
    ensureDatabaseSchema(native);
    // The normal audit projection covers most stock changes. Track touched
    // rows as well, including indirect stock corrections and bottle usage.
    native.exec(`
      CREATE TEMP TABLE touched_products (id TEXT PRIMARY KEY, initial TEXT, final TEXT);
      CREATE TEMP TRIGGER track_add AFTER INSERT ON products BEGIN
        INSERT INTO touched_products VALUES(NEW.record_key,NULL,NEW.data_json)
        ON CONFLICT(id) DO UPDATE SET final=excluded.final;
      END;
      CREATE TEMP TRIGGER track_edit AFTER UPDATE ON products BEGIN
        INSERT INTO touched_products VALUES(NEW.record_key,OLD.data_json,NEW.data_json)
        ON CONFLICT(id) DO UPDATE SET final=excluded.final;
      END;
      CREATE TEMP TRIGGER track_delete AFTER DELETE ON products BEGIN
        INSERT INTO touched_products VALUES(OLD.record_key,OLD.data_json,NULL)
        ON CONFLICT(id) DO UPDATE SET final=NULL;
      END;
    `);
    return new CloudDatabase(native);
  } catch (error) {
    native.close();
    throw error;
  }
}

function enqueueChanges(db: CloudDatabase, after: number, ctx: DesktopContext) {
  const native = db.native;
  const items = native.prepare(`
    SELECT data_json FROM audit_events
    WHERE rowid>? AND json_extract(data_json,'$.action')='activity.operation'
      AND json_extract(data_json,'$.status')='committed'
    ORDER BY rowid`).all(after) as {data_json:string}[];
  const category = native.prepare(`
    SELECT json_extract(c.data_json,'$.name') AS label FROM products p
    JOIN product_categories c ON c.record_key=json_extract(p.data_json,'$.categoryId')
    WHERE p.record_key=?`);
  const label = (id: string) => String((category.get(id) as {label?:string}|undefined)?.label ?? "").slice(0,250);
  const put = native.prepare("INSERT INTO desktop_events(id,payload) VALUES(?,?)");
  const products = new Map<string, Event>();
  function append(activity: ActivityRow) {
    for (const row of toMirrorEvents(activity,label)) {
      const event = { ...row, deviceRef: ctx.deviceRef || ctx.deviceId };
      if (event.kind === "product") products.set(event.entityId,event);
      put.run(event.id,JSON.stringify(event));
    }
  }
  for (const item of items) append(JSON.parse(item.data_json));
  const changed = native.prepare("SELECT * FROM touched_products").all() as {id:string;initial:string|null;final:string|null}[];
  for (const record of changed) {
    if (record.initial === record.final) continue;
    const before = record.initial && JSON.parse(record.initial), final = record.final && JSON.parse(record.final);
    const entityId = String((final ?? before).id ?? record.id);
    const event: ActivityRow = {
      id: "stock-" + randomUUID(), sequence: 0, recordedAt: new Date().toISOString(), action: "product.stock",
      entityType: "product", entityId, reference: entityId, origin: "live",
      actor: { type: "user", name: ctx.actor },
      changes: [{ entityType: "product", entityId, before, after: final }],
    };
    const projected = toMirrorEvents(event,label)[0];
    if (!projected) continue;
    const prior = products.get(projected.entityId);
    if (prior && prior.action === projected.action && prior.stock === projected.stock && prior.label === projected.label) continue;
    append(event);
  }
  native.exec("DELETE FROM touched_products");
  return items.length > 0 || changed.length > 0;
}

function revisionOf(db: CloudDatabase) {
  return (db.native.prepare("SELECT revision FROM desktop_shop WHERE singleton=1").get() as {revision:number}).revision;
}

function dispatchRequest(ctx: DesktopContext, input: DesktopInput) {
  const headers = new Headers({
    "host": "desktop.invalid", "origin": "https://desktop.invalid",
    "cookie": "scope=" + hash(JSON.stringify([ctx.shopId,ctx.edition,ctx.deviceId,ctx.deviceRef])),
  });
  if (input.method !== "GET") {
    headers.set("content-type","application/json");
    headers.set("idempotency-key",input.key!);
    if (input.review) headers.set("x-invoice-date-review",input.review);
  }
  return new Request("https://desktop.invalid" + input.path,{method:input.method,headers,body:input.body});
}

async function dispatch(db: CloudDatabase, ctx: DesktopContext, input: DesktopInput): Promise<Reply> {
  const native = db.native;
  const revision = revisionOf(db);
  const route = input.path.split("?")[0];
  const writing = input.method !== "GET";
  if (!writing && (input.body !== undefined || input.review || input.key)) return fail(400,invalid,revision);
  if (!writing && route === "/api/cloud/changes") return { status: 200, body: {revision}, revision };
  const run = routes.get(input.method + " " + route);
  if (!run || (writing && route !== input.path)) return fail(403,invalid,revision);
  const prepare = input.review === "prepare";
  let fingerprint = "";
  if (writing) {
    if (!Number.isSafeInteger(input.revision) || !input.key || !/^[!-~]{1,200}$/.test(input.key)) {
      return fail(409,stale,revision);
    }
    if (typeof input.body !== "string" || (input.review !== undefined &&
        (route !== "/api/command" || !/^[a-zA-Z0-9-]{1,100}$/.test(input.review)))) return fail(400,invalid,revision);
    let body;
    try { body = JSON.parse(input.body); } catch { return fail(400,invalid,revision); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return fail(400,invalid,revision);
    fingerprint = hash(JSON.stringify([ctx.deviceRef || ctx.deviceId,input.method,route,body]));
    const prior = native.prepare("SELECT fingerprint,status,response,stale FROM desktop_receipts WHERE id=?").get(input.key) as
      {fingerprint:string;status:number;response:string;stale:number} | undefined;
    if (prior) {
      if (prior.stale) return fail(409,stale,revision);
      if (prior.fingerprint !== fingerprint) return fail(409,"مفتاح العملية مستخدم لطلب مختلف",revision);
      return {status:prior.status,body:JSON.parse(prior.response),revision};
    }
    if (input.revision !== revision) return fail(409,stale,revision);
  }

  const actor = ctx.actor || ctx.shopName;
  const principal: Principal = {
    principalType: "user", userId: "device-" + hash(ctx.deviceRef || ctx.deviceId), username: actor, name: actor,
    permissions: CAPABILITIES.filter(c => !["settings.users.manage","settings.backup.manage","settings.legacy.import"].includes(c)),
  };
  const cursor = activityAuditCursor(db);
  const response = await withCloudScope({db,principal}, () => run(dispatchRequest(ctx,input)));
  const body: unknown = await response.json();
  if (!response.ok || prepare) return {status:response.status,body,revision};
  const changed = enqueueChanges(db,cursor,ctx);
  if (writing) {
    native.prepare("INSERT INTO desktop_receipts(id,fingerprint,status,response) VALUES(?,?,?,?)")
      .run(input.key!,fingerprint,response.status,JSON.stringify(body));
  }
  if (writing || changed) native.prepare("UPDATE desktop_shop SET revision=revision+1,revision_at=? WHERE singleton=1").run(new Date().toISOString());
  return {status:response.status,body,revision:revisionOf(db)};
}

// Synchronize both the HTTP handlers and later acknowledgements per file.
// Other shops can run concurrently. No lock is held while the service stores
// its own reporting feed, so a lost response cannot stall this shop.
const queues = new Map<string,Promise<void>>();
async function serialized<T>(file: string, task: () => Promise<T>) {
  const prior = queues.get(file);
  let done!: () => void;
  const current = new Promise<void>(resolve => { done = resolve; });
  queues.set(file,current);
  try { await prior; return await task(); }
  finally { done(); if (queues.get(file) === current) queues.delete(file); }
}

export function createDesktopEngine(baseDir: string) {
  const root = resolve(baseDir);
  mkdirSync(root,{recursive:true,mode:0o700});
  const handles = new Map<string,CloudDatabase>();
  function get(file:string, tenant:string) {
    const current = handles.get(file);
    if (current) { handles.delete(file); handles.set(file,current); return current; }
    if (handles.size >= 24) {
      for (const [path,db] of handles) {
        if (!queues.has(path)) { db.close(); handles.delete(path); break; }
      }
    }
    const ready = openShop(file,tenant);
    handles.set(file,ready);
    return ready;
  }
  async function engine(ctx: DesktopContext, input: DesktopInput): Promise<Reply> {
    ctx.authorize();
    if (!ctx.shopId || !ctx.deviceId || ctx.edition !== edition) return fail(403,invalid);
    if (!input || typeof input.path !== "string" || input.path.length > 16384 ||
        /[\s\\#]/.test(input.path) || !["GET","POST","PUT"].includes(input.method)) return fail(400,invalid);
    const tenant = hash(ctx.shopId);
    const file = join(root,tenant + ".sqlite");
    return serialized(file, async () => {
      ctx.authorize();
      const db = get(file,tenant), native = db.native;
      let reply: Reply;
      native.exec("BEGIN IMMEDIATE");
      try {
        reply = await dispatch(db,ctx,input);
        ctx.authorize();
        native.exec(reply.status >= 400 || input.review === "prepare" ? "ROLLBACK" : "COMMIT");
      } catch (error) {
        if (native.inTransaction) native.exec("ROLLBACK");
        throw error;
      }
      const epoch = (native.prepare("SELECT epoch FROM desktop_shop WHERE singleton=1").get() as {epoch:string}).epoch;
      reply.epoch = epoch;
      const pending = native.prepare("SELECT payload FROM desktop_events ORDER BY seq LIMIT 500").all() as {payload:string}[];
      if (pending.length) {
        const events: Event[] = pending.map(r => JSON.parse(r.payload));
        const sent = new Set(events.map(e => e.id));
        reply.events = events;
        reply.ack = async accepted => serialized(file,async () => {
          ctx.authorize();
          const target = get(file,tenant).native;
          if ((target.prepare("SELECT epoch FROM desktop_shop WHERE singleton=1").get() as {epoch:string}).epoch !== epoch) return;
          const remove = target.prepare("DELETE FROM desktop_events WHERE id=?");
          target.transaction(() => {
            for (const id of accepted) if (sent.has(id)) remove.run(id);
          })();
        });
      }
      return reply;
    });
  }
  async function withBackupTransaction<T>(ctx: BackupContext, work: (tx: BackupTransaction)=>Promise<T>): Promise<T> {
    ctx.authorize();
    if (!ctx.shopId || !ctx.deviceId || ctx.edition !== edition) throw Object.assign(new Error("Wrong backup tenant or edition"),{status:403});
    const tenant=hash(ctx.shopId),file=join(root,tenant+".sqlite");
    return serialized(file,async()=>{
      ctx.authorize();
      const db=get(file,tenant),native=db.native;
      native.exec("BEGIN IMMEDIATE");
      const access=createBackupAccess(db,ctx,tenant,edition);
      try {
        const result=await work(access.tx);
        ctx.authorize();
        native.exec("COMMIT");
        return result;
      } catch(error) {
        if(native.inTransaction)native.exec("ROLLBACK");
        throw error;
      } finally { access.close(); }
    });
  }
  return Object.assign(engine,{withBackupTransaction,validateBackup:(data:unknown)=>validateBackup(data,edition),backupProjection:(data:unknown,ctx:Pick<DesktopContext,"shopId"|"edition"|"deviceRef"|"deviceId">,epoch:string,actor:string,at:string)=>{if(ctx.edition!==edition)throw new Error("Wrong projection edition");return backupProjection(data,ctx,epoch,actor,at);},close() {
    for (const [path,db] of handles) {
      if (queues.has(path)) throw new Error("Active shop request");
      db.close();
    }
    handles.clear();
  }});
}
