import { cloudCookie } from "../../../../lib/cloud-runtime.ts";
import { closeCloud } from "../../../../lib/cloud-session.ts";
import { SESSION_COOKIE, sessionCookieOptions, validSameOrigin } from "../../../../lib/auth";
import { getPrincipalFromRequest } from "../../../../lib/auth.ts";
import { getDatabase } from "../../../../lib/sqlite.ts";
import { activityActor, activityNotice } from "../../../../lib/activity.ts";
export async function POST(request: Request) {
  if (!validSameOrigin(request)) return Response.json({ error: "طلب غير صالح" }, { status: 403 });
  if(cloudCookie(request))await closeCloud(request);
  const principal=cloudCookie(request)?null:await getPrincipalFromRequest(request);if(principal){const actor=activityActor(principal);await activityNotice(await getDatabase(),actor,"session.logout","session",actor.id??actor.type,{id:actor.id??actor.type,name:actor.name},null);}
  return new Response(null, { status: 303, headers: { Location: "/login", "Set-Cookie": `${SESSION_COOKIE}=; ${sessionCookieOptions}; Max-Age=0` } });
}
