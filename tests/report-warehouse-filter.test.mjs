import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { SqliteDatabase, ensureDatabaseSchema } from '../lib/sqlite.ts';
import { buildReport, parseReportFilters } from '../lib/reports.ts';

function fixture(t) { const db = new SqliteDatabase(new Database(':memory:')); t.after(()=>db.close()); ensureDatabaseSchema(db); return db; }
const query = (type, options = {}) => parseReportFilters(new URL('https://conta.invalid/api/reports?' + new URLSearchParams({type,allTime:'true',unpaged:'true',...options})));
const day = '2026-11-02T12:00:00.000Z';
const line = (productId,quantity,price) => ({id:productId,productId,description:productId,quantity,unitPrice:price,lineTotal:quantity*price,costAtSale:2});
const doc = (id,kind,warehouseId,lines,extra={}) => ({id,number:id,kind,warehouseId,status:'posted',occurredAt:day,total:lines.reduce((sum,l)=>sum+l.lineTotal,0),paidTotal:lines.reduce((sum,l)=>sum+l.lineTotal,0),dueTotal:0,paymentMethod:'cash',lines,...extra});

test('explicitly clearing financial sources leaves all-time rows and totals empty, omitted means all', async t=>{
  const db=fixture(t);
  await db.collection('financialMovements').insertOne({id:'paid-sale',type:'sale',direction:'in',amount:15,paymentMethod:'cash',status:'posted',occurredAt:day,documentId:'sale'});
  const all=await buildReport(db,query('financial'));
  assert.equal(all.meta.totalRows,1);assert.equal(all.summary.incoming,15);
  const none=await buildReport(db,query('financial',{movementSource:'none'}));
  assert.equal(none.meta.totalRows,0);assert.deepEqual(none.rows,[]);assert.ok(Object.values(none.summary).every(value=>value===0));
});

test('warehouse-filtered commerce includes only matching posted documents and legacy returns, before totals and paging',async t=>{
  const db=fixture(t);
  await db.collection('products').insertMany([{id:'item',name:'Item',categoryId:'retail',pieceCost:2,piecePrice:5,stocks:{a:10,b:10}},{id:'other',name:'Other',categoryId:'other',pieceCost:2,piecePrice:5,stocks:{a:10,b:10}}]);
  await db.collection('documents').insertMany([
    doc('sale-a','sale','a',[line('item',3,5)]),doc('sale-b','sale','b',[line('item',7,5)]),doc('sale-other','sale','a',[line('other',1,5)]),
    doc('sale-ret-a','return','a',[line('item',1,5)],{parentDocumentId:'sale-a'}),doc('sale-ret-b','return','b',[line('item',2,5)],{parentDocumentId:'sale-b'}),
    doc('pur-a','purchase','a',[line('item',4,2)]),doc('pur-b','purchase','b',[line('item',8,2)]),doc('pur-other','purchase','a',[line('other',1,2)]),
    doc('pur-ret-a','return','a',[line('item',1,2)],{parentDocumentId:'pur-a'}),doc('pur-ret-b','return','b',[line('item',3,2)],{parentDocumentId:'pur-b'}),
    doc('void-a','sale','a',[line('item',10,5)],{status:'voided'}),
  ]);
  const all=await buildReport(db,query('sales')); assert.equal(all.summary.count,3);
  const scope={warehouseId:'a',categoryId:'retail'};
  const sales=await buildReport(db,query('sales',scope));
  assert.equal(query('sales',scope).warehouseId,'a');assert.equal(sales.summary.count,1);assert.equal(sales.summary.grossSales,15);assert.equal(sales.summary.netSales,10);
  const purchases=await buildReport(db,query('purchases',scope));
  assert.equal(purchases.summary.count,1);assert.equal(purchases.summary.returnCount,1);assert.equal(purchases.summary.total,6);assert.equal(purchases.summary.quantity,3);assert.equal(purchases.meta.totalRows,2);
  const page=await buildReport(db,query('purchases',{...scope,unpaged:'false',pageSize:'1'}));assert.equal(page.rows.length,1);assert.deepEqual(page.summary,purchases.summary);assert.equal(page.meta.totalRows,2);
  const none=await buildReport(db,query('sales',{warehouseId:'missing'}));assert.equal(none.meta.totalRows,0);assert.equal(none.summary.grossSales,0);
  assert.throws(()=>query('financial',{warehouseId:'a'}),/warehouseId/);
});

test('warehouse stock filters actual transfer sides, intersects date/type/product and does not count other locations',async t=>{
  const db=fixture(t);
  await db.collection('products').insertMany([{id:'item',name:'Item',categoryId:'retail',pieceCost:2,openingCost:2,piecePrice:5,stocks:{a:3,b:7},expiryDate:'2020-01-01'},{id:'other',name:'Other',pieceCost:9,openingCost:9,stocks:{a:99,b:99},expiryDate:'2020-01-01'}]);
  const row=(id,warehouseId,type,delta,extra={})=>({id,documentId:'transfer',documentNumber:'1',warehouseId,warehouseName:warehouseId,productId:'item',productName:'Item',type,occurredAt:day,balanceBefore:10,quantityDelta:delta,balanceAfter:10+delta,...extra});
  await db.collection('stockMovements').insertMany([row('from','a','transfer-out',-2),row('to','b','transfer-in',2),row('other','a','transfer-in',1,{productId:'other'}),row('old','a','transfer-out',-3,{occurredAt:'2026-10-01T10:00:00.000Z'}),row('sale','a','sale',-4)]);
  const opts={warehouseId:'a',productId:'item',movementType:'transfer',allTime:'false',from:'2026-11-02',to:'2026-11-02'};
  const from=await buildReport(db,query('stock',opts));assert.deepEqual(from.rows.map(row=>row.id),['from']);assert.equal(from.summary.incoming,0);assert.equal(from.summary.outgoing,2);assert.equal(from.summary.netChange,-2);assert.equal(from.summary.expiredInventoryLoss,6);
  const to=await buildReport(db,query('stock',{...opts,warehouseId:'b'}));assert.deepEqual(to.rows.map(row=>row.id),['to']);assert.equal(to.summary.incoming,2);assert.equal(to.summary.outgoing,0);assert.equal(to.summary.netChange,2);assert.equal(to.summary.expiredInventoryLoss,14);
  const none=await buildReport(db,query('stock',{...opts,warehouseId:'missing'}));assert.equal(none.meta.totalRows,0);assert.equal(none.summary.expiredInventoryLoss,0);
});
