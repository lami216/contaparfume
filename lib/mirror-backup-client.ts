import { createHash } from "node:crypto";
import { buildBackupData, canonicalBackupHash, validatedData, backupProjection } from "./desktop-cloud-backup.ts";
import { restoreNativeBackup } from "./backup.ts";
import { activityNotice } from "./activity.ts";
import { mirrorBinding, type Binding } from "./mirror-outbox.ts";
import type { SqliteDatabase } from "./sqlite.ts";
import packageInfo from "../package.json" with { type:"json" };

const edition=packageInfo.name==="alkarna-perfume-desktop"?"perfume":"standard";
const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const hex=(value:unknown):value is string=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
const epoch=(value:unknown):value is string=>typeof value==="string"&&(value==="initial"||/^[a-f0-9-]{36}$/i.test(value));
const fixedAt="1970-01-01T00:00:00.000Z";
function fail(message:string):never {throw Error(message)}
type Data=Awaited<ReturnType<typeof buildBackupData>>;
type Pending={requestId:string;status:"requested"|"applied";backup:{id:string;sha256:string;createdAt:string};oldEpoch:string;newEpoch?:string;revision?:number;recoveryBackupId?:string;backupSha256?:string};
type Status={epoch:string;revision:number;backupId:string|null;enrolled:boolean;pending:Pending|null};
type Capture={epoch:string;revision:number;data:Data};
type Intent=Capture&{requestId:string;backupId:string;backupSha256:string;confirmation:string};
type Receipt={requestId:string;epoch:string;revision:number;backupSha256:string;backupId:string;recoveryBackupId:string};
type State={scope:string;epoch:string;revision:number;fingerprint:string;at:string;enrolled:boolean;phase:"ready"|"frozen"|"ack";intent?:Intent;receipt?:Receipt};
export type BackupRemote=(body:Record<string,unknown>)=>Promise<{status:number;result:Record<string,unknown>}>;
const scope=(b:Binding)=>hash(JSON.stringify([edition,b.origin,b.shopId,b.storeId,b.deviceId,b.keyHash]));

function assertBinding(db:SqliteDatabase,binding:Binding){
  const actual=mirrorBinding(db);
  if(!actual||scope(actual)!==scope(binding))fail("Mirror backup binding changed");
}
function state(db:SqliteDatabase):State|null{
  const native=db.native;
  if(!native.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='v7_mirror_backup'").get())return null;
  const row=native.prepare("SELECT state_json FROM v7_mirror_backup WHERE id=1").get() as {state_json:string}|undefined;
  if(!row)fail("Missing mirror backup metadata");
  return JSON.parse(row!.state_json) as State;
}
function save(db:SqliteDatabase,s:State){
  db.native.prepare("UPDATE v7_mirror_backup SET phase=?,state_json=? WHERE id=1").run(s.phase,JSON.stringify(s));
}
function setup(db:SqliteDatabase,b:Binding):State{
  assertBinding(db,b);
  if(!db.native.inTransaction)fail("Atomic backup required");
  let s=state(db);
  if(s){if(s.scope!==scope(b))fail("Different mirror backup scope");return s;}
  s={scope:scope(b),epoch:"initial",revision:-1,fingerprint:"",at:fixedAt,enrolled:false,phase:"ready"};
  db.native.exec("CREATE TABLE v7_mirror_backup(id INTEGER PRIMARY KEY CHECK(id=1),phase TEXT NOT NULL,state_json TEXT NOT NULL)");
  db.native.prepare("INSERT INTO v7_mirror_backup VALUES(1,?,?)").run(s.phase,JSON.stringify(s));
  // Freeze *all* existing local tables, including credentials, business rows,
  // audit/receipt/queue and inventory. A restore transaction temporarily moves
  // its own phase to applying; that state is never durably committed.
  const tables=db.native.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name<>'v7_mirror_backup'").all() as {name:string}[];
  for(const {name} of tables){
    if(!/^[a-z_][a-z0-9_]*$/.test(name))fail("Unknown local table");
    for(const action of ["INSERT","UPDATE","DELETE"])db.native.exec(`CREATE TRIGGER v7_mirror_hold_${name}_${action.toLowerCase()} BEFORE ${action} ON ${name}
      WHEN EXISTS(SELECT 1 FROM v7_mirror_backup WHERE phase IN ('frozen','ack'))
      BEGIN SELECT RAISE(ABORT,'Mirror restore is awaiting completion'); END;`);
  }
  return s;
}
function check(db:SqliteDatabase,b:Binding):State|null{
  assertBinding(db,b);
  const s=state(db);
  if(s&&s.scope!==scope(b))fail("Different mirror backup scope");
  return s;
}
export function mirrorBackupHeld(db:SqliteDatabase){return ["frozen","ack"].includes(state(db)?.phase??"");}
const wire=(b:Binding,action:string,body:Record<string,unknown>={})=>({mirrorBackupVersion:1,shopId:b.shopId,deviceId:b.deviceId,action,...body});
async function send(remote:BackupRemote,b:Binding,action:string,body:Record<string,unknown>={}){
  const response=await remote(wire(b,action,body));
  if(response.status!==200)fail("Mirror backup service rejected "+action);
  return response.result;
}
function status(result:Record<string,unknown>):Status{
  const s=result as unknown as Status;
  if(!epoch(s.epoch)||!Number.isSafeInteger(s.revision)||s.revision< -1||typeof s.enrolled!=="boolean"||
    !(s.backupId===null||hex(s.backupId))||result.mirrorBackupVersion!==1||(!s.enrolled&&(s.epoch!=="initial"||s.revision!==-1||s.pending!==null)))fail("Invalid mirror backup status");
  const p=s.pending;
  if(p!==null&&(!p||typeof p.requestId!=="string"||!p.requestId||p.requestId.length>200||!["requested","applied"].includes(p.status)||
    !p.backup||!hex(p.backup.id)||!hex(p.backup.sha256)||!Number.isFinite(Date.parse(p.backup.createdAt))||!epoch(p.oldEpoch)))fail("Invalid mirror restore request");
  return s;
}
async function readStatus(db:SqliteDatabase,b:Binding,remote:BackupRemote):Promise<Status|null>{
  const s=check(db,b),response=await remote(wire(b,"status"));
  if(response.status===404&&!s?.enrolled&&(!s||s.phase==="ready"))return null;
  if(response.status!==200)fail("Mirror backup status unavailable");
  const live=status(response.result);
  if(!s&&live.enrolled)fail("Missing local mirror backup state; operator reconciliation required");
  if(s?.phase==="ready"&&(live.epoch!==s.epoch||live.revision>s.revision||s.enrolled&&!live.enrolled))fail("Stale mirror backup device state");
  return live;
}
async function current(db:SqliteDatabase,b:Binding,s:State):Promise<Capture>{
  const data=await buildBackupData(db,hash(b.shopId),edition,fixedAt),fingerprint=canonicalBackupHash(data);
  if(s.fingerprint!==fingerprint){
    if(s.revision>=Number.MAX_SAFE_INTEGER)fail("Mirror backup revision exhausted");
    s.revision++;s.fingerprint=fingerprint;s.at=new Date().toISOString();
  }
  data.backup.createdAt=s.at;
  save(db,s);
  return {epoch:s.epoch,revision:s.revision,data};
}
async function archive(db:SqliteDatabase,b:Binding,remote:BackupRemote,live:Status){
  const capture=await db.transaction(async()=>{
    const s=setup(db,b);
    if(s.phase!=="ready"||live.epoch!==s.epoch||live.revision>s.revision)fail("Mirror backup state changed");
    return current(db,b,s);
  });
  if(!live.enrolled||capture.revision>live.revision){
    const result=await send(remote,b,"capture",capture);
    if(result.enrolled!==true||result.epoch!==capture.epoch||result.revision!==capture.revision||!hex(result.backupId))fail("Invalid mirror backup receipt");
    live={...live,enrolled:true,revision:capture.revision,backupId:result.backupId};
  }
  await db.transaction(async()=>{
    const s=check(db,b);
    if(!s||s.phase!=="ready"||s.epoch!==live.epoch||s.revision<live.revision)fail("Mirror backup changed during upload");
    s.enrolled=live.enrolled;save(db,s);
  });
  return live;
}
function receiptMatches(r:Receipt,result:Record<string,unknown>){
  return result.restored===true&&result.epoch===r.epoch&&result.revision===r.revision&&result.backupId===r.backupId&&
    result.recoveryBackupId===r.recoveryBackupId&&result.projectionPending===false;
}
async function acknowledge(db:SqliteDatabase,b:Binding,remote:BackupRemote,r:Receipt){
  const result=await send(remote,b,"ack",{requestId:r.requestId,epoch:r.epoch,revision:r.revision,backupSha256:r.backupSha256});
  if(!receiptMatches(r,result))fail("Invalid mirror restore acknowledgment");
  await db.transaction(async()=>{
    const s=check(db,b);
    if(!s||s.phase!=="ack"||JSON.stringify(s.receipt)!==JSON.stringify(r))fail("Mirror restore receipt changed");
    s.phase="ready";delete s.intent;save(db,s);
  });
}
async function apply(db:SqliteDatabase,b:Binding,remote:BackupRemote,i:Intent){
  const result=await send(remote,b,"apply",{requestId:i.requestId,epoch:i.epoch,revision:i.revision,data:i.data,confirmation:i.confirmation});
  if(result.requestId!==i.requestId||!epoch(result.newEpoch)||result.newEpoch==="initial"||result.newEpoch===i.epoch||
    result.revision!==i.revision+1||result.backupId!==i.backupId||result.backupSha256!==i.backupSha256||
    !hex(result.recoveryBackupId)||result.recoveryBackupId===i.backupId||canonicalBackupHash(result.data)!==i.backupSha256)fail("Invalid mirror restore archive");
  const r:Receipt={requestId:i.requestId,epoch:String(result.newEpoch),revision:Number(result.revision),backupId:i.backupId,backupSha256:i.backupSha256,recoveryBackupId:String(result.recoveryBackupId)};
  await db.transaction(async session=>{
    const s=check(db,b);
    if(!s||s.phase!=="frozen"||JSON.stringify(s.intent)!==JSON.stringify(i))fail("Mirror restore intent changed");
    // Prove the current frozen data still equals the exact recovery snapshot.
    const before=await buildBackupData(db,hash(b.shopId),edition,i.data.backup.createdAt);
    if(canonicalBackupHash(before)!==canonicalBackupHash(i.data))fail("Frozen mirror data changed");
    const backup=validatedData(result.data,hash(b.shopId),edition);
    backup.collections.users=await db.collection("users").find().toArray();
    backup.counts.users=backup.collections.users.length;
    db.native.prepare("UPDATE v7_mirror_backup SET phase='applying' WHERE id=1").run();
    // Native file restores normally unlink a mirror. This exact staged mirror
    // restore preserves the authenticated binding and re-installs that trigger.
    const unlinkTrigger=db.native.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='v7_on_restore'").get() as {sql:string}|undefined;
    if(unlinkTrigger)db.native.exec("DROP TRIGGER v7_on_restore");
    await restoreNativeBackup(db,backup,session);
    if(unlinkTrigger)db.native.exec(unlinkTrigger.sql);
    assertBinding(db,b);
    const at=new Date().toISOString();
    await activityNotice(db,{type:"owner",id:"mirror-owner",name:"Owner"},"backup.restore","backup",r.backupId,null,{format:"conta-backup",schemaVersion:1,createdAt:at},r.backupId);
    const restored=await buildBackupData(db,hash(b.shopId),edition,i.data.backup.createdAt);
    const ctx={shopId:b.shopId,edition,deviceId:b.deviceId};
    const projection=(data:unknown)=>canonicalBackupHash(backupProjection(data,ctx,r.epoch,"mirror-owner",fixedAt));
    if(projection(restored)!==projection(result.data))fail("Manager projection would differ from restored data");
    // Keep old command keys as stale tombstones. Do not replay prior success
    // or enqueue historical business rows into a new manager epoch.
    db.native.exec("UPDATE command_receipts SET data_json=json_set(data_json,'$.status','stale'); DELETE FROM v7_outbox;");
    if(db.native.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='v7_inventory'").get())db.native.exec("UPDATE v7_inventory SET sent=0 WHERE id=1");
    s.phase="ack";s.epoch=r.epoch;s.revision=r.revision;s.fingerprint="";s.at=at;s.receipt=r;
    delete s.intent;save(db,s);
  });
  await acknowledge(db,b,remote,r);
}

/** Used by unattended sync. Only a previously confirmed exact intent resumes
 * automatically, never an arbitrary server restore request. */
export async function pumpMirrorBackup(db:SqliteDatabase,b:Binding,remote:BackupRemote){
  const live=await readStatus(db,b,remote),s=check(db,b);
  if(!live)return {identity:{},pending:null,held:false};
  if(s?.phase==="frozen"){
    if(!s.intent)fail("Missing restore intent");
    const i=s.intent!;
    // A remote owner/admin may cancel between the local freeze and delivery of
    // the apply request. Unlock ONLY on the authenticated durable request's
    // cancelled state, exact old epoch, and intact original recovery snapshot.
    if(live.pending?.requestId!==i.requestId&&live.epoch===i.epoch&&live.revision<=i.revision){
      const proof=await send(remote,b,"restore-status",{requestId:i.requestId});
      if(proof.requestId!==i.requestId||proof.status!=="cancelled"||proof.oldEpoch!==i.epoch||proof.newEpoch!==undefined)
        fail("Mirror restore reconciliation required");
      await db.transaction(async()=>{
        const current=check(db,b);
        if(!current||current.phase!=="frozen"||JSON.stringify(current.intent)!==JSON.stringify(i))fail("Mirror restore intent changed");
        const snapshot=await buildBackupData(db,hash(b.shopId),edition,i.data.backup.createdAt);
        if(canonicalBackupHash(snapshot)!==canonicalBackupHash(i.data))fail("Frozen mirror data changed");
        current.phase="ready";delete current.intent;save(db,current);
      });
      return {identity:{mirrorBackupVersion:1,epoch:i.epoch},pending:live.pending,held:false};
    }
    await apply(db,b,remote,i);
    return {identity:{mirrorBackupVersion:1,epoch:state(db)!.epoch},pending:null,held:false,restored:true};
  }
  if(s?.phase==="ack"){
    if(!s.receipt)fail("Missing restore receipt");
    await acknowledge(db,b,remote,s.receipt!);
    return {identity:{mirrorBackupVersion:1,epoch:state(db)!.epoch},pending:null,held:false,restored:true};
  }
  if(live.pending?.status==="applied")fail("Unrecognized applied mirror restore; operator reconciliation required");
  const saved=await archive(db,b,remote,live);
  return {identity:{mirrorBackupVersion:1,epoch:saved.epoch},pending:saved.pending,held:false};
}

/** Only the authenticated local owner route calls this. The typed request ID
 * comes from the reviewed server preview, never from an arbitrary archive. */
export async function confirmMirrorBackup(db:SqliteDatabase,b:Binding,remote:BackupRemote,requestId:string,confirmation:string){
  if(confirmation!=="RESTORE-DEVICE:"+requestId)fail("Explicit restore confirmation required");
  const live=await readStatus(db,b,remote),s=check(db,b);
  if(!live||!live.enrolled||!s?.enrolled||live.pending?.status!=="requested"||
    live.pending.requestId!==requestId||live.pending.oldEpoch!==s.epoch||s.phase!=="ready")fail("Restore request changed");
  const p=live.pending;
  const intent=await db.transaction(async()=>{
    const local=check(db,b);
    if(!local||local.phase!=="ready"||local.epoch!==live.epoch||local.revision<live.revision)fail("Mirror backup state changed");
    // Block any direct table writer before the recovery read; no frozen phase
    // is committed unless the complete intent is saved in this transaction.
    local.phase="frozen";save(db,local);
    const snapshot=await current(db,b,local);
    if(snapshot.revision>=Number.MAX_SAFE_INTEGER)fail("Mirror backup revision exhausted");
    const intent:Intent={...snapshot,requestId,backupId:p.backup.id,backupSha256:p.backup.sha256,confirmation};
    local.phase="frozen";local.intent=intent;save(db,local);
    return intent;
  });
  await apply(db,b,remote,intent);
  return {restored:true};
}
export async function mirrorBackupOwnerAction(db:SqliteDatabase,b:Binding,remote:BackupRemote,body:Record<string,unknown>){
  const live=await readStatus(db,b,remote);
  if(!live||!live.enrolled)fail("Mirror backup not available");
  if(body.operation==="status")return {pending:live.pending,held:mirrorBackupHeld(db),backupId:live.backupId,revision:live.revision};
  // A shop without a local password still requires the remote owner password.
  // Validate against the server for every owner archive/restore operation.
  if(typeof body.password!=="string"||!body.password)fail("Owner password required");
  if(body.operation==="apply"){
    await send(remote,b,"list",{password:body.password});
    if(typeof body.requestId!=="string"||typeof body.confirmation!=="string")fail("Invalid restore confirmation");
    return confirmMirrorBackup(db,b,remote,body.requestId,body.confirmation);
  }
  if(body.operation==="list")return send(remote,b,"list",{password:body.password});
  if(body.operation==="prepare"&&hex(body.backupId))return send(remote,b,"prepare",{password:body.password,backupId:body.backupId});
  if(body.operation==="confirm"&&hex(body.backupId)&&typeof body.token==="string"&&body.confirmation==="RESTORE:"+body.backupId)
    return send(remote,b,"confirm",{password:body.password,backupId:body.backupId,token:body.token,confirmation:body.confirmation});
  if(body.operation==="cancel"&&typeof body.requestId==="string")return send(remote,b,"cancel",{password:body.password,requestId:body.requestId});
  fail("Invalid mirror backup operation");
}
