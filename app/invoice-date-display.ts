import { invoiceEffectiveDay, validInvoiceDay } from "../lib/invoice-dates";
import { isPayrollDocumentKind, payrollOperationDates } from "../lib/operation-dates";
import { formatDate, formatDateTime, type DocumentRecord } from "./domain";
import { localBusinessDay } from "./history-filters";

const formatCalendarDay = (day: string) => formatDate(day, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
type InvoiceDisplayDates = Pick<DocumentRecord, "kind" | "invoiceDateVersion" | "operationDateVersion" | "businessDate" | "occurredAt" | "recordedAt" | "createdAt">;

function displayedAccountingDay(document: InvoiceDisplayDates) {
  return document.operationDateVersion === 1 || ((document.kind === "sale" || document.kind === "purchase") && document.invoiceDateVersion === 1)
    ? invoiceEffectiveDay(document)
    : null;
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
  return day ? formatAccountingDateTime(day, document.occurredAt) : formatDateTime(document.occurredAt);
}

export function formatInvoiceReportDay(row: OperationDates & { kind?: unknown; invoiceDateVersion?: unknown }) {
  return row.invoiceDateVersion === 1 || row.operationDateVersion === 1 || row.kind === "expense" || isPayrollDocumentKind(row.kind)
    ? formatOperationDay(row)
    : formatDate(row.occurredAt);
}
