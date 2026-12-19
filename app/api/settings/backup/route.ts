import { isCloudRequest, localOnly } from "../../../../lib/cloud-runtime.ts";
import { requireValidLicense } from "../../../../lib/license.ts";
import { createNativeBackup, stringifyBackup } from "../../../../lib/backup.ts";
import { requireCapability } from "../../../../lib/auth.ts";
import { getDatabase } from "../../../../lib/sqlite.ts";
import { activityNotice, requestActivityActor } from "../../../../lib/activity.ts";
import { ensurePerfumeSystemCategories } from "../../../../lib/perfume-system-categories.ts";
import { ensureStockSettlementNumberingReady } from "../../../../lib/document-sequences.ts";

export const runtime = "nodejs";
export async function GET(request: Request) {
  if(isCloudRequest(request))return localOnly();
const licenseDenied=await requireValidLicense();if(licenseDenied)return licenseDenied;
  const denied = await requireCapability(request, "settings.backup.manage"); if (denied) return denied;
  const db = await getDatabase();
  await ensureStockSettlementNumberingReady(db);
  await db.transaction(session => ensurePerfumeSystemCategories(db, session));
  const backup = await createNativeBackup(db);
  await activityNotice(db,await requestActivityActor(request),"backup.export","backup",backup.createdAt,null,{createdAt:backup.createdAt,format:backup.format,schemaVersion:backup.schemaVersion,appVersion:backup.appVersion,recordCount:Object.values(backup.counts).reduce((sum,value)=>sum+value,0)},backup.createdAt);
  const filename = `conta-backup-${backup.createdAt.slice(0, 10)}.conta.json`;
  return new Response(stringifyBackup(backup), { headers: { "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="${filename}"`, "cache-control": "no-store" } });
}
