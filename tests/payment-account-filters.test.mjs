import assert from "node:assert/strict";
import test from "node:test";
import { activePaymentAccounts } from "../app/domain.ts";
import { bankScopeMetrics, financialMovementKind, filterFinancialMovements, paymentAccountsByReference } from "../app/bank-filters.ts";
test("active payment-account selector excludes both inactive and archived accounts",()=>assert.deepEqual(activePaymentAccounts([{id:"active",isActive:true},{id:"inactive",isActive:false},{id:"archived",isActive:true,isArchived:true}]).map(x=>x.id),["active"]));
test("legacy split invoice movements filter and label by their business kind",()=>{const rows=[{id:"1",type:"sale:account-cash",occurredAt:"2026-09-01T10:00:00.000Z",paymentMethod:"cash",direction:"in",amount:40,documentId:"sale",documentNumber:"1"},{id:"2",type:"purchase:account-bank",occurredAt:"2026-09-01T10:00:00.000Z",paymentMethod:"bank",direction:"out",amount:20,documentId:"purchase",documentNumber:"2"}];assert.equal(financialMovementKind(rows[0].type),"sale");assert.equal(financialMovementKind(rows[1].type),"purchase");assert.deepEqual(filterFinancialMovements(rows,null,"","sale").map(row=>row.id),["1"]);});

test("a current payment account ID takes precedence over another account's old code", () => {
  const current = { id: "current", code: "older-code" };
  const other = { id: "other", code: current.id };
  const references = paymentAccountsByReference([other, current]);
  assert.equal(references.get(current.id), current);
  assert.equal(references.get(current.code), current);
  assert.equal(references.get(other.id), other);
});

test("restored sales use current and old bank references without counting internal transfers as income or expenses", async t => {
  const environment = { NODE_ENV: "test", ALKARNA_DESKTOP: "1", ALKARNA_DATABASE_PATH: ":memory:", ALKARNA_TEST_LICENSE_BYPASS: "1" };
  const previous = Object.keys(environment).map(key => [key, process.env[key]]);
  Object.assign(process.env, environment);
  const { getDatabase, closeDatabase } = await import("../lib/sqlite.ts");
  closeDatabase();
  t.after(() => {
    closeDatabase();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const { createNativeBackup } = await import("../lib/backup.ts");
  const { POST: command } = await import("../app/api/command/route.ts");
  const { POST: restore } = await import("../app/api/settings/restore/route.ts");
  const { GET: bootstrap } = await import("../app/api/bootstrap/route.ts");
  const db = getDatabase();
  const backup = await createNativeBackup(db);
  const bank = { id: "bank-current-id", code: "bank-old-code", name: "Synthetic bank", balance: 567, isActive: true };
  const other = { id: "other-bank-id", code: "other-bank-code", name: "Synthetic transfer source", balance: 117, isActive: true };
  backup.collections.paymentAccounts.push(other, bank);
  const posted = [
    { id: "current-sale", paymentMethod: bank.id, type: "sale", direction: "in", amount: 442 },
    { id: "legacy-sale", paymentMethod: bank.code, type: "sale", direction: "in", amount: 150 },
    { id: "legacy-purchase", paymentMethod: bank.code, type: "purchase", direction: "out", amount: 25 },
    { id: "other-sale", paymentMethod: other.id, type: "sale", direction: "in", amount: 117 },
  ];
  for (const movement of posted) {
    const occurredAt = "2026-09-01T10:00:00.000Z";
    backup.collections.financialMovements.push({ ...movement, occurredAt, status: "posted", documentId: movement.id, documentNumber: movement.id });
    backup.collections.documents.push({
      id: movement.id, number: movement.id, kind: movement.type, status: "posted", occurredAt, lines: [],
      paymentMethod: movement.paymentMethod, total: movement.amount, paidTotal: movement.amount, cashAmount: movement.amount, dueTotal: 0,
    });
  }
  const origin = "http://127.0.0.1:3481";
  const restoration = await restore(new Request(origin + "/api/settings/restore", {
    method: "POST", headers: { Origin: origin, Host: "127.0.0.1:3481", "Content-Type": "application/json" }, body: JSON.stringify(backup),
  }));
  const restored = await restoration.json();
  assert.equal(restoration.status, 200, JSON.stringify(restored));
  assert.equal(restored.restored, true);
  const response = await bootstrap(new Request(origin + "/api/bootstrap"));
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  const bankTotals = data.paymentAccounts.find(account => account.id === bank.id);
  assert.deepEqual([bankTotals.income, bankTotals.expenses, bankTotals.purchaseTotal, bankTotals.balance], [592, 25, 25, 567]);
  assert.equal(data.paymentAccounts.find(account => account.id === other.id).income, 117);
  const references = paymentAccountsByReference(data.paymentAccounts);
  const selected = filterFinancialMovements(data.financialMovements, null, bank.id, "sale", references);
  assert.deepEqual(selected.map(movement => movement.id).sort(), ["current-sale", "legacy-sale"]);
  assert.deepEqual(filterFinancialMovements(data.financialMovements, null, bank.code, "sale", references), selected);
  assert.deepEqual(filterFinancialMovements(data.financialMovements, null, other.id, "sale", references).map(movement => movement.id), ["other-sale"]);
  assert.equal((await db.collection("financialMovements").findOne({ id: "legacy-sale" })).paymentMethod, bank.code);

  const transfer = await command(new Request(origin + "/api/command", {
    method: "POST", headers: { Origin: origin, Host: "127.0.0.1:3481", "Content-Type": "application/json", "Idempotency-Key": "restored-bank-transfer" },
    body: JSON.stringify({ type: "account-transfer.post", fromAccountId: other.id, toAccountId: bank.id, amount: 100 }),
  }));
  assert.equal(transfer.status, 200, await transfer.text());

  const afterResponse = await bootstrap(new Request(origin + "/api/bootstrap"));
  const after = await afterResponse.json();
  assert.equal(afterResponse.status, 200, JSON.stringify(after));
  const afterByReference = paymentAccountsByReference(after.paymentAccounts);
  const bankAfter = afterByReference.get(bank.id);
  const otherAfter = afterByReference.get(other.id);
  assert.deepEqual([bankAfter.income, bankAfter.expenses, bankAfter.purchaseTotal, bankAfter.balance], [592, 25, 25, 667]);
  assert.deepEqual([otherAfter.income, otherAfter.expenses, otherAfter.balance], [117, 0, 17]);

  const selectedMovements = filterFinancialMovements(after.financialMovements, null, bank.id, "", afterByReference);
  assert.equal(bankScopeMetrics([], selectedMovements, []).income, 592);
  assert.equal(selectedMovements.find(row => row.type === "transfer-in")?.amount, 100);
  assert.equal(filterFinancialMovements(after.financialMovements, null, other.id, "transfer-out", afterByReference)[0]?.amount, 100);
});
