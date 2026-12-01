import { SESSION_COOKIE, sessionCookieOptions, validSameOrigin } from "../../../../lib/auth";
import { getPrincipalFromRequest } from "../../../../lib/auth.ts";
import { getDatabase } from "../../../../lib/sqlite.ts";
import { activityActor, activityNotice } from "../../../../lib/activity.ts";
export async function POST(request: Request) {
  if (!validSameOrigin(request)) return Response.json({ error: "طلب غير صالح" }, { status: 403 });
  const principal=await getPrincipalFromRequest(request);if(principal){const actor=activityActor(principal);await activityNotice(await getDatabase(),actor,"session.logout","session",actor.id??actor.type,{id:actor.id??actor.type,name:actor.name},null);}
  return new Response(null, { status: 303, headers: { Location: "/login", "Set-Cookie": `${SESSION_COOKIE}=; ${sessionCookieOptions}; Max-Age=0` } });
}
