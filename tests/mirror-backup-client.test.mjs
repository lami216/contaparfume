import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openLocalDatabase} from '../lib/sqlite.ts';
import {createDesktopEngine} from '../lib/desktop-cloud-engine.ts';
import {canonicalBackupHash} from '../lib/desktop-cloud-backup.ts';
import {restoreNativeBackup} from '../lib/backup.ts';
import {resumeHeldMirror} from '../lib/unified-access.ts';
import {linkMirror,mirrorBinding,remaining} from '../lib/mirror-outbox.ts';
import {pumpMirrorBackup,mirrorBackupHeld,confirmMirrorBackup,mirrorBackupOwnerAction} from '../lib/mirror-backup-client.ts';
import packageInfo from '../package.json' with {type:'json'};

const edition=packageInfo.name==='alkarna-desktop'?'standard':'perfume';
const sha=s=>createHash('sha256').update(s).digest('hex');
const binding={shopId:'synthetic-shop',shopName:'Synthetic',deviceId:'AKD-1122-3344-5566-7788-99AA',storeId:'synthetic-shop',keyHash:sha('key'),origin:'https://synthetic.invalid'};
const ctx={...binding,edition,actor:'Owner',authorize(){}};
const write=(revision,body)=>({method:'POST',path:'/api/command',revision,key:randomUUID(),body:JSON.stringify(body)});
const user={id:'fixture-user',name:'Synthetic',passwordHash:'test-only-secret',username:'user',usernameNormalized:'user',isActive:true};
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'mirror-native-')),file=join(dir,'local.sqlite'),engine=createDesktopEngine(join(dir,'server'));
  let db=openLocalDatabase(file,false);
  t.after(async()=>{db.close();engine.close();await rm(dir,{recursive:true,force:true})});
  const product=await engine(ctx,write(0,{type:'product.create',name:'Oud',openingWarehouseId:'wh-boutique',pieceCost:100,piecePrice:200,openingStock:3}));
  assert.equal(product.status,200);
  const chosen=await engine.withBackupTransaction(ctx,tx=>tx.readCurrent());
  await db.transaction(session=>restoreNativeBackup(db,chosen.data.backup,session));
  await db.collection('users').insertOne(user);
  await linkMirror(db,binding);
  const reopen=()=>{db.close();db=openLocalDatabase(file,true);return db};
  return {get db(){return db},reopen,dir};
}
function service(){
  let live={mirrorBackupVersion:1,enrolled:false,epoch:'initial',revision:-1,backupId:null,pending:null};
  const versions=new Map(),calls=[],state={loseApply:false,loseAck:false,wrongHash:false,applyCount:0,ackCount:0,applied:null};
  const remote=async body=>{
    calls.push(structuredClone(body));
    assert.equal(body.shopId,binding.shopId);assert.equal(body.deviceId,binding.deviceId);assert.equal(body.mirrorBackupVersion,1);
    const ok=result=>({status:200,result:structuredClone(result)});
    if(body.action==='restore-status')return ok(state.cancelled);
    if(body.action==='status')return ok(live);
    if(body.action==='capture'){
      assert.equal(body.epoch,live.epoch);
      assert(body.revision>=live.revision);assert.equal(body.data.backup.counts.users,0);
      const backup={id:sha(body.epoch+':'+body.revision),epoch:body.epoch,revision:body.revision,createdAt:new Date().toISOString(),sha256:canonicalBackupHash(body.data)};
      versions.set(backup.id,{backup,data:structuredClone(body.data)});
      live={...live,enrolled:true,revision:body.revision,backupId:backup.id};return ok({...live,backup});
    }
    if(body.action==='list')return body.password==='owner-secret'?ok({...live,backups:[...versions.values()].map(v=>v.backup)}):{status:401,result:{}};
    if(body.action==='apply'){
      state.applyCount++;
      if(state.cancelDuringApply){state.cancelled={requestId:body.requestId,status:'cancelled',oldEpoch:live.epoch};live.pending=null;state.cancelDuringApply=false;return {status:409,result:{}}}
      assert.equal(body.confirmation,'RESTORE-DEVICE:'+live.pending.requestId);
      const target=versions.get(live.pending.backup.id);
      if(!state.applied){
        assert(body.revision>=live.revision);
        state.applied={input:structuredClone(body),reply:{requestId:body.requestId,newEpoch:randomUUID(),revision:body.revision+1,backupId:target.backup.id,recoveryBackupId:'a'.repeat(64),backupSha256:target.backup.sha256,data:target.data}};
        live.pending={...live.pending,status:'applied',newEpoch:state.applied.reply.newEpoch};
      }else assert.deepEqual(body,state.applied.input);
      if(state.loseApply){state.loseApply=false;throw Error('lost apply')}
      return ok(state.wrongHash?{...state.applied.reply,backupSha256:'1'.repeat(64)}:state.applied.reply);
    }
    if(body.action==='ack'){
      state.ackCount++;
      const r=state.applied.reply;
      assert.deepEqual({requestId:body.requestId,epoch:body.epoch,revision:body.revision,backupSha256:body.backupSha256},{requestId:r.requestId,epoch:r.newEpoch,revision:r.revision,backupSha256:r.backupSha256});
      live={...live,epoch:r.newEpoch,revision:r.revision,backupId:r.backupId,pending:null};
      if(state.loseAck){state.loseAck=false;throw Error('lost ack')}
      return ok({restored:true,epoch:r.newEpoch,revision:r.revision,backupId:r.backupId,recoveryBackupId:r.recoveryBackupId,projectionPending:false});
    }
    throw Error('unexpected '+body.action);
  };
  const queue=id=>{const v=versions.get(id);assert(v);live.pending={requestId:randomUUID(),status:'requested',backup:v.backup,oldEpoch:live.epoch};return live.pending.requestId};
  return {remote,queue,calls,state,get status(){return live}};
}
test(edition+': automatic mirror capture excludes credentials, stable revisions, no local-only traffic',async t=>{
  const f=await fixture(t),s=service(),db=f.db;
  const result=await pumpMirrorBackup(db,binding,s.remote);
  assert.deepEqual(result.identity,{mirrorBackupVersion:1,epoch:'initial'});
  const first=s.status.backupId;assert.equal(s.status.revision,0);
  assert(!JSON.stringify(s.calls).includes(user.passwordHash));
  await pumpMirrorBackup(db,binding,s.remote);
  assert.equal(s.status.backupId,first);
  assert.equal(s.calls.filter(x=>x.action==='capture').length,1);
  await db.collection('products').updateOne({name:'Oud'},{$set:{name:'Changed'}});
  await pumpMirrorBackup(f.reopen(),binding,s.remote);
  assert.equal(s.status.revision,1);
  await assert.rejects(pumpMirrorBackup(f.db,{...binding,shopId:'other'},s.remote),/binding changed/);
  await f.db.transaction(async()=>f.db.native.exec('DELETE FROM v7_binding'));
  const count=s.calls.length;
  await assert.rejects(pumpMirrorBackup(f.db,binding,s.remote),/binding changed/);
  assert.equal(s.calls.length,count);
});
test(edition+': explicit owner restore, lost apply and ack survive restart; preserve activation, users, stale receipt and outbox',async t=>{
  const f=await fixture(t),s=service();
  await pumpMirrorBackup(f.db,binding,s.remote);
  const chosen=s.status.backupId;await f.db.collection('products').updateOne({name:'Oud'},{$set:{name:'Changed'}});
  await f.db.collection('commandReceipts').insertOne({_id:'old-key',status:'committed',fingerprint:'old',result:{id:'old'}});
  await pumpMirrorBackup(f.db,binding,s.remote);
  const id=s.queue(chosen),confirmation='RESTORE-DEVICE:'+id;
  await pumpMirrorBackup(f.db,binding,s.remote);
  assert.equal(s.state.applyCount,0);
  await assert.rejects(mirrorBackupOwnerAction(f.db,binding,s.remote,{operation:'apply',password:'wrong',requestId:id,confirmation}));
  await assert.rejects(confirmMirrorBackup(f.db,binding,s.remote,id,'wrong'));
  assert.equal(s.state.applyCount,0);
  s.state.loseApply=true;
  await assert.rejects(mirrorBackupOwnerAction(f.db,binding,s.remote,{operation:'apply',password:'owner-secret',requestId:id,confirmation}),/lost apply/);
  assert.equal(mirrorBackupHeld(f.db),true);
  assert.equal((await f.db.collection('products').findOne({name:'Changed'})).name,'Changed');
  await assert.rejects(f.db.collection('products').updateOne({name:'Changed'},{$set:{name:'Blocked'}}),/Mirror restore/);
  s.state.wrongHash=true;
  await assert.rejects(pumpMirrorBackup(f.reopen(),binding,s.remote),/Invalid mirror restore archive/);
  assert.equal(mirrorBackupHeld(f.db),true);
  s.state.wrongHash=false;s.state.loseAck=true;
  await assert.rejects(pumpMirrorBackup(f.db,binding,s.remote),/lost ack/);
  assert.equal(mirrorBackupHeld(f.db),true);
  assert.equal((await f.db.collection('products').findOne({name:'Oud'})).name,'Oud');
  assert.deepEqual(mirrorBinding(f.db),binding);
  assert.equal((await f.db.collection('users').findOne({id:user.id})).passwordHash,user.passwordHash);
  assert.equal((await f.db.collection('commandReceipts').findOne({_id:'old-key'})).status,'stale');
  assert.equal(remaining(f.db),0);
  const oldEnv={NODE_ENV:process.env.NODE_ENV,ALKARNA_TEST_DEVICE_ID:process.env.ALKARNA_TEST_DEVICE_ID};
  process.env.NODE_ENV='test';process.env.ALKARNA_TEST_DEVICE_ID=binding.deviceId;
  t.after(()=>{for(const [k,v] of Object.entries(oldEnv))if(v===undefined)delete process.env[k];else process.env[k]=v});
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(url,binding.origin+'/v7/device/mirror-backups');
    const {platform,deviceKey,...body}=JSON.parse(init.body);
    assert.equal(platform,edition==='standard'?'windows':'perfume');assert.equal(deviceKey,'key');
    const v=await s.remote(body);return Response.json(v.result,{status:v.status});
  });
  const config={origin:binding.origin,keyHash:binding.keyHash,deviceKey:'key'};
  const wrong=await resumeHeldMirror({...config,keyHash:'wrong'},f.reopen());assert.equal(wrong.status,403);assert.equal(mirrorBackupHeld(f.db),true);
  const result=await (await resumeHeldMirror(config,f.db)).json();
  assert.equal(result.mirrorRestored,true);assert.equal(mirrorBackupHeld(f.db),false);
  const count=s.calls.length;
  assert.deepEqual(await (await resumeHeldMirror(config,f.db)).json(),{mirrorHeld:false});assert.equal(s.calls.length,count);
  assert.equal(s.status.epoch,s.state.applied.reply.newEpoch);
  assert.equal(s.state.ackCount,2);
  await pumpMirrorBackup(f.db,binding,s.remote);assert.equal(s.status.revision,s.state.applied.reply.revision+1);
});

test(edition+': cancel before applied requires authenticated durable cancelled proof and unchanged frozen data',async t=>{
  const f=await fixture(t),s=service();
  await pumpMirrorBackup(f.db,binding,s.remote);const first=s.status.backupId;
  await f.db.collection('products').updateOne({name:'Oud'},{$set:{name:'Later'}});
  await pumpMirrorBackup(f.db,binding,s.remote);const requestId=s.queue(first),confirmation='RESTORE-DEVICE:'+requestId;
  s.state.cancelDuringApply=true;
  await assert.rejects(confirmMirrorBackup(f.db,binding,s.remote,requestId,confirmation));
  assert.equal(mirrorBackupHeld(f.db),true);
  const proof=s.state.cancelled;s.state.cancelled={...proof,oldEpoch:'unexpected'};
  await assert.rejects(pumpMirrorBackup(f.reopen(),binding,s.remote),/reconciliation required/);
  assert.equal(mirrorBackupHeld(f.db),true);
  s.state.cancelled=proof;
  const next=await pumpMirrorBackup(f.db,binding,s.remote);
  assert.equal(next.identity.epoch,'initial');assert.equal(mirrorBackupHeld(f.db),false);
  assert.equal((await f.db.collection('products').findOne({name:'Later'})).name,'Later');
});
