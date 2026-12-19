import { cloudRoute } from "../../../../lib/cloud-gateway.ts";
export const runtime="nodejs";
export async function GET(request:Request){
  return cloudRoute(request,async()=>Response.json({error:"غير مصرح"},{status:401}));
}
