import { isCloudRequest } from "../../../../lib/cloud-runtime.ts";
import { cloudRoute } from "../../../../lib/cloud-gateway.ts";
import { requireValidLicense } from "../../../../lib/license.ts";
import { requireCapability, validSameOrigin } from "../../../../lib/auth";
import { getDatabase } from "../../../../lib/sqlite";
import { saveCurrencySettings } from "../../../../lib/currency-settings";
import { activityMutation, requestActivityActor } from "../../../../lib/activity.ts";

export async function PUT(request:Request){
  if(isCloudRequest(request))return cloudRoute(request,PUT);

  const licenseDenied=await requireValidLicense();if(licenseDenied)return licenseDenied;
  const denied=await requireCapability(request,"settings.branding.manage");if(denied)return denied;
  if(!validSameOrigin(request))return Response.json({error:"طلب غير صالح"},{status:403});
  try{const db=await getDatabase(),body=await request.json();let currency;await activityMutation(db,"settings.currency.update",{id:"currency-settings"},await requestActivityActor(request),async()=>{currency=await saveCurrencySettings(db,body);return "currency-settings";});return Response.json({currency})}
  catch(error){return Response.json({error:error instanceof Error?error.message:"تعذر حفظ العملة"},{status:400})}
}
