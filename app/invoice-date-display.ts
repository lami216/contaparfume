import { invoiceEffectiveDay, validInvoiceDay } from "../lib/invoice-dates";
import { isPayrollDocumentKind, payrollOperationDates } from "../lib/operation-dates";
import { formatDate, formatDateTime, type DocumentRecord } from "./domain";
import { localBusinessDay } from "./history-filters";

const formatCalendarDay = (day: string) => formatDate(day, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
type InvoiceDisplayDates = Pick<DocumentRecord, "kind" | "invoiceDateVersion" | "operationDateVersion" | "businessDate" | "occurredAt" | "recordedAt" | "createdAt">;

function displayedAccountingDay(document: InvoiceDisplayDates) {
  // The filter and the printed date must use the same day. In particular an
  // old UTC timestamp is not a new calendar date when the PC offset changes.
  if (document.kind === "sale" || document.kind === "purchase" || document.operationDateVersion === 1)
    return validInvoiceDay(invoiceEffectiveDay(document));
  return null;
}

export function invoiceHistoryDisplayDay(document: InvoiceDisplayDates) {
  return displayedAccountingDay(document) ?? localBusinessDay(document.occurredAt);
}

export function invoiceDateSortValue(document: InvoiceDisplayDates) {
  const day = displayedAccountingDay(document);
  const savedAt = new Date(document.occurredAt);
  if (!day || !Number.isFinite(savedAt.getTime())) return document.occurredAt;
  const [year, month, date] = day.split("-").map(Number);
  savedAt.setFullYear(year, month - 1, date);
  return savedAt.toISOString();
}

// Do not pair the hour of a later real posting with a different accounting day.
export function invoiceTableDate(day: string, recordedAt: unknown, accounting: string, actual: string) {
  const date = formatCalendarDay(day);
  if (typeof recordedAt !== "string" || !Number.isFinite(Date.parse(recordedAt))) return date;
  if (localBusinessDay(recordedAt) === day) return formatAccountingDateTime(day, recordedAt);
  return date + " (" + accounting + ") · " + actual + " " + formatDateTime(recordedAt);
}

export function formatAccountingDateTime(day: string, savedAt: string) {
  const dayLabel = formatCalendarDay(day);
  const timeLabel = formatDate(savedAt, { hour: "2-digit", minute: "2-digit" });
  return dayLabel + " " + timeLabel;
}

type OperationDates = { occurredAt: string; businessDate?: unknown; recordedAt?: unknown; operationDateVersion?: unknown };

export function formatOperationDay(source: OperationDates) {
  const day = validInvoiceDay(source.businessDate);
  return day ? formatCalendarDay(day) : formatDate(source.occurredAt);
}

/** The financial register is grouped by its effective accounting day, not
 * when the operator happened to enter the transaction. No secondary label or
 * time is included in its compact date column. */
export function formatFinancialAccountingDay(source: { occurredAt?: unknown; businessDate?: unknown }) {
  const day = validInvoiceDay(source.businessDate) ?? validInvoiceDay(typeof source.occurredAt === "string" ? source.occurredAt.slice(0, 10) : null);
  return day ? formatCalendarDay(day) : "—";
}

/** Separate actual record timestamps from the effective calendar day. A
 * date-only legacy value (or explicitly unknown recording clock) is not an
 * actual recording timestamp. */
export function formatKnownRecordingTime(value: unknown): string | null {
  return typeof value === "string" && value.includes("T") && Number.isFinite(Date.parse(value)) ? formatDateTime(value) : null;
}

export function formatOperationDateTime(source: OperationDates) {
  const day = validInvoiceDay(source.businessDate);
  const recordedAt = source.recordedAt === undefined && source.operationDateVersion === 1 ? source.occurredAt : source.recordedAt;
  if (!day || recordedAt === undefined) return formatDateTime(source.occurredAt);
  if (typeof recordedAt === "string" && Number.isFinite(Date.parse(recordedAt))) {
    return formatAccountingDateTime(day, recordedAt);
  }
  return formatCalendarDay(day);
}

export function formatInvoiceDateTime(document: InvoiceDisplayDates) {
  if (isPayrollDocumentKind(document.kind)) return formatOperationDateTime({ ...document, ...payrollOperationDates(document) });
  if (document.kind === "expense") return formatOperationDateTime(document);
  if (document.kind === "party-opening" && document.operationDateVersion === 1) {
    return formatOperationDateTime({ ...document, recordedAt: document.recordedAt ?? document.createdAt ?? null });
  }
  const day = displayedAccountingDay(document);
  if (day && document.invoiceDateVersion === 1 && (!document.recordedAt || localBusinessDay(document.recordedAt) !== day)) {
    return formatCalendarDay(day);
  }
  return day ? formatAccountingDateTime(day, document.occurredAt) : formatDateTime(document.occurredAt);
}

export function formatInvoiceReportDay(row: OperationDates & { kind?: unknown; invoiceDateVersion?: unknown }) {
  if (row.kind === "sale" || row.kind === "purchase") {
    const day = validInvoiceDay(invoiceEffectiveDay(row));
    if (day) return formatCalendarDay(day);
  }
  return row.invoiceDateVersion === 1 || row.operationDateVersion === 1 || row.kind === "expense" || isPayrollDocumentKind(row.kind)
    ? formatOperationDay(row)
    : formatDate(row.occurredAt);
}
