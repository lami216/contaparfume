import type { ActivityRow, ActivityValues } from "../app/activity-types.ts";
import { localShopDay, validInvoiceDay } from "./invoice-dates.ts";

const metadata = new Set(["id", "createdAt", "updatedAt", "revision", "recordedAt", "sequence"]);
function comparable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(comparable);
  if (value && typeof value === "object") {
    const fields = value as ActivityValues;
    return Object.fromEntries(Object.keys(fields).sort().filter(key => !metadata.has(key) && fields[key] != null)
      .map(key => [key, comparable(fields[key])]));
  }
  return value;
}

const invoicePosts = new Set(["sale.post", "purchase.post", "decant-sale.post", "decant-purchase.post", "perfume-remainder-sale.post"]);
const datedPosts = new Set([...invoicePosts, "expense.post", "party-cash.post", "party-opening.post",
  "account-transfer.post", "account-adjustment.post", "transfer.post", "adjustment.post", "employee-payment.post"]);
export function isDatedPost(action: string) { return datedPosts.has(action); }

function postedDocument(row: ActivityRow) {
  if (!isDatedPost(row.action)) return;
  const invoice = row.changes.find(c => c.entityType === "document" && c.entityId === row.entityId)?.after;
  // A party receipt has kind "payment". Never reinterpret an invoice
  // snapshot attached to a different operation as a separate movement.
  const expectedKind = row.action === "party-cash.post" ? "payment"
    : row.action === "perfume-remainder-sale.post" ? "decant-sale" : row.action.split(".")[0];
  if (invoice?.kind && invoice.kind !== expectedKind) return;
  return invoice;
}

/** Read the reason captured on creation, never the current shop setting. */
export function overnightInvoice(row: ActivityRow) {
  if (!invoicePosts.has(row.action)) return;
  const invoice = postedDocument(row);
  if (!invoice || typeof invoice.dayCutoff !== "string" || typeof invoice.recordedAt !== "string" ||
      !Number.isFinite(Date.parse(invoice.recordedAt)) || !validInvoiceDay(invoice.businessDate)) return;
  const mode = invoice.overnightPosting;
  if (mode === "automatic" || mode === "manual") {
    return { mode, time: invoice.dayCutoff, recordedAt: invoice.recordedAt };
  }
}

/** An explicit exception is reviewable. Ordinary automatic rollovers are not staff date changes. */
export function differentInvoiceDay(row: ActivityRow) {
  const invoice = postedDocument(row);
  const day = validInvoiceDay(invoice?.businessDate ?? row.businessDate);
  if (!day || !invoice || typeof invoice.recordedAt !== "string") return false;
  if (invoice.overnightPosting === "automatic") return false;
  if (invoice.overnightPosting === "manual") return true;
  const stamp = new Date(invoice.recordedAt);
  const recordedDay = validInvoiceDay(invoice.recordedDay) ?? (Number.isFinite(+stamp) ? localShopDay(stamp) : null);
  return !!recordedDay && recordedDay !== day;
}

/** A report projection only. The underlying journal retains every event. */
export function isReportChange(row: ActivityRow): boolean {
  if (overnightInvoice(row) || differentInvoiceDay(row)) return true;
  if (["backup", "import", "session"].includes(row.entityType)) return false;
  const verb = row.action.split(".").at(-1);
  if (["void","delete","archive","restore","correct"].includes(verb ?? "")) return true;
  if (!["update","edit","set","apply"].includes(verb ?? "") && !row.action.includes("-correction.")) return false;
  return row.changes.some(c => c.entityType === row.entityType && c.entityId === row.entityId &&
    JSON.stringify(comparable(c.before)) !== JSON.stringify(comparable(c.after)));
}
