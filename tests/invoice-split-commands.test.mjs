import assert from 'node:assert/strict';
import test,{before,beforeEach,after} from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';

let directory,sqlite,db,POST;
const environment=new Map(),origin='http://127.0.0.1:3233';
const post=async(body,key=randomUUID())=>{const response=await POST(new Request(origin+'/api/command',{method:'POST',headers:{Origin:origin,Host:'127.0.0.1:3233','Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify(body)}));return{status:response.status,body:await response.json()};};
const ok=async body=>{const result=await post(body);assert.equal(result.status,200,JSON.stringify(result));return result.body.id;};
const document=id=>db.collection('documents').findOne({id}),product=id=>db.collection('products').findOne({id});
const cash=async()=>(await db.collection('paymentAccounts').findOne({id:'cash'})).balance;
const state=()=>Promise.all(['documents','products','parties','paymentAccounts','stockMovements','financialMovements','auditEvents','commandReceipts','counters'].map(name=>db.collection(name).find().toArray()));

const body=(kind,lines,extra={})=>({type:kind+'.post',warehouseId:'w',paymentMethod:'cash',lines,...extra});

before(async()=>{
 directory=await mkdtemp(join(tmpdir(),'alkarna-invoice-split-'));
 for(const [key,value]of Object.entries({NODE_ENV:'test',ALKARNA_DESKTOP:'1',ALKARNA_USER_DATA:join(directory,'profile'),ALKARNA_DATABASE_PATH:join(directory,'database.sqlite'),ALKARNA_LICENSE_STATE_PATH:join(directory,'license-state.json'),ALKARNA_LICENSE_DISABLE_REGISTRY:'1',ALKARNA_TEST_LICENSE_BYPASS:'1'})){environment.set(key,process.env[key]);process.env[key]=value;}
 sqlite=await import('../lib/sqlite.ts');sqlite.closeDatabase();db=sqlite.initializeDatabase();({POST}=await import('../app/api/command/route.ts'));
});
after(async()=>{sqlite?.closeDatabase();for(const[key,value]of environment){if(value===undefined)delete process.env[key];else process.env[key]=value;}if(directory)await rm(directory,{recursive:true,force:true});});
beforeEach(async()=>{
 await db.dropDatabase();await db.collection('warehouses').insertOne({_id:'w',name:'Synthetic warehouse',isSalesDefault:true});
 await db.collection('paymentAccounts').insertOne({id:'cash',code:'cash',name:'Synthetic cash',balance:10000,openingBalance:10000,isActive:true});
 await db.collection('products').insertMany(['p','other'].map((id,index)=>({id,sku:String(index+1),name:'Synthetic '+id,stocks:{w:20},openingCost:10,lastPurchaseCost:10,pieceCost:10,piecePrice:150})));
});

test("split sale and purchase update both cash accounts, reverse balances and preserve carton snapshots",async()=>{
  await db.collection('paymentAccounts').insertOne({id:'bank',code:'wire',isActive:true,balance:8000,name:'Synthetic bank'});
  await db.collection('parties').insertMany([{id:'c',partyType:'customer',name:'Synthetic client',receivable:0,payable:0},{id:'s',partyType:'supplier',name:'Synthetic supplier',receivable:0,payable:0}]);
  const milk=await ok({type:'product.create',name:'Synthetic milk',piecePrice:10,pieceCost:8,packSize:20,boxCost:160,boxPrice:200,openingStock:104,openingCartons:5,openingPieces:4,openingWarehouseId:'w'});
  const bank=async()=>(await db.collection("paymentAccounts").findOne({id:"bank"})).balance;
  const stateOf=async()=>[(await product(milk)).stocks.w,await cash(),await bank(),(await db.collection("parties").findOne({id:"c"})).receivable,(await db.collection("parties").findOne({id:"s"})).payable];
  for(const kind of ['sale','purchase']){
    const sale=kind==='sale',field=sale?'piecePrice':'unitPrice',sign=sale?1:-1;
    const line={productId:milk,quantity:22,[field]:10,lineTotal:220,entry:{quantity:"22",[field]:"200",countUnit:"piece",forceUnit:"carton",packSnapshot:{size:20},manualPack:{size:20,boxes:1,loose:2}}};
    const parts=[{method:'cash',amount:100},{method:'bank',amount:70},{method:'note',amount:50}];
    const saleBody=body(kind,[line],{paymentMethod:'note',partyId:sale?'c':'s',tenders:parts});
    const key=randomUUID(),before=await stateOf(),posted=await post(saleBody,key);assert.equal(posted.status,200,JSON.stringify(posted.body));
    const id=posted.body.id;assert.deepEqual(await post(saleBody,key),posted);
    assert.deepEqual(await stateOf(),[104-sign*22,10000+sign*100,8000+sign*70,sale?50:0,sale?0:50]);
    const result=await document(id);assert.equal(result.paidTotal,170);assert.deepEqual(result.tenders,parts);
    assert.equal(result.lines[0].entry.packSnapshot.size,20);assert.equal(result.lines[0].entry.manualPack.loose,2);
    if(sale)assert.equal(result.lines[0].grossProfit,44);
    await ok({...saleBody,type:kind+'.update',documentId:id,paymentMethod:'bank',tenders:[{method:'bank',amount:90},{method:'cash',amount:130}]});
    assert.deepEqual(await stateOf(),[104-sign*22,10000+sign*130,8000+sign*90,0,0]);
    await ok({type:kind+'.void',documentId:id});assert.deepEqual(await stateOf(),before);
  }
});
test("invalid splits never move stock, money or debt",async()=>{
  const item={productId:'p',quantity:2,piecePrice:50};
  await db.collection("paymentAccounts").insertOne({id:'bank',code:'wire',isActive:true,balance:200,name:'Synthetic bank'});
  for(const tender of [[['cash',30],['bank',50]],[['cash',30],['bank',80]],[['wire',60],['bank',40]],[['bank',70],['note',30]],[['cash',90],['deleted',10]],[['cash',-20],['bank',120]]]){
    const before=await state();
    const result=await post(body("sale",[item],{paymentMethod:tender.some(([m])=>m==='note')?'note':tender[0][0],tenders:tender.map(([method,amount])=>({method,amount}))}));
    assert(result.status>=400&&result.status<500,JSON.stringify(result));assert.deepEqual(await state(),before);
  }
  assert.equal((await post({type:'product.create',name:'Wrong count',pieceCost:4,packSize:20,openingCartons:3,openingPieces:2,openingStock:22,openingWarehouseId:'w'})).status,400);
});
test('split invoices restore with balances and all tender filters, invalid backups rejected',async()=>{
  const {buildReport,parseReportFilters}=await import('../lib/reports.ts');
  const {parseAndValidateBackup,createNativeBackup,restoreNativeBackup,stringifyBackup}=await import('../lib/backup.ts');
  await db.collection('paymentAccounts').insertOne({id:'bank',code:'wire',isActive:true,balance:8000,openingBalance:8000,name:'Synthetic bank'});
  await db.collection('parties').insertOne({id:'t',partyType:'trader',name:'Synthetic trader',receivable:0,payable:0,net:0});
  const tenders=[{method:'cash',amount:50},{method:'bank',amount:20},{method:'note',amount:30}];
  const items=[];
  for(const kind of ['sale','purchase']){
    const id=await ok(body(kind,[{productId:'p',quantity:2,[kind==='sale'?'piecePrice':'unitPrice']:50}],{partyId:'t',paymentMethod:'note',tenders}));
    const report=async key=>buildReport(db,parseReportFilters(new URL('http://local/?type='+kind+'s&allTime=true&unpaged=true&paymentAccountId='+key)));
    items.push({id,report});
  }
  const verify=async()=>{
    for(const {id,report} of items){
      assert.deepEqual((await document(id)).tenders,tenders);
      for(const key of ['cash','bank','wire','note']){
        const data=await report(key);
        assert.equal(data.rows.length,1,key);
        assert.deepEqual(JSON.parse(data.rows[0].splitSettlement),[['cash',50],['bank',20],['note',30]]);
      }
      assert.equal((await report('missing')).rows.length,0);
    }
    assert.equal(await cash(),10000);
    assert.equal((await db.collection('paymentAccounts').findOne({id:'bank'})).balance,8000);
  };
  await verify();
  const backup=await createNativeBackup(db);
  for(const mutate of [d=>d.tenders[0].amount++,d=>d.tenders[0].method='bank',d=>d.tenders[1].method='unknown',d=>d.partyId=null]){
    const bad=structuredClone(backup);
    mutate(bad.collections.documents.find(d=>d.id===items[0].id));
    assert.throws(()=>parseAndValidateBackup(stringifyBackup(bad)));
  }
  const copy=parseAndValidateBackup(stringifyBackup(backup));
  await db.transaction(session=>restoreNativeBackup(db,copy,session));
  await verify();
});
test('schema 12 preserves historical movements, rejects duplicates and permits different sale accounts',async()=>{
  const Database=(await import('better-sqlite3')).default;
  const native=new Database(':memory:');
  try{
    sqlite.ensureDatabaseSchema(native);
    native.exec(`DELETE FROM schema_migrations WHERE version=12;
      DROP INDEX financial_document_type_active_unique;
      CREATE UNIQUE INDEX financial_document_type_active_unique ON financial_movements(json_extract(data_json,'$.documentId'),json_extract(data_json,'$.type')) WHERE json_extract(data_json,'$.documentId') IS NOT NULL AND json_extract(data_json,'$.type') IS NOT NULL AND COALESCE(json_extract(data_json,'$.status'),'posted')<>'reversed' AND COALESCE(json_extract(data_json,'$.isReversal'),0)<>1;`);
    const insert=(type,paymentMethod)=>native.prepare("INSERT INTO financial_movements(record_key,data_json) VALUES(?,?)").run(randomUUID(),JSON.stringify({type,documentId:'fixture',paymentMethod,amount:5}));
    insert('sale','cash');insert('expense','bank');
    const original=native.prepare("SELECT * FROM financial_movements ORDER BY record_key").all();
    assert.throws(()=>insert('sale','bank'),/UNIQUE/);
    sqlite.ensureDatabaseSchema(native);sqlite.ensureDatabaseSchema(native);
    assert.deepEqual(native.prepare("SELECT * FROM financial_movements ORDER BY record_key").all(),original);
    insert('sale','bank');
    assert.throws(()=>insert('sale','bank'),/UNIQUE/);
    assert.throws(()=>insert('expense','cash'),/UNIQUE/);
  }finally{native.close()}
});
