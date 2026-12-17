import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { ensureDatabaseSchema, SqliteDatabase } from "../lib/sqlite.ts";
import { buildReport, buildSalesPerformance, parseReportFilters } from "../lib/reports.ts";
import { bestMonth, calendarPeriod, productMix, rankCategories, rankProducts, summarizePerformance } from "../lib/performance.ts";

const day="2026-12-17", at=day+"T12:01:00.000Z";
const product=(id,extra={})=>({id,sku:id,name:"Product "+id,...extra});
const line=(id,q,cost=8)=>({id:id+q,productId:id,quantity:q,unitPrice:10,lineTotal:q*10,costAtSale:cost});
const sale=(id,lines,extra={})=>({
  id,number:"S-"+id,kind:"sale",status:"posted",warehouseId:"w",occurredAt:at,lines,
  total:lines.reduce((sum,l)=>sum+l.lineTotal,0),paymentMethod:"cash",...extra
});
function setup(t){
  const db=new SqliteDatabase(new Database(":memory:"));
  t.after(()=>db.close());ensureDatabaseSchema(db);
  return db;
}

test("performance uses accounting dates and signed posted sales, one settlement per invoice",async t=>{
  const db=setup(t);
  await db.collection("products").insertMany([product("a"),product("b"),product("c"),product("d",{isArchived:true})]);
  await db.collection("documents").insertMany([
    sale("normal",[line("a",20),line("a",2),line("b",3)],{paidTotal:150,dueTotal:100}),
    sale("earlier",[line("a",100)],{invoiceDateVersion:1,businessDate:"2026-11-30"}),
    sale("legacy",[line("b",2)],{businessDate:"2026-11-30",paidTotal:20}),
    sale("void",[line("a",100)],{status:"voided"}),
    sale("buy",[line("b",50)],{kind:"purchase"}),
    sale("ret",[line("a",1)],{kind:"return",parentDocumentId:"normal"}),
    sale("buyret",[line("a",12)],{kind:"return",parentDocumentId:"buy"})
  ]);
  const source=await db.collection("documents").find().toArray();
  const result=await buildSalesPerformance(db,"2026-12-15",day);
  assert.equal(result.series.length,3);
  assert.deepEqual(result.series.map(p=>p.revenue),[0,0,260]);
  assert.deepEqual(result.totals,{key:"total",revenue:260,count:2,profit:52,costKnown:true,paid:170,due:100});
  const sales=await buildReport(db,parseReportFilters(new URL("http://localhost/?type=sales&from=2026-12-15&to="+day)));
  assert.equal(result.totals.revenue,sales.summary.netSales);
  assert.equal(result.totals.profit,sales.summary.profit);
  for(const [by,mode,expected] of [["units","top",["a","b"]],["invoices","top",["b","a"]],["revenue","bottom",["b","a"]],["units","idle",["c"]]])
    assert.deepEqual(rankProducts(result.products,by,mode).map(p=>p.id),expected);
  assert.equal(result.products.find(p=>p.id==="a").invoices,1);
  assert.deepEqual(await db.collection("documents").find().toArray(),source);
});
test("edits and voids refresh rankings and missing cost stays unknown",async t=>{
  const db=setup(t);
  await db.collection("products").insertOne(product("p"));
  await db.collection("documents").insertOne(sale("edit",[line("p",1,null)]));
  assert.equal((await buildSalesPerformance(db,day,day)).totals.costKnown,false);
  await db.collection("documents").updateOne({id:"edit"},{$set:{lines:[line("p",21)],total:210,revision:1}});
  const after=await buildSalesPerformance(db,day,day);
  assert.equal(after.totals.profit,42);
  assert.equal(after.products[0].units,21);
  await db.collection("documents").updateOne({id:"edit"},{$set:{status:"voided"}});
  const end=await buildSalesPerformance(db,day,day);
  assert.equal(end.totals.revenue,0);
  assert.equal(end.totals.count,0);
  assert.equal(rankProducts(end.products,"units","idle").length,1);
});
test("monthly buckets cover the entire interval and handle empty days",()=>{
  const result=summarizePerformance("2026-11-30","2027-02-03",[],[],[]);
  assert.deepEqual(result.series.map(p=>p.key),["2026-11","2026-12","2027-01","2027-02"]);
  assert.throws(()=>summarizePerformance(day,"2026-12-16",[],[],[]));
  assert.throws(()=>summarizePerformance("2026-02-31",day,[],[],[]));
});
test("the complete period counts even when more than one report page exists",async t=>{
  const db=setup(t);
  await db.collection("products").insertOne(product("p"));
  await db.collection("documents").insertMany(Array.from({length:214},(_,i)=>sale(String(i),[line("p",1)],{paidTotal:10})));
  const info=await buildSalesPerformance(db,day,day);
  assert.equal(info.totals.count,214);assert.equal(info.products[0].units,214);assert.equal(info.totals.paid,2140);
});

test("calendar years always include twelve months and keep the full February of leap years",()=>{
  const year=calendarPeriod(2024);
  assert.deepEqual(year,{from:"2024-01-01",to:"2024-12-31"});
  assert.equal(calendarPeriod(2024,2).to,"2024-02-29");
  assert.equal(calendarPeriod(2025,2).to,"2025-02-28");
  assert.equal(calendarPeriod(2025,12).to,"2025-12-31");
  assert.throws(()=>calendarPeriod(2024,13));
  const points=summarizePerformance(year.from,year.to,[],[],[]).series;
  assert.equal(points.length,12);
  assert.equal(bestMonth(points),null);
  points[0].revenue=11;points[5].revenue=22;points[8].revenue=22;
  assert.equal(bestMonth(points).key,"2024-06");
});
test("annual dashboard matches monthly reports, discounts, posted customers and hourly figures",async t=>{
  const db=setup(t);
  await db.collection("productCategories").insertMany([{id:"a",name:"Beverages"},{id:"b",name:"Other"}]);
  await db.collection("products").insertMany([product("p",{categoryId:"a"}),product("q",{categoryId:"b"})]);
  const inJune=new Date(2026,5,22,9,15).toISOString();
  await db.collection("documents").insertMany([
    sale("invoice",[line("p",5),line("p",2),line("q",3)],{occurredAt:inJune,invoiceDateVersion:1,businessDate:"2026-05-12",
      partyId:"person",partyName:"Test customer",total:90,paidTotal:80,dueTotal:10}),
    sale("other",[line("q",1)],{occurredAt:new Date(2026,5,22,15,30).toISOString(),paidTotal:10}),
    sale("return",[line("p",1)],{kind:"return",occurredAt:inJune,parentDocumentId:"invoice",partyId:"person",partyName:"Test customer"}),
    sale("cancelled",[line("q",100)],{occurredAt:inJune,status:"voided"}),
    sale("old",[line("p",2)],{occurredAt:"2025-12-23T00:00:00Z"})
  ]);
  const data=await buildSalesPerformance(db,"2026-01-01","2026-12-31");
  const may=await buildSalesPerformance(db,"2026-05-01","2026-05-31");
  assert.equal(data.totals.revenue,90);
  assert.equal(data.series.length,12);
  assert.equal(data.series[4].revenue,may.totals.revenue);
  assert.equal(data.series[5].revenue,0);
  assert.equal(bestMonth(data.series).key,"2026-05");
  assert.equal(data.discounts,10);
  assert.equal(data.discountedSales,1);
  assert.equal(data.hours.length,24);
  assert.equal(data.hours[9].count,1);
  assert.equal(data.hours[9].paid,80);
  assert.equal(data.hours[9].revenue,80);
  assert.equal(data.hours[15].count,1);
  assert.equal(data.hours.reduce((s,x)=>s+x.revenue,0),data.totals.revenue);
  assert.equal(data.hours.reduce((s,x)=>s+x.count,0),2);
  assert.equal(data.groups.find(g=>g.name==="Beverages").revenue,53);
  assert.equal(data.groups.find(g=>g.name==="Beverages").invoices,1);
  assert.equal(data.groups.find(g=>g.name==="Other").revenue,37);
  assert.deepEqual(data.customers.map(c=>[c.id,c.revenue,c.invoices]),[["person",80,1],["",10,1]]);
});
test("date-only rows are not fabricated midnight sales and equal names keep independent ids",()=>{
  const rows=["1","2"].map(id=>sale(id,[line("p",2)],{partyId:id,partyName:"Same",occurredAt:day}));
  const facts=rows.map(r=>({documentId:r.id,productId:"p",quantity:2,revenue:20,profit:4}));
  const data=summarizePerformance(day,day,rows,facts,[]);
  assert.equal(data.hours[0].count,0);
  assert.equal(data.unclocked.count,2);
  assert.equal(data.unclocked.revenue,40);
  assert.equal(data.customers.length,2);
  assert.equal(data.groups[0].id,"");
});

test("category counts and product percentages follow net units, not prices or invoice lines",()=>{
  const catalog=[product("a",{categoryId:"g"}),product("b",{categoryId:"g"}),product("c",{categoryId:"h"}),product("d")];
  const categories=["g","h","idle"].map(id=>({id,name:id}));
  const docs=[sale("s",[]),sale("r",[],{kind:"return"}),sale("v",[],{status:"voided"})];
  const facts=[["s","a",4,8],["s","a",3,6],["r","a",-1,-2],["s","b",2,4],["s","c",1,300],["s","d",1,1],["v","c",100,9999]]
    .map(([documentId,productId,quantity,revenue])=>({documentId,productId,quantity,revenue,profit:0}));
  const {groups,products}=summarizePerformance(day,day,docs,facts,catalog,categories);
  const counts=rankCategories(groups,"top").map(g=>[g.id,g.units,g.invoices]);
  assert.deepEqual(counts,[["g",8,1],["",1,1],["h",1,1]]);
  assert.equal(rankCategories(groups,"bottom").at(-1).id,"g");
  assert.deepEqual(rankCategories(groups,"idle").map(g=>g.id),["idle"]);
  const mix=productMix(products);
  assert.equal(mix.total,10);
  assert.deepEqual(mix.slices.map(s=>[s.id,s.tenths]),[["a",600],["b",200],["c",100],["d",100]]);
});
test("product shares combine the tail, preserve identities and handle empty or negative balances",()=>{
  const rows=Array.from({length:7},(_,i)=>({...product(String(i)),name:"Same",units:0.25,revenue:50,activity:true}));
  const negative={...rows[0],id:"credit",units:-5};
  const {slices,total}=productMix([...rows,negative]);
  assert.equal(total,1.75);
  assert.equal(slices.length,6);
  assert.equal(slices[5].id,null);
  assert.equal(slices[5].units,0.5);
  assert.equal(slices[5].revenue,100);
  assert.equal(slices.reduce((sum,s)=>sum+s.tenths,0),1000);
  assert.equal(productMix([rows[0]]).slices[0].tenths,1000);
  assert.deepEqual(productMix([negative,{...rows[0],units:0}]).slices,[]);
  assert.equal(productMix([]).total,0);
});
