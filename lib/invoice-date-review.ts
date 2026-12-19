import { createHash, randomUUID } from "node:crypto";
import { invoiceEffectiveDay, validInvoiceDay } from "./invoice-dates.ts";
import type { SqliteDatabase } from "./sqlite.ts";

import { getDayCutoff } from "./shop-day-settings.ts";
import { shopDayAt } from "./shop-day.ts";

type Body = Record<string, unknown>;
type Review = { binding: string; issuedAt: number; today: string; dayCutoff: string; previous: string | null; day: string };
const message = "راجع تاريخ الفاتورة وأكّد التغيير من خانة التاريخ قبل الحفظ.";
const invalid = () => Object.assign(new Error(message), { status: 409 });
const lifetime = 120_000;
// One local server process. Never persist approvals in drafts, the journal or a backup.
const state = globalThis as typeof globalThis & { __invoiceDayReviews?: Map<string, Review> };
const reviews = state.__invoiceDayReviews ??= new Map<string, Review>();

function binding(request: Request, key: string, fingerprint: string) {
  return createHash("sha256").update(JSON.stringify([request.headers.get("cookie"), key, fingerprint])).digest("hex");
}

export async function prepareInvoiceReview(db: SqliteDatabase, request: Request, body: Body, key: string, fingerprint: string) {
  const day = validInvoiceDay(body.businessDate);
  const type = String(body.type);
  if (!day || !["sale.post","purchase.post","sale.update","purchase.update"].includes(type)) {
    return Response.json({error:"طلب تصحيح تاريخ الفاتورة غير صالح"}, {status:400});
  }
  const dayCutoff = await getDayCutoff(db);
  const today = shopDayAt(new Date(), dayCutoff);
  let previous: string | null = null;
  if (type.endsWith(".update")) {
    const original = await db.collection("documents").findOne({
      id: typeof body.documentId === "string" ? body.documentId.trim() : "", kind: type.split(".")[0], status: "posted",
    });
    if (!original) return Response.json({error:"الفاتورة غير موجودة أو غير قابلة للتعديل"}, {status:404});
    if (original.legacyKey || body.expectedRevision !== Number(original.revision ?? 0)) {
      return Response.json({error:"تغيّرت الفاتورة منذ فتحها. أعد فتحها قبل التعديل."}, {status:409});
    }
    previous = invoiceEffectiveDay(original);
  }
  const issuedAt = performance.now();
  for (const [id, item] of reviews) {
    if (issuedAt - item.issuedAt >= lifetime || reviews.size >= 256) reviews.delete(id);
  }
  const ticket = randomUUID();
  reviews.set(ticket, {binding:binding(request,key,fingerprint), issuedAt, today, dayCutoff, previous, day});
  return Response.json({ticket, today, previous, day}, {headers:{"Cache-Control":"private, no-store"}});
}

export function consumeInvoiceReview(request: Request, key: string, fingerprint: string) {
  const ticket = request.headers.get("X-Invoice-Date-Review");
  if (!ticket) return undefined;
  const review = reviews.get(ticket);
  if (!review || review.binding !== binding(request,key,fingerprint)) throw invalid();
  reviews.delete(ticket);
  return review;
}

// Recheck against the actual saved document and clock inside the accounting transaction.
export function assertInvoiceReview(review: Review | undefined, day: string, previous: string | null, now: Date, dayCutoff = "00:00") {
  if (!review || review.day !== day || review.previous !== previous ||
      performance.now() - review.issuedAt >= lifetime) throw invalid();
  if (review.dayCutoff !== dayCutoff || review.today !== shopDayAt(now, dayCutoff)) {
    throw Object.assign(new Error("تغيّر اليوم قبل الحفظ. راجع تاريخ الفاتورة وأعد المحاولة."), { status:409 });
  }
}
