import { createHash } from "node:crypto";
import { BACKUP_COLLECTIONS, createNativeBackup, parseAndValidateBackup, restoreNativeBackup, validateInvariants, type ContaBackup } from "./backup.ts";
import { activityNotice } from "./activity.ts";
import { toMirrorEvents } from "./mirror-outbox.ts";
import type { SqliteDatabase } from "./sqlite.ts";
import type { DesktopContext } from "./desktop-cloud-engine.ts";
import type { ActivityRow } from "../app/activity-types.ts";

const FORMAT = "conta-desktop-cloud-v1" as const;
const secretKey = /^(password|passwordhash|passhash|pin|token|accesstoken|refreshtoken|session|sessiontoken|secret|devicekey|privatekey|license|licensetext|activationkey|proof|keyhash|viewerhash|viewerkey)$/i;
const hash = (s:string) => createHash("sha256").update(s).digest("hex");
const err = (message:string,status=409) => Object.assign(new Error(message),{status});
const object = (value:unknown):value is Record<string,unknown> => !!value&&typeof value==="object"&&!Array.isArray(value);

// Use the same plain-JSON canonicalization as the encrypted vault. A credential
// in a non-user collection is an explicit blocker, not data silently discarded.
function canonical(value:unknown, depth=0):string {
  if(depth>80)throw err("Snapshot too deeply nested",400);
  if(value===null||typeof value==="string"||typeof value==="boolean")return JSON.stringify(value);
  if(typeof value==="number"&&Number.isFinite(value))return JSON.stringify(value);
  if(Array.isArray(value))return "["+value.map(item=>canonical(item,depth+1)).join(",")+"]";
  if(!object(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw err("Snapshot must be plain JSON",400);
  return "{"+Object.keys(value).sort().map(key=>{
    if(secretKey.test(key)||["__proto__","constructor","prototype"].includes(key))throw err("Credential or unsafe key in backup",409);
    if(key==="users"&&value[key]!==0&&(!Array.isArray(value[key])||value[key].length))throw err("User credentials in backup",409);
    return JSON.stringify(key)+":"+canonical(value[key],depth+1);
  }).join(",")+"}";
}

type Meta = {epoch:string;revision:number;revision_at:string};
type Data = {tenant:string;edition:string;backup:ContaBackup};
type Event = ReturnType<typeof toMirrorEvents>[number]&{deviceRef:string};
type ProjectionReset = {shopId:string;edition:string;oldEpoch:string;newEpoch:string;revision:number;events:Event[]};
export type BackupContext = DesktopContext & {
  /** A trusted service callback, not a request-supplied capability. It stages
   * a complete new generation and durably fences manager reads until the
   * service observes the committed engine epoch. */
  prepareProjectionReset?: (marker:ProjectionReset)=>Promise<boolean>|boolean;
};
type Current = {format:typeof FORMAT;epoch:string;revision:number;data:Data};
type Replace = {data:unknown;format:string;newEpoch:string;expected:{epoch:string;revision:number;sha256:string};backupId:string;recoveryBackupId:string;actor:{id:string}};
export type BackupTransaction = {readCurrent:()=>Promise<Current>;replace:(request:Replace)=>Promise<{epoch:string;revision:number}>};

function metadata(db:SqliteDatabase):Meta {
  const row=db.native.prepare("SELECT epoch,revision,revision_at FROM desktop_shop WHERE singleton=1").get() as Meta;
  if(!row||!row.epoch||!Number.isSafeInteger(row.revision)||row.revision<0||!Number.isFinite(Date.parse(row.revision_at)))throw err("Invalid tenant metadata",500);
  return row;
}
function packageName(edition:string){return edition==="standard"?"alkarna-desktop":"alkarna-perfume-desktop";}

export async function buildBackupData(db:SqliteDatabase,tenant:string,edition:string,at:string):Promise<Data>{
  const backup=await createNativeBackup(db);
  backup.collections.users=[];backup.counts.users=0;backup.createdAt=at;
  backup.appVersion="cloud-schema-v1";delete backup.build;
  validateInvariants(backup);
  const data={tenant,edition,backup};canonical(data);
  return data;
}
export function canonicalBackupHash(data:unknown){return hash(canonical(data));}
async function snapshot(db:SqliteDatabase,tenant:string,edition:string):Promise<Current>{
  const meta=metadata(db),data=await buildBackupData(db,tenant,edition,meta.revision_at);
  return {format:FORMAT,epoch:meta.epoch,revision:meta.revision,data};
}

export function validatedData(data:unknown,tenant:string,edition:string):ContaBackup{
  if(!object(data)||Object.keys(data).sort().join(",")!=="backup,edition,tenant"||data.tenant!==tenant||data.edition!==edition||!object(data.backup))throw err("Wrong backup tenant or edition",403);
  canonical(data);
  const backup=data.backup;
  if(backup.format!=="conta-backup"||backup.schemaVersion!==1||backup.encoding!=="json-v2"||!Number.isFinite(Date.parse(String(backup.createdAt)))||!object(backup.application)||backup.application.packageName!==packageName(edition))throw err("Incompatible backup",400);
  if(!object(backup.collections)||!object(backup.counts)||Object.keys(backup.collections).length!==BACKUP_COLLECTIONS.length||Object.keys(backup.counts).length!==BACKUP_COLLECTIONS.length)throw err("Incomplete backup collections",400);
  for(const name of BACKUP_COLLECTIONS){const rows=backup.collections[name];if(!Array.isArray(rows)||backup.counts[name]!==rows.length)throw err("Invalid collection counts",400);}
  if(!Array.isArray(backup.collections.users)||backup.collections.users.length!==0||backup.counts.users!==0)throw err("User credentials in backup",409);
  return parseAndValidateBackup(JSON.stringify(backup));
}

/** Strict pure preflight: authenticated service additionally checks the actual
 * shop binding by deriving tenant from its trusted context at replacement. */
export function validateBackup(data:unknown,edition:string):true{
  if(!object(data)||typeof data.tenant!=="string"||!/^[a-f0-9]{64}$/.test(data.tenant))throw err("Invalid backup tenant",400);
  validatedData(data,data.tenant,edition);return true;
}

// Reset the manager feed from restored *current* documents/cards, not the
// accumulated audit log retained for accountability (which may include later
// actions intentionally undone by this restore). Each source is explicitly a
// restore projection, not a claimed original device event. The service stages
// this array before committing the engine transaction; it may not expose it
// until observing the new epoch.
export function backupProjection(data:unknown,ctx:Pick<DesktopContext,"shopId"|"edition"|"deviceRef"|"deviceId">,newEpoch:string,actor:string,at:string):Event[]{
  const backup=validatedData(data,hash(ctx.shopId),ctx.edition),events:Event[]=[];
  const categories=new Map(backup.collections.productCategories.map(row=>[String(row.id??""),String(row.name??"")]));
  const productCategories=new Map(backup.collections.products.map(row=>[String(row.id??""),categories.get(String(row.categoryId??""))??""]));
  const label=(id:string)=>String(productCategories.get(id)??"").slice(0,250);
  const types=[["product","products"],["party","parties"],["document","documents"]] as const;
  for(const [entityType,table] of types){
    const rows=[...backup.collections[table]].sort((a,b)=>String(a.id??"").localeCompare(String(b.id??"")));
    for(const row of rows){
      const after=row as Record<string,unknown>,entityId=String(after.id??"");
      if(!entityId||entityType==="document"&&!["posted","voided"].includes(String(after.status)))continue;
      const raw=String(after.recordedAt??after.occurredAt??after.createdAt??""),recordedAt=Number.isFinite(Date.parse(raw))?new Date(raw).toISOString():at;
      const item:ActivityRow={id:"restore-"+hash(JSON.stringify([newEpoch,entityType,entityId])),sequence:0,action:"backup.restore.projection",entityType,entityId,reference:entityId,recordedAt,actor:{type:"system",name:"Restore: "+actor},origin:"imported",changes:[{entityType,entityId,before:null,after}]};
      for(const event of toMirrorEvents(item,label))events.push({...event,deviceRef:ctx.deviceRef||ctx.deviceId});
    }
  }
  // Undefined optional event fields are intentionally omitted on the wire.
  return JSON.parse(JSON.stringify(events)) as Event[];
}

/** Created only within the canonical engine's own serialized BEGIN IMMEDIATE.
 * The service owns authentication, immutable recovery archive and approval.
 * No public semantic-route backup or restore handler is added here. */
export function createBackupAccess(db:SqliteDatabase,ctx:BackupContext,tenant:string,edition:string){
  let active=true,replaced=false;
  const guard=()=>{if(!active||!db.native.inTransaction)throw err("Inactive backup transaction",500);ctx.authorize();};
  const readCurrent=async()=>{guard();const data=await snapshot(db,tenant,edition);guard();return data;};
  const replace:BackupTransaction["replace"]=async request=>db.transaction(async()=>{
    guard();
    if(replaced)throw err("Repeated restore transaction");
    if(typeof ctx.prepareProjectionReset!=="function")throw err("Manager projection reset is not configured",503);
    if(request.format!==FORMAT||typeof request.newEpoch!=="string"||!request.newEpoch||request.newEpoch.length>200||
      !/^[a-f0-9]{64}$/.test(request.backupId)||!/^[a-f0-9]{64}$/.test(request.recoveryBackupId)||request.backupId===request.recoveryBackupId||
      typeof request.actor?.id!=="string"||!request.actor.id.trim()||request.actor.id.length>200)throw err("Invalid restore proof",400);
    const current=await readCurrent(),native=db.native;
    if(current.epoch!==request.expected?.epoch||current.revision!==request.expected.revision||hash(canonical(current.data))!==request.expected.sha256||request.newEpoch===current.epoch||
      native.prepare("SELECT 1 FROM desktop_backup_restores WHERE epoch=? OR prior_epoch=?").get(request.newEpoch,request.newEpoch))throw err("Shop changed after restore preview");
    if(current.revision>=Number.MAX_SAFE_INTEGER)throw err("Revision exhausted",500);
    const backup=validatedData(request.data,tenant,edition);
    // Restore business collections through the native validator, preserving
    // destination users and all canonical engine receipts/metadata separately.
    backup.collections.users=await db.collection("users").find().toArray();backup.counts.users=backup.collections.users.length;
    await db.transaction(session=>restoreNativeBackup(db,backup,session));
    const revision=current.revision+1,at=new Date().toISOString();
    await activityNotice(db,{type:"owner",id:request.actor.id,name:request.actor.id},"backup.restore","backup",request.backupId,null,{format:FORMAT,schemaVersion:1,createdAt:at},request.backupId);
    native.prepare("INSERT INTO desktop_backup_restores(epoch,prior_epoch,revision,backup_id,recovery_id,actor,restored_at) VALUES(?,?,?,?,?,?,?)").run(request.newEpoch,current.epoch,revision,request.backupId,request.recoveryBackupId,request.actor.id,at);
    native.exec("UPDATE desktop_receipts SET stale=1 WHERE stale=0; DELETE FROM desktop_events; DELETE FROM touched_products;");
    native.prepare("UPDATE desktop_shop SET epoch=?,revision=?,revision_at=? WHERE singleton=1").run(request.newEpoch,revision,at);
    // Complete validation occurs before the external fence. The fence must
    // remain durable if this transaction subsequently rolls back or crashes.
    const after=await snapshot(db,tenant,edition);
    const events=backupProjection(after.data,ctx,request.newEpoch,request.actor.id,at);
    guard();
    const staged=await ctx.prepareProjectionReset({shopId:ctx.shopId,edition,oldEpoch:current.epoch,newEpoch:request.newEpoch,revision,events});
    if(staged!==true)throw err("Manager projection reset was not durably staged",503);
    guard();replaced=true;return {epoch:request.newEpoch,revision};
  });
  return {tx:{readCurrent,replace} satisfies BackupTransaction,close(){active=false;}};
}
