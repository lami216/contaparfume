import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { partyCapabilities } from "../app/party-access.ts";

const source = await readFile(new URL("../app/conta-app.tsx", import.meta.url), "utf8");
const openingHistory = await readFile(new URL("../app/opening-stock-history.tsx", import.meta.url), "utf8");

const expectedCommands = [
  "party-cash.update",
  "party-cash.void",
  "legacy-party-document.void",
  "transfer.update",
  "transfer.void",
  "adjustment.update",
  "adjustment.void",
  "account-transfer.update",
  "account-transfer.void",
  "account-adjustment.update",
  "account-adjustment.void",
];

const expectedPermissions = [
  "warehouses.transfer.edit",
  "warehouses.transfer.delete",
  "warehouses.adjust.edit",
  "warehouses.adjust.delete",
  "banks.transfer.edit",
  "banks.transfer.delete",
  "banks.deposit_withdraw.edit",
  "banks.deposit_withdraw.delete",
];

test("every new transaction lifecycle command is reachable from the application UI", () => {
  for (const command of expectedCommands) assert.ok(source.includes(`"${command}"`), `missing UI command ${command}`);
});

test("transaction lifecycle buttons respect the matching edit and delete permissions", () => {
  for (const permission of expectedPermissions) assert.ok(source.includes(`"${permission}"`), `missing UI permission ${permission}`);
  assert.match(source, /canManage = \(action:[^\n]+\) =>\s*partyCapabilities\(partyType, action\)\.every\(capability => canUseCapability\(data\.principal, capability\)\)/);
  assert.match(source, /canEditPayment = !archived && canManage\("cash-edit"\)/);
  assert.match(source, /canDeleteLegacy = canManage\("cash-delete"\)/);
  assert.match(source, /canDeletePayment = !archived && canDeleteLegacy/);
  assert.deepEqual(partyCapabilities("customer", "cash-edit"), ["customers.collect.edit"]);
  assert.deepEqual(partyCapabilities("customer", "cash-delete"), ["customers.collect.delete"]);
  assert.deepEqual(partyCapabilities("supplier", "cash-edit"), ["suppliers.pay.edit"]);
  assert.deepEqual(partyCapabilities("supplier", "cash-delete"), ["suppliers.pay.delete"]);
  assert.deepEqual(partyCapabilities("trader", "cash-edit"), ["customers.collect.edit", "suppliers.pay.edit"]);
  assert.deepEqual(partyCapabilities("trader", "cash-delete"), ["customers.collect.delete", "suppliers.pay.delete"]);
});

test("lifecycle row actions reuse the current visual system and shared confirmation flow", () => {
  assert.match(source, /function LifecycleActions/);
  assert.match(source, /className="soft"/);
  assert.match(source, /className="danger compact-delete"/);
  assert.match(source, /useAppConfirm\(\)/);
  assert.doesNotMatch(source, /window\.confirm\s*\(/);
  assert.doesNotMatch(source, /window\.alert\s*\(/);
});

test("opening-stock history has its own latest-correction edit and delete lifecycle", () => {
  assert.match(source, /document\.kind === "adjustment" && !isOpeningStockDocument\(document\)/);
  assert.match(source, /<OpeningStockHistory[\s\S]*run=\{p\.run\}[\s\S]*canEdit=\{canEdit\}[\s\S]*canDelete=\{canDelete\}/);
  assert.match(openingHistory, /"opening-stock-correction\.update"/);
  assert.match(openingHistory, /"opening-stock-correction\.void"/);
  assert.match(openingHistory, /"opening-stock-initial\.void"/);
  assert.match(openingHistory, /latestCorrectionByProduct/);
  assert.doesNotMatch(openingHistory, /document\.openingCorrection === true/);
  assert.match(openingHistory, /isOpeningStockCorrectionDocument\(document\)/);
  assert.match(openingHistory, /openOpeningSource\(productId\)/);
  assert.match(source, /productSourceRequest/);
  assert.match(source, /<Products[\s\S]*sourceRequest=\{productSourceRequest\}/);
  assert.match(source, /<OpeningStockHistory[\s\S]*openOpeningSource=\{p\.openOpeningSource\}/);
  assert.match(openingHistory, /useAppConfirm\(\)/);
  assert.match(openingHistory, /OPENING_CORRECTION_BLOCKED/);
  assert.match(openingHistory, /function OpeningCorrectionBlockers/);
  assert.match(openingHistory, /الانتقال إلى المصدر/);
  assert.match(openingHistory, /openSource\(blocker\.documentId\)/);
  assert.match(openingHistory, /عرض حركات المنتج/);
  assert.match(openingHistory, /openProductMovements\(payload\.productId\)/);
  assert.match(source, /inventoryProductSourceRequest/);
  assert.match(source, /<Warehouses[\s\S]*sourceRequest=\{inventoryProductSourceRequest\}/);
  assert.match(source, /<OpeningStockHistory[\s\S]*openSource=\{p\.openSource\}/);
  assert.match(source, /<OpeningStockHistory[\s\S]*openProductMovements=\{p\.openProductMovements\}/);
});

test("product movement view renders the complete stock audit trail instead of selecting one movement", () => {
  assert.match(source, /const movements=data\.movements\.filter\(movement=>movement\.productId===product\.id/);
  assert.match(source, /get:\(m:BootstrapData\["movements"\]\[number\]\)=>m\.quantityDelta/);
  assert.match(source, /movementRows\.map\(movement=>/);
  assert.ok(!source.includes("data.movements.find(move => move.documentId === document.id"));
});

test("edit forms expose save and cancel using existing primary and soft styles", () => {
  assert.match(source, /editingPaymentId\?tr\("حفظ التعديل"\)/);
  assert.match(source, /editingDocument\?tr\("حفظ التعديل"\)/);
  assert.match(source, /editingTransferId\?tr\("حفظ التعديل"\)/);
  assert.match(source, /editingAdjustmentId\?tr\("حفظ التعديل"\)/);
  assert.match(source, /className="soft"[^>]*>\{tr\("إلغاء التعديل"\)\}/);
});


test("bank edit actions release the old fixed 124px action column and allow translated buttons to wrap safely", async () => {
  const css=await readFile(new URL("../app/globals.css",import.meta.url),"utf8");
  assert.match(css,/\.transfer-detail-row,\.adjustment-detail-row\{grid-template-columns:110px minmax\(0,1fr\)\}/);
  assert.match(css,/\.transfer-detail-row>\.party-row-actions,\.adjustment-detail-row>\.party-row-actions\{grid-column:1\/-1;justify-content:flex-end;flex-wrap:wrap;white-space:normal\}/);
  assert.doesNotMatch(css,/transfer-detail-row,\.adjustment-detail-row\{grid-template-columns:110px minmax\(0,1fr\) 124px\}/);
});


test("native legacy party records expose a safe delete lifecycle without re-enabling old creation flows", () => {
  assert.match(source, /function isNativeLegacyPartyDocument/);
  assert.match(source, /document\.kind === "settlement"/);
  assert.match(source, /document\.kind === "offset"/);
  assert.match(source, /document\.kind === "payment" && !document\.partyCashDirection/);
  const party = source.slice(source.indexOf("function PartyPage"), source.indexOf("export const ALL_WAREHOUSES"));
  assert.match(party, /const kinds=\["return","payment","settlement","offset","party-opening"\]/);
  assert.match(party, /d\.partyId===party\.id&&\(kinds\.includes\(d\.kind\) \|\| \(commercialDocumentFamily\(d\.kind\) === "sale" && \(customer \|\| trader\)\) \|\| \(commercialDocumentFamily\(d\.kind\) === "purchase" && \(!customer \|\| trader\)\)\)/);
  assert.match(source, /legacy-party-document\.void/);
  assert.match(source, /legacyParty\.deleteOldTransaction/);
  assert.match(source, /onVoid=\{canVoidLegacyPartyDocument\(doc\)/);
});

test("party payment buttons use complete translated labels instead of concatenating fragments", () => {
  assert.match(source, /customer: \{ [^\n]*pay: "دفع للعميل"/);
  assert.match(source, /supplier: \{ [^\n]*pay: "دفع للمورد"/);
  assert.match(source, /trader: \{ [^\n]*pay: "دفع للتاجر"/);
  assert.match(source, /tr\(presentation\.pay\)/);
  assert.doesNotMatch(source,/tr\("دفع لل"\)\}\{customer\?tr\("عميل"\):tr\("مورد"\)/);
});
