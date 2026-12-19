import {resolveTenders} from "./api/command/core-route.ts";
import type { SqliteDatabase as Db, SqliteSession as ClientSession } from "../lib/sqlite.ts";
import { nextDocumentSequence } from "../lib/document-sequences.ts";
import { normalizePartyNet, partyNet } from "./party-balance.ts";
import type { PerfumeAllocation, PerfumeLot } from "./perfume-logic.ts";
import { lineLiquidMl, roundMl, volumeMl } from "./perfume-volume.ts";
import { currentProductCost } from "../lib/product-cost.ts";
import { findActiveFinancialMovement, postFinancialMovement, reverseFinancialMovement as reverseStoredFinancialMovement } from "../lib/transaction-lifecycle.ts";
import { supportsPartyRole } from "./domain.ts";
import {assertRemainderSaleReversible, parseRemainderSaleInput, prepareRemainderSale} from "./perfume-remainder-sale.ts";
import {assertPerfumeLotCanReopen,assertPerfumeProductLotBalance} from "./perfume-operation-guards.ts";
import {resolveBottledSaleVolume} from "./perfume-bottle-fill.ts";
import { getDayCutoff } from "../lib/shop-day-settings.ts";
import { datedOperationFields, operationCreateDates, operationEditDates } from "../lib/operation-dates.ts";

type Input = Record<string, unknown>;
type ProductDoc = Record<string, unknown>;
type WarehouseDoc = { _id: string; name: string; isArchived?: boolean; [key: string]: unknown };
type InvoiceLine = {
  fillMl?: number;
  liquidQuantityMl?: number;
  id: string;
  productId: string;
  description: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  costAtSale?: number | null;
  grossProfit?: number | null;
  perfumeAllocations?: PerfumeAllocation[];
  bottleProductId?: string | null;
  bottleProductName?: string | null;
  bottleUnitCost?: number | null;
  bottleQuantity?: number | null;
};

export class PerfumeInvoiceCommandError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

const id = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const num = (value: unknown) => typeof value === "number" ? value : Number(value);
const positive = (value: unknown, label: string, allowZero = false) => {
  const parsed = num(value);
  if (!Number.isFinite(parsed) || (allowZero ? parsed < 0 : parsed <= 0)) throw new PerfumeInvoiceCommandError(`${label} غير صالح`);
  return parsed;
};
const warehouses = (db: Db) => db.collection<WarehouseDoc>("warehouses");

async function nextProductCode(db: Db, session: ClientSession) {
  const counters = db.collection<{ _id: string; value: number; createdAt?: Date; updatedAt?: Date }>("counters");
  const legacy = await db.collection("products").find(
    { sku: { $type: "string", $regex: /^\d{1,6}$/ } }, { session, projection: { sku: 1 } },
  ).toArray();
  const highest = legacy.reduce((value, product) => Math.max(value, Number(product.sku)), 0);
  await counters.updateOne(
    { _id: "productSequence" }, { $max: { value: highest }, $setOnInsert: { createdAt: new Date() } }, { upsert: true, session },
  );
  const counter = await counters.findOneAndUpdate(
    { _id: "productSequence" }, { $inc: { value: 1 }, $set: { updatedAt: new Date() } }, { returnDocument: "after", session },
  );
  if (!counter) throw new PerfumeInvoiceCommandError("تعذر توليد رمز المنتج", 409);
  return String(counter.value);
}

function baseDocument(kind: string, prefix: string) {
  return { id: id(kind), number: `${prefix}-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`, kind, status: "posted", occurredAt: new Date().toISOString() };
}
async function numberedDocument(db: Db, session: ClientSession, kind: "decant-sale" | "decant-purchase", prefix: string) {
  return { ...baseDocument(kind, prefix), sequence: await nextDocumentSequence(db, kind, session) };
}

async function datedInvoice(db: Db, session: ClientSession, kind: "decant-sale" | "decant-purchase", prefix: string, businessDate: unknown, existing?: ProductDoc) {
  if (!existing) {
    const document = await numberedDocument(db, session, kind, prefix);
    const dayCutoff = await getDayCutoff(db);
    return { ...document, ...operationCreateDates(businessDate, new Date(), dayCutoff) };
  }
  return {
    id: String(existing.id), number: String(existing.number), sequence: existing.sequence, kind, status: "posted", occurredAt: String(existing.occurredAt),
    ...(existing.businessDate !== undefined ? { businessDate: existing.businessDate } : {}),
    ...datedOperationFields(existing), ...operationEditDates(businessDate, existing),
  };
}

async function paymentAccount(db: Db, session: ClientSession, value: unknown, active = true) {
  const key = text(value);
  const account = await db.collection("paymentAccounts").findOne({ $or: [{ id: key }, { code: key }], ...(active ? { isActive: true, isArchived: { $ne: true } } : {}) }, { session });
  if (!account) throw new PerfumeInvoiceCommandError("يجب اختيار وسيلة دفع صالحة");
  return account;
}

async function financialMovement(db: Db, session: ClientSession, document: Record<string, unknown>, direction: "in" | "out", amount: number, type: string) {
  if(Array.isArray(document.tenders)){
    for(const t of document.tenders)if(t.method!=="note")
      await postFinancialMovement(db,session,{...document,paymentMethod:t.method},direction,t.amount,type);
    return;
  }
  await postFinancialMovement(db, session, document, direction, amount, type);
}

async function reverseFinancialMovement(db: Db, session: ClientSession, document: Record<string, unknown>, kind: "decant-sale" | "decant-purchase") {
  const amount = Number(document.cashAmount ?? document.paidTotal ?? 0);
  if (!amount) return;
  if(Array.isArray(document.tenders)){
    const expected=document.tenders.filter(t=>t.method!=="note");
    const active=await db.collection("financialMovements").find({documentId:document.id,type:kind,status:{$ne:"reversed"},isReversal:{$ne:true}},{session}).toArray();
    if(expected.length!==active.length || expected.some(t=>!active.some(m=>m.paymentMethod===t.method&&m.amount===t.amount&&m.direction===(kind==="decant-sale"?"in":"out"))) ||
      Math.abs(expected.reduce((n,t)=>n+t.amount,0)-amount)>1e-6)throw new PerfumeInvoiceCommandError("حركة الدفع الأصلية لا تطابق مبلغ الفاتورة",409);
    for(const movement of active)await reverseStoredFinancialMovement(db,session,movement,"عكس دفعة التقسيمات");
    return;
  }
  const movement = await findActiveFinancialMovement(db, session, { documentId: document.id, type: kind });
  if (!movement) throw new PerfumeInvoiceCommandError("تعذر العثور على حركة الدفع الأصلية للفاتورة", 409);
  if (Number(movement.amount) !== amount || movement.direction !== (kind === "decant-sale" ? "in" : "out"))
    throw new PerfumeInvoiceCommandError("حركة الدفع الأصلية لا تطابق مبلغ الفاتورة", 409);
  await reverseStoredFinancialMovement(db, session, movement, kind === "decant-sale" ? "إلغاء فاتورة تقسيمات" : "إلغاء فاتورة شراء زجاج");
}

async function applyPartyNetDelta(db: Db, session: ClientSession, partyId: unknown, delta: number) {
  if (!delta || !partyId) return null;
  const party = await db.collection("parties").findOne({ id: String(partyId) }, { session });
  if (!party) throw new PerfumeInvoiceCommandError("الطرف غير موجود", 404);
  const before = partyNet(party as { receivable?: unknown; payable?: unknown });
  const after = before + delta;
  await db.collection("parties").updateOne({ _id: party._id }, { $set: { ...normalizePartyNet(after), lastMovementAt: new Date(), ...(party.isArchived === true && after !== 0 ? { isArchived: false, archivedAt: null, updatedAt: new Date() } : {}) } }, { session });
  return { before, delta, after };
}

async function authoritativeCost(db: Db, session: ClientSession, product: ProductDoc) {
  if (product.perfumeForm === "partial" && Number.isFinite(Number(product.pieceCost))) return Number(product.pieceCost);
  if (product.lastPurchaseCost != null && Number.isFinite(Number(product.lastPurchaseCost))) return Number(product.lastPurchaseCost);
  const latest = await db.collection("documents").findOne(
    { kind: { $in: ["purchase", "decant-purchase"] }, status: "posted", "lines.productId": product.id },
    { session, sort: { occurredAt: -1 }, projection: { lines: 1, occurredAt: 1 } },
  );
  const line = (latest?.lines as Array<Record<string, unknown>> | undefined)?.find(item => item.productId === product.id);
  if (!line || !Number.isFinite(Number(line.unitPrice))) return currentProductCost(db, session, product);
  const cost = Number(line.unitPrice);
  await db.collection("products").updateOne({ id: product.id }, { $set: { lastPurchaseCost: cost, lastPurchaseAt: latest?.occurredAt } }, { session });
  product.lastPurchaseCost = cost;
  return cost;
}

async function recomputeBottleCost(db: Db, session: ClientSession, productId: string) {
  const product = await db.collection("products").findOne({ id: productId }, { session });
  if (product) await currentProductCost(db, session, product);
}

async function changeStock(db: Db, session: ClientSession, product: ProductDoc, warehouse: WarehouseDoc, delta: number, document: Record<string, unknown>, type: string) {
  const warehouseId = String(warehouse._id), productId = String(product.id);
  const before = Number((product.stocks as Record<string, number> | undefined)?.[warehouseId] ?? 0), after = product.perfumeStockUnit === "ml" ? roundMl(before + delta) : before + delta;
  if (after < 0) throw new PerfumeInvoiceCommandError(`المخزون غير كافٍ للمنتج ${product.name}`);
  const stockPath = `stocks.${warehouseId}`;
  const stockMatch = before === 0 ? { $or: [{ [stockPath]: 0 }, { [stockPath]: { $exists: false } }] } : { [stockPath]: before };
  const reactivate = product.isArchived === true && after !== 0;
  const result = await db.collection("products").updateOne({ id: productId, ...stockMatch }, { $set: { [stockPath]: after, ...(reactivate ? { isArchived: false, archivedAt: null, updatedAt: new Date() } : {}) } }, { session });
  if (!result.matchedCount) throw new PerfumeInvoiceCommandError("تغير المخزون أثناء العملية، أعد المحاولة", 409);
  const stocks = (product.stocks ??= {}) as Record<string, number>; stocks[warehouseId] = after;
  if (reactivate) product.isArchived = false;
  if (warehouse.isArchived === true && after !== 0) {
    await warehouses(db).updateOne({ _id: warehouseId, isArchived: true }, { $set: { isArchived: false, archivedAt: null, updatedAt: new Date() } }, { session });
    warehouse.isArchived = false;
  }
  const revision = Number(document.revision ?? 0), movementId = id("mov");
  const originals = type.includes("-void") ? await db.collection("stockMovements").find({ documentId: document.id, productId, warehouseId, type: type.replace("-void", ""), documentRevision: revision, quantityDelta: -delta, reversalMovementId: { $exists: false } }, { session }).toArray() : [];
  // Only a unique exact same-revision source can be linked; legacy/ambiguous rows
  // remain replayable by their operation family rather than inventing a source.
  const original = originals.length === 1 ? originals[0] : null;
  await db.collection("stockMovements").insertOne({
    id: movementId, documentId: document.id, documentNumber: document.number,
    warehouseId, warehouseName: warehouse.name, productId, productName: product.name,
    type, quantityDelta: delta, balanceBefore: before, balanceAfter: after, quantityUnit: product.perfumeStockUnit === "ml" ? "ml" : "piece", occurredAt: document.occurredAt,
    documentRevision: revision, ...datedOperationFields(document), ...(original ? { reversalOfMovementId: original.id } : {}),
  }, { session });
  if (original) await db.collection("stockMovements").updateOne({ _id: original._id }, { $set: { reversalMovementId: movementId } }, { session });
}

function perfumeLots(product: ProductDoc) {
  return structuredClone(Array.isArray(product.perfumeLots) ? product.perfumeLots : []) as PerfumeLot[];
}
async function savePerfumeLots(db: Db, session: ClientSession, product: ProductDoc, lots: PerfumeLot[]) {
  await db.collection("products").updateOne({ id: product.id }, { $set: { perfumeLots: lots } }, { session });
  product.perfumeLots = lots;
}
async function consumeLiquidLots(db: Db, session: ClientSession, product: ProductDoc, warehouseId: string, quantity: number) {
  if (product.perfumeForm !== "decant") throw new PerfumeInvoiceCommandError("هذا المنتج ليس تقسيمة", 409);
  if (product.perfumeStockUnit === "ml") volumeMl(quantity);
  else if (!Number.isInteger(quantity) || quantity <= 0) throw new PerfumeInvoiceCommandError("كمية التقسيمات يجب أن تكون عددًا صحيحًا");
  const lots = perfumeLots(product).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  let remaining = quantity, totalCost = 0;
  const allocations: PerfumeAllocation[] = [];
  for (const lot of lots) {
    if (product.perfumeStockUnit === "ml" && lot.quantityUnit !== "ml") throw new PerfumeInvoiceCommandError("وحدات دفعات السائل غير متطابقة",409);
    const available = Number(lot.stocks?.[warehouseId] ?? 0);
    if (available <= 0 || remaining <= 0) continue;
    const take = Math.min(available, remaining);
    lot.stocks = { ...(lot.stocks ?? {}), [warehouseId]: roundMl(available - take) };
    lot.remainingQuantity = Math.max(0, roundMl(Number(lot.remainingQuantity ?? 0) - take));
    const liquidUnitCost = Number(lot.liquidUnitCost ?? lot.landedUnitCost ?? 0);
    totalCost += take * liquidUnitCost;
    allocations.push({ lotId: lot.id, quantity: take, unitCost: liquidUnitCost, warehouseId, ...(lot.quantityUnit === "ml" ? {quantityUnit:"ml" as const} : {}) });
    remaining = roundMl(remaining - take);
  }
  if (remaining > 0) throw new PerfumeInvoiceCommandError("مخزون دفعات التقسيمات غير كافٍ", 409);
  await savePerfumeLots(db, session, product, lots);
  return { allocations, totalCost };
}
async function restoreLiquidAllocations(db: Db, session: ClientSession, product: ProductDoc, allocations: PerfumeAllocation[] | undefined, document: ProductDoc, exactStockReplay = false) {
  if (product.perfumeForm !== "decant" || !allocations?.length) return;
  assertPerfumeProductLotBalance(product);
  const lots = perfumeLots(product), byId = new Map(lots.map(lot => [lot.id, lot]));
  for (const allocation of allocations) {
    const lot = byId.get(allocation.lotId);
    if (!lot) throw new PerfumeInvoiceCommandError("تعذر العثور على دفعة التقسيم الأصلية", 409);
    if (lot.recombinedAt || lot.partialProductId) throw new PerfumeInvoiceCommandError("أُرجع باقي هذه الدفعة؛ ألغِ عملية الإرجاع أولًا",409);
    if(!exactStockReplay)await assertPerfumeLotCanReopen(db, session, document, lot,"لا يمكن إعادة فتح هذه الدفعة لأن للعطر دفعة أخرى بها رصيد. عالج الدفعة الأخرى أولًا:",{strictReturn:true,pendingProduct:{...product,perfumeLots:lots}});
    const factor = product.perfumeStockUnit === "ml" && allocation.quantityUnit !== "ml" ? Number(product.legacyDecantUnitMl ?? 1) : 1;
    const amount = roundMl(Number(allocation.quantity) * factor), warehouseId = String(allocation.warehouseId);
    const cost=Number(allocation.unitCost)/factor,currentCost=Number(lot.liquidUnitCost??lot.landedUnitCost);
    if(!warehouseId||!Number.isFinite(factor)||factor<=0||!Number.isFinite(amount)||amount<=0||(product.perfumeStockUnit!=="ml"&&!Number.isInteger(amount))||!Number.isFinite(cost)||cost<0||!Number.isFinite(currentCost)||currentCost<0)throw new PerfumeInvoiceCommandError("توزيع تكلفة البيع الأصلي غير صالح",409);
    if (Math.abs(currentCost - cost) > 1e-6) throw new PerfumeInvoiceCommandError("تغيرت تكلفة الدفعة بعد البيع؛ ألغِ التصحيح الأحدث أولًا",409);
    lot.stocks = { ...(lot.stocks ?? {}), [warehouseId]: roundMl(Number(lot.stocks?.[warehouseId] ?? 0) + amount) };
    lot.remainingQuantity = roundMl(Number(lot.remainingQuantity ?? 0) + amount);
    // The settled document remains posted with its original snapshots and P&L.
    // Only current availability reopens; a neutral edit restores this flag below.
    if(lot.settledAt)delete lot.settledAt;
  }
  await savePerfumeLots(db, session, product, lots);
}

/** Reposting an unchanged stock line consumes its own restored allocations, not
 * whichever lot happens to be first after unrelated later stock operations. */
async function consumeHistoricalLiquidAllocations(db: Db, session: ClientSession, product: ProductDoc, warehouseId: string, quantity: number, historical: InvoiceLine) {
  const lots = perfumeLots(product), byId = new Map(lots.map(lot => [lot.id, lot]));
  const allocations: PerfumeAllocation[] = [];
  let totalQuantity = 0, totalCost = 0;
  for (const saved of historical.perfumeAllocations ?? []) {
    const lot = byId.get(saved.lotId), factor = product.perfumeStockUnit === "ml" && saved.quantityUnit !== "ml" ? Number(product.legacyDecantUnitMl ?? 1) : 1;
    const amount = roundMl(Number(saved.quantity) * factor), cost = Number(saved.unitCost) / factor;
    if (!lot || String(saved.warehouseId) !== warehouseId || !Number.isFinite(factor) || factor <= 0 || !Number.isFinite(amount) || amount <= 0 || !Number.isFinite(cost) || cost < 0)
      throw new PerfumeInvoiceCommandError("توزيع تكلفة البيع الأصلي غير صالح", 409);
    const currentCost = Number(lot.liquidUnitCost ?? lot.landedUnitCost);
    if ((product.perfumeStockUnit === "ml" && lot.quantityUnit !== "ml") || lot.recombinedAt || lot.settledAt || !Number.isFinite(currentCost) || Math.abs(currentCost - cost) > 1e-6)
      throw new PerfumeInvoiceCommandError("تغيرت تكلفة الدفعة بعد البيع؛ ألغِ التصحيح الأحدث أولًا", 409);
    const available = Number(lot.stocks?.[warehouseId] ?? 0);
    if (available + 1e-9 < amount) throw new PerfumeInvoiceCommandError("رصيد دفعة البيع الأصلية غير كافٍ", 409);
    lot.stocks = { ...(lot.stocks ?? {}), [warehouseId]: roundMl(available - amount) };
    lot.remainingQuantity = roundMl(Number(lot.remainingQuantity) - amount);
    allocations.push({ ...saved, quantity: amount, unitCost: cost, warehouseId, ...(product.perfumeStockUnit === "ml" ? { quantityUnit: "ml" } : {}) });
    totalQuantity = roundMl(totalQuantity + amount); totalCost += amount * cost;
  }
  if (Math.abs(totalQuantity - quantity) > 1e-6) throw new PerfumeInvoiceCommandError("كمية توزيع البيع الأصلي غير مطابقة", 409);
  await savePerfumeLots(db, session, product, lots);
  return { allocations, totalCost };
}

function parseLines(body: Input) {
  if (!Array.isArray(body.lines) || !body.lines.length) throw new PerfumeInvoiceCommandError("يجب إضافة منتج واحد على الأقل");
  const seen = new Set<string>();
  return body.lines.map(raw => {
    const line = raw as Input, productId = text(line.productId), quantity = positive(line.quantity, "الكمية"), unitPrice = positive(line.unitPrice ?? line.piecePrice, "سعر الفرد");
    if (!Number.isInteger(quantity)) throw new PerfumeInvoiceCommandError("الكمية يجب أن تكون عددًا صحيحًا");
    const bottleProductId = text(line.bottleProductId) || null, fillMl = line.fillMl == null ? undefined : volumeMl(line.fillMl);
    const key = `${productId}:${fillMl ?? ""}:${bottleProductId ?? ""}`;
    if (!productId || seen.has(key)) throw new PerfumeInvoiceCommandError("المنتجات غير صالحة أو مكررة");
    seen.add(key);
    return { productId, quantity, unitPrice, bottleProductId, fillMl };
  });
}

async function refs(db: Db, session: ClientSession, body: Input, partyType: "customer" | "supplier", existing?: Record<string, unknown>, explicitWarehouseId?: string) {
  if (body.partyId != null && typeof body.partyId !== "string") throw new PerfumeInvoiceCommandError(partyType === "customer" ? "يجب اختيار عميل صالح" : "يجب اختيار مورد صالح");
  const partyId = text(body.partyId);
  const [warehouse, party] = await Promise.all([
    explicitWarehouseId
      ? warehouses(db).findOne({ _id: explicitWarehouseId, ...(String(existing?.warehouseId ?? "") === explicitWarehouseId ? {} : {isArchived: {$ne: true}}) }, {session})
      : existing
      ? warehouses(db).findOne({ _id: String(existing.warehouseId) }, { session })
      : warehouses(db).find({ isArchived: { $ne: true } }, { session }).toArray().then(choices=>(choices.find(w=>w.isSalesDefault)??(choices.length===1?choices[0]:null)) as WarehouseDoc|null),
    partyId ? db.collection("parties").findOne({ id: partyId }, { session }) : null,
  ]);
  if (!warehouse) throw new PerfumeInvoiceCommandError("عيّن مخزن البيع الافتراضي من إدارة المخازن أولًا.", 409);
  const historicalParty = existing && String(existing.partyId ?? "") === partyId;
  if (partyId && (!party || !supportsPartyRole(party, partyType) || (party.isArchived === true && !historicalParty)))
    throw new PerfumeInvoiceCommandError(partyType === "customer" ? "يجب اختيار عميل صالح" : "يجب اختيار مورد صالح");
  return { warehouse, warehouseId: String(warehouse._id), party, partyId };
}

async function createBottle(db: Db, session: ClientSession, body: Input) {
  const name = text(body.name), sizeMl = positive(body.sizeMl, "حجم الزجاجة"), cost = positive(body.cost, "تكلفة الزجاجة");
  if (!name) throw new PerfumeInvoiceCommandError("اسم زجاجة التقسيمة مطلوب");
  const duplicate = await db.collection("products").findOne({ perfumeForm: "bottle", name, decantSizeMl: sizeMl, isArchived: { $ne: true } }, { session });
  if (duplicate) throw new PerfumeInvoiceCommandError("زجاجة تقسيمة بنفس الاسم والحجم موجودة بالفعل", 409);
  const product = {
    id: id("product"), sku: await nextProductCode(db, session), name, barcode: "",
    pieceCost: cost, lastPurchaseCost: null, lastPurchaseAt: null, piecePrice: null, wholesalePrice: null,
    expiryDate: null, note: text(body.note) || null, perfumeForm: "bottle", parentProductId: null, decantSizeMl: sizeMl,
    stocks: {}, createdAt: new Date(),
  };
  await db.collection("products").insertOne(product, { session });
  return String(product.id);
}

async function persistInvoice(db: Db, session: ClientSession, document: Record<string, unknown>, existing?: Record<string, unknown>) {
  if (!existing) { await db.collection("documents").insertOne(document, { session }); return; }
  // Store the prior posted revision for audit; changes retain the stable invoice identity.
  const { _id: ignoredKey, editHistory: priorHistory, ...priorSnapshot } = existing;
  void ignoredKey;
  const history = Array.isArray(priorHistory) ? priorHistory : [];
  const hasPartyDebt = Number(document.partyBalanceDelta ?? 0) !== 0;
  const next = { ...document, revision: Number(existing.revision ?? 0) + 1, updatedAt: new Date().toISOString(),
    editHistory: [...history, { ...priorSnapshot, amendedAt: new Date().toISOString() }] };
  const unset = { voidedAt: "", ...(hasPartyDebt ? {} : { partyBalanceBefore: "", partyBalanceDelta: "", partyBalanceAfter: "" }) };
  const saved = await db.collection("documents").updateOne(
    { id: existing.id, status: "voided" }, { $set: next, $unset: unset }, { session },
  );
  if (!saved.matchedCount) throw new PerfumeInvoiceCommandError("تعذر حفظ تعديل الفاتورة", 409);
}

async function finishSaleInvoice(db: Db, session: ClientSession, body: Input, doc: Record<string, unknown>, party: Record<string, unknown> | null | undefined, partyId: string, existing?: Record<string, unknown>) {
  const paymentMethod = text(doc.paymentMethod), total = Number(doc.total), suppliedCash = body.cashAmount;
  const split = body.tenders!==undefined || Array.isArray(existing?.tenders)
    ? await resolveTenders(db,session,body,total,existing) : null;
  const settlementAmount = suppliedCash == null || suppliedCash === "" ? (paymentMethod === "note" ? 0 : total) : positive(suppliedCash, "المبلغ المستلم", true);
  if (!split && (paymentMethod === "note" ? settlementAmount !== 0 : settlementAmount !== total))
    throw new PerfumeInvoiceCommandError("الدفع الجزئي داخل الفاتورة غير مدعوم. الفاتورة إما مدفوعة بالكامل أو ملاحظة بالكامل، ثم تُسجل أي دفعة لاحقة من حساب الطرف.", 409);
  const cashAmount = split?.paid ?? (paymentMethod === "note" ? 0 : total), dueTotal = split?.due ?? (paymentMethod === "note" ? total : 0);
  if(split)doc.tenders=split.tenders;
  if (dueTotal && !party) throw new PerfumeInvoiceCommandError("اختر عميلاً عند وجود مبلغ مستحق");
  const snapshot = dueTotal ? await applyPartyNetDelta(db, session, partyId, dueTotal) : null;
  Object.assign(doc, {cashAmount, paidTotal: cashAmount, dueTotal, ...(snapshot ? {partyBalanceBefore: snapshot.before, partyBalanceDelta: snapshot.delta, partyBalanceAfter: snapshot.after} : {})});
  await persistInvoice(db, session, doc, existing);
  if (cashAmount) await financialMovement(db, session, doc, "in", cashAmount, "decant-sale");
  return String(doc.id);
}

async function postSale(db: Db, session: ClientSession, body: Input, existing?: Record<string, unknown>) {
  if (body.perfumeSaleMode != null || body.lotId != null || body.quantityMl != null || body.totalPrice != null)
    throw new PerfumeInvoiceCommandError("استخدم بيع المتبقي من منطقة التحويل لبيع السائل دون زجاجة", 409);
  const input = parseLines(body), paymentMethod = text(body.paymentMethod), { warehouse, warehouseId, party, partyId } = await refs(db, session, body, "customer", existing);
  if (paymentMethod !== "note" && body.tenders===undefined) await paymentAccount(db, session, paymentMethod);
  const ids = [...new Set(input.flatMap(line => [line.productId, line.bottleProductId].filter(Boolean) as string[]))];
  const found = await db.collection("products").find({ id: { $in: ids }, isArchived: { $ne: true } }, { session }).toArray();
  const products = new Map(found.map(product => [String(product.id), product]));
  if (products.size !== ids.length) throw new PerfumeInvoiceCommandError("أحد المنتجات غير موجود", 404);
  const doc = {
    ...await datedInvoice(db, session, "decant-sale", "DCS", body.businessDate, existing),
    revision: existing ? Number(existing.revision ?? 0) + 1 : 0,
    partyId: partyId || null, partyName: party?.name ?? "بيع تقسيمات مباشر", warehouseId, warehouseName: warehouse.name,
    destinationWarehouseId: null, destinationWarehouseName: null, parentDocumentId: null, paymentMethod,
    title: "فاتورة التقسيمات", total: 0, dueTotal: 0, paidTotal: 0, cashAmount: 0, lines: [] as InvoiceLine[],
  };
  for (const line of input) {
    const product = products.get(line.productId)!;
    const form = String(product.perfumeForm ?? "");
    if (form !== "decant" && form !== "bottle") throw new PerfumeInvoiceCommandError("فاتورة التقسيمات تقبل التقسيمات وزجاج التقسيمات فقط", 409);
    const lineTotal = Math.round(line.quantity * line.unitPrice);
    if (form === "decant") {
      if (!line.bottleProductId) throw new PerfumeInvoiceCommandError(`اختر زجاجة التقسيمة للمنتج ${product.name}`);
      const bottle = products.get(line.bottleProductId);
      if (!bottle || bottle.perfumeForm !== "bottle") throw new PerfumeInvoiceCommandError("زجاجة التقسيمة غير صالحة", 409);
      const ml = product.perfumeStockUnit === "ml";
      const {fillMl, liquidQuantity, historical} = resolveBottledSaleVolume({product, bottle, line, historicalLines: (existing?.lines ?? []) as InvoiceLine[]});
      const liquid = historical?.perfumeAllocations?.length ? await consumeHistoricalLiquidAllocations(db, session, product, warehouseId, liquidQuantity, historical) : await consumeLiquidLots(db, session, product, warehouseId, liquidQuantity);
      const savedBottleCost = historical?.bottleUnitCost;
      const bottleCost = savedBottleCost != null && Number.isFinite(Number(savedBottleCost)) && Number(savedBottleCost) >= 0 ? Number(savedBottleCost) : await authoritativeCost(db, session, bottle);
      if (bottleCost == null || bottleCost < 0) throw new PerfumeInvoiceCommandError(`لا توجد تكلفة شراء معتمدة للزجاجة ${bottle.name}`, 409);
      const totalCost = liquid.totalCost + line.quantity * bottleCost;
      doc.lines.push({
        id: id("line"), productId: line.productId, description: `${product.name}${ml ? ` — ${fillMl} مل` : ""} — ${bottle.name}`, quantity: line.quantity,
        ...(ml ? {fillMl, liquidQuantityMl: liquidQuantity} : {}),
        unitPrice: line.unitPrice, lineTotal, costAtSale: totalCost / line.quantity, grossProfit: lineTotal - totalCost,
        perfumeAllocations: liquid.allocations, bottleProductId: String(bottle.id), bottleProductName: String(bottle.name),
        bottleUnitCost: bottleCost, bottleQuantity: line.quantity,
      });
      await changeStock(db, session, product, warehouse, -liquidQuantity, doc, "decant-sale-liquid");
      await changeStock(db, session, bottle, warehouse, -line.quantity, doc, "decant-sale-bottle");
    } else {
      if (line.bottleProductId) throw new PerfumeInvoiceCommandError("بيع الزجاجة الفارغة لا يحتاج اختيار زجاجة أخرى");
      const historical = ((existing?.lines ?? []) as InvoiceLine[]).find(prior => prior.productId === line.productId && prior.quantity === line.quantity && !prior.bottleProductId);
      const savedCost = historical?.costAtSale;
      const cost = savedCost != null && Number.isFinite(Number(savedCost)) && Number(savedCost) >= 0 ? Number(savedCost) : await authoritativeCost(db, session, product);
      if (cost == null || cost < 0) throw new PerfumeInvoiceCommandError(`لا توجد تكلفة شراء معتمدة للزجاجة ${product.name}`, 409);
      doc.lines.push({ id: id("line"), productId: line.productId, description: String(product.name), quantity: line.quantity, unitPrice: line.unitPrice, lineTotal, costAtSale: cost, grossProfit: lineTotal - line.quantity * cost });
      await changeStock(db, session, product, warehouse, -line.quantity, doc, "decant-sale-empty-bottle");
    }
  }
  doc.total = doc.lines.reduce((sum, line) => sum + line.lineTotal, 0);
  return finishSaleInvoice(db, session, body, doc, party, partyId, existing);
}

async function postRemainderSale(db: Db, session: ClientSession, body: Input, existing?: Record<string, unknown>) {
  const input = parseRemainderSaleInput(body), paymentMethod = text(body.paymentMethod);
  const note = body.note === undefined ? text(existing?.note) : text(body.note);
  if (note.length > 2000) throw new PerfumeInvoiceCommandError("ملاحظة بيع المتبقي طويلة جدًا؛ الحد الأقصى 2000 حرف");
  const {warehouse, warehouseId, party, partyId} = await refs(db, session, body, "customer", existing, input.warehouseId);
  if (paymentMethod !== "note" && body.tenders===undefined) await paymentAccount(db, session, paymentMethod);
  const product = await db.collection("products").findOne({id: input.productId, isArchived: {$ne: true}}, {session});
  if (!product) throw new PerfumeInvoiceCommandError("عطر الدفعة غير موجود", 404);
  const liquid = prepareRemainderSale(product, input.lotId, warehouseId, input.quantityMl);
  const doc = {
    ...await datedInvoice(db, session, "decant-sale", "DCS", body.businessDate, existing),
    revision: existing ? Number(existing.revision ?? 0) + 1 : 0,
    perfumeSaleMode: "remainder", perfumeSaleSource: "perfume-remainder", decantProductId: product.id,
    perfumeLotId: input.lotId, sourceProductId: liquid.lot.sourceProductId, remainderQuantityMl: input.quantityMl,
    perfumeLotBefore: liquid.before, perfumeLotAfter: structuredClone(liquid.lot),
    partyId: partyId || null, partyName: party?.name ?? "بيع المتبقي مباشر", warehouseId, warehouseName: warehouse.name,
    destinationWarehouseId: null, destinationWarehouseName: null, parentDocumentId: liquid.lot.conversionDocumentId || null,
    paymentMethod, title: "بيع المتبقي", note: note || null, total: input.totalPrice, cashAmount: 0, paidTotal: 0, dueTotal: 0,
    lines: [{id: id("line"), productId: String(product.id), description: `${product.name} — بيع المتبقي ${input.quantityMl} مل`,
      quantity: 1, liquidQuantityMl: input.quantityMl, unitPrice: input.totalPrice, lineTotal: input.totalPrice,
      costAtSale: liquid.totalCost, grossProfit: input.totalPrice - liquid.totalCost, perfumeAllocations: liquid.allocations}] as InvoiceLine[],
  };
  await savePerfumeLots(db, session, product, liquid.lots);
  // Use the same sale stock family, finance and invoice identity as bottled sales.
  await changeStock(db, session, product, warehouse, -input.quantityMl, doc, "decant-sale-liquid");
  return finishSaleInvoice(db, session, body, doc, party, partyId, existing);
}

async function postPurchase(db: Db, session: ClientSession, body: Input, existing?: Record<string, unknown>) {
  const input = parseLines(body), paymentMethod = text(body.paymentMethod), { warehouse, warehouseId, party, partyId } = await refs(db, session, body, "supplier", existing);
  if (paymentMethod !== "note" && body.tenders===undefined) await paymentAccount(db, session, paymentMethod);
  const found = await db.collection("products").find({ id: { $in: input.map(line => line.productId) }, perfumeForm: "bottle", isArchived: { $ne: true } }, { session }).toArray();
  const products = new Map(found.map(product => [String(product.id), product]));
  if (products.size !== input.length) throw new PerfumeInvoiceCommandError("فاتورة شراء زجاج التقسيمات تقبل زجاج التقسيمات فقط", 409);
  const doc = {
    ...await datedInvoice(db, session, "decant-purchase", "DCP", body.businessDate, existing),
    revision: existing ? Number(existing.revision ?? 0) + 1 : 0,
    partyId: partyId || null,
    partyName: party?.name ?? "شراء زجاج مباشر", warehouseId, warehouseName: warehouse.name,
    destinationWarehouseId: null, destinationWarehouseName: null, parentDocumentId: null, paymentMethod,
    title: "فاتورة شراء زجاج التقسيمات", total: 0, dueTotal: 0, paidTotal: 0, cashAmount: 0,
    lines: input.map(line => ({ id: id("line"), productId: line.productId, description: String(products.get(line.productId)!.name), quantity: line.quantity, unitPrice: line.unitPrice, lineTotal: Math.round(line.quantity * line.unitPrice) })),
  };
  doc.total = doc.lines.reduce((sum, line) => sum + line.lineTotal, 0);
  const split = body.tenders!==undefined || Array.isArray(existing?.tenders)
    ? await resolveTenders(db,session,body,doc.total,existing) : null;
  if(split)Object.assign(doc,{tenders:split.tenders});
  const suppliedCash = body.cashAmount;
  const settlementAmount = suppliedCash == null || suppliedCash === "" ? (paymentMethod === "note" ? 0 : doc.total) : positive(suppliedCash, "المبلغ المدفوع", true);
  if (!split && (paymentMethod === "note" ? settlementAmount !== 0 : settlementAmount !== doc.total)) {
    throw new PerfumeInvoiceCommandError("الدفع الجزئي داخل الفاتورة غير مدعوم. الفاتورة إما مدفوعة بالكامل أو ملاحظة بالكامل، ثم تُسجل أي دفعة لاحقة من حساب الطرف.", 409);
  }
  const cashAmount = split?.paid ?? (paymentMethod === "note" ? 0 : doc.total), paidTotal = cashAmount, dueTotal = split?.due ?? (paymentMethod === "note" ? doc.total : 0), partyDelta = -dueTotal;
  if (partyDelta && !party) throw new PerfumeInvoiceCommandError("اختر موردًا عند وجود مبلغ مستحق");
  const snapshot = partyDelta ? await applyPartyNetDelta(db, session, partyId, partyDelta) : null;
  Object.assign(doc, { cashAmount, paidTotal, dueTotal, ...(snapshot ? { partyBalanceBefore: snapshot.before, partyBalanceDelta: snapshot.delta, partyBalanceAfter: snapshot.after } : {}) });
  for (const line of input) {
    const product = products.get(line.productId)!;
    await changeStock(db, session, product, warehouse, line.quantity, doc, "decant-purchase");
  }
  await persistInvoice(db, session, doc, existing);
  // Persist the amended invoice first: its original business date must not
  // replace a newer posted purchase as the product's authoritative latest cost.
  for (const line of input) await recomputeBottleCost(db, session, line.productId);
  if (cashAmount) await financialMovement(db, session, doc, "out", cashAmount, "decant-purchase");
  return String(doc.id);
}

async function voidSale(db: Db, session: ClientSession, body: Input, exactStockReplay = false) {
  const documentId = text(body.documentId), original = await db.collection("documents").findOne({ id: documentId, kind: "decant-sale", status: "posted" }, { session });
  if (!original) throw new PerfumeInvoiceCommandError("فاتورة التقسيمات غير موجودة أو ملغاة بالفعل", 404);
  if (original.perfumeSaleMode === "remainder" && body.expectedRevision !== undefined && (!Number.isInteger(Number(body.expectedRevision)) || Number(body.expectedRevision) !== Number(original.revision ?? 0)))
    throw new PerfumeInvoiceCommandError("تغيرت الفاتورة منذ فتحها؛ أعد تحميلها قبل الإلغاء", 409);
  const warehouse = await warehouses(db).findOne({ _id: String(original.warehouseId) }, { session });
  if (!warehouse) throw new PerfumeInvoiceCommandError("مخزن الفاتورة غير موجود", 409);
  const lines = (original.lines ?? []) as InvoiceLine[], ids = [...new Set(lines.flatMap(line => [line.productId, line.bottleProductId].filter(Boolean) as string[]))];
  const found = await db.collection("products").find({ id: { $in: ids } }, { session }).toArray(), products = new Map(found.map(product => [String(product.id), product]));
  if (products.size !== ids.length) throw new PerfumeInvoiceCommandError("أحد منتجات الفاتورة لم يعد موجودًا", 409);
  if (original.perfumeSaleMode === "remainder") {
    const product = products.get(String(original.decantProductId));
    if (!product) throw new PerfumeInvoiceCommandError("عطر بيع المتبقي الأصلي غير موجود", 409);
    await assertRemainderSaleReversible(db, session, original, product,{allowClosingSettlement:true,exactStockReplay});
  }
  for (const line of lines) {
    const product = products.get(line.productId)!;
    if (product.perfumeForm === "decant") {
      await restoreLiquidAllocations(db, session, product, line.perfumeAllocations, original, exactStockReplay);
      const liquidQuantity = product.perfumeStockUnit === "ml" ? lineLiquidMl(line,product) : line.quantity;
      await changeStock(db, session, product, warehouse, liquidQuantity, original, "decant-sale-void-liquid");
      if (line.bottleProductId) await changeStock(db, session, products.get(line.bottleProductId)!, warehouse, Number(line.bottleQuantity ?? line.quantity), original, "decant-sale-void-bottle");
    } else await changeStock(db, session, product, warehouse, line.quantity, original, "decant-sale-void-empty-bottle");
  }
  if (Number(original.partyBalanceDelta ?? 0)) await applyPartyNetDelta(db, session, original.partyId, -Number(original.partyBalanceDelta));
  await reverseFinancialMovement(db, session, original, "decant-sale");
  await db.collection("documents").updateOne({ id: documentId, status: "posted" }, { $set: { status: "voided", voidedAt: new Date(), updatedAt: new Date() } }, { session });
  return documentId;
}

async function voidPurchase(db: Db, session: ClientSession, body: Input) {
  const documentId = text(body.documentId), original = await db.collection("documents").findOne({ id: documentId, kind: "decant-purchase", status: "posted" }, { session });
  if (!original) throw new PerfumeInvoiceCommandError("فاتورة شراء زجاج التقسيمات غير موجودة أو ملغاة بالفعل", 404);
  const warehouse = await warehouses(db).findOne({ _id: String(original.warehouseId) }, { session });
  if (!warehouse) throw new PerfumeInvoiceCommandError("مخزن الفاتورة غير موجود", 409);
  const lines = (original.lines ?? []) as InvoiceLine[], found = await db.collection("products").find({ id: { $in: lines.map(line => line.productId) } }, { session }).toArray(), products = new Map(found.map(product => [String(product.id), product]));
  if (products.size !== lines.length) throw new PerfumeInvoiceCommandError("أحد منتجات الفاتورة لم يعد موجودًا", 409);
  for (const line of lines) {
    try { await changeStock(db, session, products.get(line.productId)!, warehouse, -line.quantity, original, "decant-purchase-void"); }
    catch (error) { if (error instanceof PerfumeInvoiceCommandError && /المخزون غير كاف/.test(error.message)) throw new PerfumeInvoiceCommandError("لا يمكن حذف الفاتورة لأن جزءًا من مخزون الزجاج تم التصرف فيه.", 409); throw error; }
  }
  if (Number(original.partyBalanceDelta ?? 0)) await applyPartyNetDelta(db, session, original.partyId, -Number(original.partyBalanceDelta));
  await reverseFinancialMovement(db, session, original, "decant-purchase");
  await db.collection("documents").updateOne({ id: documentId, status: "posted" }, { $set: { status: "voided", voidedAt: new Date(), updatedAt: new Date() } }, { session });
  for (const line of lines) await recomputeBottleCost(db, session, line.productId);
  return documentId;
}

async function editInvoice(db: Db, session: ClientSession, body: Input, kind: "decant-sale" | "decant-purchase", remainder = false) {
  const documentId = text(body.documentId);
  const existing = await db.collection("documents").findOne({ id: documentId, kind, status: "posted" }, { session });
  if (!existing) throw new PerfumeInvoiceCommandError("الفاتورة غير موجودة أو ملغاة", 404);
  if (kind === "decant-sale" && (existing.perfumeSaleMode === "remainder") !== remainder)
    throw new PerfumeInvoiceCommandError(existing.perfumeSaleMode === "remainder" ? "عدّل بيع المتبقي من منطقة التحويل وبيع المتبقي" : "هذه فاتورة تقسيمات عادية؛ افتحها من فاتورة التقسيمات", 409);
  const expectedRevision = Number(body.expectedRevision ?? 0);
  if (!Number.isInteger(expectedRevision) || expectedRevision !== Number(existing.revision ?? 0))
    throw new PerfumeInvoiceCommandError("تغيرت الفاتورة منذ فتحها؛ أعد تحميلها قبل التعديل", 409);
  const oldPartyId = text(existing.partyId), oldPayment = text(existing.paymentMethod);
  const oldProductIds = [...new Set(((existing.lines ?? []) as InvoiceLine[]).flatMap(line => [line.productId, line.bottleProductId].filter((value): value is string => Boolean(value))))];
  const originalLines=(existing.lines??[]) as InvoiceLine[];
  const originalProducts=kind==="decant-sale"?await db.collection("products").find({id:{$in:oldProductIds}},{session}).toArray():[];
  const productById=new Map(originalProducts.map(product=>[String(product.id),product]));
  let exactStockReplay=false;
  if(kind==="decant-sale"&&remainder){
    const requested=parseRemainderSaleInput(body),old=originalLines[0];
    exactStockReplay=originalLines.length===1&&requested.productId===String(existing.decantProductId)&&requested.productId===old.productId&&requested.lotId===String(existing.perfumeLotId)&&requested.warehouseId===String(existing.warehouseId)&&Math.abs(requested.quantityMl-Number(existing.remainderQuantityMl))<1e-6&&old.costAtSale!=null&&Number.isFinite(Number(old.costAtSale))&&Number(old.costAtSale)>=0&&Boolean(old.perfumeAllocations?.length);
  }
  if(kind==="decant-sale"&&!remainder&&(body.warehouseId===undefined||String(body.warehouseId)===String(existing.warehouseId))){
    const requested=parseLines(body),unmatched=[...originalLines];
    exactStockReplay=requested.length===unmatched.length&&requested.every(line=>{
      const index=unmatched.findIndex(old=>old.productId===line.productId&&old.quantity===line.quantity&&String(old.bottleProductId??"")===String(line.bottleProductId??"")&&(productById.get(old.productId)?.perfumeStockUnit!=="ml"||line.fillMl===undefined||Math.abs(lineLiquidMl(old,productById.get(old.productId)!)-roundMl(line.quantity*line.fillMl))<1e-6));
      if(index<0)return false;const old=unmatched[index],product=productById.get(old.productId);
      if(old.costAtSale==null||!Number.isFinite(Number(old.costAtSale))||Number(old.costAtSale)<0)return false;
      if(product?.perfumeForm==="decant"){
        if(!old.perfumeAllocations?.length)return false;
        if(product.perfumeStockUnit==="ml"&&line.fillMl!==undefined&&Math.abs(lineLiquidMl(old,product)-roundMl(line.quantity*line.fillMl))>1e-6)return false;
      }
      unmatched.splice(index,1);return true;
    });
  }
  const oldMethods = (Array.isArray(existing.tenders) ? existing.tenders.map(part => text(part.method)) : [oldPayment]).filter(method => method && method !== "note");
  const [oldParty, oldWarehouse, archivedAccounts, archivedProducts] = await Promise.all([
    oldPartyId ? db.collection("parties").findOne({ id: oldPartyId }, { session }) : null,
    warehouses(db).findOne({ _id: String(existing.warehouseId) }, { session }),
    db.collection("paymentAccounts").find({ isArchived:true, $or:[{id:{$in:oldMethods}}, {code:{$in:oldMethods}}] }, { session }).toArray(),
    db.collection("products").find({ id: { $in: oldProductIds }, isArchived: true }, { session }).toArray(),
  ]);
  // The exact opposite of posting runs first inside the SAME SQLite transaction.
  // Any error in the replacement (stock, lots, finance, parties) rolls both stages back.
  let result: string;
  if (kind === "decant-sale") {
    // A private, proved stock-neutral edit may restore and immediately consume
    // its original allocations while a newer lot exists. True voids and stock
    // edits never receive this exception; final evidence is checked below.
    await voidSale(db, session, { documentId }, exactStockReplay);
    result = remainder ? await postRemainderSale(db, session, body, existing) : await postSale(db, session, body, existing);
  } else {
    await voidPurchase(db, session, { documentId });
    result = await postPurchase(db, session, body, existing);
  }
  if(exactStockReplay){
    const sameStocks=(a:unknown,b:unknown)=>{const x=(a??{}) as Record<string,unknown>,y=(b??{}) as Record<string,unknown>;return [...new Set([...Object.keys(x),...Object.keys(y)])].every(key=>Math.abs(Number(x[key]??0)-Number(y[key]??0))<1e-6);};
    for(const before of originalProducts){
      const after=await db.collection("products").findOne({id:before.id},{session});
      if(!after||!sameStocks(before.stocks,after.stocks))throw new PerfumeInvoiceCommandError("تغيرت كمية المخزون أثناء تعديل بيانات الفاتورة؛ لم يُحفظ التعديل",409);
      const beforeLots=perfumeLots(before),afterLots=perfumeLots(after);
      if(beforeLots.length!==afterLots.length||beforeLots.some(lot=>{const next=afterLots.find(item=>item.id===lot.id);return !next||!sameStocks(lot.stocks,next.stocks)||Math.abs(lot.remainingQuantity-next.remainingQuantity)>1e-6||Math.abs(lot.liquidUnitCost-next.liquidUnitCost)>1e-6;}))throw new PerfumeInvoiceCommandError("تغيرت دفعات البيع الأصلية أثناء تعديل بيانات الفاتورة؛ لم يُحفظ التعديل",409);
      // A price/header-only edit does not reopen a closed lot as a side effect
      // of the internal undo/repost. Preserve exact legacy presence/null values.
      let closureChanged=false;
      for(const original of beforeLots){const next=afterLots.find(lot=>lot.id===original.id)!;if(Object.hasOwn(original,"settledAt")){if(next.settledAt!==original.settledAt){next.settledAt=original.settledAt;closureChanged=true;}}else if(Object.hasOwn(next,"settledAt")){delete next.settledAt;closureChanged=true;}}
      if(closureChanged)await savePerfumeLots(db,session,after,afterLots);
    }
    const revised=await db.collection("documents").findOne({id:documentId},{session}),remaining=[...((revised?.lines??[]) as InvoiceLine[])];
    if(String(revised?.warehouseId)!==String(existing.warehouseId))throw new PerfumeInvoiceCommandError("تغيرت كمية المخزون أثناء تعديل بيانات الفاتورة؛ لم يُحفظ التعديل",409);
    const allocationEvidence=(line:InvoiceLine,product:ProductDoc)=>JSON.stringify((line.perfumeAllocations??[]).map(a=>{const factor=product.perfumeStockUnit==="ml"&&a.quantityUnit!=="ml"?Number(product.legacyDecantUnitMl??1):1;return [a.lotId,a.warehouseId,roundMl(a.quantity*factor),Number(a.unitCost)/factor];}));
    for(const old of originalLines){const product=productById.get(old.productId)!;const index=remaining.findIndex(line=>line.productId===old.productId&&line.quantity===old.quantity&&String(line.bottleProductId??"")===String(old.bottleProductId??"")&&(product.perfumeStockUnit!=="ml"||Math.abs(lineLiquidMl(old,product)-lineLiquidMl(line,product))<1e-6));const next=remaining[index];
      if(index<0||Math.abs(Number(next.costAtSale)-Number(old.costAtSale))>1e-6||allocationEvidence(old,product)!==allocationEvidence(next,product))throw new PerfumeInvoiceCommandError("توزيع تكلفة البيع الأصلي تغير؛ لم يُحفظ تعديل الفاتورة",409);remaining.splice(index,1);
    }
  }
  // Reversal may temporarily reopen historical records. A header-only edit is
  // not an explicit restore request when the FINAL debt or stock is still zero.
  // Any amount/quantity genuinely returned by the edit must remain visible.
  if (oldParty?.isArchived === true) {
    const current = await db.collection("parties").findOne({ id: oldPartyId }, { session });
    if (current && partyNet(current as { receivable?: unknown; payable?: unknown }) === 0 && Number(current.receivable ?? 0) === 0 && Number(current.payable ?? 0) === 0)
      await db.collection("parties").updateOne({ _id: current._id }, { $set: { isArchived: true, archivedAt: oldParty.archivedAt ?? new Date(), updatedAt: new Date() } }, { session });
  }
  for (const oldAccount of archivedAccounts) {
    const current = await db.collection("paymentAccounts").findOne({ _id: oldAccount._id }, { session });
    if (current && Number(current.balance) === 0)
      await db.collection("paymentAccounts").updateOne({ _id: current._id }, { $set: { isArchived: true, isActive: oldAccount.isActive === true, archivedAt: oldAccount.archivedAt ?? new Date(), updatedAt: new Date() } }, { session });
  }
  for (const original of archivedProducts) {
    const current = await db.collection("products").findOne({ id: original.id }, { session });
    if (current && Object.values((current.stocks ?? {}) as Record<string, unknown>).every(quantity => Number(quantity) === 0))
      await db.collection("products").updateOne({ _id: current._id }, { $set: { isArchived: true, archivedAt: original.archivedAt ?? new Date(), updatedAt: new Date() } }, { session });
  }
  if (oldWarehouse?.isArchived === true) {
    const occupied = await db.collection("products").findOne({ [`stocks.${String(oldWarehouse._id)}`]: { $exists: true, $ne: 0 } }, { session });
    if (!occupied)
      await warehouses(db).updateOne({ _id: oldWarehouse._id }, { $set: { isArchived: true, isSalesDefault: false, archivedAt: oldWarehouse.archivedAt ?? new Date(), updatedAt: new Date() } }, { session });
  }
  return result;
}

export async function handlePerfumeInvoiceCommand(db: Db, session: ClientSession, body: Input): Promise<string | null> {
  switch (text(body.type)) {
    case "perfume-bottle.create": return createBottle(db, session, body);
    case "decant-sale.post": return postSale(db, session, body);
    case "decant-sale.update": return editInvoice(db, session, body, "decant-sale");
    case "decant-sale.void": return voidSale(db, session, body);
    case "perfume-remainder-sale.post": return postRemainderSale(db, session, body);
    case "perfume-remainder-sale.update": return editInvoice(db, session, body, "decant-sale", true);
    case "decant-purchase.post": return postPurchase(db, session, body);
    case "decant-purchase.update": return editInvoice(db, session, body, "decant-purchase");
    case "decant-purchase.void": return voidPurchase(db, session, body);
    default: return null;
  }
}
