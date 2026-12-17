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

/** Compare the original invoice clock, not the moment the audit event was inserted. */
export function differentInvoiceDay(row: ActivityRow) {
  if (!["sale.post","purchase.post","decant-sale.post","decant-purchase.post","perfume-remainder-sale.post"].includes(row.action)) return false;
  const invoice = row.changes.find(c => c.entityType === "document" && c.entityId === row.entityId)?.after;
  const day = validInvoiceDay(invoice?.businessDate ?? row.businessDate);
  if (!day || !invoice || typeof invoice.recordedAt !== "string") return false;
  const stamp = new Date(invoice.recordedAt);
  const recordedDay = validInvoiceDay(invoice.recordedDay) ?? (Number.isFinite(+stamp) ? localShopDay(stamp) : null);
  return !!recordedDay && recordedDay !== day;
}

/** A report projection only. The underlying journal retains every event. */
export function isReportChange(row: ActivityRow): boolean {
  if (differentInvoiceDay(row)) return true;
  if (["backup", "import", "session"].includes(row.entityType)) return false;
  const verb = row.action.split(".").at(-1);
  if (["void","delete","archive","restore","correct"].includes(verb ?? "")) return true;
  if (!["update","edit","set","apply"].includes(verb ?? "") && !row.action.includes("-correction.")) return false;
  return row.changes.some(c => c.entityType === row.entityType && c.entityId === row.entityId &&
    JSON.stringify(comparable(c.before)) !== JSON.stringify(comparable(c.after)));
}
