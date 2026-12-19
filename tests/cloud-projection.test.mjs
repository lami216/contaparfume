import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { SqliteDatabase, ensureDatabaseSchema } from "../lib/sqlite.ts";
import { CAPABILITIES } from "../lib/auth.ts";
import { withCloudScope } from "../lib/cloud-runtime.ts";
import { projectCloud, cloudDocumentRevision, cloudWarehouseId, cloudPartyId } from "../lib/cloud-projection.ts";
import { GET as bootstrap } from "../app/api/bootstrap/route.ts";
import { GET as history } from "../app/api/history/route.ts";
import { GET as activity } from "../app/api/activity/route.ts";
import { GET as reports } from "../app/api/reports/route.ts";

function database(t) {
  const native = new Database(":memory:");
  t.after(()=>native.close());
  ensureDatabaseSchema(native);
  return new SqliteDatabase(native);
}

function fixture(){
  const product = {id:"oud",name:"عود",category:"عطور",packSize:3,price:10,boxPrice:30,cost:6,boxCost:18,stock:8};
  const sale = (quantity)=>({
    entityId:"s1",kind:"sale",number:"1",total:quantity*10,party:"سالم",day:"2026-12-19",paid:15,due:quantity*10-15,
    lines:[{productId:"oud",name:"عود",quantity,unitPrice:10,price:30,basis:"box",lineTotal:quantity*10,cost:6,packSize:3,boxes:Math.floor(quantity/3),pieces:quantity%3}],
    tenders:[{method:"cash",amount:10},{method:"bankily",amount:5},{method:"note",amount:quantity*10-15}],
  });
  const expense={entityId:"x2",kind:"expense",number:"2",label:"الماء",total:6,day:"2026-12-20",paid:6,due:0,lines:[],
    tenders:[{method:"cash",amount:4},{method:"bankily",amount:2}]};
  const purchase={entityId:"p3",kind:"purchase",number:"3",total:12,day:"2026-12-20",paid:0,due:12,party:"سالم",
    lines:[{productId:"oud",name:"عود",quantity:2,unitPrice:6,lineTotal:12}],tenders:[{method:"note",amount:12}]};
  const state={shopId:"demo",shopName:"اختبار",products:[product],docs:[sale(4),expense,purchase],next:4,revision:5};
  const events=[
    {kind:"product",entityId:"oud",label:product.name,stock:10,cost:6,price:10,at:"2026-12-18T09:00:00.000Z"},
    {...sale(3),at:"2026-12-20T00:30:00.000Z"},
    {...expense,at:"2026-12-20T05:30:00.000Z"},
    {...purchase,at:"2026-12-20T09:30:00.000Z"},
    {...sale(4),before:sale(3),at:"2026-12-26T09:00:00.000Z",action:"update"},
  ].map((row,i)=>({id:"event"+i,seq:i+10,actor:"بائع",deviceId:"D1",action:"create",...row}));
  return {state,events};
}
async function read(db,fn,path){
  const principal={principalType:"user",name:"موظف",userId:"worker",permissions:[...CAPABILITIES]};
  const response=await withCloudScope({db,principal},()=>fn(new Request("http://localhost/api/"+path)));
  const result=await response.json();
  assert.equal(response.status,200,result.error);
  return result;
}
test("cloud bootstrap and native history use effective dates and server balances, without duplicating edits",async t=>{
  const db=database(t), {state,events}=fixture();
  await projectCloud(db,state,events);
  const data=await read(db,bootstrap,"bootstrap");
  assert.equal(data.branding.storeName,state.shopName);
  assert.deepEqual(data.warehouses.map(w=>w.id),[cloudWarehouseId]);
  assert.equal(data.products[0].stocks[cloudWarehouseId],8);
  assert.equal(data.categories.find(c=>c.id===data.products[0].categoryId).name,"عطور");
  assert.equal(data.nextDocumentSequences.sale,4);
  assert.equal(data.parties.length,1);
  assert.equal(data.parties[0].id,cloudPartyId("سالم"));
  assert.equal(data.parties[0].partyType,"trader");
  assert.equal(data.parties[0].net,13);
  assert.equal(data.paymentAccounts.find(a=>a.code==="bankily").balance,3);
  assert.equal(data.paymentAccounts.find(a=>a.code==="cash").balance,6);
  assert.equal(data.financialMovements.length,4);
  assert.equal(data.movements.find(m=>m.type==="sale-edit").balanceAfter,8);
  assert.equal(data.movements.find(m=>m.type==="sale-edit").businessDate,"2026-12-26");
  const docs=await read(db,history,"history?resource=documents&from=2026-12-19&to=2026-12-19");
  assert.equal(docs.total,1);
  const doc=docs.rows[0];
  assert.equal(doc.id,"s1");assert.equal(doc.recordedAt,events[1].at);assert.equal(doc.updatedAt,events[4].at);
  assert.equal(doc.total,40);assert.equal(doc.revision,1);
  assert.equal(doc.revision,cloudDocumentRevision(state.docs[0],events));
  assert.deepEqual(doc.lines[0].entry.manualPack,{size:3,boxes:1,loose:1});
  const journal=await read(db,activity,"activity?scope=changes&action=sale.update");
  assert.equal(journal.total,1);
  assert.equal(journal.rows[0].changes[0].before.total,30);
  assert.equal(journal.rows[0].changes[0].after.total,40);
  const report=await read(db,reports,"reports?type=financial&allTime=true");
  const cash=report.rows.filter(r=>r.paymentMethod==="account-cash" || r.paymentMethod==="نقدي");
  assert.equal(cash.length,2);
  assert.deepEqual(cash.map(r=>r.balanceAfter).sort((a,b)=>a-b),[6,10]);
});
test("voided cloud invoices remain inspectable without a second charge or reopening the local store",async t=>{
  const {state,events}=fixture(),db=database(t);
  const sale=state.docs[0];
  events.push({...sale,id:"v",seq:33,at:"2026-12-28T14:00:00.000Z",action:"void",before:{...sale}});
  sale.voided=true;state.products[0].stock=12;
  await projectCloud(db,state,events);
  const data=await read(db,bootstrap,"bootstrap");
  assert.equal(data.financialMovements.length,2);
  assert.equal(data.parties[0].payable,12);
  assert.equal(data.movements.find(m=>m.type==="sale-void").balanceAfter,12);
  const hist=await read(db,history,"history?resource=documents&id=s1&status=voided");
  assert.equal(hist.rows[0].status,"voided");
  assert.equal(hist.rows[0].voidedAt,events.at(-1).at);
  await assert.rejects(projectCloud(db,state,events));
});
test("a newly approved online shop opens through bootstrap with an empty native history",async t=>{
  const db=database(t);
  await projectCloud(db,{shopName:"جديد",products:[],docs:[],next:1,revision:0},[]);
  const data=await read(db,bootstrap,"bootstrap");
  assert.equal(data.branding.storeName,"جديد");
  assert.equal(data.products.length,0);
  assert.equal(data.documents.length,0);
  assert.equal(data.paymentAccounts.find(a=>a.code==="cash").balance,0);
  const hist=await read(db,history,"history?resource=documents");
  assert.equal(hist.total,0);
});
test("snapshot requires a clean in-memory connection and complete origin events",async t=>{
  const db=database(t),{state,events}=fixture();
  await assert.rejects(projectCloud({native:{memory:false}},state,events));
  await assert.rejects(projectCloud(db,state,events.slice(2)));
  assert.equal(await db.collection("documents").countDocuments(),0);
});
