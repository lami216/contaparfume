import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
const app=await readFile(new URL("../app/conta-app.tsx",import.meta.url),"utf8"),route=`${await readFile(new URL("../app/api/command/route.ts",import.meta.url),"utf8")}\n${await readFile(new URL("../app/api/command/core-route.ts",import.meta.url),"utf8")}`,sqlite=await readFile(new URL("../lib/sqlite.ts",import.meta.url),"utf8");
test("SearchableSelect separates selected and transient highlight",()=>{const select=app.slice(app.indexOf("function SearchableSelect"),app.indexOf("function ProductSearchPicker"));assert.match(select,/useState<number\|null>\(null\)/);assert.match(select,/option\.value === value && "selected"/);assert.match(select,/highlightedIndex === index && "highlighted"/);assert.match(select,/highlightedIndex !== null && matches\[highlightedIndex\]/);assert.doesNotMatch(select,/setActive\(0\)|index === active|\? "active"/)});
const client=await readFile(new URL("../app/invoice-editor-date.ts",import.meta.url),"utf8");
test("command client is in-flight single-flight and sends one idempotency identity",()=>{assert.match(app,/inFlightCommands = useRef\(new Map/);assert.match(app,/existing=inFlightCommands\.current\.get\(fingerprint\)/);assert.match(app,/sendAccountingCommand\(fingerprint,reviewDate,data\.cloud\)/);
  assert.match(client,/const key = crypto\.randomUUID\(\)/);
  assert.match(client,/"Idempotency-Key":key/);assert.match(app,/finally\s*\{[^}]*inFlightCommands\.current\.delete\(fingerprint\)[^}]*setSavingCommands\(inFlightCommands\.current\.size\)/)});
test("server receipt claim and business mutation share a transaction",()=>{const compact=route.replace(/\s+/g,""),start=compact.indexOf("awaitdb.transaction("),end=compact.indexOf('log("info","api.command.completed"',start);assert.ok(start>=0&&end>start);const transaction=compact.slice(start,end);assert.match(transaction,/receipts\.insertOne\([^;]+\{session\}/);assert.match(transaction,/awaitexecute\(db,session,body,review\)/);assert.doesNotMatch(transaction,/confirmSaleCostRecovery/);assert.match(transaction,/status:"committed",result:response/);assert.match(route,/مفتاح العملية مستخدم لطلب مختلف/);assert.match(route,/العملية قيد التنفيذ/);assert.match(sqlite,/DELETE FROM command_receipts/);assert.match(sqlite,/cleanupExpiredRecords/)});
test("adjustments reject a no-op before creating ADJ",()=>{
  const block=route.slice(route.indexOf('if (type === "adjustment.post")'),route.indexOf('if (type === "party-cash.post")'));
  assert.match(block,/effectiveInput\s*=\s*input\.filter/);
  assert.match(block,/لا يوجد تغيير في المخزون لاعتماده/);
  assert.ok(block.indexOf("effectiveInput")<block.indexOf('baseDocument("adjustment", "ADJ")'));
});
test("first-open ranges follow the configured shop day and explicit periods stay separate",()=>{
  assert.match(app,/const today = useShopClock\(data\.dayCutoff\)/);
  assert.match(app,/<ShopDayContext\.Provider value=\{today\}>/);
  for (const name of ["useBankScope","PartyPage","Warehouses","Records","Reports","Recent"]) {
    const start=app.indexOf("function "+name+"(");
    assert.notEqual(start,-1,name);
    const body=app.slice(start).split("\nfunction ",1)[0];
    assert.match(body,/today\s*=\s*useCurrentShopDay\(\)/,name);
    if (name==="Recent") assert.match(body,/useShopRange\(dateFilter \? today : ""\)/);
    else assert.match(body,/useShopRange\(today\)/,name);
    if (name==="useBankScope"||name==="Reports") assert.match(body,/useShopPeriod\(today\)/,name);
  }
});
