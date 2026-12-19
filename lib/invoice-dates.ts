import { beforeShopCutoff, cutoffFields, shopDayAt } from "./shop-day.ts";

type InvoiceDateSource = { dayCutoff?: unknown; kind?: unknown; invoiceDateVersion?: unknown; legacyInvoiceTimestamp?: unknown; operationDateVersion?: unknown; businessDate?: unknown; occurredAt?: unknown; recordedAt?: unknown; createdAt?: unknown };

class InvoiceDateTimeError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

/** A calendar day is not an instant and must never pass through local/UTC conversion. */
export function validInvoiceDay(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value ? value : null;
}

export function localShopDay(now = new Date()): string {
  if (!Number.isFinite(now.valueOf())) throw new InvoiceDateTimeError("وقت تسجيل الفاتورة غير صالح", 500);
  return `${String(now.getFullYear()).padStart(4, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function invoiceCreateDateTime(value: unknown, now = new Date(), dayCutoff = "00:00") {
  const day = value === undefined ? (dayCutoff === "00:00" ? localShopDay(now) : shopDayAt(now, dayCutoff)) : validInvoiceDay(value);
  if (!day) throw new InvoiceDateTimeError("تاريخ الفاتورة غير صالح");
  if (!Number.isFinite(now.valueOf())) throw new InvoiceDateTimeError("وقت تسجيل الفاتورة غير صالح", 500);
  const recordedAt = now.toISOString();
  return { ...cutoffFields(dayCutoff), invoiceDateVersion: 1 as const, businessDate: day, occurredAt: recordedAt, recordedAt, createdAt: recordedAt };
}

function validLegacyInstant(value: unknown): value is string {
  return typeof value === "string" && !!validInvoiceDay(value.slice(0, 10)) &&
    (value.length === 10 || value[10] === "T") && Number.isFinite(Date.parse(value));
}

/** New clocks are validated opt-in. An old backup is never assigned a guessed recording time. */
export function assertInvoiceDateSnapshot(document: InvoiceDateSource): void {
  if (document.invoiceDateVersion === undefined && document.legacyInvoiceTimestamp === undefined) return;
  const at = document.occurredAt;
  const validInstant = typeof at === "string" && Number.isFinite(Date.parse(at)) && new Date(at).toISOString() === at;
  // An explicitly re-dated old invoice can lack a recording clock. Never
  // fabricate one or relax the original invariant for newly issued invoices.
  const validClocks = document.legacyInvoiceTimestamp !== undefined
    ? document.legacyInvoiceTimestamp === at && validLegacyInstant(at) &&
      [document.recordedAt, document.createdAt].every(value => value == null || validLegacyInstant(value))
    : validInstant && document.recordedAt === at && document.createdAt === at;
  if (document.invoiceDateVersion !== 1 || !["sale", "purchase"].includes(String(document.kind)) ||
    !validInvoiceDay(document.businessDate) || !validClocks) {
    throw new InvoiceDateTimeError("بيانات تاريخ الفاتورة ووقت تسجيلها غير صالحة");
  }
}

/** Explicitly selected calendar days do not rewrite old/imported timestamps. */
export function invoiceEffectiveDay(document: InvoiceDateSource): string {
  const markedInvoice = document.invoiceDateVersion === 1 && (document.kind === "sale" || document.kind === "purchase");
  const selected = markedInvoice || document.operationDateVersion === 1 ? validInvoiceDay(document.businessDate) : null;
  return selected ?? String(document.occurredAt ?? "").slice(0, 10);
}

export function invoiceReportingFields(document: InvoiceDateSource) {
  const operationDay = document.operationDateVersion === 1 ? validInvoiceDay(document.businessDate) : null;
  if (operationDay) return { ...cutoffFields(document.dayCutoff), operationDateVersion: 1 as const, businessDate: operationDay, ...(typeof document.recordedAt === "string" ? { recordedAt: document.recordedAt } : {}) };
  return document.kind === "sale" || document.kind === "purchase"
    ? { ...cutoffFields(document.dayCutoff), businessDate: invoiceEffectiveDay(document), ...(document.invoiceDateVersion === 1 ? { invoiceDateVersion: 1 as const } : {}), ...(typeof document.recordedAt === "string" ? { recordedAt: document.recordedAt } : {}) }
    : {};
}

/** Only an explicit calendar choice changes the commercial reporting period. */
export function invoiceDateCorrection(value: unknown, original: InvoiceDateSource) {
  if (value === undefined) return null;
  const businessDate = validInvoiceDay(value);
  if (!businessDate) throw new InvoiceDateTimeError("تاريخ الفاتورة غير صالح");
  if (businessDate === invoiceEffectiveDay(original)) return null;
  const patch = {
    invoiceDateVersion: 1 as const, businessDate,
    ...(original.invoiceDateVersion === undefined ? { legacyInvoiceTimestamp: original.occurredAt } : {}),
  };
  assertInvoiceDateSnapshot({ ...original, ...patch });
  return patch;
}

export function accountingDateSortKey(row: { businessDate?: unknown; occurredAt?: unknown }): string {
  const occurredAt = String(row.occurredAt ?? "");
  return `${validInvoiceDay(row.businessDate) ?? occurredAt.slice(0, 10)}|${occurredAt}`;
}

export function partyLedgerDateSortKey(row: Pick<InvoiceDateSource, "dayCutoff" | "invoiceDateVersion" | "businessDate" | "occurredAt">): string {
  const occurredAt = String(row.occurredAt ?? "");
  const accountingDay = row.invoiceDateVersion === 1 ? validInvoiceDay(row.businessDate) : null;
  const ledgerDay = accountingDay ?? occurredAt.slice(0, 10);
  const recorded = new Date(occurredAt);
  if (!Number.isFinite(recorded.valueOf())) return `${ledgerDay}|${occurredAt}`;

  // Use the clock shown in the statement, keeping the recorded instant as a tie-breaker.
  // Converting with the offset of the recorded instant avoids DST shifts on a backdated day.
  const local = new Date(recorded.valueOf() - recorded.getTimezoneOffset() * 60_000).toISOString();
  const overnight = accountingDay && beforeShopCutoff(recorded, row.dayCutoff);
  const displayTime = accountingDay ? accountingDay + (overnight ? "Z" : "") + local.slice(10) : local;
  return `${ledgerDay}|${displayTime}|${recorded.toISOString()}`;
}

/** A normal edit cannot silently move an existing invoice between accounting periods. */
export function assertInvoiceDateUnchanged(value: unknown, original: InvoiceDateSource) {
  if (value === undefined) return;
  const day = validInvoiceDay(value);
  if (!day) throw new InvoiceDateTimeError("تاريخ الفاتورة غير صالح");
  if (day !== invoiceEffectiveDay(original)) throw new InvoiceDateTimeError("لا يمكن تغيير تاريخ الفاتورة بعد حفظها", 409);
}

