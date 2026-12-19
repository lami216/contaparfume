import test from "node:test";
import assert from "node:assert/strict";
import { sqliteHarness } from "./sqlite-harness.mjs";
import { execute } from "../app/api/command/route.ts";
import { saveDayCutoff } from "../lib/shop-day-settings.ts";
import { buildReport, parseReportFilters } from "../lib/reports.ts";

test("decant purchases, bottle sales and remainder sales use the shop clock for stock and money", async t => {
  const harness = await sqliteHarness();
  t.after(() => harness.close());
  await harness.reset();
  const db = harness.db, warehouseId = "wh", paymentMethod = "cash";
  const post = body => db.transaction(session => execute(db, session, body));
  const doc = id => db.collection("documents").findOne({ id });
  const statement = async day => {
    const filters = parseReportFilters(new URL("http://localhost/api/reports?type=financial&unpaged=true&from=" + day + "&to=" + day));
    const result = await buildReport(db, filters);
    return result.rows.map(row => [row.documentId, row.balanceBefore, row.balanceChange, row.balanceAfter]);
  };
  await db.collection("warehouses").insertOne({ _id: warehouseId, isSalesDefault: true, name: "Shop" });
  await db.collection("paymentAccounts").insertOne({ id: paymentMethod, name: "Cash", code: paymentMethod, isActive: true, openingBalance: 100, balance: 100 });
  await db.collection("products").insertMany([
    { id: "bottle", perfumeForm: "bottle", name: "Glass", stocks: { wh: 5 }, pieceCost: 5, lastPurchaseCost: 5, decantSizeMl: 10 },
    { id: "liquid", perfumeForm: "decant", name: "Test", perfumeStockUnit: "ml", stocks: { wh: 20 },
      perfumeLots: [{ id: "lot", sourceProductId: "s", sourceProductName: "Original", conversionDocumentId: "origin",
        quantityUnit: "ml", originalQuantity: 20, remainingQuantity: 20, liquidUnitCost: 1, landedUnitCost: 1,
        stocks: { wh: 20 }, createdAt: "2026-12-10T09:00:00.000Z" }] },
  ]);
  await saveDayCutoff(db, "04:00");
  const day = "2026-12-19", next = "2026-12-20";
  const late = new Date(2026, 11, 19, 23, 55), midnight = new Date(2026, 11, 20, 0, 0);
  const last = new Date(2026, 11, 20, 3, 59, 59, 999), end = new Date(2026, 11, 20, 4, 0);
  t.mock.timers.enable({ apis: ["Date"], now: late });
  const buy = { type: "decant-purchase.post", paymentMethod, lines: [{ productId: "bottle", quantity: 2, unitPrice: 5 }] };
  const sell = { type: "decant-sale.post", paymentMethod, lines: [{ productId: "bottle", quantity: 1, unitPrice: 20 }] };
  const purchaseId = await post(buy);
  t.mock.timers.setTime(+midnight);
  const saleId = await post(sell);
  t.mock.timers.setTime(+last);
  const remainderId = await post({ type: "perfume-remainder-sale.post", paymentMethod, warehouseId,
    productId: "liquid", lotId: "lot", quantityMl: 4, totalPrice: 15 });
  t.mock.timers.setTime(+end);
  const nextId = await post(sell);
  for (const [documentId, expectedDay, clock] of [[purchaseId, day, late], [saleId, day, midnight], [remainderId, day, last], [nextId, next, end]]) {
    const document = await doc(documentId);
    const money = await db.collection("financialMovements").findOne({ documentId });
    const stock = await db.collection("stockMovements").findOne({ documentId });
    for (const row of [document, money, stock]) {
      assert.equal(row.operationDateVersion, 1);
      assert.equal(row.dayCutoff, "04:00");
      assert.equal(row.businessDate, expectedDay);
      assert.equal(row.recordedAt, clock.toISOString());
      assert.equal(row.occurredAt, clock.toISOString());
    }
  }
  assert.deepEqual(await statement(day), [[remainderId, 110, 15, 125], [saleId, 90, 20, 110], [purchaseId, 100, -10, 90]]);
  assert.deepEqual(await statement(next), [[nextId, 125, 20, 145]]);
  t.mock.timers.setTime(+new Date(2027, 0, 20, 10));
  await saveDayCutoff(db, "00:00");
  await post({ ...sell, type: "decant-sale.update", documentId: saleId, expectedRevision: 0,
    lines: [{ ...sell.lines[0], unitPrice: 25 }] });
  const revised = await doc(saleId);
  assert.equal(revised.businessDate, day);
  assert.equal(revised.recordedAt, midnight.toISOString());
  assert.equal(revised.dayCutoff, "04:00");
  assert.deepEqual(await statement(day), [[remainderId, 115, 15, 130], [saleId, 90, 25, 115], [purchaseId, 100, -10, 90]]);
  assert.deepEqual(await statement(next), [[nextId, 130, 20, 150]]);
  await post({ type: "decant-sale.void", documentId: saleId });
  assert.deepEqual(await statement(day), [[remainderId, 90, 15, 105], [purchaseId, 100, -10, 90]]);
  assert.deepEqual(await statement(next), [[nextId, 105, 20, 125]]);
});
