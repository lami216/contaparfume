import { activeCloud } from "../lib/cloud-session";
import { loginPreference } from "../lib/login-preference";
import ContaApp from "./conta-app";

export const dynamic = "force-dynamic";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getPrincipalFromRequest, SESSION_COOKIE } from "../lib/auth";
import { getDatabase } from "../lib/sqlite";
import { readInstalledLicense } from "../lib/license";
import { MirrorSync } from "./login/device-access";
import { serviceConfig } from "../lib/unified-access";

export default async function Home({searchParams}:{searchParams:Promise<{local?:string}>}) {
  const token=(await cookies()).get(SESSION_COOKIE)?.value;
  if(token?.startsWith("cloud.")){
    const cloud=activeCloud(token);
    if(!cloud)redirect("/login");
    return <ContaApp onlineShop={cloud.shopId}/>;
  }
  const preference=loginPreference();
  if(!token&&preference&&preference.mode!=="local"&&(await searchParams).local!=="1")redirect("/login");
  const hasUsers=await getDatabase().collection("users").countDocuments()>0;
  const principal=token?await getPrincipalFromRequest(new Request("http://localhost",{headers:{cookie:`${SESSION_COOKIE}=${token}`}})):null;
  if (hasUsers&&!principal) redirect("/login");
  if(!hasUsers&&!await readInstalledLicense()) redirect("/login");
  return <><ContaApp />{serviceConfig()&&<MirrorSync />}</>;
}
