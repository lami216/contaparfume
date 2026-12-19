import type { SqliteDatabase as Db, SqliteSession as Session } from "../lib/sqlite.ts";
import { isBottleStockReason, managementKind, managementPostType, type ManagementKind } from "./perfume-management.ts";
import { perfumeLotEquals } from "./perfume-stock-reconciliation.ts";
import type { PerfumeLot } from "./perfume-logic.ts";
import { undoVolumeOperation } from "./perfume-volume-commands.ts";
import { roundMl } from "./perfume-volume.ts";
import { splitReversalEvidence } from "./perfume-split-reversal.ts";
import { currentProductCost } from "../lib/product-cost.ts";
import { openingLiquidValue, resolveOpeningBottleCost } from "./perfume-opening-valuation.ts";
import {assertSourceCleared, prepareLotDeltaUndo} from "./perfume-operation-guards.ts";
import { getDayCutoff } from "../lib/shop-day-settings.ts";
import { datedOperationFields, operationCreateDates, operationEditDates } from "../lib/operation-dates.ts";

type Row = Record<string, unknown>;
type Delegate = (db: Db, session: Session, body: Row) => Promise<unknown>;
const id = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
const fail = (message: string, status = 409) => Object.assign(new Error(message), { status });
const rows = (value: unknown): Row[] => Array.isArray(value) ? value : [];
const noteText = (value: unknown) => typeof value === "string" ? value.trim() : "";
const lotsOf = (product: Row): PerfumeLot[] => structuredClone(Array.isArray(product.perfumeLots) ? product.perfumeLots : []);
const total = (product: Row) => Object.values((product.stocks ?? {}) as Record<string, number>).reduce((a,b) => a + Number(b), 0);
const meta = (product: Row) => ({ name: product.name, piecePrice: product.piecePrice ?? null });
const snapshotBottle = (product: Row) => ({ name: product.name, sizeMl: product.decantSizeMl, cost: product.pieceCost, isArchived: product.isArchived === true });
const positive = (value: unknown, label: string) => { const n=Number(value); if(!Number.isFinite(n)||n<=0)throw fail(`${label} غير صالح`,400);return n; };
const commandKinds = new Map(Object.entries(managementPostType).map(([kind,command]) => [command,kind as ManagementKind]));
const inputFields = ["sourceProductId","decantProductId","lotId","warehouseId","divisionsCount","volumeMl","originalVolumeMl","priceBasisMl","salePrice","quantity","remainingValue","actualQuantity","reason","reasonCode","bottleStockReason","consumeBottle","bottleQuantity","bottleProductId","name","sizeMl","cost","note"];
const cleanInput = (body: Row) => Object.fromEntries(inputFields.filter(key => body[key] !== undefined).map(key => [key,body[key]]));
const stockConflict = () => fail("لا يمكن تعديل أو إلغاء العملية لأن لها حركات لاحقة. ألغِ الحركات المرتبطة الأحدث أولًا.");

/** No business mutation is made outside the caller's SQLite/idempotency transaction. */
export async function handlePerfumeManagementCommand(db: Db, session: Session, body: Row, base: Delegate, core: Delegate): Promise<{handled:boolean;result?:unknown}> {
  const type=String(body.type??""),kind=commandKinds.get(type);
  const products=db.collection("products"),documents=db.collection("documents");
  const product = async (value: unknown) => { const p=await products.findOne({id:String(value??"")},{session});if(!p)throw fail("المنتج المرتبط بالعملية غير موجود",404);return p; };
  const document = async () => {
    const d=await documents.findOne({id:String(body.documentId??"")},{session});
    if(!d||!managementKind(d))throw fail("سند إدارة التقسيمات غير موجود",404);
    if(d.status!=="posted")throw fail("العملية ملغاة أو تم تعديلها. افتح أحدث سجل.");
    if(body.expectedRevision!==undefined&&Number(body.expectedRevision)!==Number(d.revision??0))throw fail("تغيرت العملية. حدّث الصفحة وأعد المحاولة.");
    return d;
  };
  async function move(p: Row, warehouseId: string, delta: number, d: Row, name: string) {
    const warehouse=await db.collection("warehouses").findOne({_id:warehouseId},{session});if(!warehouse)throw fail("المخزن المرتبط بالعملية غير موجود");
    const before=Number((p.stocks as Record<string,number>??{})[warehouseId]??0),after=p.perfumeStockUnit==="ml"?roundMl(before+delta):before+delta;
    if(!Number.isFinite(after)||after<0)throw stockConflict();
    await products.updateOne({id:p.id},{$set:{[`stocks.${warehouseId}`]:after}},{session});
    p.stocks={...(p.stocks as Row??{}),[warehouseId]:after};
    await db.collection("stockMovements").insertOne({id:id("mov"),documentId:d.id,documentNumber:d.number,warehouseId,warehouseName:warehouse.name,productId:p.id,productName:p.name,type:name,quantityDelta:delta,balanceBefore:before,balanceAfter:after,quantityUnit:p.perfumeStockUnit==="ml"?"ml":"piece",occurredAt:new Date().toISOString()},{session});
  }
  async function setLots(p: Row,lots:PerfumeLot[]) {
    // Lot book values are authoritative. Do not reset prices or another lot's stock.
    await products.updateOne({id:p.id},{$set:{perfumeLots:lots}},{session});p.perfumeLots=lots;
  }
  async function catalogAudit(p: Row, before: Row|null, action: string) {
    await db.collection("auditEvents").insertOne({id:id("audit"),action,entityId:p.id,before,after:{...snapshotBottle(p),note:p.note??null},note:noteText(body.note),status:"committed",createdAt:new Date()},{session});
  }
  async function linkRevision(old:Row,newId:unknown) {
    await documents.updateOne({id:old.id},{$set:{status:"voided",voidedAt:new Date().toISOString(),replacedByDocumentId:newId,voidReason:"تعديل العملية مع الاحتفاظ بالنسخة السابقة"}},{session});
    await documents.updateOne({id:newId},{$set:{replacesDocumentId:old.id,revision:Number(old.revision??0)+1}},{session});
  }
  async function post(postKind:ManagementKind,input:Row,previous?:Row) {
    const savedNote=previous&&Object.hasOwn(previous,"note")?previous.note:(previous?.managementInput as Row|undefined)?.note;
    const note=Object.hasOwn(input,"note")?noteText(input.note):previous?(typeof savedNote==="string"?savedNote:""):noteText(input.reason);
    input={...input,note:note||null};
    if(postKind==="split")await assertSourceCleared(db,session,String(input.sourceProductId));
    if(postKind==="yield-correction"||postKind==="recombine"){
      // The caller cannot request historical loss/gain treatment. Only a
      // validated neutral replacement of a stored old document may replay it.
      input={...input,perfumeStockTreatment:previous&&previous.perfumeStockTreatment!=="quantity-correction"?"legacy-reconciliation":"quantity-correction"};
    }
    let openingValuation:ReturnType<typeof openingLiquidValue>|undefined;
    let openingCostSource:unknown;
    if(postKind==="opening"&&input.volumeMl!==undefined&&input.originalVolumeMl!==undefined){
      const source=await product(input.sourceProductId);
      const keepCost=previous?.sourceProductId===source.id&&previous?.openingBottleCost!==undefined;
      const resolved=keepCost?null:resolveOpeningBottleCost(source,await currentProductCost(db,session,source));
      const cost=keepCost?Number(previous.openingBottleCost):resolved?.cost??0;
      openingCostSource=keepCost?previous.openingBottleCostSource:resolved?.source;
      openingValuation=openingLiquidValue(cost,input.volumeMl,input.originalVolumeMl);
      input={...input,remainingValue:openingValuation.remainingValue,originalVolumeMl:openingValuation.originalVolumeMl};
    }
    let previousDecant:Row|null=null,previousLot:PerfumeLot|null=null;
    if(["split","opening"].includes(postKind))previousDecant=(await products.findOne({parentProductId:String(input.sourceProductId),perfumeForm:"decant",isArchived:{$ne:true}},{session}))??null;
    if(postKind==="recombine")previousLot=lotsOf(await product(input.decantProductId)).find(l=>l.id===input.lotId)??null;
    const payload={...input,type:managementPostType[postKind]};
    let result:unknown;
    if(postKind==="bottle-stock"){
      const p=await product(input.bottleProductId);if(p.perfumeForm!=="bottle"||p.isArchived)throw fail("اختر زجاجة نشطة",400);
      if(!isBottleStockReason(input.bottleStockReason))throw fail("اختر سبب فرق الزجاج: كسر أو تلف أو تصحيح خطأ إدخال",400);
      if(!["string","number"].includes(typeof input.actualQuantity)||String(input.actualQuantity).trim()==="")throw fail("الكمية الفعلية غير صالحة",400);
      const actual=Number(input.actualQuantity);if(!Number.isSafeInteger(actual)||actual<0)throw fail("الكمية الفعلية غير صالحة",400);
      if(!String(input.reason??"").trim())throw fail("سبب التصحيح مطلوب",400);
      const before=Number((p.stocks as Row??{})[String(input.warehouseId)]??0);
      if(input.bottleStockReason!=="correction"&&actual>=before)throw fail("الكسر والتلف يتطلبان كمية فعلية أقل من رصيد البرنامج",400);
      // Quantity corrections use the existing authoritative purchase/opening
      // cost. A catalog reference price is not a new inventory valuation.
      result=await core(db,session,{type:"adjustment.post",warehouseId:input.warehouseId,reason:input.reason,lines:[{productId:p.id,actualQuantity:actual}]});
    }else result=await base(db,session,payload);
    if(postKind==="bottle"){
      const p=await product(result);await catalogAudit(p,null,"perfume-bottle.create");return {result,documentId:String(result)};
    }
    let d=await documents.findOne({id:String(result)},{session});
    if(postKind==="recombine"&&!d)d=await documents.findOne({perfumeConversionType:"perfume-recombine",status:"posted","lines.productId":String(result)},{session});
    if(!d)throw fail("تعذر ربط العملية بسجل الفواتير");
    const added:Row={perfumeManagementType:postKind,managementInput:cleanInput(input),revision:0,note:note||null};
    if(postKind==="consumption")added.quantityUnit=(d.perfumeLotAfter as Row|undefined)?.quantityUnit??"portion";
    if(openingValuation)Object.assign(added,{openingBottleCost:openingValuation.bottleCost,openingOriginalVolumeMl:openingValuation.originalVolumeMl,...(openingCostSource!==undefined&&openingCostSource!==null?{openingBottleCostSource:openingCostSource}:{})});
    if(postKind==="split"){
      const line=rows(d.lines).find(l=>Number(l.quantity)>0);const p=await product(line?.productId);const lot=lotsOf(p).find(l=>l.conversionDocumentId===d!.id);if(!lot)throw fail("دفعة التحويل غير موجودة");
      Object.assign(added,{sourceProductId:String(input.sourceProductId),decantProductId:String(p.id),perfumeLotId:lot.id,perfumeLotBefore:null,perfumeLotAfter:lot,decantProductCreated:!previousDecant,decantProductBefore:previousDecant?meta(previousDecant):null,decantProductAfter:meta(p)});
    }
    if(postKind==="recombine"){
      const p=await product(input.decantProductId);Object.assign(added,{decantProductId:String(p.id),perfumeLotId:String(input.lotId),...(d.quantityUnit==="ml"?{}:{partialProductId:String(result)}),perfumeLotBefore:previousLot,perfumeLotAfter:lotsOf(p).find(l=>l.id===input.lotId)});
    }
    if(postKind==="bottle-stock"){
      const reason=input.bottleStockReason,lines=rows(d.lines),line=lines[0];
      // An edit of the same count keeps its historic valuation; client cost is never trusted.
      const sameCount=previous&&String(previous.managementProductId)===String(input.bottleProductId)&&String(previous.warehouseId)===String(input.warehouseId);
      const unitCost=Number(sameCount?rows(previous.lines)[0]?.unitPrice:line?.unitPrice),delta=Number(line?.quantity);
      if(reason!=="correction"&&(!Number.isFinite(unitCost)||unitCost<=0))throw fail("لا توجد تكلفة معتمدة للزجاج لحساب خسارة الكسر أو التلف",409);
      const loss=reason==="correction"?0:-delta*unitCost;
      added.managementProductId=String(input.bottleProductId);
      Object.assign(added,{bottleStockReason:reason,perfumeStockOperationType:"bottle-reconciliation",quantityUnit:"piece",inventoryLoss:loss,inventoryGain:0,stockDelta:delta,
        bookValueBefore:Number(line.balanceBefore)*unitCost,bookValueAfter:Number(line.balanceAfter)*unitCost,
        lines:lines.map(l=>({...l,unitPrice:unitCost,inventoryLoss:loss,inventoryGain:0}))});
      added.managementInput={...cleanInput(input),cost:unitCost};
    }
    if(previous&&(postKind==="yield-correction"||postKind==="recombine")&&previous.perfumeStockTreatment!=="quantity-correction"){
      // Old records remain financially historical, including absent fields.
      const unset:Row={};
      const createdAt=d.occurredAt;
      added.occurredAt=previous.occurredAt;added.updatedAt=new Date().toISOString();
      if(Object.hasOwn(previous,"businessDate"))added.businessDate=previous.businessDate;else unset.businessDate="";
      await db.collection("stockMovements").updateMany({documentId:d.id},{$set:{occurredAt:previous.occurredAt,createdAt}},{session});
      for(const key of ["inventoryLoss","inventoryGain"]){if(Object.hasOwn(previous,key))added[key]=previous[key];else unset[key]="";}
      const originalLines=rows(previous.lines);
      added.lines=rows(d.lines).map((line,index)=>{const copy={...line},original=originalLines[index];for(const key of ["inventoryLoss","inventoryGain"]){if(original&&Object.hasOwn(original,key))copy[key]=original[key];else delete copy[key];}return copy;});
      if(Object.keys(unset).length)await documents.updateOne({id:d.id},{$unset:unset},{session});
    }
    const dates = previous
      ? { ...datedOperationFields(previous), ...operationEditDates(input.businessDate, previous) }
      : operationCreateDates(input.businessDate, new Date(String(d.occurredAt)), await getDayCutoff(db));
    Object.assign(added, dates);
    if (dates.operationDateVersion === 1) {
      await db.collection("stockMovements").updateMany({ documentId: d.id }, { $set: datedOperationFields(dates) }, { session });
    }
    await documents.updateOne({id:d.id},{$set:added},{session});return {result,documentId:String(d.id)};
  }
  async function undo(d:Row) {
    const k=managementKind(d)!;
    if(d.perfumeStockOperationType==="reconciliation"&&(d.quantityUnit==="ml"||d.perfumeStockTreatment==="quantity-correction")){
      await undoVolumeOperation(db,session,d);return;
    }
    if(k==="consumption"){
      const p=await product(d.decantProductId),lots=lotsOf(p),index=lots.findIndex(l=>l.id===d.perfumeLotId);
      if(index<0)throw fail("دفعة الاستهلاك الأصلية غير موجودة؛ يلزم مراجعة البيانات.");
      lots[index]=await prepareLotDeltaUndo(db,session,d,lots[index]);
      await move(p,String(d.warehouseId),-Number(d.stockDelta),d,"perfume-consumption-void-liquid");
      if(d.bottleProductId&&Number(d.bottleQuantity)>0)await move(await product(d.bottleProductId),String(d.warehouseId),Number(d.bottleQuantity),d,"perfume-consumption-void-bottle");
      await setLots(p,lots);
      await documents.updateOne({id:d.id,status:"posted"},{$set:{status:"voided",voidedAt:new Date().toISOString(),voidReason:String(body.reason??"إلغاء الاستهلاك") }},{session});
      return;
    }
    if(["opening","consumption","yield-correction"].includes(k)){
      await base(db,session,{type:"perfume-stock-operation.void",documentId:d.id});return;
    }
    if(k==="bottle-stock"){
      for(const line of rows(d.lines)){
        const p=await product(line.productId),current=Number((p.stocks as Row??{})[String(d.warehouseId)]??0);
        if(type==="perfume-management.update"&&current!==Number(line.balanceAfter))throw fail("تغير رصيد الزجاج بعد الجرد أو تم التصرف فيه؛ ألغِ الحركات الأحدث أولًا.");
      }
      await core(db,session,{type:"adjustment.void",documentId:d.id});return;
    }
    if(k==="bottle"){
      // Historical BDEF records remain readable, but canceling a metadata edit
      // restores metadata rather than archiving the existing catalog product.
      const p=await product(d.managementProductId),current=snapshotBottle(p),after=d.bottleDefinitionAfter as Row|undefined,before=d.bottleDefinitionBefore as Row|null;
      if(after&&JSON.stringify(current)!==JSON.stringify(after))throw fail("تغير تعريف الزجاجة بعد هذا السجل؛ عدّلها من قائمة الزجاج.");
      if(before){
        if(before.isArchived&&total(p)!==0)throw fail("لا يمكن أرشفة زجاجة لها مخزون. صحح الرصيد أولًا.");
        await products.updateOne({id:p.id},{$set:{name:before.name,decantSizeMl:before.sizeMl,pieceCost:before.cost,isArchived:before.isArchived===true,updatedAt:new Date()}},{session});
      }else{
        if(total(p)!==0)throw fail("لا يمكن أرشفة زجاجة لها مخزون. صحح الرصيد أو انقل الكميات أولًا.");
        await base(db,session,{type:"product.delete",id:p.id});
      }
      await catalogAudit(await product(p.id),current,"perfume-bottle.legacy-void");
    } else {
      const lines=rows(d.lines),wh=String(d.warehouseId);
      const incoming=lines.find(l=>Number(l.quantity)>0),outgoing=lines.find(l=>Number(l.quantity)<0);
      const p=await product(d.decantProductId??(k==="split"?incoming?.productId:outgoing?.productId)),lots=lotsOf(p);
      const partialId=String(d.partialProductId??incoming?.productId??"");
      const index=lots.findIndex(l=>l.id===d.perfumeLotId||(k==="split"?l.conversionDocumentId===d.id:l.partialProductId===partialId));
      if(index<0||!incoming||!outgoing)throw stockConflict();
      const lot=lots[index],expected=d.perfumeLotAfter as PerfumeLot|undefined;
      if(k!=="split"&&expected&&!perfumeLotEquals(lot,expected))throw stockConflict();
      if(k==="split"){
        const evidence=await splitReversalEvidence(db,session,d,p,lot,lots,incoming,outgoing);
        const qty=Number(evidence.quantityRemoved);
        const source=await product(outgoing.productId);
        await move(p,wh,-qty,d,"perfume-split-void-out");await move(source,wh,1,d,"perfume-split-void-in");lots.splice(index,1);await setLots(p,lots);
        await documents.updateOne({id:d.id},{$set:{perfumeSplitReversal:evidence}},{session});
        if(d.decantProductCreated===true&&lots.length===0&&total(p)===0)await products.updateOne({id:p.id},{$set:{isArchived:true,archivedAt:new Date()}},{session});
        const before=d.decantProductBefore as Row|null,after=d.decantProductAfter as Row|null;
        if(before&&after&&JSON.stringify(meta(p))===JSON.stringify(after))await products.updateOne({id:p.id},{$set:before},{session});
      } else {
        const partial=await product(partialId),qty=-Number(outgoing.quantity);
        if(partial.isArchived||total(partial)!==1||Number((partial.stocks as Row??{})[wh])!==1||lot.partialProductId!==partialId)throw stockConflict();
        // Older recombinations predate snapshots; their signed document lines,
        // closed lot and intact single partial bottle provide the inverse values.
        let before=d.perfumeLotBefore as PerfumeLot|undefined;
        if(!before){
          const live=Number(lot.remainingQuantity),liveStock=Object.values(lot.stocks).reduce((sum,value)=>sum+Number(value),0);
          if(!Number.isSafeInteger(live)||live<0||live!==liveStock||live+qty>lot.originalQuantity)throw stockConflict();
          before={...structuredClone(lot),remainingQuantity:live+qty,stocks:{...lot.stocks,[wh]:Number(lot.stocks[wh]??0)+qty}};delete before.recombinedAt;delete before.partialProductId;
        } else if(lot.remainingQuantity!==0||before.remainingQuantity!==qty)throw stockConflict();
        if(!Number.isSafeInteger(qty)||qty<=0)throw stockConflict();
        await move(partial,wh,-1,d,"perfume-recombine-void-out");await move(p,wh,qty,d,"perfume-recombine-void-in");lots[index]=before;await setLots(p,lots);
        await products.updateOne({id:partial.id},{$set:{isArchived:true,archivedAt:new Date()}},{session});
      }
    }
    await documents.updateOne({id:d.id,status:"posted"},{$set:{status:"voided",voidedAt:new Date().toISOString(),voidReason:String(body.reason??"إلغاء من إدارة التقسيمات")}},{session});
  }
  if(kind){const made=await post(kind,body);return {handled:true,result:made.result};}
  if(["perfume-bottle.update","perfume-bottle.archive","perfume-bottle.restore"].includes(type)){
    const p=await product(body.id);if(p.perfumeForm!=="bottle")throw fail("المنتج ليس زجاجة تقسيمات",400);
    const before={...snapshotBottle(p),note:p.note??null};
    if(body.expectedProduct){
      const expected=body.expectedProduct as Row;
      const current=Object.hasOwn(expected,"note")?before:snapshotBottle(p);
      if(JSON.stringify(expected)!==JSON.stringify(current))throw fail("تغيرت الزجاجة. حدّث الصفحة وأعد المحاولة.");
    }
    if(type==="perfume-bottle.archive"){
      if(total(p)!==0)throw fail("لا يمكن أرشفة زجاجة لها مخزون. صحح الرصيد أو انقل الكميات أولًا.");
      await base(db,session,{type:"product.delete",id:p.id});await catalogAudit(await product(p.id),before,type);return {handled:true,result:p.id};
    }
    if(type==="perfume-bottle.restore"){
      if(!p.isArchived)throw fail("الزجاجة نشطة بالفعل");
      await base(db,session,{type:"product.restore",id:p.id});await catalogAudit(await product(p.id),before,type);return {handled:true,result:p.id};
    }
    if(p.isArchived)throw fail("استعد الزجاجة من الأرشيف قبل تعديلها");
    const name=String(body.name??"").trim(),size=positive(body.sizeMl,"حجم الزجاجة"),cost=positive(body.cost,"التكلفة المرجعية");
    if(!name||name.length>160)throw fail("اسم الزجاجة غير صالح",400);
    if(await products.findOne({id:{$ne:p.id},perfumeForm:"bottle",name,decantSizeMl:size,isArchived:{$ne:true}},{session}))throw fail("زجاجة بنفس الاسم والحجم موجودة بالفعل");
    const note=Object.hasOwn(body,"note")?noteText(body.note)||null:p.note??null;
    await products.updateOne({id:p.id},{$set:{name,decantSizeMl:size,pieceCost:cost,note,updatedAt:new Date()}},{session});
    const fresh=await product(p.id);await catalogAudit(fresh,before,type);
    await documents.updateMany({perfumeManagementType:"bottle",managementProductId:String(p.id),status:"posted"},{$set:{status:"voided",voidedAt:new Date().toISOString(),voidReason:"تم تحديث التعريف من قائمة الزجاج",supersededByCatalog:true}},{session});
    await db.collection("appSettings").updateOne({_id:"perfume-defaults",bottleProductId:String(p.id)},{$set:{fillMl:size}},{session});
    return {handled:true,result:p.id};
  }
  if(type==="perfume-management.void"||type==="perfume-stock-operation.void"){
    const d=await document();await undo(d);return {handled:true,result:d.id};
  }
  if(type==="perfume-management.update"){
    const d=await document(),k=managementKind(d)!;
    if(k==="bottle")return handlePerfumeManagementCommand(db,session,{...body,type:"perfume-bottle.update",id:d.managementProductId},base,core);
    let replacement:Row=body;
    if(k==="yield-correction"||k==="recombine"){
      const wh=String(d.warehouseId),prior=d.managementInput as Row|undefined;
      const oldActual=d.actualQuantity??prior?.actualQuantity??(d.partialProductId?(d.perfumeLotBefore as PerfumeLot|undefined)?.stocks?.[wh]:(d.perfumeLotAfter as PerfumeLot|undefined)?.stocks?.[wh]);
      const same=String(body.decantProductId??d.decantProductId)===String(d.decantProductId)&&String(body.lotId??d.perfumeLotId)===String(d.perfumeLotId)&&String(body.warehouseId??d.warehouseId)===wh&&Number(body.actualQuantity??oldActual)===Number(oldActual);
      if(d.perfumeStockTreatment!=="quantity-correction"&&!same)throw fail("هذه تسوية قديمة لها معالجة محفوظة؛ لتغيير الكمية أو المخزن أو الدفعة ألغِها أولًا ثم أنشئ تصحيح كمية جديدًا دون أرباح أو خسائر.");
      replacement={...prior,decantProductId:d.decantProductId,lotId:d.perfumeLotId,warehouseId:d.warehouseId,actualQuantity:oldActual,...body};
      if(!Object.hasOwn(body,"note"))delete replacement.note;
      if(same&&!d.partialProductId&&d.perfumeStockOperationType==="reconciliation"){
        // A neutral edit keeps its signed effect even when an earlier canceled
        // sale has restored extra liquid since the original absolute count.
        await undo(d);
        const current=await product(d.decantProductId),lot=lotsOf(current).find(item=>item.id===d.perfumeLotId);
        if(!lot)throw stockConflict();
        replacement={...replacement,actualQuantity:roundMl(Number(lot.stocks[wh]??0)+Number(d.stockDelta))};
        const made=await post(k,replacement,d);await linkRevision(d,made.documentId);return {handled:true,result:made.documentId};
      }
    }
    // A correction is a new linked revision. The prior document, all its lines
    // and reversal movements remain queryable; failure rolls the entire edit back.
    await undo(d);
    const made=await post(k,replacement,d);await linkRevision(d,made.documentId);return {handled:true,result:made.documentId};
  }
  if(type==="adjustment.update"||type==="adjustment.void"){
    const d=await documents.findOne({id:String(body.documentId??"")},{session});
    if(d?.perfumeStockOperationType==="unit-conversion")throw fail("هذا سند تهيئة وحدة قياس محفوظ؛ لا يُعدل أو يُلغى كتسوية مخزون");
    if(d&&managementKind(d))throw fail("استخدم إدارة التقسيمات لتعديل أو إلغاء هذه العملية حتى تبقى الدفعات متطابقة.");
    if(type==="adjustment.update"&&d&&d.productArchiveStockClearance!==true&&await products.findOne({id:{$in:rows(d.lines).map(line=>String(line.productId))},perfumeForm:"decant"},{session}))throw fail("صحّح سائل التقسيمات من تسوية مخزون التقسيمات، أو سجّل الفاقد من الاستهلاك؛ لا يمكن تغييره بتصحيح مخزون عام");
  }
  if(type==="adjustment.post"){
    const ids=rows(body.lines).map(line=>String(line?.productId??""));
    if(ids.length&&await products.findOne({id:{$in:ids},perfumeForm:"decant"},{session}))throw fail("صحّح سائل التقسيمات من تسوية مخزون التقسيمات، أو سجّل الفاقد من الاستهلاك؛ لا يمكن تغييره بتصحيح مخزون عام");
    if(ids.length&&await products.findOne({id:{$in:ids},perfumeForm:"bottle"},{session}))throw fail("سوِّ الزجاج من جرد زجاج التقسيمات لتحديد الكسر أو التلف أو تصحيح خطأ الإدخال",400);
  }
  return {handled:false};
}
