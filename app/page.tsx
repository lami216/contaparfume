import ContaApp from "./conta-app";

export const dynamic = "force-dynamic";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getPrincipalFromRequest, SESSION_COOKIE } from "../lib/auth";
import { getDatabase } from "../lib/sqlite";
import { readInstalledLicense } from "../lib/license";
import { MirrorSync } from "./login/device-access";
import { serviceConfig } from "../lib/unified-access";

export default async function Home() {
  const hasUsers=await getDatabase().collection("users").countDocuments()>0;
  const token=(await cookies()).get(SESSION_COOKIE)?.value;
  const principal=token?await getPrincipalFromRequest(new Request("http://localhost",{headers:{cookie:`${SESSION_COOKIE}=${token}`}})):null;
  if (hasUsers&&!principal) redirect("/login");
  if(!hasUsers&&!await readInstalledLicense()) redirect("/login");
  return <><ContaApp />{serviceConfig()&&<MirrorSync />}</>;
}
