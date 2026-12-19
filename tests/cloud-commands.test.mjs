import test from "node:test";
import assert from "node:assert/strict";
import { cloudCommand } from "../lib/cloud-commands.ts";
import { cloudCategoryId,cloudPartyId,cloudWarehouseId } from "../lib/cloud-projection.ts";
import { lockPack, normalizeLine, split } from "../app/pack-math.mjs";
import { invoiceDraftAmountPayload } from "../app/invoice-line-amount.ts";

const state={shopId:"synthetic",revision:11,
  products:[{id:"p1",name:"ورد",category:"عطور",packSize:3,stock:30,cost:8,price:10,boxPrice:30,boxCost:24}],
  docs:[{entityId:"doc1",kind:"sale",day:"2026-12-19",party:"عميل",label:"مرجع",
    total:30,tenders:[{method:"cash",amount:10},{method:"note",amount:20}],
    lines:[{productId:"p1",quantity:3,packSize:3,boxes:1,pieces:0,price:30,basis:"box",unitPrice:10}]}]};
const invoke=(input,source=state,events=[])=>cloudCommand(input,source,events,"attempt");
const product={type:"product.create",name:"زهور",categoryId:cloudCategoryId("عطور"),pieceCost:"5",piecePrice:"15",
  openingWarehouseId:cloudWarehouseId,openingStock:14,openingPieces:2,openingCartons:1,packSize:12,
  boxCost:"60",boxPrice:"180",barcode:"",expiryDate:"",note:"",wholesalePrice:""};
const sale={type:"sale.post",businessDate:"2026-12-19",warehouseId:cloudWarehouseId,partyId:"cloud-name:الحسن",pricingMode:"retail",
  lines:[{productId:"p1",quantity:2,piecePrice:10}],paymentMethod:"note",paidAmount:3,
  tenders:[{method:"account-bankily",amount:3},{method:"note",amount:17}]};

test("native product maps carton counts and one cloud warehouse without exposing local fields",()=>{
  const empty={...state,products:[],docs:[]};
  assert.equal(invoke({...product,categoryId:"system:perfume:fragrances"},empty).category,"العطور");
  assert.deepEqual(invoke(product),{shopId:"synthetic",requestId:"attempt",revision:11,kind:"product",action:"create",
    name:"زهور",category:"عطور",packSize:12,stock:14,cost:5,price:15,boxCost:60,boxPrice:180});
  assert.equal(invoke({...product,packSize:0,openingStock:0,openingPieces:0,openingCartons:0,boxCost:"",boxPrice:""}).packSize,1);
  for(const bad of [{openingWarehouseId:"local"},{barcode:"x"},{note:"x"},{wholesalePrice:7},{businessDate:"2025-12-31"},
    {categoryId:"missing"},{openingPieces:3},{boxCost:0},{shopId:"spoof"},{type:"product.update"}])assert.throws(()=>invoke({...product,...bad}));
});

test("native credit name, selected customer and split payment preserve the exact tender distribution",()=>{
  const copy=structuredClone(state);
  const result=invoke(sale);
  assert.equal(result.party,"الحسن");
  assert.equal(result.total,20);
  assert.deepEqual(result.tenders,[{method:"bankily",amount:3},{method:"note",amount:17}]);
  assert.equal(invoke({...sale,partyId:cloudPartyId("عميل")}).party,"عميل");
  assert.deepEqual(state,copy);
  for(const patch of [{warehouseId:"wrong"},{partyId:null},{partyId:"not-found"},{paidAmount:5},{paymentMethod:"cash"},
    {tenders:[{method:"account-cash",amount:2},{method:"cash",amount:18}]},{businessDate:"2026-02-29"},
    {lines:[{productId:"p1",quantity:2,piecePrice:10,lineTotal:15}]},{lines:[{productId:"unknown",quantity:2,piecePrice:10}]},
    {pricingMode:"wholesale"},{tenders:[{method:"other",amount:20}]},{type:"decant-sale.post"}])assert.throws(()=>invoke({...sale,...patch}));
});

test("native purchase from the pack editor retains mixed boxes and loose items, supplier name, and partial credit",()=>{
  const draft={productId:"p1",quantity:"4",unitPrice:"24",piecePrice:"",actualQuantity:"",countUnit:"piece",forceUnit:"carton",
    manualPack:{size:3,boxes:1,loose:1}};
  const p={...state.products[0],pieceCost:8};
  const row=normalizeLine(p,draft,"unitPrice");
  const line={entry:lockPack(p,draft,"unitPrice"),productId:p.id,quantity:Number(row.quantity),unitPrice:Number(row.unitPrice),
    ...invoiceDraftAmountPayload(row,"unitPrice")};
  const tenders=split(32,[{method:"account-cash",amount:10},{method:"account-masrvi",amount:12}],
    [{id:"account-cash",isActive:true},{id:"account-masrvi",isActive:true}]).allocations;
  const cmd=invoke({type:"purchase.post",warehouseId:cloudWarehouseId,partyId:"cloud-name:المورّد",lines:[line],paymentMethod:"note",tenders});
  assert.equal(cmd.kind,"purchase");
  assert.deepEqual(cmd.lines,[{productId:"p1",boxes:1,pieces:1,price:24,basis:"box"}]);
  assert.deepEqual(cmd.tenders,[{method:"cash",amount:10},{method:"masrvi",amount:12},{method:"note",amount:10}]);
  assert.equal(cmd.total,32);
});

test("native edit preserves prior day and label and rejects stale edits, unavailable and legacy invoices",()=>{
  const edit={...sale,type:"sale.update",documentId:"doc1",expectedRevision:0,businessDate:undefined};
  const result=invoke(edit);
  assert.equal(result.day,"2026-12-19");
  assert.equal(result.label,"مرجع");
  assert.equal(result.action,"update");
  assert.equal(result.entityId,"doc1");
  const correction={type:"sale.update",dateOnly:true,documentId:"doc1",expectedRevision:0,businessDate:"2026-12-17"};
  const fixed=invoke(correction);
  assert.equal(fixed.day,"2026-12-17");
  assert.equal(fixed.party,"عميل");
  assert.deepEqual(fixed.tenders,state.docs[0].tenders);
  assert.deepEqual(fixed.lines,[{productId:"p1",boxes:1,pieces:0,basis:"box",price:30}]);
  assert.throws(()=>invoke({...correction,lines:[]}));
  assert.throws(()=>invoke({...correction,expectedRevision:undefined}));
  assert.throws(()=>invoke(edit,state,[{kind:"sale",entityId:"doc1",action:"update"}]),{status:409});
  for(const flags of [{legacy:true},{voided:true},{kind:"purchase"}])
    assert.throws(()=>invoke(edit,{...state,docs:[{...state.docs[0],...flags}]}),{status:409});
  assert.deepEqual(invoke({type:"sale.void",documentId:"doc1"}),{shopId:"synthetic",requestId:"attempt",revision:11,kind:"sale",action:"void",entityId:"doc1"});
});

test("native expense uses entered day, selected account and amount, and never loses category or mixed payments",()=>{
  const expense={type:"expense.post",title:"نقل",amount:120.5,paymentMethod:"account-bank",occurredAt:"2026-12-18",expenseCategoryId:""};
  const result=invoke(expense);
  assert.equal(result.day,"2026-12-18");
  assert.equal(result.label,"نقل");
  assert.deepEqual(result.tenders,[{method:"bank",amount:120.5}]);
  assert.throws(()=>invoke({...expense,expenseCategoryId:"custom"}));
  const old={...result,entityId:"exp1"};
  const state2={...state,docs:[old]};
  const edit={...expense,type:"expense.update",documentId:"exp1",amount:140};
  assert.equal(invoke(edit,state2).total,140);
  assert.throws(()=>invoke(edit,{...state,docs:[{...old,tenders:[{method:"cash",amount:110},{method:"bank",amount:10.5}]}]}));
});
