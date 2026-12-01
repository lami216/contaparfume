import { requireValidLicense } from "../../../lib/license.ts";
import { getDatabase } from "../../../lib/sqlite.ts";
import { getPrincipalFromRequest, hasCapability, type Capability } from "../../../lib/auth.ts";
import { canReadDocument, canReadDocumentKind, resolveCurrentPartyName } from "../../../lib/document-read-model.ts";
import { invoiceEffectiveDay } from "../../../lib/invoice-dates.ts";
import { resolvePartyType } from "../../domain.ts";
import { validateRequiredDateRange } from "../../date-range-validation.ts";
import { classifyStockMovementType, collapseLegacyStockEditMovements } from "../../stock-movement.ts";
import { presentVolumeMovement } from "../../perfume-volume.ts";
import { isPerfumeBusinessDocument, isPerfumeCatalogDocument, relatedPerfumeDocuments, currentPerfumeOperations } from "../../perfume-activity.ts";
import {managementKind} from "../../perfume-management.ts";
import { ensureStockSettlementNumberingReady, displayStockMovementDocumentNumber, displayFinancialMovementDocumentNumber, documentReferenceSearchValues } from "../../../lib/document-sequences.ts";

const bounded = (value:string|null, fallback:number, max:number) => {
  const parsed=Number(value);return Number.isInteger(parsed)&&parsed>0?Math.min(parsed,max):fallback;
};

const documentCapabilities: Capability[] = [
  "employees.view", "owners.view", "party.opening.manage", "records.view", "pos.view", "purchases.view", "expenses.view", "perfume.divisions.view", "perfume.divisions.manage",
  "customers.view", "suppliers.view", "warehouses.transfer", "warehouses.adjust",
  "banks.view", "banks.movements.view",
];

/** Paginated audit history uses the same per-document authorization as bootstrap. */
export async function GET(request:Request){
 const licenseDenied=await requireValidLicense();if(licenseDenied)return licenseDenied;
 const principal=await getPrincipalFromRequest(request);if(!principal)return Response.json({error:"غير مصرح"},{status:401});
 const url=new URL(request.url),resource=url.searchParams.get("resource")??"documents",page=bounded(url.searchParams.get("page"),1,1_000_000),pageSize=bounded(url.searchParams.get("pageSize"),100,250),kind=url.searchParams.get("kind"),from=url.searchParams.get("from"),to=url.searchParams.get("to"),id=url.searchParams.get("id")?.trim()??"",search=url.searchParams.get("q")?.trim().toLocaleLowerCase()??"";
 if(!["documents","stockMovements","financialMovements"].includes(resource))return Response.json({error:"غير مصرح"},{status:403});
 const reportDocumentLookup=resource==="documents"&&Boolean(id)&&hasCapability(principal,"reports.view");
 const recordsAccess=hasCapability(principal,"records.view");
 const allowed=resource==="documents"?(documentCapabilities.some(capability=>hasCapability(principal,capability))||reportDocumentLookup):resource==="stockMovements"?(recordsAccess||hasCapability(principal,"warehouses.inventory.view")):(recordsAccess||hasCapability(principal,"banks.movements.view"));
 if(!allowed)return Response.json({error:"غير مصرح"},{status:403});
 const coarseAccess={can:(capability:string)=>hasCapability(principal,capability as Capability)};
 if(resource==="documents"&&kind&&!reportDocumentLookup&&!canReadDocumentKind(kind,coarseAccess))return Response.json({error:"غير مصرح"},{status:403});
 const query:Record<string,unknown>={};
 if(id)query.id=id;
 if(kind)query[resource==="documents"?"kind":"type"]=kind;
 if(from||to){
   const start=from?.slice(0,10)??to!.slice(0,10),end=to?.slice(0,10)??from!.slice(0,10);
   if(validateRequiredDateRange(start,end))return Response.json({error:"الفترة غير صالحة"},{status:400});
   const actual = { occurredAt: { ...(from ? { $gte: `${start}T00:00:00.000Z` } : {}), ...(to ? { $lte: `${end}T23:59:59.999Z` } : {}) } };
   Object.assign(query, resource === "documents" ? { $or: [actual, { invoiceDateVersion: 1, businessDate: { ...(from ? { $gte: start } : {}), ...(to ? { $lte: end } : {}) } }] } : actual);
 }
 const db=await getDatabase(),collection=db.collection(resource);
 await ensureStockSettlementNumberingReady(db);
 const perfumeOnly=url.searchParams.get("scope")==="perfume",productId=url.searchParams.get("productId")??"",lotId=url.searchParams.get("lotId")??"",status=url.searchParams.get("status");
 if(resource==="documents"){
   const [parties,candidates]=await Promise.all([
     db.collection("parties").find().toArray(),
     collection.find(query).sort({occurredAt:-1,id:-1}).toArray(),
   ]);
   const customerPartyIds=new Set(parties.filter(party=>resolvePartyType(party)==="customer").map(party=>String(party.id??party._id??"")));
   const supplierPartyIds=new Set(parties.filter(party=>resolvePartyType(party)==="supplier").map(party=>String(party.id??party._id??"")));
   const currentPartyNames=new Map(parties.map(party=>[String(party.id??party._id??""),String(party.name??"")] as const));
   const traderPartyIds=new Set(parties.filter(party=>resolvePartyType(party)==="trader").map(party=>String(party.id??party._id??"")));
   const access={...coarseAccess,customerPartyIds,supplierPartyIds,traderPartyIds};
   let authorized=candidates.filter(document=>reportDocumentLookup||canReadDocument(document,access)).filter(document=>document.kind!=="employee-opening"||hasCapability(principal,"employees.view")).map(document=>resolveCurrentPartyName(document,currentPartyNames));
   if(!id&&url.searchParams.get("includeCatalog")!=="true")authorized=authorized.filter(d=>!isPerfumeCatalogDocument(d));
   // Product-aware scope includes warehouse transfers and sales of returned partials.
   if(perfumeOnly){const products=await db.collection("products").find().toArray();authorized=candidates.filter(d=>(reportDocumentLookup||canReadDocument(d,access))&&isPerfumeBusinessDocument(d,products)).filter(d=>d.kind!=="employee-opening"||hasCapability(principal,"employees.view")).map(d=>resolveCurrentPartyName(d,currentPartyNames));}
   if(productId)authorized=relatedPerfumeDocuments(authorized,{productId,lotId:lotId||undefined,conversionId:url.searchParams.get("conversionId")??undefined});
   if(url.searchParams.get("latest")==="true")authorized=currentPerfumeOperations(authorized,true);
   if(status&&status!=="all")authorized=authorized.filter(d=>d.status===status);
   const operation=url.searchParams.get("managementKind");
   if(operation){if(!["opening","consumption","yield-correction"].includes(operation))return Response.json({error:"نوع حركة المخزون غير صالح"},{status:400});authorized=authorized.filter(d=>managementKind(d)===operation)}
   const visible=authorized.filter(document=>(!from||invoiceEffectiveDay(document)>=from.slice(0,10))&&(!to||invoiceEffectiveDay(document)<=to.slice(0,10))&&(!search||[...documentReferenceSearchValues(document),document.partyName,document.title,document.note,document.warehouseName,(document.perfumeLotBefore as {sourceProductName?:unknown}|undefined)?.sourceProductName,(document.perfumeLotAfter as {sourceProductName?:unknown}|undefined)?.sourceProductName,...(Array.isArray(document.lines)?document.lines:[]).map((l:Record<string,unknown>)=>l.description),document.kind,document.status].map(value=>String(value??"")).join(" ").toLocaleLowerCase().includes(search)));
   const total=visible.length,rows=visible.slice((page-1)*pageSize,page*pageSize);
   return Response.json({resource,page,pageSize,total,totalPages:Math.ceil(total/pageSize),rows:rows.map(({_id,...row})=>({id:row.id??String(_id),...row}))});
 }
 if(resource==="stockMovements"){
   const [candidates,products,documents]=await Promise.all([collection.find(query).sort({occurredAt:-1,id:-1}).toArray(),db.collection("products").find().toArray(),db.collection("documents").find().toArray()]);
   const productMap=new Map(products.map(p=>[p.id,p])),documentMap=new Map(documents.map(d=>[d.id,d]));
   const presented=collapseLegacyStockEditMovements(candidates.filter(row=>!perfumeOnly||["decant","bottle","partial"].includes(String(productMap.get(row.productId)?.perfumeForm))||isPerfumeBusinessDocument(documentMap.get(row.documentId)??{},products)).map(({_id,...row})=>{
     const product=productMap.get(row.productId),normalized:Record<string,unknown>=presentVolumeMovement({id:row.id??String(_id),...row},product);
     return {...normalized,documentReference:row.documentNumber,documentNumber:displayStockMovementDocumentNumber(row,documentMap.get(row.documentId)),quantityUnit:normalized.quantityUnit??(product?.perfumeForm==="decant"?"portion":"piece"),type:classifyStockMovementType(row.type,documentMap.get(row.documentId))};
   }));
   const total=presented.length,rows=presented.slice((page-1)*pageSize,page*pageSize);
   return Response.json({resource,page,pageSize,total,totalPages:Math.ceil(total/pageSize),rows});
 }
 if(perfumeOnly){
   const [candidates,documents,products]=await Promise.all([collection.find(query).sort({occurredAt:-1,id:-1}).toArray(),db.collection("documents").find().toArray(),db.collection("products").find().toArray()]);
   const byId=new Map(documents.filter(d=>isPerfumeBusinessDocument(d,products)).map(d=>[d.id,d]));
   const visible=candidates.filter(row=>byId.has(row.documentId)),total=visible.length,rows=visible.slice((page-1)*pageSize,page*pageSize);
   return Response.json({resource,page,pageSize,total,totalPages:Math.ceil(total/pageSize),rows:rows.map(({_id,...row})=>({id:row.id??String(_id),...row,documentReference:row.documentNumber,documentNumber:displayFinancialMovementDocumentNumber(row,byId.get(row.documentId))}))});
 }
 const total=await collection.countDocuments(query),rows=await collection.find(query).sort({occurredAt:-1,id:-1}).skip((page-1)*pageSize).limit(pageSize).toArray();
 const linkedIds = [...new Set(rows.map(row => String(row.documentId ?? "")).filter(Boolean))];
 const linked = linkedIds.length ? await db.collection("documents").find({ id: { $in: linkedIds } }).project({id:1,kind:1,number:1,sequence:1,voucherPrefix:1,voucherSequence:1}).toArray() : [];
 const linkedById = new Map(linked.map(row => [String(row.id), row]));
 return Response.json({resource,page,pageSize,total,totalPages:Math.ceil(total/pageSize),rows:rows.map(({_id,...row})=>({id:row.id??String(_id),...row,documentReference:row.documentNumber,documentNumber:displayFinancialMovementDocumentNumber(row,linkedById.get(String(row.documentId)))}))});
}
