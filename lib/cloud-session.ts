import { randomBytes, createHash } from "node:crypto";
import { cloudCookie } from "./cloud-runtime.ts";
import { activeProfileId } from "./store-profile.ts";

export type CloudData=Record<string,unknown>;
export type Snapshot={shopId:string;shopName:string;revision:number;docs:CloudData[];products:CloudData[]}&CloudData;
type Operation={hash:string;wire:CloudData;result?:string};
export type CloudSession={
  origin:string; cookie:string; shopId:string; shopName:string; username:string; edition:string;
  full:boolean; backupAvailable?:boolean; run:string; profile:string; expires:number;
  state?:Snapshot; events:CloudData[]; tail:Promise<void>; requests:Map<string,Operation>;
};
const registry=globalThis as typeof globalThis & { __contaOnlineSessions?:Map<string,CloudSession> };
const sessions=registry.__contaOnlineSessions??=new Map<string,CloudSession>();
const run=()=>createHash("sha256").update(process.env.ALKARNA_DESKTOP_TOKEN??"").digest("hex");
const lifetime=12*60*60*1000;
export function cloudFailure(message:string,status:number){return Object.assign(new Error(message),{status})}
export function cloudError(error:unknown,writing=false){
  const status=(error as {status?:number})?.status;
  if(status===401||status===403)return Response.json({error:"انتهت جلسة المتجر. سجّل الدخول من جديد."},{status:401});
  if(status&&[400,404,409,413,422,429].includes(status)&&error instanceof Error)
    return Response.json({error:error.message},{status});
  return Response.json({error:writing?"تعذّر تأكيد العملية. تحقق من سجل المتجر قبل إعادة الحفظ.":"تعذّر الاتصال بالمتجر. تحقق من الإنترنت وأعد المحاولة."},{status:503});
}
export function activeCloud(token?:string){
  if(!token?.startsWith("cloud."))return;
  const item=sessions.get(token);
  if(!item||item.expires<=Date.now()||item.run!==run()||item.profile!==activeProfileId()){
    sessions.delete(token);return;
  }
  return item;
}
export async function cloudFetch(s:CloudSession,route:string,payload?:unknown){
  const response=await fetch(s.origin+"/v7/"+route,{
    method:payload===undefined?"GET":"POST",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(15000),
    headers:{"content-type":"application/json",cookie:s.cookie,origin:s.origin},
    ...(payload===undefined?{}:{body:JSON.stringify(payload)}),
  });
  if(response.status===401||response.status===403){s.expires=0;throw cloudFailure("انتهت الجلسة",401)}
  const data=await response.json();
  if(!response.ok)throw cloudFailure(typeof data?.error==="string"?data.error:"تعذّر إتمام الطلب",response.status);
  if(!data||typeof data!=="object")throw cloudFailure("استجابة غير صالحة",502);
  return data;
}
export async function startCloud(origin:string,ticket:string,username:string,edition:string,shopId:string,shopName:string){
  const localTest=!!process.env.NODE_TEST_CONTEXT&&/^http:\/\/127\.0\.0\.1:\d+$/.test(origin);
  if(!localTest&&(process.env.ALKARNA_DESKTOP!=="1"||!process.env.ALKARNA_DESKTOP_TOKEN||
     origin!=="https://www.alkarne.online"||origin!==process.env.ALKARNA_V7_ORIGIN))
    return Response.json({error:"unavailable"},{status:503});
  try{
    const reply=await fetch(origin+"/v7/pos/start",{method:"POST",cache:"no-store",redirect:"error",
      headers:{"content-type":"application/json",origin},body:JSON.stringify({ticket,desktop:1,edition}),signal:AbortSignal.timeout(15000)});
    if(!reply.ok)throw Error();
    const result=await reply.json();
    const cookie=(reply.headers.get("set-cookie")??"").split(";")[0];
    if(!result.ok||!(localTest?/^ct7_pos=[a-zA-Z0-9_-]{20,160}$/:/^__Host-ct7_pos=[a-zA-Z0-9_-]{20,160}$/).test(cookie)||!shopId)
      throw Error();
    const online:CloudSession={origin,cookie,shopId,shopName,username,edition,run:run(),profile:activeProfileId(),
      expires:Date.now()+lifetime,full:result.desktop===1,backupAvailable:result.desktop===1&&result.backupAvailable===true,tail:Promise.resolve(),events:[],requests:new Map()};
    // One desktop launch, one active shop. Neither the ticket nor the service cookie reaches the renderer.
    for(const [key,old] of sessions){sessions.delete(key);old.expires=0;void cloudFetch(old,"logout",{role:"pos"}).catch(()=>{})}
    const handle="cloud."+randomBytes(32).toString("base64url");
    sessions.set(handle,online);
    return Response.json({status:"cloud"},{headers:{"Cache-Control":"no-store","Set-Cookie":"conta_session="+handle+"; Path=/; HttpOnly; SameSite=Strict"}});
  }catch{return Response.json({error:"unavailable"},{status:503})}
}
export async function closeCloud(request:Request){
  const key=cloudCookie(request);
  if(!key)return;
  const s=sessions.get(key);sessions.delete(key);
  if(s){
    s.expires=0;
    try{await fetch(s.origin+"/v7/logout",{method:"POST",cache:"no-store",redirect:"error",
      headers:{"content-type":"application/json",cookie:s.cookie,origin:s.origin},
      signal:AbortSignal.timeout(3000),body:JSON.stringify({role:"pos"})})}catch{/* Local revocation is definitive even while offline. */}
  }
}
export function statePath(s:CloudSession,revision?:number){
  return revision===undefined?"pos/state":"pos/state?shop="+encodeURIComponent(s.shopId)+"&revision="+revision;
}
export async function latest(s:CloudSession,revision?:number){
  const data=await cloudFetch(s,statePath(s,revision));
  if(data.shopId!==s.shopId||!Number.isSafeInteger(data.revision)||data.revision<0||
      (data.unchanged?data.revision!==revision:!Array.isArray(data.products)||!Array.isArray(data.docs)))
    throw cloudFailure("تعذّر التحقق من المتجر",502);
  return data;
}
// Never combine a newer audit page with an older invoice or inventory version.
export async function snapshot(s:CloudSession):Promise<Snapshot>{
  let next=await latest(s,s.state?.revision);
  if(next.unchanged&&s.state)return s.state;
  const events=s.events.slice();
  for(let attempt=0;attempt<4;attempt++){
    for(;;){
      const after=Number(events.at(-1)?.seq??0);
      const batch=await cloudFetch(s,"pos/events?after="+after);
      if(batch.shopId!==s.shopId||!Array.isArray(batch.events)||(batch.more&&!batch.events.length))throw Error();
      for(const e of batch.events){
        if(!Number.isSafeInteger(e.seq)||e.seq<=Number(events.at(-1)?.seq??0))throw Error();
        events.push(e);
      }
      if(!batch.more)break;
    }
    const confirm=await latest(s,next.revision);
    if(confirm.unchanged){s.state=next;s.events=events;return next}
    next=confirm;
  }
  throw cloudFailure("تغيّرت بيانات المتجر. أعد التحديث.",409);
}
export async function serialized<T>(s:CloudSession,work:()=>Promise<T>){
  let done!:()=>void;
  const before=s.tail;s.tail=new Promise<void>(resolve=>{done=resolve});
  await before;
  try{
    if(s.expires<=Date.now()||s.run!==run()||s.profile!==activeProfileId())throw cloudFailure("انتهت الجلسة",401);
    return await work();
  }finally{done()}
}
