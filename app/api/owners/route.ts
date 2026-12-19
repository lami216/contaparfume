import { isCloudRequest } from "../../../lib/cloud-runtime.ts";
import { cloudRoute } from "../../../lib/cloud-gateway.ts";
import { requireValidLicense } from "../../../lib/license.ts";
import { requireCapability } from "../../../lib/auth.ts";
import { getDatabase } from "../../../lib/sqlite.ts";
import { buildOwnerAccountsReport } from "../../../lib/owner-share-report.ts";

export async function GET(request: Request) {
  if(isCloudRequest(request))return cloudRoute(request,GET);

  const licenseDenied = await requireValidLicense();
  if (licenseDenied) return licenseDenied;
  const denied = await requireCapability(request, "owners.view");
  if (denied) return denied;
  try {
    const month = new URL(request.url).searchParams.get("month") ?? undefined;
    return Response.json(await buildOwnerAccountsReport(getDatabase(), new Date(), month));
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "تعذر إعداد كشف حسابات الملاك" }, { status: 400 });
  }
}
