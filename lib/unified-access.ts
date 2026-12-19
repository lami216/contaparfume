import { createHash,createHmac,randomUUID } from "node:crypto";
import { hostname, release } from "node:os";
import type { SqliteDatabase } from "./sqlite.ts";
import { getDeviceId, getLicenseStatus, installLicense, installOnlineLicense, LicenseError, MAX_LICENSE_BYTES, parseLicenseFile, readInstalledLicense } from "./license.ts";
import { LICENSE_KEY_ID, LICENSE_V2_KEY_ID, ONLINE_WINDOWS_ISSUER } from "./license-public-key.ts";
import { deliverBatch,disconnectMirror,linkMirror,mirrorBinding,remaining,type Binding } from "./mirror-outbox.ts";

const platform="perfume";
type Data=Record<string,unknown>;
type Approval={shopId:string;shopName:string;licenseText?:string;expires:number;keyHash:string;deviceId:string};
const waiting=new Map<string,Approval>();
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
  const response=await fetch(cfg.origin+path,{method:"POST",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(12000),
    headers:{"content-type":"application/json"},body:JSON.stringify({...body,platform,deviceKey:cfg.deviceKey})});
  if(!response.ok)return {status:response.status,result:{} as Data};
  return {status:response.status,result:await response.json() as Data};
}
export async function deviceInfo(db:SqliteDatabase,manager:boolean){
  const config=serviceConfig();
  const binding=manager?mirrorBinding(db):null;
  return {online:!!config,manager,setup:manager&&!await readInstalledLicense()&&!await db.collection("users").countDocuments(),
    ...(manager&&binding?{shopName:binding.shopName,pending:remaining(db)}:{})};
}
export async function enroll(cfg:Config,body:Data,manager:boolean){
  if(typeof body.username!=="string"||!body.username.trim()||typeof body.password!=="string"||!body.password)return fail("credentials");
  const deviceId=await getDeviceId(),deviceName=(hostname()+" · Windows "+release()).slice(0,180);
  const {status,result}=await remote(cfg,"/v7/device/login",{username:body.username.trim(),password:body.password,deviceId,deviceName,
    onlineIssuer:ONLINE_WINDOWS_ISSUER,version:process.env.ALKARNA_BUILD_NUMBER??"v7"});
  if(status===202&&result?.status==="pending")return Response.json({status:"pending",deviceId},{status:202});
  if(status===429)return fail("limited",429);
  if(status!==200||result?.status!=="approved")return fail(status===403?"denied":status===401?"credentials":"unavailable",status===403?403:401);
  if(result.mode==="cloud"&&typeof result.ticket==="string"&&result.ticket)
    return Response.json({status:"cloud",url:cfg.origin+"/v7/pos#ticket="+encodeURIComponent(result.ticket)});
  if(result.mode!=="mirror"||typeof result.shopId!=="string"||!result.shopId||typeof result.shopName!=="string")return fail("unavailable",502);
  if(!manager)return fail("owner",403);
  const now=Date.now(),token=randomUUID();
  for(const [id,item] of waiting)if(item.expires<=now)waiting.delete(id);
  if(waiting.size>=32)return fail("retry",429);
  waiting.set(token,{deviceId,shopId:result.shopId,shopName:result.shopName,expires:now+120000,keyHash:cfg.keyHash,
    licenseText:typeof result.licenseText==="string"?result.licenseText:undefined});
  return Response.json({status:"confirm",shopName:result.shopName,shopId:result.shopId,token});
}
export async function confirmMirror(cfg:Config,db:SqliteDatabase,token:string){
  const item=waiting.get(token);
  waiting.delete(token);
  if(!item||item.expires<=Date.now()||item.keyHash!==cfg.keyHash||item.deviceId!==await getDeviceId())return fail("retry",409);
  const current=mirrorBinding(db);
  if(current&&(current.shopId!==item.shopId||current.keyHash!==cfg.keyHash))return fail("linked",409);
  let status=await getLicenseStatus();
  if(!status.valid){
    if(!item.licenseText)return fail("license",402);
    try{
      const content=signedText(item.licenseText),doc=parseLicenseFile(content);
      // Older approvals can already contain an uploaded manual file. Keep its
      // original verification path and never try a second key if a check fails.
      if(current&&current.storeId!==doc.payload?.storeId)return fail("linked",409);
      if(doc.keyId===ONLINE_WINDOWS_ISSUER)await installOnlineLicense(content,item.shopId);
      else if(doc.keyId===LICENSE_KEY_ID||doc.keyId===LICENSE_V2_KEY_ID)await installLicense(content);
      else return fail("license",402);
      status=await getLicenseStatus();
    }catch{return fail("license",402)}
  }
  if(!status.valid)return fail("license",402);
  if(status.license.onlineIssuer===ONLINE_WINDOWS_ISSUER&&status.license.storeId!==item.shopId) return fail("linked",409);
  await linkMirror(db,{deviceId:item.deviceId,storeId:status.license.storeId,shopId:item.shopId,shopName:item.shopName,
    origin:cfg.origin,keyHash:cfg.keyHash});
  return Response.json({status:"mirror"});
}
let syncing=false;
async function upload(cfg:Config,db:SqliteDatabase,binding:Binding){
  const status=await getLicenseStatus();
  if(!status.valid||binding.deviceId!==status.license.deviceId||binding.storeId!==status.license.storeId||
    binding.origin!==cfg.origin||binding.keyHash!==cfg.keyHash)return fail("linked",409);
  if(!remaining(db))return Response.json({pending:0});
  const pending=await deliverBatch(db,binding,async events=>{
    const {status,result}=await remote(cfg,"/v7/sync",{shopId:binding.shopId,deviceId:binding.deviceId,events});
    if(status!==200||!Array.isArray(result.accepted))throw Error("Sync rejected");
    return result.accepted;
  });
  return Response.json({pending});
}
export async function pumpMirror(cfg:Config,db:SqliteDatabase){
  const binding=mirrorBinding(db);
  if(!binding)return Response.json({disconnected:true});
  if(syncing)return Response.json({busy:true},{status:202});
  syncing=true;
  try{return await upload(cfg,db,binding)}finally{syncing=false}
}
export async function unlink(db:SqliteDatabase){
  if(syncing)return fail("retry",409);
  await db.transaction(async()=>disconnectMirror(db));
  return Response.json({status:"disconnected"});
}
