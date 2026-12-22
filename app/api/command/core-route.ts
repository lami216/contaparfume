import { historicalInvoiceStockLines, planStockChange } from "../../../lib/stock-numbers.ts";
import {expenseCategorySnapshot} from "../../../lib/expense-categories.ts";
import { assertPerfumeCategoryCanBeDeleted, ensurePerfumeSystemCategories, perfumeSystemCategoryKind, resolvePerfumeProductCategory } from "../../../lib/perfume-system-categories.ts";
import { requireValidLicense } from "../../../lib/license.ts";
import type { SqliteSession as ClientSession, SqliteDatabase as Db } from "../../../lib/sqlite.ts";
import { getDatabase } from "../../../lib/sqlite.ts";
import { log } from "../../../lib/log.ts";
import { getPrincipalFromRequest, hasCapability, requireCapability, validSameOrigin, type Capability } from "../../../lib/auth.ts";
import { isProductExpired, supportsPartyRole, resolvePartyType } from "../../domain.ts";
import { normalizePartyNet, partyNet } from "../../party-balance.ts";
import { nextDocumentSequence, nextStockSettlementSequence, displayStockMovementDocumentNumber, type SequencedDocumentKind } from "../../../lib/document-sequences.ts";
import { deriveOpeningStockState, planOpeningStockCorrection } from "../../../lib/opening-stock.ts";
import { currentProductCost, resolveProductCost } from "../../../lib/product-cost.ts";
import { isOrdinaryStockCostProduct } from "../../../lib/adjustment-stock-cost.ts";
import { executeLifecycleCommand, findActiveFinancialMovement, LifecycleCommandError, propagatePartyName, reverseFinancialMovement } from "../../../lib/transaction-lifecycle.ts";
import { transferPerfumeLotStock } from "../../perfume-stock-reconciliation.ts";
import { roundMl } from "../../perfume-volume.ts";
import type { PerfumeAllocation, PerfumeLot } from "../../perfume-logic.ts";
import { nextOpeningCorrectionSequence, selectLatestOpeningCorrection } from "../../opening-correction-order.ts";
import { resolveInvoiceLineTotal, sumInvoiceLineTotals } from "../../invoice-line-amount.ts";
import { expenseBusinessDate, expenseEditDateTime, expensePostDateTime } from "../../expense-date-time.ts";
import { getDayCutoff } from "../../../lib/shop-day-settings.ts";
import { cutoffFields, shopDayAt } from "../../../lib/shop-day.ts";
import { assertInvoiceReview, type consumeInvoiceReview } from "../../../lib/invoice-date-review.ts";
import { invoiceDateCorrection, invoiceEffectiveDay, invoiceCreateDateTime } from "../../../lib/invoice-dates.ts";
import { datedOperationFields, operationCreateDates, operationEditDates } from "../../../lib/operation-dates.ts";

type Input = Record<string, unknown>;
type Line = { entry?:unknown; id?: string; productId: string; quantity: number; description?: string; piecePrice?: number; unitPrice?: number; lineTotal?: unknown; lineTotalMode?: "exact"; actualQuantity?: number; costAtSale?: number | null; grossProfit?: number | null; perfumeAllocations?: PerfumeAllocation[]; saleCostRecovery?: Record<string, unknown> };
type WarehouseDoc = { _id: string; name: string; isSalesDefault?: boolean; [key: string]: unknown };
const warehouses = (db: Db) => db.collection<WarehouseDoc>("warehouses");
class CommandError extends Error {
  status: number;
  details?: Record<string, unknown>;
  constructor(message: string, status = 400, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.details = details;
  }
}
const id = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
const text = (v: unknown) => typeof v === "string" ? v.trim() : "";
// An absent field means preserve the old note on edit. An explicit blank clears it.
const invoiceNoteFields=(body: Input): { note?: string|null } => {
  if (!Object.hasOwn(body,"note")) return {};
  if (typeof body.note!=="string" || body.note.length>4096) throw new CommandError("الملاحظة غير صالحة");
  return {note:body.note.trim()||null};
};
const num = (v: unknown) => typeof v === "number" ? v : Number(v);
const positive = (v: unknown, label: string, allowZero = false) => {
  const n = num(v); if (!Number.isFinite(n) || (allowZero ? n < 0 : n <= 0)) throw new CommandError(`${label} غير صالح`); return n;
};
const optionalNumber = (v: unknown, label: string, integer = false) => {
  if (v === "" || v == null) return null;
  const n = positive(v, label, true);
  if (integer && (!Number.isInteger(n) || n <= 0)) throw new CommandError(`${label} غير صالح`);
  return n;
};
const optionalDate = (value: unknown) => {
  const date = text(value);
  if (!date) return null;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date) throw new CommandError("تاريخ انتهاء الصلاحية غير صالح");
  return date;
};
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
  if (!counter) throw new CommandError("تعذر توليد رمز المنتج", 409);
  return String(counter.value);
}
const lines = (body: Input): Line[] => {
  if (!Array.isArray(body.lines) || !body.lines.length) throw new CommandError("يجب إضافة منتج واحد على الأقل");
  const seen = new Set<string>();
  return body.lines.map((raw) => {
    const r = raw as Input, productId = text(r.productId), quantity = positive(r.quantity, "الكمية");
    if (!productId || seen.has(productId)) throw new CommandError("المنتجات غير صالحة أو مكررة"); seen.add(productId);
    return { productId, quantity, ...(r.entry?{entry:r.entry}:{}), piecePrice: num(r.piecePrice), unitPrice: num(r.unitPrice), actualQuantity: num(r.actualQuantity), ...(Object.hasOwn(r,"lineTotal")?{lineTotal:r.lineTotal}:{}) };
  });
};
const baseDocument = (kind: string, prefix: string) => ({
  id: id(kind), number: `${prefix}-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`, kind, status: "posted", occurredAt: new Date().toISOString(),
});
async function numberedDocument(db: Db, session: ClientSession, kind: SequencedDocumentKind, prefix: string) {
  return { ...baseDocument(kind, prefix), sequence: await nextDocumentSequence(db, kind, session) };
}
async function paymentAccount(db: Db, session: ClientSession, value: unknown, active = true) {
  const key = text(value);
  const account = await db.collection("paymentAccounts").findOne({ $or: [{ id: key }, { code: key }], ...(active ? { isActive: true, isArchived: { $ne: true } } : {}) }, { session });
  if (!account) throw new CommandError("يجب اختيار وسيلة دفع صالحة");
  return account;
}
async function paymentAccountForHistoricalEdit(db: Db, session: ClientSession, value: unknown, originalValue: unknown) {
  const account = await paymentAccount(db, session, value, false), originalKey = text(originalValue);
  const sameOriginal = Boolean(originalKey) && (String(account.id) === originalKey || String(account.code ?? "") === originalKey);
  if (!sameOriginal && (account.isActive !== true || account.isArchived === true)) throw new CommandError("يجب اختيار وسيلة دفع صالحة");
  return { account, sameOriginal };
}
async function reactivateHistoricalPaymentAccount(db: Db, session: ClientSession, account: Record<string, unknown>, sameOriginal: boolean) {
  if (!sameOriginal || (account.isActive === true && account.isArchived !== true)) return;
  await db.collection("paymentAccounts").updateOne({ id: account.id }, { $set: { isActive: true, isArchived: false, archivedAt: null, updatedAt: new Date() } }, { session });
}
async function financialMovement(db: Db, session: ClientSession, document: Record<string, unknown>, direction: "in" | "out", amount: number, type: string) {
  if (!amount) return;
  const account = await paymentAccount(db, session, document.paymentMethod);
  const delta = direction === "in" ? amount : -amount;
  const result = await db.collection("paymentAccounts").updateOne(
    { id: account.id },
    { $inc: { balance: delta } }, { session },
  );
  if (!result.matchedCount) throw new CommandError(`الرصيد غير كافٍ في ${account.name}`);
  await db.collection("financialMovements").insertOne({ id: id("fin"), paymentMethod: account.id, paymentCode: account.code, direction, amount, documentId: document.id, documentNumber: document.number, partyId: document.partyId ?? null, partyName: document.partyName ?? null, type, occurredAt: document.occurredAt, ...datedOperationFields(document), transferId: document.transferId ?? null, note: document.note ?? null, status: "posted", revision: Number(document.revision ?? 0) }, { session });
}
async function authoritativeCost(db: Db, session: ClientSession, product: Record<string, unknown>, warehouseId?: string) {
  return currentProductCost(db, session, product, warehouseId);
}
async function historicalCost(db: Db, session: ClientSession, productId: string, occurredAt: string) {
  const documents = await db.collection("documents").find(
    { status: "posted", occurredAt: { $lte: occurredAt }, "lines.productId": productId }, { session },
  ).toArray();
  // Do not pass today's product metadata into a historical invoice correction.
  return resolveProductCost({ id: productId }, documents).cost;
}
async function changePartyDebt(db: Db, session: ClientSession, partyId: unknown, kind: "sale" | "purchase", delta: number, reversing = false) {
  if (!delta) return;
  await applyPartyNetDelta(db, session, partyId, kind === "sale" ? delta : -delta, reversing);
}
async function applyPartyNetDelta(db: Db, session: ClientSession, partyId: unknown, delta: number, reversing = false) {
  const party = await db.collection("parties").findOne({ id: String(partyId) }, { session });
  if (!party) { if (reversing) throw new CommandError("لا يمكن تعديل رصيد الطرف", 409); return null; }
  const before = partyNet(party as {receivable?:unknown;payable?:unknown});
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
type Tender = {method:string;amount:number};
function packagingFields(body:Input,pieceCost:number|null){
  if(!Object.hasOwn(body,"packSize"))return {};
  const packSize=optionalNumber(body.packSize,"عدد الأفراد في الكرتون")??0;
  if(packSize&&(!Number.isSafeInteger(packSize)||packSize<2))throw new CommandError("عدد الأفراد في الكرتون غير صالح");
  const box=(value:unknown,unit:number|null)=>{
    if(!packSize||unit==null)return null;
    const price=optionalNumber(value,"سعر الكرتون")??Number((unit*packSize).toFixed(6));
    if(!Number.isFinite(price)||price>Number.MAX_SAFE_INTEGER||Math.abs(price/packSize-unit)>0.000001)throw new CommandError("سعر الكرتون لا يطابق سعر الفرد");
    return price;
  };
  return {packSize,boxCost:box(body.boxCost,pieceCost),boxPrice:box(body.boxPrice,optionalNumber(body.piecePrice,"سعر البيع"))};
}

// Only the validated piece count and amount can affect inventory and profit.
// Preserve a small whitelist of presentation metadata for deterministic re-opening.
function entryFields(line:Line,product:Input,old:Line|undefined,isSale:boolean,unitPrice:number,lineTotal:number){
  const raw=line.entry;
  const previous=old?.entry as Input|undefined;
  const size=Number((previous?.packSnapshot as Input|undefined)?.size??(old?0:product.packSize??0));
  if(!raw){
    if(!previous)return {};
    if(old&&Number(old.quantity)===line.quantity&&old.unitPrice===unitPrice&&Number(old.lineTotal)===lineTotal)return {entry:previous};
    throw new CommandError("حدّث البرنامج قبل تغيير سطر الكراتين",409);
  }
  const entry=raw as Input, stated=Number((entry.packSnapshot as Input|undefined)?.size??0);
  if(size!==stated)throw new CommandError("تغيّرت تعبئة المنتج. أعد فتح السطر",409);
  if(size<2)return {};
  const key=isSale?"piecePrice":"unitPrice";
  const countUnit=entry.countUnit==="carton"?"carton":"piece",forceUnit=entry.forceUnit==="carton"?"carton":"piece";
  const quantity=positive(entry.quantity,"الكمية"),price=positive(entry[key],"السعر");
  const totalPieces=quantity*(countUnit==="carton"?size:1);
  const expected=Number((totalPieces*(forceUnit==="carton"?price/size:price)).toFixed(6));
  if(!Number.isSafeInteger(size)||!Number.isSafeInteger(totalPieces)||!Number.isSafeInteger(quantity)||totalPieces!==line.quantity||
    Math.abs(expected-lineTotal)>0.00000051)throw new CommandError("تفصيل الكراتين والأفراد لا يطابق سطر الفاتورة");
  const manual=entry.manualPack as Input|undefined;
  const boxes=Number(manual?.boxes),loose=Number(manual?.loose);
  if(manual&&(!Number.isSafeInteger(boxes)||!Number.isSafeInteger(loose)||boxes<0||loose<0||boxes*size+loose!==totalPieces))throw new CommandError("تفصيل الكمية غير صالح");
  const reference=previous?.packSnapshot as Input|undefined;
  const unit=Number(reference?.unit??(isSale?product.piecePrice:product.lastPurchaseCost??product.pieceCost)??0);
  const box=Number(reference?.box??(isSale?product.boxPrice:product.boxCost)??unit*size);
  return {entry:{productId:line.productId,quantity:String(quantity),piecePrice:"",unitPrice:"",actualQuantity:"",[key]:String(price),
    countUnit,forceUnit,packSnapshot:{size,unit,box},...(manual?{manualPack:{size,boxes,loose}}:{}),
    lineTotalMode:"exact",lineTotal:String(lineTotal)}};
}

export async function resolveTenders(db:Db,session:ClientSession,body:Input,total:number,original?:Input){
  const parts=body.tenders,header=text(body.paymentMethod);
  const previous=Array.isArray(original?.tenders)?original.tenders as Tender[]:[];
  if(!parts&&previous.length>1)throw new CommandError("يلزم إرسال تفاصيل السداد عند تعديل فاتورة مختلطة",409);
  if(parts!==undefined&&(!Array.isArray(parts)||!parts.length||parts.length>128))throw new CommandError("تفاصيل الدفع غير صالحة");
  const requested=Array.isArray(parts)?parts:[{method:header,amount:total}];
  const seen=new Set<string>(),tenders:Tender[]=[];
  for(const part of requested){
    const key=text(part?.method);
    if(!key||typeof part.amount!=="number"||!Number.isFinite(part.amount)||(parts===undefined?part.amount<0:part.amount<=0))throw new CommandError("وسيلة الدفع أو المبلغ غير صالح");
    let method=key;
    if(key!=="note"){
      const account=await paymentAccount(db,session,key,false);
      const retained=original&&(previous.length?previous.map(p=>p.method):[original.paymentMethod]).some(m=>m===account.id||m===account.code);
      if(!retained&&(account.isActive!==true||account.isArchived===true))throw new CommandError("يجب اختيار وسيلة دفع صالحة");
      method=String(account.id);
      if(retained)await reactivateHistoricalPaymentAccount(db,session,account,true);
    }
    if(seen.has(method))throw new CommandError("وسيلة الدفع مكررة");
    seen.add(method);
    tenders.push({method,amount:part.amount});
  }
  const due=tenders.find(t=>t.method==="note")?.amount??0;
  const paid=parts===undefined?(header==="note"?0:total):sumInvoiceLineTotals(tenders.filter(t=>t.method!=="note").map(t=>t.amount),true,true);
  if(parts!==undefined&&sumInvoiceLineTotals(tenders.map(t=>t.amount),true)!==total)throw new CommandError("توزيع الدفعات لا يطابق إجمالي الفاتورة");
  if(Array.isArray(parts)&&header!==(due?"note":requested[0].method))throw new CommandError("وسيلة الدفع لا تطابق التوزيع");
  const suppliedCash=body.cashAmount??body.paidAmount;
  if(suppliedCash!=null&&suppliedCash!==""&&positive(suppliedCash,"المبلغ المدفوع",true)!==paid)
    throw new CommandError("الدفع الجزئي داخل الفاتورة غير مدعوم دون توزيع المبالغ على وسائل الدفع والدين.",409);
  return {tenders,paid,due};
}
async function postTenders(db:Db,session:ClientSession,doc:Input,kind:"sale"|"purchase",tenders:Tender[]){
  for(const {method,amount} of tenders)if(method!=="note")
    await financialMovement(db,session,{...doc,paymentMethod:method},kind==="sale"?"in":"out",amount,kind);
}

async function reverseInvoicePayment(db: Db, session: ClientSession, document: Record<string, unknown>, kind: "sale" | "purchase") {
  const amount = Number(document.cashAmount ?? document.paidTotal ?? 0);
  if (!amount) return;
  if(Array.isArray(document.tenders)){
    const active=await db.collection("financialMovements").find({documentId:document.id,type:kind,status:{$ne:"reversed"},isReversal:{$ne:true}},{session}).toArray();
    const expected=(document.tenders as Tender[]).filter(t=>t.method!=="note");
    if(expected.length!==active.length||expected.some(t=>!active.some(m=>m.paymentMethod===t.method&&m.amount===t.amount&&m.direction===(kind==="sale"?"in":"out")))||
      sumInvoiceLineTotals(expected.map(t=>t.amount),true,true)!==amount)throw new CommandError("حركات الدفع لا تطابق الفاتورة",409);
    for(const row of active)await reverseFinancialMovement(db,session,row,"عكس دفعة فاتورة");
    return;
  }
  const movement = await findActiveFinancialMovement(db, session, { documentId: document.id, type: kind });
  if (!movement) throw new CommandError("تعذر العثور على حركة الدفع الأصلية للفاتورة", 409);
  await reverseFinancialMovement(db, session, movement, "عكس دفعة فاتورة");
}
async function recomputePurchaseCosts(db: Db, session: ClientSession, productIds: string[]) {
  for (const productId of new Set(productIds)) {
    const product = await db.collection("products").findOne({ id: productId }, { session });
    if (product) await currentProductCost(db, session, product);
  }
}
async function accountOpeningBasis(db: Db, session: ClientSession, account: Record<string, unknown>) {
  const stored=Number(account.openingBalance);
  if(Number.isFinite(stored))return stored;
  const history=await db.collection("financialMovements").find({paymentMethod:{$in:[account.id,account.code]},type:{$in:["opening-balance","opening-balance-correction"]},status:{$ne:"reversed"},isReversal:{$ne:true}},{session}).toArray();
  return history.reduce((sum,movement)=>sum+(Number.isFinite(Number(movement.delta))?Number(movement.delta):(movement.direction==="out"?-Number(movement.amount??0):Number(movement.amount??0))),0);
}
async function latestOpeningCorrection(db: Db, session: ClientSession, account: Record<string, unknown>) {
  const rows=await db.collection("financialMovements").find({paymentMethod:{$in:[account.id,account.code]},type:"opening-balance-correction",status:{$ne:"reversed"},isReversal:{$ne:true}},{session}).toArray();
  return selectLatestOpeningCorrection(rows,await accountOpeningBasis(db,session,account));
}
async function postOpeningCorrection(db: Db, session: ClientSession, account: Record<string, unknown>, newOpening: number, reason: string, dates: Record<string, unknown>, replacesMovementId?: string, revision=0) {
  const currentBalance=Number(account.balance??0),oldOpening=await accountOpeningBasis(db,session,account);
  if(!Number.isFinite(currentBalance)||!Number.isFinite(oldOpening))throw new CommandError("بيانات رصيد الحساب غير صالحة",409);
  const delta=newOpening-oldOpening;
  if(delta===0)throw new CommandError("رصيد البداية الجديد يطابق الرصيد الحالي.");
  const newCurrentBalance=currentBalance+delta,movementId=id("fin"),reference=`OPEN-COR-${Date.now()}-${crypto.randomUUID().slice(0,6)}`;
  const history=await db.collection("financialMovements").find({paymentMethod:{$in:[account.id,account.code]},type:"opening-balance-correction",isReversal:{$ne:true}},{session}).toArray();
  const openingCorrectionSequence=nextOpeningCorrectionSequence(history);
  const updated=await db.collection("paymentAccounts").updateOne({id:account.id,balance:currentBalance},{$set:{openingBalance:newOpening,balance:newCurrentBalance,updatedAt:new Date()}},{session});
  if(!updated.matchedCount)throw new CommandError("تغير الرصيد أثناء العملية، أعد المحاولة",409);
  await db.collection("financialMovements").insertOne({id:movementId,paymentMethod:account.id,paymentCode:account.code,direction:delta>=0?"in":"out",amount:Math.abs(delta),delta,openingBalanceBefore:oldOpening,openingBalanceAfter:newOpening,balanceBefore:currentBalance,balanceAfter:newCurrentBalance,reason,note:reason,type:"opening-balance-correction",openingCorrectionSequence,...dates,documentId:movementId,documentNumber:reference,partyId:null,partyName:null,transferId:null,status:"posted",revision,replacesMovementId:replacesMovementId??null},{session});
  return movementId;
}
async function requireLatestOpeningCorrection(db: Db, session: ClientSession, movementId: string) {
  const original=await findActiveFinancialMovement(db,session,{id:movementId,type:"opening-balance-correction"});
  if(!original)throw new CommandError("تصحيح رصيد البداية غير موجود أو ملغى",404);
  const account=await paymentAccount(db,session,original.paymentMethod,false),latest=await latestOpeningCorrection(db,session,account);
  if(!latest||String(latest.id)!==String(original.id))throw new CommandError("يمكن تعديل أو إلغاء آخر تصحيح رصيد بداية فقط",409);
  const before=Number(original.openingBalanceBefore),after=Number(original.openingBalanceAfter),currentOpening=await accountOpeningBasis(db,session,account);
  if(!Number.isFinite(before)||!Number.isFinite(after)||currentOpening!==after)throw new CommandError("تسلسل تصحيحات رصيد البداية لا يسمح بهذه العملية",409);
  return {original,account,before,after};
}
async function propagateWarehouseName(db: Db, session: ClientSession, warehouseId: string, previousName: string, currentName: string) {
  if (!currentName || currentName === previousName) return;
  const documents = await db.collection("documents").find({ $or: [{ warehouseId }, { destinationWarehouseId: warehouseId }] }, { session }).toArray();
  for (const document of documents) {
    const update: Record<string, unknown> = {};
    if (String(document.warehouseId ?? "") === warehouseId) {
      if (!document.warehouseNameOriginal && document.warehouseName) update.warehouseNameOriginal = document.warehouseName;
      update.warehouseName = currentName;
    }
    if (String(document.destinationWarehouseId ?? "") === warehouseId) {
      if (!document.destinationWarehouseNameOriginal && document.destinationWarehouseName) update.destinationWarehouseNameOriginal = document.destinationWarehouseName;
      update.destinationWarehouseName = currentName;
    }
    if (Object.keys(update).length) await db.collection("documents").updateOne({ _id: document._id }, { $set: update }, { session });
  }
  const movements = await db.collection("stockMovements").find({ warehouseId }, { session }).toArray();
  for (const movement of movements) {
    const update: Record<string, unknown> = { warehouseName: currentName };
    if (!movement.warehouseNameOriginal && movement.warehouseName) update.warehouseNameOriginal = movement.warehouseName;
    await db.collection("stockMovements").updateOne({ _id: movement._id }, { $set: update }, { session });
  }
}
async function refs(db: Db, session: ClientSession, body: Input, requireParty = false) {
  const warehouseId = text(body.warehouseId), partyId = text(body.partyId);
  const [warehouse, party] = await Promise.all([
    warehouseId ? warehouses(db).findOne({ _id: warehouseId, isArchived: { $ne: true } }, { session }) : null,
    partyId ? db.collection("parties").findOne({ id: partyId, isArchived: { $ne: true } }, { session }) : null,
  ]);
  if (!warehouse) throw new CommandError("المخزن غير موجود", 404);
  if (requireParty && !party) throw new CommandError("الطرف غير موجود", 404);
  return { warehouse, party, warehouseId, partyId };
}
async function products(db: Db, session: ClientSession, input: Line[]) {
  const found = await db.collection("products").find({ id: { $in: input.map(x => x.productId) }, isArchived: { $ne: true } }, { session }).toArray();
  if (found.length !== input.length) throw new CommandError("أحد المنتجات غير موجود", 404);
  return new Map(found.map(p => [p.id as string, p]));
}
async function productsForUpdate(db: Db, session: ClientSession, input: Line[], originalProductIds: ReadonlySet<string>) {
  const ids=input.map(line=>line.productId),found=await db.collection("products").find({id:{$in:ids}},{session}).toArray();
  if(found.length!==new Set(ids).size)throw new CommandError("أحد المنتجات غير موجود",404);
  for(const product of found)if(product.isArchived===true&&!originalProductIds.has(String(product.id)))throw new CommandError("لا يمكن إضافة منتج محذوف إلى فاتورة",409);
  return new Map(found.map(product=>[String(product.id),product]));
}
async function invoiceUpdateRefs(db:Db,session:ClientSession,body:Input,original:Record<string,unknown>,requireParty:boolean){
  const warehouseId=text(body.warehouseId),partyId=text(body.partyId),originalWarehouseId=String(original.warehouseId??""),originalPartyId=String(original.partyId??"");
  const warehouse=warehouseId?await warehouses(db).findOne({_id:warehouseId,...(warehouseId===originalWarehouseId?{}:{isArchived:{$ne:true}})},{session}):null;
  const party=partyId?await db.collection("parties").findOne({id:partyId,...(partyId===originalPartyId?{}:{isArchived:{$ne:true}})},{session}):null;
  if(!warehouse)throw new CommandError("المخزن غير موجود",404);
  if(requireParty&&!party)throw new CommandError("الطرف غير موجود",404);
  if(partyId&&partyId!==originalPartyId&&!party)throw new CommandError("الطرف غير موجود",404);
  return {warehouse,party,warehouseId,partyId};
}
async function changeStock(db: Db, session: ClientSession, product: Record<string, unknown>, warehouse: Record<string, unknown>, delta: number, document: Record<string, unknown>, type: string) {
  const warehouseId = String(warehouse._id), productId = String(product.id);
  const { before, after, delta: quantityDelta, stockPath, stockMatch } = planStockChange(product, warehouseId, delta, document, product.perfumeStockUnit === "ml" ? roundMl : undefined);
  if (after < 0) throw new CommandError(`المخزون غير كافٍ للمنتج ${product.name}`);

  const result = await db.collection("products").updateOne({ id: productId, ...stockMatch }, { $set: { [stockPath]: after } }, { session });
  if (!result.matchedCount) throw new CommandError("تغير المخزون أثناء العملية، أعد المحاولة", 409);
  const currentStocks = (product.stocks ??= {}) as Record<string, number>;
  currentStocks[warehouseId] = after;
  if (after !== 0 && warehouse.isArchived === true) {
    await warehouses(db).updateOne({ _id: warehouseId, isArchived: true }, { $set: { isArchived: false, archivedAt: null, updatedAt: new Date() } }, { session });
    warehouse.isArchived = false;
  }
  await db.collection("stockMovements").insertOne({ id: id("mov"), documentId: document.id, documentNumber: document.number, warehouseId, warehouseName: warehouse.name, productId, productName: product.name, type, quantityDelta, balanceBefore: before, balanceAfter: after, quantityUnit:product.perfumeStockUnit==="ml"?"ml":"piece", occurredAt: document.occurredAt, documentRevision: Number(document.revision ?? 0),
    ...(document.invoiceDateVersion === 1 && typeof document.dayCutoff === "string"
      ? operationCreateDates(undefined, new Date(String(document.occurredAt)), document.dayCutoff)
      : datedOperationFields(document)) }, { session });
  return { before, after };
}

function openingCorrectionProductId(document: Record<string, unknown>) {
  const documentLines = Array.isArray(document.lines) ? document.lines as Record<string, unknown>[] : [];
  return text(documentLines[0]?.productId);
}
function finiteOpeningAudit(value: unknown) {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}
function isOpeningCorrectionRecord(document: Record<string, unknown> | null | undefined) {
  if (!document || text(document.kind) !== "adjustment") return false;
  const number = text(document.number), title = text(document.title);
  return document.openingCorrection === true
    || number.startsWith("OPEN-COR")
    || title === "تصحيح رصيد البداية"
    || title === "إضافة رصيد افتتاحي"
    || (Object.prototype.hasOwnProperty.call(document, "openingStockBefore") && Object.prototype.hasOwnProperty.call(document, "openingStockAfter"));
}
function isInitialOpeningRecord(document: Record<string, unknown> | null | undefined) {
  if (!document || text(document.kind) !== "adjustment" || isOpeningCorrectionRecord(document)) return false;
  const number = text(document.number), title = text(document.title);
  return title === "رصيد بداية"
    || (/^OPEN(?:-|$)/.test(number) && !number.startsWith("OPEN-COR"))
    || (Object.prototype.hasOwnProperty.call(document, "openingStockAfter") && !Object.prototype.hasOwnProperty.call(document, "openingStockBefore"));
}
function isOpeningCorrectionMovementType(type: unknown) {
  const current = text(type);
  return current === "opening" || current.startsWith("opening-correction");
}
async function requireLatestProductOpeningCorrection(db: Db, session: ClientSession, documentId: string) {
  const original = await db.collection("documents").findOne({ id: documentId, kind: "adjustment", status: "posted" }, { session });
  if (!original || !isOpeningCorrectionRecord(original)) throw new CommandError("تصحيح رصيد البداية غير موجود أو ملغى", 404);
  const productId = openingCorrectionProductId(original);
  if (!productId) throw new CommandError("تصحيح رصيد البداية لا يحتوي منتجًا صالحًا", 409);
  const product = await db.collection("products").findOne({ id: productId }, { session });
  if (!product) throw new CommandError("المنتج المرتبط بتصحيح رصيد البداية غير موجود", 409);
  const activeAdjustments = await db.collection("documents").find({ kind: "adjustment", status: "posted" }, { session }).sort({ occurredAt: -1, updatedAt: -1, id: -1 }).toArray();
  const latest = activeAdjustments.find(document => isOpeningCorrectionRecord(document) && openingCorrectionProductId(document) === productId);
  if (!latest || String(latest.id) !== String(original.id)) throw new CommandError("يمكن تعديل أو إلغاء آخر تصحيح رصيد بداية للمنتج فقط", 409);
  const state = await deriveOpeningStockState(db, session, product);
  const movements = await db.collection("stockMovements").find({ documentId }, { session }).toArray();
  const netOpeningDelta = movements
    .filter(movement => isOpeningCorrectionMovementType(movement.type))
    .reduce((sum, movement) => sum + Number(movement.quantityDelta ?? 0), 0);
  const explicitAfter = finiteOpeningAudit(original.openingStockAfter);
  const after = explicitAfter ?? state.total;
  const explicitBefore = finiteOpeningAudit(original.openingStockBefore);
  const before = explicitBefore ?? after - netOpeningDelta;
  const productOpening = finiteOpeningAudit(product.openingStock);
  if (!Number.isFinite(before) || !Number.isFinite(after) || Math.abs(state.total - after) > 1e-9 || (productOpening !== null && Math.abs(productOpening - after) > 1e-9)) throw new CommandError("تسلسل تصحيحات رصيد البداية لا يسمح بهذه العملية", 409);
  const line = (Array.isArray(original.lines) ? original.lines as Record<string, unknown>[] : []).find(item => text(item.productId) === productId);
  const afterCost = finiteOpeningAudit(original.openingCostAfter) ?? state.cost ?? finiteOpeningAudit(line?.unitPrice);
  const beforeCost = finiteOpeningAudit(original.openingCostBefore) ?? afterCost;
  return { original, product, productId, state, before, after, beforeCost, afterCost, legacy: original.openingCorrection !== true };
}
async function applyProductOpeningTarget(
  db: Db,
  session: ClientSession,
  context: Awaited<ReturnType<typeof requireLatestProductOpeningCorrection>>,
  desiredTotal: number,
  desiredCost: number | null,
  targetWarehouseId: string | null,
  relocateOpeningStock: boolean,
  movementType: "opening-correction-edit" | "opening-correction-void",
  revision: number,
) {
  let plan;
  try { plan = planOpeningStockCorrection(context.state, desiredTotal, targetWarehouseId, relocateOpeningStock); }
  catch (error) { throw new CommandError(error instanceof Error ? error.message : "رصيد البداية غير صالح", 409); }
  const audit = { ...context.original, revision, occurredAt: new Date().toISOString() };
  let targetWarehouse: WarehouseDoc | null = targetWarehouseId ? await warehouses(db).findOne({ _id: targetWarehouseId }, { session }) ?? null : null;
  for (const item of plan.deltas) {
    const warehouse = await warehouses(db).findOne({ _id: item.warehouseId, ...(item.delta > 0 ? { isArchived: { $ne: true } } : {}) }, { session });
    if (!warehouse) throw new CommandError(item.delta > 0 ? "مخزن رصيد البداية غير متاح" : "تعذر تحديد مخزن رصيد البداية", 409);
    try { await changeStock(db, session, context.product, warehouse, item.delta, audit, movementType); }
    catch (error) { if (error instanceof CommandError && /المخزون غير كاف/.test(error.message)) throw new CommandError("تعذر تعديل تصحيح رصيد البداية لأن جزءًا من المخزون الناتج عنه تم التصرف فيه.", 409); throw error; }
    if (String(warehouse._id) === targetWarehouseId) targetWarehouse = warehouse;
  }
  const openingWarehouseId = desiredTotal > context.state.consumed
    ? (targetWarehouse?._id ?? targetWarehouseId ?? context.state.warehouseId)
    : (context.state.warehouseId ?? targetWarehouse?._id ?? targetWarehouseId ?? null);
  await db.collection("products").updateOne(
    { id: context.productId },
    { $set: { openingStock: desiredTotal, openingCost: desiredCost, openingWarehouseId, updatedAt: new Date() } },
    { session },
  );
  context.product.openingStock = desiredTotal;
  context.product.openingCost = desiredCost;
  context.product.openingWarehouseId = openingWarehouseId;
  await recomputePurchaseCosts(db, session, [context.productId]);
  return { plan, targetWarehouse, openingWarehouseId };
}
async function currentOpeningCorrectionLines(db: Db, session: ClientSession, documentId: string, productId: string, productName: string, openingCost: number | null) {
  const movements = await db.collection("stockMovements").find({ documentId }, { session }).toArray();
  const grouped = new Map<string, { warehouseName: string; quantity: number }>();
  for (const movement of movements) {
    if (!isOpeningCorrectionMovementType(movement.type)) continue;
    const warehouseId = String(movement.warehouseId ?? "");
    if (!warehouseId) continue;
    const current = grouped.get(warehouseId) ?? { warehouseName: String(movement.warehouseName ?? warehouseId), quantity: 0 };
    current.quantity += Number(movement.quantityDelta ?? 0);
    grouped.set(warehouseId, current);
  }
  const lines = [...grouped.entries()].filter(([, value]) => Math.abs(value.quantity) > 1e-9).map(([warehouseId, value]) => ({
    id: id("line"), productId, description: `${productName} — ${value.warehouseName}`, quantity: value.quantity, unitPrice: openingCost ?? 0, lineTotal: 0, warehouseId,
  }));
  return lines.length ? lines : [{ id: id("line"), productId, description: `${productName} — تصحيح تكلفة رصيد البداية`, quantity: 0, unitPrice: openingCost ?? 0, lineTotal: 0 }];
}

async function openingStockBlockingOperations(
  db: Db,
  session: ClientSession,
  productId: string,
  sourceDocumentId: string,
) {
  const productMovements = await db.collection("stockMovements").find({ productId }, { session }).toArray();
  let firstCorrectionMovement = -1;
  for (let index = 0; index < productMovements.length; index++) {
    const movement = productMovements[index];
    if (String(movement.documentId ?? "") === sourceDocumentId && isOpeningCorrectionMovementType(movement.type)) {
      firstCorrectionMovement = index;
      break;
    }
  }
  const subsequent = firstCorrectionMovement >= 0 ? productMovements.slice(firstCorrectionMovement + 1) : [];
  const grouped = new Map<string, {
    documentId: string;
    documentNumber: string;
    occurredAt: string;
    movementTypes: Set<string>;
    effects: Map<string, { warehouseName: string; quantityDelta: number }>;
  }>();
  for (const movement of subsequent) {
    const documentId = String(movement.documentId ?? "");
    if (!documentId || documentId === sourceDocumentId) continue;
    const warehouseId = String(movement.warehouseId ?? "");
    const quantityDelta = Number(movement.quantityDelta ?? 0);
    if (!warehouseId || !Number.isFinite(quantityDelta) || quantityDelta === 0) continue;
    const current = grouped.get(documentId) ?? {
      documentId,
      documentNumber: String(movement.documentNumber ?? ""),
      occurredAt: String(movement.occurredAt ?? ""),
      movementTypes: new Set<string>(),
      effects: new Map<string, { warehouseName: string; quantityDelta: number }>(),
    };
    current.documentNumber ||= String(movement.documentNumber ?? "");
    current.occurredAt = String(movement.occurredAt ?? current.occurredAt);
    current.movementTypes.add(String(movement.type ?? ""));
    const effect = current.effects.get(warehouseId) ?? { warehouseName: String(movement.warehouseName ?? warehouseId), quantityDelta: 0 };
    effect.quantityDelta += quantityDelta;
    current.effects.set(warehouseId, effect);
    grouped.set(documentId, current);
  }
  const relevant = [...grouped.values()].filter(item => [...item.effects.values()].some(effect => effect.quantityDelta < -1e-9));
  if (!relevant.length) return [];
  const documents = await db.collection("documents").find({ id: { $in: relevant.map(item => item.documentId) } }, { session }).toArray();
  const documentMap = new Map(documents.map(document => [String(document.id), document]));
  return relevant.map(item => {
    const document = documentMap.get(item.documentId);
    return {
      documentId: item.documentId,
      documentReference: String(document?.number ?? item.documentNumber),
      documentNumber: displayStockMovementDocumentNumber({documentNumber:document?.number??item.documentNumber},document),
      kind: String(document?.kind ?? ""),
      title: String(document?.title ?? ""),
      status: String(document?.status ?? ""),
      occurredAt: String(document?.updatedAt ?? item.occurredAt ?? document?.occurredAt ?? ""),
      movementTypes: [...item.movementTypes].filter(Boolean),
      warehouses: [...item.effects.entries()]
        .map(([warehouseId, effect]) => ({ warehouseId, warehouseName: effect.warehouseName, quantityDelta: effect.quantityDelta }))
        .filter(effect => Math.abs(effect.quantityDelta) > 1e-9),
    };
  });
}


async function requireInitialOpeningDocument(db: Db, session: ClientSession, documentId: string) {
  const original = await db.collection("documents").findOne({ id: documentId, kind: "adjustment", status: "posted" }, { session });
  if (!original || !isInitialOpeningRecord(original)) throw new CommandError("سجل رصيد البداية غير موجود أو ملغى", 404);
  const productId = openingCorrectionProductId(original);
  if (!productId) throw new CommandError("سجل رصيد البداية لا يحتوي منتجًا صالحًا", 409);
  const product = await db.collection("products").findOne({ id: productId }, { session });
  if (!product) throw new CommandError("المنتج المرتبط برصيد البداية غير موجود", 409);
  const activeAdjustments = await db.collection("documents").find({ kind: "adjustment", status: "posted" }, { session }).sort({ occurredAt: -1, updatedAt: -1, id: -1 }).toArray();
  const activeCorrection = activeAdjustments.find(document => isOpeningCorrectionRecord(document) && openingCorrectionProductId(document) === productId);
  if (activeCorrection) throw new CommandError("احذف آخر تصحيح لرصيد البداية أولًا ثم أعد محاولة حذف رصيد البداية الأصلي.", 409, { code: "OPENING_INITIAL_HAS_CORRECTION", productId, correctionDocumentId: String(activeCorrection.id) });
  const state = await deriveOpeningStockState(db, session, product);
  return { original, product, productId, state };
}

async function nextSaleDayNumber(db: Db, session: ClientSession, businessDate: string) {
  const latest = await db.collection("documents").find({ kind: "sale", businessDate }, { session })
    .sort({ dailySequence: -1 }).limit(1).next();
  const next = Number(latest?.dailySequence ?? 0) + 1;
  if (!Number.isSafeInteger(next) || next < 1) throw new CommandError("تعذر ترقيم مبيعات هذا اليوم", 409);
  return next;
}

export async function execute(db: Db, session: ClientSession, body: Input, review?: ReturnType<typeof consumeInvoiceReview>) {
  const dayCutoff = await getDayCutoff(db);
  const type = text(body.type);
  const transferNote = type === "transfer.update" ? invoiceNoteFields(body) : {};
  const lifecycle = await executeLifecycleCommand(db, session, body);
  if (lifecycle.handled) {
    if (type === "transfer.update" && Object.hasOwn(transferNote, "note")) {
      await db.collection("documents").updateOne({ id: text(body.documentId), kind: "transfer", status: "posted" }, { $set: transferNote }, { session });
    }
    return lifecycle.result;
  }
  if (type === "opening-stock-initial.void") {
    const documentId = text(body.documentId), context = await requireInitialOpeningDocument(db, session, documentId);
    const state = context.state;
    if (state.total <= 0) throw new CommandError("رصيد البداية ملغى بالفعل", 409);
    let plan;
    try { plan = planOpeningStockCorrection(state, 0, state.warehouseId, false); }
    catch (error) {
      const blockers = await openingStockBlockingOperations(db, session, context.productId, documentId);
      throw new CommandError(
        error instanceof Error ? error.message : "لا يمكن حذف رصيد البداية لأن جزءًا من الكمية تم التصرف فيه.",
        409,
        {
          code: "OPENING_STOCK_BLOCKED",
          productId: context.productId,
          productName: String(context.product.name ?? ""),
          consumedOpening: state.consumed,
          restoredOpening: 0,
          deficits: [],
          blockers,
        },
      );
    }
    const audit = { ...context.original, revision: Number(context.original.revision ?? 0) + 1, occurredAt: new Date().toISOString() };
    for (const item of plan.deltas) {
      if (!item.delta) continue;
      const warehouse = await warehouses(db).findOne({ _id: item.warehouseId }, { session });
      if (!warehouse) throw new CommandError("تعذر تحديد مخزن رصيد البداية", 409);
      try { await changeStock(db, session, context.product, warehouse, item.delta, audit, "opening-void"); }
      catch (error) {
        if (error instanceof CommandError && /المخزون غير كاف/.test(error.message)) {
          const blockers = await openingStockBlockingOperations(db, session, context.productId, documentId);
          throw new CommandError("لا يمكن حذف رصيد البداية لأن جزءًا من الكمية تم التصرف فيه.", 409, {
            code: "OPENING_STOCK_BLOCKED",
            productId: context.productId,
            productName: String(context.product.name ?? ""),
            consumedOpening: state.consumed,
            restoredOpening: 0,
            deficits: [{ warehouseId: item.warehouseId, required: Math.abs(item.delta), available: Number((context.product.stocks as Record<string, number> | undefined)?.[item.warehouseId] ?? 0), missing: Math.max(0, Math.abs(item.delta) - Number((context.product.stocks as Record<string, number> | undefined)?.[item.warehouseId] ?? 0)) }],
            blockers,
          });
        }
        throw error;
      }
    }
    await db.collection("products").updateOne(
      { id: context.productId },
      { $set: { openingStock: 0, openingCost: null, openingWarehouseId: null, updatedAt: new Date() } },
      { session },
    );
    context.product.openingStock = 0;
    context.product.openingCost = null;
    context.product.openingWarehouseId = null;
    await recomputePurchaseCosts(db, session, [context.productId]);
    const now = new Date();
    await db.collection("documents").updateOne(
      { id: documentId, status: "posted" },
      { $set: { status: "voided", voidedAt: now, updatedAt: now, revision: Number(context.original.revision ?? 0) + 1, openingStockAfter: Number(context.original.openingStockAfter ?? state.total), openingCostAfter: context.original.openingCostAfter ?? state.cost ?? null } },
      { session },
    );
    return documentId;
  }
  if (type === "product.delete") {
    const productId = text(body.id), product = await db.collection("products").findOne({ id: productId }, { session });
    if (!product) throw new CommandError("المنتج غير موجود", 404);
    await db.collection("products").updateOne({ id: productId }, { $set: { isArchived: true, archivedAt: new Date() } }, { session });
    return productId;
  }
  if (type === "product.restore") {
    const productId=text(body.id),result=await db.collection("products").updateOne({id:productId,isArchived:true},{$set:{isArchived:false,archivedAt:null}},{session});
    if(!result.matchedCount)throw new CommandError("المنتج المحذوف غير موجود",404);return productId;
  }
  if (type === "opening-stock-correction.update") {
    const documentId = text(body.documentId), context = await requireLatestProductOpeningCorrection(db, session, documentId);
    const dates = operationEditDates(body.businessDate, context.original);
    const desiredTotal = num(body.newOpeningStock ?? body.openingStock);
    if (!Number.isInteger(desiredTotal) || desiredTotal < 0) throw new CommandError("رصيد البداية غير صالح");
    const desiredCost = desiredTotal > 0 ? (body.openingCost === "" || body.openingCost == null ? context.state.cost : optionalNumber(body.openingCost, "تكلفة رصيد البداية")) : null;
    if (desiredTotal > 0 && (!desiredCost || desiredCost <= 0)) throw new CommandError("تكلفة رصيد البداية مطلوبة");
    const targetWarehouseId = text(body.openingWarehouseId) || context.state.warehouseId;
    const relocateOpeningStock = body.relocateOpeningStock === true;
    let preview;
    try { preview = planOpeningStockCorrection(context.state, desiredTotal, targetWarehouseId, relocateOpeningStock); }
    catch (error) {
      const message = error instanceof Error ? error.message : "رصيد البداية غير صالح";
      if (desiredTotal < context.state.consumed || /تم التصرف/.test(message)) {
        const blockers = await openingStockBlockingOperations(db, session, context.productId, documentId);
        throw new CommandError(message, 409, {
          code: "OPENING_CORRECTION_BLOCKED",
          productId: context.productId,
          productName: String(context.product.name ?? ""),
          consumedOpening: context.state.consumed,
          restoredOpening: desiredTotal,
          deficits: [],
          blockers,
        });
      }
      throw new CommandError(message, 409);
    }
    const costChanged = Number(context.state.cost ?? 0) !== Number(desiredCost ?? 0);
    const warehouseChanged = relocateOpeningStock && targetWarehouseId !== context.state.warehouseId;
    const revision = Number(context.original.revision ?? 0) + 1;
    if (!preview.deltas.length && !costChanged && !warehouseChanged) {
      if (!dates.businessDate) throw new CommandError("لا توجد تغييرات على تصحيح رصيد البداية");
      await db.collection("documents").updateOne({ id: documentId, status: "posted" }, { $set: { ...dates, revision } }, { session });
      return documentId;
    }
    const applied = await applyProductOpeningTarget(db, session, context, desiredTotal, desiredCost, targetWarehouseId, relocateOpeningStock, "opening-correction-edit", revision);
    const revisedLines = await currentOpeningCorrectionLines(db, session, documentId, context.productId, String(context.product.name ?? context.productId), desiredCost);
    await db.collection("documents").updateOne(
      { id: documentId, status: "posted" },
      { $set: { openingCorrection: true, title: "تصحيح رصيد البداية", openingStockBefore: context.before, openingStockAfter: desiredTotal, openingCostBefore: context.beforeCost, openingCostAfter: desiredCost, destinationWarehouseId: applied.targetWarehouse?._id ?? targetWarehouseId ?? null, destinationWarehouseName: applied.targetWarehouse?.name ?? null, lines: revisedLines, updatedAt: new Date(), ...dates, revision } },
      { session },
    );
    return documentId;
  }
  if (type === "opening-stock-correction.void") {
    const documentId = text(body.documentId), context = await requireLatestProductOpeningCorrection(db, session, documentId);
    const desiredTotal = context.before, desiredCost = desiredTotal > 0 ? context.beforeCost : null;
    if (desiredTotal > 0 && (!desiredCost || desiredCost <= 0)) throw new CommandError("تعذر استعادة تكلفة رصيد البداية السابقة", 409);
    const revision = Number(context.original.revision ?? 0) + 1, audit = { ...context.original, revision, occurredAt: new Date().toISOString() };
    const movements = await db.collection("stockMovements").find({ documentId }, { session }).toArray();
    const netByWarehouse = new Map<string, number>();
    for (const movement of movements) {
      if (!isOpeningCorrectionMovementType(movement.type)) continue;
      const warehouseId = String(movement.warehouseId ?? "");
      if (!warehouseId) continue;
      netByWarehouse.set(warehouseId, Number(netByWarehouse.get(warehouseId) ?? 0) + Number(movement.quantityDelta ?? 0));
    }
    const deficits = [...netByWarehouse.entries()]
      .filter(([, net]) => net > 1e-9)
      .map(([warehouseId, required]) => {
        const available = Number((context.product.stocks as Record<string, number> | undefined)?.[warehouseId] ?? 0);
        return { warehouseId, required, available, missing: Math.max(0, required - available) };
      })
      .filter(item => item.missing > 1e-9);
    const consumedBeyondOriginalOpening = context.state.consumed > desiredTotal + 1e-9;
    if (consumedBeyondOriginalOpening || deficits.length) {
      const blockers = await openingStockBlockingOperations(db, session, context.productId, documentId);
      throw new CommandError(
        "لا يمكن حذف تصحيح رصيد البداية لأن جزءًا من المخزون الناتج عنه تم التصرف فيه.",
        409,
        {
          code: "OPENING_CORRECTION_BLOCKED",
          productId: context.productId,
          productName: String(context.product.name ?? ""),
          consumedOpening: context.state.consumed,
          restoredOpening: desiredTotal,
          deficits,
          blockers,
        },
      );
    }
    for (const [warehouseId, net] of netByWarehouse) {
      if (Math.abs(net) < 1e-9) continue;
      const warehouse = await warehouses(db).findOne({ _id: warehouseId }, { session });
      if (!warehouse) throw new CommandError("تعذر تحديد مخزن رصيد البداية السابق", 409);
      await changeStock(db, session, context.product, warehouse, -net, audit, "opening-correction-void");
    }
    const restoredWarehouseId = text(context.original.warehouseId) || context.state.warehouseId || null;
    await db.collection("products").updateOne({ id: context.productId }, { $set: { openingStock: desiredTotal, openingCost: desiredCost, openingWarehouseId: restoredWarehouseId, updatedAt: new Date() } }, { session });
    context.product.openingStock = desiredTotal;
    context.product.openingCost = desiredCost;
    context.product.openingWarehouseId = restoredWarehouseId;
    await recomputePurchaseCosts(db, session, [context.productId]);
    const now = new Date();
    await db.collection("documents").updateOne(
      { id: documentId, status: "posted" },
      { $set: { openingCorrection: true, title: "تصحيح رصيد البداية", openingStockBefore: context.before, openingStockAfter: context.after, openingCostBefore: context.beforeCost, openingCostAfter: context.afterCost, status: "voided", voidedAt: now, updatedAt: now, revision } },
      { session },
    );
    return documentId;
  }
  if (type === "party.create" || type === "trader.create") {
    const name = text(body.name), phone = text(body.phone), partyType = type === "trader.create" ? "trader" : text(body.partyType); if (!name) throw new CommandError("اسم الحساب مطلوب");
    if (type === "trader.create" ? Object.hasOwn(body, "partyType") && body.partyType !== "trader" : !["customer", "supplier"].includes(partyType)) throw new CommandError("نوع الحساب غير صالح");
    if (phone) { const existing = await db.collection("parties").findOne({ phone, partyType }, { session }); if (existing) throw new CommandError("رقم الهاتف مستخدم لحساب آخر من النوع نفسه", 409); }
    const party = { id: id("party"), name, phone, partyType, receivable: 0, payable: 0, net: 0, createdAt: new Date() };
    await db.collection("parties").insertOne(party, { session }); return party.id;
  }
  if (type === "party.update") {
    const partyId=text(body.id),party=await db.collection("parties").findOne({id:partyId,isArchived:{$ne:true}},{session});
    if(!party)throw new CommandError("الطرف غير موجود",404);
    const name=text(body.name),phone=text(body.phone),partyType=resolvePartyType(party);
    if(!name)throw new CommandError("اسم الحساب مطلوب");
    if(phone&&await db.collection("parties").findOne({phone,partyType,id:{$ne:partyId}},{session}))throw new CommandError("رقم الهاتف مستخدم لحساب آخر من النوع نفسه",409);
    await propagatePartyName(db,session,partyId,String(party.name??""),name);
    await db.collection("parties").updateOne({id:partyId},{$set:{name,phone,updatedAt:new Date()}},{session});
    return partyId;
  }
  if (type === "party.restore") {
    const partyId=text(body.id),party=await db.collection("parties").findOne({id:partyId,isArchived:true},{session});
    if(!party)throw new CommandError("الطرف المؤرشف غير موجود",404);
    await db.collection("parties").updateOne({id:partyId},{$set:{isArchived:false,archivedAt:null,updatedAt:new Date()}},{session});
    return partyId;
  }
  if (type === "party.delete") {
    const partyId=text(body.id),party=await db.collection("parties").findOne({id:partyId,isArchived:{$ne:true}},{session});
    if(!party)throw new CommandError("الطرف غير موجود",404);
    const rawReceivable=Number(party.receivable??0),rawPayable=Number(party.payable??0),receivable=Number.isFinite(rawReceivable)?Math.max(0,rawReceivable):0,payable=Number.isFinite(rawPayable)?Math.max(0,rawPayable):0;
    if(receivable>0||payable>0)throw new CommandError("لا يمكن حذف أو أرشفة الطرف ما دام لديه رصيد قائم. سوِّ الحساب أولاً.",409);
    const historicalReference=await db.collection("documents").findOne({partyId},{session})||await db.collection("financialMovements").findOne({partyId},{session});
    if(historicalReference){await db.collection("parties").updateOne({id:partyId},{$set:{isArchived:true,archivedAt:new Date(),updatedAt:new Date()}},{session});return {id:partyId,disposition:"archived"};}
    await db.collection("importMappings").deleteMany({targetEntityType:"parties",targetId:partyId},{session});
    await db.collection("parties").deleteOne({id:partyId},{session});
    return {id:partyId,disposition:"deleted"};
  }
  if (type === "warehouse.create") {
    const name = text(body.name); if (!name) throw new CommandError("اسم المخزن مطلوب"); const _id = id("wh");
    await warehouses(db).insertOne({ _id, name, isSalesDefault: false, createdAt: new Date() }, { session }); return _id;
  }
  if (type === "warehouse.update") { const name = text(body.name), warehouseId = text(body.id); if (!name) throw new CommandError("اسم المخزن مطلوب"); const warehouse=await warehouses(db).findOne({_id:warehouseId},{session});if(!warehouse)throw new CommandError("المخزن غير موجود",404);await propagateWarehouseName(db,session,warehouseId,String(warehouse.name??""),name);await warehouses(db).updateOne({_id:warehouseId},{$set:{name,updatedAt:new Date()}},{session});return warehouseId; }
  if (type === "warehouse.default") { const warehouseId = text(body.warehouseId); if (!await warehouses(db).findOne({ _id: warehouseId, isArchived: { $ne: true } }, { session })) throw new CommandError("المخزن غير موجود", 404); await warehouses(db).updateMany({}, { $set: { isSalesDefault: false } }, { session }); await warehouses(db).updateOne({ _id: warehouseId }, { $set: { isSalesDefault: true } }, { session }); return warehouseId; }
  if (type === "warehouse.delete") {
    const warehouseId=text(body.id), warehouse=await warehouses(db).findOne({_id:warehouseId},{session}); if(!warehouse)throw new CommandError("المخزن غير موجود",404);
    if(warehouse.isSalesDefault)throw new CommandError("عيّن مخزنًا آخر للبيع قبل حذف هذا المخزن",409);
    if(await db.collection("products").findOne({[`stocks.${warehouseId}`]:{$exists:true,$ne:0}},{session}))throw new CommandError("لا يمكن حذف مخزن يحتوي على مخزون",409);
    const referenced=await db.collection("documents").findOne({$or:[{warehouseId},{destinationWarehouseId:warehouseId}]},{session})||await db.collection("stockMovements").findOne({warehouseId},{session})||await db.collection("products").findOne({[`stocks.${warehouseId}`]:{$exists:true}},{session})||await db.collection("importMappings").findOne({targetEntityType:"warehouses",targetId:warehouseId},{session});
    if(referenced)await warehouses(db).updateOne({_id:warehouseId},{$set:{isArchived:true,archivedAt:new Date(),isSalesDefault:false}},{session});else await warehouses(db).deleteOne({_id:warehouseId},{session}); return warehouseId;
  }
  if (type === "product-category.create" || type === "product-category.update") {
    const { fragranceCategoryId } = await ensurePerfumeSystemCategories(db, session);
    const categoryId = text(body.id), name = text(body.name);
    if (type === "product-category.create" && (perfumeSystemCategoryKind(categoryId) || perfumeSystemCategoryKind(categoryId, fragranceCategoryId) || body.systemKind !== undefined)) throw new CommandError("فئات التقسيمات تلقائية؛ يمكنك تغيير اسم الفئة الموجودة فقط", 409);
    if (!name) throw new CommandError("اسم الفئة مطلوب");
    if (name.length > 80) throw new CommandError("اسم الفئة طويل جدًا");
    if (type === "product-category.update" && perfumeSystemCategoryKind(categoryId, fragranceCategoryId) && (await db.collection("productCategories").findOne({ id: categoryId }, { session }))?.name === name) return categoryId;
    const duplicate = await db.collection("productCategories").findOne({ name: { $regex: `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" }, ...(type === "product-category.update" ? { id: { $ne: categoryId } } : {}) }, { session });
    if (duplicate) throw new CommandError("هذه الفئة موجودة بالفعل", 409);
    if (type === "product-category.update") {
      const result = await db.collection("productCategories").updateOne({ id: categoryId }, { $set: { name, updatedAt: new Date() } }, { session });
      if (!result.matchedCount) throw new CommandError("الفئة غير موجودة", 404);
      return categoryId;
    }
    const category = { id: id("category"), name, createdAt: new Date() };
    await db.collection("productCategories").insertOne(category, { session });
    return category.id;
  }
  if (type === "product-category.delete") {
    const { fragranceCategoryId } = await ensurePerfumeSystemCategories(db, session);
    const categoryId = text(body.id), category = await db.collection("productCategories").findOne({ id: categoryId }, { session });
    assertPerfumeCategoryCanBeDeleted(categoryId, fragranceCategoryId);
    if (!category) throw new CommandError("الفئة غير موجودة", 404);
    await db.collection("products").updateMany({ categoryId }, { $set: { categoryId: fragranceCategoryId } }, { session });
    await db.collection("productCategories").deleteOne({ id: categoryId }, { session });
    await ensurePerfumeSystemCategories(db, session);
    return categoryId;
  }
  if (type === "product.create" || type === "product.update") {
    const name = text(body.name), barcode = text(body.barcode);
    if (!name) throw new CommandError("اسم المنتج مطلوب");
    const productId = text(body.id), categoryProduct = type === "product.update" ? await db.collection("products").findOne({ id: productId }, { session }) ?? null : null;
    if (type === "product.update" && !categoryProduct) throw new CommandError("المنتج غير موجود", 404);
    const categoryId = await resolvePerfumeProductCategory(db, session, categoryProduct, body.categoryId);
    if (barcode && await db.collection("products").findOne({ barcode, ...(type === "product.update" ? { id: { $ne: productId } } : {}) }, { session })) throw new CommandError("هذا الباركود مستخدم لمنتج آخر", 409);
    const note = text(body.note);
    if (note.length > 1000) throw new CommandError("ملاحظة المنتج طويلة جدًا");
    const pieceCost = optionalNumber(body.pieceCost, "سعر الشراء"), values = { ...packagingFields(body,pieceCost), name, barcode, expiryDate: optionalDate(body.expiryDate), note: note || null, categoryId: categoryId || null, pieceCost, piecePrice: optionalNumber(body.piecePrice, "سعر البيع"), wholesalePrice: optionalNumber(body.wholesalePrice, "سعر الجملة") };
    if (type === "product.create") {
      const openingStock = optionalNumber(body.openingStock, "رصيد البداية") ?? 0;
      if (!Number.isSafeInteger(openingStock)) throw new CommandError("رصيد البداية غير صالح");
      if(body.openingPieces!=null||body.openingCartons!=null){
        const singles=Number(body.openingPieces??0),boxes=Number(body.openingCartons??0),size=Number(body.packSize??0);
        if(!Number.isSafeInteger(singles)||!Number.isSafeInteger(boxes)||singles<0||boxes<0||(boxes&&size<2)||singles+boxes*size!==openingStock)
          throw new CommandError("رصيد البداية لا يساوي مجموع الكراتين والأفراد");
      }
      if (openingStock > 0 && (!pieceCost || pieceCost <= 0)) throw new CommandError("سعر الشراء للفرد مطلوب عند إدخال رصيد بداية");
      let warehouse = null;
      let openingWarehouseId: string | null = null;
      if (openingStock > 0) {
        openingWarehouseId = text(body.openingWarehouseId);
        if (!openingWarehouseId) throw new CommandError("مخزن رصيد البداية مطلوب");
        warehouse = await warehouses(db).findOne({ _id: openingWarehouseId, isArchived: { $ne: true } }, { session });
        if (!warehouse) throw new CommandError("مخزن رصيد البداية مطلوب");
      }
      const sku = await nextProductCode(db, session), now = new Date(), product = { id: id("product"), sku, ...values, openingStock, openingCost: openingStock > 0 ? pieceCost : null, openingWarehouseId, ...(openingStock > 0 ? { lastPurchaseCost: pieceCost, lastPurchaseAt: null, lastPurchaseCostSource: "opening" } : { lastPurchaseCost: null, lastPurchaseAt: null, lastPurchaseCostSource: null }), stocks: {}, createdAt: now };
      await db.collection("products").insertOne(product, { session });
      if (openingStock > 0 && warehouse) {
        const doc = { ...baseDocument("adjustment", "OPEN"), ...operationCreateDates(body.businessDate, now, dayCutoff), partyId: null, partyName: null, warehouseId: warehouse._id, warehouseName: warehouse.name, destinationWarehouseId: null, destinationWarehouseName: null, parentDocumentId: null, paymentMethod: null, title: "رصيد بداية", openingStockAfter: openingStock, openingCostAfter: pieceCost, total: 0, dueTotal: 0, paidTotal: 0, lines: [{ id: id("line"), productId: product.id, description: name, quantity: openingStock, unitPrice: pieceCost, lineTotal: 0 }] };
        await changeStock(db, session, product, warehouse, openingStock, doc, "opening");
        await db.collection("documents").insertOne(doc, { session });
      }
      return product.id;
    }
    const product=await db.collection("products").findOne({id:productId},{session}); if(!product)throw new CommandError("المنتج غير موجود",404);
    const replaceOpeningStock = body.replaceOpeningStock === true;
    if (!replaceOpeningStock) {
      if (Number(body.openingStock ?? 0) > 0 && Number(body.openingStock) !== Number(product.openingStock ?? 0)) throw new CommandError("تعديل رصيد البداية يحتاج طلب تصحيح صريح", 409);
      await db.collection("products").updateOne({id:productId},{$set:values},{session});
      return productId;
    }
    const state = await deriveOpeningStockState(db, session, product);
    const openingStock = optionalNumber(body.openingStock,"رصيد البداية") ?? 0;
    if (!state.hasNativeOpening && (state.hasStockHistory || Object.values(product.stocks ?? {}).some(quantity => Number(quantity) !== 0)) && openingStock > 0) throw new CommandError("لا يمكن إنشاء رصيد بداية رجعي بعد وجود حركات مخزون. استخدم تصحيح المخزون بدلًا من ذلك.", 409);
    if(!Number.isInteger(openingStock))throw new CommandError("رصيد البداية غير صالح");
    const requestedOpeningCost = optionalNumber(body.openingCost, "تكلفة رصيد البداية") ?? state.cost ?? pieceCost;
    if(openingStock>0&&(!requestedOpeningCost||requestedOpeningCost<=0))throw new CommandError("تكلفة رصيد البداية مطلوبة");
    const openingWarehouseId = text(body.openingWarehouseId) || state.warehouseId;
    let targetWarehouse: WarehouseDoc | null = null;
    if (openingWarehouseId) targetWarehouse = await warehouses(db).findOne({ _id: openingWarehouseId, isArchived: { $ne: true } }, { session }) ?? null;
    const relocateOpeningStock = body.relocateOpeningStock === true;
    let plan;
    try { plan = planOpeningStockCorrection(state, openingStock, targetWarehouse?._id ?? openingWarehouseId ?? null, relocateOpeningStock); }
    catch (error) { throw new CommandError(error instanceof Error ? error.message : "رصيد البداية غير صالح", 409); }
    const openingCost = openingStock > 0 ? requestedOpeningCost : null;
    const costChanged = Number(state.cost ?? 0) !== Number(openingCost ?? 0);
    const warehouseChanged = Boolean(relocateOpeningStock && openingStock > state.consumed && openingWarehouseId !== state.warehouseId);
    if (plan.deltas.length || costChanged || warehouseChanged || !Number.isFinite(Number(product.openingStock))) {
      const correction = { ...baseDocument("adjustment", "OPEN-COR"), ...operationCreateDates(body.businessDate, new Date(), dayCutoff), openingCorrection: true, openingStockBefore: state.total, openingStockAfter: openingStock, openingCostBefore: state.cost, openingCostAfter: openingCost, partyId: null, partyName: null, warehouseId: state.warehouseId, warehouseName: state.warehouseId ? (await warehouses(db).findOne({ _id: state.warehouseId }, { session }))?.name ?? null : null, destinationWarehouseId: targetWarehouse?._id ?? null, destinationWarehouseName: targetWarehouse?.name ?? null, parentDocumentId: null, paymentMethod: null, title: "تصحيح رصيد البداية", total: 0, dueTotal: 0, paidTotal: 0, lines: [] as Record<string, unknown>[] };
      for (const item of plan.deltas) {
        const warehouse = item.delta > 0 ? await warehouses(db).findOne({ _id: item.warehouseId, isArchived: { $ne: true } }, { session }) : await warehouses(db).findOne({ _id: item.warehouseId }, { session });
        if (!warehouse || String(warehouse._id) !== item.warehouseId) throw new CommandError(item.delta > 0 ? "مخزن رصيد البداية غير متاح" : "تعذر تحديد مخزن رصيد البداية", 409);
        try { await changeStock(db, session, product, warehouse, item.delta, correction, "opening-correction"); }
        catch (error) { if (error instanceof CommandError && /المخزون غير كاف/.test(error.message)) throw new CommandError("تعذر تصحيح رصيد البداية لأن الرصيد الحالي لا يطابق سجل الحركات. راجع حركة المنتج أولًا.", 409); throw error; }
        correction.lines.push({ id: id("line"), productId, description: `${name} — ${warehouse.name}`, quantity: item.delta, unitPrice: openingCost ?? state.cost ?? 0, lineTotal: 0 });
      }
      if (!correction.lines.length) correction.lines.push({ id: id("line"), productId, description: `${name} — تصحيح تكلفة رصيد البداية`, quantity: 0, unitPrice: openingCost ?? 0, lineTotal: 0 });
      await db.collection("documents").insertOne(correction,{session});
    }
    await db.collection("products").updateOne({id:productId},{$set:{...values,openingStock,openingCost,openingWarehouseId:openingStock>state.consumed?(targetWarehouse?._id??state.warehouseId):state.warehouseId??targetWarehouse?._id??null}},{session});
    await recomputePurchaseCosts(db,session,[productId]);
    return productId;
  }
  if (["sale.update", "purchase.update"].includes(type)) {
    const kind = type.startsWith("sale") ? "sale" : "purchase", isSale = kind === "sale", documentId = text(body.documentId);
    const original = await db.collection("documents").findOne({ id: documentId, kind, status: "posted" }, { session });
    if (!original) throw new CommandError("الفاتورة غير موجودة أو غير قابلة للتعديل", 404);
    if (original.legacyKey) throw new CommandError("الفواتير المرحلة متاحة للعرض فقط", 409);
    if (body.expectedRevision !== undefined && body.expectedRevision !== Number(original.revision ?? 0)) {
      throw new CommandError("تغيّرت الفاتورة منذ فتحها. أعد فتحها قبل التعديل.", 409);
    }
    const correction = invoiceDateCorrection(body.businessDate, original);
    if (correction) {
      if (body.expectedRevision === undefined) throw new CommandError("تغيّرت الفاتورة منذ فتحها. أعد فتحها قبل التعديل.", 409);
      assertInvoiceReview(review, correction.businessDate, invoiceEffectiveDay(original), new Date(), dayCutoff);
    }
    if (isSale && await db.collection("documents").findOne({ kind: "return", status: "posted", parentDocumentId: documentId }, { session })) throw new CommandError("لا يمكن تعديل هذه الفاتورة القديمة لوجود حركة تاريخية مرتبطة بها.", 409);
    const dateFields = correction ? {
      ...correction,
      ...(isSale && (original.businessDate !== correction.businessDate || !original.dailySequence)
        ? { dailySequence: await nextSaleDayNumber(db, session, correction.businessDate) } : {}),
    } : {};
    if (body.dateOnly === true) {
      // Correcting the day is not a return and re-sale. Keep every original
      // payment, product cost, stock movement and counterparty balance intact.
      if (!correction || Object.keys(body).some(key => !["type", "documentId", "dateOnly", "expectedRevision", "businessDate"].includes(key))) {
        throw new CommandError("طلب تصحيح تاريخ الفاتورة غير صالح");
      }
      await db.collection("documents").updateOne({ id: documentId, kind, status: "posted" }, {
        $set: { ...dateFields, updatedAt: new Date(), revision: Number(original.revision ?? 0) + 1 },
      }, { session });
      return documentId;
    }
    const input = lines(body), paymentMethod = text(body.paymentMethod);
    const updateBody={...body,warehouseId:isSale?original.warehouseId:body.warehouseId};
    const { warehouse, party, warehouseId, partyId } = await invoiceUpdateRefs(db, session, updateBody, original, paymentMethod === "note");
    const preserveOriginalPartyArchive=Boolean(party&&partyId===String(original.partyId??"")&&party.isArchived===true),originalPartyArchivedAt=party?.archivedAt;
    if (party && !supportsPartyRole(party, isSale ? "customer" : "supplier")) throw new CommandError(isSale ? "يجب اختيار عميل صالح" : "يجب اختيار مورد صالح");
    const oldLines = original.lines as Line[],oldProductIds=new Set(oldLines.map(line=>String(line.productId))),newProducts=await productsForUpdate(db,session,input,oldProductIds), oldByProduct = new Map(oldLines.map(line => [line.productId, line]));
    if (isSale && input.some(line => isProductExpired(newProducts.get(line.productId)!, original.invoiceDateVersion === 1 ? String(original.occurredAt).slice(0, 10) : String(original.businessDate ?? String(original.occurredAt).slice(0, 10))))) throw new CommandError("انتهت صلاحية هذا المنتج ولا يمكن بيعه.");
    const calculated = [] as Record<string, unknown>[];
    for (const line of input) {
      const product = newProducts.get(line.productId)!, old = oldByProduct.get(line.productId);
      const unitPrice = positive(isSale ? line.piecePrice : line.unitPrice, isSale ? "سعر الفرد" : "سعر الشراء");
      const suppliedTotal=Object.hasOwn(line,"lineTotal"),exact=suppliedTotal||old?.lineTotalMode==="exact";
      const proposedTotal=suppliedTotal?line.lineTotal:old?.lineTotalMode==="exact"&&Number(old.quantity)===line.quantity&&Number(old.unitPrice)===unitPrice?old.lineTotal:line.quantity*unitPrice;
      const lineTotal=resolveInvoiceLineTotal(line.quantity,unitPrice,proposedTotal,exact),amountMode=exact?{lineTotalMode:"exact" as const}:{};
      if (isSale) {
        const cost = old
          ? old.costAtSale ?? null
          : isOrdinaryStockCostProduct(product)
            ? await authoritativeCost(db, session, product, warehouseId)
            : await historicalCost(db, session, line.productId, String(original.occurredAt));
        calculated.push({ id: old?.id ?? id("line"), productId: line.productId, description: product.name, quantity: line.quantity, unitPrice, lineTotal, ...entryFields(line,product,old,isSale,unitPrice,lineTotal), ...amountMode, costAtSale: cost, grossProfit: cost == null ? null : lineTotal - line.quantity * Number(cost), ...(old?.saleCostRecovery ? { saleCostRecovery: old.saleCostRecovery } : {}) });
      } else calculated.push({ id: old?.id ?? id("line"), productId: line.productId, description: product.name, quantity: line.quantity, unitPrice, lineTotal, ...entryFields(line,product,old,isSale,unitPrice,lineTotal), ...amountMode });
    }
    const total = sumInvoiceLineTotals(calculated.map(line=>Number(line.lineTotal)),calculated.some(line=>line.lineTotalMode==="exact")), {paid:paidTotal,due:dueTotal,tenders}=await resolveTenders(db,session,body,total,original);
    if (dueTotal && !party) throw new CommandError(isSale ? "اختر عميلاً عند وجود مبلغ مستحق" : "اختر موردًا عند وجود مبلغ مستحق");
    const oldWarehouse = await warehouses(db).findOne({ _id: String(original.warehouseId) }, { session });
    if (!oldWarehouse) throw new CommandError("مخزن الفاتورة الأصلي غير موجود", 409);
    const allIds = [...new Set([...oldLines.map(line => line.productId), ...input.map(line => line.productId)])], allProducts = await db.collection("products").find({ id: { $in: allIds } }, { session }).toArray(), productMap = new Map(allProducts.map(product => [String(product.id), product]));
    if (productMap.size !== allIds.length) throw new CommandError("أحد منتجات الفاتورة لم يعد موجودًا", 409);
    const newByProduct = new Map(input.map(line => [line.productId, line.quantity]));
    if (!isSale && warehouseId !== String(original.warehouseId)) {
      for (const old of oldLines) try { await changeStock(db, session, productMap.get(old.productId)!, oldWarehouse, -old.quantity, { ...original, occurredAt: new Date().toISOString(), revision: Number(original.revision ?? 0) + 1 }, "purchase-edit-reversal"); } catch (error) { if (error instanceof CommandError && /المخزون غير كاف/.test(error.message)) throw new CommandError("لا يمكن تعديل الفاتورة لأن جزءًا من مخزونها تم التصرف فيه.", 409); throw error; }
      for (const line of input) await changeStock(db, session, productMap.get(line.productId)!, warehouse, line.quantity, { ...original, occurredAt: new Date().toISOString(), revision: Number(original.revision ?? 0) + 1 }, "purchase-edit");
    } else {
      const oldQuantity = new Map(oldLines.map(line => [line.productId, line.quantity]));
      for (const productId of allIds) {
        const delta = isSale ? (oldQuantity.get(productId) ?? 0) - (newByProduct.get(productId) ?? 0) : (newByProduct.get(productId) ?? 0) - (oldQuantity.get(productId) ?? 0);
        if (!delta) continue;
        try { await changeStock(db, session, productMap.get(productId)!, warehouse, delta, { ...original, occurredAt: new Date().toISOString(), revision: Number(original.revision ?? 0) + 1 }, `${kind}-edit`); } catch (error) { if (!isSale && error instanceof CommandError && /المخزون غير كاف/.test(error.message)) throw new CommandError("لا يمكن تعديل الفاتورة لأن جزءًا من مخزونها تم التصرف فيه.", 409); throw error; }
      }
    }
    if (Number(original.dueTotal) > 0) await changePartyDebt(db, session, original.partyId, kind, -Number(original.dueTotal), true);
    await reverseInvoicePayment(db, session, original, kind);
    const partyEffect = party ? (isSale ? dueTotal : -dueTotal) : 0;
    const snapshot = party ? await applyPartyNetDelta(db, session, partyId, partyEffect) : null;
    const revised = { ...dateFields, ...invoiceNoteFields(body), partyId: partyId || null, partyName: party?.name ?? (isSale ? "بيع مباشر" : "شراء مباشر"), warehouseId, warehouseName: warehouse.name, paymentMethod, ...(Array.isArray(body.tenders)||Array.isArray(original.tenders)?{tenders}:{}), total, paidTotal, cashAmount: paidTotal, dueTotal, lines: calculated, ...(snapshot ? { partyBalanceBefore: snapshot.before, partyBalanceDelta: snapshot.delta, partyBalanceAfter: snapshot.after } : {}), ...(isSale ? { pricingMode: body.pricingMode === "wholesale" ? "wholesale" : "retail" } : {}), updatedAt: new Date(), revision: Number(original.revision ?? 0) + 1 };
    await db.collection("documents").updateOne({ id: documentId, status: "posted" }, { $set: revised, ...(!snapshot ? { $unset: { partyBalanceBefore: "", partyBalanceDelta: "", partyBalanceAfter: "" } } : {}) }, { session });
    await postTenders(db,session,{...original,...revised},kind,tenders);
    if(partyId===String(original.partyId??""))await preserveHistoricalPartyArchiveIfBalanced(db,session,partyId,preserveOriginalPartyArchive,originalPartyArchivedAt);
    if (!isSale) await recomputePurchaseCosts(db, session, allIds);
    return documentId;
  }
  if (["sale.void", "purchase.void"].includes(type)) {
    const kind = type.startsWith("sale") ? "sale" : "purchase", isSale = kind === "sale", documentId = text(body.documentId);
    const original = await db.collection("documents").findOne({ id: documentId, kind, status: "posted" }, { session });
    if (!original) throw new CommandError("الفاتورة غير موجودة أو ملغاة بالفعل", 404);
    if (original.legacyKey) throw new CommandError("الفواتير المرحلة متاحة للعرض فقط", 409);
    if (isSale && await db.collection("documents").findOne({ kind: "return", status: "posted", parentDocumentId: documentId }, { session })) throw new CommandError("لا يمكن حذف هذه الفاتورة القديمة لوجود حركة تاريخية مرتبطة بها.", 409);
    const warehouse = await warehouses(db).findOne({ _id: String(original.warehouseId) }, { session });
    if (!warehouse) throw new CommandError("مخزن الفاتورة غير موجود", 409);
    const oldLines = historicalInvoiceStockLines(original) as Line[], found = await db.collection("products").find({ id: { $in: oldLines.map(line => line.productId) } }, { session }).toArray(), map = new Map(found.map(product => [String(product.id), product]));
    for (const line of oldLines) try {
      const product=map.get(line.productId)!;
      const restoredQuantity=isSale&&product.perfumeStockUnit==="ml"&&line.perfumeAllocations?.length
        ? roundMl(line.perfumeAllocations.reduce((sum,allocation)=>sum+allocation.quantity*(allocation.quantityUnit==="ml"?1:Number(product.legacyDecantUnitMl)),0)) : line.quantity;
      await changeStock(db, session, product, warehouse, isSale ? restoredQuantity : -line.quantity, { ...original, occurredAt: new Date().toISOString(), revision: Number(original.revision ?? 0) + 1 }, `${kind}-void`);
    } catch (error) { if (!isSale && error instanceof CommandError && /المخزون غير كاف/.test(error.message)) throw new CommandError("لا يمكن حذف الفاتورة لأن جزءًا من مخزونها تم التصرف فيه.", 409); throw error; }
    if (Number(original.dueTotal) > 0) await changePartyDebt(db, session, original.partyId, kind, -Number(original.dueTotal), true);
    await reverseInvoicePayment(db, session, original, kind);
    await db.collection("documents").updateOne({ id: documentId, status: "posted" }, { $set: { status: "voided", voidedAt: new Date(), updatedAt: new Date(), revision: Number(original.revision ?? 0) + 1 } }, { session });
    if (!isSale) await recomputePurchaseCosts(db, session, oldLines.map(line => line.productId));
    return documentId;
  }
  if (type === "sale.post" || type === "purchase.post") {
    const input = lines(body), isSale = type === "sale.post", { warehouse, party, warehouseId, partyId } = await refs(db, session, body, text(body.paymentMethod) === "note"), map = await products(db, session, input), paymentMethod = text(body.paymentMethod);
    if(partyId&&!party)throw new CommandError(isSale?"يجب اختيار عميل صالح":"يجب اختيار مورد صالح",404);
    if (party && !supportsPartyRole(party, isSale ? "customer" : "supplier")) throw new CommandError(isSale ? "يجب اختيار عميل صالح" : "يجب اختيار مورد صالح");
    if (isSale && input.some(line => isProductExpired(map.get(line.productId)!, new Date().toISOString().slice(0, 10)))) throw new CommandError("انتهت صلاحية هذا المنتج ولا يمكن بيعه.");
    const costs = isSale ? new Map(await Promise.all(input.map(async line => [line.productId, await authoritativeCost(db, session, map.get(line.productId)!, warehouseId)] as const))) : new Map<string, number | null>();
    const calculated = input.map(line => {
      const p=map.get(line.productId)!,unitPrice=positive(isSale?line.piecePrice:line.unitPrice,isSale?"سعر الفرد":"سعر الشراء"),exact=Object.hasOwn(line,"lineTotal");
      const total=resolveInvoiceLineTotal(line.quantity,unitPrice,line.lineTotal,exact);
      return {id:id("line"),productId:line.productId,description:p.name,quantity:line.quantity,unitPrice,lineTotal:total,...entryFields(line,p,undefined,isSale,unitPrice,total),...(exact?{lineTotalMode:"exact" as const}:{}),...(isSale?{costAtSale:costs.get(line.productId)??null,grossProfit:costs.get(line.productId)==null?null:total-line.quantity*Number(costs.get(line.productId))}:{})};
    });
    const total=sumInvoiceLineTotals(calculated.map(line=>line.lineTotal),calculated.some(line=>line.lineTotalMode==="exact"));
    const {paid:paidTotal,due,tenders}=await resolveTenders(db,session,body,total),cashAmount=paidTotal,partyDelta=isSale?due:-due;
    if (due && !party) throw new CommandError(isSale ? "اختر عميلاً عند وجود مبلغ مستحق" : "اختر موردًا عند وجود مبلغ مستحق");
    const savedAt = new Date(), today = shopDayAt(savedAt, dayCutoff);
    if (body.confirmedOn !== undefined && body.confirmedOn !== today) {
      throw new CommandError("تغيّر اليوم قبل الحفظ. راجع تاريخ الفاتورة وأعد المحاولة.", 409);
    }
    const invoiceDate = invoiceCreateDateTime(body.businessDate, savedAt, dayCutoff), { businessDate } = invoiceDate;
    if (review || body.confirmedOn !== undefined) assertInvoiceReview(review, businessDate, null, savedAt, dayCutoff);
    const dailySequence = isSale ? await nextSaleDayNumber(db, session, businessDate) : undefined;
    const pricingMode = body.pricingMode === "wholesale" ? "wholesale" : "retail";
    const snapshot = partyDelta ? await applyPartyNetDelta(db, session, partyId, partyDelta) : null;
    const doc = { ...await numberedDocument(db, session, isSale ? "sale" : "purchase", isSale ? "SAL" : "PUR"), ...invoiceDate, ...invoiceNoteFields(body), revision: 0, ...(isSale ? { dailySequence, pricingMode } : {}), partyId: partyId || null, partyName: party?.name ?? (isSale ? "بيع مباشر" : "شراء مباشر"), warehouseId, warehouseName: warehouse.name, destinationWarehouseId: null, destinationWarehouseName: null, parentDocumentId: null, paymentMethod, ...(Array.isArray(body.tenders)?{tenders}:{}), title: null, total, dueTotal: due, paidTotal, cashAmount, ...(snapshot ? { partyBalanceBefore:snapshot.before, partyBalanceDelta:snapshot.delta, partyBalanceAfter:snapshot.after } : {}), lines: calculated };
    for (const line of input) await changeStock(db, session, map.get(line.productId)!, warehouse, isSale ? -line.quantity : line.quantity, doc, isSale ? "sale" : "purchase");
    await db.collection("documents").insertOne(doc, { session });
    if (!isSale) for (const line of calculated) await db.collection("products").updateOne({ id: line.productId }, { $set: { lastPurchaseCost: line.unitPrice, lastPurchaseAt: doc.occurredAt, lastPurchaseCostSource: "purchase" } }, { session });
    await postTenders(db,session,doc,isSale?"sale":"purchase",tenders);
    return doc.id;
  }
  if (type === "transfer.post") {
    const input = lines(body), fromId = text(body.fromWarehouseId), toId = text(body.toWarehouseId);
    if (!fromId || fromId === toId) throw new CommandError("اختر مخزنين مختلفين");
    const [from, to] = await Promise.all([
      warehouses(db).findOne({ _id: fromId, isArchived: { $ne: true } }, { session }),
      warehouses(db).findOne({ _id: toId, isArchived: { $ne: true } }, { session }),
    ]);
    if (!from || !to) throw new CommandError("أحد المخازن غير موجود", 404);
    const map = await products(db, session, input);
    const doc = {
      ...baseDocument("transfer", "TRF"), ...operationCreateDates(body.businessDate, new Date(), dayCutoff), ...invoiceNoteFields(body), revision: 0, partyId: null, partyName: null,
      warehouseId: fromId, warehouseName: from.name, destinationWarehouseId: toId, destinationWarehouseName: to.name,
      parentDocumentId: null, paymentMethod: null, title: null, total: 0, dueTotal: 0, paidTotal: 0,
      lines: input.map(line => ({ id: id("line"), productId: line.productId, description: map.get(line.productId)!.name, quantity: line.quantity, unitPrice: 0, lineTotal: 0 })) as Array<Record<string, unknown>>,
    };
    for (const line of input) {
      const product = map.get(line.productId)!;
      if (product.perfumeForm === "decant") {
        try {
          const moved = transferPerfumeLotStock(
            structuredClone(Array.isArray(product.perfumeLots) ? product.perfumeLots : []) as PerfumeLot[],
            fromId,
            toId,
            line.quantity,
          );
          await db.collection("products").updateOne({ id: product.id }, { $set: { perfumeLots: moved.lots } }, { session });
          product.perfumeLots = moved.lots;
          const documentLine = doc.lines.find(item => item.productId === line.productId);
          if (documentLine) documentLine.perfumeTransferAllocations = moved.allocations;
        } catch (error) {
          throw new CommandError(error instanceof Error ? error.message : "تعذر نقل دفعات التقسيمات بأمان", 409);
        }
      }
      await changeStock(db, session, product, from, -line.quantity, doc, "transfer-out");
      await changeStock(db, session, product, to, line.quantity, doc, "transfer-in");
    }
    await db.collection("documents").insertOne(doc, { session });
    return doc.id;
  }
  if (type === "adjustment.post") {
    if (!Array.isArray(body.lines) || !body.lines.length) throw new CommandError("أضف منتجًا");
    const input = body.lines.map(raw => {
      const r = raw as Input, productId = text(r.productId);
      if (!productId) throw new CommandError("المنتج غير صالح");
      return { productId, quantity: 1, actualQuantity: positive(r.actualQuantity, "الرصيد الفعلي", true) };
    });
    const { warehouse, warehouseId } = await refs(db, session, body), map = await products(db, session, input), reason = text(body.reason);
    if (!reason) throw new CommandError("سبب التصحيح مطلوب");
    const costs = new Map<string, number | null>();
    for (const line of input) {
      const product = map.get(line.productId)!;
      const stocks = (product.stocks ?? {}) as Record<string, number>;
      if(product.perfumeStockUnit==="ml")throw new CommandError("سوِّ رصيد السائل من تسوية دفعات التقسيمات لحفظ تكلفة الدفعة",409);
      const before = Number(stocks[warehouseId] ?? 0);
      const hasWarehouseField = Object.prototype.hasOwnProperty.call(stocks, warehouseId);
      const hasWarehouseMovement = hasWarehouseField ? true : Boolean(await db.collection("stockMovements").findOne({ productId: product.id, warehouseId }, { session }));
      if (!hasWarehouseMovement) throw new CommandError(`لا يمكن تصحيح مخزون المنتج ${product.name} في هذا المخزن قبل دخوله إليه عبر رصيد بداية أو شراء أو تحويل مخزون.`, 409);
      const cost = await authoritativeCost(db, session, product, warehouseId);
      costs.set(line.productId, cost);
      if (line.actualQuantity! > before && cost == null) throw new CommandError(`لا يمكن زيادة مخزون المنتج ${product.name} بالتصحيح لأنه لا يملك رصيد بداية أو فاتورة شراء قائمة تحدد تكلفته.`, 409);
    }
    const effectiveInput = input.filter(line => line.actualQuantity !== Number((map.get(line.productId)!.stocks as Record<string, number> | undefined)?.[warehouseId] ?? 0));
    if (!effectiveInput.length) throw new CommandError("لا يوجد تغيير في المخزون لاعتماده", 409);
    const doc = { ...baseDocument("adjustment", "ADJ"), ...operationCreateDates(body.businessDate, new Date(), dayCutoff), settlementSequence: await nextStockSettlementSequence(db, session), revision: 0, partyId: null, partyName: null, warehouseId, warehouseName: warehouse.name, destinationWarehouseId: null, destinationWarehouseName: null, parentDocumentId: null, paymentMethod: null, title: reason, total: 0, dueTotal: 0, paidTotal: 0, lines: [] as Record<string, unknown>[] };
    for (const line of effectiveInput) {
      const p = map.get(line.productId)!, before = Number((p.stocks as Record<string, number> | undefined)?.[warehouseId] ?? 0), after = line.actualQuantity!;
      await changeStock(db, session, p, warehouse, after - before, doc, "adjustment");
      doc.lines.push({ id: id("line"), productId: line.productId, description: `${p.name} — ${reason} (قبل ${before}، بعد ${after})`, quantity: after - before, unitPrice: Number(costs.get(line.productId) ?? 0), lineTotal: 0, balanceBefore: before, balanceAfter: after });
    }
    await db.collection("documents").insertOne(doc, { session });
    return doc.id;
  }
  if (["payment.post","settlement.post","offset.post"].includes(type)) throw new CommandError("هذا المسار المحاسبي القديم متاح للقراءة فقط؛ استخدم دورة الحركات الحالية.",409);
  if (type === "expense.post") {
    const title = text(body.title), amount = positive(body.amount, "المبلغ");
    if (!title) throw new CommandError("العنوان والتاريخ غير صالحين");
    const now = new Date();
    const expenseDay = body.useSaveDay === true && body.occurredAt === undefined ? shopDayAt(now, dayCutoff) : body.occurredAt;
    const dateTime = expensePostDateTime(expenseDay, now), method = text(body.paymentMethod);
    await paymentAccount(db, session, method);
    const doc = { ...await numberedDocument(db, session, "expense", "EXP"), revision: 0, ...dateTime, ...cutoffFields(dayCutoff),
      partyId: null, partyName: null, warehouseId: null, warehouseName: null, destinationWarehouseId: null, destinationWarehouseName: null, parentDocumentId: null,
      paymentMethod: method, title, ...await expenseCategorySnapshot(db,session,body), total: amount, dueTotal: 0, paidTotal: amount, cashAmount: amount,
      lines: [{ id: id("line"), productId: null, description: title, quantity: 1, unitPrice: amount, lineTotal: amount }] };
    await financialMovement(db, session, doc, "out", amount, "expense");
    await db.collection("documents").insertOne(doc, { session });
    return doc.id;
  }
  if (type === "expense.update") {
    const documentId=text(body.documentId),title=text(body.title),amount=positive(body.amount,"المبلغ"),date=expenseBusinessDate(body.occurredAt),method=text(body.paymentMethod);
    if(!title)throw new CommandError("العنوان والتاريخ غير صالحين");
    const original=await db.collection("documents").findOne({id:documentId,kind:"expense",status:"posted"},{session});
    if(!original||original.legacyKey)throw new CommandError("المصروف غير موجود أو غير قابل للتعديل",404);
    const dateTime=expenseEditDateTime(date,original);
    const category=await expenseCategorySnapshot(db,session,body,original);
    const historicalPayment=await paymentAccountForHistoricalEdit(db,session,method,original.paymentMethod);
    const movement=await findActiveFinancialMovement(db,session,{documentId,type:"expense"});
    if(!movement)throw new CommandError("تعذر العثور على حركة المصروف الأصلية",409);
    await reverseFinancialMovement(db,session,movement,"تعديل مصروف");
    await reactivateHistoricalPaymentAccount(db,session,historicalPayment.account,historicalPayment.sameOriginal);
    const lineId=(original.lines as Line[]|undefined)?.[0]?.id??id("line");
    const revised={title,...category,total:amount,dueTotal:0,paidTotal:amount,cashAmount:amount,paymentMethod:method,...dateTime,lines:[{id:lineId,productId:null,description:title,quantity:1,unitPrice:amount,lineTotal:amount}],revision:Number(original.revision??0)+1};
    await financialMovement(db,session,{...original,...revised},"out",amount,"expense");
    await db.collection("documents").updateOne({id:documentId,kind:"expense",status:"posted"},{$set:revised},{session});
    return documentId;
  }
  if (type === "payment-account.update") { const accountId=text(body.id),name=text(body.name);if(!name)throw new CommandError("بيانات وسيلة الدفع غير صالحة");const color=text(body.color);await paymentAccount(db,session,accountId,false);await db.collection("paymentAccounts").updateOne({id:accountId},{$set:{name,...(color&&/^#[0-9a-f]{6}$/i.test(color)?{color}:{}),isActive:body.isActive!==false,allowNegativeBalance:true,updatedAt:new Date()}},{session});return accountId; }
  if(type==="expense.void"){
    const documentId=text(body.documentId),original=await db.collection("documents").findOne({id:documentId,kind:"expense",status:"posted"},{session});
    if(!original)throw new CommandError("فاتورة المصروف غير موجودة أو ملغاة بالفعل",404);
    if(original.legacyKey)throw new CommandError("الفواتير المرحلة متاحة للعرض فقط",409);
    const movement=await findActiveFinancialMovement(db,session,{documentId,type:"expense"});
    if(!movement)throw new CommandError("تعذر العثور على حركة المصروف الأصلية",409);
    await reverseFinancialMovement(db,session,movement,"إلغاء مصروف");
    await db.collection("documents").updateOne({id:documentId,kind:"expense",status:"posted"},{$set:{status:"voided",voidedAt:new Date(),updatedAt:new Date()},$inc:{revision:1}},{session});
    return documentId;
  }
  if (type === "payment-account.create") { const name = text(body.name), openingBalance = num(body.openingBalance ?? 0); if (!name) throw new CommandError("اسم البنك أو وسيلة الدفع مطلوب");if(!Number.isFinite(openingBalance))throw new CommandError("رصيد البداية غير صالح"); const dates = openingBalance !== 0 ? operationCreateDates(body.businessDate, new Date(), dayCutoff) : null; const account = { id: id("account"), code: id("custom"), name, color: "#1677c8", icon: "wallet", isActive: true, allowNegativeBalance: true, openingBalance, balance: 0, createdAt: new Date() }; await db.collection("paymentAccounts").insertOne(account, { session }); if (dates) { const doc = { ...baseDocument("opening-balance", "OPEN"), ...dates, revision: 0, paymentMethod: account.id, partyId: null, partyName: null, note: "رصيد بداية" }; await financialMovement(db, session, doc, openingBalance>=0?"in":"out", Math.abs(openingBalance), "opening-balance"); } return account.id; }
  if(type==="payment-account.delete"){const account=await paymentAccount(db,session,body.accountId,false);if(account.code==="cash")throw new CommandError("لا يمكن حذف وسيلة الدفع النقدية الأساسية",409);if(Number(account.balance??0)!==0)throw new CommandError("لا يمكن حذف أو أرشفة وسيلة الدفع ورصيدها غير صفري. صفّر أو سوِّ الرصيد أولًا.",409);const key=[account.id,account.code], [movement,document,transfer]=await Promise.all([db.collection("financialMovements").findOne({paymentMethod:{$in:key}},{session}),db.collection("documents").findOne({paymentMethod:{$in:key}},{session}),db.collection("accountTransfers").findOne({$or:[{fromAccountId:{$in:key}},{toAccountId:{$in:key}}]},{session})]);if(movement||document||transfer){await db.collection("paymentAccounts").updateOne({id:account.id},{$set:{isActive:false,isArchived:true,archivedAt:new Date(),updatedAt:new Date()}},{session});return {id:String(account.id),disposition:"archived"}}await db.collection("paymentAccounts").deleteOne({id:account.id},{session});return {id:String(account.id),disposition:"deleted"}}
  if(type==="payment-account.restore"){const account=await paymentAccount(db,session,body.accountId,false);if(account.code==="cash"||account.isArchived!==true)throw new CommandError("وسيلة الدفع غير مؤرشفة",409);await db.collection("paymentAccounts").updateOne({id:account.id,isArchived:true},{$set:{isArchived:false,isActive:true,archivedAt:null,updatedAt:new Date()}},{session});return String(account.id)}
  if(type==="account-opening-balance-correction.post"){const account=await paymentAccount(db,session,body.accountId,false),newOpening=num(body.newOpeningBalance),reason=text(body.reason);if(!Number.isFinite(newOpening))throw new CommandError("رصيد البداية الصحيح غير صالح");if(!reason)throw new CommandError("سبب التصحيح مطلوب");return postOpeningCorrection(db,session,account,newOpening,reason,operationCreateDates(body.businessDate, new Date(), dayCutoff))}
  if(type==="account-opening-balance-correction.update"){const movementId=text(body.movementId??body.documentId),newOpening=num(body.newOpeningBalance),reason=text(body.reason);if(!movementId||!Number.isFinite(newOpening))throw new CommandError("بيانات تصحيح رصيد البداية غير صالحة");if(!reason)throw new CommandError("سبب التصحيح مطلوب");const {original,account,before,after}=await requireLatestOpeningCorrection(db,session,movementId);const now=new Date(),dates={occurredAt:original.occurredAt,createdAt:original.createdAt,...datedOperationFields(original),updatedAt:now.toISOString(),...operationEditDates(body.businessDate,original,now)};await reverseFinancialMovement(db,session,original,"تعديل تصحيح رصيد البداية");const reset=await db.collection("paymentAccounts").updateOne({id:account.id,openingBalance:after},{$set:{openingBalance:before,updatedAt:now}},{session});if(!reset.matchedCount)throw new CommandError("تغير رصيد البداية أثناء العملية، أعد المحاولة",409);const fresh=await paymentAccount(db,session,account.id,false);return postOpeningCorrection(db,session,fresh,newOpening,reason,dates,String(original.id),Number(original.revision??0)+1)}
  if(type==="account-opening-balance-correction.void"){const movementId=text(body.movementId??body.documentId);if(!movementId)throw new CommandError("تصحيح رصيد البداية غير صالح");const {original,account,before,after}=await requireLatestOpeningCorrection(db,session,movementId);await reverseFinancialMovement(db,session,original,"إلغاء تصحيح رصيد البداية");const reset=await db.collection("paymentAccounts").updateOne({id:account.id,openingBalance:after},{$set:{openingBalance:before,updatedAt:new Date()}},{session});if(!reset.matchedCount)throw new CommandError("تغير رصيد البداية أثناء العملية، أعد المحاولة",409);return movementId}
  throw new CommandError("العملية غير مدعومة");
}

export async function POST(request: Request) {const licenseDenied=await requireValidLicense();if(licenseDenied)return licenseDenied;
  let type = "unknown";
  try {
    const body = await request.json() as Input; type = text(body.type);
    const map:Record<string,Capability>={"product.delete":"products.delete","product.restore":"products.edit","product-category.create":"products.create","product-category.update":"products.edit","product-category.delete":"products.delete","product.create":"products.create","product.update":"products.edit","warehouse.create":"warehouses.create","warehouse.update":"warehouses.edit","warehouse.default":"warehouses.edit","warehouse.delete":"warehouses.delete","sale.post":"pos.create","sale.update":"pos.edit","sale.void":"pos.delete","purchase.post":"purchases.create","purchase.update":"purchases.edit","purchase.void":"purchases.delete","transfer.post":"warehouses.transfer","transfer.update":"warehouses.transfer.edit","transfer.void":"warehouses.transfer.delete","adjustment.post":"warehouses.adjust","adjustment.update":"warehouses.adjust.edit","adjustment.void":"warehouses.adjust.delete","opening-stock-correction.update":"warehouses.adjust.edit","opening-stock-correction.void":"warehouses.adjust.delete","opening-stock-initial.void":"warehouses.adjust.delete","party-cash.post":text(body.partyType)==="supplier"?"suppliers.pay":"customers.collect","party-cash.update":"customers.collect.edit","party-cash.void":"customers.collect.delete","legacy-party-document.void":"customers.collect.delete","expense.post":"expenses.create","expense.update":"expenses.edit","expense.void":"expenses.delete","payment-account.create":"banks.create","payment-account.update":"banks.edit","payment-account.delete":"banks.delete","payment-account.restore":"banks.edit","account-adjustment.post":"banks.deposit_withdraw","account-adjustment.update":"banks.deposit_withdraw.edit","account-adjustment.void":"banks.deposit_withdraw.delete","account-transfer.post":"banks.transfer","account-transfer.update":"banks.transfer.edit","account-transfer.void":"banks.transfer.delete","account-opening-balance-correction.post":"banks.balance_correct","account-opening-balance-correction.update":"banks.balance_correct.edit","account-opening-balance-correction.void":"banks.balance_correct.delete","party.create":body.partyType==="customer"?"customers.create":"suppliers.create","party.update":"customers.edit","party.delete":"customers.delete","party.restore":"customers.edit"};
    let capability=map[type];
    if(["party-cash.post","party.update","party.delete","party.restore"].includes(type)){
      const party=await getDatabase().collection("parties").findOne({id:text(body.partyId??body.id)});
      if(party){const supplier=resolvePartyType(party)==="supplier";capability=type==="party-cash.post"?(supplier?"suppliers.pay":"customers.collect"):type==="party.delete"?(supplier?"suppliers.delete":"customers.delete"):(supplier?"suppliers.edit":"customers.edit");}
    }
    if(["party-cash.update","party-cash.void"].includes(type)){
      const database=await getDatabase(),document=await database.collection("documents").findOne({id:text(body.documentId),kind:"payment"});
      const party=document?.partyId?await database.collection("parties").findOne({id:String(document.partyId)}):null;
      if(party){const supplier=resolvePartyType(party)==="supplier",editing=type==="party-cash.update";capability=supplier?(editing?"suppliers.pay.edit":"suppliers.pay.delete"):(editing?"customers.collect.edit":"customers.collect.delete");}
    }
    if(type==="legacy-party-document.void"){
      const database=await getDatabase(),document=await database.collection("documents").findOne({id:text(body.documentId),kind:{$in:["payment","settlement","offset"]}});
      const party=document?.partyId?await database.collection("parties").findOne({id:String(document.partyId)}):null;
      const historical=!party&&document?.partyId?await database.collection("documents").findOne({partyId:String(document.partyId),kind:{$in:["purchase","sale"]}}):null;
      if(party)capability=resolvePartyType(party)==="supplier"?"suppliers.pay.delete":"customers.collect.delete";
      else if(historical)capability=historical.kind==="purchase"?"suppliers.pay.delete":"customers.collect.delete";
      else{
        const principal=await getPrincipalFromRequest(request);
        capability=hasCapability(principal,"suppliers.pay.delete")?"suppliers.pay.delete":"customers.collect.delete";
      }
    }
    if(!capability)return Response.json({error:"العملية غير مدعومة"},{status:400});const denied=await requireCapability(request,capability);if(denied)return denied;
    if((type==="product.update"&&body.replaceOpeningStock===true)||(type==="product.create"&&Number(body.openingStock??0)>0)){const stockDenied=await requireCapability(request,"warehouses.adjust");if(stockDenied)return stockDenied;}
    if(!validSameOrigin(request))return Response.json({error:"طلب غير صالح"},{status:403});
    const idempotencyKey=text(request.headers.get("Idempotency-Key"));
    if(!idempotencyKey||idempotencyKey.length>200)return Response.json({error:"مفتاح العملية مطلوب"},{status:400});
    const fingerprint=Buffer.from(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(body)))).toString("hex");
    const db=await getDatabase(),receipts=db.collection("commandReceipts"),prior=await receipts.findOne({_id:idempotencyKey as never});
    if(prior){if(prior.fingerprint!==fingerprint)return Response.json({error:"مفتاح العملية مستخدم لطلب مختلف"},{status:409});if(prior.status==="committed")return Response.json(prior.result);return Response.json({error:"العملية قيد التنفيذ"},{status:409});}
    let result:unknown="",response:unknown;
    try{await db.transaction(async session=>{
      await receipts.insertOne({_id:idempotencyKey as never,commandType:type,fingerprint,status:"processing",createdAt:new Date()},{session});
      await db.collection("auditEvents").insertOne({id:id("audit"),action:type,status:"started",createdAt:new Date()},{session});
      result=await execute(db,session,body);response=typeof result==="object"&&result?result:{id:result};
      await db.collection("auditEvents").insertOne({id:id("audit"),action:type,entityId:typeof result==="object"&&result?(result as {id?:unknown}).id:result,status:"committed",createdAt:new Date()},{session});
      await receipts.updateOne({_id:idempotencyKey as never},{$set:{status:"committed",result:response,committedAt:new Date()}},{session});
    });}
    catch(error){if((error as {code?:number}).code===11000){const duplicate=await receipts.findOne({_id:idempotencyKey as never});if(duplicate?.fingerprint!==fingerprint)return Response.json({error:"مفتاح العملية مستخدم لطلب مختلف"},{status:409});if(duplicate?.status==="committed")return Response.json(duplicate.result);return Response.json({error:"العملية قيد التنفيذ"},{status:409});}throw error;}
    log("info","api.command.completed",{commandType:type,entityId:result});return Response.json(response);
  }catch(error){
    const known=error instanceof CommandError||error instanceof LifecycleCommandError,status=known?error.status:500;
    log("error","api.command.failed",{commandType:type,error});
    return Response.json({error:known?error.message:"تعذر تنفيذ العملية",...(error instanceof CommandError&&error.details?error.details:{})},{status});
  }
}
