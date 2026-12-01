import { requireValidLicense } from "../../../lib/license.ts";
import { getPrincipalFromRequest, hasCapability } from "../../../lib/auth.ts";
import { getDatabase } from "../../../lib/sqlite.ts";
import { projectActivity } from "../../../lib/activity.ts";
import type { ActivityActor, ActivityRow } from "../../activity-types.ts";

const integer=(raw:string|null,fallback:number,max=Number.MAX_SAFE_INTEGER)=>{if(raw===null||raw==="")return fallback;const value=Number(raw);if(!Number.isSafeInteger(value)||value<0||value>max)throw new Error("قيمة التصفح غير صالحة");return value;};
export async function GET(request: Request) {
  const licenseDenied=await requireValidLicense();if(licenseDenied)return licenseDenied;
  const principal=await getPrincipalFromRequest(request);if(!principal)return Response.json({error:"غير مصرح"},{status:401});
  const url=new URL(request.url), exporting=url.searchParams.get("export")==="1";
  if(!hasCapability(principal,"activity.view")||(exporting&&!hasCapability(principal,"activity.export")))return Response.json({error:"غير مصرح"},{status:403});
  try {
    const db=await getDatabase(),page=Math.max(1,integer(url.searchParams.get("page"),1)),pageSize=Math.max(1,integer(url.searchParams.get("pageSize"),100,250));
    const latest=Number((db.native.prepare("SELECT COALESCE(MAX(json_extract(data_json,'$.sequence')),0) value FROM audit_events WHERE json_extract(data_json,'$.action')='activity.operation' AND json_extract(data_json,'$.activityVersion')=1").get() as {value:number}).value);
    const through=Math.min(latest,integer(url.searchParams.get("through"),latest)),after=integer(url.searchParams.get("after"),0),from=url.searchParams.get("from")??"",to=url.searchParams.get("to")??"";
    for(const day of [from,to])if(day&&(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day+"T00:00:00Z"))||new Date(day+"T00:00:00Z").toISOString().slice(0,10)!==day))throw new Error("الفترة غير صالحة");
    if(from&&to&&from>to)throw new Error("الفترة غير صالحة");
    const localBoundary=(day:string,end=false)=>{const[y,m,d]=day.split("-").map(Number);return new Date(new Date(y,m-1,d+(end?1:0)).getTime()-(end?1:0)).toISOString();};
    const filters=["json_extract(data_json,'$.action')='activity.operation'","json_extract(data_json,'$.activityVersion')=1","json_extract(data_json,'$.sequence')<=?","json_extract(data_json,'$.sequence')>?"];
    const values:Array<string|number>=[through,after];
    if(from){filters.push("json_extract(data_json,'$.recordedAt')>=?");values.push(localBoundary(from));}if(to){filters.push("json_extract(data_json,'$.recordedAt')<=?");values.push(localBoundary(to,true));}
    for(const [parameter,key]of [["action","operation"],["entityType","entityType"]]){const value=url.searchParams.get(parameter);if(value){filters.push(`json_extract(data_json,'$.${key}')=?`);values.push(value);}}
    const actorId=url.searchParams.get("actorId");if(actorId){filters.push("COALESCE(json_extract(data_json,'$.actor.id'),json_extract(data_json,'$.actor.type'))=?");values.push(actorId);}
    const ordering=url.searchParams.has("after")?"json_extract(data_json,'$.sequence') ASC":"json_extract(data_json,'$.recordedAt') DESC,json_extract(data_json,'$.sequence') DESC";
    const stored=db.native.prepare(`SELECT data_json FROM audit_events WHERE ${filters.join(" AND ")} ORDER BY ${ordering}`).iterate(...values) as Iterable<{data_json:string}>;
    const search=(url.searchParams.get("search")??"").trim().toLocaleLowerCase(),rows:ActivityRow[]=[],actors=new Map<string,ActivityActor>(),actions=new Set<string>();let total=0;
    for(const item of stored){const row=projectActivity(JSON.parse(item.data_json),principal);if(!row)continue;const primary=row.changes.find(change=>change.entityType===row.entityType&&change.entityId===row.entityId),words=[row.reference,row.action,row.actor.name,row.reason??""];for(const snapshot of [primary?.before,primary?.after])if(snapshot)for(const key of ["name","title","note","partyName","employeeName","number"])words.push(String(snapshot[key]??""));if(search&&!words.join(" ").toLocaleLowerCase().includes(search))continue;actors.set(row.actor.id??row.actor.type,row.actor);actions.add(row.action);if(total>=(page-1)*pageSize&&rows.length<pageSize)rows.push(row);total++;}
    const nextCursor=url.searchParams.has("after")?(rows.length?Math.max(after,...rows.map(row=>row.sequence)):through):through;
    return Response.json({rows,total,page,pageSize,through,nextCursor,actions:[...actions],actors:[...actors.values()]},{headers:{"cache-control":"no-store"}});
  }catch(error){return Response.json({error:error instanceof Error?error.message:"تعذر قراءة سجل النشاط"},{status:400});}
}
