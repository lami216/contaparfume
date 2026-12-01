import { invoiceEffectiveDay } from "../lib/invoice-dates";
import { formatDate, formatDateTime, type DocumentRecord } from "./domain";

const formatCalendarDay = (day: string) => formatDate(day, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });

export function formatAccountingDateTime(day: string, savedAt: string) {
  const dayLabel = formatCalendarDay(day);
  const timeLabel = formatDate(savedAt, { hour: "2-digit", minute: "2-digit" });
  return dayLabel + " " + timeLabel;
}

export function formatInvoiceDateTime(document: Pick<DocumentRecord, "kind" | "invoiceDateVersion" | "businessDate" | "occurredAt">) {
  return (document.kind === "sale" || document.kind === "purchase") && document.invoiceDateVersion === 1
    ? formatAccountingDateTime(invoiceEffectiveDay(document), document.occurredAt)
    : formatDateTime(document.occurredAt);
}

export function formatInvoiceReportDay(row: { occurredAt: string; businessDate?: unknown; invoiceDateVersion?: unknown }) {
  return row.invoiceDateVersion === 1 && typeof row.businessDate === "string" ? formatCalendarDay(row.businessDate) : formatDate(row.occurredAt);
}
