import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after, before, beforeEach } from "node:test";
import { classifyStockMovementType, isOpeningStockCorrectionDocument, isOpeningStockDocument, optionalFiniteNumber, periodStockMovementQuantity, stockMovementInPeriod, stockMovementMatchesFilter } from "../app/stock-movement.ts";
import { buildReport } from "../lib/reports.ts";
import { markedStockDocumentIds } from "../lib/operation-dates.ts";
import { sqliteHarness } from "./sqlite-harness.mjs";

let harness, db;
before(async () => { harness = await sqliteHarness(); db = harness.db; });
beforeEach(async () => { await harness.reset(); });
after(async () => { await harness.close(); });

test("optional opening-stock metadata never invents zero for missing values", () => {
  assert.equal(optionalFiniteNumber(null), null);
  assert.equal(optionalFiniteNumber(undefined), null);
  assert.equal(optionalFiniteNumber(""), null);
  assert.equal(optionalFiniteNumber("no-number"), null);
  assert.equal(optionalFiniteNumber(0), 0);
  assert.equal(optionalFiniteNumber("0"), 0);
  assert.equal(optionalFiniteNumber("12.5"), 12.5);
});

test("opening-stock movement classification repairs current and historical correction labels", () => {
  const current = { kind: "adjustment", number: "OPEN-COR-1", title: "تصحيح رصيد البداية", openingCorrection: true, openingStockBefore: 10, openingStockAfter: 8 };
  const oldAdd = { kind: "adjustment", number: "OPEN-OLD-2", title: "إضافة رصيد افتتاحي" };
  const initial = { kind: "adjustment", number: "OPEN-1", title: "رصيد بداية", openingStockAfter: 10 };
  assert.equal(classifyStockMovementType("unknown", current), "opening-correction");
  assert.equal(classifyStockMovementType("opening-correction-edit", current), "opening-correction-edit");
  assert.equal(classifyStockMovementType("opening-correction-void", current), "opening-correction-void");
  assert.equal(classifyStockMovementType("opening", oldAdd), "opening-correction");
  assert.equal(classifyStockMovementType("unknown", initial), "opening");
  assert.equal(isOpeningStockCorrectionDocument(oldAdd), true);
  assert.equal(isOpeningStockDocument(initial), true);
  assert.equal(stockMovementMatchesFilter("sale-edit", "sale"), true);
  assert.equal(stockMovementMatchesFilter("purchase-void", "purchase"), true);
  assert.equal(stockMovementMatchesFilter("opening-correction", "opening"), false);
  assert.equal(stockMovementMatchesFilter("opening-correction-edit", "adjustment"), true);
  assert.equal(stockMovementMatchesFilter("opening-correction-void", "adjustment"), true);
});

test("stock report finds historical opening edits even when their stored movement type was not canonical", async () => {
  await db.collection("products").insertOne({ id: "p", name: "منتج", sku: "P-1", stocks: { w: 8 } });
  await db.collection("documents").insertMany([
    { id: "old", number: "OPEN-OLD-2", kind: "adjustment", status: "posted", title: "إضافة رصيد افتتاحي", occurredAt: "2026-08-10T12:00:00.000Z", total: 0, paidTotal: 0, dueTotal: 0, lines: [] },
    { id: "current", number: "OPEN-COR-3", kind: "adjustment", status: "posted", title: "تصحيح رصيد البداية", openingCorrection: true, openingStockBefore: 10, openingStockAfter: 8, occurredAt: "2026-08-11T12:00:00.000Z", total: 0, paidTotal: 0, dueTotal: 0, lines: [] },
  ]);
  await db.collection("stockMovements").insertMany([
    { id: "m-old", documentId: "old", occurredAt: "2026-08-10T12:00:00.000Z", productId: "p", productName: "منتج", warehouseId: "w", warehouseName: "الرئيسي", type: "opening", balanceBefore: 5, quantityDelta: 5, balanceAfter: 10, documentNumber: "OPEN-OLD-2" },
    { id: "m-current", documentId: "current", occurredAt: "2026-08-11T12:00:00.000Z", productId: "p", productName: "منتج", warehouseId: "w", warehouseName: "الرئيسي", type: "opening-correction", balanceBefore: 10, quantityDelta: -2, balanceAfter: 8, documentNumber: "OPEN-COR-3" },
  ]);
  const report = await buildReport(db, { type: "stock", from: "2026-08-01", to: "2026-08-31", movementType: "opening-correction", page: 1, pageSize: 100 });
  assert.equal(report.meta.totalRows, 2);
  assert.deepEqual(report.rows.map(row => row.movementType), ["opening-correction", "opening-correction"]);
  assert.equal(report.summary.netChange, 3);
});

test("stock date filters retain the corrected accounting day and report each movement's own real time", async () => {
  const day = "2026-08-05", initial = "2026-12-01T10:00:00.000Z", edited = "2026-12-02T17:00:00.000Z", reversed = "2026-12-03T12:00:00.000Z";
  const otherDocuments = Array.from({ length: 1000 }, (_, index) => ({
    id: `unused-${index}`, kind: "transfer", operationDateVersion: 1, businessDate: day,
  }));
  await db.collection("documents").insertMany([
    ...otherDocuments,
    { id: "cash-entry", kind: "account-adjustment", operationDateVersion: 1, businessDate: day },
    { id: "stock-entry", kind: "adjustment", number: "ST-1", operationDateVersion: 1, businessDate: day, occurredAt: initial, recordedAt: initial },
    { id: "same-day-stock", kind: "transfer", number: "ST-2", operationDateVersion: 1, businessDate: day },
  ]);
  await db.collection("products").insertOne({ id: "dated-p", name: "Stock", sku: "DATE-1" });
  const movement = { documentId: "stock-entry", productId: "dated-p", warehouseId: "wh", warehouseName: "Warehouse", quantityUnit: "piece" };
  await db.collection("stockMovements").insertMany([
    { ...movement, id: "initial-stock", type: "adjustment", occurredAt: initial, operationDateVersion: 1, businessDate: "2026-08-04", recordedAt: initial, balanceBefore: 0, quantityDelta: 6, balanceAfter: 6 },
    { ...movement, id: "edited-stock", type: "adjustment-edit", occurredAt: initial, createdAt: edited, balanceBefore: 6, quantityDelta: -1, balanceAfter: 5 },
    { ...movement, id: "voided-stock", type: "adjustment-void", occurredAt: reversed, balanceBefore: 5, quantityDelta: -5, balanceAfter: 0 },
    { ...movement, id: "same-day-movement", documentId: "same-day-stock", type: "transfer-in", occurredAt: day + "T09:00:00.000Z", balanceBefore: 0, quantityDelta: 2, balanceAfter: 2 },
  ]);
  const candidates = await markedStockDocumentIds(db, day, day);
  assert.equal(candidates.length, 1002);
  assert(!candidates.includes("cash-entry"));
  const read = date => buildReport(db, { type: "stock", from: date, to: date, productId: "dated-p", page: 1, pageSize: 10 });
  const report = await read(day);
  assert.equal(report.meta.totalRows, 4, "Overlapping actual and selected-day candidates appear only once");
  const row = id => report.rows.find(item => item.id === id);
  assert.deepEqual([row("initial-stock").businessDate, row("initial-stock").recordedAt], [day, initial]);
  assert.deepEqual([row("edited-stock").businessDate, row("edited-stock").recordedAt], [day, edited]);
  assert.deepEqual([row("voided-stock").businessDate, row("voided-stock").recordedAt], [day, reversed]);
  assert.equal((await read("2026-08-04")).meta.totalRows, 0);
  assert.equal((await read("2026-12-03")).meta.totalRows, 0);

  const savedSale = { ...movement, type: "decant-sale", occurredAt: initial, operationDateVersion: 1, businessDate: day, quantityDelta: -3 };
  const legacySale = { ...movement, type: "sale", occurredAt: initial, quantityDelta: -5 };
  assert.equal(stockMovementInPeriod(savedSale, day, day), true);
  assert.equal(stockMovementInPeriod(legacySale, day, day), false);
  assert.equal(periodStockMovementQuantity([savedSale, legacySale], "dated-p", "wh", "sale", day, day), 3);
});

test("bootstrap, reports, UI history and official records share the opening-stock classifier", () => {
  const bootstrap = readFileSync(new URL("../app/api/bootstrap/route.ts", import.meta.url), "utf8");
  const reports = readFileSync(new URL("../lib/reports.ts", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app/conta-app.tsx", import.meta.url), "utf8");
  const history = readFileSync(new URL("../app/opening-stock-history.tsx", import.meta.url), "utf8");
  assert.match(bootstrap, /classifyStockMovementType/);
  assert.match(reports, /stockMovementMatchesFilter/);
  assert.match(app, /"opening-correction":"تصحيح رصيد البداية"/);
  assert.match(app, /OpeningStockHistory/);
  assert.match(app, /isOpeningStockDocument\(record\)/);
  assert.match(history, /money\(costAfter\)/);
  assert.match(history, /number\(delta\)/);
});
