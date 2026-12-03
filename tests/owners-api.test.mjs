import assert from 'node:assert/strict';
import test, { before, beforeEach, after } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:3298', environment=new Map();
let directory, sqlite, db, auth, POST, backup, owners, core;
before(async()=>{
  directory=await mkdtemp(join(tmpdir(),'alkarna-owners-api-'));
  for(const [key,value] of Object.entries({NODE_ENV:'test',ALKARNA_DESKTOP:'1',ALKARNA_USER_DATA:join(directory,'profile'),ALKARNA_DATABASE_PATH:join(directory,'data.sqlite'),ALKARNA_LICENSE_STATE_PATH:join(directory,'license-state.json'),ALKARNA_LICENSE_DISABLE_REGISTRY:'1',ALKARNA_TEST_LICENSE_BYPASS:'1'})){environment.set(key,process.env[key]);process.env[key]=value;}
  sqlite=await import('../lib/sqlite.ts');sqlite.closeDatabase();db=sqlite.initializeDatabase();auth=await import('../lib/auth.ts');
  ({POST}=await import('../app/api/command/route.ts'));backup=await import('../lib/backup.ts');owners=await import('../lib/owners.ts');({execute:core}=await import('../app/api/command/core-route.ts'));
});
after(async()=>{
  sqlite?.closeDatabase();for(const [key,value] of environment){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  if(directory){const target=resolve(directory);assert(target.startsWith(resolve(tmpdir())+sep)&&target.split(sep).at(-1).startsWith('alkarna-owners-api-'));await rm(target,{recursive:true,force:true});}
});
beforeEach(async()=>{
  await db.dropDatabase();
  await db.collection('users').insertOne({id:'owner',username:'owner',usernameNormalized:'owner',name:'Synthetic administrator',isActive:true,permissions:[]});
  await db.collection('warehouses').insertOne({_id:'w',name:'Synthetic warehouse',isSalesDefault:true});
  await db.collection('paymentAccounts').insertOne({id:'cash',code:'cash',name:'Synthetic cash',isActive:true,balance:0,openingBalance:0});
  const {ensurePerfumeSystemCategories}=await import('../lib/perfume-system-categories.ts');await ensurePerfumeSystemCategories(db);
});
const day=()=>new Date().toISOString().slice(0,10), month=()=>day().slice(0,7);
const cookie=user=>auth.SESSION_COOKIE+'='+auth.createSession(user?{principalType:'user',userId:user}:{principalType:'owner'});
async function post(body,{key=randomUUID(),user,requestOrigin=origin}={}){
  const response=await POST(new Request(origin+'/api/command',{method:'POST',headers:{Origin:requestOrigin,Host:'127.0.0.1:3298','Content-Type':'application/json',Cookie:cookie(user),'Idempotency-Key':key},body:JSON.stringify(body)}));
  return{status:response.status,body:await response.json()};
}
const ok=async(body,options)=>{const result=await post(body,options);assert.equal(result.status,200,JSON.stringify(result));return result.body.id;};
const owner=()=>ok({type:'owner.create',name:'Synthetic business owner'});
const draw=(ownerId,extra={})=>({type:'owner-draw.post',ownerId,amount:250,paymentMethod:'cash',occurredAt:day(),note:'Synthetic actual draw',...extra});
const rows=name=>db.collection(name).find().toArray();
const document=id=>db.collection('documents').findOne({id});
const bank=()=>db.collection('paymentAccounts').findOne({id:'cash'});
const snapshot=async()=>({collections:(await backup.createNativeBackup(db)).collections,receipts:await rows('commandReceipts')});
const unaffected=()=>Promise.all(['products','stockMovements','parties','employees'].map(rows));
const user=(id,permissions)=>db.collection('users').insertOne({id,username:id,name:'Synthetic restricted user',isActive:true,permissions});

test('owner enrollment uses the server month and rename preserves the enrollment and issued snapshots',async()=>{
  const id=await owners.handleOwnerCommand(db,{}, {type:'owner.create',name:'  Synthetic old owner  ',activeFromMonth:'1999-01'},core,{now:new Date('2026-10-31T23:59:59.000Z')});
  const before=await db.collection('owners').findOne({id});assert.deepEqual([before.name,before.activeFromMonth,before.revision],['Synthetic old owner','2026-10',0]);
  await owners.handleOwnerCommand(db,{}, {type:'owner.update',id,name:'Renamed owner',expectedRevision:0,activeFromMonth:'2000-01'},core,{now:new Date('2026-11-01T00:00:00.000Z')});
  const after=await db.collection('owners').findOne({id});assert.equal(after.activeFromMonth,'2026-10');assert.equal(after.createdAt,before.createdAt);assert.equal(after.revision,1);
  await assert.rejects(owners.handleOwnerCommand(db,{}, {type:'owner.update',id,name:'Stale',expectedRevision:0},core),error=>error.status===409);
  assert.equal((await rows('documents')).length,0);assert.equal((await rows('financialMovements')).length,0);assert.equal((await bank()).balance,0);
});

test('actual draw post, update and void use one expense cash contribution with idempotent receipts and no liabilities',async()=>{
  const ownerId=await owner(), stable=await unaffected(), input=draw(ownerId), key=randomUUID(), first=await post(input,{key});assert.equal(first.status,200,JSON.stringify(first));
  let saved=await snapshot();assert.deepEqual(await post(input,{key}),first);assert.deepEqual(await snapshot(),saved);
  const id=first.body.id, issued=await document(id);assert.deepEqual([issued.kind,issued.ownerId,issued.ownerName,issued.total,issued.paidTotal,issued.cashAmount,issued.dueTotal],['expense',ownerId,'Synthetic business owner',250,250,250,0]);assert.equal((await bank()).balance,-250);
  const change={type:'owner-draw.update',documentId:id,expectedRevision:0,amount:100}, changeKey=randomUUID();await ok(change,{key:changeKey});saved=await snapshot();await ok(change,{key:changeKey});assert.deepEqual(await snapshot(),saved);assert.equal((await bank()).balance,-100);
  assert.equal((await document(id)).note,input.note);assert.equal((await document(id)).occurredAt,issued.occurredAt);
  const cancel={type:'owner-draw.void',documentId:id,expectedRevision:1,reason:'Synthetic cancellation'}, cancelKey=randomUUID();await ok(cancel,{key:cancelKey});saved=await snapshot();await ok(cancel,{key:cancelKey});assert.deepEqual(await snapshot(),saved);
  assert.equal((await document(id)).status,'voided');assert.equal((await bank()).balance,0);assert.deepEqual(await unaffected(),stable);
  const active=(await rows('financialMovements')).filter(row=>row.documentId===id&&row.status!=='reversed'&&!row.isReversal);assert.equal(active.length,0);
  const audits=(await rows('auditEvents')).filter(row=>row.action==='owner-draw.update'&&row.before&&row.after);assert.equal(audits.length,1);assert.equal(audits[0].before.total,250);assert.equal(audits[0].after.total,100);
});

test('dedicated permissions cannot be forged through ordinary expenses or another owner and origin gates remain active',async()=>{
  const ownerId=await owner(), other=await owner();await user('draw-only',['owners.draw']);await user('manage-only',['owners.manage']);await user('expense-only',['expenses.create','expenses.edit','expenses.delete']);
  assert.deepEqual(auth.hasCapability(await auth.getPrincipalFromRequest(new Request(origin,{headers:{Cookie:cookie('draw-only')}})),'owners.view'),true);
  assert.equal((await post({type:'owner.create',name:'Denied'},{user:'draw-only'})).status,403);
  assert.equal((await post(draw(ownerId),{user:'manage-only'})).status,403);
  const id=await ok(draw(ownerId),{user:'draw-only'}), before=await snapshot();
  for(const type of ['expense.update','expense.void'])assert.equal((await post({type,documentId:id,title:'Attempt',amount:50,paymentMethod:'cash',occurredAt:day()},{user:'expense-only'})).status,409);
  assert.equal((await post({type:'expense.post',ownerId,title:'Forged',amount:1,paymentMethod:'cash',occurredAt:day()},{user:'expense-only'})).status,409);
  assert.equal((await post({type:'owner-draw.update',documentId:id,ownerId:other,expectedRevision:0,amount:1})).status,409);
  assert.equal((await post(draw(ownerId),{requestOrigin:'https://foreign.invalid'})).status,403);assert.deepEqual(await snapshot(),before);
  const ordinary=await ok({type:'expense.post',title:'Ordinary expense',amount:5,paymentMethod:'cash',occurredAt:day()},{user:'expense-only'});
  assert.equal(Object.hasOwn(await document(ordinary),'ownerId'),false);
  const ordinaryBackup=await backup.createNativeBackup(db), ordinaryRow=ordinaryBackup.collections.documents.find(row=>row.id===ordinary);ordinaryRow.ownerId=null;ordinaryRow.ownerName=null;
  assert.doesNotThrow(()=>backup.parseAndValidateBackup(JSON.stringify(ordinaryBackup)), 'Nullable unused owner metadata does not retag a historical ordinary expense');
  await db.collection('documents').updateOne({id:ordinary},{$set:{ownerId:null,ownerName:null}});
  await ok({type:'expense.update',documentId:ordinary,title:'Ordinary edit',amount:6,paymentMethod:'cash',occurredAt:day()},{user:'expense-only'});
  assert.equal((await post({type:'owner-draw.update',documentId:ordinary,expectedRevision:0,amount:2})).status,404);
});

test('draw inputs reject future or pre-enrollment days, invalid amounts and unusable accounts atomically',async()=>{
  const ownerId=await owner(), tomorrow=new Date(Date.now()+86400000).toISOString().slice(0,10), beforeMonth=new Date(month()+'-01T00:00:00Z');beforeMonth.setUTCDate(0);
  await db.collection('paymentAccounts').insertOne({id:'inactive',code:'inactive',name:'Inactive',isActive:false,isArchived:true,balance:0});
  const stable=await snapshot();for(const values of [{amount:0},{amount:-1},{ownerId:'missing'},{paymentMethod:'missing'},{paymentMethod:'inactive'},{paymentMethod:'note'},{occurredAt:tomorrow},{occurredAt:beforeMonth.toISOString().slice(0,10)},{occurredAt:'not-a-date'},{note:17}]){
    const result=await post(draw(ownerId,values));assert(result.status>=400&&result.status<500,JSON.stringify(result));assert.deepEqual(await snapshot(),stable);
  }
  await db.collection('paymentAccounts').updateOne({id:'cash'},{$set:{balance:null}});const corrupt=await snapshot();assert.equal((await post(draw(ownerId))).status,409);assert.deepEqual(await snapshot(),corrupt);
});

test('stale and concurrent owner draw edits cannot duplicate cash, switch the owner, or repeat a canceled inverse',async()=>{
  const ownerId=await owner(), id=await ok(draw(ownerId));
  const results=await Promise.all([100,150].map(amount=>post({type:'owner-draw.update',documentId:id,expectedRevision:0,amount})));
  assert.deepEqual(results.map(row=>row.status).sort(),[200,409]);const current=await document(id);assert.equal(current.revision,1);assert.equal((await bank()).balance,-current.total);
  const before=await snapshot();assert.equal((await post({type:'owner-draw.void',documentId:id,expectedRevision:0})).status,409);assert.deepEqual(await snapshot(),before);
  await ok({type:'owner-draw.void',documentId:id,expectedRevision:1});const canceled=await snapshot();assert.equal((await post({type:'owner-draw.void',documentId:id,expectedRevision:2})).status,404);assert.deepEqual(await snapshot(),canceled);assert.equal((await bank()).balance,0);
});

test('owner renaming never rewrites old draw names; note omission preserves and explicit null or blank clears metadata',async()=>{
  const ownerId=await owner(), id=await ok(draw(ownerId)), original=await document(id);
  await ok({type:'owner.update',id:ownerId,name:'Renamed identity',expectedRevision:0});assert.deepEqual(await document(id),original);
  await ok({type:'owner-draw.update',documentId:id,expectedRevision:0,amount:260});assert.equal((await document(id)).ownerName,original.ownerName);assert.equal((await document(id)).note,original.note);
  for(const note of [null,'  ','Replacement note']){const previous=await document(id);await ok({type:'owner-draw.update',documentId:id,expectedRevision:previous.revision,note});const current=await document(id);assert.equal(current.note,typeof note==='string'&&note.trim()?note:null);const active=(await rows('financialMovements')).find(row=>row.documentId===id&&row.status!=='reversed'&&!row.isReversal);assert.equal(active.note,current.note);}
  await db.collection('paymentAccounts').updateOne({id:'cash'},{$set:{isActive:false,isArchived:true}});const previous=await document(id);await ok({type:'owner-draw.update',documentId:id,expectedRevision:previous.revision,amount:270});assert.equal((await bank()).isActive,true);assert.equal((await bank()).isArchived,false);assert.equal((await bank()).balance,-270);
});

test('a late native write failure rolls back draw, cash, counters, audits and receipt so the same key may retry safely',async()=>{
  const ownerId=await owner(), before=await snapshot(), input=draw(ownerId), key=randomUUID();
  db.native.exec("CREATE TRIGGER synthetic_owner_fail BEFORE INSERT ON audit_events WHEN json_extract(NEW.data_json,'$.action')='owner-draw.post' AND json_extract(NEW.data_json,'$.status')='committed' BEGIN SELECT RAISE(ABORT,'SYNTHETIC_OWNER_LATE_FAILURE'); END");
  try{assert.equal((await post(input,{key})).status,500);assert.deepEqual(await snapshot(),before);}finally{db.native.exec('DROP TRIGGER synthetic_owner_fail');}
  const id=await ok(input,{key}), saved=await snapshot();assert.equal((await bank()).balance,-250);assert.equal((await rows('documents')).filter(row=>row.ownerId===ownerId).length,1);assert.equal(await ok(input,{key}),id);assert.deepEqual(await snapshot(),saved);
});

test('native round-trip preserves owner draws, reversals and notes; old backups normalize an empty owner collection without inventing an account',async()=>{
  const legacy=await backup.createNativeBackup(db);delete legacy.collections.owners;delete legacy.counts.owners;
  const old=backup.parseAndValidateBackup(JSON.stringify(legacy));assert.deepEqual(old.collections.owners,[]);assert.equal(old.counts.owners,0);
  const ownerId=await owner(), id=await ok(draw(ownerId));await ok({type:'owner-draw.update',documentId:id,expectedRevision:0,amount:125,note:'Snapshot note'});
  const saved=await backup.createNativeBackup(db), parsed=backup.parseAndValidateBackup(JSON.stringify(saved));assert.deepEqual(parsed.collections,saved.collections);
  await db.transaction(session=>backup.restoreNativeBackup(db,parsed,session));const restored=await backup.createNativeBackup(db);
  for(const name of ['owners','documents','financialMovements','paymentAccounts','parties','products','stockMovements'])assert.deepEqual(restored.collections[name],saved.collections[name],name);
  const isActivity=row=>row.action==='activity.operation'&&row.activityVersion===1;
  assert.deepEqual(restored.collections.auditEvents.filter(row=>!isActivity(row)),saved.collections.auditEvents.filter(row=>!isActivity(row)),'Owner/payroll and command proofs remain exact');
  const restoredActivity=restored.collections.auditEvents.filter(isActivity).sort((left,right)=>left.sequence-right.sequence),savedActivity=saved.collections.auditEvents.filter(isActivity).sort((left,right)=>left.sequence-right.sequence);
  assert.deepEqual(restoredActivity,savedActivity,'A direct native round-trip preserves all issued owner activity without fabricating an HTTP export or restore event');assert.equal(restored.collections.auditEvents.length,saved.collections.auditEvents.length);
  assert.deepEqual(restoredActivity.map(row=>row.operation),['owner.create','owner-draw.post','owner-draw.update']);
  assert.equal((await bank()).balance,-125);await ok({type:'owner-draw.void',documentId:id,expectedRevision:1});backup.parseAndValidateBackup(JSON.stringify(await backup.createNativeBackup(db)));
  const stable=(await backup.createNativeBackup(db)).collections;
  for(const corrupt of [b=>{b.collections.owners=[];},b=>{b.collections.documents.find(row=>row.id===id).ownerId='missing';},b=>{b.collections.owners[0].activeFromMonth='1999-01';},b=>{b.collections.documents.find(row=>row.id===id).kind='sale';}]){
    const bad=structuredClone(saved);corrupt(bad);assert.throws(()=>backup.parseAndValidateBackup(JSON.stringify(bad)));await assert.rejects(db.transaction(session=>backup.restoreNativeBackup(db,bad,session)));assert.deepEqual((await backup.createNativeBackup(db)).collections,stable);
  }
  const bad=structuredClone(saved), movement=bad.collections.financialMovements.find(row=>row.documentId===id&&row.status!=='reversed'&&!row.isReversal);movement.amount+=1;assert.throws(()=>backup.parseAndValidateBackup(JSON.stringify(bad)),/سحب المالك/);
  await db.transaction(session=>backup.restoreNativeBackup(db,old,session));assert.equal(await db.collection('owners').countDocuments(),0);assert.equal((await bank()).balance,0);
});

test('monthly shares require manage permission and a closed historical month survives backup and restore', async () => {
  const ownerId = await owner();
  const beforeEnrollment = new Date(month() + '-01T00:00:00.000Z');
  beforeEnrollment.setUTCDate(0);
  const pastDay = beforeEnrollment.toISOString().slice(0, 10);
  const pastMonth = pastDay.slice(0, 7);
  await ok({ type: 'expense.post', title: 'Historical recorded expense', amount: 25, paymentMethod: 'cash', occurredAt: pastDay });
  await user('month-viewer', ['owners.view']);
  await user('month-manager', ['owners.manage']);
  const update = { type: 'owner-month.update', month: month(), expectedRevision: 0, percentages: [{ ownerId, percent: 100 }] };
  assert.equal((await post(update, { user: 'month-viewer' })).status, 403);
  await ok(update, { user: 'month-manager' });
  const close = { type: 'owner-month.close', month: pastMonth, expectedRevision: 0, carry: [{ ownerId, carryForward: false }] };
  const closeKey = randomUUID();
  const result = await post(close, { user: 'month-manager', key: closeKey });
  assert.equal(result.status, 200, JSON.stringify(result));
  assert.deepEqual(await post(close, { user: 'month-manager', key: closeKey }), result);
  const before = await backup.createNativeBackup(db);
  const parsed = backup.parseAndValidateBackup(JSON.stringify(before));
  await db.transaction(session => backup.restoreNativeBackup(db, parsed, session));
  const after = await backup.createNativeBackup(db);
  assert.deepEqual(after.collections.appSettings, before.collections.appSettings);
  assert.deepEqual(after.collections.documents, before.collections.documents);
  assert.deepEqual(after.collections.financialMovements, before.collections.financialMovements);
  assert.equal((await bank()).balance, -25);
  const { buildOwnerAccountsReport } = await import('../lib/owner-share-report.ts');
  const restored = (await buildOwnerAccountsReport(db)).months.find(row => row.month === pastMonth);
  assert.equal(restored.closed, true);
  assert.equal(restored.shares.find(row => row.ownerId === ownerId)?.percent ?? 0, 0);
  assert.equal((await post({ ...close, expectedRevision: restored.revision })).status, 409);
});

test('schema v10 upgrades existing v9 data without touching balances and repeats without data writes',async()=>{
  const before=(await backup.createNativeBackup(db)).collections;
  db.native.exec('DROP TABLE owners; DROP INDEX IF EXISTS owner_expenses_time_idx; DELETE FROM schema_migrations WHERE version>=10;');
  sqlite.ensureDatabaseSchema(db);assert.equal(db.native.prepare('SELECT max(version) version FROM schema_migrations').get().version,11);assert.deepEqual((await backup.createNativeBackup(db)).collections,before);
  const writes=db.native.prepare('SELECT total_changes() n').get().n;sqlite.ensureDatabaseSchema(db);assert.equal(db.native.prepare('SELECT total_changes() n').get().n,writes);
});
