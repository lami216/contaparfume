import { isCloudRequest, localOnly } from "../../../../lib/cloud-runtime.ts";
import { requireValidLicense } from "../../../../lib/license.ts";
import { createNativeBackup, parseAndValidateBackup, restoreNativeBackup, stringifyBackup } from "../../../../lib/backup.ts";
import { requireCapability, SESSION_COOKIE, sessionCookieOptions, validSameOrigin } from "../../../../lib/auth.ts";
import { getDatabase } from "../../../../lib/sqlite.ts";
import { activityNotice, requestActivityActor } from "../../../../lib/activity.ts";
export const runtime = "nodejs";
export async function POST(request: Request) {
  if(isCloudRequest(request))return localOnly();

 const licenseDenied=await requireValidLicense();if(licenseDenied)return licenseDenied;
 const denied=await requireCapability(request,"settings.backup.manage");if(denied)return denied;
 if(!validSameOrigin(request))return Response.json({error:"طلب غير صالح"},{status:403});
 try{
  const backup=parseAndValidateBackup(await request.text()),db=await getDatabase(),recovery=await createNativeBackup(db);
  await db.collection("restoreSnapshots").insertOne({id:crypto.randomUUID(),createdAt:new Date(),expiresAt:new Date(Date.now()+7*86400000),backup:stringifyBackup(recovery)});
  const actor=await requestActivityActor(request);
  await db.transaction(async session=>{await restoreNativeBackup(db,backup,session);await activityNotice(db,actor,"backup.restore","backup",backup.createdAt,{createdAt:recovery.createdAt,appVersion:recovery.appVersion,recordCount:Object.values(recovery.counts).reduce((sum,value)=>sum+value,0)},{createdAt:backup.createdAt,format:backup.format,schemaVersion:backup.schemaVersion,appVersion:backup.appVersion,recordCount:Object.values(backup.counts).reduce((sum,value)=>sum+value,0)},backup.createdAt);});
  const clear=`${SESSION_COOKIE}=; ${sessionCookieOptions}; Max-Age=0`;
  return Response.json({restored:true,recoveryCreatedAt:recovery.createdAt,sessionReset:true},{headers:{"Set-Cookie":clear}});
 }catch(e){return Response.json({error:e instanceof Error?e.message:"تعذرت الاستعادة"},{status:400})}
}
