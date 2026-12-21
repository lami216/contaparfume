import { invoiceAmountNumber, resolveInvoiceLineTotal, sumInvoiceLineTotals } from "../app/invoice-line-amount.ts";
import { validInvoiceDay } from "./invoice-dates.ts";
import { shopDayAt, validDayCutoff } from "./shop-day.ts";
import { FRAGRANCE_DEFAULT_CATEGORY } from "./perfume-system-categories.ts";
import { cloudCategoryId, cloudDocumentRevision, cloudMethods, cloudPartyId, cloudWarehouseId } from "./cloud-projection.ts";

type Row = Record<string, unknown>;
const present = (x:unknown) => x != null && x !== "";
const round = (n:number) => Math.round(n * 1e6) / 1e6;
function check(ok:unknown, message:string, status=400):asserts ok {
  if (!ok) throw Object.assign(new Error(message), {status});
}
function record(value:unknown):Row {
  check(value && typeof value==="object" && !Array.isArray(value),"بيانات الحركة غير صالحة");
  return value as Row;
}
function rows(value:unknown) {
  check(Array.isArray(value),"بيانات المتجر غير مكتملة");
  return value.map(record);
}
function text(value:unknown, max=160) {
  check(typeof value==="string" && value.trim() && value.length<=max,"تحقق من الاسم أو الرقم المدخل");
  return value.trim();
}
function valueOf(value:unknown, allowZero=false) {
  const n=invoiceAmountNumber(value);
  check(n!==null && n<=1e12 && (allowZero || n>0),"تحقق من المبلغ والكمية");
  return n;
}
function amount(value:unknown, allowZero=false) {
  const n=valueOf(value,allowZero);
  check(n===round(n),"يدعم المتجر السحابي ست منازل عشرية كحد أقصى");
  return n;
}
function dayOf(day:unknown) {
  const value=validInvoiceDay(day);
  check(value,"التاريخ غير صالح");
  return value;
}
function fields(row:Row, allowed:string[]) {
  check(!Object.keys(row).some(key=>!allowed.includes(key)&&present(row[key])),
    "توجد بيانات لا يدعمها إصدار الخادم الحالي. لم تُحفظ الحركة.");
}

function product(body:Row, products:Row[]) {
  check(![body.barcode,body.expiryDate,body.note,body.wholesalePrice,body.businessDate].some(present),
    "لا يدعم هذا الخادم الباركود أو الصلاحية أو الملاحظات أو سعر الجملة أو تغيير تاريخ المخزون الأولي.");
  fields(body,["type","name","pieceCost","piecePrice","boxCost","boxPrice","packSize","openingStock","openingPieces",
    "openingCartons","openingWarehouseId","categoryId","categoryName","confirmSensitive"]);
  const packSize=amount(body.packSize||1), stock=amount(body.openingStock||0,true);
  check(Number.isSafeInteger(packSize)&&packSize<=1e8,"حجم الكرتون غير صالح");
  const cost=amount(body.pieceCost||0,true), price=amount(body.piecePrice);
  if (stock) check(body.openingWarehouseId===cloudWarehouseId&&cost>0,"تحقق من المخزن وتكلفة رصيد البداية");
  if (present(body.openingCartons)||present(body.openingPieces)) {
    const boxes=amount(body.openingCartons??0,true), pieces=amount(body.openingPieces??0,true);
    check(Number.isSafeInteger(boxes)&&round(boxes*packSize+pieces)===stock,"رصيد البداية لا يطابق الكمية");
  }
  const boxCost=present(body.boxCost)?amount(body.boxCost,true):round(cost*packSize);
  const boxPrice=present(body.boxPrice)?amount(body.boxPrice):round(price*packSize);
  check(round(boxCost/packSize)===cost && round(boxPrice/packSize)===price,"سعر الكرتون لا يطابق سعر الفرد");
  let category=present(body.categoryName)?text(body.categoryName,100):"";
  // An empty perfume catalogue still exposes the built-in category in PackProduct.
  if (body.categoryId===FRAGRANCE_DEFAULT_CATEGORY.id) {
    check(!category||category===FRAGRANCE_DEFAULT_CATEGORY.name,"لم نجد فئة المنتج في المتجر",409);
    category=FRAGRANCE_DEFAULT_CATEGORY.name;
  } else if (present(body.categoryId)) {
    const ref=products.find(p=>typeof p.category==="string"&&p.category&&cloudCategoryId(p.category)===body.categoryId);
    check(ref && (!category||ref.category===category),"لم نجد فئة المنتج في المتجر",409);
    category=text(ref.category,100);
  }
  return {kind:"product",action:"create",name:text(body.name),category,packSize,stock,cost,price,boxCost,boxPrice};
}

function partyName(body:Row, docs:Row[]) {
  const name=present(body.partyName)?text(body.partyName):"";
  if (!present(body.partyId)) return name;
  const id=String(body.partyId);
  // A draft-only name is sent with the invoice, never as a created contact.
  if (id.startsWith("cloud-name:")) {
    const draft=text(id.slice("cloud-name:".length));
    check(!name||name===draft,"بيانات الطرف غير متطابقة");
    return draft;
  }
  const ref=docs.find(d=>typeof d.party==="string"&&d.party&&cloudPartyId(d.party)===id);
  check(ref && (!name||name===ref.party),"لم نجد الطرف في هذا المتجر. أعد اختياره.",409);
  return text(ref.party);
}

function payments(body:Row, state:Row, total:number, party:string, old?:Row) {
  const methods=cloudMethods(state);
  const methodOf=(id:unknown) => {
    if (id==="note")return "note";
    const code=methods.find(m=>"account-"+m===id) ?? methods.find(m=>m===id);
    check(code&&code.length<=60,"وسيلة الدفع غير موجودة في المتجر");
    return code;
  };
  const header=methodOf(body.paymentMethod);
  check(body.tenders!==undefined || !old || rows(old.tenders).length<=1,"يلزم تحديد كل وسائل الدفع عند تعديل فاتورة مختلطة");
  const source=body.tenders===undefined?[{method:header,amount:total}]:rows(body.tenders);
  const tenders=source.map(part=>{
    fields(part,["method","amount"]);
    return {method:methodOf(part.method),amount:amount(part.amount)};
  });
  check(tenders.length>0&&tenders.length<=24 && new Set(tenders.map(t=>t.method)).size===tenders.length,"تحقق من وسائل الدفع المكررة");
  const due=tenders.find(t=>t.method==="note")?.amount??0;
  check(!due || party,"اختر اسم الطرف لتسجيل الدين");
  check(header===(due?"note":tenders[0].method),"وسيلة الدفع لا تطابق التوزيع");
  check(sumInvoiceLineTotals(tenders.map(t=>t.amount),true)===total,"مجموع وسائل الدفع لا يطابق الفاتورة");
  if (present(body.paidAmount)||present(body.cashAmount)) {
    check(amount(body.paidAmount??body.cashAmount,true)===round(total-due),"المبلغ المدفوع لا يطابق التوزيع");
  }
  return tenders;
}

// The native editor normalizes quantities to individual units but retains the
// operator's carton price and counts in entry. V7 also checks the stored pair
// when a unit price matches the catalogue. Never submit a different line total.
function lineInput(line:Row, product:Row, sale:boolean) {
  const key=sale?"piecePrice":"unitPrice";
  fields(line,["productId","quantity",key,"entry","lineTotal"]);
  const quantity=amount(line.quantity), unit=valueOf(line[key]), size=valueOf(product.packSize);
  const total=amount(resolveInvoiceLineTotal(quantity,unit,line.lineTotal,present(line.lineTotal)));
  const entry=line.entry?record(line.entry):{};
  if (entry.packSnapshot && size>1) {
    check(record(entry.packSnapshot).size===size,"تغيّر حجم الكرتون. أعد فتح الفاتورة.",409);
  }
  const split=entry.manualPack?record(entry.manualPack):null;
  const boxes=split?amount(split.boxes,true):size>1?Math.floor(quantity/size):0;
  const pieces=split?amount(split.loose,true):round(quantity-boxes*size);
  check(Number.isSafeInteger(boxes)&&boxes<=1e8&&pieces<=1e8&&round(boxes*size+pieces)===quantity,"توزيع الكراتين والأفراد غير صحيح");
  const box=size>1&&entry.forceUnit==="carton";
  const basis=box?"box":"piece";
  const price=round(box?valueOf(entry[key]):unit);
  const catalogue=sale?product.price:product.cost, boxRate=sale?product.boxPrice:product.boxCost;
  const paired=!box&&boxRate!=null&&price===round(Number(catalogue));
  const expected=paired?round(quantity*Number(boxRate)/size):round(quantity*price/(box?size:1));
  check(expected===total,"سعر الوحدة في الخادم لا يعطي نفس مجموع السطر. راجع السعر والكمية.");
  return {line:{productId:product.id,boxes,pieces,basis,price},total};
}

function dateCorrection(old:Row, day:string, products:Map<unknown,Row>) {
  check(old.day!==day,"اختر تاريخًا جديدًا للفاتورة");
  const lines=rows(old.lines).map(row=>{
    const p=products.get(row.productId);
    check(p && p.packSize===row.packSize,"تغيّر المنتج منذ تسجيل الفاتورة",409);
    const sale=old.kind==="sale";
    const ref=sale?p.price:p.cost, pair=sale?p.boxPrice:p.boxCost;
    const paired=row.basis==="piece"&&pair!=null&&row.price===round(Number(ref));
    const rate=paired?Number(pair)/Number(p.packSize):Number(row.price)/(row.basis==="box"?Number(p.packSize):1);
    check(rate===row.unitPrice,"يتغيّر سعر السطر عند إعادة حساب الفاتورة. لم يُحفظ التاريخ.",409);
    return {productId:row.productId,boxes:row.boxes,pieces:row.pieces,basis:row.basis,price:row.price};
  });
  return {day,party:old.party,label:old.label,lines,tenders:old.tenders};
}

/** Translate only what the original V7 service can represent. The caller
 * pins the observed shop revision and replays the exact request on retry.
 * This function does not write to or open any local database. */
export function cloudCommand(body:Row, state:Row, events:Row[], requestId:string):Row {
  const products=rows(state.products), docs=rows(state.docs);
  const revision=state.revision;
  check(Number.isSafeInteger(revision)&&Number(revision)>=0,"أعد تحميل المتجر",409);
  const base={shopId:text(state.shopId),requestId:text(requestId),revision};
  if(body.type==="day-cutoff.update"){
    fields(body,["type","dayCutoff"]);
    check(validDayCutoff(state.dayCutoff),"حدّث خادم المتجر قبل تعديل وقت انتهاء اليوم",409);
    check(validDayCutoff(body.dayCutoff),"وقت انتهاء اليوم غير صالح");
    return {...base,kind:"settings",action:"update",dayCutoff:body.dayCutoff};
  }
  if (body.type==="product.create") return {...base,...product(body,products)};
  const operation=/^(sale|purchase|expense)\.(post|update|void)$/.exec(String(body.type));
  check(operation,"هذه العملية غير متاحة في إصدار المتجر السحابي الحالي. لم يُحفظ أي تغيير.",409);
  const kind=operation[1], action=operation[2]==="post"?"create":operation[2];
  const old=action!=="create"?docs.find(d=>d.entityId===body.documentId&&d.kind===kind):undefined;
  if (action!=="create") {
    check(old&&!old.voided&&!old.legacy,"الفاتورة غير موجودة أو للقراءة فقط",409);
    if (body.expectedRevision!==undefined) check(body.expectedRevision===cloudDocumentRevision(old,events),
      "تغيّرت الفاتورة منذ فتحها. أعد فتحها قبل التعديل.",409);
  } else check(!present(body.documentId),"رقم الفاتورة غير صالح");
  const explicit=kind==="expense"?body.occurredAt:body.businessDate;
  const command={...base,kind,action,...(old?{entityId:old.entityId}:validDayCutoff(state.dayCutoff)?
    (explicit==null?{autoDay:true}:{explicitDay:true}):{})};
  const reference=["type","documentId","expectedRevision"];
  if (action==="void") {
    fields(body,reference);
    return command;
  }
  const today=shopDayAt(new Date(),typeof state.dayCutoff==="string"?state.dayCutoff:undefined);
  if (kind==="expense") {
    check(!present(body.expenseCategoryId),"هذا الخادم لا يدعم تصنيف المصروفات");
    fields(body,[...reference,"title","paymentMethod","amount","occurredAt","useSaveDay"]);
    const label=text(body.title), total=amount(body.amount);
    const day=dayOf(body.occurredAt??(body.useSaveDay?today:old?.day??today));
    const party=old?.party?text(old.party):"";
    const tenders=payments(body,state,total,party,old);
    check(tenders[0].method!=="note"&&!old?.due,"هذا المصروف يتطلب وسيلة دفع مباشرة");
    return {...command,day,label,total,tenders,party};
  }
  const day=dayOf(body.businessDate??old?.day??today);
  if (old && old.day!==day) check(body.expectedRevision!==undefined,"أعد فتح الفاتورة قبل تعديل التاريخ",409);
  const byId=new Map(products.map(p=>[p.id,p]));
  if (body.dateOnly===true) {
    check(old,"اختر فاتورة لتصحيح التاريخ");
    fields(body,[...reference,"businessDate","dateOnly"]);
    return {...command,...dateCorrection(old,day,byId)};
  }
  fields(body,[...reference,"warehouseId","partyId","partyName","pricingMode","paymentMethod","tenders","paidAmount","cashAmount","lines","businessDate"]);
  check(!present(body.pricingMode)||body.pricingMode==="retail","هذا الخادم لا يدعم وضع الجملة");
  check(body.warehouseId===cloudWarehouseId,"اختر مخزن المتجر السحابي");
  const items=rows(body.lines);
  check(items.length>0&&items.length<=500,"تحقق من عدد بنود الفاتورة");
  const matched=items.map(line=>{
    const p=byId.get(line.productId);
    check(p,"منتج غير موجود في هذا المتجر",409);
    return lineInput(line,p,kind==="sale");
  });
  const lines=matched.map(m=>m.line);
  check(new Set(lines.map(l=>l.productId)).size===lines.length,"تكرار منتج في الفاتورة");
  const total=sumInvoiceLineTotals(matched.map(m=>m.total),true);
  const party=partyName(body,docs), tenders=payments(body,state,total,party,old);
  return {...command,day,party,label:old?.label??"",lines,tenders,total};
}
