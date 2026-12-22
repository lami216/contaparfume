import { activeCloud } from "../../../lib/cloud-session.ts";
import { cloudCookie } from "../../../lib/cloud-runtime.ts";
import { localOwnerProof } from "../../../lib/login-preference.ts";
import type { SqliteDatabase } from "../../../lib/sqlite.ts";
import type { Binding } from "../../../lib/mirror-outbox.ts";
import { createMirrorSession,getPrincipalFromRequest,SESSION_COOKIE,sessionCookieOptions,validSameOrigin } from "../../../lib/auth.ts";
import { getDatabase } from "../../../lib/sqlite.ts";
import { confirmMirror, deviceInfo, enroll, pumpMirror, ownerMirrorBackup, resumeHeldMirror, serviceConfig, switchProfile, unlink } from "../../../lib/unified-access.ts";

export const runtime="nodejs";
const fail=(error:string,status:number)=>Response.json({error},{status});
export async function POST(request:Request){
  if(!validSameOrigin(request)||request.headers.get("content-type")!=="application/json")return fail("denied",403);
  if(Number(request.headers.get("content-length"))>8192)return fail("invalid",413);
  try{
    const raw=await request.text();
    if(Buffer.byteLength(raw)>8192)return fail("invalid",413);
    const body=JSON.parse(raw);
    const cloud=cloudCookie(request);
    if(cloud){
      if(body.action!=="info")return fail("denied",403);
      const live=activeCloud(cloud);
      if(live)return Response.json({status:"already_cloud",online:true,setup:false,manager:false,
        preferred:"cloud",username:live.username,hasUsers:false,hasLicense:false},{headers:{"cache-control":"no-store"}});
      // The remote session has expired or belonged to a different launch.
      // Clear the dead cookie on the login screen only, never retry the request
      // against the local profile by silently dropping cloud authentication.
      return Response.json(await deviceInfo(getDatabase(),false),{headers:{"cache-control":"no-store",
        "Set-Cookie":SESSION_COOKIE+"=; Max-Age=0; "+sessionCookieOptions}});
    }
    const db=getDatabase();
    const principal=await getPrincipalFromRequest(request);
    const actorId=principal?.principalType==="owner"?"owner":principal?.principalType==="user"?principal.userId:undefined;
    const manager=principal?.principalType==="local"||!!localOwnerProof(db,actorId);
    const context={db,actorId,sessionCookie:(store:SqliteDatabase,binding:Binding)=>
      SESSION_COOKIE+"="+createMirrorSession(store,binding)+"; "+sessionCookieOptions};
    if(body.action==="info")return Response.json(await deviceInfo(db,manager),{headers:{"cache-control":"no-store"}});
    if(body.action==="original"||body.action==="resume"){
      if(!manager)return fail("owner",403);
      const response=await switchProfile(db,body.action);
      if(response.ok)response.headers.set("Set-Cookie",SESSION_COOKIE+"=; Max-Age=0; "+sessionCookieOptions);
      return response;
    }
    if(body.action==="unlink")return manager?await unlink(db):fail("owner",403);
    const cfg=serviceConfig();
    if(!cfg)return fail("unavailable",503);
    if(body.action==="resumeRestore")return await resumeHeldMirror(cfg,db);
    if(body.action==="mirrorBackup")return manager&&principal?await ownerMirrorBackup(cfg,db,body):fail("owner",403);
    if(body.action==="login")return await enroll(cfg,body,manager,undefined,context);
    if(body.action==="confirm"){
      if(!manager)return fail("owner",403);
      if(typeof body.token!=="string"||!["existing","fresh"].includes(body.source))return fail("invalid",400);
      return await confirmMirror(cfg,db,body.token,body.source,body.allowOwnerLogin===true,context);
    }
    if(body.action==="sync")return principal?await pumpMirror(cfg,db):fail("denied",401);
    return fail("invalid",400);
  }catch{return fail("unavailable",503)}
}
