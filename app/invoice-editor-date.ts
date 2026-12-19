import { invoiceEffectiveDay, localShopDay } from "../lib/invoice-dates.ts";
import type { DocumentRecord } from "./domain";

type SavedInvoice = Pick<DocumentRecord, "kind" | "businessDate" | "invoiceDateVersion" | "operationDateVersion" | "occurredAt" | "revision">;

// An implicit date is never serialized. A warning that sat open through midnight
// is no longer confirmation for the current day. Ask again against the new day.
export async function newInvoiceDayFields(
  choice: string | undefined, ask: (day: string, today: string) => Promise<boolean>,
  clock: () => string = localShopDay,
): Promise<{ businessDate?: string; confirmedOn?: string } | null> {
  if (!choice) return {};
  for (;;) {
    const today = clock();
    if (choice === today) return {};
    if (!await ask(choice, today)) return null;
    if (clock() === today) return { businessDate: choice, confirmedOn: today };
  }
}

export type InvoiceDayPreview = { day: string; today: string; previous: string | null };
export type ReviewInvoiceDay = (preview: InvoiceDayPreview) => Promise<boolean>;
export type EditorVersion = { id: string; revision: number };

export function editorIsCurrent(id: string | null, version: EditorVersion | null,
  live: { id: string; status: string; revision?: number } | null) {
  if (!id) return !live;
  return !!version && version.id === id && live?.id === id && live.status === "posted" &&
    version.revision === Number(live.revision ?? 0);
}

// Only the date control supplies a reviewer. A plain command cannot silently
// promote its businessDate to a reviewed change. Send the same bytes both times.
type CloudVersion={shopId:string;revision:number};
export function cloudHeaders(cloud?:CloudVersion):Record<string,string>{
  return cloud?{"X-Cloud-Shop":cloud.shopId,"X-Cloud-Revision":String(cloud.revision)}:{};
}
export async function sendAccountingCommand(payload: string, review?: ReviewInvoiceDay,cloud?:CloudVersion) {
  const key = crypto.randomUUID();
  const send = (approval?: string) => fetch("/api/command", {
    method:"POST", body:payload, headers:{"content-type":"application/json", "Idempotency-Key":key,...cloudHeaders(cloud),
      ...(approval ? {"X-Invoice-Date-Review":approval} : {})},
  });
  if (!review) return send();
  const response = await send("prepare");
  if (!response.ok) return response;
  const preview = await response.json();
  if (!preview || typeof preview.ticket !== "string" || !preview.ticket) throw new Error("طلب تصحيح تاريخ الفاتورة غير صالح");
  if (!await review(preview)) return null;
  return send(preview.ticket);
}

// Empty is deliberate. A new invoice follows the shop clock until the server saves
// it. An existing invoice follows its stored day, even when that day isn't today.
export function invoiceEditorDay(choice: string, invoice: SavedInvoice | null, today: string) {
  return choice || (invoice ? invoiceEffectiveDay(invoice) : today);
}

export function invoiceDayChoice(value: string, invoice: SavedInvoice | null, today: string) {
  return value === invoiceEditorDay("", invoice, today) ? "" : value;
}

export function invoiceDayFields(choice: string, invoice: SavedInvoice | null): { businessDate?: string; expectedRevision?: number } {
  if (!choice || (invoice && choice === invoiceEffectiveDay(invoice))) return {};
  return invoice ? { businessDate: choice, expectedRevision: Number(invoice.revision ?? 0) } : { businessDate: choice };
}
