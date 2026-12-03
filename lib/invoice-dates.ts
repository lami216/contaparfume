type InvoiceDateSource = { kind?: unknown; invoiceDateVersion?: unknown; operationDateVersion?: unknown; businessDate?: unknown; occurredAt?: unknown; recordedAt?: unknown; createdAt?: unknown };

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

export function invoiceCreateDateTime(value: unknown, now = new Date()) {
  const day = value === undefined ? localShopDay(now) : validInvoiceDay(value);
  if (!day) throw new InvoiceDateTimeError("تاريخ الفاتورة غير صالح");
  if (!Number.isFinite(now.valueOf())) throw new InvoiceDateTimeError("وقت تسجيل الفاتورة غير صالح", 500);
  const recordedAt = now.toISOString();
  return { invoiceDateVersion: 1 as const, businessDate: day, occurredAt: recordedAt, recordedAt, createdAt: recordedAt };
}

/** New clocks are validated opt-in. An old backup is never assigned a guessed recording time. */
export function assertInvoiceDateSnapshot(document: InvoiceDateSource): void {
  if (document.invoiceDateVersion === undefined) return;
  const at = document.occurredAt;
  const validInstant = typeof at === "string" && Number.isFinite(Date.parse(at)) && new Date(at).toISOString() === at;
  if (document.invoiceDateVersion !== 1 || !["sale", "purchase"].includes(String(document.kind)) ||
    !validInvoiceDay(document.businessDate) || !validInstant || document.recordedAt !== at || document.createdAt !== at) {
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
  if (operationDay) return { operationDateVersion: 1 as const, businessDate: operationDay, ...(typeof document.recordedAt === "string" ? { recordedAt: document.recordedAt } : {}) };
  return document.kind === "sale" || document.kind === "purchase"
    ? { businessDate: invoiceEffectiveDay(document), ...(document.invoiceDateVersion === 1 ? { invoiceDateVersion: 1 as const } : {}), ...(typeof document.recordedAt === "string" ? { recordedAt: document.recordedAt } : {}) }
    : {};
}

/** A normal edit cannot silently move an existing invoice between accounting periods. */
export function assertInvoiceDateUnchanged(value: unknown, original: InvoiceDateSource) {
  if (value === undefined) return;
  const day = validInvoiceDay(value);
  if (!day) throw new InvoiceDateTimeError("تاريخ الفاتورة غير صالح");
  if (day !== invoiceEffectiveDay(original)) throw new InvoiceDateTimeError("لا يمكن تغيير تاريخ الفاتورة بعد حفظها", 409);
}

export function accountingDateSortKey(row: { businessDate?: unknown; occurredAt?: unknown }): string {
  const occurredAt = String(row.occurredAt ?? "");
  return `${validInvoiceDay(row.businessDate) ?? occurredAt.slice(0, 10)}|${occurredAt}`;
}

export function partyLedgerDateSortKey(row: Pick<InvoiceDateSource, "invoiceDateVersion" | "businessDate" | "occurredAt">): string {
  const occurredAt = String(row.occurredAt ?? "");
  const accountingDay = row.invoiceDateVersion === 1 ? validInvoiceDay(row.businessDate) : null;
  const ledgerDay = accountingDay ?? occurredAt.slice(0, 10);
  const recorded = new Date(occurredAt);
  if (!Number.isFinite(recorded.valueOf())) return `${ledgerDay}|${occurredAt}`;

  // Use the clock shown in the statement, keeping the recorded instant as a tie-breaker.
  // Converting with the offset of the recorded instant avoids DST shifts on a backdated day.
  const local = new Date(recorded.valueOf() - recorded.getTimezoneOffset() * 60_000).toISOString();
  const displayTime = accountingDay ? accountingDay + local.slice(10) : local;
  return `${ledgerDay}|${displayTime}|${recorded.toISOString()}`;
}
