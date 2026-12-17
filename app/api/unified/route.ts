import { getPrincipalFromRequest,validSameOrigin } from "../../../lib/auth.ts";
import { getDatabase } from "../../../lib/sqlite.ts";
import { confirmMirror, deviceInfo, enroll, pumpMirror, serviceConfig, unlink } from "../../../lib/unified-access.ts";

export const runtime="nodejs";
const fail=(error:string,status:number)=>Response.json({error},{status});
export async function POST(request:Request){
  if(!validSameOrigin(request)||request.headers.get("content-type")!=="application/json")return fail("denied",403);
  if(Number(request.headers.get("content-length"))>8192)return fail("invalid",413);
  try{
    const raw=await request.text();
    if(Buffer.byteLength(raw)>8192)return fail("invalid",413);
    const body=JSON.parse(raw);
    const db=getDatabase();
    const principal=await getPrincipalFromRequest(request);
    const manager=principal?.principalType==="owner"||principal?.principalType==="local";
    if(body.action==="info")return Response.json(await deviceInfo(db,manager),{headers:{"cache-control":"no-store"}});
    if(body.action==="unlink")return manager?await unlink(db):fail("owner",403);
    const cfg=serviceConfig();
    if(!cfg)return fail("unavailable",503);
    if(body.action==="login")return await enroll(cfg,body,manager);
    if(body.action==="confirm")return manager?await confirmMirror(cfg,db,body.token):fail("owner",403);
    if(body.action==="sync")return principal?await pumpMirror(cfg,db):fail("denied",401);
    return fail("invalid",400);
  }catch{return fail("unavailable",503)}
}
