import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { CAPABILITIES, validSameOrigin, type Principal } from "./auth.ts";
import { cloudCookie, withCloudScope } from "./cloud-runtime.ts";
import { activeCloud, cloudError, cloudFailure, cloudFetch, latest, serialized, snapshot, type CloudData, type CloudSession, type Snapshot } from "./cloud-session.ts";
import { ensureDatabaseSchema, SqliteDatabase } from "./sqlite.ts";
import { projectCloud } from "./cloud-projection.ts";
import { cloudCommand } from "./cloud-commands.ts";
import { assertInvoiceReview, consumeInvoiceReview, prepareInvoiceReview } from "./invoice-date-review.ts";

type Handler=(r:Request)=>Promise<Response>;
const denied=()=>Response.json({error:"انتهت جلسة المتجر. سجّل الدخول من جديد."},{status:401});
const conflict=()=>cloudFailure("تغيّرت بيانات المتجر على جهاز آخر. حدّث البيانات وراجع العملية قبل حفظها.",409);
const digest=(value:string)=>createHash("sha256").update(value).digest("hex");
const metadata=(s:CloudSession,revision:number)=>({shopName:s.shopName,shopId:s.shopId,revision,full:s.full,...(s.full&&s.backupAvailable===true?{backupAvailable:true}:{})});
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const reads=new Set(["/api/bootstrap","/api/reports","/api/owners","/api/activity","/api/history","/api/product-opening","/api/accounting-health","/api/invoice-date-alerts"]);
const legacyRights=new Set(["pos.view","pos.create","pos.edit","pos.delete","records.view","purchases.view","purchases.create","purchases.edit","purchases.delete",
  "products.view","products.create","customers.view","suppliers.view","warehouses.view","warehouses.inventory.view","banks.view","banks.movements.view","expenses.view",
  "expenses.create","expenses.edit","expenses.delete","reports.view","activity.view","activity.export","settings.view"]);

async function nativeRequest(s:CloudSession,request:Request,path:string,revision:number|undefined){
  const writing=request.method!=="GET";
  const body=writing?await request.text():undefined;
  const key=request.headers.get("Idempotency-Key")??(writing?randomUUID():undefined);
  const review=request.headers.get("X-Invoice-Date-Review")??undefined;
  const response=await cloudFetch(s,"pos/desktop",{path:path+new URL(request.url).search,method:request.method,body,key,revision,review});
  if(!Number.isInteger(response.status)||response.status<200||response.status>599||!Number.isSafeInteger(response.revision))throw Error();
  if(response.status===200&&path==="/api/bootstrap"){s.backupAvailable=response.backupAvailable===true;response.body.cloud=metadata(s,response.revision);}
  return json(response.body,response.status);
}

async function applyLegacy(s:CloudSession,request:Request,db:SqliteDatabase,state:Snapshot,revision:number|undefined){
  const key=request.headers.get("Idempotency-Key");
  if(!key||key.length>160)throw cloudFailure("مفتاح العملية مطلوب",400);
  const body=await request.json() as CloudData;
  if(!body||typeof body!=="object"||Array.isArray(body))throw cloudFailure("طلب غير صالح",400);
  const hash=digest(JSON.stringify(body));
  const prior=s.requests.get(key);
  if(prior?.hash!==undefined&&prior.hash!==hash)throw cloudFailure("رقم العملية مستخدم",409);
  if(prior?.result)return json({id:prior.result,replayed:true});
  let record=prior;
  if(!record){
    if(state.revision!==revision)throw conflict();
    if(request.headers.get("X-Invoice-Date-Review")==="prepare")
      return prepareInvoiceReview(db,request,body,key,hash);
    const review=consumeInvoiceReview(request,key,hash);
    if(typeof body.businessDate==="string" && /^(sale|purchase)\.(post|update)$/.test(String(body.type))){
      const found=body.documentId?state.docs.find(d=>d.entityId===body.documentId):undefined;
      const before=found?String(found.day):null;
      if(body.businessDate!==before)assertInvoiceReview(review,body.businessDate,before,new Date(),typeof state.dayCutoff==="string"?state.dayCutoff:"00:00");
    }
    const wire=cloudCommand(body,state,s.events,key);
    record={hash,wire};
    if(s.requests.size>=256)for(const [id,item] of s.requests)if(item.result){s.requests.delete(id);break}
    if(s.requests.size>=256)throw cloudFailure("أعد تسجيل الدخول بعد مراجعة العمليات المعلّقة.",409);
    s.requests.set(key,record);
  }
  // Replaying the same key after a lost acknowledgement must use the exact same wire bytes.
  try{
    const reply=await cloudFetch(s,"pos/command",record.wire);
    if(typeof reply.entityId!=="string"||!reply.entityId)throw Error();
    record.result=reply.entityId;
    return json({id:reply.entityId,replayed:!!reply.replayed});
  }catch(e){
    const status=Number((e as {status?:number}).status);
    if(status>=400&&status<500)s.requests.delete(key);
    throw e;
  }
}

export async function cloudRoute(request:Request,local:Handler):Promise<Response>{
  const s=activeCloud(cloudCookie(request));
  if(!s)return denied();
  const path=new URL(request.url).pathname.replace(/\/$/,"");
  const write=request.method!=="GET";
  if(write&&!validSameOrigin(request))return json({error:"طلب غير صالح"},403);
  const requestedShop=request.headers.get("X-Cloud-Shop");
  if((write||requestedShop!==null)&&requestedShop!==s.shopId)return json({error:"تغيّر المتجر. أعد فتح الصفحة."},409);
  const raw=request.headers.get("X-Cloud-Revision");
  const revision=raw!==null&&/^\d+$/.test(raw)?Number(raw):undefined;
  if(write&&!Number.isSafeInteger(revision))return json({error:"حدّث المتجر قبل الحفظ."},409);
  if(write&&(Number(request.headers.get("content-length"))>2*1024*1024||!request.headers.get("content-type")?.startsWith("application/json")))return json({error:"طلب غير صالح"},400);
  if(path==="/api/license/status"&&!write)return json({valid:true,cloud:true});
  try{
    return await serialized(s,async()=>{
      if(s.full)return nativeRequest(s,request,path,revision);
      if(path==="/api/cloud/changes")return json({revision:(await latest(s,revision)).revision});
      if(write?path!=="/api/command":!reads.has(path))
        throw cloudFailure("هذه العملية تتطلب خادم المتجر الكامل.",409);
      const state=await snapshot(s);
      // Nothing from an online request may be read from, or written to, the device file.
      const native=new Database(":memory:");
      try{
        ensureDatabaseSchema(native);
        const db=new SqliteDatabase(native);
        const principal:Principal={principalType:"user",name:s.username,userId:"cloud",username:s.username,permissions:CAPABILITIES.filter(cap=>legacyRights.has(cap))};
        return await withCloudScope({db,principal},async()=>{
          await projectCloud(db,state,s.events);
          if(write)return applyLegacy(s,request,db,state,revision);
          const response=await local(request);
          if(!response.ok||path!=="/api/bootstrap")return response;
          const data=await response.json();
          data.cloud=metadata(s,state.revision);
          data.branding={...data.branding,storeName:s.shopName};
          const costs=new Map(state.products.map(p=>[p.id,p.cost]));
          for(const product of data.products)if(costs.has(product.id))product.lastPurchaseCost=costs.get(product.id);
          return json(data);
        });
      }finally{native.close()}
    });
  }catch(error){return cloudError(error,write)}
}
