import { AsyncLocalStorage } from "node:async_hooks";
import type { SqliteDatabase } from "./sqlite.ts";
import type { Principal } from "./auth.ts";

// Trusted server code sets this scope only after verifying the shop session.
// It cannot be selected by a browser header, query string or request body.
type Scope = { db:SqliteDatabase; principal:Principal };
const context = globalThis as typeof globalThis & { __alkarnaCloudScope?:AsyncLocalStorage<Scope> };
const storage = context.__alkarnaCloudScope ??= new AsyncLocalStorage<Scope>();
export const cloudScope = () => storage.getStore();
export function withCloudScope<T>(scope:Scope, callback:()=>Promise<T>) {
  return storage.run(scope,callback);
}
export function cloudCookie(request:Request) {
  return (request.headers.get("cookie") ?? "").split(";").map(item=>item.trim())
    .find(item=>item.startsWith("conta_session=cloud."))?.slice("conta_session=".length);
}
export function isCloudRequest(request:Request) {
  return !cloudScope() && (!!cloudCookie(request)||request.headers.has("X-Cloud-Shop")||request.headers.has("X-Cloud-Revision"));
}
export function localOnly() {
  return Response.json({error:"هذه العملية تخص بيانات الجهاز المحلي."},{status:403});
}
