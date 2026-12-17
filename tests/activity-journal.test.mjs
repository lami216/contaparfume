import assert from 'node:assert/strict';
import test, { before, beforeEach, after } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

let directory, sqlite, db, auth, command, activityGET, backup, activity, payroll;
const environment = new Map(), origin = 'http://127.0.0.1:3416';
before(async () => {
  directory=await mkdtemp(join(tmpdir(),'alkarna-activity-'));
  for(const [key,value] of Object.entries({NODE_ENV:'test',ALKARNA_DESKTOP:'1',ALKARNA_USER_DATA:directory,ALKARNA_DATABASE_PATH:join(directory,'fixture.sqlite'),ALKARNA_LICENSE_STATE_PATH:join(directory,'license.json'),ALKARNA_LICENSE_DISABLE_REGISTRY:'1',ALKARNA_TEST_LICENSE_BYPASS:'1'})){environment.set(key,process.env[key]);process.env[key]=value;}
  sqlite=await import('../lib/sqlite.ts');sqlite.closeDatabase();db=sqlite.initializeDatabase();auth=await import('../lib/auth.ts');
  ({POST:command}=await import('../app/api/command/route.ts'));({GET:activityGET}=await import('../app/api/activity/route.ts'));
  backup=await import('../lib/backup.ts');activity=await import('../lib/activity.ts');payroll=await import('../lib/payroll.ts');
});
beforeEach(async () => {
  await db.dropDatabase();
  await db.collection('users').insertOne({id:'owner',username:'owner',usernameNormalized:'owner',name:'Synthetic owner',owner:true,isActive:true,permissions:[],passwordHash:auth.hashPassword('Synthetic-only-password')});
  await db.collection('warehouses').insertOne({_id:'w',name:'Synthetic warehouse',isSalesDefault:true});
  await db.collection('paymentAccounts').insertOne({id:'cash',code:'cash',name:'Synthetic cash',balance:1000,openingBalance:1000,isActive:true});
  await db.collection('products').insertOne({id:'p',sku:'501',name:'Synthetic item',stocks:{w:0},piecePrice:30});
});
after(async () => {
  sqlite?.closeDatabase();for(const [key,value] of environment){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  if(directory){const target=resolve(directory);assert(target.startsWith(resolve(tmpdir())+sep)&&target.split(sep).at(-1).startsWith('alkarna-activity-'));await rm(target,{recursive:true,force:true});}
});
const cookie=user=>'conta_session='+auth.createSession(user?{principalType:'user',userId:user}:{principalType:'owner'});
async function post(body,{key=randomUUID(),user}={}){const response=await command(new Request(origin+'/api/command',{method:'POST',headers:{Host:'127.0.0.1:3416',Origin:origin,'Content-Type':'application/json',Cookie:cookie(user),'Idempotency-Key':key},body:JSON.stringify(body)}));return {status:response.status,body:await response.json()};}
async function ok(body,options){const result=await post(body,options);assert.equal(result.status,200,JSON.stringify(result));return result.body.id;}
async function read(params={},user){const response=await activityGET(new Request(origin+'/api/activity?'+new URLSearchParams(params),{headers:{Cookie:cookie(user)}}));return {status:response.status,body:await response.json()};}
const journal=()=>db.collection('auditEvents').find({action:'activity.operation',activityVersion:1}).sort({sequence:1}).toArray();
const snapshot=async()=>(await backup.createNativeBackup(db)).collections;
const purchase=()=>({type:'purchase.post',warehouseId:'w',paymentMethod:'cash',lines:[{productId:'p',quantity:2,unitPrice:10}]});
const sale=()=>({type:'sale.post',warehouseId:'w',paymentMethod:'cash',lines:[{productId:'p',quantity:1,piecePrice:30}]});

test('changes projection excludes ordinary posts, paginates after filtering and preserves the journal', async()=>{
  const usual = await ok(purchase());
  const other = await ok({...sale(), businessDate:"2020-03-01"});
  const another = await ok({...purchase(), businessDate:"2090-06-09"});
  const plain = await ok(sale());
  await ok({...sale(), type:"sale.update", documentId:plain, lines:[{productId:"p",quantity:1,piecePrice:32}]});
  const all = await read();
  assert.equal(all.body.total,5);
  const result=await read({scope:"changes"});
  assert.equal(result.body.total,3);
  assert.deepEqual(result.body.rows.map(r=>r.entityId),[plain,another,other]);
  assert(!result.body.rows.some(r=>r.entityId===usual));
  assert.equal(result.body.rows[0].action,"sale.update");
  const page=await read({scope:"changes",export:"1",page:"2",pageSize:"1"});
  assert.equal(page.body.total,3);
  assert.equal(page.body.rows[0].entityId,another);
  assert.equal((await read({scope:"changes",action:"sale.post"})).body.total,1);
  assert.equal((await journal()).length,5);
});

test('real POST journals one committed operation with real actor/time and curated before/after; retry does not repeat it',async()=>{
  const started=Date.now(),body=purchase(),key=randomUUID(),id=await ok(body,{key}),rows=await journal();
  assert.equal(rows.length,1);const event=rows[0];
  assert.equal(event.operation,'purchase.post');assert.deepEqual(event.actor,{type:'owner',id:'owner',name:'Synthetic owner'});
  assert.equal(event.entityId,id);assert.equal(event.entityType,'document');assert(Date.parse(event.recordedAt)>=started&&Date.parse(event.recordedAt)<=Date.now());
  const product=event.changes.find(change=>change.entityType==='product'),cash=event.changes.find(change=>change.entityType==='payment-account');
  assert.deepEqual([product.before.stocks.w,product.after.stocks.w,cash.before.balance,cash.after.balance],[0,2,1000,980]);
  const stable=await snapshot();assert.equal((await post(body,{key})).status,200);assert.deepEqual(await snapshot(),stable);
  const saleId=await ok(sale());const shown=await read();assert.equal(shown.status,200);assert.equal(shown.body.rows[0].entityId,saleId);
  assert.equal(shown.body.rows[0].changes.find(change=>change.entityType==='document').after.lines[0].costAtSale,10);
  await ok({type:'sale.void',documentId:saleId});assert.equal((await journal()).length,3);
  assert.deepEqual([(await db.collection('products').findOne({id:'p'})).stocks.w,(await db.collection('paymentAccounts').findOne({id:'cash'})).balance],[2,980]);
});

test('a late activity-write failure rolls back source, balances, generic proofs and receipt, then the identical request retries once',async()=>{
  const before=await snapshot(),key=randomUUID();
  db.native.exec("CREATE TRIGGER fail_activity BEFORE INSERT ON audit_events WHEN json_extract(NEW.data_json,'$.action')='activity.operation' BEGIN SELECT RAISE(ABORT,'synthetic late activity failure'); END");
  try{assert((await post(purchase(),{key})).status>=400);assert.deepEqual(await snapshot(),before);assert.equal(await db.collection('commandReceipts').countDocuments(),0);}finally{db.native.exec('DROP TRIGGER fail_activity');}
  await ok(purchase(),{key});assert.equal((await journal()).length,1);assert.equal((await post(purchase(),{key})).status,200);assert.equal((await journal()).length,1);
});

test('journal view/export are explicit and source ACL hides worker, mixed-trader and bank details from a one-sided viewer',async()=>{
  await ok(purchase());await ok(sale());
  const traderId=await ok({type:'trader.create',name:'Synthetic mixed account'});
  await ok({type:'party-cash.post',partyId:traderId,direction:'receive',amount:5,paymentMethod:'cash'});
  await ok({type:'employee.create',name:'Synthetic worker',startDate:'2026-01-01',amount:0,intervalMonths:1,entitlement:'end'});
  await db.collection('users').insertMany([{id:'plain',name:'Plain',username:'plain',isActive:true,permissions:['reports.view','pos.view']},{id:'viewer',name:'Viewer',username:'viewer',isActive:true,permissions:['activity.view','pos.view','customers.view']},{id:'exporter',name:'Exporter',username:'exporter',isActive:true,permissions:['activity.export','pos.view']}]);
  assert.equal((await read({},'plain')).status,403);assert.equal((await read({export:'1'},'viewer')).status,403);
  const shown=await read({},'viewer');assert.equal(shown.status,200);assert.deepEqual(shown.body.rows.map(row=>row.action),['sale.post']);
  assert(shown.body.rows.every(row=>row.changes.every(change=>!['employee','payment-account'].includes(change.entityType))));
  assert.equal((await read({export:'1'},'exporter')).status,200);
  assert.equal(activity.canReadActivityChange({entityType:'document',entityId:'stock-transfer',before:null,after:{kind:'transfer'}},{principalType:'user',userId:'inventory',name:'Inventory',username:'inventory',permissions:['activity.view','warehouses.inventory.view']}),false,'Inventory history access does not widen the existing transfer-document ACL');
});

test('search finds invoice line descriptions and related product names within the viewer projection',async()=>{
  const purchaseId=await ok(purchase());
  const actual=await read({search:'synthetic ITEM'});
  assert.equal(actual.status,200);
  assert.deepEqual(actual.body.rows.map(row=>row.entityId),[purchaseId]);

  await db.collection('users').insertOne({id:'purchase-viewer',name:'Purchase viewer',username:'purchase-viewer',isActive:true,permissions:['activity.view','purchases.view']});
  const event=await db.transaction(()=>activity.appendActivity(db,{
    action:'purchase.update',entityType:'document',entityId:purchaseId,reference:'Synthetic reference',
    actor:{type:'owner',id:'owner',name:'Synthetic owner'},origin:'live',documentKind:'purchase',
    changes:[
      {entityType:'document',entityId:purchaseId,before:null,after:{kind:'purchase',lines:[{description:'Visible invoice line',unlistedField:'Hidden raw line data'}]}},
      {entityType:'product',entityId:'p',before:{name:'Former catalog name'},after:{name:'Restricted catalog name'}},
    ],
  }));
  for(const search of ['Visible invoice line','Former catalog name','Restricted catalog name']){
    assert.deepEqual((await read({search})).body.rows.map(row=>row.id),[event.id]);
  }
  assert.equal((await read({search:'Hidden raw line data'})).body.total,0);
  const visible=await read({search:'Visible invoice line'},'purchase-viewer');
  assert.equal(visible.status,200);
  assert.deepEqual(visible.body.rows.map(row=>row.id),[event.id]);
  assert.deepEqual(visible.body.rows[0].changes.map(change=>change.entityType),['document']);
  assert.equal((await read({search:'Restricted catalog name'},'purchase-viewer')).body.total,0);
});

test('a color-only payment account edit is recorded without changing its balance',async()=>{
  await db.collection('paymentAccounts').updateOne({id:'cash'},{$set:{color:'#123456',allowNegativeBalance:true}});
  const update={type:'payment-account.update',id:'cash',name:'Synthetic cash',color:'#654321',isActive:true};
  await ok(update);
  const shown=await read({action:update.type});
  assert.equal(shown.status,200);
  assert.equal(shown.body.total,1);
  const [change]=shown.body.rows[0].changes;
  assert.deepEqual([change.before.color,change.after.color],['#123456','#654321']);
  assert.deepEqual([change.before.balance,change.after.balance],[1000,1000]);
  await ok(update);
  assert.equal((await read({action:update.type})).body.total,1);
});

test('bank transfer details retain original names, note and amount when editing a legacy movement without an invoice row', async () => {
  await db.collection('paymentAccounts').insertOne({ id:'bank', code:'bank', name:'Synthetic bank', balance:100, openingBalance:100, isActive:true });
  const transfer = { type:'account-transfer.post', fromAccountId:'cash', toAccountId:'bank', amount:30, note:'Older synthetic transfer' };
  const documentId = await ok(transfer);
  await db.collection('documents').deleteOne({ id:documentId });
  await ok({ ...transfer, type:'account-transfer.update', transferId:documentId, amount:45, note:'Updated synthetic transfer' });
  await db.collection('paymentAccounts').updateOne({ id:'bank' }, { $set:{ name:'Renamed bank' } });

  const shown = await read({ action:'account-transfer.update', search:'Synthetic bank' });
  assert.equal(shown.status, 200);
  assert.equal(shown.body.total, 1);
  const event = shown.body.rows[0];
  const change = event.changes.find(item => item.entityId === event.entityId && item.entityType === 'document');
  assert.deepEqual([change.before.total, change.after.total], [30,45]);
  assert.deepEqual([change.before.note, change.after.note], ['Older synthetic transfer','Updated synthetic transfer']);
  assert.deepEqual([change.before.fromAccountName, change.after.toAccountName], ['Synthetic cash','Synthetic bank']);
});

test('a legacy withdrawal without an invoice row still records both amounts and its direction when edited', async () => {
  const documentId = await ok({ type:'account-adjustment.post', accountId:'cash', direction:'withdrawal', amount:19, note:'Legacy synthetic withdrawal' });
  await db.collection('documents').deleteOne({ id:documentId });
  await ok({ type:'account-adjustment.update', documentId, accountId:'cash', direction:'withdrawal', amount:20 });

  const shown = await read({ action:'account-adjustment.update', search:'Legacy synthetic withdrawal' });
  assert.equal(shown.status, 200);
  assert.equal(shown.body.total, 1);
  const change = shown.body.rows[0].changes.find(item => item.entityId === documentId && item.entityType === 'document');
  assert.deepEqual([change.before.total, change.after.total], [19,20]);
  assert.deepEqual([change.before.accountAdjustmentDirection, change.after.accountAdjustmentDirection], ['withdrawal','withdrawal']);
});

test('curated user/settings changes never contain password hashes, cookies, tokens or logo payloads',async()=>{
  const {POST:createUser}=await import('../app/api/settings/users/route.ts');
  const response=await createUser(new Request(origin+'/api/settings/users',{method:'POST',headers:{Origin:origin,Host:'127.0.0.1:3416',Cookie:cookie(),'Content-Type':'application/json'},body:JSON.stringify({username:'synthetic-staff',name:'Synthetic staff',password:'Do-not-copy-this-password',permissions:['pos.view']})}));
  assert.equal(response.status,201,await response.clone().text());
  const events=await journal(),encoded=JSON.stringify(events);assert.equal(events.length,1);assert.equal(events[0].operation,'users.create');
  for(const secret of ['Do-not-copy-this-password','passwordHash','authorization','conta_session','storeLogoDataUrl'])assert(!encoded.includes(secret));
  const curated=activity.activityValues('settings',{_id:'invoice-branding',storeName:'Synthetic store',storeLogoDataUrl:'data:image/png;base64,private-image',passwordHash:'bad',accessToken:'bad'});
  assert.deepEqual(curated,{storeName:'Synthetic store',id:'invoice-branding',logoPresent:true});
});

test('native restore retains the destination journal, imports source history once, keeps proof data intact and rejects conflicting journal identities',async()=>{
  const old=await backup.createNativeBackup(db);await ok(purchase());const first=(await journal())[0];
  await db.transaction(session=>backup.restoreNativeBackup(db,backup.parseAndValidateBackup(JSON.stringify(old)),session));
  assert.equal((await journal()).length,1);assert.equal((await journal())[0].id,first.id);assert.equal(await db.collection('documents').countDocuments(),0);
  const imported=structuredClone(first);imported.id='activity-imported-synthetic';imported._id=imported.id;imported.sequence=1;imported.recordedAt='2020-01-01T00:00:00.000Z';imported.createdAt=imported.recordedAt;
  const incoming=structuredClone(old);incoming.collections.auditEvents.push(imported,{id:'untouched-proof',action:'legacy-proof',before:{retained:true},after:{retained:true}});
  await db.transaction(session=>backup.restoreNativeBackup(db,backup.parseAndValidateBackup(JSON.stringify(incoming)),session));
  const once=await journal();assert.equal(once.length,2);assert.equal(once[1].origin,'imported');assert(once[1].sequence>first.sequence);
  assert.deepEqual((await db.collection('auditEvents').findOne({id:'untouched-proof'})).before,{retained:true});
  await db.transaction(session=>backup.restoreNativeBackup(db,backup.parseAndValidateBackup(JSON.stringify(incoming)),session));assert.deepEqual(await journal(),once);
  const bad=structuredClone(incoming);bad.collections.auditEvents[0].actor.name='Forged change';const stable=await snapshot();
  await assert.rejects(db.transaction(session=>backup.restoreNativeBackup(db,bad,session)),/المعرف نفسه/);assert.deepEqual(await snapshot(),stable);
});

test('cursor polling drains new events while export pages stay bounded to their first through; chronology uses recorded time',async()=>{
  await ok(purchase());await ok(sale());const first=await read({pageSize:'1',export:'1'});assert.equal(first.body.total,2);
  await ok({type:'product.update',id:'p',name:'Synthetic renamed item',piecePrice:31,pieceCost:10,wholesalePrice:null,barcode:'',note:'Searchable literal'});
  const second=await read({pageSize:'1',page:'2',export:'1',through:String(first.body.through)});
  assert.equal(second.body.total,2);assert.notEqual(second.body.rows[0].id,first.body.rows[0].id);
  const poll=await read({after:String(first.body.nextCursor),pageSize:'1'});assert.equal(poll.body.total,1);assert.equal(poll.body.rows[0].action,'product.update');
  assert.equal((await read({after:String(poll.body.nextCursor)})).body.total,0);
  assert.equal((await read({search:'Searchable literal'})).body.total,1);assert.equal((await read({actorId:'owner'})).body.total,3);
  assert.equal((await read({pageSize:'251'})).status,400);assert.equal((await read({from:'2026-02-30'})).status,400);
});

test('automatic payroll records only newly committed source proofs as system events and healthy repeated reads write nothing',async()=>{
  await db.transaction(session=>payroll.handlePayrollCommand(db,session,{type:'employee.create',name:'Synthetic automatic worker',startDate:'2026-11-01',amount:100,intervalMonths:1,entitlement:'beginning'}));
  assert.equal((await journal()).length,0,'Creating the card alone never materializes salary');
  const {GET:bootstrap}=await import('../app/api/bootstrap/route.ts');
  const readBootstrap=()=>bootstrap(new Request(origin+'/api/bootstrap',{headers:{Cookie:cookie()}}));
  const firstRead=await readBootstrap();assert.equal(firstRead.status,200,await firstRead.clone().text());
  const initial=await journal();assert(initial.length>=1);assert(initial.every(row=>row.origin==='system'&&row.actor.type==='system'&&row.operation==='payroll.employee-accrual.automatic'));
  for(const event of initial){const source=await db.collection('documents').findOne({id:event.entityId});assert.equal(source.kind,'employee-accrual');assert.equal(event.changes[0].before,null);assert.equal(event.changes[0].after.total,source.total);}
  const stable=await snapshot();assert.equal((await readBootstrap()).status,200);
  assert.deepEqual(await snapshot(),stable);
});

test('new journal schema is opt-in, rejects bad sequences and keeps an old generic audit record unchanged',async()=>{
  await ok(purchase());const native=await backup.createNativeBackup(db),bad=structuredClone(native);bad.collections.auditEvents.find(row=>row.action==='activity.operation').sequence=-1;
  assert.throws(()=>backup.parseAndValidateBackup(JSON.stringify(bad)),/سجل النشاط/);
  const old={id:'old',action:'sale.update',status:'committed',entityId:'old-document',createdAt:'2020-01-01T00:00:00.000Z'};
  activity.validateActivityRecords([old]);assert.deepEqual(old,{id:'old',action:'sale.update',status:'committed',entityId:'old-document',createdAt:'2020-01-01T00:00:00.000Z'});
  assert.equal(db.native.prepare('SELECT max(version) version FROM schema_migrations').get().version,12);
});

async function perfumeFixture(legacy=false){
  await db.collection('products').insertMany([
    {id:'full',sku:'502',name:'Synthetic full perfume',perfumeForm:'full',stocks:{w:2},openingCost:1000,lastPurchaseCost:1000,pieceCost:1000,piecePrice:1500},
    {id:'glass',sku:'503',name:'Synthetic glass',perfumeForm:'bottle',decantSizeMl:10,stocks:{w:10},openingCost:20,lastPurchaseCost:20,pieceCost:20},
  ]);
  const splitId=await ok({type:'perfume-split.post',sourceProductId:'full',warehouseId:'w',salePrice:legacy?150:200,...(legacy?{divisionsCount:10}:{volumeMl:100,priceBasisMl:10})});
  const split=await db.collection('documents').findOne({id:splitId});
  return {splitId,productId:split.decantProductId,lotId:split.perfumeLotId,product:()=>db.collection('products').findOne({id:split.decantProductId}),cash:async()=>(await db.collection('paymentAccounts').findOne({id:'cash'})).balance};
}
const journalFor=async(action,id)=>(await journal()).findLast(row=>row.operation===action&&(!id||row.entityId===id));

test('Perfume filled invoices journal saved lot allocations, liquid/glass deltas and historical COGS across purchase, edit and both inverses',async()=>{
  const f=await perfumeFixture(),split=await journalFor('perfume-split.post',f.splitId);
  assert.equal(split.entityType,'document');assert.equal(split.changes.find(change=>change.entityId==='full').before.stocks.w,2);
  const created=split.changes.find(change=>change.entityType==='product'&&change.entityId===f.productId);assert.equal(created.before,null);assert.equal(created.after.perfumeLots[0].remainingQuantity,100);
  const purchaseId=await ok({type:'decant-purchase.post',paymentMethod:'cash',lines:[{productId:'glass',quantity:5,unitPrice:30}]});
  const body={type:'decant-sale.post',paymentMethod:'cash',lines:[{productId:f.productId,quantity:1,fillMl:10,bottleProductId:'glass',unitPrice:200}]},saleId=await ok(body),issued=await db.collection('documents').findOne({id:saleId});
  const event=await journalFor('decant-sale.post',saleId),line=event.changes.find(change=>change.entityId===saleId).after.lines[0];
  assert.deepEqual([line.fillMl,line.liquidQuantityMl,line.bottleProductId,line.costAtSale,line.grossProfit],[10,10,'glass',130,70]);assert.deepEqual(line.perfumeAllocations,issued.lines[0].perfumeAllocations);
  const liquid=event.changes.find(change=>change.entityType==='product'&&change.entityId===f.productId),glass=event.changes.find(change=>change.entityType==='product'&&change.entityId==='glass');
  assert.deepEqual([liquid.before.perfumeLots[0].remainingQuantity,liquid.after.perfumeLots[0].remainingQuantity,glass.before.stocks.w,glass.after.stocks.w],[100,90,15,14]);
  const count=(await journal()).length;await ok({...body,type:'decant-sale.update',documentId:saleId,expectedRevision:0,lines:[{...body.lines[0],unitPrice:220}]});assert.equal((await journal()).length,count+1);
  const edited=await db.collection('documents').findOne({id:saleId});assert.equal(edited.lines[0].costAtSale,130);assert.deepEqual(edited.lines[0].perfumeAllocations,issued.lines[0].perfumeAllocations);assert.equal((await f.product()).stocks.w,90);
  await ok({type:'decant-sale.void',documentId:saleId});const canceled=await journalFor('decant-sale.void',saleId);assert.equal(canceled.changes.find(change=>change.entityId===saleId).after.status,'voided');assert.equal(canceled.changes.find(change=>change.entityId===f.productId).after.perfumeLots[0].remainingQuantity,100);
  await ok({type:'decant-purchase.void',documentId:purchaseId});assert.deepEqual([await f.cash(),(await f.product()).stocks.w,(await db.collection('products').findOne({id:'glass'})).stocks.w],[1000,100,10]);assert.equal((await db.collection('documents').findOne({id:saleId})).lines[0].costAtSale,130);
  await db.collection('users').insertMany([{id:'divisions',username:'divisions',name:'Synthetic divisions reader',isActive:true,permissions:['activity.view','perfume.divisions.view']},{id:'inventory',username:'inventory',name:'Synthetic inventory reader',isActive:true,permissions:['activity.view','warehouses.inventory.view']}]);
  const visible=await read({},'divisions');assert.equal(visible.status,200);assert(visible.body.rows.some(row=>row.entityId===saleId));assert(visible.body.rows.every(row=>row.changes.every(change=>change.entityType!=='payment-account')));
  assert.equal((await read({},'inventory')).body.rows.length,0,'Inventory movement permission does not grant Perfume source-document access');
});

test('Perfume counts stay quantity-only, consumption retains its saved loss and remainder refund reopens the actual lot in activity',async()=>{
  const f=await perfumeFixture(),base={decantProductId:f.productId,lotId:f.lotId,warehouseId:'w'};
  const correction=await ok({type:'perfume-lot-correct.post',...base,actualQuantity:90,reason:'Synthetic measured count'}),count=await journalFor('perfume-lot-correct.post',correction),countDoc=count.changes.find(change=>change.entityId===correction).after;
  assert.deepEqual([countDoc.perfumeStockTreatment,countDoc.inventoryLoss,countDoc.inventoryGain,countDoc.perfumeLotBefore.remainingQuantity,countDoc.perfumeLotAfter.remainingQuantity],['quantity-correction',0,0,100,90]);
  await ok({type:'perfume-management.void',documentId:correction,expectedRevision:0});assert.equal((await f.product()).stocks.w,100);
  const consumption=await ok({type:'perfume-lot-consume.post',...base,quantity:5,reason:'Synthetic samples',reasonCode:'samples'}),loss=(await journalFor('perfume-lot-consume.post',consumption)).changes.find(change=>change.entityId===consumption).after;
  assert.equal(loss.inventoryLoss,50);assert.equal(loss.perfumeLotAfter.remainingQuantity,95);await ok({type:'perfume-management.void',documentId:consumption,expectedRevision:0});assert.equal((await f.product()).stocks.w,100);
  const body={type:'perfume-remainder-sale.post',productId:f.productId,lotId:f.lotId,warehouseId:'w',quantityMl:100,totalPrice:1500,paymentMethod:'cash'},remainder=await ok(body),event=await journalFor('perfume-remainder-sale.post',remainder);
  const changed=event.changes.find(change=>change.entityType==='product'&&change.entityId===f.productId);assert.deepEqual([changed.before.perfumeLots[0].remainingQuantity,changed.after.perfumeLots[0].remainingQuantity],[100,0]);
  const issued=await db.collection('documents').findOne({id:remainder});assert.equal(issued.lines[0].costAtSale,1000);
  await ok({type:'decant-sale.void',documentId:remainder});const refund=await journalFor('decant-sale.void',remainder),restored=refund.changes.find(change=>change.entityType==='product'&&change.entityId===f.productId).after;
  assert.deepEqual([restored.perfumeLots[0].remainingQuantity,await f.cash()],[100,1000]);assert.equal(Object.hasOwn(restored.perfumeLots[0],'settledAt'),false,'The journal preserves the actual reopened source, whose closed marker is removed');
  const saved=backup.parseAndValidateBackup(JSON.stringify(await backup.createNativeBackup(db))),before=await snapshot();await db.transaction(session=>backup.restoreNativeBackup(db,saved,session));
  const afterRestore=await snapshot();for(const key of ['documents','products','stockMovements','financialMovements','paymentAccounts'])assert.deepEqual(afterRestore[key],before[key],key);
  const isActivity=row=>row.action==='activity.operation'&&row.activityVersion===1;
  assert.deepEqual(afterRestore.auditEvents.filter(row=>!isActivity(row)),before.auditEvents.filter(row=>!isActivity(row)),'Every domain proof restores in its exact original order and content');
  assert.deepEqual(afterRestore.auditEvents.filter(isActivity).sort((left,right)=>left.sequence-right.sequence),before.auditEvents.filter(isActivity).sort((left,right)=>left.sequence-right.sequence),'Direct native round-trip retains each existing activity exactly and creates no export/restore HTTP notices');
  assert.equal(afterRestore.auditEvents.length,before.auditEvents.length);
});

test('legacy Perfume conversion and returned partial preserve both product before-images; explicit unit initialization records the actual scale',async()=>{
  const f=await perfumeFixture(true),partialId=await ok({type:'perfume-recombine.post',decantProductId:f.productId,lotId:f.lotId,warehouseId:'w',salePrice:1300}),document=await db.collection('documents').findOne({perfumeManagementType:'recombine',partialProductId:partialId}),event=await journalFor('perfume-recombine.post',document.id);
  assert.equal(event.entityType,'document');const partial=event.changes.find(change=>change.entityType==='product'&&change.entityId===partialId),liquid=event.changes.find(change=>change.entityType==='product'&&change.entityId===f.productId);
  assert.equal(partial.before,null);assert.equal(partial.after.perfumeForm,'partial');assert.equal(partial.after.stocks.w,1);assert.deepEqual([liquid.before.stocks.w,liquid.after.stocks.w],[10,0]);
  await ok({type:'perfume-management.void',documentId:document.id});const canceled=await journalFor('perfume-management.void',document.id);assert.equal(canceled.changes.find(change=>change.entityId===partialId).after.isArchived,true);assert.equal((await f.product()).stocks.w,10);assert.equal(await f.cash(),1000);
  const migrationId=await ok({type:'perfume-volume.migrate',decantProductId:f.productId,legacyPortionMl:10,note:'Synthetic unit initialization'}),migration=await journalFor('perfume-volume.migrate',migrationId),scaled=migration.changes.find(change=>change.entityId===f.productId);
  assert.deepEqual([scaled.before.perfumeLots[0].remainingQuantity,scaled.after.perfumeLots[0].remainingQuantity,scaled.before.perfumeLots[0].liquidUnitCost,scaled.after.perfumeLots[0].liquidUnitCost],[10,100,100,10]);assert.equal((await db.collection('documents').findOne({id:migrationId})).perfumeStockOperationType,'unit-conversion');assert.equal(await f.cash(),1000);
});

test('bottle catalog/default/count and archive/restore are journaled, while owner draws retain private source ACL and native history',async()=>{
  const bottleId=await ok({type:'perfume-bottle.create',name:'Synthetic journal bottle',sizeMl:10,cost:20,note:'Bottle literal'}),created=await journalFor('perfume-bottle.create',bottleId);assert.equal(created.entityType,'product');assert.equal(created.changes.find(change=>change.entityId===bottleId).after.note,'Bottle literal');
  await ok({type:'perfume-defaults.update',bottleProductId:bottleId,fillMl:10});const defaults=await journalFor('perfume-defaults.update','perfume-defaults');assert.equal(defaults.changes.find(change=>change.entityType==='settings').after.bottleProductId,bottleId);
  const purchaseId=await ok({type:'decant-purchase.post',paymentMethod:'cash',lines:[{productId:bottleId,quantity:5,unitPrice:20}]});
  assert.deepEqual([(await db.collection('products').findOne({id:bottleId})).stocks.w,(await db.collection('paymentAccounts').findOne({id:'cash'})).balance],[5,900],'The count starts from a real posted purchase, not a catalog reference cost');
  const count=await ok({type:'perfume-bottle-stock.post',bottleProductId:bottleId,warehouseId:'w',actualQuantity:4,bottleStockReason:'correction',reason:'Synthetic glass count'}),countEvent=await journalFor('perfume-bottle-stock.post',count);
  const glassChange=countEvent.changes.find(change=>change.entityId===bottleId),countSource=countEvent.changes.find(change=>change.entityId===count).after;
  assert.deepEqual([glassChange.before.stocks.w,glassChange.after.stocks.w,countSource.inventoryLoss,countSource.inventoryGain],[5,4,0,0]);assert.equal((await db.collection('paymentAccounts').findOne({id:'cash'})).balance,900);
  await ok({type:'perfume-management.void',documentId:count});assert.equal((await db.collection('products').findOne({id:bottleId})).stocks.w,5);
  await ok({type:'decant-purchase.void',documentId:purchaseId});assert.deepEqual([(await db.collection('products').findOne({id:bottleId})).stocks.w,(await db.collection('paymentAccounts').findOne({id:'cash'})).balance],[0,1000]);
  const purchaseCash=await db.collection('financialMovements').find({documentId:purchaseId}).toArray();assert.equal(purchaseCash.filter(row=>row.status==='reversed'&&row.isReversal!==true).length,1);assert.equal(purchaseCash.filter(row=>row.isReversal===true).length,1);
  await ok({type:'perfume-bottle.update',id:bottleId,name:'Synthetic renamed bottle',sizeMl:10,cost:25,note:'Renamed literal'});assert.equal((await journalFor('perfume-bottle.update',bottleId)).changes.find(change=>change.entityId===bottleId).before.note,'Bottle literal');
  await ok({type:'perfume-bottle.archive',id:bottleId});assert.equal((await journalFor('perfume-bottle.archive',bottleId)).changes.find(change=>change.entityId===bottleId).after.isArchived,true);await ok({type:'perfume-bottle.restore',id:bottleId});assert.equal((await journalFor('perfume-bottle.restore',bottleId)).changes.find(change=>change.entityId===bottleId).after.isArchived,false);
  const ownerId=await ok({type:'owner.create',name:'Synthetic owner account'}),day=new Date().toISOString().slice(0,10),draw=await ok({type:'owner-draw.post',ownerId,amount:25,paymentMethod:'cash',occurredAt:day,note:'Private owner statement'});
  assert.equal((await journalFor('owner.create',ownerId)).entityType,'owner');const issued=await db.collection('documents').findOne({id:draw});assert.equal((await journalFor('owner-draw.post',draw)).changes.find(change=>change.entityId===draw).after.ownerId,ownerId);
  const stable=await snapshot();assert.equal((await post({type:'expense.update',documentId:draw,title:issued.title,amount:20,paymentMethod:'cash',occurredAt:day})).status,409);assert.deepEqual(await snapshot(),stable);
  await ok({type:'owner-draw.update',documentId:draw,expectedRevision:0,amount:30,paymentMethod:'cash',occurredAt:day});await ok({type:'owner-draw.void',documentId:draw,expectedRevision:1});assert.equal((await db.collection('paymentAccounts').findOne({id:'cash'})).balance,1000);
  await db.collection('users').insertMany([{id:'owner-reader',username:'owner-reader',name:'Synthetic owner reader',isActive:true,permissions:['activity.view','owners.view']},{id:'worker-reader',username:'worker-reader',name:'Synthetic worker reader',isActive:true,permissions:['activity.view','employees.view']}]);
  const allowed=await read({},'owner-reader');assert(allowed.body.rows.some(row=>row.entityId===draw));assert(allowed.body.rows.some(row=>row.entityType==='owner'));assert(allowed.body.rows.every(row=>row.changes.every(change=>change.entityType!=='payment-account')));assert.equal((await read({},'worker-reader')).body.rows.length,0);
});
