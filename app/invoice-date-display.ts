import { invoiceEffectiveDay } from "../lib/invoice-dates";
import { formatDate, formatDateTime, type DocumentRecord } from "./domain";
import { localBusinessDay } from "./history-filters";

const formatCalendarDay = (day: string) => formatDate(day, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
type InvoiceDisplayDates = Pick<DocumentRecord, "kind" | "invoiceDateVersion" | "businessDate" | "occurredAt">;

function displayedAccountingDay(document: InvoiceDisplayDates) {
  return (document.kind === "sale" || document.kind === "purchase") && document.invoiceDateVersion === 1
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

export function formatInvoiceDateTime(document: InvoiceDisplayDates) {
  const day = displayedAccountingDay(document);
  return day ? formatAccountingDateTime(day, document.occurredAt) : formatDateTime(document.occurredAt);
}

export function formatInvoiceReportDay(row: { occurredAt: string; businessDate?: unknown; invoiceDateVersion?: unknown }) {
  return row.invoiceDateVersion === 1 && typeof row.businessDate === "string" ? formatCalendarDay(row.businessDate) : formatDate(row.occurredAt);
}
