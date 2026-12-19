import { planStockChange, stockBalanceAfter, stockNumber } from "./stock-numbers.ts";
import { isOrdinaryStockCostProduct } from "./adjustment-stock-cost.ts";
import { currentProductCost } from "./product-cost.ts";
import { reportCostNumber } from "./report-commerce.ts";
import type { SqliteDatabase as Db, SqliteSession as ClientSession } from "./sqlite.ts";
import { normalizePartyNet, partyCashDelta, partyNet } from "../app/party-balance.ts";
import { getDayCutoff } from "./shop-day-settings.ts";
import { cutoffFields } from "./shop-day.ts";
import { datedOperationFields, operationCreateDates, operationEditDates } from "./operation-dates.ts";
import type { PerfumeLot } from "../app/perfume-logic.ts";
import { roundMl } from "../app/perfume-volume.ts";
import { normalizePerfumeLotTransferAllocations, reversePerfumeLotTransfer, transferPerfumeLotStock, type PerfumeLotTransferAllocation } from "../app/perfume-stock-reconciliation.ts";

export class LifecycleCommandError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

type Input = Record<string, unknown>;
type Stored = Record<string, unknown>;
type Direction = "in" | "out";

const id = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
/** Omitted metadata preserves the current source verbatim. Explicit null/blank
 * clears it; a saved null must not revive an older journal's note. */
function noteForUpdate(body: Input, original: Stored | null | undefined, fallback?: Stored) {
  if (Object.hasOwn(body, "note")) return text(body.note) || null;
  const saved = original && Object.hasOwn(original, "note") ? original.note : fallback?.note;
  return typeof saved === "string" ? saved : null;
}
const number = (value: unknown) => typeof value === "number" ? value : Number(value);
const positive = (value: unknown, label: string, allowZero = false) => {
  const numeric = number(value);
  if (!Number.isFinite(numeric) || (allowZero ? numeric < 0 : numeric <= 0)) throw new LifecycleCommandError(`${label} غير صالح`);
  return numeric;
};
const baseDocument = (kind: string, prefix: string) => ({
  id: id(kind), number: `${prefix}-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`, kind, status: "posted", revision: 0, occurredAt: new Date().toISOString(),
});

async function paymentAccount(db: Db, session: ClientSession, value: unknown, active = true) {
  const key = text(value);
  const account = await db.collection("paymentAccounts").findOne({ $or: [{ id: key }, { code: key }], ...(active ? { isActive: true, isArchived: { $ne: true } } : {}) }, { session });
  if (!account) throw new LifecycleCommandError("يجب اختيار وسيلة دفع صالحة");
  return account;
}
async function paymentAccountForHistoricalEdit(db: Db, session: ClientSession, value: unknown, originalValue: unknown) {
  const account = await paymentAccount(db, session, value, false), originalKey = text(originalValue);
  const sameOriginal = Boolean(originalKey) && (String(account.id) === originalKey || String(account.code ?? "") === originalKey);
  if (!sameOriginal && (account.isActive !== true || account.isArchived === true)) throw new LifecycleCommandError("يجب اختيار وسيلة دفع صالحة");
  return { account, sameOriginal };
}
async function reactivateHistoricalPaymentAccount(db: Db, session: ClientSession, account: Stored, sameOriginal: boolean) {
  if (!sameOriginal || (account.isActive === true && account.isArchived !== true)) return;
  await db.collection("paymentAccounts").updateOne({ id: account.id }, { $set: { isActive: true, isArchived: false, archivedAt: null, updatedAt: new Date() } }, { session });
}

async function applyPartyNetDelta(db: Db, session: ClientSession, partyId: unknown, delta: number, reversing = false) {
  const party = await db.collection("parties").findOne({ id: String(partyId) }, { session });
  if (!party) { if (reversing) throw new LifecycleCommandError("لا يمكن تعديل رصيد الطرف", 409); return null; }
  const before = partyNet(party as { receivable?: unknown; payable?: unknown });
  const after = before + delta;
  await db.collection("parties").updateOne({ _id: party._id }, { $set: { ...normalizePartyNet(after), lastMovementAt: new Date(), ...(party.isArchived===true&&after!==0?{isArchived:false,archivedAt:null}: {}) } }, { session });
  return { before, delta, after };
}
async function preserveHistoricalPartyArchiveIfBalanced(db:Db,session:ClientSession,partyId:string,wasArchived:boolean,archivedAt:unknown){
  if(!wasArchived)return;
  const party=await db.collection("parties").findOne({id:partyId},{session});
  if(!party||partyNet(party as {receivable?:unknown;payable?:unknown})!==0)return;
  await db.collection("parties").updateOne({id:partyId},{$set:{isArchived:true,archivedAt:archivedAt??new Date(),updatedAt:new Date()}},{session});
}
async function preserveHistoricalWarehouseArchiveIfEmpty(db:Db,session:ClientSession,warehouseId:string,wasArchived:boolean,archivedAt:unknown){
  if(!wasArchived)return;
  const occupied=await db.collection("products").findOne({[`stocks.${warehouseId}`]:{$exists:true,$ne:0}},{session});
  if(occupied)return;
  await db.collection("warehouses").updateOne({_id:warehouseId},{$set:{isArchived:true,isSalesDefault:false,archivedAt:archivedAt??new Date(),updatedAt:new Date()}},{session});
}

export async function postFinancialMovement(db: Db, session: ClientSession, document: Stored, direction: Direction, amount: number, type: string) {
  if (!amount) return null;
  const account = await paymentAccount(db, session, document.paymentMethod);
  const delta = direction === "in" ? amount : -amount;
  const changed = await db.collection("paymentAccounts").updateOne({ id: account.id }, { $inc: { balance: delta } }, { session });
  if (!changed.matchedCount) throw new LifecycleCommandError(`تعذر تحديث الرصيد في ${account.name}`, 409);
  const movement = {
    id: id("fin"), paymentMethod: account.id, paymentCode: account.code, direction, amount,
    documentId: document.id, documentNumber: document.number, partyId: document.partyId ?? null,
    partyName: document.partyName ?? null, type, occurredAt: document.occurredAt,
    ...datedOperationFields(document),
    transferId: document.transferId ?? null, note: document.note ?? null, status: "posted", revision: Number(document.revision ?? 0),
  };
  await db.collection("financialMovements").insertOne(movement, { session });
  return movement;
}

export async function findActiveFinancialMovement(db: Db, session: ClientSession, query: Stored) {
  return db.collection("financialMovements").findOne({ ...query, status: { $ne: "reversed" }, isReversal: { $ne: true } }, { session });
}

export async function reverseFinancialMovement(db: Db, session: ClientSession, movement: Stored, reason: string) {
  if (!movement || movement.status === "reversed" || movement.isReversal === true) throw new LifecycleCommandError("الحركة المالية ملغاة أو غير قابلة للعكس", 409);
  const amount = Number(movement.amount ?? 0), direction = movement.direction === "out" ? "out" : "in";
  if (!Number.isFinite(amount) || amount <= 0) throw new LifecycleCommandError("الحركة المالية الأصلية غير صالحة", 409);
  const account = await paymentAccount(db, session, movement.paymentMethod, false);
  const reverseDirection: Direction = direction === "in" ? "out" : "in";
  const delta = reverseDirection === "in" ? amount : -amount;
  const resultingBalance=Number(account.balance??0)+delta;
  const changed = await db.collection("paymentAccounts").updateOne({ id: account.id }, { $inc: { balance: delta }, ...(account.isArchived===true&&resultingBalance!==0?{$set:{isArchived:false,isActive:true,archivedAt:null,updatedAt:new Date()}}:{}) }, { session });
  if (!changed.matchedCount) throw new LifecycleCommandError("تعذر عكس الحركة المالية", 409);
  const now = new Date(), reversalId = id("fin");
  const reversed = await db.collection("financialMovements").updateOne(
    { _id: movement._id, status: { $ne: "reversed" } },
    { $set: { status: "reversed", reversedAt: now, reversalMovementId: reversalId, reversalReason: reason } },
    { session },
  );
  if (!reversed.matchedCount) throw new LifecycleCommandError("تم تغيير الحركة المالية أثناء العملية، أعد المحاولة", 409);
  await db.collection("financialMovements").insertOne({
    id: reversalId, paymentMethod: account.id, paymentCode: movement.paymentCode ?? account.code,
    direction: reverseDirection, amount, documentId: movement.documentId ?? null,
    documentNumber: movement.documentNumber ?? null, partyId: movement.partyId ?? null,
    partyName: movement.partyName ?? null, type: `${String(movement.type ?? "movement")}:reversal`,
    occurredAt: now.toISOString(), transferId: movement.transferId ?? null, note: reason,
    status: "posted", isReversal: true, reversalOfMovementId: movement.id ?? movement._id,
  }, { session });
  return reversalId;
}

export async function propagatePartyName(db: Db, session: ClientSession, partyId: string, previousName: string, currentName: string) {
  if (!currentName || previousName === currentName) return;
  for (const collectionName of ["documents", "financialMovements"] as const) {
    const collection = db.collection(collectionName);
    await collection.updateMany({ partyId, partyNameOriginal: { $exists: false } }, { $set: { partyNameOriginal: previousName || null } }, { session });
    await collection.updateMany({ partyId }, { $set: { partyName: currentName, partyNameUpdatedAt: new Date() } }, { session });
  }
}

async function changeStock(db: Db, session: ClientSession, product: Stored, warehouse: Stored, delta: number, document: Stored, type: string) {
  const warehouseId = String(warehouse._id), productId = String(product.id);
  const { before, after, delta: quantityDelta, stockPath, stockMatch } = planStockChange(product, warehouseId, delta, document, product.perfumeStockUnit === "ml" ? roundMl : undefined);
  if (after < 0) throw new LifecycleCommandError(`المخزون غير كافٍ للمنتج ${product.name}`);

  const changed = await db.collection("products").updateOne({ id: productId, ...stockMatch }, { $set: { [stockPath]: after } }, { session });
  if (!changed.matchedCount) throw new LifecycleCommandError("تغير المخزون أثناء العملية، أعد المحاولة", 409);
  const currentStocks = (product.stocks ??= {}) as Record<string, number>;
  currentStocks[warehouseId] = after;
  if (after !== 0 && warehouse.isArchived === true) {
    await db.collection("warehouses").updateOne({ _id: warehouseId, isArchived: true }, { $set: { isArchived: false, archivedAt: null, updatedAt: new Date() } }, { session });
    warehouse.isArchived = false;
  }
  await db.collection("stockMovements").insertOne({
    id: id("mov"), documentId: document.id, documentNumber: document.number, warehouseId,
    warehouseName: warehouse.name, productId, productName: product.name, type, quantityDelta,
    balanceBefore: before, balanceAfter: after, quantityUnit:product.perfumeStockUnit==="ml"?"ml":"piece", occurredAt: document.occurredAt,
    documentRevision: Number(document.revision ?? 0),
  }, { session });
  return { before, after };
}

const parseTransferLines = (body: Input) => {
  if (!Array.isArray(body.lines) || !body.lines.length) throw new LifecycleCommandError("يجب إضافة منتج واحد على الأقل");
  const seen = new Set<string>();
  return body.lines.map(raw => {
    const record = raw as Input, productId = text(record.productId), quantity = positive(record.quantity, "الكمية");
    if (!productId || seen.has(productId)) throw new LifecycleCommandError("المنتجات غير صالحة أو مكررة");
    seen.add(productId); return { productId, quantity };
  });
};

async function loadProducts(db: Db, session: ClientSession, productIds: string[], activeOnly = false) {
  const rows = await db.collection("products").find({ id: { $in: productIds }, ...(activeOnly ? { isArchived: { $ne: true } } : {}) }, { session }).toArray();
  if (rows.length !== new Set(productIds).size) throw new LifecycleCommandError("أحد المنتجات غير موجود", 409);
  return new Map(rows.map(row => [String(row.id), row]));
}

function productPerfumeLots(product: Stored) {
  return structuredClone(Array.isArray(product.perfumeLots) ? product.perfumeLots : []) as PerfumeLot[];
}

async function saveProductPerfumeLots(db: Db, session: ClientSession, product: Stored, lots: PerfumeLot[]) {
  await db.collection("products").updateOne({ id: product.id }, { $set: { perfumeLots: lots } }, { session });
  product.perfumeLots = lots;
}

function transferAllocations(line: Stored) {
  return Array.isArray(line.perfumeTransferAllocations) ? structuredClone(line.perfumeTransferAllocations) as PerfumeLotTransferAllocation[] : [];
}

async function reverseDecantTransferLots(db: Db, session: ClientSession, product: Stored, line: Stored, fromWarehouseId: string, toWarehouseId: string, document: Stored) {
  if (product.perfumeForm !== "decant") return Number(line.quantity ?? 0);
  const allocations = transferAllocations(line);
  if (!allocations.length) throw new LifecycleCommandError("لا يمكن تعديل أو إلغاء تحويل تقسيمات قديم لا يحتوي توزيع الدفعات. سوِّ مخزون التقسيمات أولًا.", 409);
  try {
    // Old allocation/line snapshots had no unit marker. The original revision's
    // stock movements identify their unit; never infer it from today's cost or date.
    if (allocations.some(allocation => allocation.quantityUnit === undefined)) {
      const movements = await db.collection("stockMovements").find({ documentId: document.id, productId: product.id }, { session }).toArray();
      const revision = Number(document.revision ?? 0);
      const candidates = movements.filter(movement => Number(movement.documentRevision ?? 0) <= revision && String(movement.type).startsWith("transfer-"));
      const stockRevision = Math.max(...candidates.map(movement => Number(movement.documentRevision ?? 0)));
      // A metadata-only/no-op edit creates no stock rows. Its allocations retain
      // the unit of the latest revision that actually changed the stock.
      const evidence = candidates.filter(movement => Number(movement.documentRevision ?? 0) === stockRevision);
      const units = new Set(evidence.map(movement => movement.quantityUnit === "ml" ? "ml" : movement.quantityUnit == null || movement.quantityUnit === "piece" ? "piece" : "invalid"));
      if (!evidence.length || units.size !== 1 || units.has("invalid")) throw new Error("لا يحتوي التحويل القديم دليلًا متطابقًا لوحدة الكمية؛ لم يتم تغيير المخزون");
      const unit = [...units][0] as "piece" | "ml";
      for (const allocation of allocations) if (allocation.quantityUnit === undefined) allocation.quantityUnit = unit;
    }
    if (new Set(allocations.map(allocation => allocation.quantityUnit)).size !== 1) throw new Error("وحدات توزيع التحويل غير متطابقة؛ لم يتم تغيير المخزون");
    if (Math.abs(allocations.reduce((sum, allocation) => sum + Number(allocation.quantity), 0) - Number(line.quantity)) > 1e-8) throw new Error("كمية التحويل لا تطابق توزيع دفعاته؛ لم يتم تغيير المخزون");
    const normalized = normalizePerfumeLotTransferAllocations(productPerfumeLots(product), allocations);
    const lots = reversePerfumeLotTransfer(productPerfumeLots(product), fromWarehouseId, toWarehouseId, normalized);
    await saveProductPerfumeLots(db, session, product, lots);
    return roundMl(normalized.reduce((sum, allocation) => sum + allocation.quantity, 0));
  } catch (error) {
    throw new LifecycleCommandError(error instanceof Error ? error.message : "تعذر عكس دفعات تحويل التقسيمات بأمان", 409);
  }
}

async function applyDecantTransferLots(db: Db, session: ClientSession, product: Stored, fromWarehouseId: string, toWarehouseId: string, quantity: number) {
  if (product.perfumeForm !== "decant") return null;
  try {
    const moved = transferPerfumeLotStock(productPerfumeLots(product), fromWarehouseId, toWarehouseId, quantity);
    await saveProductPerfumeLots(db, session, product, moved.lots);
    return moved.allocations;
  } catch (error) {
    throw new LifecycleCommandError(error instanceof Error ? error.message : "تعذر نقل دفعات التقسيمات بأمان", 409);
  }
}

const stockAuditDocument = (document: Stored, revision: number) => ({ ...document, revision, occurredAt: new Date().toISOString() });
const openingAdjustment = (document: Stored) => document.openingCorrection === true || String(document.number ?? "").startsWith("OPEN") || document.title === "رصيد بداية" || document.title === "تصحيح رصيد البداية";

function archiveClearanceProductId(document: Stored) {
  const lines = Array.isArray(document.lines) ? document.lines as Stored[] : [];
  return text(document.productArchiveProductId) || text(lines[0]?.productId);
}

function sameLegacyClearanceBatch(left: Stored, right: Stored) {
  const leftTime = Date.parse(String(left.occurredAt ?? ""));
  const rightTime = Date.parse(String(right.occurredAt ?? ""));
  return Number.isFinite(leftTime) && Number.isFinite(rightTime)
    ? Math.abs(leftTime - rightTime) <= 5000
    : String(left.id ?? "") === String(right.id ?? "");
}

function archivedPerfumeLotsAreUntouched(lots: PerfumeLot[]) {
  return lots.every(lot => {
    const remaining = Number(lot.remainingQuantity ?? 0);
    if (!Number.isFinite(remaining) || Math.abs(remaining) > 1e-9) return false;
    return Object.values(lot.stocks ?? {}).every(value => Number.isFinite(Number(value)) && Math.abs(Number(value)) <= 1e-9);
  });
}

function reconstructLegacySinglePerfumeLot(currentLots: PerfumeLot[], group: Stored[]) {
  const lotBeforeByWarehouse = new Map<string, number>();
  let hasHistoricalLotStock = false;
  for (const document of group) {
    const line = (Array.isArray(document.lines) ? document.lines as Stored[] : [])[0];
    const before = Number(line?.perfumeLotStockBefore ?? 0);
    if (!Number.isFinite(before) || before < 0) throw new LifecycleCommandError("سجل دفعات التقسيمات القديم غير صالح للاستعادة", 409);
    if (before > 1e-9) hasHistoricalLotStock = true;
    lotBeforeByWarehouse.set(String(document.warehouseId ?? ""), before);
  }
  if (!hasHistoricalLotStock) return currentLots;
  if (currentLots.length !== 1) {
    throw new LifecycleCommandError("لا يمكن عكس تصفير قديم لهذا العطر بأمان لأن توزيع الدفعات التاريخي غير محفوظ.", 409);
  }
  const restored = structuredClone(currentLots);
  const lot = restored[0];
  const stocks = { ...(lot.stocks ?? {}) };
  for (const [warehouseId, before] of lotBeforeByWarehouse) if (warehouseId) stocks[warehouseId] = before;
  lot.stocks = stocks;
  lot.remainingQuantity = Object.values(stocks).reduce((sum, value) => sum + Number(value ?? 0), 0);
  return restored;
}

function archiveClearanceFailure(document: Stored, reason: string) {
  return new LifecycleCommandError(`لا يمكن عكس تصفير الأرشفة للسند ${text(document.number) || text(document.id)} (${text(document.id)}) في المخزن ${text(document.warehouseId) || "غير محدد"}: ${reason}`, 409);
}

function archiveClearanceGroupId(document: Stored) {
  const raw = document.productArchiveStockClearanceGroupId;
  if (raw !== undefined && raw !== null && typeof raw !== "string") throw archiveClearanceFailure(document, "مرجع مجموعة التصفير غير صالح");
  if (typeof raw === "string" && raw !== raw.trim()) throw archiveClearanceFailure(document, "مرجع مجموعة التصفير غير صالح");
  return text(raw);
}

async function restoreOrdinaryArchiveStockClearance(db: Db, session: ClientSession, product: Stored, productId: string, selected: Stored | null) {
  // Posted source documents are authoritative. The product pointer can be stale
  // after an older partial restore or a zero-stock request from a previous build.
  const all = await db.collection("documents").find({
    kind: "adjustment",
    status: "posted",
    productArchiveStockClearance: true,
    $or: [{ "lines.productId": productId }, { productArchiveProductId: productId }],
  }, { session }).toArray();
  if (!all.length) return null;

  const selectedGroup = selected ? archiveClearanceGroupId(selected) : "";
  const group = selected
    ? all.filter(document => selectedGroup ? archiveClearanceGroupId(document) === selectedGroup
      : !archiveClearanceGroupId(document) && sameLegacyClearanceBatch(document, selected))
    : all;
  if (!group.length || (selected && !group.some(document => document.id === selected.id))) throw archiveClearanceFailure(selected ?? all[0], "تعذر تحديد السندات المرتبطة بمجموعة التصفير");

  // A named native group cannot silently contain another product's clearance.
  const groupIds = [...new Set(group.map(archiveClearanceGroupId).filter(Boolean))];
  if (groupIds.length) {
    const linked = await db.collection("documents").find({ kind: "adjustment", status: "posted", productArchiveStockClearance: true, productArchiveStockClearanceGroupId: { $in: groupIds } }, { session }).toArray();
    const known = new Set(group.map(document => text(document.id)));
    const foreign = linked.find(document => !known.has(text(document.id)));
    if (foreign) throw archiveClearanceFailure(foreign, "مجموعة التصفير تحتوي مرجع منتج آخر أو سندًا غير متطابق");
  }

  const documentIds = group.map(document => text(document.id));
  if (documentIds.some((documentId, index) => !documentId || documentId !== group[index].id) || new Set(documentIds).size !== documentIds.length) throw archiveClearanceFailure(group[0], "مراجع سندات التصفير مفقودة أو مكررة");
  const movements = await db.collection("stockMovements").find({ documentId: { $in: documentIds } }, { session }).toArray();
  const documentsById = new Map(group.map(document => [text(document.id), document]));
  const movementsByDocument = new Map<string, Stored[]>(), movementIds = new Set<string>();
  for (const movement of movements) {
    const sourceId = text(movement.documentId), movementId = text(movement.id);
    const source = documentsById.get(sourceId) ?? group[0];
    if (!movementId || movementIds.has(movementId)) throw archiveClearanceFailure(source, "مراجع حركات التصفير مفقودة أو مكررة");
    movementIds.add(movementId);
    const rows = movementsByDocument.get(sourceId) ?? [];
    rows.push(movement); movementsByDocument.set(sourceId, rows);
  }
  const preview: Stored = { ...product, stocks: product.stocks && typeof product.stocks === "object" && !Array.isArray(product.stocks) ? { ...(product.stocks as Stored) } : product.stocks };
  const prepared: Array<{ document: Stored; warehouse: Stored; delta: number; revision: number }> = [];
  const seenCells = new Set<string>(), legacyCells = new Map<string, Array<{ time: number; document: Stored }>>();
  for (const document of group) {
    const warehouseId = text(document.warehouseId), sourceProduct = document.productArchiveProductId;
    const lines = Array.isArray(document.lines) ? document.lines as Stored[] : [];
    if (!warehouseId || document.warehouseId !== warehouseId || lines.length !== 1 || !lines[0] || lines[0].productId !== productId || (sourceProduct !== undefined && sourceProduct !== null && sourceProduct !== productId)) throw archiveClearanceFailure(document, "سجل التصفير لا يحتوي مرجع منتج ومخزن وحيدًا ومتطابقًا");
    if ([document.total, document.dueTotal, document.paidTotal, document.cashAmount, lines[0].lineTotal].some(value => value !== undefined && stockNumber(value) !== 0) || (document.paymentMethod != null && document.paymentMethod !== "")) throw archiveClearanceFailure(document, "سند التصفير يحتوي أثرًا ماليًا لا يطابق الأرشفة");
    const quantity = stockNumber(lines[0].quantity), before = stockNumber(lines[0].balanceBefore), after = stockNumber(lines[0].balanceAfter);
    if (quantity === null || quantity >= 0 || before === null || before <= 0 || after !== 0 || stockBalanceAfter(before, quantity) !== 0) throw archiveClearanceFailure(document, "كمية التصفير أو أرصدة السند غير متطابقة");
    const originalRevision = document.revision === undefined ? 0 : stockNumber(document.revision);
    if (originalRevision !== 0 || (document.productArchiveStockClearanceRestored !== undefined && document.productArchiveStockClearanceRestored !== false)) throw archiveClearanceFailure(document, "السند معدل أو سبق عكسه ولا يمكن استعادته مرة أخرى");
    const groupId = archiveClearanceGroupId(document);
    if (groupId) {
      const cell = `${groupId}\u0000${warehouseId}`;
      if (seenCells.has(cell)) throw archiveClearanceFailure(document, "مجموعة التصفير تحتوي سندات متكررة للمخزن نفسه");
      seenCells.add(cell);
    } else {
      const prior = legacyCells.get(warehouseId) ?? [];
      const time = Date.parse(String(document.occurredAt ?? ""));
      if (Number.isFinite(time)) prior.push({ time, document });
      legacyCells.set(warehouseId, prior);
    }
    const warehouse = await db.collection("warehouses").findOne({ _id: warehouseId }, { session });
    if (!warehouse) throw archiveClearanceFailure(document, "المخزن المرتبط بالتصفير غير موجود");
    const sourceMovements = movementsByDocument.get(text(document.id)) ?? [];
    if (sourceMovements.length) {
      const movement = sourceMovements[0];
      if (sourceMovements.length !== 1 || movement.type !== "adjustment" || movement.isReversal === true || movement.status === "reversed" || movement.reversalOfMovementId != null || movement.productId !== productId || movement.warehouseId !== warehouseId || (movement.documentNumber !== undefined && movement.documentNumber !== document.number) || stockNumber(movement.quantityDelta) !== quantity || stockNumber(movement.balanceBefore) !== before || stockNumber(movement.balanceAfter) !== after || (movement.documentRevision !== undefined && stockNumber(movement.documentRevision) !== originalRevision)) throw archiveClearanceFailure(document, "حركات المخزون لا تطابق سند التصفير أو تحتوي عكسًا سابقًا");
    }
    // An old coherent document may predate stock-movement persistence. For all
    // sources, validate the entire additive inverse before writing any warehouse.
    const delta = -quantity;
    try {
      const planned = planStockChange(preview, warehouseId, delta, document);
      if (planned.after < 0) throw archiveClearanceFailure(document, "الرصيد الحالي لا يسمح بعكس التصفير");
      const previewStocks = (preview.stocks ??= {}) as Stored;
      previewStocks[warehouseId] = planned.after;
    } catch (error) {
      if (error instanceof LifecycleCommandError) throw error;
      throw archiveClearanceFailure(document, "الرصيد الحالي أو ناتج استعادة الكمية غير صالح");
    }
    prepared.push({ document, warehouse, delta, revision: originalRevision + 1 });
  }
  for (const rows of legacyCells.values()) {
    rows.sort((a, b) => a.time - b.time);
    for (let index = 1; index < rows.length; index++) if (rows[index].time - rows[index - 1].time <= 5000) throw archiveClearanceFailure(rows[index].document, "سندات التصفير القديمة لا تحدد مجموعة واحدة للمخزن بأمان");
  }

  const now = new Date();
  for (const { document, warehouse, delta, revision } of prepared) {
    await changeStock(db, session, product, warehouse, delta, stockAuditDocument(document, revision), "adjustment-void");
    const changed = await db.collection("documents").updateOne(
      { id: document.id, status: "posted", revision: document.revision === undefined ? { $exists: false } : document.revision, productArchiveStockClearance: true },
      { $set: { status: "voided", voidedAt: now, updatedAt: now, revision, productArchiveStockClearanceRestored: true } },
      { session },
    );
    if (!changed.matchedCount) throw archiveClearanceFailure(document, "تغير السند أثناء الاستعادة، أعد المحاولة");
  }

  const reversedIds = new Set(documentIds), remaining = all.filter(document => !reversedIds.has(text(document.id)));
  const nextGroup = [...remaining].reverse().map(archiveClearanceGroupId).find(Boolean) ?? null;
  const wasArchived = product.isArchived === true;
  const restored = await db.collection("products").updateOne(
    { id: productId, isArchived: Object.hasOwn(product, "isArchived") ? product.isArchived : { $exists: false } },
    { $set: { ...(wasArchived && !remaining.length ? { isArchived: false, archivedAt: null } : {}), archiveStockClearanceGroupId: nextGroup, updatedAt: now } },
    { session },
  );
  if (!restored.matchedCount) throw new LifecycleCommandError("تغيرت حالة المنتج أثناء الاستعادة، أعد المحاولة", 409);
  return { productId, documentIds };
}

export async function restoreProductArchiveStockClearance(
  db: Db,
  session: ClientSession,
  selector: { documentId?: string; productId?: string },
) {
  const requestedDocumentId = text(selector.documentId), requestedProductId = text(selector.productId);
  const selected = requestedDocumentId
    ? await db.collection("documents").findOne({ id: requestedDocumentId, kind: "adjustment", status: "posted", productArchiveStockClearance: true }, { session })
    : null;
  if (requestedDocumentId && !selected) throw new LifecycleCommandError("تصحيح تصفير مخزون الأرشفة غير موجود أو ملغى", 404);

  const selectedProductId = selected ? archiveClearanceProductId(selected) : "";
  if (selected && requestedProductId && selectedProductId !== requestedProductId) throw archiveClearanceFailure(selected, "مرجع المنتج لا يطابق طلب الاستعادة");
  const productId = requestedProductId || selectedProductId;
  if (!productId) {
    if (requestedDocumentId) throw new LifecycleCommandError("سند تصفير المخزون لا يحتوي مرجع المنتج", 409);
    return null;
  }
  const product = await db.collection("products").findOne({ id: productId }, { session });
  if (!product) throw new LifecycleCommandError("المنتج المرتبط بتصفير المخزون غير موجود", 409);
  if (isOrdinaryStockCostProduct(product)) return restoreOrdinaryArchiveStockClearance(db, session, product, productId, selected ?? null);

  // Perfume lots retain their separate snapshot validation and restoration.
  if (product.isArchived !== true) {
    if (requestedDocumentId) throw new LifecycleCommandError("المنتج مستعاد بالفعل؛ لا يمكن عكس تصفير الأرشفة مرة أخرى", 409);
    return null;
  }

  const all = await db.collection("documents").find({
    kind: "adjustment", status: "posted", productArchiveStockClearance: true, "lines.productId": productId,
  }, { session }).toArray();
  if (!all.length) return null;

  const configuredGroup = text(selected?.productArchiveStockClearanceGroupId ?? product.archiveStockClearanceGroupId);
  let anchor = selected;
  if (!anchor) {
    anchor = [...all].sort((a, b) => String(b.occurredAt ?? "").localeCompare(String(a.occurredAt ?? "")) || String(b.id ?? "").localeCompare(String(a.id ?? "")))[0] ?? null;
  }
  if (!anchor) return null;
  const group = configuredGroup
    ? all.filter(document => text(document.productArchiveStockClearanceGroupId) === configuredGroup)
    : all.filter(document => sameLegacyClearanceBatch(document, anchor!));
  if (!group.length) throw new LifecycleCommandError("تعذر تحديد مجموعة تصفير المخزون المرتبطة بالأرشفة", 409);

  const currentLots = productPerfumeLots(product);
  if (currentLots.length && !archivedPerfumeLotsAreUntouched(currentLots)) {
    throw new LifecycleCommandError("لا يمكن استعادة تصفير الأرشفة لأن دفعات التقسيمات تغيرت بعد التصفير.", 409);
  }
  const snapshotSource = group.find(document => Array.isArray(document.productArchivePerfumeLotsBefore));
  const snapshotLots = snapshotSource
    ? structuredClone(snapshotSource.productArchivePerfumeLotsBefore as PerfumeLot[])
    : null;
  if (snapshotLots) {
    const currentIds = currentLots.map(lot => String(lot.id)).sort().join("\u0000");
    const snapshotIds = snapshotLots.map(lot => String(lot.id)).sort().join("\u0000");
    if (currentIds !== snapshotIds) throw new LifecycleCommandError("لا يمكن استعادة تصفير الأرشفة لأن بنية دفعات التقسيمات تغيرت بعد التصفير.", 409);
  }
  const restoredLots = snapshotLots ?? reconstructLegacySinglePerfumeLot(currentLots, group);

  const now = new Date();
  for (const document of group) {
    const warehouse = await db.collection("warehouses").findOne({ _id: String(document.warehouseId) }, { session });
    if (!warehouse) throw new LifecycleCommandError("تعذر استعادة المنتج لأن أحد مخازن التصفير غير موجود", 409);
    const lines = Array.isArray(document.lines) ? document.lines as Stored[] : [];
    if (!lines.length || lines.some(line => String(line.productId ?? "") !== productId)) {
      throw new LifecycleCommandError("سجل تصفير المخزون غير مكتمل ولا يمكن عكسه بأمان", 409);
    }
    const revision = Number(document.revision ?? 0) + 1, audit = stockAuditDocument(document, revision);
    for (const line of lines) {
      const delta = -Number(line.quantity ?? 0), expectedAfter = Number(line.balanceAfter ?? 0);
      if (!Number.isFinite(delta) || delta < 0) throw new LifecycleCommandError("كمية تصفير المخزون القديمة غير صالحة للاستعادة", 409);
      const current = Number((product.stocks as Record<string, number> | undefined)?.[String(warehouse._id)] ?? 0);
      if (!Number.isFinite(expectedAfter) || Math.abs(current - expectedAfter) > 1e-9) {
        throw new LifecycleCommandError("لا يمكن استعادة تصفير الأرشفة لأن مخزون أحد المخازن تغير بعد عملية التصفير.", 409);
      }
      if (delta > 1e-9) await changeStock(db, session, product, warehouse, delta, audit, "adjustment-void");
    }
    await db.collection("documents").updateOne(
      { id: document.id, status: "posted" },
      { $set: { status: "voided", voidedAt: now, updatedAt: now, revision, productArchiveStockClearanceRestored: true } },
      { session },
    );
  }

  if (restoredLots.length) await saveProductPerfumeLots(db, session, product, restoredLots);
  const restored = await db.collection("products").updateOne(
    { id: productId, isArchived: true },
    { $set: { isArchived: false, archivedAt: null, archiveStockClearanceGroupId: null, updatedAt: now } },
    { session },
  );
  if (!restored.matchedCount) throw new LifecycleCommandError("تغيرت حالة المنتج أثناء الاستعادة، أعد المحاولة", 409);
  return { productId, documentIds: group.map(document => String(document.id)) };
}

async function updateTransfer(db: Db, session: ClientSession, body: Input) {
  const documentId = text(body.documentId), original = await db.collection("documents").findOne({ id: documentId, kind: "transfer", status: "posted" }, { session });
  if (!original) throw new LifecycleCommandError("تحويل المخزون غير موجود أو ملغى", 404);
  const dates = operationEditDates(body.businessDate, original);
  const oldFrom = await db.collection("warehouses").findOne({ _id: String(original.warehouseId) }, { session });
  const oldTo = await db.collection("warehouses").findOne({ _id: String(original.destinationWarehouseId) }, { session });
  if (!oldFrom || !oldTo) throw new LifecycleCommandError("تعذر تحديد مخازن التحويل الأصلية", 409);
  const oldFromWasArchived=oldFrom.isArchived===true,oldFromArchivedAt=oldFrom.archivedAt,oldToWasArchived=oldTo.isArchived===true,oldToArchivedAt=oldTo.archivedAt;
  const input = parseTransferLines(body), fromId = text(body.fromWarehouseId), toId = text(body.toWarehouseId);
  if (!fromId || !toId || fromId === toId) throw new LifecycleCommandError("اختر مخزنين مختلفين");
  const [from, to] = await Promise.all([
    db.collection("warehouses").findOne({ _id: fromId, ...(fromId===String(original.warehouseId)?{}:{isArchived:{ $ne:true }}) }, { session }),
    db.collection("warehouses").findOne({ _id: toId, ...(toId===String(original.destinationWarehouseId)?{}:{isArchived:{ $ne:true }}) }, { session }),
  ]);
  if (!from || !to) throw new LifecycleCommandError("أحد المخازن غير موجود", 404);

  const oldLines = (original.lines ?? []) as Stored[], oldIds = oldLines.map(line => String(line.productId)), requestedIds=input.map(line=>line.productId);
  const revision = Number(original.revision ?? 0) + 1;
  if (dates.businessDate && fromId === original.warehouseId && toId === original.destinationWarehouseId &&
      oldLines.length === input.length && input.every(line => oldLines.some(old => old.productId === line.productId && Number(old.quantity) === line.quantity))) {
    await db.collection("documents").updateOne({ id: documentId, status: "posted" }, { $set: { ...dates, revision } }, { session });
    return documentId;
  }
  const allIds=[...new Set([...oldIds,...requestedIds])],products=await loadProducts(db,session,allIds);
  for(const productId of requestedIds){const product=products.get(productId)!;if(product.isArchived===true&&!oldIds.includes(productId))throw new LifecycleCommandError("لا يمكن إضافة منتج محذوف إلى تحويل مخزون",409)}
  const audit = stockAuditDocument(original, revision);
  const warehouseMap=new Map([[String(oldFrom._id),oldFrom],[String(oldTo._id),oldTo],[String(from._id),from],[String(to._id),to]]);
  const deltas=new Map<string,{productId:string;warehouseId:string;delta:number}>();
  const addDelta=(productId:string,warehouseId:string,delta:number)=>{const key=`${productId}\u0000${warehouseId}`,current=deltas.get(key);deltas.set(key,{productId,warehouseId,delta:(current?.delta??0)+delta})};

  // Remove the old transfer effect and add the requested effect mathematically.
  // The resulting movement is the edit's net stock change, not an artificial full reversal + replay.
  for(const line of oldLines){const productId=String(line.productId),product=products.get(productId)!,quantity=await reverseDecantTransferLots(db,session,product,line,String(oldFrom._id),String(oldTo._id),original);addDelta(productId,String(oldFrom._id),quantity);addDelta(productId,String(oldTo._id),-quantity)}
  for(const line of input){addDelta(line.productId,fromId,-line.quantity);addDelta(line.productId,toId,line.quantity)}

  // Decant stock has a second authoritative layer: perfume lots. Reverse the exact old
  // lot allocations above, then replay the requested transfer and persist its new allocations.
  const newPerfumeAllocations = new Map<string, PerfumeLotTransferAllocation[]>();
  for (const line of input) {
    const product = products.get(line.productId)!;
    const allocations = await applyDecantTransferLots(db, session, product, fromId, toId, line.quantity);
    if (allocations) newPerfumeAllocations.set(line.productId, allocations);
  }

  for(const {productId,warehouseId,delta} of deltas.values()){
    if(!delta)continue;
    const product=products.get(productId)!,current=Number(((product.stocks??{}) as Record<string,number>)[warehouseId]??0);
    const after = product.perfumeStockUnit === "ml" ? current + delta : stockBalanceAfter(current, delta);
    if(after<0)throw new LifecycleCommandError("لا يمكن تعديل التحويل لأن جزءًا من المخزون المطلوب عكسه تم التصرف فيه.",409);
  }
  for(const {productId,warehouseId,delta} of deltas.values()){
    if(!delta)continue;
    const warehouse=warehouseMap.get(warehouseId);
    if(!warehouse)throw new LifecycleCommandError("تعذر تحديد مخزن مرتبط بالتعديل",409);
    await changeStock(db,session,products.get(productId)!,warehouse,delta,audit,"transfer-edit");
  }

  const lines: Stored[] = input.map(line=>({ id: (oldLines.find(old => String(old.productId) === line.productId)?.id as string | undefined) ?? id("line"), productId: line.productId, description: products.get(line.productId)!.name, quantity: line.quantity, unitPrice: 0, lineTotal: 0, ...(newPerfumeAllocations.has(line.productId) ? { perfumeTransferAllocations: newPerfumeAllocations.get(line.productId) } : {}) }));
  await db.collection("documents").updateOne({ id: documentId, status: "posted" }, { $set: { warehouseId: fromId, warehouseName: from.name, destinationWarehouseId: toId, destinationWarehouseName: to.name, lines, updatedAt: new Date(), ...dates, revision } }, { session });
  await preserveHistoricalWarehouseArchiveIfEmpty(db,session,String(oldFrom._id),oldFromWasArchived,oldFromArchivedAt);
  await preserveHistoricalWarehouseArchiveIfEmpty(db,session,String(oldTo._id),oldToWasArchived,oldToArchivedAt);
  return documentId;
}

async function voidTransfer(db: Db, session: ClientSession, body: Input) {
  const documentId = text(body.documentId), original = await db.collection("documents").findOne({ id: documentId, kind: "transfer", status: "posted" }, { session });
  if (!original) throw new LifecycleCommandError("تحويل المخزون غير موجود أو ملغى", 404);
  const [from, to] = await Promise.all([
    db.collection("warehouses").findOne({ _id: String(original.warehouseId) }, { session }),
    db.collection("warehouses").findOne({ _id: String(original.destinationWarehouseId) }, { session }),
  ]);
  if (!from || !to) throw new LifecycleCommandError("تعذر تحديد مخازن التحويل الأصلية", 409);
  const lines = (original.lines ?? []) as Stored[], products = await loadProducts(db, session, lines.map(line => String(line.productId))), revision = Number(original.revision ?? 0) + 1, audit = stockAuditDocument(original, revision);
  const quantities = new Map<string, number>();
  for (const line of lines) {
    const product = products.get(String(line.productId))!;
    quantities.set(String(line.productId), await reverseDecantTransferLots(db, session, product, line, String(from._id), String(to._id), original));
  }
  for (const line of lines) {
    const product = products.get(String(line.productId))!, quantity = quantities.get(String(line.productId))!;
    await changeStock(db, session, product, from, quantity, audit, "transfer-void");
    try { await changeStock(db, session, product, to, -quantity, audit, "transfer-void"); }
    catch (error) { if (error instanceof LifecycleCommandError && /المخزون غير كاف/.test(error.message)) throw new LifecycleCommandError("لا يمكن إلغاء التحويل لأن جزءًا من المخزون المحول تم التصرف فيه.", 409); throw error; }
  }
  await db.collection("documents").updateOne({ id: documentId, status: "posted" }, { $set: { status: "voided", voidedAt: new Date(), updatedAt: new Date(), revision } }, { session });
  return documentId;
}

const parseAdjustmentLines = (body: Input) => {
  if (!Array.isArray(body.lines) || !body.lines.length) throw new LifecycleCommandError("أضف منتجًا");
  const seen = new Set<string>();
  return body.lines.map(raw => {
    const record = raw as Input, productId = text(record.productId), actualQuantity = positive(record.actualQuantity, "الرصيد الفعلي", true);
    if (!productId || seen.has(productId)) throw new LifecycleCommandError("المنتجات غير صالحة أو مكررة");
    seen.add(productId); return { productId, actualQuantity };
  });
};

async function updateAdjustment(db: Db, session: ClientSession, body: Input) {
  const documentId = text(body.documentId), reason = text(body.reason), original = await db.collection("documents").findOne({ id: documentId, kind: "adjustment", status: "posted" }, { session });
  if (!original) throw new LifecycleCommandError("تصحيح المخزون غير موجود أو ملغى", 404);
  if (openingAdjustment(original)) throw new LifecycleCommandError("رصيد البداية يُصحح من شاشة رصيد البداية ولا يُعدّل كسند مخزون عادي", 409);
  if (original.productArchiveStockClearance === true) throw new LifecycleCommandError("تصحيح المخزون المرتبط بأرشفة المنتج سجل نهائي وغير قابل للتعديل", 409);
  const dates = operationEditDates(body.businessDate, original);
  if (!reason) throw new LifecycleCommandError("سبب التصحيح مطلوب");
  const input = parseAdjustmentLines(body), oldLines = (original.lines ?? []) as Stored[], oldIds = oldLines.map(line => String(line.productId));
  if (input.length !== oldIds.length || input.some(line => !oldIds.includes(line.productId))) throw new LifecycleCommandError("لا يمكن تغيير منتجات سند التصحيح بعد اعتماده؛ عدّل الكميات فقط أو ألغ السند وأنشئ سندًا جديدًا", 409);
  const revision = Number(original.revision ?? 0) + 1;
  if (dates.businessDate && reason === original.title && input.every(line => {
    const old = oldLines.find(item => item.productId === line.productId)!;
    return line.actualQuantity === Number(old.balanceBefore) + Number(old.quantity);
  })) {
    await db.collection("documents").updateOne({ id: documentId, status: "posted" }, { $set: { ...dates, revision } }, { session });
    return documentId;
  }
  const warehouse = await db.collection("warehouses").findOne({ _id: String(original.warehouseId) }, { session });
  if (!warehouse) throw new LifecycleCommandError("مخزن التصحيح غير موجود", 409);
  const warehouseWasArchived=warehouse.isArchived===true,warehouseArchivedAt=warehouse.archivedAt;
  const products = await loadProducts(db, session, oldIds), audit = stockAuditDocument(original, revision);
  const revisedLines: Stored[] = [];
  for (const line of input) {
    const old = oldLines.find(item => String(item.productId) === line.productId)!;
    const baseline = Number(old.balanceBefore), oldDelta=Number(old.quantity??0);
    if (!Number.isFinite(baseline)||!Number.isFinite(oldDelta)) throw new LifecycleCommandError("سند التصحيح القديم لا يحتوي بيانات كافية للتعديل الآمن", 409);
    const revisedDelta = line.actualQuantity - baseline, editDelta = revisedDelta - oldDelta, product = products.get(line.productId)!;
    let unitPrice = old.unitPrice;
    if (isOrdinaryStockCostProduct(product) && revisedDelta > Math.max(0, oldDelta)) {
      const cost = await currentProductCost(db, session, product, String(warehouse._id));
      if (cost === null || (oldDelta > 0 && (reportCostNumber(unitPrice) ?? 0) <= 0)) throw new LifecycleCommandError(`لا يمكن زيادة مخزون المنتج ${product.name} بالتصحيح من دون مصدر تكلفة موثّق.`, 409);
      if (oldDelta <= 0) unitPrice = cost;
    }
    if(editDelta){
      try { await changeStock(db, session, product, warehouse, editDelta, audit, "adjustment-edit"); }
      catch (error) { if (error instanceof LifecycleCommandError && /المخزون غير كاف/.test(error.message)) throw new LifecycleCommandError("لا يمكن تعديل التصحيح لأن المخزون الحالي لا يكفي لهذا التغيير.", 409); throw error; }
    }
    revisedLines.push({ ...old, description: `${product.name} — ${reason} (قبل ${baseline}، بعد ${line.actualQuantity})`, quantity: revisedDelta, unitPrice, balanceBefore: baseline, balanceAfter: line.actualQuantity });
  }
  await db.collection("documents").updateOne({ id: documentId, status: "posted" }, { $set: { title: reason, lines: revisedLines, updatedAt: new Date(), ...dates, revision } }, { session });
  await preserveHistoricalWarehouseArchiveIfEmpty(db,session,String(warehouse._id),warehouseWasArchived,warehouseArchivedAt);
  return documentId;
}

async function voidAdjustment(db: Db, session: ClientSession, body: Input) {
  const documentId = text(body.documentId), original = await db.collection("documents").findOne({ id: documentId, kind: "adjustment", status: "posted" }, { session });
  if (!original) throw new LifecycleCommandError("تصحيح المخزون غير موجود أو ملغى", 404);
  if (openingAdjustment(original)) throw new LifecycleCommandError("لا يمكن إلغاء سجل رصيد البداية؛ استخدم تصحيح رصيد بداية جديدًا", 409);
  if (original.productArchiveStockClearance === true) {
    await restoreProductArchiveStockClearance(db, session, { documentId });
    return documentId;
  }
  const warehouse = await db.collection("warehouses").findOne({ _id: String(original.warehouseId) }, { session });
  if (!warehouse) throw new LifecycleCommandError("مخزن التصحيح غير موجود", 409);
  const lines = (original.lines ?? []) as Stored[], products = await loadProducts(db, session, lines.map(line => String(line.productId))), revision = Number(original.revision ?? 0) + 1, audit = stockAuditDocument(original, revision);
  for (const line of lines) {
    try { await changeStock(db, session, products.get(String(line.productId))!, warehouse, -Number(line.quantity ?? 0), audit, "adjustment-void"); }
    catch (error) { if (error instanceof LifecycleCommandError && /المخزون غير كاف/.test(error.message)) throw new LifecycleCommandError("لا يمكن إلغاء التصحيح لأن مخزونًا ناتجًا عنه تم التصرف فيه.", 409); throw error; }
  }
  await db.collection("documents").updateOne({ id: documentId, status: "posted" }, { $set: { status: "voided", voidedAt: new Date(), updatedAt: new Date(), revision } }, { session });
  return documentId;
}

async function partyCashPost(db: Db, session: ClientSession, body: Input) {
  const partyId = text(body.partyId), party = await db.collection("parties").findOne({ id: partyId, isArchived: { $ne: true } }, { session });
  if (!party) throw new LifecycleCommandError("الطرف غير موجود", 404);
  const amount = positive(body.amount, "المبلغ"), direction = text(body.direction);
  if (direction !== "receive" && direction !== "pay") throw new LifecycleCommandError("اتجاه الحركة غير صالح");
  const dates = operationCreateDates(body.businessDate, new Date(), await getDayCutoff(db));
  const method = text(body.paymentMethod); await paymentAccount(db, session, method);
  const snapshot = await applyPartyNetDelta(db, session, partyId, partyCashDelta(direction, amount));
  const doc = { ...baseDocument("payment", "PAY"), ...dates, partyId, partyName: party.name, warehouseId: null, warehouseName: null, destinationWarehouseId: null, destinationWarehouseName: null, parentDocumentId: null, paymentMethod: method, title: direction === "receive" ? "استلام من الطرف" : "دفع للطرف", note: text(body.note) || null, total: amount, dueTotal: 0, paidTotal: amount, cashAmount: amount, partyCashDirection: direction, partyBalanceBefore: snapshot!.before, partyBalanceDelta: snapshot!.delta, partyBalanceAfter: snapshot!.after, lines: [] };
  await db.collection("documents").insertOne(doc, { session });
  await postFinancialMovement(db, session, doc, direction === "receive" ? "in" : "out", amount, direction === "receive" ? "party-receipt" : "party-payment");
  return doc.id;
}

async function partyCashUpdate(db: Db, session: ClientSession, body: Input) {
  const documentId = text(body.documentId), original = await db.collection("documents").findOne({ id: documentId, kind: "payment", status: "posted" }, { session });
  if (!original || (original.partyCashDirection !== "receive" && original.partyCashDirection !== "pay")) throw new LifecycleCommandError("الحركة المالية للطرف غير موجودة أو غير قابلة للتعديل", 404);
  const party = await db.collection("parties").findOne({ id: String(original.partyId) }, { session });
  if (!party) throw new LifecycleCommandError("الطرف غير موجود", 409);
  const wasArchived=party.isArchived===true,archivedAt=party.archivedAt;
  const amount = positive(body.amount, "المبلغ"), direction = text(body.direction), method = text(body.paymentMethod);
  if (direction !== "receive" && direction !== "pay") throw new LifecycleCommandError("اتجاه الحركة غير صالح");
  const now = new Date(), dates = operationEditDates(body.businessDate, original, now);
  const historicalPayment = await paymentAccountForHistoricalEdit(db, session, method, original.paymentMethod);
  const oldAmount = Number(original.cashAmount ?? original.total ?? 0), oldDelta = Number.isFinite(Number(original.partyBalanceDelta)) ? Number(original.partyBalanceDelta) : partyCashDelta(String(original.partyCashDirection), oldAmount);
  await applyPartyNetDelta(db, session, original.partyId, -oldDelta, true);
  const movement = await findActiveFinancialMovement(db, session, { documentId, type: { $in: ["party-receipt", "party-payment"] } });
  if (!movement) throw new LifecycleCommandError("تعذر العثور على حركة الحساب المالي الأصلية", 409);
  await reverseFinancialMovement(db, session, movement, "تعديل حركة طرف");
  await reactivateHistoricalPaymentAccount(db, session, historicalPayment.account, historicalPayment.sameOriginal);
  const snapshot = await applyPartyNetDelta(db, session, original.partyId, partyCashDelta(direction, amount));
  const revision = Number(original.revision ?? 0) + 1;
  const revised = { ...dates, paymentMethod: method, title: direction === "receive" ? "استلام من الطرف" : "دفع للطرف", note: noteForUpdate(body, original, movement), total: amount, paidTotal: amount, cashAmount: amount, partyCashDirection: direction, partyBalanceBefore: snapshot!.before, partyBalanceDelta: snapshot!.delta, partyBalanceAfter: snapshot!.after, updatedAt: now.toISOString(), revision };
  await db.collection("documents").updateOne({ id: documentId, status: "posted" }, { $set: revised }, { session });
  await postFinancialMovement(db, session, { ...original, ...revised }, direction === "receive" ? "in" : "out", amount, direction === "receive" ? "party-receipt" : "party-payment");
  await preserveHistoricalPartyArchiveIfBalanced(db,session,String(original.partyId),wasArchived,archivedAt);
  return documentId;
}

async function partyCashVoid(db: Db, session: ClientSession, body: Input) {
  const documentId = text(body.documentId), original = await db.collection("documents").findOne({ id: documentId, kind: "payment", status: "posted" }, { session });
  if (!original || (original.partyCashDirection !== "receive" && original.partyCashDirection !== "pay")) throw new LifecycleCommandError("الحركة المالية للطرف غير موجودة أو ملغاة", 404);
  const amount = Number(original.cashAmount ?? original.total ?? 0), delta = Number.isFinite(Number(original.partyBalanceDelta)) ? Number(original.partyBalanceDelta) : partyCashDelta(String(original.partyCashDirection), amount);
  await applyPartyNetDelta(db, session, original.partyId, -delta, true);
  const movement = await findActiveFinancialMovement(db, session, { documentId, type: { $in: ["party-receipt", "party-payment"] } });
  if (!movement) throw new LifecycleCommandError("تعذر العثور على حركة الحساب المالي الأصلية", 409);
  await reverseFinancialMovement(db, session, movement, "إلغاء حركة طرف");
  await db.collection("documents").updateOne({ id: documentId, status: "posted" }, { $set: { status: "voided", voidedAt: new Date(), updatedAt: new Date(), revision: Number(original.revision ?? 0) + 1 } }, { session });
  return documentId;
}


function finiteLegacyNumber(value: unknown) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function legacyPartyBalanceDelta(document: Stored, activeMovement: Stored | null = null) {
  if (document.kind === "offset") return 0;
  const explicit = finiteLegacyNumber(document.partyBalanceDelta);
  if (explicit !== null) return explicit;
  const before = finiteLegacyNumber(document.partyBalanceBefore), after = finiteLegacyNumber(document.partyBalanceAfter);
  if (before !== null && after !== null) return after - before;
  const settledReceivable = finiteLegacyNumber(document.settledReceivable), settledPayable = finiteLegacyNumber(document.settledPayable);
  if ((settledReceivable ?? 0) !== 0 || (settledPayable ?? 0) !== 0) return -(settledReceivable ?? 0) + (settledPayable ?? 0);
  const amount = finiteLegacyNumber(document.cashAmount ?? document.paidTotal ?? document.total) ?? 0;
  if (activeMovement) return activeMovement.direction === "out" ? amount : -amount;
  const title = text(document.title);
  if (/استلام|دفع لنا|الطرف دفع لنا/.test(title)) return -amount;
  if (/دفع للطرف|دفع لل|نحن دفعنا|صرف/.test(title)) return amount;
  throw new LifecycleCommandError("تعذر تحديد أثر الحركة القديمة على رصيد الطرف بأمان", 409);
}

async function legacyPartyDocumentVoid(db: Db, session: ClientSession, body: Input) {
  const documentId = text(body.documentId);
  const original = await db.collection("documents").findOne({ id: documentId, status: "posted" }, { session });
  if (!original || !["payment", "settlement", "offset"].includes(String(original.kind ?? ""))) throw new LifecycleCommandError("الحركة القديمة غير موجودة أو ملغاة بالفعل", 404);
  if (original.legacyKey) throw new LifecycleCommandError("السجلات المرحلة من نظام خارجي متاحة للعرض فقط", 409);
  if (original.kind === "payment" && (original.partyCashDirection === "receive" || original.partyCashDirection === "pay")) throw new LifecycleCommandError("استخدم حذف الحركة المالية الحالية لهذا المستند", 409);

  const movement = original.kind === "payment"
    ? await findActiveFinancialMovement(db, session, { documentId, type: { $in: ["party-receipt", "party-payment"] } })
    : null;
  const delta = legacyPartyBalanceDelta(original, movement);
  const partyId = text(original.partyId);
  const party = partyId ? await db.collection("parties").findOne({ id: partyId }, { session }) : null;
  if (party && delta) await applyPartyNetDelta(db, session, partyId, -delta, true);

  if (movement) await reverseFinancialMovement(db, session, movement, "إلغاء حركة طرف قديمة");
  const now = new Date();
  const changed = await db.collection("documents").updateOne(
    { id: documentId, status: "posted" },
    { $set: { status: "voided", voidedAt: now, updatedAt: now, revision: Number(original.revision ?? 0) + 1, legacyVoid: true } },
    { session },
  );
  if (!changed.matchedCount) throw new LifecycleCommandError("تم تغيير الحركة القديمة أثناء العملية، أعد المحاولة", 409);
  return documentId;
}

function storedBankDates(source: Stored) {
  return source.operationDateVersion === 1
    ? { ...cutoffFields(source.dayCutoff), operationDateVersion: 1, businessDate: source.businessDate, recordedAt: source.recordedAt, createdAt: source.createdAt }
    : {};
}

async function accountAdjustmentPost(db: Db, session: ClientSession, body: Input) {
  const account = await paymentAccount(db, session, body.accountId), direction = text(body.direction), amount = positive(body.amount, "المبلغ");
  if (direction !== "deposit" && direction !== "withdrawal") throw new LifecycleCommandError("نوع العملية غير صالح");
  const doc = { ...baseDocument("account-adjustment", direction === "deposit" ? "DEP" : "WDR"), ...operationCreateDates(body.businessDate, new Date(), await getDayCutoff(db)), paymentMethod: account.id, partyId: null, partyName: null, note: text(body.note) || null, total: amount, dueTotal: 0, paidTotal: amount, cashAmount: amount, accountAdjustmentDirection: direction, lines: [] };
  await postFinancialMovement(db, session, doc, direction === "deposit" ? "in" : "out", amount, direction === "deposit" ? "manual-deposit" : "manual-withdrawal");
  await db.collection("documents").insertOne(doc, { session });
  return doc.id;
}

async function accountAdjustmentUpdate(db: Db, session: ClientSession, body: Input) {
  const documentId = text(body.documentId), movement = await findActiveFinancialMovement(db, session, { documentId, type: { $in: ["manual-deposit", "manual-withdrawal"] } });
  if (!movement) throw new LifecycleCommandError("عملية السحب أو الإيداع غير موجودة أو ملغاة", 404);
  const storedDocument = await db.collection("documents").findOne({ id: documentId, kind: "account-adjustment", status: "posted" }, { session });
  const direction = text(body.direction), amount = positive(body.amount, "المبلغ"),requestedAccount=text(body.accountId),sameAccount=requestedAccount===String(movement.paymentMethod)||requestedAccount===String(movement.paymentCode??"");
  const account = await paymentAccount(db, session, requestedAccount, !sameAccount);
  if (direction !== "deposit" && direction !== "withdrawal") throw new LifecycleCommandError("نوع العملية غير صالح");
  const now = new Date(), dates = operationEditDates(body.businessDate, storedDocument ?? movement, now);
  await reverseFinancialMovement(db, session, movement, "تعديل سحب أو إيداع");
  if(sameAccount&&(account.isArchived===true||account.isActive===false))await db.collection("paymentAccounts").updateOne({id:account.id},{$set:{isArchived:false,isActive:true,archivedAt:null,updatedAt:new Date()}},{session});
  const revision = Number(storedDocument?.revision ?? movement.revision ?? 0) + 1, base = storedDocument ?? { id: documentId, number: movement.documentNumber, occurredAt: movement.occurredAt, ...storedBankDates(movement), kind: "account-adjustment", status: "posted", revision: 0, partyId: null, partyName: null, lines: [] };
  const revised = { paymentMethod: account.id, note: noteForUpdate(body, storedDocument, movement), total: amount, paidTotal: amount, cashAmount: amount, accountAdjustmentDirection: direction, updatedAt: now, ...dates, revision };
  await postFinancialMovement(db, session, { ...base, ...revised }, direction === "deposit" ? "in" : "out", amount, direction === "deposit" ? "manual-deposit" : "manual-withdrawal");
  if (storedDocument) await db.collection("documents").updateOne({ id: documentId, status: "posted" }, { $set: revised }, { session });
  else await db.collection("documents").insertOne({ ...base, ...revised }, { session });
  return documentId;
}

async function accountAdjustmentVoid(db: Db, session: ClientSession, body: Input) {
  const documentId = text(body.documentId), movement = await findActiveFinancialMovement(db, session, { documentId, type: { $in: ["manual-deposit", "manual-withdrawal"] } });
  if (!movement) throw new LifecycleCommandError("عملية السحب أو الإيداع غير موجودة أو ملغاة", 404);
  await reverseFinancialMovement(db, session, movement, "إلغاء سحب أو إيداع");
  const storedDocument = await db.collection("documents").findOne({ id: documentId, kind: "account-adjustment" }, { session });
  if (storedDocument) await db.collection("documents").updateOne({ id: documentId }, { $set: { status: "voided", voidedAt: new Date(), updatedAt: new Date(), revision: Number(storedDocument.revision ?? 0) + 1 } }, { session });
  else await db.collection("documents").insertOne({ id: documentId, number: movement.documentNumber, kind: "account-adjustment", status: "voided", occurredAt: movement.occurredAt, ...storedBankDates(movement), voidedAt: new Date(), revision: Number(movement.revision ?? 0) + 1, paymentMethod: movement.paymentMethod, total: movement.amount, note: typeof movement.note === "string" ? movement.note : null, lines: [] }, { session });
  return documentId;
}

async function accountTransferPost(db: Db, session: ClientSession, body: Input) {
  const from = await paymentAccount(db, session, body.fromAccountId), to = await paymentAccount(db, session, body.toAccountId), amount = positive(body.amount, "المبلغ");
  if (from.id === to.id) throw new LifecycleCommandError("اختر حسابين مختلفين");
  const dates = operationCreateDates(body.businessDate, new Date(), await getDayCutoff(db));
  const transferId = id("transfer"), base = baseDocument("account-transfer", "BTR"), doc = { ...base, ...dates, id: transferId, transferId, paymentMethod: from.id, fromAccountId: from.id, toAccountId: to.id, note: text(body.note) || null, partyId: null, partyName: null, total: amount, dueTotal: 0, paidTotal: amount, cashAmount: amount, lines: [] };
  await postFinancialMovement(db, session, doc, "out", amount, "transfer-out");
  await postFinancialMovement(db, session, { ...doc, paymentMethod: to.id }, "in", amount, "transfer-in");
  await db.collection("documents").insertOne(doc, { session });
  await db.collection("accountTransfers").insertOne({ id: transferId, documentId: transferId, number: doc.number, fromAccountId: from.id, toAccountId: to.id, amount, note: doc.note, ...dates, status: "posted", revision: 0 }, { session });
  return transferId;
}

async function accountTransferUpdate(db: Db, session: ClientSession, body: Input) {
  const transferId = text(body.transferId ?? body.documentId), transfer = await db.collection("accountTransfers").findOne({ id: transferId, status: { $ne: "voided" } }, { session });
  if (!transfer) throw new LifecycleCommandError("التحويل البنكي غير موجود أو ملغى", 404);
  const active = await db.collection("financialMovements").find({ transferId, status: { $ne: "reversed" }, isReversal: { $ne: true } }, { session }).toArray();
  const transferMovements = active.filter(movement => movement.type === "transfer-out" || movement.type === "transfer-in");
  if (transferMovements.length !== 2) throw new LifecycleCommandError("سجل التحويل البنكي غير مكتمل ولا يمكن تعديله بأمان", 409);
  const requestedFrom=text(body.fromAccountId),requestedTo=text(body.toAccountId),sameFrom=requestedFrom===String(transfer.fromAccountId),sameTo=requestedTo===String(transfer.toAccountId);
  const [from,to]=await Promise.all([paymentAccount(db,session,requestedFrom,!sameFrom),paymentAccount(db,session,requestedTo,!sameTo)]),amount=positive(body.amount,"المبلغ");
  if (from.id === to.id) throw new LifecycleCommandError("اختر حسابين مختلفين");
  const storedDocument = await db.collection("documents").findOne({ id: String(transfer.documentId ?? transferId), kind: "account-transfer" }, { session });
  const now = new Date(), dates = operationEditDates(body.businessDate, storedDocument ?? transfer, now);
  for (const movement of transferMovements) await reverseFinancialMovement(db, session, movement, "تعديل تحويل بنكي");
  for(const account of [from,to])if(account.isArchived===true||account.isActive===false)await db.collection("paymentAccounts").updateOne({id:account.id},{$set:{isArchived:false,isActive:true,archivedAt:null,updatedAt:new Date()}},{session});
  const revision = Number(transfer.revision ?? storedDocument?.revision ?? 0) + 1, doc = storedDocument ?? { id: transferId, number: transfer.number, kind: "account-transfer", status: "posted", occurredAt: transfer.occurredAt, ...storedBankDates(transfer), partyId: null, partyName: null, lines: [] };
  const revised = { transferId, paymentMethod: from.id, fromAccountId: from.id, toAccountId: to.id, note: noteForUpdate(body, storedDocument, transfer), total: amount, paidTotal: amount, cashAmount: amount, updatedAt: now, ...dates, revision, status: "posted" };
  await postFinancialMovement(db, session, { ...doc, ...revised }, "out", amount, "transfer-out");
  await postFinancialMovement(db, session, { ...doc, ...revised, paymentMethod: to.id }, "in", amount, "transfer-in");
  await db.collection("accountTransfers").updateOne({ id: transferId }, { $set: { fromAccountId: from.id, toAccountId: to.id, amount, note: revised.note, status: "posted", revision, updatedAt: now, ...dates, documentId: doc.id } }, { session });
  if (storedDocument) await db.collection("documents").updateOne({ id: doc.id }, { $set: revised }, { session });
  else await db.collection("documents").insertOne({ ...doc, ...revised }, { session });
  return transferId;
}

async function accountTransferVoid(db: Db, session: ClientSession, body: Input) {
  const transferId = text(body.transferId ?? body.documentId), transfer = await db.collection("accountTransfers").findOne({ id: transferId, status: { $ne: "voided" } }, { session });
  if (!transfer) throw new LifecycleCommandError("التحويل البنكي غير موجود أو ملغى", 404);
  const active = await db.collection("financialMovements").find({ transferId, status: { $ne: "reversed" }, isReversal: { $ne: true } }, { session }).toArray();
  const transferMovements = active.filter(movement => movement.type === "transfer-out" || movement.type === "transfer-in");
  if (transferMovements.length !== 2) throw new LifecycleCommandError("سجل التحويل البنكي غير مكتمل ولا يمكن إلغاؤه بأمان", 409);
  for (const movement of transferMovements) await reverseFinancialMovement(db, session, movement, "إلغاء تحويل بنكي");
  const revision = Number(transfer.revision ?? 0) + 1, now = new Date();
  await db.collection("accountTransfers").updateOne({ id: transferId }, { $set: { status: "voided", voidedAt: now, updatedAt: now, revision } }, { session });
  const documentId = String(transfer.documentId ?? transferId), document = await db.collection("documents").findOne({ id: documentId, kind: "account-transfer" }, { session });
  if (document) await db.collection("documents").updateOne({ id: documentId }, { $set: { status: "voided", voidedAt: now, updatedAt: now, revision } }, { session });
  return transferId;
}

export async function executeLifecycleCommand(db: Db, session: ClientSession, body: Input): Promise<{ handled: boolean; result?: unknown }> {
  switch (text(body.type)) {
    case "party-cash.post": return { handled: true, result: await partyCashPost(db, session, body) };
    case "party-cash.update": return { handled: true, result: await partyCashUpdate(db, session, body) };
    case "party-cash.void": return { handled: true, result: await partyCashVoid(db, session, body) };
    case "legacy-party-document.void": return { handled: true, result: await legacyPartyDocumentVoid(db, session, body) };
    case "transfer.update": return { handled: true, result: await updateTransfer(db, session, body) };
    case "transfer.void": return { handled: true, result: await voidTransfer(db, session, body) };
    case "adjustment.update": return { handled: true, result: await updateAdjustment(db, session, body) };
    case "adjustment.void": return { handled: true, result: await voidAdjustment(db, session, body) };
    case "account-adjustment.post": return { handled: true, result: await accountAdjustmentPost(db, session, body) };
    case "account-adjustment.update": return { handled: true, result: await accountAdjustmentUpdate(db, session, body) };
    case "account-adjustment.void": return { handled: true, result: await accountAdjustmentVoid(db, session, body) };
    case "account-transfer.post": return { handled: true, result: await accountTransferPost(db, session, body) };
    case "account-transfer.update": return { handled: true, result: await accountTransferUpdate(db, session, body) };
    case "account-transfer.void": return { handled: true, result: await accountTransferVoid(db, session, body) };
    default: return { handled: false };
  }
}
