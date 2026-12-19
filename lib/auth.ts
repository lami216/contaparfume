import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getDatabase, type SqliteDatabase } from "./sqlite.ts";
import { activeProfileId } from "./store-profile.ts";
import { cloudScope, cloudCookie } from "./cloud-runtime.ts";
import { mirrorBinding, type Binding } from "./mirror-outbox.ts";
import { mirrorLoginUserId, type LinkedShop } from "./login-preference.ts";
import { expandPermissionDependencies } from "./permission-dependencies.ts";
export { hashPassword, verifyPasswordHash } from "./password.ts";

export const SESSION_COOKIE = "conta_session";
const MAX_AGE = 60 * 60 * 12;
export const CAPABILITIES = [
  "activity.view","activity.export",
  "owners.view","owners.manage","owners.draw",
  "employees.view","employees.manage","employees.pay","party.opening.manage",
  "pos.view","pos.create","pos.edit","pos.delete","purchases.view","purchases.create","purchases.edit","purchases.delete","records.view",
  "products.view","products.create","products.edit","products.delete","customers.view","customers.create","customers.edit","customers.delete","customers.collect","customers.collect.edit","customers.collect.delete","suppliers.view","suppliers.create","suppliers.edit","suppliers.delete","suppliers.pay","suppliers.pay.edit","suppliers.pay.delete",
  "warehouses.view","warehouses.create","warehouses.edit","warehouses.delete","warehouses.inventory.view","warehouses.transfer","warehouses.transfer.edit","warehouses.transfer.delete","warehouses.adjust","warehouses.adjust.edit","warehouses.adjust.delete","banks.view","banks.create","banks.edit","banks.delete","banks.movements.view","banks.transfer","banks.transfer.edit","banks.transfer.delete","banks.deposit_withdraw","banks.deposit_withdraw.edit","banks.deposit_withdraw.delete","banks.balance_correct","banks.balance_correct.edit","banks.balance_correct.delete",
  "expenses.view","expenses.create","expenses.edit","expenses.delete","reports.view","perfume.divisions.view","perfume.divisions.manage","settings.view","settings.branding.manage","settings.backup.manage","settings.legacy.import","settings.users.manage",
] as const;
export type Capability = typeof CAPABILITIES[number];
export type Principal = { principalType:"local"; name:string; permissions:Capability[] } | { principalType:"owner"; name:string; permissions:Capability[] } | { principalType:"user"; userId:string; name:string; username:string; permissions:Capability[] };
type SessionPayload = { mirrorScope?:string; profile?:string; exp:number; principalType:"owner"|"user"; userId?:string; desktopRun?:string };
let cachedSecret:string|undefined;
function secret(){if(cachedSecret)return cachedSecret;const file=join(process.env.ALKARNA_USER_DATA??join(process.cwd(),".dev-data"),"config","session-secret");try{cachedSecret=readFileSync(file,"utf8").trim()}catch{mkdirSync(dirname(file),{recursive:true});cachedSecret=randomBytes(48).toString("base64url");writeFileSync(file,cachedSecret,{mode:0o600})}return cachedSecret}
function digest(value:string){return createHmac("sha256",secret()).update(value).digest("base64url")}
function desktopSessionBinding() {
 const token=process.env.ALKARNA_DESKTOP_TOKEN;
 // Never put the desktop API token itself in a readable cookie payload.
 return process.env.ALKARNA_DESKTOP==="1"&&token?digest(`desktop-session:${token}`):undefined;
}
export function createSession(principal:{principalType:"owner"|"user";userId?:string;mirrorScope?:string}={principalType:"owner"},now=Date.now()) {
 const desktopRun=desktopSessionBinding();
 const payload=Buffer.from(JSON.stringify({...principal,profile:activeProfileId(),exp:Math.floor(now/1000)+MAX_AGE,...(desktopRun?{desktopRun}:{})})).toString("base64url");
 return `${payload}.${digest(payload)}`;
}
function parseSession(token?:string|null,now=Date.now()):SessionPayload|null {
 if(!token)return null;
 const [payload,signature,extra]=token.split(".");
 if(!payload||!signature||extra)return null;
 const expected=Buffer.from(digest(payload)),actual=Buffer.from(signature);
 if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return null;
 try {
  const value=JSON.parse(Buffer.from(payload,"base64url").toString()) as Partial<SessionPayload>;
  if((value.profile??"")!==activeProfileId())return null;
  if(typeof value.exp!=="number"||!Number.isFinite(value.exp))return null;
  if(value.desktopRun!==undefined) {
   // The desktop launcher supplies a fresh random token and clears the login
   // cookie on every launch. A session lasts for that launch, including idle time.
   const currentRun=desktopSessionBinding();
   if(typeof value.desktopRun!=="string"||!currentRun||value.desktopRun!==currentRun)return null;
  } else if(value.exp<=Math.floor(now/1000))return null;
  return {...(value.mirrorScope?{mirrorScope:value.mirrorScope}:{}),exp:value.exp,principalType:value.principalType==="user"?"user":"owner",userId:value.userId,...(value.desktopRun?{desktopRun:value.desktopRun}:{})};
 } catch {return null}
}
export function verifySession(token?:string|null,now=Date.now()){return parseSession(token,now)!==null}
function tokenFromRequest(request:Request){const cookie=request.headers.get("cookie")??"";return cookie.split(";").map(v=>v.trim()).find(v=>v.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length+1)}
export function sessionFromRequest(request:Request){return parseSession(tokenFromRequest(request))}

function shopScope(binding:LinkedShop) {
  return digest(JSON.stringify(["mirror",activeProfileId(),binding.loginId,binding.shopId,binding.storeId,
    binding.deviceId,binding.keyHash,binding.origin,binding.ownerGrant]));
}
export function createMirrorSession(db:SqliteDatabase,binding:Binding){
  const live=mirrorBinding(db) as LinkedShop|null;
  if(!live || !live.loginId || shopScope(live)!==shopScope(binding))throw Error("تعذّر تأكيد الربط");
  const id=mirrorLoginUserId(db,live);
  if(!id&&db.native.prepare("SELECT 1 FROM users LIMIT 1").get())throw Error("ادخل بحساب المالك المحلي");
  return createSession({principalType:id&&id!=="owner"?"user":"owner",userId:id??undefined,mirrorScope:shopScope(live)});
}
export async function getPrincipalFromRequest(request:Request):Promise<Principal|null>{
 const scope=cloudScope();
 if(scope)return scope.principal;
 if(cloudCookie(request))return null;
 const db=getDatabase(),users=db.collection("users"),session=sessionFromRequest(request);
 if(session?.mirrorScope){
   const linked=mirrorBinding(db) as LinkedShop|null;
   if(!linked?.loginId||session.mirrorScope!==shopScope(linked))return null;
   const id=mirrorLoginUserId(db,linked);
   if(!id)return !session.userId && !await users.countDocuments()?{principalType:"local",name:linked.shopName,permissions:[...CAPABILITIES]}:null;
   if(id!==session.userId)return null;
 }
 if(!session){if(tokenFromRequest(request))return null;if(await users.countDocuments()===0)return {principalType:"local",name:"دخول مباشر",permissions:[...CAPABILITIES]};return null}if(session.principalType==="owner"){const owner=await users.findOne({id:"owner",isActive:true});return owner?{principalType:"owner",name:String(owner.name??owner.username),permissions:[...CAPABILITIES]}:null}if(!session.userId)return null;const user=await users.findOne({id:session.userId,isActive:true});if(!user)return null;const stored=(Array.isArray(user.permissions)?user.permissions:[]).filter((p):p is Capability=>CAPABILITIES.includes(p as Capability)),permissions=expandPermissionDependencies(stored).filter((p):p is Capability=>CAPABILITIES.includes(p as Capability));return {principalType:"user",userId:String(user.id),name:String(user.name),username:String(user.username),permissions}}
export function hasCapability(principal:Principal|null,capability:Capability){return principal?.principalType==="local"||principal?.principalType==="owner"||principal?.permissions.includes(capability)===true}
export async function requireCapability(request:Request,capability:Capability){const principal=await getPrincipalFromRequest(request);if(!principal)return Response.json({error:"غير مصرح أو انتهت صلاحية المستخدم"},{status:401});if(!hasCapability(principal,capability))return Response.json({error:"ليس لديك صلاحية تنفيذ هذه العملية"},{status:403});return null}
export function normalizeUsername(value:string){return value.trim().toLocaleLowerCase("en-US")}
export function validSameOrigin(request:Request){if(cloudScope())return request.headers.get("origin")==="https://desktop.invalid"&&request.headers.get("host")==="desktop.invalid";if(cloudScope())return request.headers.get("origin")==="https://desktop.invalid"&&request.headers.get("host")==="desktop.invalid";const origin=request.headers.get("origin"),host=request.headers.get("x-forwarded-host")??request.headers.get("host");if(!origin||!host)return false;try{const parsed=new URL(origin);if(process.env.ALKARNA_DESKTOP==="1")return parsed.protocol==="http:"&&parsed.hostname==="127.0.0.1"&&parsed.host===host;const proto=request.headers.get("x-forwarded-proto")??(process.env.NODE_ENV==="production"?"https":"http");return parsed.origin===`${proto}://${host}`}catch{return false}}
// Web sessions retain their signed expiry; desktop sessions are launch-bound.
// The browser cookie remains session-only and is removed by the desktop launcher.
export const sessionCookieOptions="Path=/; HttpOnly; SameSite=Strict";
