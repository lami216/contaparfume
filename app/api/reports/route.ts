import { isCloudRequest } from "../../../lib/cloud-runtime.ts";
import { cloudRoute } from "../../../lib/cloud-gateway.ts";
import { requireValidLicense } from "../../../lib/license.ts";
import { requireCapability } from "../../../lib/auth";
import { getDatabase } from "../../../lib/sqlite";
import { buildReport, buildSalesPerformance, parseReportFilters } from "../../../lib/reports";
import { ensurePerfumeSystemCategories } from "../../../lib/perfume-system-categories.ts";
import { accrueDueEmployees } from "../../../lib/payroll.ts";
import { automaticActivity } from "../../../lib/activity.ts";
import { ensureStockSettlementNumberingReady } from "../../../lib/document-sequences.ts";
export async function GET(request: Request) {
  if(isCloudRequest(request))return cloudRoute(request,GET);
const licenseDenied=await requireValidLicense();if(licenseDenied)return licenseDenied; const denied=await requireCapability(request,"reports.view");if(denied)return denied;try {
    const url=new URL(request.url);
    if(url.searchParams.get("view")==="performance"){
      const result=await buildSalesPerformance(await getDatabase(),url.searchParams.get("from")??"",url.searchParams.get("to")??"");
      return Response.json(result,{headers:{"Cache-Control":"no-store"}});
    }
    const filters=parseReportFilters(url),db=await getDatabase(); await ensureStockSettlementNumberingReady(db); await db.transaction(async session=>{await automaticActivity(db,()=>accrueDueEmployees(db,session));await ensurePerfumeSystemCategories(db,session);}); return Response.json(await buildReport(db,filters)); } catch(error) { return Response.json({ error: error instanceof Error?error.message:"تعذر إنشاء التقرير" },{status:400}); } }
