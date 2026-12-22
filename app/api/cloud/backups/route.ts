import {validSameOrigin} from "../../../../lib/auth.ts";
import {cloudCookie} from "../../../../lib/cloud-runtime.ts";
import {activeCloud,serialized} from "../../../../lib/cloud-session.ts";
export const runtime="nodejs";
const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"private, no-store"}});
const fail=(status:number)=>json({error:"backup_unavailable"},status);
const hex=(value:unknown)=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
const MAX=8192;
export async function POST(request:Request){
  // A local login can never enter this bridge. Browser state is not authority;
  // the V7 POS cookie, primary-device designation, shop and password are.
  const session=activeCloud(cloudCookie(request));
  if(!session||!session.full||session.backupAvailable!==true)return fail(403);
  if(!validSameOrigin(request)||request.headers.get("X-Cloud-Shop")!==session.shopId)return fail(403);
  if(!request.headers.get("content-type")?.startsWith("application/json")||Number(request.headers.get("content-length"))>MAX)return fail(400);
  let body;
  try{const text=await request.text();if(Buffer.byteLength(text)>MAX)return fail(413);body=JSON.parse(text)}catch{return fail(400)}
  const action=body?.action;
  if(!body||typeof body!=="object"||Array.isArray(body)||!["list","capture","prepare","confirm"].includes(action)||
    typeof body.password!=="string"||!body.password||body.password.length>512)return fail(400);
  const allowed=new Set(["action","password",...(action==="prepare"?["backupId"]:action==="confirm"?["token","confirmation"]:[])]);
  if(Object.keys(body).some(key=>!allowed.has(key))||action==="prepare"&&!hex(body.backupId)||
      action==="confirm"&&(!hex(body.token)||typeof body.confirmation!=="string"||!/^RESTORE:[a-f0-9]{64}$/.test(body.confirmation)))return fail(400);
  try{return await serialized(session,async()=>{
    const response=await fetch(session.origin+"/v7/pos/backups",{method:"POST",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(120000),
      headers:{"content-type":"application/json",cookie:session.cookie,origin:session.origin},body:JSON.stringify({...body,shopId:session.shopId})});
    if(response.status===401)session.expires=0;
    if(!response.ok)return fail([400,401,403,404,409,413,422,429,501,503].includes(response.status)?response.status:503);
    const value=await response.json();
    if(!value||typeof value!=="object"||Array.isArray(value))return fail(503);
    if(action==="confirm"&&value.restored===true){session.state=undefined;session.events=[];session.requests.clear();}
    return json(value);
  })}catch{return fail(503)}
}
