import { isCloudRequest, localOnly } from "../../../../../../../lib/cloud-runtime.ts";
import { requireValidLicense } from "../../../../../../../lib/license.ts";
import { requireCapability, validSameOrigin } from "../../../../../../../lib/auth.ts";
import { getDatabase } from "../../../../../../../lib/sqlite.ts";
import { advanceLegacyImportRun } from "../../../../../../../legacy/import-run.ts";
import { activityNotice, requestActivityActor } from "../../../../../../../lib/activity.ts";

export async function POST(request:Request,{params}:{params:Promise<{id:string}>}){
  if(isCloudRequest(request))return localOnly();
const licenseDenied=await requireValidLicense();if(licenseDenied)return licenseDenied;
 const denied=await requireCapability(request,"settings.legacy.import");if(denied)return denied;
 if(!validSameOrigin(request)){
  const url=new URL(request.url);
  console.warn(JSON.stringify({event:"legacy_import_origin_rejected",method:request.method,originPresent:request.headers.has("origin"),host:request.headers.get("host"),forwardedHost:request.headers.get("x-forwarded-host"),forwardedProto:request.headers.get("x-forwarded-proto"),pathname:url.pathname}));
  return Response.json({error:"طلب غير صالح"},{status:403});
 }
 try{const db=await getDatabase(),actor=await requestActivityActor(request);return Response.json(await advanceLegacyImportRun(db,(await params).id,async(result,phase,run)=>{await activityNotice(db,actor,`import.phase.${phase}`,"import",String(run.id),{id:run.id,phase,state:"pending"},{id:run.id,phase,state:"completed",processed:result.processed,created:result.created,existing:result.existing});}));}catch(error){const e=error as Error&{status?:number};return Response.json({error:e.message},{status:e.status??500});}
}
