import { summarizePerformance } from "./performance.ts";
import { payrollExpenseEntries, payrollSummary } from "./payroll.ts";
import { datedOperationFields, financialMovementDateCondition, financialOperationDates, markedStockDocumentIds, operationDateSortKey, payrollOperationDates, stockMovementCandidates, stockMovementOperationDates, stockReferenceBatches } from "./operation-dates.ts";
import { statementNote } from "./movement-statement.ts";
import { expenseCategoryKind } from "./expense-categories.ts";
import { accountTransferForMovement, accountTransfersByDocumentReference, financialMovementStatement, financialTransferStatement, isAccountTransferMovement } from "./document-read-model.ts";
import { buildEmployeeLedger, employeeAccountRow } from "./employee-ledger.ts";
import { buildPartyLedger, combinePartyLedgers, partyAccountLedgerDateSortKey } from "./party-ledger.ts";
import { productsWithCurrentCosts } from "./product-cost.ts";
import { latestReportCost, reportCostNumber, reportNetLines, type HistoricalReportCost } from "./report-commerce.ts";
import { presentVolumeMovement, lineLiquidMl } from "../app/perfume-volume.ts";
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars */
import type { SqliteDatabase as Db, DbDocument as Document } from "./sqlite.ts";
type FindCursor<T> = ReturnType<Db["collection"]>["find"] extends (...args:any[])=>infer R ? R : never;
import { FINANCIAL_MOVEMENT_SOURCES, NO_FINANCIAL_MOVEMENT_SOURCES, type FinancialMovementSource, type ReportFilters, type ReportResponse, type ReportRow, type ReportType } from "../app/report-types.ts";
import type { SalesByProductReportRow } from "../app/report-types.ts";
import { inventoryUnitCost, isProductExpired, resolvePartyType } from "../app/domain.ts";
import { displayDocumentNumber, displayStockMovementDocumentNumber, displayFinancialMovementDocumentNumber } from "./document-sequences.ts";
import { accountingDateSortKey, invoiceEffectiveDay, invoiceReportingFields } from "./invoice-dates.ts";
import { classifyStockMovementType, collapseLegacyStockEditMovements, stockMovementInPeriod, stockMovementMatchesFilter } from "../app/stock-movement.ts";
import { accountingDatedFinancialKinds } from "../app/bank-filters.ts";

const TYPES: ReportType[] = ["overview", "sales", "purchases", "product-sales", "stock", "profit", "debts", "party-ledger", "financial", "expenses"];
const SALE_KINDS = ["sale", "decant-sale"] as const;
const PURCHASE_KINDS = ["purchase", "decant-purchase"] as const;
const isSaleKind = (kind: unknown) => SALE_KINDS.includes(String(kind) as typeof SALE_KINDS[number]);
const isPurchaseKind = (kind: unknown) => PURCHASE_KINDS.includes(String(kind) as typeof PURCHASE_KINDS[number]);
const REPORT_SORT_KEYS: Record<ReportType, Set<string>> = {
  overview:new Set(),
  sales:new Set(["number","occurredAt","party","paymentMethod","total","cost","profit","product","quantity","revenue"]),
  purchases:new Set(["number","occurredAt","party","paymentMethod","total","paid","due","product","quantity","unitPrice"]),
  "product-sales":new Set(["product","soldQuantity","soldVolumeMl","currentQuantity","quantityUnit","netSales","purchasedQuantity","purchases","netPurchases","averagePrice","averagePurchasePrice","profit"]),
  stock:new Set(["occurredAt","product","warehouse","unit","movementType","before","change","after","documentNumber"]),
  profit:new Set(["number","occurredAt","product","quantity","revenue","cost","profit","margin","invoiceCount"]),
  debts:new Set(["name","accountType","phone","balance","lastMovement"]),
  "party-ledger":new Set(["occurredAt","party","movementType","documentNumber","description","debit","credit","runningBalance","balanceBefore","balanceChange","balanceAfter","paymentMethod"]),
  financial:new Set(["occurredAt","paymentMethod","movementType","description","incoming","outgoing","party","documentNumber"]),
  expenses:new Set(["occurredAt","title","expenseCategory","expenseCategoryKind","paymentMethod","total","number"]),
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const text = (value: string | null) => (value ?? "").trim();
const escapeRegex = (value:string) => value.replace(/[.*+?^$\{\}()|[\]\\]/g, "\\$&");
const n = (value: unknown) => Number(value ?? 0);
const isoDate = (value: string, next = false) => { const date = new Date(`${value}T00:00:00.000Z`); if (Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== value) throw new Error("التاريخ غير صالح"); if (next) date.setUTCDate(date.getUTCDate() + 1); return date; };

export function parseReportFilters(url: URL): ReportFilters {
  const type = text(url.searchParams.get("type")) as ReportType;
  if (!TYPES.includes(type)) throw new Error("نوع التقرير غير صالح");
  const from = text(url.searchParams.get("from")), to = text(url.searchParams.get("to"));
  const allTime = url.searchParams.get("allTime") === "true", unpaged = url.searchParams.get("unpaged") === "true";
  if (type !== "debts" && !allTime && (!DATE.test(from) || !DATE.test(to))) throw new Error("الفترة مطلوبة");
  if (from && to && isoDate(from) > isoDate(to)) throw new Error("بداية الفترة يجب ألا تتجاوز نهايتها");
  if (from && to && (isoDate(to).valueOf() - isoDate(from).valueOf()) / 86400000 > 3660) throw new Error("الفترة طويلة جدًا");
  const page = Number(url.searchParams.get("page") ?? 1), pageSize = Number(url.searchParams.get("pageSize") ?? 100);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200) throw new Error("إعدادات الصفحة غير صالحة");
  const pick = <T extends string>(key: string, allowed: T[], fallback?: T) => { const value = text(url.searchParams.get(key)); if (!value) return fallback; if (!allowed.includes(value as T)) throw new Error(`الفلتر ${key} غير صالح`); return value as T; };
  const sortKey=text(url.searchParams.get("sortKey"))||undefined;
  if(sortKey&&!REPORT_SORT_KEYS[type].has(sortKey))throw new Error("حقل ترتيب التقرير غير صالح");
  const movementMode = type === "financial" ? pick("movementMode", ["cash", "notes"]) : undefined;
  const notesMode = movementMode === "notes";
  const sourceValues = type === "financial" && !notesMode ? [...new Set(url.searchParams.getAll("movementSource"))] : [];
  const noSources = sourceValues.length === 1 && sourceValues[0] === NO_FINANCIAL_MOVEMENT_SOURCES;
  const movementSources = noSources ? [] : sourceValues as FinancialMovementSource[];
  if (movementSources.some(source => !FINANCIAL_MOVEMENT_SOURCES.includes(source))) throw new Error("مصدر الحركة المالية غير صالح");
  return { type, from: from || undefined, to: to || undefined, allTime, unpaged, partyId: text(url.searchParams.get("partyId")) || undefined, partyType: pick("partyType", ["employee", "customer", "supplier", "trader"]), productId: text(url.searchParams.get("productId")) || undefined, categoryId: text(url.searchParams.get("categoryId")) || undefined, paymentAccountId: notesMode ? undefined : text(url.searchParams.get("paymentAccountId")) || undefined, movementType: notesMode ? undefined : text(url.searchParams.get("movementType")) || undefined, ...(movementMode ? { movementMode } : {}), ...(sourceValues.length ? { movementSources } : {}), direction: pick("direction", ["in", "out"]), groupBy: pick("groupBy", ["invoice", "product"], "invoice"), sortBy: pick("sortBy", ["quantity", "sales", "name", "profit"], "quantity"), sortKey, sortDirection:sortKey?pick("sortDirection",["asc","desc"],"asc"):undefined, debtSide: pick("debtSide", ["receivable", "payable", "clear"]), expenseCategoryId:type==="expenses"?(text(url.searchParams.get("expenseCategoryId"))||undefined):undefined, expenseCategoryKind:type==="expenses"?pick("expenseCategoryKind",["recurring","nonrecurring"]):undefined, search: text(url.searchParams.get("search")) || undefined, page, pageSize };
}

/** Stored timestamps are canonical ISO strings, so lexical boundaries are exact and
 * supported by both the SQLite adapter and the former document store. */
const matchDate = (f: ReportFilters): Document => f.allTime ? {} : ({ occurredAt: {
  $gte: isoDate(f.from!).toISOString(),
  $lt: isoDate(f.to!, true).toISOString(),
} });

function matchFinancialMovementDate(f: ReportFilters): Document {
  return f.allTime ? {} : financialMovementDateCondition(f.from, f.to, accountingDatedFinancialKinds);
}
/** Explicit accounting dates are filterable even when the save happened outside the period. */
async function accountingDocuments(db: Db, f: ReportFilters, query: Document): Promise<Document[]> {
  const candidates = f.allTime ? query : { $and: [query, { $or: [matchDate(f), {
    invoiceDateVersion: 1, kind: { $in: ["sale", "purchase"] }, businessDate: { $gte: f.from, $lte: f.to },
  }, { operationDateVersion: 1, businessDate: { $gte: f.from, $lte: f.to } }] }] };
  const rows = await db.collection("documents").find(candidates).toArray();
  return f.allTime ? rows : rows.filter(document => {
    const day = invoiceEffectiveDay(document);
    return day >= f.from! && day <= f.to!;
  });
}
const accountingDocumentSortKey = (document: Document) => accountingDateSortKey({ businessDate: invoiceEffectiveDay(document), occurredAt: document.occurredAt });
const reportAccountingSortKey = (row: ReportRow) => accountingDateSortKey({ businessDate: row.businessDate, occurredAt: row.occurredAt });
const pagination = (totalRows: number, f: ReportFilters) => ({ page: f.unpaged ? 1 : f.page, pageSize: f.unpaged ? totalRows : f.pageSize, totalRows, totalPages: f.unpaged ? 1 : Math.max(1, Math.ceil(totalRows / f.pageSize)) });
const slice = <T>(rows: T[], f: ReportFilters) => f.unpaged ? rows : rows.slice((f.page - 1) * f.pageSize, f.page * f.pageSize);
const pageCursor = (cursor: FindCursor<Document>, f: ReportFilters) => f.unpaged ? cursor : cursor.skip((f.page - 1) * f.pageSize).limit(f.pageSize);
const compareReportValue=(a:unknown,b:unknown)=>{if(a==null&&b==null)return 0;if(a==null)return 1;if(b==null)return-1;if(typeof a==="number"&&typeof b==="number")return a-b;const x=String(a),y=String(b);return x.localeCompare(y,undefined,{numeric:true,sensitivity:"base"})};
const sortReportRows=<T extends ReportRow>(rows:T[],f:ReportFilters)=>{if(!f.sortKey)return rows;const direction=f.sortDirection==="desc"?-1:1,key=f.sortKey;return [...rows].sort((a,b)=>compareReportValue(key==="occurredAt"?reportAccountingSortKey(a):a[key],key==="occurredAt"?reportAccountingSortKey(b):b[key])*direction)};
const pageReportRows=<T>(rows:T[],f:ReportFilters)=>f.unpaged?rows:rows.slice((f.page-1)*f.pageSize,f.page*f.pageSize);
const accountRoleRank: Record<string, number> = { employee: 0, customer: 1, supplier: 2, trader: 3 };
const groupAccountRows = (rows: ReportRow[]) => rows.sort((left, right) =>
  (accountRoleRank[String(left.partyType)] ?? 3) - (accountRoleRank[String(right.partyType)] ?? 3) ||
  compareReportValue(left.name, right.name));

function payrollExpenseDocuments(documents: Document[], filters: ReportFilters): Document[] {
  const byId = new Map(documents.map(document => [String(document.id), document]));
  return payrollExpenseEntries(documents).filter(entry => entry.total !== 0).flatMap(entry => {
    const document = byId.get(entry.documentId);
    if (!document || (!filters.allTime && (entry.businessDate < filters.from! || entry.businessDate > filters.to!))) return [];
    if (filters.paymentAccountId && document.paymentMethod !== filters.paymentAccountId) return [];
    if (filters.productId || filters.categoryId || (filters.expenseCategoryId && filters.expenseCategoryId !== "__uncategorized")) return [];
    return [{ ...document, total: entry.total, paidTotal: document.kind === "employee-payment" ? entry.total : 0,
      dueTotal: 0, title: String(document.title ?? entry.employeeName), payrollExpenseAmount: entry.total }];
  });
}
type ProductScope = Set<string> | null;
const lineMatches = (line: Document, f: ReportFilters, categoryScope: ProductScope = null) => (!f.productId || String(line.productId) === f.productId) && (!categoryScope || categoryScope.has(String(line.productId)));
const productConstraint = (f: ReportFilters, categoryScope: ProductScope) => f.productId || (categoryScope ? { $in: [...categoryScope] } : undefined);

export const OPERATING_FINANCIAL_TYPES = new Set(["sale", "purchase", "decant-sale", "decant-purchase", "expense", "employee-payment", "party-receipt", "party-payment"]);
export const financialMovementKind = (type: unknown) => { const value=String(type??""); if(value==="decant-sale"||value.startsWith("sale:"))return "sale"; if(value==="decant-purchase"||value.startsWith("purchase:"))return "purchase"; return value; };
export const isOperatingFinancialMovement = (type: unknown) => OPERATING_FINANCIAL_TYPES.has(financialMovementKind(type));

const financialSourcesByKind = new Map<string, FinancialMovementSource>([
  ["sale", "sale"], ["purchase", "purchase"], ["expense", "expense"], ["employee-payment", "employee"],
  ["manual-deposit", "manual-deposit"], ["manual-withdrawal", "manual-withdrawal"],
  ["transfer-in", "transfer"], ["transfer-out", "transfer"],
  ["opening-balance", "opening-balance"], ["opening-balance-correction", "opening-balance"], ["balance-correction", "opening-balance"],
]);
const partyFinancialKinds = new Set(["party-receipt", "party-payment"]);
const partyFinancialSources = new Set<FinancialMovementSource>(["customer", "supplier", "trader", "other"]);
const movementPartyId = (movement: Document, document?: Document) => String(movement.partyId || document?.partyId || "");

async function financialAccountReferences(db: Db, selected: string): Promise<string[]> {
  const accounts = db.collection("paymentAccounts");
  const account = (await accounts.findOne({ id: selected })) ?? (await accounts.findOne({ code: selected }));
  if (!account) return [selected];

  const id = String(account.id ?? account._id ?? selected);
  const code = String(account.code ?? "");
  if (!code || code === id) return [id];
  // Prefer a stored account ID when a different account uses that same value as its code.
  return (await accounts.findOne({ id: code })) ? [id] : [id, code];
}

async function filterFinancialSources(db: Db, movements: Document[], sources: readonly FinancialMovementSource[], linkedById: ReadonlyMap<string, Document>) {
  const selected = new Set(sources);
  const needsParties = sources.some(source => partyFinancialSources.has(source));
  const partyIds = needsParties ? [...new Set(movements.filter(row => partyFinancialKinds.has(String(row.type)))
    .map(row => movementPartyId(row, linkedById.get(String(row.documentId)))).filter(Boolean))] : [];
  const parties = partyIds.length
    ? await db.collection("parties").find({ $or: [{ id: { $in: partyIds } }, { _id: { $in: partyIds } }] })
      .project({ id: 1, _id: 1, partyType: 1 }).toArray()
    : [];
  const sourcesByPartyId = new Map(parties.map(party => [String(party.id ?? party._id), resolvePartyType(party)]));
  return movements.filter(row => {
    const kind = financialMovementKind(row.type);
    const document = linkedById.get(String(row.documentId));
    if (kind === "expense" && document?.ownerId && selected.has("owner")) return true;
    if (partyFinancialKinds.has(kind)) {
      const role = sourcesByPartyId.get(movementPartyId(row, document)) ?? row.partyType ?? document?.partyType;
      return selected.has(role === "customer" || role === "supplier" || role === "trader" ? role : "other");
    }
    return selected.has(financialSourcesByKind.get(kind) ?? "other");
  });
}

type Cost = { unit: number | null; source: "snapshot" | "historical-purchase" | "historical-opening" | "unknown" };

/** Applies persisted legacy sale adjustments read-only so historical accounting remains stable. */
async function saleFacts(db: Db, documents: Document[], f: ReportFilters, categoryScope: ProductScope = null) {
  const facts: ReportRow[] = [];
  const productIds = [...new Set(documents.flatMap(document => ((document.lines ?? []) as Document[]).map(line => String(line.productId ?? "")).filter(Boolean)))];
  const parentIds = [...new Set(documents.filter(document => document.kind === "return" && document.parentDocumentId).map(document => String(document.parentDocumentId)))];
  const editedSaleIds = documents.filter(document => document.kind === "sale" && Number(document.revision) > 0 &&
    (document.lines ?? []).some((line: Document) => reportCostNumber(line.costAtSale) === null)).map(document => String(document.id));
  const [identityRows, parentRows, purchaseRows, openingRows, editedStockRows] = await Promise.all([
    db.collection("products").find({id:{$in:productIds}}).project({id:1,name:1,sku:1,perfumeStockUnit:1,legacyDecantUnitMl:1}).toArray(),
    db.collection("documents").find({id:{$in:parentIds}}).project({id:1,kind:1,occurredAt:1}).toArray(),
    productIds.length ? db.collection("documents").find({kind:{$in:[...PURCHASE_KINDS]},"lines.productId":{$in:productIds}}).project({status:1,occurredAt:1,sequence:1,lines:1}).toArray() : Promise.resolve([]),
    productIds.length ? db.collection("documents").find({kind:"adjustment","lines.productId":{$in:productIds}}).project({status:1,number:1,openingCorrection:1,openingStockAfter:1,openingCostAfter:1,occurredAt:1,sequence:1,lines:1}).toArray() : Promise.resolve([]),
    editedSaleIds.length ? db.collection("stockMovements").find({ documentId: { $in: editedSaleIds }, type: { $in: ["sale", "sale-edit"] } }).project({ documentId: 1, productId: 1, type: 1 }).toArray() : Promise.resolve([]),
  ]);
  const lineKey = (documentId: unknown, productId: unknown) => JSON.stringify([documentId, productId]);
  const originalDebits = new Set<string>(), editedDebits = new Set<string>();
  for (const row of editedStockRows) (row.type === "sale" ? originalDebits : editedDebits).add(lineKey(row.documentId, row.productId));
  const identities = new Map(identityRows.map(product => [String(product.id),product])), parents = new Map(parentRows.map(document => [String(document.id),document]));
  const purchases = new Map<string,HistoricalReportCost[]>(), openings = new Map<string,HistoricalReportCost[]>();
  for (const [documents, target] of [[purchaseRows,purchases],[openingRows,openings]] as const) for (const document of documents) {
    if (target === openings && !(document.openingCorrection === true || String(document.number ?? "").startsWith("OPEN-"))) continue;
    for (const line of (document.lines ?? []) as Document[]) {
      const key=String(line.productId);if(!productIds.includes(key))continue;
      let value = document.status === "posted" ? line.unitPrice : null;
      if (target === openings && document.status === "posted") {
        if (document.openingCostAfter !== undefined) value = document.openingCostAfter;
        if ((reportCostNumber(document.openingStockAfter === undefined ? line.quantity : document.openingStockAfter) ?? 0) <= 0) value = null;
      }
      const rows=target.get(key)??[];rows.push({at:String(document.occurredAt),sequence:Number(document.sequence??0),value});target.set(key,rows);
    }
  }
  for (const document of documents) {
    const parent=parents.get(String(document.parentDocumentId));
    if(document.kind === "return" && isPurchaseKind(parent?.kind))continue;
    const sign=document.kind === "return" ? -1 : 1;
    const costDate=document.kind === "return" ? String(parent?.occurredAt??document.occurredAt) : String(document.occurredAt);
    for (const [lineIndex, line] of (reportNetLines(document) as Document[]).entries()) {
      if(!lineMatches(line,f,categoryScope))continue;
      const snapshot=reportCostNumber(line.costAtSale),purchase=latestReportCost(purchases.get(String(line.productId))??[],costDate),opening=latestReportCost(openings.get(String(line.productId))??[],costDate);
      const key = lineKey(document.id, line.productId), addedInEdit = editedDebits.has(key) && !originalDebits.has(key);
      const cost:Cost=snapshot!==null?{unit:snapshot,source:"snapshot"}:addedInEdit?{unit:null,source:"unknown"}:purchase.present?{unit:purchase.cost,source:purchase.cost===null?"unknown":"historical-purchase"}:opening.cost!==null?{unit:opening.cost,source:"historical-opening"}:{unit:null,source:"unknown"};
      const savedProfit=(typeof line.grossProfit==="number"||(typeof line.grossProfit==="string"&&line.grossProfit.trim()!==""))?Number(line.grossProfit):NaN;
      const rawRevenue=reportCostNumber((document.lines as Document[])[lineIndex]?.lineTotal),savedTotalCost=n(line.quantity)*(snapshot??0);
      // Some retired returns copied the whole sale line while their saved profit
      // represented only a partial adjustment. Never confirm a fabricated return
      // cost/profit when that snapshot contradicts both raw and net line math.
      const returnConflict=document.kind==="return"&&snapshot!==null&&rawRevenue!==null&&Number.isFinite(savedProfit)&&Math.abs(savedProfit-(rawRevenue-savedTotalCost))>1e-6&&Math.abs(savedProfit-(n(line.lineTotal)-savedTotalCost))>1e-6;
      const revenue=sign*n(line.lineTotal),quantity=sign*n(line.quantity),costKnown=cost.unit!==null&&!returnConflict,cogs=sign*n(line.quantity)*(cost.unit??0),profit=revenue-cogs;
      const identity=identities.get(String(line.productId)),productText=String(identity?.name??line.description??"").trim(),productMissing=!productText,sku=String(identity?.sku??line.sku??"").trim()||"—";
      facts.push({id:String(document.id)+"-"+String(line.id),documentId:String(document.id),parentDocumentId:String(document.parentDocumentId??""),number:displayDocumentNumber(document),occurredAt:String(document.occurredAt),...invoiceReportingFields(document),party:String(document.partyName??"بيع مباشر"),partyId:String(document.partyId??""),paymentMethod:String(document.paymentMethod??""),...tenderFields(document),productId:String(line.productId),product:productText||"منتج غير متاح",productMissing,sku,quantity,liquidQuantityMl:identity?.perfumeStockUnit==="ml"?sign*lineLiquidMl(line as {quantity:number},identity):null,unitPrice:n(line.unitPrice),revenue,cost:cogs,profit,margin:revenue?profit/revenue*100:0,costKnown,costSource:cost.source,unknownRevenue:costKnown?0:Math.abs(revenue)});
    }
  }
  return facts;
}

function profitSummary(facts: ReportRow[]) {
  const revenue = facts.reduce((sum, row) => sum + n(row.revenue), 0), cost = facts.reduce((sum, row) => sum + n(row.cost), 0), profit = facts.reduce((sum, row) => sum + n(row.profit), 0);
  return { revenue, cost, profit, margin: revenue ? profit / revenue * 100 : 0, costKnown: facts.every(row => row.costKnown !== false), unknownRevenue: facts.reduce((sum, row) => sum + n(row.unknownRevenue), 0) };
}

/** One accounting basis for the ordinary overview and the read-only owner projection. */
function overviewPeriodPerformance(facts: ReportRow[], commercial: Document[], inventoryLoss: number, inventoryGain: number, payroll: { reserveChange: number; accrualPeriod: number }) {
  const profit = profitSummary(facts);
  const expenses = commercial.filter(document => ["expense", "employee-payment", "employee-accrual"].includes(String(document.kind))).reduce((sum, document) => sum + n(document.total), 0);
  const netOperatingResult = profit.profit - expenses - inventoryLoss + inventoryGain;
  // Wages affect profit when earned. Cash drawings/refunds remain in expenses;
  // closing an old worker liability cannot create operating profit or owner shares.
  const ordinaryExpenses = commercial.filter(document => document.kind === "expense").reduce((sum, document) => sum + n(document.total), 0);
  const workersProfitExpense = payroll.accrualPeriod;
  return { salesProfit: profit.profit, costKnown: profit.costKnown, unknownRevenue: profit.unknownRevenue, expenses, ordinaryExpenses, inventoryLoss, inventoryGain, netOperatingResult, workersReserveChange: payroll.reserveChange, workersProfitExpense, ownerAvailableProfit: profit.profit - ordinaryExpenses - inventoryLoss + inventoryGain - workersProfitExpense };
}

/** Current expired stock is a non-cash inventory exposure: reporting never mutates stock or accounts. */
async function expiredInventoryLoss(db: Db) {
  const today = new Date().toISOString().slice(0, 10);
  const products = await productsWithCurrentCosts(db, await db.collection("products").find({ expiryDate: { $type: "string", $lt: today }, isArchived: { $ne: true } }).toArray());
  return products.reduce((total, product) => {
    if (!isProductExpired(product, today)) return total;
    const remaining = Object.values((product.stocks ?? {}) as Record<string, number>).reduce((sum, quantity) => sum + Math.max(0, n(quantity)), 0);
    const cost = inventoryUnitCost(product);
    return total + remaining * cost;
  }, 0);
}

function tenderFields(doc:Document):Record<string,string>{
  return Array.isArray(doc.tenders)&&doc.tenders.length>1?{splitSettlement:JSON.stringify(doc.tenders.map(t=>[t.method,t.amount]))}:{};
}

async function decantInventoryEffects(db: Db, f: ReportFilters, categoryScope: ProductScope = null) {
  const query: Document = { kind: "adjustment", status: "posted", perfumeStockOperationType: { $in: ["consumption", "reconciliation", "bottle-reconciliation"] } };
  const constraint = productConstraint(f, categoryScope);
  if (constraint) query["lines.productId"] = constraint;
  const rows = await accountingDocuments(db, f, query);
  const effects={loss:[] as import("../app/report-types").InventoryEffectRow[],gain:[] as import("../app/report-types").InventoryEffectRow[]};
  for(const document of rows){
    // New liquid quantity corrections never recognize profit/loss. Historical
    // unmarked reconciliations retain their original financial snapshots.
    if(document.perfumeStockOperationType==="reconciliation"&&document.perfumeStockTreatment==="quantity-correction")continue;
    const operationProductId = String(document.decantProductId ?? "");
    const operationMatches = (!f.productId || operationProductId === f.productId) && (!categoryScope || categoryScope.has(operationProductId));
    for(const [key,field] of [["loss","inventoryLoss"],["gain","inventoryGain"]] as const){
      const value=!constraint||operationMatches?n(document[field]):((document.lines??[]) as Document[]).filter(line=>lineMatches(line,f,categoryScope)).reduce((sum,line)=>sum+n(line[field]),0);
      if(value>0)effects[key].push({documentId:String(document.id),number:displayDocumentNumber(document),occurredAt:String(document.occurredAt),operation:String(document.perfumeStockOperationType),product:String(document.perfumeLotBefore?.sourceProductName??document.lines?.[0]?.description??""),warehouse:String(document.warehouseName??""),reason:String(document.note||document.title||""),value});
    }
  }
  return effects;
}

function productInventoryValueInWarehouse(product: Document, warehouseId: string) {
  if (product.perfumeForm === "decant" && Array.isArray(product.perfumeLots) && product.perfumeLots.length > 0) {
    return (product.perfumeLots as Document[]).reduce((sum, lot) =>
      sum + Math.max(0, n((lot.stocks as Document | undefined)?.[warehouseId])) * Math.max(0, n(lot.liquidUnitCost ?? lot.landedUnitCost)), 0);
  }
  return n((product.stocks as Document | undefined)?.[warehouseId]) * inventoryUnitCost({
    lastPurchaseCost:Number.isFinite(product.lastPurchaseCost)?n(product.lastPurchaseCost):null,
    openingCost:Number.isFinite(product.openingCost)?n(product.openingCost):null,
    legacyOpeningCost:Number.isFinite(product.legacyOpeningCost)?n(product.legacyOpeningCost):null,
  });
}

async function directDocuments(db: Db, f: ReportFilters, kind: string | readonly string[], categoryScope: ProductScope = null) {
  const dated = (typeof kind === "string" ? [kind] : kind).some(value => isSaleKind(value) || isPurchaseKind(value));
  const query: Document = { kind: Array.isArray(kind) ? { $in: [...kind] } : kind, status: "posted", ...(dated ? {} : matchDate(f)) };
  if (f.paymentAccountId) {
    if (dated) {
      const ids=await financialAccountReferences(db,f.paymentAccountId);
      query.$or=[{paymentMethod:{$in:ids}},{"tenders.method":{$in:ids}}];
    } else query.paymentMethod=f.paymentAccountId;
  }
  const constraint = productConstraint(f, categoryScope);
  if (constraint) query["lines.productId"] = constraint;
  if(f.type==="expenses"&&f.expenseCategoryId){if(f.expenseCategoryId==="__uncategorized")query.$or=[{expenseCategoryId:{$exists:false}},{expenseCategoryId:null},{expenseCategoryId:""}];else query.expenseCategoryId=f.expenseCategoryId;}

  const all = dated ? await accountingDocuments(db, f, query) : await db.collection("documents").find(query).toArray();
  const ordered = [...all].sort((a,b)=>accountingDocumentSortKey(b).localeCompare(accountingDocumentSortKey(a)));
  const totalRows = all.length, rows = f.unpaged ? ordered : ordered.slice((f.page - 1) * f.pageSize, f.page * f.pageSize);
  return { rows, all, ordered, totalRows };
}

async function buildFinancialNotesReport(db: Db, f: ReportFilters): Promise<ReportResponse> {
  const kinds = f.direction === "in" ? SALE_KINDS : f.direction === "out" ? PURCHASE_KINDS : [...SALE_KINDS, ...PURCHASE_KINDS];
  const [documents, parties] = await Promise.all([
    accountingDocuments(db, f, { kind: { $in: kinds }, status: "posted", dueTotal: { $gt: 0 } }),
    db.collection("parties").find().project({ id: 1, _id: 1, name: 1, isArchived: 1, receivable: 1, payable: 1 }).toArray(),
  ]);
  const partyNames = new Map(parties.map(party => [String(party.id ?? party._id), String(party.name ?? "")]));
  let periodReceivable = 0, periodPayable = 0;
  const allRows: ReportRow[] = [];
  for (const document of documents) {
    // Legacy imports may record partial credit against a real payment account.
    const due = n(document.dueTotal);
    if (!Number.isFinite(due) || due <= 0) continue;
    const sale = isSaleKind(document.kind);
    if (sale) periodReceivable += due;
    else periodPayable += due;
    const partyId = String(document.partyId ?? "");
    const note = statementNote(document);
    allRows.push({
      id: String(document.id), documentId: String(document.id), documentNumber: displayDocumentNumber(document),
      occurredAt: String(document.occurredAt), ...invoiceReportingFields(document),
      movementType: sale ? "sale" : "purchase", partyId,
      party: partyNames.get(partyId) || String(document.partyName ?? ""),
      incoming: sale ? due : 0, outgoing: sale ? 0 : due,
      note, description: note,
    });
  }
  // Party payments settle the account as a whole. Invoice dueTotal remains the
  // amount originally put on credit, so use the live party balances for amounts still owed.
  let receivable = 0, payable = 0;
  for (const party of parties) {
    if (party.isArchived === true) continue;
    const balance = n(party.receivable) - n(party.payable);
    if (!Number.isFinite(balance)) continue;
    receivable += Math.max(balance, 0);
    payable += Math.max(-balance, 0);
  }
  const ordered = sortReportRows(allRows, f.sortKey ? f : { ...f, sortKey: "occurredAt", sortDirection: "desc" });
  return { report: "financial", from: f.from ?? null, to: f.to ?? null,
    summary: { periodReceivable, periodPayable, receivable, payable },
    rows: pageReportRows(ordered, f), meta: pagination(allRows.length, f) };
}

export async function buildReport(db: Db, f: ReportFilters, options: { overviewPerformanceOnly?: boolean } = {}): Promise<ReportResponse> {
  if (f.type === "financial" && f.movementMode === "notes") return buildFinancialNotesReport(db, f);
  const performanceOnly = f.type === "overview" && options.overviewPerformanceOnly === true;
  const payrollDocuments = ["overview", "expenses"].includes(f.type)
    ? await db.collection("documents").find({ kind: { $in: ["employee-opening", "employee-accrual", "employee-payment", "employee-closure"] } }).toArray()
    : [];
  const salaryExpenses = payrollExpenseDocuments(payrollDocuments, f);
  const categoryScope: ProductScope = f.categoryId ? new Set((await db.collection("products").find({ categoryId: f.categoryId }).project({ id: 1 }).toArray()).map(product => String(product.id))) : null;
  const constraint = productConstraint(f, categoryScope), hasProductFilter = Boolean(f.productId || f.categoryId);
  const expiryLoss = !performanceOnly && ["stock", "profit", "overview"].includes(f.type) ? await expiredInventoryLoss(db) : 0;
  const inventoryEffects=["profit","overview"].includes(f.type)?await decantInventoryEffects(db,f,categoryScope):{loss:[],gain:[]};
  const inventoryLoss=inventoryEffects.loss.reduce((sum,row)=>sum+row.value,0),inventoryGain=inventoryEffects.gain.reduce((sum,row)=>sum+row.value,0);
  const commerceReport=["sales","purchases","profit","product-sales","overview"].includes(f.type);
  const legacyReturns:Document[]=commerceReport?await db.collection("documents").find({kind:"return",status:"posted",...matchDate(f),...(constraint?{"lines.productId":constraint}:{}),...(f.paymentAccountId?{paymentMethod:f.paymentAccountId}:{})}).toArray():[];
  const parentKinds=new Map((legacyReturns.length?await db.collection("documents").find({id:{$in:legacyReturns.map(document=>String(document.parentDocumentId??""))}}).project({id:1,kind:1}).toArray():[]).map(document=>[String(document.id),String(document.kind)]));
  const purchaseReturn=(document:Document)=>document.kind==="return"&&isPurchaseKind(parentKinds.get(String(document.parentDocumentId)));
  const saleDocument=(document:Document)=>isSaleKind(document.kind)||(document.kind==="return"&&!purchaseReturn(document));
  const purchaseDocument=(document:Document)=>isPurchaseKind(document.kind)||purchaseReturn(document);
  const netValue=(document:Document)=>hasProductFilter?reportNetLines(document).filter(line=>lineMatches(line,f,categoryScope)).reduce((sum,line)=>sum+n(line.lineTotal),0):n(document.total);
  const purchaseSign=(document:Document)=>purchaseReturn(document)?-1:1;
  if (f.type === "sales") {
    const sales=await directDocuments(db,f,SALE_KINDS,categoryScope);
    const summaryFacts=await saleFacts(db,[...sales.all,...legacyReturns.filter(saleDocument)],f,categoryScope),totals=profitSummary(summaryFacts);
    const summary={count:sales.totalRows,grossSales:sales.all.reduce((sum,document)=>sum+netValue(document),0),netSales:totals.revenue,cost:totals.cost,profit:totals.profit,margin:totals.margin,costKnown:totals.costKnown,unknownRevenue:totals.unknownRevenue,paid:sales.all.reduce((sum,document)=>sum+n(document.paidTotal),0),due:sales.all.reduce((sum,document)=>sum+n(document.dueTotal),0)};
    if (f.groupBy === "product") {
      const grouped = new Map<string, SalesByProductReportRow>();
      for (const fact of summaryFacts) {
        const productId = String(fact.productId), liquid = typeof fact.liquidQuantityMl === "number" && Number.isFinite(fact.liquidQuantityMl);
        const row = grouped.get(productId) ?? { id: productId, productId, product: String(fact.product), sku: String(fact.sku ?? "—"), productMissing: fact.productMissing === true, quantity: 0, quantityUnit: liquid ? "ml" : "piece", revenue: 0 };
        row.quantity += n(liquid ? fact.liquidQuantityMl : fact.quantity);
        row.revenue += n(fact.revenue);
        grouped.set(productId, row);
      }
      const allRows = [...grouped.values()], ordered = sortReportRows(allRows, f.sortKey ? f : { ...f, sortKey: "product", sortDirection: "asc" });
      const hasVolumeUnits = allRows.some(row => row.quantityUnit === "ml"), hasPieceUnits = allRows.some(row => row.quantityUnit === "piece");
      const soldMl = allRows.filter(row => row.quantityUnit === "ml").reduce((sum, row) => sum + row.quantity, 0), soldPieces = allRows.filter(row => row.quantityUnit === "piece").reduce((sum, row) => sum + row.quantity, 0);
      return { report: f.type, from: f.from!, to: f.to!, summary: { ...summary, soldProducts: allRows.length, hasVolumeUnits, hasPieceUnits, soldMl, soldPieces, soldQuantity: hasVolumeUnits && hasPieceUnits ? 0 : hasVolumeUnits ? soldMl : soldPieces }, rows: pageReportRows(ordered, f), meta: pagination(allRows.length, f) };
    }
    const factsByDocument=new Map<string,ReportRow[]>();for(const fact of summaryFacts){const key=String(fact.documentId),rows=factsByDocument.get(key)??[];rows.push(fact);factsByDocument.set(key,rows)}
    const allRows:ReportRow[]=hasProductFilter?sales.ordered.flatMap(document=>factsByDocument.get(String(document.id))??[]):sales.ordered.map(document=>{const p=profitSummary(factsByDocument.get(String(document.id))??[]);return{id:String(document.id),documentId:String(document.id),number:displayDocumentNumber(document),occurredAt:String(document.occurredAt),...invoiceReportingFields(document),party:String(document.partyName??"بيع مباشر"),partyId:String(document.partyId??""),paymentMethod:String(document.paymentMethod??""),...tenderFields(document),total:p.revenue,cost:p.cost,profit:p.profit,margin:p.margin,costKnown:p.costKnown,unknownRevenue:p.unknownRevenue,paid:n(document.paidTotal),due:n(document.dueTotal)}});
    return{report:f.type,from:f.from!,to:f.to!,summary,rows:pageReportRows(sortReportRows(allRows,f),f),meta:pagination(allRows.length,f)};
  }
  if (f.type === "expenses") {
    const [original, categories] = await Promise.all([
      directDocuments(db, f, "expense", categoryScope),
      // Archived definitions still classify historical expenses. Never reclassify
      // by a saved name, which may have been renamed or reused by another category.
      db.collection("expenseCategories").find().toArray(),
    ]);
    const byId = new Map(categories.map(category => [String(category.id), category]));
    const classified = [...original.all, ...salaryExpenses].map(document => {
      const payroll = document.kind === "employee-payment" || document.kind === "employee-accrual";
      const categoryId = payroll ? "" : String(document.expenseCategoryId ?? "");
      const category = categoryId ? byId.get(categoryId) : undefined;
      return { document, categoryId, categoryName: String(category?.name ?? (payroll ? "" : document.expenseCategoryName) ?? ""),
        categoryKind: expenseCategoryKind(category) };
    }).filter(row => !f.expenseCategoryKind || row.categoryKind === f.expenseCategoryKind);
    const partyIds = [...new Set(classified.map(({ document }) => String(document.partyId ?? "")).filter(Boolean))];
    const partyNames = new Map((partyIds.length ? await db.collection("parties").find({ id: { $in: partyIds } }).project({ id: 1, name: 1 }).toArray() : []).map(party => [String(party.id), String(party.name)]));
    const ordered = classified.sort((a, b) => String(b.document.occurredAt).localeCompare(String(a.document.occurredAt)));
    const allRows: ReportRow[] = ordered.map(({ document, categoryId, categoryName, categoryKind }) => ({
      id: String(document.id), documentId: String(document.id), number: displayDocumentNumber(document),
      occurredAt: String(document.occurredAt), ...payrollOperationDates(document), party: String(partyNames.get(String(document.partyId)) ?? document.partyName ?? ""), partyId: String(document.partyId ?? ""),
      employeeId: document.employeeId ? String(document.employeeId) : undefined, paymentMethod: String(document.paymentMethod ?? ""),
      title: String(document.title ?? document.employeeName ?? ""), expenseCategory: categoryName,
      expenseCategoryId: categoryId, expenseCategoryKind: categoryKind,
      total: netValue(document), paid: n(document.paidTotal), due: n(document.dueTotal),
    }));
    const recurringTotal = allRows.filter(row => row.expenseCategoryKind === "recurring").reduce((sum, row) => sum + n(row.total), 0);
    const nonrecurringTotal = allRows.filter(row => row.expenseCategoryKind === "nonrecurring").reduce((sum, row) => sum + n(row.total), 0);
    return { report: f.type, from: f.from!, to: f.to!, summary: {
      count: allRows.length, returnCount: 0, total: recurringTotal + nonrecurringTotal, recurringTotal, nonrecurringTotal,
      quantity: classified.reduce((sum, { document }) => sum + ((document.lines ?? []) as Document[]).filter(line => lineMatches(line, f, categoryScope)).reduce((value, line) => value + n(line.quantity), 0), 0),
      paid: allRows.reduce((sum, row) => sum + n(row.paid), 0), due: allRows.reduce((sum, row) => sum + n(row.due), 0),
    }, rows: pageReportRows(sortReportRows(allRows, f), f), meta: pagination(allRows.length, f) };
  }
  if (f.type === "purchases") {
    const original=await directDocuments(db,f,PURCHASE_KINDS,categoryScope);
    const all=[...original.all,...legacyReturns.filter(purchaseReturn)],ordered=[...all].sort((a,b)=>accountingDocumentSortKey(b).localeCompare(accountingDocumentSortKey(a)));
    const productIds=[...new Set(all.flatMap(document=>((document.lines??[]) as Document[]).map(line=>String(line.productId??"")).filter(Boolean)))];
    const identities=new Map((await db.collection("products").find({id:{$in:productIds}}).project({id:1,name:1,sku:1}).toArray()).map(product=>[String(product.id),product]));
    const partyIds=[...new Set(all.map(document=>String(document.partyId??"")).filter(Boolean))],partyNames=new Map((partyIds.length?await db.collection("parties").find({id:{$in:partyIds}}).project({id:1,name:1}).toArray():[]).map(party=>[String(party.id),String(party.name)]));
    const allRows:ReportRow[]=ordered.flatMap<ReportRow>(document=>{
      const selected=(reportNetLines(document) as Document[]).filter(line=>lineMatches(line,f,categoryScope)),party=String(partyNames.get(String(document.partyId))??document.partyName??""),sign=purchaseSign(document);
      if(hasProductFilter)return selected.map(line=>({id:String(document.id)+"-"+String(line.id??line.productId),documentId:String(document.id),number:displayDocumentNumber(document),occurredAt:String(document.occurredAt),...invoiceReportingFields(document),party,partyId:String(document.partyId??""),product:String(identities.get(String(line.productId))?.name??line.description??"").trim()||"منتج غير متاح",productMissing:!String(identities.get(String(line.productId))?.name??line.description??"").trim(),sku:String(identities.get(String(line.productId))?.sku??line.sku??"—")||"—",quantity:sign*n(line.quantity),unitPrice:n(line.unitPrice),total:sign*n(line.lineTotal)}));
      return[{id:String(document.id),documentId:String(document.id),number:displayDocumentNumber(document),occurredAt:String(document.occurredAt),...invoiceReportingFields(document),party,partyId:String(document.partyId??""),employeeId:document.employeeId?String(document.employeeId):undefined,paymentMethod:String(document.paymentMethod??""),...tenderFields(document),title:String(document.title??document.employeeName??""),expenseCategory:String(document.expenseCategoryName??""),expenseCategoryId:String(document.expenseCategoryId??""),total:sign*n(document.total),paid:sign*n(document.paidTotal),due:sign*n(document.dueTotal)}];
    });
    return{report:f.type,from:f.from!,to:f.to!,summary:{count:original.totalRows,returnCount:all.length-original.totalRows,total:all.reduce((sum,document)=>sum+purchaseSign(document)*netValue(document),0),quantity:all.reduce((sum,document)=>sum+purchaseSign(document)*((document.lines??[]) as Document[]).filter(line=>lineMatches(line,f,categoryScope)).reduce((lineSum,line)=>lineSum+n(line.quantity),0),0),paid:all.reduce((sum,document)=>sum+purchaseSign(document)*n(document.paidTotal),0),due:all.reduce((sum,document)=>sum+purchaseSign(document)*n(document.dueTotal),0)},rows:pageReportRows(sortReportRows(allRows,f),f),meta:pagination(allRows.length,f)};
  }
  if (f.type === "stock") {
    const datedDocumentIds = f.allTime ? [] : await markedStockDocumentIds(db, f.from, f.to);
    const stored = await stockMovementCandidates(db, constraint ? { productId: constraint } : {}, matchDate(f), datedDocumentIds);
    const documentIds = [...new Set(stored.map(row => String(row.documentId ?? "")).filter(Boolean))];
    const projectedDocuments = (await Promise.all(stockReferenceBatches(documentIds).map(ids =>
      db.collection("documents").find({id:{$in:ids}}).project({id:1,number:1,kind:1,title:1,openingCorrection:1,openingStockBefore:1,openingStockAfter:1,perfumeStockOperationType:1,perfumeManagementType:1,perfumeConversionType:1,productArchiveStockClearance:1,settlementSequence:1,voucherPrefix:1,voucherSequence:1,sequence:1,operationDateVersion:1,businessDate:1}).toArray(),
    ))).flat();
    // SQLite's compatibility projection materializes absent keys as undefined.
    // Restore true field presence before provenance classifiers inspect hasOwn.
    const documents=projectedDocuments.map(document=>Object.fromEntries(Object.entries(document).filter(([,value])=>value!==undefined))),documentMap=new Map(documents.map(document=>[String(document.id),document]));
    const productIds = [...new Set(stored.map(row => String(row.productId ?? "")).filter(Boolean))];
    const movementProducts = (await Promise.all(stockReferenceBatches(productIds).map(ids =>
      db.collection("products").find({ id: { $in: ids } }).toArray(),
    ))).flat();
    const movementProductsById = new Map(movementProducts.map(product => [String(product.id), product]));
    const normalizedStored=stored.map(row=>presentVolumeMovement<Record<string, unknown>>({ ...row,
      ...stockMovementOperationDates(row,documentMap.get(String(row.documentId))),
    },movementProductsById.get(String(row.productId)))).filter(row => f.allTime || stockMovementInPeriod(row,f.from,f.to));
    const classified:Array<Record<string,unknown>&{type:string}>=collapseLegacyStockEditMovements(normalizedStored.map(row=>({...row,type:classifyStockMovementType(row.type,documentMap.get(String(row.documentId??"")))}))),all=f.movementType?classified.filter(row=>stockMovementMatchesFilter(row.type,f.movementType)):classified,ordered=[...all].sort((a,b)=>String(b.occurredAt).localeCompare(String(a.occurredAt)));
    const identities = movementProductsById;
    const allRows:ReportRow[]=ordered.map(row=>({id:String(row.id),documentId:String(row.documentId),occurredAt:String(row.occurredAt),...datedOperationFields(row),sku:String(identities.get(String(row.productId))?.sku??row.sku??"—")||"—",product:String(identities.get(String(row.productId))?.name??row.productName??"").trim()||"منتج غير متاح",productMissing:!String(identities.get(String(row.productId))?.name??row.productName??"").trim(),warehouse:String(row.warehouseName),unit:row.quantityUnit==="ml"?"مل":"وحدة",movementType:String(row.type),before:n(row.balanceBefore),change:n(row.quantityDelta),after:n(row.balanceAfter),documentReference:String(row.documentNumber??""),documentNumber:displayStockMovementDocumentNumber(row,documentMap.get(String(row.documentId)))})),rows=pageReportRows(sortReportRows(allRows,f),f),totalRows=allRows.length;
    return {report:f.type,from:f.from!,to:f.to!,summary:{hasVolumeUnits:all.some(row=>row.quantityUnit==="ml"),hasPieceUnits:all.some(row=>row.quantityUnit!=="ml"),incomingMl:all.filter(row=>row.quantityUnit==="ml").reduce((sum,row)=>sum+Math.max(0,n(row.quantityDelta)),0),outgoingMl:all.filter(row=>row.quantityUnit==="ml").reduce((sum,row)=>sum+Math.abs(Math.min(0,n(row.quantityDelta))),0),incomingPieces:all.filter(row=>row.quantityUnit!=="ml").reduce((sum,row)=>sum+Math.max(0,n(row.quantityDelta)),0),outgoingPieces:all.filter(row=>row.quantityUnit!=="ml").reduce((sum,row)=>sum+Math.abs(Math.min(0,n(row.quantityDelta))),0),movements:totalRows,expiredInventoryLoss:expiryLoss,incoming:all.reduce((sum,row)=>sum+Math.max(0,n(row.quantityDelta)),0),outgoing:all.reduce((sum,row)=>sum+Math.abs(Math.min(0,n(row.quantityDelta))),0),netChange:all.reduce((sum,row)=>sum+n(row.quantityDelta),0)},rows,meta:pagination(totalRows,f)};
  }
  if (f.type === "financial") {
    const query:Document={...matchFinancialMovementDate(f),status:{$ne:"reversed"},isReversal:{$ne:true}};if(f.movementType)query.type=f.movementType==="sale"?{$regex:"^(?:sale(?::|$)|decant-sale$)"}:f.movementType==="purchase"?{$regex:"^(?:purchase(?::|$)|decant-purchase$)"}:f.movementType;
    const noSources = f.movementSources?.length === 0;
    if (f.paymentAccountId && !noSources) query.paymentMethod = { $in: await financialAccountReferences(db, f.paymentAccountId) };
    if (f.direction) query.direction = f.direction;
    const candidates = noSources ? [] : await db.collection("financialMovements").find(query).toArray();
    const linkedIds = [...new Set(candidates.map(row => String(row.documentId ?? "")).filter(Boolean))];
    const linked = linkedIds.length ? await db.collection("documents").find({ id: { $in: linkedIds } }).project({id:1,kind:1,number:1,sequence:1,voucherPrefix:1,voucherSequence:1,partyId:1,partyType:1,ownerId:1,operationDateVersion:1,businessDate:1,occurredAt:1,recordedAt:1,createdAt:1,note:1,expenseCategoryId:1,expenseCategoryName:1}).toArray() : [];
    const linkedById = new Map(linked.map(row => [String(row.id), row]));
    const all = f.movementSources?.length ? await filterFinancialSources(db, candidates, f.movementSources, linkedById) : candidates;
    const usesExpenseCategories = all.some(row => financialMovementKind(row.type) === "expense"
      && linkedById.get(String(row.documentId))?.expenseCategoryId != null);
    const expenseCategories = usesExpenseCategories
      ? await db.collection("expenseCategories").find().project({ id: 1, name: 1 }).toArray()
      : [];
    const expenseCategoryNames = new Map(expenseCategories.map(category => [String(category.id), String(category.name ?? "")]));
    const transferReferences = [...new Set(all.filter(isAccountTransferMovement)
      .flatMap(row => [row.documentId, row.transferId]).filter(Boolean).map(String))];
    const transfers = transferReferences.length ? await db.collection("accountTransfers").find({
      $or: [{ documentId: { $in: transferReferences } }, { id: { $in: transferReferences } }, { _id: { $in: transferReferences } }],
    }).toArray() : [];
    const transfersByReference = accountTransfersByDocumentReference(transfers);
    const allRows: ReportRow[] = all.map(row => {
      const transfer = accountTransferForMovement(row, transfersByReference);
      const documentId = String(row.documentId ?? transfer?.documentId ?? transfer?.id ?? "");
      const linked = linkedById.get(String(row.documentId));
      const note = isAccountTransferMovement(row) ? financialTransferStatement(row, transfer, linked) : financialMovementStatement(row, linked);
      const movementType = financialMovementKind(row.type);
      const party = movementType === "expense"
        ? expenseCategoryNames.get(String(linked?.expenseCategoryId ?? "")) || String(linked?.expenseCategoryName ?? "")
        : String(row.employeeName ?? row.partyName ?? "");
      return {
        id: String(row.id), documentId: documentId || undefined, occurredAt: String(row.occurredAt),
        ...financialOperationDates(row, linked), paymentMethod: String(row.paymentMethod ?? ""),
        movementType, partyId: String(row.partyId ?? ""),
        employeeId: row.employeeId ? String(row.employeeId) : undefined,
        partyType: row.employeeId ? "employee" : undefined,
        incoming: row.direction === "in" ? n(row.amount) : 0,
        outgoing: row.direction === "out" ? n(row.amount) : 0,
        party, note, description: note,
        documentNumber: displayFinancialMovementDocumentNumber(row, linked),
        ...(typeof transfer?.fromAccountId === "string" && typeof transfer?.toAccountId === "string"
          ? { fromAccountId: transfer.fromAccountId, toAccountId: transfer.toAccountId }
          : {}),
      };
    });
    const dateDirection = f.sortKey === "occurredAt" && f.sortDirection === "asc" ? 1 : -1;
    const byDate = allRows.map(row => ({ row, key: operationDateSortKey(row) }))
      .sort((left, right) => left.key.localeCompare(right.key) * dateDirection).map(item => item.row);
    const rows = pageReportRows(f.sortKey === "occurredAt" ? byDate : sortReportRows(byDate, f), f), totalRows = allRows.length;
    const operating=all.filter(row=>isOperatingFinancialMovement(row.type)),businessIncoming=operating.filter(row=>row.direction==="in").reduce((sum,row)=>sum+n(row.amount),0),businessOutgoing=operating.filter(row=>row.direction==="out").reduce((sum,row)=>sum+n(row.amount),0),balanceNet=all.reduce((sum,row)=>sum+(row.direction==="in"?n(row.amount):-n(row.amount)),0);
    return {report:f.type,from:f.from!,to:f.to!,summary:{incoming:all.filter(row=>row.direction==="in").reduce((sum,row)=>sum+n(row.amount),0),outgoing:all.filter(row=>row.direction==="out").reduce((sum,row)=>sum+n(row.amount),0),net:balanceNet,businessIncoming,businessOutgoing,businessNet:businessIncoming-businessOutgoing,balanceNet,operatingIncoming:businessIncoming,operatingOutgoing:businessOutgoing,operatingNet:businessIncoming-businessOutgoing},rows,meta:pagination(totalRows,f)};
  }
  if (f.type === "debts") {
    const query:Document={isArchived:{$ne:true}};
    if(f.search){const literal=escapeRegex(f.search);query.$or=[{name:{$regex:literal,$options:"i"}},{phone:{$regex:literal}}]};
    if(f.debtSide==="receivable")query.receivable={$gt:0};if(f.debtSide==="payable")query.payable={$gt:0};if(f.debtSide==="clear")query.$and=[{receivable:{$lte:0}},{payable:{$lte:0}}];
    const [parties, employees] = await Promise.all([
      db.collection("parties").find(query).toArray(),
      db.collection("employees").find(f.search ? { $or: query.$or } : {}).toArray(),
    ]);
    const partyRows: ReportRow[] = parties.map(party => {
      const partyType = resolvePartyType(party), net = n(party.receivable) - n(party.payable);
      return { id:String(party.id), partyId:String(party.id), name:String(party.name), phone:String(party.phone??""),
        partyType, accountType:partyType==="trader"?"تاجر":partyType==="customer"?"عميل":"مورد", balance:Math.abs(net),
        receivable:Math.max(net,0), payable:Math.max(-net,0), lastMovement:String(party.lastMovementAt??"") };
    });
    const employeeRows = employees.filter(employee => employee.isDeleted !== true && (employee.isArchived !== true || n(employee.balance) !== 0)).map(employeeAccountRow).filter(account =>
      (f.debtSide !== "receivable" || n(account.receivable) > 0) &&
      (f.debtSide !== "payable" || n(account.payable) > 0) &&
      (f.debtSide !== "clear" || n(account.balance) === 0));
    const allRows = groupAccountRows([...employeeRows, ...partyRows].filter(account => !f.partyType || account.partyType === f.partyType));
    const rows=pageReportRows(sortReportRows(allRows,f),f),total=allRows.length;
    return{report:f.type,from:null,to:null,summary:{receivable:allRows.reduce((sum,account)=>sum+n(account.receivable),0),payable:allRows.reduce((sum,account)=>sum+n(account.payable),0),net:allRows.reduce((sum,account)=>sum+n(account.receivable)-n(account.payable),0),count:total},rows,meta:pagination(total,f)};
  }
  if (f.type === "party-ledger") {
    if (!f.partyId && !f.partyType) throw new Error("يجب اختيار الطرف");
    const period = f.allTime ? {} : { from: f.from, to: f.to };
    const documentsByOwner = (documents: Document[], key: string) => {
      const grouped = new Map<string, Document[]>();
      for (const document of documents) {
        const owner = String(document[key]), rows = grouped.get(owner) ?? [];
        rows.push(document); grouped.set(owner, rows);
      }
      return grouped;
    };
    let partyType: string, ledgers: Array<{ rows: ReportRow[]; summary: Record<string, string | number | boolean> }>;
    if (f.partyType === "employee") {
      const employees = await db.collection("employees").find(f.partyId ? { id: f.partyId } : {}).toArray();
      if (f.partyId && !employees.length) throw new Error("العامل غير موجود");
      const employeeIds = employees.map(employee => String(employee.id));
      const documents = employeeIds.length ? await db.collection("documents").find({ employeeId: { $in: employeeIds },
        kind: { $in: ["employee-opening", "employee-accrual", "employee-payment", "employee-closure"] } }).toArray() : [];
      const byEmployee = documentsByOwner(documents, "employeeId");
      partyType = "employee";
      ledgers = employees.filter(employee => f.partyId || employee.isDeleted !== true || (byEmployee.get(String(employee.id))?.length ?? 0) > 0)
        .map(employee => buildEmployeeLedger(employee, byEmployee.get(String(employee.id)) ?? [], period));
    } else {
      const query = f.partyId ? { $or: [{ id: f.partyId }, { _id: f.partyId }] } : {};
      const found = await db.collection("parties").find(query).toArray();
      const selected = f.partyId ? (
        found.find(party => party.id === f.partyId) ??
        found.find(party => party.id == null && String(party._id) === f.partyId)
      ) : undefined;
      if (f.partyId && !selected) throw new Error("الطرف غير موجود");
      if (selected && f.partyType && resolvePartyType(selected) !== f.partyType) throw new Error("نوع الطرف غير مطابق للحساب المختار");
      partyType = f.partyType ?? resolvePartyType(selected);
      const scopedParties = selected ? [selected] : found.filter(party => resolvePartyType(party) === partyType);
      // Backups and bootstrap identify these accounts by id, with _id as the legacy fallback.
      const parties = scopedParties.map(party => ({ ...party, id: String(party.id ?? party._id) }));
      const partyIds = parties.map(party => party.id);
      const documents = partyIds.length ? await db.collection("documents").find({ partyId: { $in: partyIds }, status: "posted",
        kind: { $in: [...SALE_KINDS, ...PURCHASE_KINDS, "return", "payment", "offset", "settlement", "party-opening"] } }).toArray() : [];
      const parentIds = [...new Set(documents.filter(document => document.kind === "return" && document.parentDocumentId).map(document => String(document.parentDocumentId)))];
      const paymentIds = documents.filter(document => document.kind === "payment").map(document => String(document.id));
      const [parents, movements] = await Promise.all([
        parentIds.length ? db.collection("documents").find({ id: { $in: parentIds } }).project({ id: 1, kind: 1 }).toArray() : Promise.resolve([]),
        paymentIds.length ? db.collection("financialMovements").find({ documentId: { $in: paymentIds }, type: { $in: ["party-receipt", "party-payment"] },
          status: { $ne: "reversed" }, isReversal: { $ne: true } }).toArray() : Promise.resolve([]),
      ]);
      const parentKinds = new Map<string, string>(parents.map(document => [String(document.id), String(document.kind)]));
      const byParty = documentsByOwner(documents, "partyId"), byDocument = documentsByOwner(movements, "documentId");
      ledgers = parties.map(party => buildPartyLedger(party, byParty.get(party.id) ?? [], parentKinds, byDocument, period));
    }
    const allRows = ledgers.flatMap(ledger => ledger.rows);
    const dateOrder = partyType === "employee" ? reportAccountingSortKey : partyAccountLedgerDateSortKey;
    if (!f.partyId) allRows.sort((left, right) => dateOrder(right).localeCompare(dateOrder(left)) ||
      compareReportValue(left.party, right.party) || compareReportValue(left.partyId, right.partyId));
    // Reuse replay order for a date sort, including the sequence of movements with identical times.
    const sortByLedgerDate = f.sortKey === "occurredAt" && partyType !== "employee";
    const sorted = sortByLedgerDate ? allRows : sortReportRows(allRows, f);
    if (sortByLedgerDate && f.sortDirection === "asc") sorted.reverse();
    return { report: f.type, from: f.from ?? null, to: f.to ?? null,
      summary: combinePartyLedgers(ledgers, partyType, Boolean(f.partyId)),
      rows: pageReportRows(sorted, f), meta: pagination(allRows.length, f) };
  }
  // Read-only compatibility: legacy adjustments remain negative sale facts.
  const overviewCommercial=f.type==="overview"?[...await accountingDocuments(db,f,{kind:{$in:[...SALE_KINDS,"return",...PURCHASE_KINDS,"expense"]},status:"posted"}), ...salaryExpenses]:null;
  const documents=overviewCommercial?overviewCommercial.filter(document=>saleDocument(document)&&(!constraint||(document.lines??[]).some((line:Document)=>lineMatches(line,f,categoryScope)))):[...await accountingDocuments(db,f,{kind:{$in:[...SALE_KINDS]},status:"posted",...(constraint?{"lines.productId":constraint}:{})}),...legacyReturns.filter(saleDocument)],facts=await saleFacts(db,documents,f,categoryScope);
  if (performanceOnly) {
    const employees = await db.collection("employees").find().toArray();
    const payroll = payrollSummary(employees, payrollDocuments, f.allTime ? {} : { from: f.from, to: f.to });
    return { report: "overview", from: f.from ?? null, to: f.to ?? null, summary: overviewPeriodPerformance(facts, overviewCommercial ?? [], inventoryLoss, inventoryGain, payroll), rows: [], meta: pagination(0, f) };
  }
  if(f.type==="product-sales"){
    const purchases=[...await accountingDocuments(db,f,{kind:{$in:[...PURCHASE_KINDS]},status:"posted",...(constraint?{"lines.productId":constraint}:{})}),...legacyReturns.filter(purchaseReturn)];
    const activeWarehouses=new Set((await db.collection("warehouses").find({isArchived:{$ne:true}}).project({_id:1}).toArray()).map(warehouse=>String(warehouse._id)));
    const productQuery:Document={...(f.productId?{id:f.productId}:f.categoryId?{categoryId:f.categoryId}:{})};
    const productRows=await db.collection("products").find(productQuery).project({id:1,sku:1,name:1,stocks:1,perfumeStockUnit:1}).toArray(),map=new Map<string,ReportRow>();
    for(const product of productRows)map.set(String(product.id),{id:String(product.id),productId:String(product.id),sku:String(product.sku??"—")||"—",product:String(product.name??"").trim()||"منتج غير متاح",soldQuantity:0,soldVolumeMl:product.perfumeStockUnit==="ml"?0:null,quantityUnit:product.perfumeStockUnit==="ml"?"ml":"piece",currentQuantity:Object.entries((product.stocks??{}) as Record<string,unknown>).filter(([warehouseId])=>activeWarehouses.has(warehouseId)).reduce((sum,[,quantity])=>sum+n(quantity),0),netSales:0,purchasedQuantity:0,purchases:0,netPurchases:0,averagePrice:0,averagePurchasePrice:0,profit:0,costKnown:true,unknownRevenue:0});
    for(const fact of facts){const key=String(fact.productId),row=map.get(key);if(!row)continue;row.soldQuantity=n(row.soldQuantity)+n(fact.quantity);if(row.quantityUnit==="ml")row.soldVolumeMl=n(row.soldVolumeMl)+n(fact.liquidQuantityMl);row.netSales=n(row.netSales)+n(fact.revenue);row.averagePrice=n(row.soldQuantity)?n(row.netSales)/n(row.soldQuantity):0;row.costKnown=Boolean(row.costKnown)&&Boolean(fact.costKnown);row.profit=n(row.profit)+n(fact.profit);row.unknownRevenue=n(row.unknownRevenue)+n(fact.unknownRevenue)}
    for(const purchase of purchases)for(const line of reportNetLines(purchase) as Document[]){const row=map.get(String(line.productId));if(!row)continue;const sign=purchaseSign(purchase);row.purchasedQuantity=n(row.purchasedQuantity)+sign*n(line.quantity);row.purchases=n(row.purchases)+sign*n(line.lineTotal);row.netPurchases=n(row.purchases);row.averagePurchasePrice=n(row.purchasedQuantity)?n(row.purchases)/n(row.purchasedQuantity):0}
    const allRows=[...map.values()],rows=pageReportRows(sortReportRows(allRows,f),f),hasVolumeUnits=allRows.some(row=>row.quantityUnit==="ml"),hasPieceUnits=allRows.some(row=>row.quantityUnit!=="ml"),remainingMl=allRows.filter(row=>row.quantityUnit==="ml").reduce((sum,row)=>sum+n(row.currentQuantity),0),remainingPieces=allRows.filter(row=>row.quantityUnit!=="ml").reduce((sum,row)=>sum+n(row.currentQuantity),0);return{report:f.type,from:f.from!,to:f.to!,summary:{products:allRows.length,hasVolumeUnits,hasPieceUnits,remainingMl,remainingPieces,quantity:hasVolumeUnits?0:remainingPieces,sales:allRows.reduce((sum,row)=>sum+n(row.netSales),0),purchases:allRows.reduce((sum,row)=>sum+n(row.netPurchases),0),profit:allRows.reduce((sum,row)=>sum+n(row.profit),0),costKnown:facts.every(row=>row.costKnown!==false),unknownRevenue:facts.reduce((sum,row)=>sum+n(row.unknownRevenue),0)},rows,meta:pagination(allRows.length,f)};
  }
  const grouped=new Map<string,ReportRow>();for(const fact of facts){const key=f.groupBy==="product"?String(fact.productId):String(fact.documentId),g=grouped.get(key)??{id:key,documentId:fact.documentId,number:fact.number,occurredAt:fact.occurredAt,businessDate:fact.businessDate,invoiceDateVersion:fact.invoiceDateVersion,recordedAt:fact.recordedAt,productId:fact.productId,product:fact.product,productMissing:fact.productMissing,sku:fact.sku,quantity:0,revenue:0,cost:0,profit:0,unknownRevenue:0,costKnown:true,invoiceIdList:""};g.quantity=n(g.quantity)+n(fact.quantity);g.revenue=n(g.revenue)+n(fact.revenue);g.cost=n(g.cost)+n(fact.cost);g.profit=n(g.profit)+n(fact.profit);g.unknownRevenue=n(g.unknownRevenue)+n(fact.unknownRevenue);g.costKnown=Boolean(g.costKnown)&&Boolean(fact.costKnown);const ids=new Set(String(g.invoiceIdList).split(",").filter(Boolean));ids.add(String(fact.documentId));g.invoiceIdList=[...ids].join(",");g.invoiceCount=ids.size;g.margin=n(g.revenue)?n(g.profit)/n(g.revenue)*100:0;grouped.set(key,g)}const prows=[...grouped.values()].map(row=>{const copy={...row};delete copy.invoiceIdList;return copy}).sort((a,b)=>n(b.profit)-n(a.profit));if(f.type==="profit"){const rows=pageReportRows(sortReportRows(prows,f),f),gross=profitSummary(facts);return{report:f.type,from:f.from!,to:f.to!,inventoryEffects,summary:{...gross,inventoryLoss,inventoryGain,netProfitAfterInventoryLoss:gross.profit-inventoryLoss+inventoryGain,expiredInventoryLoss:expiryLoss},rows,meta:pagination(prows.length,f)}};
  // Overview totals include legacy effects, while the invoice list below hides that retired kind.
  const commercial=overviewCommercial??await accountingDocuments(db,f,{kind:{$in:[...SALE_KINDS,"return",...PURCHASE_KINDS,"expense","employee-payment"]},status:"posted"});
  // These collections are intentionally unfiltered by the report period: the lower
  // overview is a current position snapshot, while `commercial` remains period-bound.
  const [parties,accounts,products,warehouses,employees]=await Promise.all([
    db.collection("parties").find({isArchived:{$ne:true}}).sort({name:1}).toArray(),
    db.collection("paymentAccounts").find({isArchived:{$ne:true}}).sort({createdAt:1,name:1}).toArray(),
    // Archived products remain here because their on-hand stock still has value.
    db.collection("products").find().toArray().then(rows => productsWithCurrentCosts(db, rows)),
    db.collection("warehouses").find().sort({createdAt:1,name:1}).toArray(),
    db.collection("employees").find().toArray(),
  ]);
  const factsByDocument=new Map<string,{revenue:number;cost:number;profit:number;costKnown:boolean;unknownRevenue:number}>();for(const fact of facts){const key=String(fact.documentId),current=factsByDocument.get(key)??{revenue:0,cost:0,profit:0,costKnown:true,unknownRevenue:0};current.revenue+=n(fact.revenue);current.cost+=n(fact.cost);current.profit+=n(fact.profit);current.costKnown=current.costKnown&&fact.costKnown!==false;current.unknownRevenue+=n(fact.unknownRevenue);factsByDocument.set(key,current)}
  const kindRank:Record<string,number>={sale:0,"decant-sale":1,purchase:2,"decant-purchase":3,expense:4,"employee-payment":5,"employee-accrual":6};
  const invoices=commercial.filter(d=>d.kind!=="return").map(d=>{const kind=String(d.kind) as "sale"|"decant-sale"|"purchase"|"decant-purchase"|"expense"|"employee-payment"|"employee-accrual",value=netValue(d),saleFact=factsByDocument.get(String(d.id)),saleLike=isSaleKind(kind);return{id:String(d.id),documentId:String(d.id),employeeId:d.employeeId?String(d.employeeId):undefined,kind,type:kind==="decant-sale"?"فاتورة التقسيمات":kind==="decant-purchase"?"فاتورة شراء زجاج التقسيمات":kind==="sale"?"فاتورة بيع":kind==="purchase"?"فاتورة شراء":kind==="employee-payment"?value<0?"استرداد مصروف عامل":"مصروف عامل":kind==="employee-accrual"?"استحقاق عامل":"فاتورة مصروفات",number:displayDocumentNumber(d),sequence:Number.isSafeInteger(Number(d.sequence))&&n(d.sequence)>0?n(d.sequence):null,occurredAt:String(d.occurredAt),...invoiceReportingFields(d),...payrollOperationDates(d),invoiceValue:value,cost:saleLike?(saleFact?.cost??0):value,profit:saleLike?(saleFact?.profit??value):null,costKnown:saleLike?(saleFact?.costKnown??false):true,unknownRevenue:saleLike?(saleFact?.unknownRevenue??Math.abs(value)):0}}).sort((a,b)=>kindRank[a.kind]-kindRank[b.kind]||((a.sequence??Number.MAX_SAFE_INTEGER)-(b.sequence??Number.MAX_SAFE_INTEGER))||a.occurredAt.localeCompare(b.occurredAt)||a.id.localeCompare(b.id));
  const typedParties=parties.map(p=>({...p,partyType:resolvePartyType(p)} as Document & {partyType:"customer"|"supplier"|"trader"}));
  const employeeRows = employees.filter(employee => employee.isDeleted !== true && (employee.isArchived !== true || n(employee.balance) !== 0)).map(employeeAccountRow);
  const partyRows=groupAccountRows([...employeeRows,...typedParties.map(p=>({id:String(p.id),partyId:String(p.id),name:String(p.name),partyType:p.partyType,receivable:Math.max(n(p.receivable)-n(p.payable),0),payable:Math.max(n(p.payable)-n(p.receivable),0)}))]);
  const bankAccounts=accounts.map(a=>({id:String(a.id??a._id),name:String(a.name),balance:n(a.balance)}));
  const currentAccountsBalance=bankAccounts.reduce((v,a)=>v+a.balance,0);
  const warehouseValues=warehouses.map(warehouse=>{
    const id=String(warehouse.id??warehouse._id);
    const value=products.reduce((sum,product)=>sum+productInventoryValueInWarehouse(product,id),0);
    return {id,name:String(warehouse.name),value,archived:warehouse.isArchived===true};
  }).filter(warehouse=>!warehouse.archived||warehouse.value!==0);
  const currentInventoryValue=warehouseValues.reduce((sum,warehouse)=>sum+warehouse.value,0);
  const currentReceivable=partyRows.reduce((value,account)=>value+n(account.receivable),0);
  const currentPayable=partyRows.reduce((value,account)=>value+n(account.payable),0);
  const isExpense = (document: Document) => ["expense", "employee-payment", "employee-accrual"].includes(String(document.kind));
  const p=profitSummary(facts),sales=p.revenue,netPurchases=commercial.filter(purchaseDocument).reduce((sum,document)=>sum+purchaseSign(document)*netValue(document),0),expenses=commercial.filter(isExpense).reduce((value,document)=>value+n(document.total),0);
  const detailRow=(d:Document,value:number)=>({id:String(d.id),documentId:String(d.id),number:displayDocumentNumber(d),occurredAt:String(d.occurredAt),...invoiceReportingFields(d),...payrollOperationDates(d),employeeId:d.employeeId?String(d.employeeId):undefined,kind:String(d.kind) as "sale"|"decant-sale"|"return"|"purchase"|"decant-purchase"|"expense"|"employee-payment"|"employee-accrual",value});
  const salesDetails=commercial.filter(saleDocument).map(d=>detailRow(d,(d.kind==="return"?-1:1)*netValue(d)));
  const purchaseDetails=commercial.filter(purchaseDocument).map(d=>detailRow(d,purchaseSign(d)*netValue(d)));
  const expenseDetails=commercial.filter(isExpense).map(d=>detailRow(d,n(d.total)));
  const salesProfitDetails=commercial.filter(saleDocument).map(d=>{const fact=factsByDocument.get(String(d.id))??{revenue:0,cost:0,profit:0,costKnown:false,unknownRevenue:0};return{...detailRow(d,n(fact.profit)),revenue:n(fact.revenue),cost:n(fact.cost),profit:n(fact.profit),costKnown:fact.costKnown,unknownRevenue:fact.unknownRevenue}});
  const payroll=payrollSummary(employees,payrollDocuments,f.allTime?{}:{from:f.from,to:f.to});
  const performance=overviewPeriodPerformance(facts,commercial,inventoryLoss,inventoryGain,payroll),netOperatingResult=performance.netOperatingResult;
  const employeeIds=new Set(employees.map(employee=>String(employee.id)));
  const workersAccruedDetails=payrollDocuments.filter(document=>document.kind==="employee-accrual"&&document.status==="posted"&&employeeIds.has(String(document.employeeId))&&
    (f.allTime||(String(document.businessDate)>=f.from!&&String(document.businessDate)<=f.to!))).map(document=>detailRow(document,n(document.total)));
  return{report:"overview",from:f.from!,to:f.to!,summary:{sales,salesCost:p.cost,salesProfit:p.profit,costKnown:p.costKnown,unknownRevenue:p.unknownRevenue,purchases:netPurchases,expenses,ordinaryExpenses:performance.ordinaryExpenses,inventoryLoss,inventoryGain,netOperatingResult,currentWorkersOwed:payroll.currentOwed,currentWorkersUnpaidWages:payroll.currentUnpaidWages,currentWorkersReceivable:payroll.currentReceivable,workersPaid:payroll.paidPeriod,workersExpense:payroll.paidPeriod,workersAccrued:payroll.accrualPeriod,workersProfitExpense:performance.workersProfitExpense,workersReserveChange:payroll.reserveChange,ownerAvailableProfit:performance.ownerAvailableProfit,profit:p.profit,currentReceivable,currentPayable,currentInventoryValue,currentAccountsBalance,customerReceivables:currentReceivable,supplierPayables:currentPayable,bankBalance:currentAccountsBalance,inventoryValue:currentInventoryValue,customerCount:typedParties.filter(p=>p.partyType==="customer").length,supplierCount:typedParties.filter(p=>p.partyType==="supplier").length,traderCount:typedParties.filter(p=>p.partyType==="trader").length,employeeCount:employeeRows.length},payroll,inventoryEffects,rows:[],invoices,parties:partyRows,bankAccounts,warehouseValues,overviewDetails:{sales:salesDetails,purchases:purchaseDetails,expenses:expenseDetails,salesProfit:salesProfitDetails,workersAccrued:workersAccruedDetails},meta:pagination(invoices.length,f)};

}

/** A read-only view of the same posted sales and signed legacy returns used by the ledger. */
export async function buildSalesPerformance(db: Db, from: string, to: string) {
  const url=new URL("http://localhost/api/reports?type=sales");
  url.searchParams.set("from",from);
  url.searchParams.set("to",to);
  const filters=parseReportFilters(url);
  const [sales,returns,catalog,groups]=await Promise.all([
    accountingDocuments(db,filters,{kind:{$in:[...SALE_KINDS]},status:"posted"}),
    db.collection("documents").find({kind:"return",status:"posted",...matchDate(filters)}).toArray(),
    db.collection("products").find().project({id:1,name:1,sku:1,isArchived:1,categoryId:1}).toArray(),
    db.collection("productCategories").find().project({id:1,name:1,isArchived:1}).toArray()
  ]);
  const documents=[...sales,...returns];
  const facts=await saleFacts(db,documents,filters);
  return summarizePerformance(from,to,documents,facts,catalog,groups);
}
