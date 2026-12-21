import { isCloudRequest, cloudScope } from "../../../lib/cloud-runtime.ts";
import { cloudRoute } from "../../../lib/cloud-gateway.ts";
import { requireValidLicense } from "../../../lib/license.ts";
import { getPrincipalFromRequest, hasCapability, validSameOrigin, type Principal } from "../../../lib/auth.ts";
import { getDatabase, type SqliteDatabase } from "../../../lib/sqlite.ts";
import { projectActivity } from "../../../lib/activity.ts";
import { differentInvoiceDay, isDatedPost } from "../../../lib/activity-changes.ts";
import { validInvoiceDay } from "../../../lib/invoice-dates.ts";
import type { DateAlert, DateAlerts } from "../../invoice-date-alert-types.ts";

const batchSize = 10;
const reply = (value: unknown, status = 200) => Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
const denied = () => reply({ error: "غير مصرح" }, 403);

async function reviewer(db: SqliteDatabase, principal: Principal | null) {
  if (cloudScope()&&principal?.principalType==="user"&&hasCapability(principal,"activity.view"))return principal.userId;
  if (principal?.principalType === "owner") return "owner";
  if (principal?.principalType !== "user" || !hasCapability(principal, "settings.users.manage") ||
      !hasCapability(principal, "activity.view")) return null;
  // A legacy installation may have only a single administrator and no owner account.
  // The normal journal visibility rules still apply to each document.
  const users = await db.collection("users").find().toArray();
  const managers = users.filter(user => user.isActive === true && Array.isArray(user.permissions) &&
    user.permissions.includes("settings.users.manage"));
  if (users.some(user => user.owner === true || user.id === "owner") || managers.length !== 1 ||
      managers[0].id !== principal.userId) return null;
  return principal.userId;
}

function notification(json: string, principal: Principal, viewer: string): DateAlert | null {
  const row = projectActivity(JSON.parse(json), principal);
  if (!row || row.origin !== "live" || row.actor.type !== "user" || row.actor.id === viewer ||
      row.entityType !== "document") return null;
  const change = row.changes.find(c => c.entityType === "document" && c.entityId === row.entityId);
  const before = validInvoiceDay(change?.before?.businessDate);
  const after = validInvoiceDay(change?.after?.businessDate);
  if (!after) return null;
  const edit = row.action.endsWith(".update");
  if (edit) {
    if (!before || before === after || !isDatedPost(row.action.replace(/\.update$/, ".post"))) return null;
  } else if (!differentInvoiceDay(row)) return null;
  const original = change?.after?.recordedAt;
  return { id:row.id, actor:row.actor.name, reference:row.reference, operation:row.action,
    recordedAt:row.recordedAt, before:edit ? before : null, after,
    originalRecordedAt:edit && typeof original === "string" && Number.isFinite(Date.parse(original)) ? original : null };
}

const history = `SELECT a.data_json FROM audit_events a
  WHERE json_extract(a.data_json,'$.action')='activity.operation'
    AND json_extract(a.data_json,'$.activityVersion')=1
    AND json_extract(a.data_json,'$.origin')='live'
    AND json_extract(a.data_json,'$.actor.type')='user'
    AND json_extract(a.data_json,'$.entityType')='document'`;

// The summary contains no financial lines. Avoid rescanning a large journal on
// every focus/interval when neither this connection nor another writer changed it.
const cache = new WeakMap<SqliteDatabase, { stamp: string; value: DateAlerts }>();
function pending(db: SqliteDatabase, principal: Principal, viewer: string): DateAlerts {
  const connection = db.native;
  const stamp = JSON.stringify([viewer, principal.permissions, connection.pragma("data_version", { simple: true }),
    connection.prepare("SELECT total_changes() AS changes").get()]);
  const cached = cache.get(db);
  if (!connection.inTransaction && cached?.stamp === stamp) return cached.value;
  const hasReviews = connection.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='owner_date_reviews'").get();
  const exclude = hasReviews ? " AND NOT EXISTS (SELECT 1 FROM owner_date_reviews r WHERE r.viewer=? AND r.event_id=a.record_key)" : "";
  const query = connection.prepare(history + exclude + " ORDER BY json_extract(a.data_json,'$.sequence') DESC");
  const data = query.iterate(...(hasReviews ? [viewer] : [])) as Iterable<{data_json:string}>;
  const value: DateAlerts = { rows: [], total: 0 };
  for (const item of data) {
    const alert = notification(item.data_json, principal, viewer);
    if (!alert) continue;
    value.total++;
    if (value.rows.length < batchSize) value.rows.push(alert);
  }
  if (!connection.inTransaction) cache.set(db, { stamp, value });
  return value;
}

export async function GET(request: Request) {
  if(isCloudRequest(request))return cloudRoute(request,GET);

  const locked = await requireValidLicense(); if (locked) return locked;
  const principal = await getPrincipalFromRequest(request);
  if (!principal) return reply({error:"غير مصرح"},401);
  const db = await getDatabase(), viewer = await reviewer(db,principal);
  if (!viewer) return denied();
  return reply(pending(db, principal, viewer));
}

export async function POST(request: Request) {
  if(isCloudRequest(request))return cloudRoute(request,POST);

  const locked = await requireValidLicense(); if (locked) return locked;
  if (!validSameOrigin(request)) return denied();
  const body = await request.json().catch(() => null);
  const ids: unknown = body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > batchSize ||
      ids.some(id => typeof id !== "string" || !id || id.length > 150)) return reply({error:"طلب غير صالح"},400);
  const db = await getDatabase();
  return db.transaction(async () => {
    const principal = await getPrincipalFromRequest(request);
    if (!principal) return reply({error:"غير مصرح"},401);
    const viewer = await reviewer(db, principal);
    if (!viewer) return denied();
    const lookup = db.native.prepare(history + " AND a.record_key=?");
    const selected = [...new Set<string>(ids)];
    for (const id of selected) {
      const item = lookup.get(id) as {data_json:string} | undefined;
      if (!item || notification(item.data_json,principal,viewer)?.id !== id) return reply({error:"طلب غير صالح"},400);
    }
    // Keep acknowledgements on this installation. Never edit or delete audit events.
    db.native.exec("CREATE TABLE IF NOT EXISTS owner_date_reviews(viewer TEXT NOT NULL,event_id TEXT NOT NULL,reviewed_at TEXT NOT NULL,PRIMARY KEY(viewer,event_id))");
    const insert = db.native.prepare("INSERT OR IGNORE INTO owner_date_reviews(viewer,event_id,reviewed_at) VALUES(?,?,?)");
    for (const id of selected) insert.run(viewer,id,new Date().toISOString());
    cache.delete(db);
    return reply({ok:true});
  });
}
