import { createHash } from "node:crypto";
import type { SqliteDatabase, DbDocument as Row } from "./sqlite.ts";
import { saveDayCutoff } from "./shop-day-settings.ts";
import { validDayCutoff } from "./shop-day.ts";
import { validInvoiceDay } from "./invoice-dates.ts";
import { ACTIVITY_ACTION, activityValues } from "./activity.ts";
import { INVOICE_BRANDING_ID, DEFAULT_INVOICE_BRANDING } from "./invoice-branding.ts";

/** The shared V7 catalog has one stock count per item and no warehouse IDs. */
export const cloudWarehouseId = "wh-boutique";
const warehouseName = "المخزن الرئيسي";
const key = (value:string) => createHash("sha256").update(value.trim()).digest("hex");
export const cloudPartyId = (name:string) => "party-" + key(name);
export const cloudCategoryId = (name:string) => "category-" + key(name);
const labels = new Map([["cash","نقدي"],["bank","بنكي"],["bankily","بنكيلي"],["masrvi","مصرفي"]]);
const accountId = (code:string) => code === "note" ? code : "account-" + code;
const value = (v:unknown) => typeof v === "string" ? v.trim() : "";
const amount = (v:unknown) => typeof v === "number" && Number.isFinite(v) ? v : null;
const round = (n:number) => Math.round(n * 1e6) / 1e6;
const list = (v:unknown):Row[] => Array.isArray(v) ? v : [];
const issued = (e:Row) => e.action === "create";
const cancelled = (e:Row) => e.action === "void" || e.action === "delete" || e.voided === true;
const isInvoice = (kind:string) => kind === "sale" || kind === "purchase" || kind === "expense";
const codeOf = (method:string, legacy:boolean) =>
  legacy && method.startsWith("account-") ? method.slice("account-".length) : method;

// A promoted desktop invoice may only have a method in the corresponding
// immutable event. Never infer a payment from a missing method or a debt.
function tenders(row:Row, legacy:boolean, snapshot?:Row) {
  const parts = list(row.tenders);
  if (parts.length) return parts.map(t => ({method:codeOf(value(t.method),legacy), amount:t.amount as number}));
  const method = codeOf(value(row.method) || value(snapshot?.method),legacy);
  if (!legacy || !method) return [];
  const paid = amount(row.paid) ?? (method === "note" ? 0 : row.total);
  const due = amount(row.due) ?? (method === "note" ? row.total : 0);
  return [...(paid > 0 && method !== "note" ? [{method,amount:paid}] : []), ...(due > 0 ? [{method:"note",amount:due}] : [])];
}

export function cloudMethods(state:Row):string[] {
  const methods = new Set(labels.keys());
  for (const d of list(state.docs)) for (const t of tenders(d,!!d.legacy)) {
    if (t.method && t.method !== "note") methods.add(t.method);
  }
  return [...methods];
}

export function cloudDocumentRevision(doc:Row, events:Row[]) {
  return events.reduce((rev,e) =>
    rev + Number(e.entityId === doc.entityId && e.kind === doc.kind && !issued(e)),0);
}

function invoiceLine(d:Row, line:Row, index:number) {
  const id = d.entityId + ":" + index;
  const {quantity,unitPrice,productId} = line;
  const lineTotal = amount(line.lineTotal) ?? round(quantity * unitPrice);
  const cost = amount(line.cost);
  const size = Number(line.packSize);
  const carton = line.basis === "box";
  const manual = Number.isInteger(line.boxes) && Number.isInteger(line.pieces) && line.boxes * size + line.pieces === quantity;
  const entry = size > 1 && Number.isInteger(quantity) ? {
    productId, quantity:String(quantity), countUnit:"piece", forceUnit:carton ? "carton" : "piece",
    piecePrice:"", unitPrice:"", actualQuantity:"",
    [d.kind === "sale" ? "piecePrice" : "unitPrice"]:String(amount(line.price) ?? unitPrice),
    packSnapshot:{size,unit:unitPrice,box:carton ? line.price : round(unitPrice * size)},
    ...(manual ? {manualPack:{size,boxes:line.boxes,loose:line.pieces}} : {}),
    lineTotalMode:"exact",lineTotal:String(lineTotal),
  } : undefined;
  return {id,productId:productId || null,description:line.name,quantity,unitPrice,lineTotal,lineTotalMode:"exact",entry,
    ...(d.kind === "sale" ? {costAtSale:cost,grossProfit:cost == null ? null : round(lineTotal - quantity * cost)} : {})};
}

function asDocument(d:Row, createdAt:string, revision:number, snapshot?:Row):Row {
  const legacy = !!d.legacy;
  const expense = d.kind === "expense";
  const party = value(d.party);
  const direct = !party || (legacy && (party === "بيع مباشر" || party === "شراء مباشر"));
  const parts = tenders(d,legacy,snapshot).map(t => ({method:accountId(t.method),amount:t.amount}));
  const dueTotal = amount(d.due) ?? parts.find(t => t.method === "note")?.amount ?? 0;
  const paidTotal = amount(d.paid) ?? round(d.total - dueTotal);
  const number = String(d.number || d.entityId);
  const sequence = !legacy && /^[1-9]\d*$/.test(number) && Number.isSafeInteger(Number(number)) ? Number(number) : undefined;
  const day = validInvoiceDay(d.day) ?? createdAt.slice(0,10);
  return {
    id:d.entityId,kind:d.kind,number,sequence,revision,status:cancelled(d) ? "voided" : "posted",
    ...(legacy ? {legacy:true} : {}),
    ...(expense ? {operationDateVersion:1} : {invoiceDateVersion:1}),
    businessDate:day,recordedAt:createdAt,createdAt,
    ...(validDayCutoff(d.dayCutoff)?{dayCutoff:d.dayCutoff}:{}),
    // Desktop expense reports select by the accounting prefix, retaining the real clock independently.
    occurredAt:expense ? day + createdAt.slice(10) : createdAt,
    ...(revision && snapshot ? {updatedAt:snapshot.at} : {}),
    ...(cancelled(d) && snapshot ? {voidedAt:snapshot.at} : {}),
    partyId:direct ? null : cloudPartyId(party),partyName:party || (expense ? null : d.kind === "sale" ? "بيع مباشر" : "شراء مباشر"),
    warehouseId:expense ? null : cloudWarehouseId,warehouseName:expense ? null : warehouseName,
    destinationWarehouseId:null,destinationWarehouseName:null,parentDocumentId:null,
    paymentMethod:dueTotal ? "note" : parts[0]?.method ?? null,tenders:parts,
    total:d.total,paidTotal,dueTotal,cashAmount:paidTotal,title:expense ? d.label : null,note:!expense && !legacy ? value(d.label) || null : null,
    lines:expense ? [{id:d.entityId+":0",productId:null,description:d.label,quantity:1,unitPrice:d.total,lineTotal:d.total}]
      : list(d.lines).map((line,i) => invoiceLine(d,line,i)),
  };
}

function productActivity(e:Row) {
  return {id:e.entityId,name:e.label,sku:e.sku,pieceCost:e.cost,piecePrice:e.price,
    categoryId:e.category ? cloudCategoryId(e.category) : null,stocks:{[cloudWarehouseId]:e.stock}};
}

function auditRow(e:Row, before:Row|null, after:Row|null, sequence:number) {
  const product = e.kind === "product";
  const entityType = product ? "product" : "document";
  const verb = issued(e) ? (product ? "create" : "post") : e.action;
  const id = "v7-" + sequence;
  return {
    id,sequence,entityType,entityId:e.entityId,action:ACTIVITY_ACTION,activityVersion:1,
    operation:e.kind+"."+verb,status:"committed",createdAt:e.at,recordedAt:e.at,origin:"live",
    actor:{type:"user",id:e.deviceId,name:e.actor || e.deviceId || "المتجر"},
    reference:product ? e.label : e.number,documentKind:product ? undefined : e.kind,businessDate:e.day,
    changes:[{entityType,entityId:e.entityId,before:activityValues(entityType,before),after:activityValues(entityType,after)}],
  };
}

// Replay stock events only for history. Displayed inventory comes directly from
// pos/state and must not be adjusted a second time after a promotion.
function movementsFor(events:Row[], docs:Map<string,Row>, catalog:Map<string,Row>) {
  const movements:Row[] = [], stock = new Map<string,number>();
  for (const [id,p] of catalog) stock.set(id,p.stock);
  for (let i=events.length-1;i>=0;i--) {
    const e = events[i], doc = docs.get(e.entityId);
    if (!doc || e.kind !== doc.kind || e.kind === "expense" || doc.legacy) continue;
    const quantities = new Map<string,number>();
    const sign = e.kind === "sale" ? -1 : 1;
    const apply = (lines:Row[],factor:number) => {
      for (const l of lines) quantities.set(l.productId,round((quantities.get(l.productId) ?? 0) + factor*l.quantity));
    };
    if (!cancelled(e)) apply(list(e.lines),sign);
    if (!issued(e)) apply(list(e.before?.lines),-sign);
    for (const [productId,quantityDelta] of quantities) {
      if (!quantityDelta) continue;
      const p = catalog.get(productId);
      if (!p) throw new Error("تعذّر مطابقة سجل مخزون المتجر");
      const balanceAfter = stock.get(productId)!, balanceBefore = round(balanceAfter-quantityDelta);
      stock.set(productId,balanceBefore);
      movements.push({id:"stock-"+i+"-"+productId,documentId:doc.id,documentNumber:doc.number,
        warehouseId:cloudWarehouseId,warehouseName,productId,productName:p.name,quantityDelta,balanceBefore,balanceAfter,
        type:e.kind+(issued(e) ? "" : cancelled(e) ? "-void" : "-edit"),occurredAt:e.at,recordedAt:e.at,
        // Physical stock changes when posted, even if the commercial day was corrected.
        operationDateVersion:1,businessDate:e.at.slice(0,10)});
    }
  }
  return movements.reverse();
}

/** Materialize an immutable V7 read snapshot in a new, request-scoped memory database.
 * No local login, licensing data, mirror queue, or customer file is opened here. */
export async function projectCloud(db:SqliteDatabase, state:Row, events:Row[]):Promise<void> {
  if (!db.native.memory || db.native.name !== ":memory:" || db.native.inTransaction ||
      !Array.isArray(state.docs) || !Array.isArray(state.products) || !Array.isArray(events)) {
    throw new Error("تعذّر إعداد بيانات المتجر السحابي");
  }
  const catalog = new Map<string,Row>(), products:Row[] = [], categories = new Map<string,Row>();
  const source = new Map<string,Row>(state.docs.map((d:Row) => [d.entityId,d]));
  const initial = new Map<string,Row>(), latest = new Map<string,Row>(), revisions = new Map<string,number>();
  const audit:Row[] = [];
  // The event sequence orders concurrent events, including equal timestamps from separate devices.
  for (const e of events) {
    if (e.kind !== "product" && !isInvoice(e.kind)) continue;
    if (!Number.isFinite(Date.parse(e.at))) throw new Error("وقت التسجيل السحابي غير صالح");
    const id = e.entityId;
    const seq = Number.isSafeInteger(e.seq) && e.seq > 0 ? e.seq : audit.length+1;
    if (e.kind === "product") {
      audit.push(auditRow(e,e.before ? productActivity({...e.before,entityId:id}) : null,productActivity(e),seq));
      if (issued(e)) initial.set(id,e);
      continue;
    }
    const d = source.get(id);
    if (!d || d.kind !== e.kind) throw new Error("تغيّر سجل المتجر، حدّث البيانات");
    if (!initial.has(id)) initial.set(id,e);
    const at = initial.get(id)!.at, rev = revisions.get(id) ?? 0;
    const before = e.before ? asDocument({...e.before,kind:e.kind,entityId:id,legacy:d.legacy},at,rev) : null;
    const next = issued(e) ? rev : rev+1;
    const after = asDocument({...e,legacy:d.legacy},at,next,e);
    revisions.set(id,next);latest.set(id,e);
    audit.push(auditRow(e,before,after,seq));
  }
  for (const p of state.products) {
    const category = value(p.category);
    const categoryId = category ? cloudCategoryId(category) : null;
    if (categoryId) categories.set(categoryId,{id:categoryId,name:category});
    catalog.set(p.id,p);
    const event = initial.get(p.id);
    products.push({
      id:p.id,name:p.name,sku:value(p.sku)||String(products.length+1),barcode:value(p.barcode),categoryId,
      stocks:{[cloudWarehouseId]:p.stock},piecePrice:p.price,pieceCost:p.cost,lastPurchaseCost:p.cost,
      packSize:p.packSize>1?p.packSize:0,boxPrice:p.packSize>1?p.boxPrice:null,boxCost:p.packSize>1?p.boxCost:null,
      openingStock:amount(event?.stock),openingCost:amount(event?.cost),openingWarehouseId:cloudWarehouseId,
      createdAt:event?.at,isArchived:false,
    });
  }
  const accounts = new Map<string,Row>();
  const ensureAccount = (code:string) => {
    const id = accountId(code);
    if (!accounts.has(id)) accounts.set(id,{id,code,name:labels.get(code) || code,
      color:code === "cash" ? "#16835f" : "#1677c8",icon:code === "cash" ? "banknote" : "wallet",
      isActive:true,balance:0,openingBalance:0,allowNegativeBalance:true,balanceInitialized:true});
    return accounts.get(id)!;
  };
  for (const code of cloudMethods(state)) ensureAccount(code);
  const docs = new Map<string,Row>(), parties = new Map<string,Row>(), financial:Row[] = [];
  const daily = new Map<string,number>();
  for (const d of state.docs) {
    const id=d.entityId, first=initial.get(id), last=latest.get(id);
    if (!first || !last || !isInvoice(d.kind) || (!d.legacy && (!issued(first) || cancelled(last)!==!!d.voided))) {
      throw new Error("سجل فواتير المتجر غير مكتمل، أعد تحميل البيانات");
    }
    const doc = asDocument(d,first.at,revisions.get(id) ?? 0,last);
    docs.set(id,doc);
    if (doc.kind === "sale") {
      doc.dailySequence = (daily.get(doc.businessDate) ?? 0) + 1;
      daily.set(doc.businessDate,doc.dailySequence);
    }
    if (doc.status !== "posted") continue;
    const sale = d.kind === "sale";
    if (doc.partyId) {
      const role = sale ? "customer" : "supplier";
      const party = parties.get(doc.partyId) ?? {
        id:doc.partyId,name:doc.partyName,phone:"",partyType:role,net:0,receivable:0,payable:0,
      };
      if (party.partyType !== role) party.partyType="trader";
      if (doc.dueTotal) {
        doc.partyBalanceBefore = party.net;
        doc.partyBalanceDelta = sale ? doc.dueTotal : -doc.dueTotal;
        party.net = doc.partyBalanceAfter = round(party.net + doc.partyBalanceDelta);
        party.receivable = Math.max(0,party.net);
        party.payable = Math.max(0,-party.net);
      }
      parties.set(doc.partyId,party);
    }
    for (const t of doc.tenders) {
      if (t.method === "note") continue;
      const account = ensureAccount(t.method.slice("account-".length));
      account.balance=round(account.balance + (sale ? t.amount : -t.amount));
      financial.push({
        id:"fin-"+financial.length,documentId:id,documentNumber:doc.number,partyId:doc.partyId,partyName:doc.partyName,
        paymentMethod:account.id,paymentCode:account.code,direction:sale ? "in" : "out",amount:t.amount,
        revision:doc.revision,type:doc.kind,status:"posted",note:doc.note,occurredAt:doc.occurredAt,
        recordedAt:doc.recordedAt,businessDate:doc.businessDate,operationDateVersion:1,
        ...(doc.dayCutoff?{dayCutoff:doc.dayCutoff}:{}),
      });
    }
  }
  const stock = movementsFor(events,docs,catalog);
  await db.transaction(async () => {
    // Remove only the placeholder seeds supplied by ensureDatabaseSchema.
    if (await db.collection("products").countDocuments() || await db.collection("documents").countDocuments() ||
        await db.collection("users").countDocuments()) throw new Error("يلزم مصدر سحابي مستقل");
    await db.collection("warehouses").deleteMany({});
    await db.collection("paymentAccounts").deleteMany({});
    // V7 permits split expenses. This index belongs solely to this throwaway projection.
    if ([...docs.values()].some(d=>d.kind === "expense" && d.tenders.length>1)) {
      db.native.exec(`DROP INDEX IF EXISTS financial_document_type_active_unique;
        CREATE UNIQUE INDEX cloud_financial_tender ON financial_movements(
          json_extract(data_json,'$.documentId'),json_extract(data_json,'$.paymentMethod'))`);
    }
    await db.collection("warehouses").insertOne({id:cloudWarehouseId,name:warehouseName,isSalesDefault:true});
    if(validDayCutoff(state.dayCutoff))await saveDayCutoff(db,state.dayCutoff);
    await db.collection("appSettings").insertOne({_id:INVOICE_BRANDING_ID,...DEFAULT_INVOICE_BRANDING,
      storeName:value(state.shopName).slice(0,80)||DEFAULT_INVOICE_BRANDING.storeName});
    await db.collection("paymentAccounts").insertMany([...accounts.values()]);
    await db.collection("productCategories").insertMany([...categories.values()]);
    await db.collection("products").insertMany(products);
    await db.collection("parties").insertMany([...parties.values()]);
    await db.collection("documents").insertMany([...docs.values()]);
    await db.collection("financialMovements").insertMany(financial);
    await db.collection("stockMovements").insertMany(stock);
    await db.collection("auditEvents").insertMany(audit);
    await db.collection("counters").insertMany(["sale","purchase","expense"].map(kind=>({
      _id:"documentSequence:"+kind,value:Math.max(0,(state.next ?? 1)-1),
    })));
  });
}
