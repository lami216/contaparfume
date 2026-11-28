import { requireValidLicense } from "../../../lib/license.ts";
import { requireCapability } from "../../../lib/auth.ts";
import { getDatabase } from "../../../lib/sqlite.ts";
import { buildOwnerAccountsReport } from "../../../lib/owner-share-report.ts";

export async function GET(request: Request) {
  const licenseDenied = await requireValidLicense();
  if (licenseDenied) return licenseDenied;
  const denied = await requireCapability(request, "owners.view");
  if (denied) return denied;
  try {
    return Response.json(await buildOwnerAccountsReport(await getDatabase()));
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "تعذر إعداد كشف حسابات الملاك" }, { status: 400 });
  }
}
