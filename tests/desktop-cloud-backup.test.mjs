import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import packageInfo from '../package.json' with {type:'json'};
import {createDesktopEngine} from '../lib/desktop-cloud-engine.ts';
const edition=packageInfo.name==='alkarna-desktop'?'standard':'perfume';
const sha=s=>createHash('sha256').update(s).digest('hex');
const sort=v=>Array.isArray(v)?v.map(sort):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sort(v[k])])):v;
const digest=v=>sha(JSON.stringify(sort(v)));
const approved={shopId:'synthetic-shop',shopName:'Synthetic',edition,deviceId:'device-a',deviceRef:'approved-a',actor:'Owner',authorize(){}};
const read={method:'GET',path:'/api/bootstrap'};
const write=(revision,body,key=randomUUID())=>({method:'POST',path:'/api/command',revision,key,body:JSON.stringify(body)});
const create={type:'product.create',name:'Oud',openingWarehouseId:'wh-boutique',pieceCost:100,piecePrice:200,openingStock:3};
const sale=id=>({type:'sale.post',warehouseId:'wh-boutique',paymentMethod:'cash',lines:[{productId:id,quantity:1,piecePrice:200}]});
const request=(current,chosen)=>({data:sort(chosen.data),format:chosen.format,newEpoch:randomUUID(),expected:{epoch:current.epoch,revision:current.revision,sha256:digest(current.data)},backupId:'a'.repeat(64),recoveryBackupId:'b'.repeat(64),actor:{id:'synthetic-owner'}});
const readBackup=(engine,ctx=approved)=>engine.withBackupTransaction(ctx,tx=>tx.readCurrent());
async function setup(t){const dir=await mkdtemp(join(tmpdir(),'alkarna-backup-engine-')),engine=createDesktopEngine(dir);t.after(async()=>{engine.close();await rm(dir,{recursive:true,force:true})});return {engine,dir};}

test(`${edition}: native immutable snapshot, tenant/edition schema, credential stripping and persistent epoch`,async t=>{
 const {engine,dir}=await setup(t),initial=await engine(approved,read);
 const file=join(dir,sha(approved.shopId)+'.sqlite');
 // Synthetic local principal deliberately present: user credentials never enter
 // the server snapshot and will be retained on a restore.
 const db=new Database(file);db.prepare('INSERT INTO users(record_key,data_json) VALUES(?,?)').run('fixture-user',JSON.stringify({_id:'fixture-user',id:'fixture-user',name:'Synthetic',passwordHash:'synthetic-secret',username:'user',usernameNormalized:'user',isActive:true}));db.close();
 const one=await readBackup(engine);const build=process.env.ALKARNA_BUILD_NUMBER;process.env.ALKARNA_BUILD_NUMBER="999";let two;try{two=await readBackup(engine)}finally{if(build===undefined)delete process.env.ALKARNA_BUILD_NUMBER;else process.env.ALKARNA_BUILD_NUMBER=build;}
 assert.deepEqual(one,two);assert.equal(one.epoch,initial.epoch);assert.equal(one.data.tenant,sha(approved.shopId));assert.equal(one.data.edition,edition);assert.equal(one.data.backup.collections.users.length,0);assert.equal(one.data.backup.counts.users,0);assert(!JSON.stringify(one).includes('synthetic-secret'));
 assert.equal(engine.validateBackup(sort(one.data)),true);
 const bad=structuredClone(one.data);bad.backup.collections.users=[{password:'password'}];bad.backup.counts.users=1;assert.throws(()=>engine.validateBackup(bad));
 const broken=structuredClone(one.data);broken.backup.counts.products++;assert.throws(()=>engine.validateBackup(broken));
 assert.throws(()=>engine.validateBackup({...one.data,edition:edition==='standard'?'perfume':'standard'}));
 await assert.rejects(readBackup(engine,{...approved,authorize(){throw Error('revoked')}}),/revoked/);
 engine.close();assert.deepEqual(await readBackup(engine),one);
 assert.equal(one.epoch,'initial');assert.notEqual((await readBackup(engine,{...approved,shopId:'other'})).data.tenant,one.data.tenant);
});

test(`${edition}: restore is fenced, exact epoch/revision and hash, no stale receipt or manager outbox`,async t=>{
 const {engine,dir}=await setup(t);const product=await engine(approved,write(0,create));assert.equal(product.status,200);
 const chosen=await readBackup(engine),saleRequest=write(product.revision,sale(product.body.id));
 const posted=await engine(approved,saleRequest);assert.equal(posted.status,200);assert.equal(posted.body.id!=null,true);
 const current=await readBackup(engine),restore=request(current,chosen);
 assert.equal(current.data.backup.collections.documents.some(row=>row.kind==='sale'),true);
 await assert.rejects(engine.withBackupTransaction(approved,tx=>tx.replace(restore)),/projection reset is not configured/);
 assert.deepEqual(await readBackup(engine),current);
 // Even when an internal caller catches the rejected external fence, the
 // replacement savepoint is rolled back rather than committing partial data.
 const refused={...approved,prepareProjectionReset(){return false}};
 await engine.withBackupTransaction(refused,async tx=>{await assert.rejects(tx.replace(restore),/not durably staged/);assert.deepEqual(await tx.readCurrent(),current);});
 assert.deepEqual(await readBackup(engine),current);
 let staged;
 const manager={...approved,prepareProjectionReset(marker){staged=marker;return true;}};
 await assert.rejects(engine.withBackupTransaction(manager,tx=>tx.replace({...restore,expected:{...restore.expected,sha256:'0'.repeat(64)}})),/changed after restore preview/);
 assert.equal(staged,undefined);
 const wrong={...restore,data:{...restore.data,tenant:sha('another')}};
 await assert.rejects(engine.withBackupTransaction(manager,tx=>tx.replace(wrong)),/Wrong backup tenant/);
 const file=join(dir,sha(approved.shopId)+'.sqlite');
 const db=new Database(file);db.prepare('INSERT INTO users(record_key,data_json) VALUES(?,?)').run('fixture-user',JSON.stringify({_id:'fixture-user',id:'fixture-user',name:'Synthetic',passwordHash:'synthetic-secret',username:'user',usernameNormalized:'user',isActive:true}));db.close();
 const completed=await engine.withBackupTransaction(manager,tx=>tx.replace(restore));
 assert.deepEqual(completed,{epoch:restore.newEpoch,revision:posted.revision+1});
 assert.equal(staged.oldEpoch,current.epoch);assert.equal(staged.newEpoch,completed.epoch);assert.equal(staged.revision,completed.revision);
 assert(staged.events.some(e=>e.kind==='product'&&e.stock===3));assert(!staged.events.some(e=>e.kind==='sale'));assert(staged.events.every(e=>e.actor.startsWith('Restore:')));
 const after=await engine(approved,read);assert.equal(after.epoch,completed.epoch);assert.equal(after.revision,completed.revision);assert.equal(after.body.products[0].stocks['wh-boutique'],3);assert.equal(after.body.documents.filter(d=>d.kind==='sale').length,0);assert.equal(after.events,undefined);
 const verifyDb=new Database(file,{readonly:true});assert.equal(JSON.parse(verifyDb.prepare('SELECT data_json FROM users WHERE record_key=?').get('fixture-user').data_json).passwordHash,'synthetic-secret');verifyDb.close();
 assert.equal((await engine(approved,saleRequest)).status,409); // old committed key cannot replay after restore, even with new revision
 assert.equal((await engine(approved,{...saleRequest,revision:completed.revision})).status,409);
 const fresh=await engine(approved,write(completed.revision,sale(product.body.id)));assert.equal(fresh.status,200);assert.equal(fresh.epoch,completed.epoch);assert(fresh.events.some(e=>e.kind==='sale'));
 await posted.ack(fresh.events.map(e=>e.id)); // in-flight acknowledgement from old generation
 assert.deepEqual((await engine(approved,read)).events,fresh.events);
 engine.close();assert.equal((await engine(approved,read)).epoch,completed.epoch);
});

test(`${edition}: backup transaction excludes simultaneous commands and escaped transaction handles`,async t=>{
 const {engine}=await setup(t);let release,entered,leaked;
 const wait=new Promise(r=>release=r),ready=new Promise(r=>entered=r);
 const held=engine.withBackupTransaction(approved,async tx=>{leaked=tx;const before=await tx.readCurrent();entered();await wait;assert.deepEqual(await tx.readCurrent(),before);});
 await ready;let settled=false;const command=engine(approved,write(0,create)).then(r=>{settled=true;return r;});
 await new Promise(r=>setTimeout(r,15));assert.equal(settled,false);release();await held;assert.equal((await command).status,200);
 await assert.rejects(leaked.readCurrent(),/Inactive backup transaction/);
});
