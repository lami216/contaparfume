import { localShopDay, partyLedgerDateSortKey, validInvoiceDay } from "./invoice-dates.ts";
import type { SqliteDatabase } from "./sqlite.ts";

import { cutoffFields, shopDayAt } from "./shop-day.ts";

type DateSource = {
  dayCutoff?: unknown;
  invoiceDateVersion?: unknown;
  kind?: unknown;
  type?: unknown;
  businessDate?: unknown;
  occurredAt?: unknown;
  recordedAt?: unknown;
  createdAt?: unknown;
  operationDateVersion?: unknown;
};

export function isPayrollDocumentKind(kind: unknown) {
  return kind === "employee-payment" || kind === "employee-accrual" || kind === "employee-opening" || kind === "employee-closure";
}

function instant(value: unknown) {
  if (typeof value !== "string" || !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function checkedOperationDay(value: unknown) {
  const day = validInvoiceDay(value);
  if (!day) throw Object.assign(new Error("تاريخ الحركة المحتسب غير صالح"), { status: 400 });
  return day;
}

function checkedRecordingTime(now: Date) {
  if (!Number.isFinite(now.valueOf())) throw Object.assign(new Error("وقت تسجيل الحركة غير صالح"), { status: 500 });
  return now.toISOString();
}

/** Keep accounting periods independent of the instant written to the journal. */
export function operationCreateDates(value: unknown, now = new Date(), dayCutoff = "00:00") {
  const recordedAt = checkedRecordingTime(now);
  const businessDate = value === undefined ? shopDayAt(now, dayCutoff) : checkedOperationDay(value);
  return { ...cutoffFields(dayCutoff), operationDateVersion: 1 as const, businessDate, occurredAt: recordedAt, recordedAt, createdAt: recordedAt };
}

export function operationEditDates(value: unknown, original: DateSource, now = new Date()) {
  if (value === undefined) return {};
  const businessDate = checkedOperationDay(value);
  if (original.operationDateVersion === 1 && businessDate === original.businessDate) return {};
  return { operationDateVersion: 1 as const, businessDate, updatedAt: checkedRecordingTime(now) };
}

export function assertOperationDateSnapshot(source: DateSource) {
  if (source.operationDateVersion === undefined) return;
  if (source.operationDateVersion !== 1 || !validInvoiceDay(source.businessDate) || !instant(source.occurredAt) ||
      (source.recordedAt != null && !instant(source.recordedAt))) {
    throw Object.assign(new Error("بيانات التاريخ المحتسب أو وقت التسجيل غير صالحة"), { status: 400 });
  }
}

export function financialMovementDateCondition(from: string | undefined, to: string | undefined, legacyDatedKinds: readonly string[]) {
  if (!from && !to) return {};
  const utcEnd = to ? new Date(`${to}T00:00:00.000Z`) : null;
  const localEnd = to ? new Date(`${to}T00:00:00`) : null;
  if (utcEnd) utcEnd.setUTCDate(utcEnd.getUTCDate() + 1);
  if (localEnd) localEnd.setDate(localEnd.getDate() + 1);
  const dated = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
  const legacy = { ...(from ? { $gte: `${from}T00:00:00.000Z` } : {}), ...(utcEnd ? { $lt: utcEnd.toISOString() } : {}) };
  const actual = { ...(from ? { $gte: new Date(`${from}T00:00:00`).toISOString() } : {}), ...(localEnd ? { $lt: localEnd.toISOString() } : {}) };
  return { $or: [
    { operationDateVersion: 1, businessDate: dated },
    { operationDateVersion: { $ne: 1 }, type: { $in: legacyDatedKinds }, occurredAt: legacy },
    { operationDateVersion: { $ne: 1 }, $and: legacyDatedKinds.map(type => ({ type: { $ne: type } })), occurredAt: actual },
  ] };
}

export function datedOperationFields(source?: DateSource): { operationDateVersion?: 1; businessDate?: string; recordedAt?: string; dayCutoff?: string } {
  if (source?.operationDateVersion !== 1) return {};
  const businessDate = validInvoiceDay(source.businessDate);
  if (!businessDate) return {};
  const recordedAt = instant(source.recordedAt);
  return { ...cutoffFields(source.dayCutoff), operationDateVersion: 1 as const, businessDate, ...(recordedAt ? { recordedAt } : {}) };
}

export function stockMovementOperationDates(movement: DateSource, document?: DateSource) {
  const selected = datedOperationFields(document?.operationDateVersion === 1 ? document : movement);
  if (!selected.businessDate) return {};
  // A revised stock document can retain its original time while the movement
  // created by its edit or void was recorded at a later, independent instant.
  const recordedAt = instant(movement.createdAt) ?? instant(movement.occurredAt) ?? instant(movement.recordedAt);
  return { ...cutoffFields(selected.dayCutoff), operationDateVersion: 1 as const, businessDate: selected.businessDate, ...(recordedAt ? { recordedAt } : {}) };
}

const stockDocumentKinds = ["adjustment", "transfer", "sale", "purchase", "decant-sale", "decant-purchase", "return"];
const stockReferenceBatchSize = 1000;

export function stockReferenceBatches<T>(values: readonly T[]) {
  const batches: T[][] = [];
  for (let i = 0; i < values.length; i += stockReferenceBatchSize) {
    batches.push(values.slice(i, i + stockReferenceBatchSize));
  }
  return batches;
}

export async function markedStockDocumentIds(db: SqliteDatabase, from?: string | null, to?: string | null) {
  const businessDate = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
  const [documents, movements] = await Promise.all([
    db.collection("documents").find({ operationDateVersion: 1, kind: { $in: stockDocumentKinds }, businessDate }).project({ id: 1 }).toArray(),
    db.collection("stockMovements").find({ operationDateVersion: 1, businessDate }).project({ documentId: 1 }).toArray(),
  ]);
  return [...new Set([...documents.map(row => String(row.id ?? "")), ...movements.map(row => String(row.documentId ?? ""))].filter(Boolean))];
}

export async function stockMovementCandidates(
  db: SqliteDatabase, scope: Record<string, unknown>, actualDate: Record<string, unknown>, documentIds: string[],
) {
  const collection = db.collection("stockMovements");
  const sort = { occurredAt: -1, id: -1 };
  if (documentIds.length <= stockReferenceBatchSize) {
    const dates = documentIds.length ? { $or: [actualDate, { documentId: { $in: documentIds } }] } : actualDate;
    return collection.find({ ...scope, ...dates }).sort(sort).toArray();
  }
  const batches = stockReferenceBatches(documentIds);
  const [actual, ...dated] = await Promise.all([
    collection.find({ ...scope, ...actualDate }).toArray(),
    ...batches.map(ids => collection.find({ ...scope, documentId: { $in: ids } }).toArray()),
  ]);
  const unique = new Map([...actual, ...dated.flat()].map(row => [row._id ?? row.id, row]));
  return [...unique.values()].sort((a, b) =>
    String(b.occurredAt).localeCompare(String(a.occurredAt)) || String(b.id).localeCompare(String(a.id)));
}

export function payrollOperationDates(document: DateSource): { businessDate?: string; recordedAt?: string | null; dayCutoff?: string } {
  if (!isPayrollDocumentKind(document.kind)) return {};
  const businessDate = validInvoiceDay(document.businessDate) ?? validInvoiceDay(String(document.occurredAt ?? "").slice(0, 10));
  if (!businessDate) return {};
  return { ...cutoffFields(document.dayCutoff), businessDate, recordedAt: instant(document.recordedAt) ?? instant(document.createdAt) };
}

/** Keep the existing effective-day prefix for period queries and backup validation. */
export function payrollSaveDates(businessDate: string, now: Date, previous?: DateSource) {
  if (!previous) {
    const recordedAt = now.toISOString();
    return { businessDate, recordedAt, createdAt: recordedAt, occurredAt: businessDate + recordedAt.slice(10) };
  }
  const recordedAt = payrollOperationDates(previous).recordedAt;
  const time = recordedAt ?? instant(previous.occurredAt);
  return { businessDate, occurredAt: businessDate + (time?.slice(10) ?? "T12:00:00.000Z"), ...(recordedAt ? { recordedAt } : {}), updatedAt: now.toISOString() };
}

export function financialOperationDates(movement: DateSource, document?: DateSource): { operationDateVersion?: 1; businessDate?: string; recordedAt?: string | null; dayCutoff?: string } {
  // Resolve the original tender through the invoice at read time. A date-only
  // correction never rewrites money, and independent receipts keep their own day.
  const invoiceKind = typeof movement.type === "string" ? movement.type.split(":")[0] : "";
  if (document?.invoiceDateVersion === 1 && document.kind === invoiceKind &&
      (invoiceKind === "sale" || invoiceKind === "purchase")) {
    const businessDate = validInvoiceDay(document.businessDate);
    const recordedAt = instant(document.recordedAt) ?? instant(movement.recordedAt);
    if (businessDate) return { ...cutoffFields(document.dayCutoff), operationDateVersion: 1 as const,
      businessDate, ...(recordedAt ? { recordedAt } : {}) };
  }
  const selected = datedOperationFields(document?.operationDateVersion === 1 ? document : movement);
  if (selected.businessDate) return selected;
  if (movement.type === "employee-payment") {
    return payrollOperationDates(document?.kind === "employee-payment" ? document : { ...movement, kind: "employee-payment" });
  }
  if (document?.kind !== "expense") return {};
  const businessDate = validInvoiceDay(document.businessDate);
  const recordedAt = instant(document.recordedAt);
  return businessDate ? { ...cutoffFields(document.dayCutoff), businessDate, ...(recordedAt ? { recordedAt } : {}) } : {};
}

/** Match the day and local clock shown to the user across UTC midnight. */
export function operationDateSortKey(source: DateSource) {
  const accountingDay = validInvoiceDay(source.businessDate);
  const occurredAt = instant(source.recordedAt) ?? instant(source.occurredAt);
  if (!occurredAt) return String(source.occurredAt ?? "");
  const businessDate = accountingDay ?? localShopDay(new Date(occurredAt));
  return partyLedgerDateSortKey({ invoiceDateVersion: 1, businessDate, occurredAt, dayCutoff: source.dayCutoff });
}
