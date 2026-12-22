import { startCloud } from "./cloud-session.ts";
import { activeProfileId, hasFreshShop, isFreshShop, resumeFreshShop, returnToOriginalShop, switchToFreshShop } from "./store-profile.ts";
import { localOwnerGrant, localOwnerProof, loginPreference, mirrorOwnerAllowed, rememberLogin, type LinkedShop } from "./login-preference.ts";
import { getDatabase as activeDatabase } from "./sqlite.ts";
import { createHash,createHmac,randomUUID } from "node:crypto";
import { hostname, release } from "node:os";
import type { SqliteDatabase } from "./sqlite.ts";
import { getDeviceId, getLicenseStatus, installLicense, installOnlineLicense, LicenseError, MAX_LICENSE_BYTES, parseLicenseFile, readInstalledLicense } from "./license.ts";
import { LICENSE_KEY_ID, LICENSE_V2_KEY_ID, ONLINE_WINDOWS_ISSUER } from "./license-public-key.ts";
import { pumpMirrorBackup, mirrorBackupOwnerAction, mirrorBackupHeld } from "./mirror-backup-client.ts";
import { deliverBatch,disconnectMirror,linkMirror,mirrorBinding,remaining,type Binding } from "./mirror-outbox.ts";

const platform="perfume";
type Data=Record<string,unknown>;
type LoginContext={db:SqliteDatabase;actorId?:string;sessionCookie:(db:SqliteDatabase,binding:Binding)=>string};
type ConsentScope={profile:string;prior:string;actorId?:string;proof:string|null;hasUsers:boolean};
type Approval={shopId:string;shopName:string;username:string;licenseText?:string;expires:number;keyHash:string;deviceId:string;scope?:ConsentScope};
const waiting=new Map<string,Approval>();
let activatingLocal=false;
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");

export function serviceConfig(){
  try{
    if(process.env.ALKARNA_DESKTOP!=="1")return null;
    const url=new URL(process.env.ALKARNA_V7_ORIGIN??"");
    const secret=process.env.ALKARNA_V7_INSTALL_SECRET??"";
    if(url.protocol!=="https:"||url.username||url.password||url.pathname!=="/"||url.search||url.hash||!/^[\da-f]{64}$/.test(secret))return null;
    const origin=url.origin;
    // Generate a separate device credential for each trusted host and edition.
    const deviceKey=createHmac("sha256",Buffer.from(secret,"hex")).update(platform+"|"+origin).digest("hex");
    return {origin,deviceKey,keyHash:hash(deviceKey)};
  }catch{return null}
}
type Config=NonNullable<ReturnType<typeof serviceConfig>>;
export function signedText(s:string){
  const text=s.trim();
  if(!text||Buffer.byteLength(text)>MAX_LICENSE_BYTES*2)throw new LicenseError("ملف الترخيص غير مدعوم");
  if(text.startsWith("{"))return text;
  const compact=text.replace(/\s/g,"");
  if(!/^[A-Za-z0-9_+/-]+={0,2}$/.test(compact))throw new LicenseError("ملف الترخيص غير مدعوم");
  return Buffer.from(compact,"base64url").toString("utf8");
}
const fail=(error:string,status=400)=>Response.json({error},{status});
async function remote(cfg:Config,path:string,body:Data){
  const response=await fetch(cfg.origin+path,{method:"POST",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(path==="/v7/device/mirror-backups"?120000:12000),
    headers:{"content-type":"application/json"},body:JSON.stringify({...body,platform,deviceKey:cfg.deviceKey})});
  if(!response.ok)return {status:response.status,result:{} as Data};
  return {status:response.status,result:await response.json() as Data};
}
function hasAccounts(db:SqliteDatabase){return !!db.native.prepare("SELECT 1 FROM users LIMIT 1").get()}
function consentScope({db,actorId}:LoginContext):ConsentScope{
  return {profile:activeProfileId(),prior:JSON.stringify(mirrorBinding(db)),actorId,proof:localOwnerProof(db,actorId),hasUsers:hasAccounts(db)};
}
function unchanged(scope:ConsentScope|undefined,context?:LoginContext){
  return !scope||!!context&&context.db.native.open&&JSON.stringify(consentScope(context))===JSON.stringify(scope);
}
function localPreference(){
  const previous=loginPreference();
  rememberLogin("local",previous?.mode==="local"?previous.username:"");
}
export async function deviceInfo(db:SqliteDatabase,manager:boolean){
  const config=serviceConfig(),binding=mirrorBinding(db),hasUsers=hasAccounts(db);
  const hasLicense=!!await readInstalledLicense(),saved=loginPreference();
  const ownerLogin=!!binding&&(!hasUsers||mirrorOwnerAllowed(db,binding));
  const preferred=saved?.mode==="mirror"&&!ownerLogin?"local":saved?.mode??(ownerLogin?"mirror":undefined);
  return {online:!!config,mirrorHeld:mirrorBackupHeld(db),manager,setup:manager&&!hasLicense&&!hasUsers,hasUsers,hasLicense,ownerLogin,
    isFresh:isFreshShop(),hasFreshShop:hasFreshShop(),linked:!!binding,
    ...(preferred?{preferred,username:saved?.mode===preferred?saved.username:""}:{}),
    ...(manager&&binding?{shopName:binding.shopName,pending:remaining(db)}:{})};
}
export async function enroll(cfg:Config,body:Data,manager:boolean,required?:Binding,context?:LoginContext){
  if(typeof body.username!=="string"||!body.username.trim()||typeof body.password!=="string"||!body.password)return fail("credentials");
  const scope=context?consentScope(context):undefined,username=body.username.trim();
  const deviceId=await getDeviceId(),deviceName=(hostname()+" · Windows "+release()).slice(0,180);
  const {status,result}=await remote(cfg,"/v7/device/login",{username,password:body.password,deviceId,deviceName,
    onlineIssuer:ONLINE_WINDOWS_ISSUER,desktop:1,localOnlyVersion:1,version:process.env.ALKARNA_BUILD_NUMBER??"v7"});
  if(status===202&&result?.status==="pending")return Response.json({status:"pending",deviceId},{status:202});
  if(status===429)return fail("limited",429);
  if(status===409||status===426)return fail("desktop_required",status);
  if(status!==200||result?.status!=="approved")return fail(status===403?"denied":status===401?"credentials":"unavailable",status===403?403:status===401?401:503);
  if(required&&(result.mode!=="cloud"||required.deviceId!==deviceId||required.keyHash!==cfg.keyHash||required.origin!==cfg.origin||required.shopId!==result.shopId))return fail("denied",403);
  if(activatingLocal||!unchanged(scope,context))return fail("retry",409);
  if(typeof result.shopId!=="string"||!result.shopId||typeof result.shopName!=="string")return fail("unavailable",502);
  if(result.mode==="cloud"&&typeof result.ticket==="string"&&result.ticket){
    const response=await startCloud(cfg.origin,result.ticket,username,"perfume",result.shopId,result.shopName);
    if(response.status===200)rememberLogin("cloud",username);
    return response;
  }
  // Activation-only accounts never grant an accounting session or create a reporting binding.
  // The user must authenticate with the original local credentials (if required).
  if(result.mode==="local"){
    if(result.managerEnabled!==false||"ticket" in result||!context||required)return fail("denied",403);
    if(mirrorBinding(context.db))return fail("linked",409);
    if(activatingLocal||confirmingMirror||syncing||!unchanged(scope,context))return fail("retry",409);
    activatingLocal=true;
    try{
      let installed=await getLicenseStatus();
      if(installed.valid){
        if(installed.license.deviceId!==deviceId||
          installed.license.onlineIssuer===ONLINE_WINDOWS_ISSUER&&installed.license.storeId!==result.shopId)
          return fail("linked",409);
      }else{
        if(typeof result.licenseText!=="string"||!result.licenseText)return fail("license",402);
        try{
          const content=signedText(result.licenseText),doc=parseLicenseFile(content);
          if(doc.payload?.storeId!==result.shopId||!unchanged(scope,context)||mirrorBinding(context.db))return fail("linked",409);
          if(doc.keyId===ONLINE_WINDOWS_ISSUER)await installOnlineLicense(content,result.shopId);
          else if(doc.keyId===LICENSE_KEY_ID||doc.keyId===LICENSE_V2_KEY_ID)await installLicense(content);
          else return fail("license",402);
          installed=await getLicenseStatus();
        }catch{return fail("license",402)}
        if(!installed.valid||installed.license.deviceId!==deviceId||installed.license.storeId!==result.shopId)return fail("license",402);
      }
      if(!unchanged(scope,context)||mirrorBinding(context.db))return fail("retry",409);
      localPreference();
      return Response.json({status:"local"});
    }finally{activatingLocal=false}
  }
  if(result.mode!=="mirror")return fail("unavailable",502);
  const now=Date.now();
  const item:Approval={deviceId,username,shopId:result.shopId,shopName:result.shopName,expires:now+120000,keyHash:cfg.keyHash,scope,
    licenseText:typeof result.licenseText==="string"?result.licenseText:undefined};
  const current=context?mirrorBinding(context.db):null;
  if(current&&context){
    if(!sameDevice(current,item,cfg))return fail("linked",409);
    // Existing consent covers this exact destination. Never re-enqueue history or
    // turn a read-only reporting link into a login for a different local owner.
    if(!scope?.hasUsers||mirrorOwnerAllowed(context.db,current))
      return finishMirror(cfg,context.db,item,"existing",false,context);
  }
  if(!manager||scope?.hasUsers&&!scope.proof)return fail("owner",403);
  for(const [id,pending] of waiting)if(pending.expires<=now)waiting.delete(id);
  if(waiting.size>=32)return fail("retry",429);
  const token=randomUUID();
  waiting.set(token,item);
  return Response.json({status:"confirm",shopName:item.shopName,shopId:item.shopId,token,linked:!!current,
    hasUsers:scope?.hasUsers??false,hasFreshShop:hasFreshShop(),isFresh:isFreshShop()});
}
function sameDevice(current:Binding,item:Approval,cfg:Config){
  return current.shopId===item.shopId&&current.keyHash===cfg.keyHash&&current.deviceId===item.deviceId&&current.origin===cfg.origin;
}
let confirmingMirror=false;
type Source="fresh"|"existing";
export async function confirmMirror(cfg:Config,db:SqliteDatabase,token:string,source:Source="existing",allowOwnerLogin=false,context?:LoginContext){
  const item=waiting.get(token);
  waiting.delete(token);
  if(!item||item.expires<=Date.now()||item.keyHash!==cfg.keyHash||item.deviceId!==await getDeviceId()||
    !unchanged(item.scope,context)||context&&context.db!==db)return fail("retry",409);
  if(source!=="existing"&&source!=="fresh")return fail("invalid");
  return finishMirror(cfg,db,item,source,allowOwnerLogin,context);
}
async function finishMirror(cfg:Config,db:SqliteDatabase,item:Approval,source:Source,allowOwnerLogin:boolean,context?:LoginContext){
  if(confirmingMirror||activatingLocal)return fail("retry",409);
  confirmingMirror=true;
  try{
    if(!unchanged(item.scope,context))return fail("retry",409);
    const current=mirrorBinding(db);
    if(current&&!sameDevice(current,item,cfg))return fail("linked",409);
    if(source==="fresh"&&(current||hasFreshShop()||syncing||!context))return fail("linked",409);
    if(current&&hasAccounts(db)&&!mirrorOwnerAllowed(db,current)&&!allowOwnerLogin)return fail("owner",403);
    let status=await getLicenseStatus();
    if(!status.valid){
      if(!item.licenseText)return fail("license",402);
      try{
        const content=signedText(item.licenseText),doc=parseLicenseFile(content);
        // Previously installed manual licenses retain their independent store ID.
        if(current&&current.storeId!==doc.payload?.storeId)return fail("linked",409);
        if(doc.keyId===ONLINE_WINDOWS_ISSUER)await installOnlineLicense(content,item.shopId);
        else if(doc.keyId===LICENSE_KEY_ID||doc.keyId===LICENSE_V2_KEY_ID)await installLicense(content);
        else return fail("license",402);
        status=await getLicenseStatus();
      }catch{return fail("license",402)}
    }
    if(!status.valid)return fail("license",402);
    if(status.license.deviceId!==item.deviceId||current&&current.storeId!==status.license.storeId)return fail("linked",409);
    if(status.license.onlineIssuer===ONLINE_WINDOWS_ISSUER&&status.license.storeId!==item.shopId)return fail("linked",409);
    if(!unchanged(item.scope,context))return fail("retry",409);
    const binding:LinkedShop=current?{...current}:{deviceId:item.deviceId,storeId:status.license.storeId,shopId:item.shopId,
      shopName:item.shopName,origin:cfg.origin,keyHash:cfg.keyHash,loginId:randomUUID()};
    if(!binding.loginId)binding.loginId=randomUUID();
    if(source==="existing"&&allowOwnerLogin&&hasAccounts(db)){
      if(!context?.actorId||!item.scope?.proof||!unchanged(item.scope,context))return fail("owner",403);
      binding.loginUserId=context.actorId;
      binding.loginId=randomUUID();
      binding.ownerGrant=localOwnerGrant(item.scope.proof,binding);
    }
    if(source==="fresh"){
      await switchToFreshShop(item.shopId,target=>linkMirror(target,binding));
      db=activeDatabase();
    }else if(!current){
      await linkMirror(db,binding);
    }else if(binding.loginId!==(current as LinkedShop).loginId){
      // Grant access to the authenticated local manager only, without replacing
      // an existing mirror or replaying its outbox.
      if(syncing)return fail("retry",409);
      await db.transaction(async()=>{
        if(!unchanged(item.scope,context)||hasAccounts(db)&&!mirrorOwnerAllowed(db,binding))throw Error("Binding changed");
        db.native.prepare("UPDATE v7_binding SET binding=? WHERE id=1").run(JSON.stringify(binding));
      });
    }
    const linked=mirrorBinding(db);
    if(!linked||!sameDevice(linked,item,cfg))return fail("linked",409);
    if(hasAccounts(db)&&!mirrorOwnerAllowed(db,linked)){
      localPreference();
      return Response.json({status:"mirror"});
    }
    const headers=context?{"Set-Cookie":context.sessionCookie(db,linked)}:undefined;
    rememberLogin("mirror",item.username);
    return Response.json({status:"mirror"},{headers});
  }finally{confirmingMirror=false}
}
export async function switchProfile(db:SqliteDatabase,action:"original"|"resume"){
  if(activatingLocal||syncing||confirmingMirror||mirrorBinding(db))return fail("retry",409);
  try{
    if(action==="original")await returnToOriginalShop();else await resumeFreshShop();
    waiting.clear();
    rememberLogin("local","");
    return Response.json({status:"switched"});
  }catch{return fail("retry",409)}
}
let syncing=false;
async function upload(cfg:Config,db:SqliteDatabase,binding:Binding){
  const status=await getLicenseStatus();
  if(!status.valid||binding.deviceId!==status.license.deviceId||binding.storeId!==status.license.storeId||
    binding.origin!==cfg.origin||binding.keyHash!==cfg.keyHash)return fail("linked",409);
  const backup=await pumpMirrorBackup(db,binding,body=>remote(cfg,"/v7/device/mirror-backups",body));
  if(backup.restored)return Response.json({mirrorRestored:true,pending:remaining(db)});
  if(!remaining(db))return Response.json({pending:0,mirrorRestore:!!backup.pending});
  const pending=await deliverBatch(db,binding,async events=>{
    const {status,result}=await remote(cfg,"/v7/sync",{shopId:binding.shopId,deviceId:binding.deviceId,...backup.identity,events});
    if(status!==200||!Array.isArray(result.accepted))throw Error("Sync rejected");
    return result.accepted;
  });
  return Response.json({pending,mirrorRestore:backup.pending});
}
export async function pumpMirror(cfg:Config,db:SqliteDatabase){
  if(mirrorBackupHeld(db))return resumeHeldMirror(cfg,db);
  const binding=mirrorBinding(db);
  if(!binding)return Response.json({disconnected:true});
  if(syncing)return Response.json({busy:true},{status:202});
  syncing=true;
  try{return await upload(cfg,db,binding)}catch{if(mirrorBackupHeld(db))return Response.json({mirrorHeld:true,error:"retry"},{status:503});return fail("unavailable",503)}finally{syncing=false}
}
export async function unlink(db:SqliteDatabase){
  if(activatingLocal||confirmingMirror||syncing||mirrorBackupHeld(db))return fail("retry",409);
  await db.transaction(async()=>disconnectMirror(db));
  waiting.clear();
  localPreference();
  return Response.json({status:"disconnected"});
}

export async function ownerMirrorBackup(cfg:Config,db:SqliteDatabase,body:Data){
  const binding=mirrorBinding(db);
  if(!binding||binding.origin!==cfg.origin||binding.keyHash!==cfg.keyHash)return fail("denied",403);
  if(syncing||confirmingMirror||activatingLocal)return Response.json({busy:true},{status:202});
  const license=await getLicenseStatus();
  if(!license.valid||binding.deviceId!==license.license.deviceId||binding.storeId!==license.license.storeId)return fail("license",402);
  syncing=true;
  try{return Response.json(await mirrorBackupOwnerAction(db,binding,x=>remote(cfg,"/v7/device/mirror-backups",x),body),{headers:{"cache-control":"no-store"}})}
  catch{return Response.json({error:"retry",mirrorHeld:mirrorBackupHeld(db)},{status:409})}
  finally{syncing=false}
}

// Resume only a locally persisted, already-confirmed restore. This is safe
// before password login: ordinary login itself writes an audit row which a
// frozen database rejects. Never enroll or initiate new snapshots from here.
export async function resumeHeldMirror(cfg:Config,db:SqliteDatabase){
  if(!mirrorBackupHeld(db))return Response.json({mirrorHeld:false});
  const binding=mirrorBinding(db);
  if(!binding||binding.origin!==cfg.origin||binding.keyHash!==cfg.keyHash||binding.deviceId!==await getDeviceId())return Response.json({error:"denied",mirrorHeld:true},{status:403});
  if(syncing||confirmingMirror||activatingLocal)return Response.json({busy:true,mirrorHeld:true},{status:202});
  syncing=true;
  try{
    if(!mirrorBackupHeld(db))return Response.json({mirrorHeld:false});
    const result=await pumpMirrorBackup(db,binding,body=>remote(cfg,"/v7/device/mirror-backups",body));
    return Response.json({mirrorHeld:mirrorBackupHeld(db),mirrorRestored:result.restored===true},{headers:{"cache-control":"no-store"}});
  }catch{return Response.json({mirrorHeld:true,error:"retry"},{status:503})}
  finally{syncing=false}
}
