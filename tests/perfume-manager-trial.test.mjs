import test from "node:test";
import assert from "node:assert/strict";
import { sqliteHarness } from "./sqlite-harness.mjs";
import { execute } from "../app/api/command/route.ts";
import { activityMutation, activityNotice } from "../lib/activity.ts";
import { deliverBatch, linkMirror, remaining, toMirrorEvents } from "../lib/mirror-outbox.ts";

const wh="display";
const binding={origin:"https://demo.invalid",deviceId:"fake",storeId:"dummy",shopName:"Test",shopId:"s",keyHash:"h"};
const actor={type:"local",name:"Synthetic"};
async function fixture(t){
  const h=await sqliteHarness();
  t.after(()=>h.close());
  await h.reset();
  const db=h.db;
  await db.collection("warehouses").insertOne({id:wh,name:"Test",isSalesDefault:true});
  await db.collection("paymentAccounts").insertOne({id:"cash",code:"cash",name:"Cash",isActive:true,balance:0,openingBalance:0});
  await db.collection("productCategories").insertOne({id:"cat",name:"عود"});
  await db.collection("products").insertMany([
    {id:"full",sku:"1",name:"Test Oud",categoryId:"cat",perfumeForm:"full",stocks:{[wh]:3},openingCost:10000,lastPurchaseCost:10000,piecePrice:15000},
    {id:"b5",sku:"2",name:"5ml bottle",perfumeForm:"bottle",decantSizeMl:5,openingCost:20,lastPurchaseCost:20,stocks:{[wh]:20}},
  ]);
  const run=body=>activityMutation(db,body.type,body,actor,session=>execute(db,session,body));
  const events=[];
  async function sync(){
    let limit=8;
    while(remaining(db)&&limit-->0)await deliverBatch(db,binding,async rows=>{
      events.push(...rows);
      return rows.map(r=>r.id);
    });
    assert.equal(remaining(db),0);
  }
  const product=id=>events.findLast(e=>e.kind==="product"&&e.entityId===id);
  return {db,run,sync,events,product};
}

test("live perfume split and two 5 ml fills preserve product IDs, ml, inventory and settlement",async t=>{
  const {db,run,sync,events,product}=await fixture(t);
  await linkMirror(db,binding);
  await sync();
  assert.equal(product("full").category,"عود");
  const id=await run({type:"perfume-split.post",sourceProductId:"full",warehouseId:wh,volumeMl:100,priceBasisMl:10,salePrice:1500});
  const decant=await db.collection("products").findOne({perfumeForm:"decant"});
  await sync();
  assert.equal(product("full").stock,2);
  assert.equal(product("full").decantSizeMl,100);
  assert.equal(product(decant.id).stock,100);
  assert.equal(product(decant.id).quantityUnit,"ml");
  assert.equal(product(decant.id).parentProductId,"full");
  assert.equal(product(decant.id).decantPriceBasisMl,10);
  const split=events.find(e=>e.kind==="stock"&&e.operation==="perfume-split");
  assert.ok(id&&split);
  assert.equal(split.sourceProductId,"full");
  assert.equal(split.decantProductId,decant.id);
  assert.equal(split.lines.find(l=>l.productId==="full").quantityUnit,"piece");
  assert.equal(split.lines.find(l=>l.productId===decant.id).quantityUnit,"ml");
  const saleId=await run({type:"decant-sale.post",paymentMethod:"cash",lines:[{productId:decant.id,quantity:2,fillMl:5,bottleProductId:"b5",unitPrice:600}]});
  let sent;
  await assert.rejects(deliverBatch(db,binding,async rows=>{sent=JSON.stringify(rows);throw Error("offline")}));
  const count=events.length;
  await sync();
  assert.equal(JSON.stringify(events.slice(count)),sent);
  const sale=events.find(e=>e.entityId===saleId&&e.kind==="sale");
  assert.equal(sale.total,1200);
  assert.equal(sale.profit,160);
  assert.equal(sale.lines[0].fillMl,5);
  assert.equal(sale.lines[0].liquidQuantityMl,10);
  assert.equal(sale.lines[0].bottleQuantity,2);
  assert.equal(sale.lines[0].bottleProductId,"b5");
  assert.equal(sale.liquidQuantityMl,10);
  assert.equal(product(decant.id).stock,90);
  assert.equal(product("b5").stock,18);
  assert.equal(product("full").stock,2);
  assert.equal(events.findLast(e=>e.operation==="payment-account").balance,1200);
  assert.ok(events.every(e=>e.edition==="perfume"));
  await run({type:"decant-sale.void",documentId:saleId});
  await sync();
  assert.equal(events.findLast(e=>e.entityId===saleId).action,"void");
  assert.equal(product(decant.id).stock,100);
  assert.equal(product("b5").stock,20);
  assert.equal(events.findLast(e=>e.operation==="payment-account").balance,0);
});

test("pre-link stale journal is reconciled once with actual multi-warehouse stock, with no confidential lot data",async t=>{
  const {db,events,product,sync}=await fixture(t);
  await activityNotice(db,actor,"product.create","product","full",null,{id:"full",name:"stale",stocks:{[wh]:15}});
  await db.collection("products").updateOne({id:"full"},{$set:{stocks:{[wh]:"2",other:1},perfumeNote:"hide",perfumeLots:[{sourceProductName:"hide"}]}});
  await linkMirror(db,binding);await sync();
  const snapshot=product("full");
  assert.equal(snapshot.operation,"inventory-snapshot");
  assert.equal(snapshot.stock,3);
  assert.equal(snapshot.label,"Test Oud");
  assert.doesNotMatch(JSON.stringify(events),/hide/);
  assert.equal(events.filter(e=>e.kind==="sale"||e.kind==="purchase").length,0);
});

test("legacy portions, a partial bottle, a normal return and a conflicting return retain distinct meanings",()=>{
  const event={id:"fixture",actor,recordedAt:new Date().toISOString(),changes:[
    {entityType:"product",entityId:"p",after:{perfumeForm:"decant",stocks:{a:7,b:1}}},
    {entityType:"product",entityId:"partial",after:{perfumeForm:"partial",partialSourceProductId:"a",partialVolumeMl:7.5,stocks:{a:1}}},
    {entityType:"document",entityId:"r",after:{kind:"return",lines:[{quantity:2,costAtSale:8,lineTotal:20,grossProfit:4}]}},
    {entityType:"document",entityId:"bad",after:{kind:"return",lines:[{quantity:2,costAtSale:8,lineTotal:20,grossProfit:1}]}}
  ]};
  const [legacy,partial,ret,bad]=toMirrorEvents(event);
  assert.equal(legacy.quantityUnit,"portion");
  assert.equal(legacy.stock,8);
  assert.equal(partial.quantityUnit,"piece");
  assert.equal(partial.parentProductId,"a");
  assert.equal(partial.partialVolumeMl,7.5);
  assert.equal(ret.profit,4);
  assert.equal(bad.profit,undefined);
});
