import { isCloudRequest } from "../../../lib/cloud-runtime.ts";
import { cloudRoute } from "../../../lib/cloud-gateway.ts";
import { managementKind } from "../../perfume-management.ts";
import { requireValidLicense } from "../../../lib/license.ts";
import { getDatabase } from "../../../lib/sqlite";
import { resolvePartyType } from "../../domain";
import { log } from "../../../lib/log";
import { getPrincipalFromRequest, hasCapability, type Capability } from "../../../lib/auth";
import { peekNextDocumentSequence, ensureStockSettlementNumberingReady, displayStockMovementDocumentNumber, displayFinancialMovementDocumentNumber } from "../../../lib/document-sequences";
import { calculatePartyFinancialSummaries } from "../../party-metrics";
import { countsTowardBankIncomeOrExpenses, financialMovementKind, paymentAccountsByReference } from "../../bank-filters";
import { productsWithCurrentCosts } from "../../../lib/product-cost.ts";
import { getInvoiceBranding } from "../../../lib/invoice-branding";
import { getDayCutoff } from "../../../lib/shop-day-settings.ts";
import { getCurrencySettings } from "../../../lib/currency-settings";
import { classifyStockMovementType, collapseLegacyStockEditMovements } from "../../stock-movement";
import { accountTransferForMovement, accountTransfersByDocumentReference, canReadOperationalDocument, financialMovementStatement, financialTransferStatement, isAccountTransferMovement, isEffectiveFinancialMovement, resolveCurrentPartyName, withLegacyFinancialDocumentNotes } from "../../../lib/document-read-model";
import { resolvePerfumeDefaults, presentVolumeMovement } from "../../perfume-volume";
import { ensurePerfumeSystemCategories, perfumeSystemCategoryKind } from "../../../lib/perfume-system-categories.ts";

import { accrueDueEmployees } from "../../../lib/payroll.ts";
import { datedOperationFields, financialOperationDates, stockMovementOperationDates } from "../../../lib/operation-dates.ts";
import { automaticActivity } from "../../../lib/activity.ts";
export async function GET(request: Request) {
  if(isCloudRequest(request))return cloudRoute(request,GET);
const licenseDenied=await requireValidLicense();if(licenseDenied)return licenseDenied;
  const principal=await getPrincipalFromRequest(request);if(!principal)return Response.json({error:"غير مصرح"},{status:401});
  try {
    const db = await getDatabase();
    await ensureStockSettlementNumberingReady(db);
    const { fragranceCategoryId } = await db.transaction(async session => { await automaticActivity(db,()=>accrueDueEmployees(db,session)); return ensurePerfumeSystemCategories(db, session); });

    const [parties, warehouses, products, categories, documents, movements, financialMovements, paymentAccounts, accountTransfers, productCounter, nextSale, nextPurchase, nextExpense, nextDecantSale, nextDecantPurchase, branding, currency, dayCutoff] = await Promise.all([
      db.collection("parties").find().sort({ name: 1 }).toArray(), db.collection("warehouses").find().sort({ isSalesDefault: -1, name: 1 }).toArray(),
      db.collection("products").find().sort({ name: 1 }).toArray(), db.collection("productCategories").find().sort({ name: 1 }).toArray(), db.collection("documents").find().sort({ occurredAt: -1 }).toArray(),
      db.collection("stockMovements").find().sort({ occurredAt: -1 }).toArray(),
      db.collection("financialMovements").find().sort({ occurredAt: -1 }).toArray(),
      db.collection("paymentAccounts").find().sort({ createdAt: 1 }).toArray(),
      db.collection("accountTransfers").find().sort({ occurredAt: -1 }).toArray(),
      db.collection<{ _id: string; value: number }>("counters").findOne({ _id: "productSequence" }),
      peekNextDocumentSequence(db, "sale"), peekNextDocumentSequence(db, "purchase"), peekNextDocumentSequence(db, "expense"), peekNextDocumentSequence(db, "decant-sale"), peekNextDocumentSequence(db, "decant-purchase"), getInvoiceBranding(db), getCurrencySettings(db), getDayCutoff(db),
    ]);
    const savedPerfumeDefaults = await db.collection("appSettings").findOne({_id:"perfume-defaults"});
    const perfumeDefaults = resolvePerfumeDefaults(savedPerfumeDefaults,products);
    const clean = (rows: Array<Record<string, unknown>>) => rows.map(({ _id, ...row }) => ({ id: row.id ?? String(_id), ...row }));
    const postedCostDocuments=documents.filter(document=>document.status==="posted"&&["purchase","decant-purchase","adjustment"].includes(String(document.kind)));
    const cleanProducts = clean(await productsWithCurrentCosts(db, products, postedCostDocuments)).map(product => ({ ...product, wholesalePrice: (product as Record<string, unknown>).wholesalePrice ?? null, expiryDate: (product as Record<string, unknown>).expiryDate ?? null, note: (product as Record<string, unknown>).note ?? null, categoryId: (product as Record<string, unknown>).categoryId ?? null }));
    const cleanCategories = clean(categories).map(category => { const item = category as Record<string, unknown>, systemKind = perfumeSystemCategoryKind(item.id, fragranceCategoryId); return { id: String(item.id ?? ""), name: String(item.name ?? ""), ...(systemKind ? { systemKind } : {}) }; }).filter(category => category.id && category.name);
    const documentHints = new Map(documents.map(document => [String(document.id ?? document._id ?? ""), document]));
    const productHints=new Map(products.map(product=>[String(product.id),product]));
    const cleanMovements = collapseLegacyStockEditMovements(clean(movements as Array<Record<string, unknown>>).map((input:Record<string,unknown>)=>{
      const movement=presentVolumeMovement(input,productHints.get(String(input.productId)));
      const document = documentHints.get(String(movement.documentId ?? ""));
      return {...movement,...stockMovementOperationDates(movement,document),documentReference:movement.documentNumber,documentNumber:displayStockMovementDocumentNumber(movement,document),type:classifyStockMovementType(movement.type,document)};
    }));
    const effectiveFinancialMovements=(financialMovements as Array<Record<string,unknown>>).filter(isEffectiveFinancialMovement).map<Record<string, unknown>>(movement => ({
      ...movement, documentReference:movement.documentNumber,
      ...financialOperationDates(movement,documentHints.get(String(movement.documentId??""))),
      documentNumber:displayFinancialMovementDocumentNumber(movement,documentHints.get(String(movement.documentId??""))),
    }));
    const partyMetricDocuments=(documents as Array<Record<string,unknown>>).filter(document=>["sale","decant-sale","return","purchase","decant-purchase"].includes(String(document.kind)));
    const effectivePartyMetricMovements=effectiveFinancialMovements.filter(movement=>typeof movement.partyId==="string");
    const accountsByReference = paymentAccountsByReference(paymentAccounts);
    const totalByAccount = new Map<string, { income: number; expenses: number; purchaseTotal: number; derivedOpening: number }>();
    for (const movement of effectiveFinancialMovements) {
      const reference = String(movement.paymentMethod);
      const accountId = String(accountsByReference.get(reference)?.id ?? reference);
      const total = totalByAccount.get(accountId) ?? { income: 0, expenses: 0, purchaseTotal: 0, derivedOpening: 0 };
      const amount = Number(movement.amount ?? 0);
      const kind = financialMovementKind(movement.type);
      if (kind === "opening-balance" || kind === "opening-balance-correction") {
        const delta = Number(movement.delta);
        total.derivedOpening += Number.isFinite(delta) ? delta : movement.direction === "out" ? -amount : amount;
      } else if (countsTowardBankIncomeOrExpenses(kind)) {
        if (movement.direction === "in") total.income += amount;
        else if (movement.direction === "out") total.expenses += amount;
      }
      if (movement.type === "purchase" || movement.type === "decant-purchase") total.purchaseTotal += amount;
      totalByAccount.set(accountId, total);
    }
    const accountRows = paymentAccounts.map(account => {
      const aggregate = totalByAccount.get(String(account.id));
      const storedOpening=Number(account.openingBalance);
      return { ...account, id: String(account.id), balance: Number(account.balance ?? 0), openingBalance:Number.isFinite(storedOpening)?storedOpening:Number(aggregate?.derivedOpening??0), allowNegativeBalance: account.allowNegativeBalance === true, income: Number(aggregate?.income ?? 0), expenses: Number(aggregate?.expenses ?? 0), purchaseTotal: Number(aggregate?.purchaseTotal ?? 0) };
    });
    const highestLegacyCode = products.reduce((highest, product) => {
      const code = String(product.sku ?? "");
      return /^\d{1,6}$/.test(code) ? Math.max(highest, Number(code)) : highest;
    }, 0);
    const nextProductCode = Math.max(highestLegacyCode, Number(productCounter?.value ?? 0)) + 1;
    const cleanParties = clean(parties).map(party => ({ ...party, partyType: resolvePartyType(party) })) as Array<Record<string, unknown> & { partyType: ReturnType<typeof resolvePartyType> }>;
    const bankAccess=hasCapability(principal,"banks.view")||hasCapability(principal,"banks.movements.view"),partyAdmin=hasCapability(principal,"customers.view")||hasCapability(principal,"suppliers.view"),productAdmin=hasCapability(principal,"products.view"),perfumeAccess=hasCapability(principal,"perfume.divisions.view")||hasCapability(principal,"perfume.divisions.manage"),inventoryCostAccess=productAdmin||perfumeAccess||hasCapability(principal,"warehouses.inventory.view");
    const traderAccountAccess=hasCapability(principal,"customers.view")&&hasCapability(principal,"suppliers.view");
    // Keep archived accounts exposed for historical name resolution; selectors filter them centrally.
    const selectorAccounts=(clean(accountRows) as Array<Record<string,unknown>>).map(account=>bankAccess?account:{id:account.id,code:account.code,name:account.name,isActive:account.isActive,isArchived:account.isArchived,allowNegativeBalance:false});
    const customerPartyIds=new Set(cleanParties.filter(party=>resolvePartyType(party)==="customer").map(party=>String(party.id)));
    const supplierPartyIds=new Set(cleanParties.filter(party=>resolvePartyType(party)==="supplier").map(party=>String(party.id)));
    const currentPartyNames=new Map(cleanParties.map(party=>[String(party.id),String(party.name??"")] as const));
    const traderPartyIds=new Set(cleanParties.filter(party=>resolvePartyType(party)==="trader").map(party=>String(party.id)));
    const readAccess={can:(capability:string)=>hasCapability(principal,capability as Capability),customerPartyIds,supplierPartyIds,traderPartyIds};
    const visibleDocuments=(clean(documents) as Array<Record<string,unknown>>).filter(document=>canReadOperationalDocument(document,readAccess)||(perfumeAccess&&(["decant-sale","decant-purchase"].includes(String(document.kind))||Boolean(managementKind(document))))).map(document=>resolveCurrentPartyName(document,currentPartyNames));
    const allowedDocuments = withLegacyFinancialDocumentNotes(visibleDocuments, effectiveFinancialMovements, accountTransfers);
    const exposedParties=(cleanParties as Array<Record<string,unknown>>).map(party=>(resolvePartyType(party)==="trader"?traderAccountAccess:hasCapability(principal,resolvePartyType(party)==="supplier"?"suppliers.view":"customers.view"))?party:{id:party.id,name:party.name,phone:party.phone,partyType:party.partyType,isArchived:party.isArchived,receivable:0,payable:0,net:0});
    const exposedProducts=inventoryCostAccess?cleanProducts:(cleanProducts as Array<Record<string,unknown>>).map(({id,name,sku,barcode,piecePrice,packSize,boxPrice,wholesalePrice,expiryDate,categoryId,stocks,isArchived})=>({id,name,sku,barcode,piecePrice,packSize,boxPrice,wholesalePrice,expiryDate,categoryId,stocks,isArchived,pieceCost:null,lastPurchaseCost:null}));
    const visiblePartyIds=new Set(cleanParties.filter(party=>(resolvePartyType(party)==="customer"&&hasCapability(principal,"customers.view"))||(resolvePartyType(party)==="supplier"&&hasCapability(principal,"suppliers.view"))||(resolvePartyType(party)==="trader"&&traderAccountAccess)).map(party=>String(party.id)));
    const partyFinancialSummaries=partyAdmin?calculatePartyFinancialSummaries(partyMetricDocuments as never[],effectivePartyMetricMovements as never[]).filter(summary=>visiblePartyIds.has(summary.partyId)):[];
    const transfersByReference = accountTransfersByDocumentReference(accountTransfers);
    const visibleDocumentsById = new Map(allowedDocuments.map(document => [String(document.id), document]));
    const bankMovements = bankAccess ? effectiveFinancialMovements.map(movement => {
      const transfer = accountTransferForMovement(movement, transfersByReference);
      if (!isAccountTransferMovement(movement)) {
        const document = visibleDocumentsById.get(String(movement.documentId ?? ""));
        return { ...movement, note: financialMovementStatement(movement, document) || null };
      }
      const document = documentHints.get(String(movement.documentId ?? transfer?.documentId ?? transfer?.id ?? ""));
      return { ...movement, note: financialTransferStatement(movement, transfer, document) || null };
    }) : [];
    const visibleTransfers = bankAccess ? accountTransfers.filter(transfer => transfer.status !== "voided").map(transfer => {
      const document = documentHints.get(String(transfer.documentId ?? transfer.id ?? ""));
      return {
        ...transfer, note: financialTransferStatement(transfer, undefined, document) || null,
        documentReference: transfer.number,
        number: displayFinancialMovementDocumentNumber({ documentNumber: transfer.number }, document),
      };
    }) : [];
    return Response.json({ branding, currency, dayCutoff, employeeOpeningHistory:hasCapability(principal,"employees.view")?clean(documents.filter(document=>document.kind==="employee-opening")):[], employees:hasCapability(principal,"employees.view")?clean(await db.collection("employees").find({isDeleted:{$ne:true}}).sort({name:1}).toArray()):[], perfumeDefaults, principal:{principalType:principal.principalType,name:principal.name,permissions:principal.permissions}, parties:exposedParties, warehouses:clean(warehouses), products:exposedProducts, categories:cleanCategories, expenseCategories:clean(await db.collection("expenseCategories").find().sort({name:1}).toArray()), documents:allowedDocuments, movements:hasCapability(principal,"warehouses.inventory.view")?cleanMovements:[], financialMovements:clean(bankMovements), partyFinancialSummaries, paymentAccounts:selectorAccounts, accountTransfers:clean(visibleTransfers), nextProductCode, nextDocumentSequences:{sale:nextSale,purchase:nextPurchase,expense:nextExpense,decantSale:nextDecantSale,decantPurchase:nextDecantPurchase} });
  } catch (error) { log("error", "api.bootstrap.failed", { error }); return Response.json({ error: "تعذر تحميل البيانات" }, { status: 500 }); }
}
