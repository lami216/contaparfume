import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { consumePerfumeLot, correctPerfumeLotYield, createOpeningPerfumeLot, perfumeLotBookValue, reversePerfumeLotTransfer, transferPerfumeLotStock } from "../app/perfume-stock-reconciliation.ts";
import { divisionLiquidCost } from "../app/perfume-logic.ts";
import { inventoryAverageUnitCostAcrossWarehouses, inventoryValueAcrossWarehouses } from "../app/domain.ts";

const lot = (overrides = {}) => ({
  id: "lot-1",
  sourceProductId: "perfume-1",
  sourceProductName: "Test",
  originalQuantity: 8,
  remainingQuantity: 8,
  liquidUnitCost: 100,
  bottleCost: 0,
  landedUnitCost: 100,
  decantSizeMl: null,
  stocks: { wh1: 8 },
  createdAt: "2026-01-01T00:00:00.000Z",
  conversionDocumentId: "doc-1",
  ...overrides,
});

test("opening decant stock carries only the entered remaining book value", () => {
  const opened = createOpeningPerfumeLot({
    id: "lot-opening",
    sourceProductId: "perfume-1",
    sourceProductName: "Old opened perfume",
    warehouseId: "wh1",
    quantity: 4,
    remainingValue: 400,
    createdAt: "2026-01-01T00:00:00.000Z",
    conversionDocumentId: "opening-doc",
  });
  assert.equal(opened.remainingQuantity, 4);
  assert.equal(opened.liquidUnitCost, 100);
  assert.equal(perfumeLotBookValue(opened), 400);
  assert.equal(opened.openingBalance, true);
});

test("new split liquid cost preserves the exact source perfume value", () => {
  const unitCost = divisionLiquidCost(1000, 6);
  assert.ok(Math.abs(unitCost * 6 - 1000) < 1e-10);
});

test("reconciliation refuses a lot whose warehouse balances do not match its remaining quantity", () => {
  assert.throws(
    () => correctPerfumeLotYield(lot({ remainingQuantity: 8, stocks: { wh1: 7 } }), "wh1", 8),
    /غير متطابق/,
  );
});

test("inventory valuation follows per-lot corrected costs", () => {
  const product = {
    perfumeForm: "decant",
    perfumeLots: [
      lot({ id: "a", remainingQuantity: 2, liquidUnitCost: 50, landedUnitCost: 50, stocks: { wh1: 2 } }),
      lot({ id: "b", originalQuantity: 1, remainingQuantity: 1, liquidUnitCost: 80, landedUnitCost: 80, stocks: { wh1: 1 } }),
    ],
    stocks: { wh1: 3 },
    lastPurchaseCost: null,
    openingCost: null,
    legacyOpeningCost: null,
  };
  assert.equal(inventoryValueAcrossWarehouses(product, ["wh1"]), 180);
  assert.equal(inventoryAverageUnitCostAcrossWarehouses(product, ["wh1"]), 60);
});

test("yield correction from 8 to 9 preserves the lot book value", () => {
  const result = correctPerfumeLotYield(lot(), "wh1", 9);
  assert.equal(result.afterOriginalQuantity, 9);
  assert.equal(result.afterRemainingQuantity, 9);
  assert.equal(result.remainingBookValue, 800);
  assert.ok(Math.abs(result.afterUnitCost - (800 / 9)) < 1e-10);
  assert.ok(Math.abs(perfumeLotBookValue(result.lot) - 800) < 1e-8);
});

test("yield correction after historical sales revalues only the unsold balance", () => {
  const result = correctPerfumeLotYield(lot({ remainingQuantity: 1, stocks: { wh1: 1 } }), "wh1", 2);
  assert.equal(result.afterOriginalQuantity, 9);
  assert.equal(result.afterRemainingQuantity, 2);
  assert.equal(result.remainingBookValue, 100);
  assert.equal(result.afterUnitCost, 50);
});

test("finding one extra unit after the old lot was fully sold creates no new cost", () => {
  const result = correctPerfumeLotYield(lot({ remainingQuantity: 0, stocks: { wh1: 0 } }), "wh1", 1);
  assert.equal(result.afterOriginalQuantity, 9);
  assert.equal(result.afterRemainingQuantity, 1);
  assert.equal(result.afterUnitCost, 0);
  assert.equal(perfumeLotBookValue(result.lot), 0);
});

test("yield correction cannot erase nonzero book value; that must be consumption", () => {
  assert.throws(() => correctPerfumeLotYield(lot({ remainingQuantity: 1, stocks: { wh1: 1 } }), "wh1", 0), /استهلاك\/هالك/);
});

test("samples and waste remove quantity and its exact liquid cost", () => {
  const result = consumePerfumeLot(lot({ originalQuantity: 10, remainingQuantity: 1, stocks: { wh1: 1 } }), "wh1", 1);
  assert.equal(result.lot.remainingQuantity, 0);
  assert.equal(result.lot.stocks.wh1, 0);
  assert.equal(result.inventoryLoss, 100);
});

test("decant warehouse transfer moves the exact perfume lots without changing book value", () => {
  const before = lot({ stocks: { wh1: 8, wh2: 0 } });
  const moved = transferPerfumeLotStock([before], "wh1", "wh2", 3);
  assert.equal(moved.lots[0].stocks.wh1, 5);
  assert.equal(moved.lots[0].stocks.wh2, 3);
  assert.equal(moved.lots[0].remainingQuantity, 8);
  assert.equal(perfumeLotBookValue(moved.lots[0]), 800);
  assert.deepEqual(moved.allocations, [{ lotId: "lot-1", quantity: 3, unitCost: 100, quantityUnit: "piece" }]);

  const restored = reversePerfumeLotTransfer(moved.lots, "wh1", "wh2", moved.allocations);
  assert.equal(restored[0].stocks.wh1, 8);
  assert.equal(restored[0].stocks.wh2, 0);
  assert.equal(restored[0].remainingQuantity, 8);
  assert.equal(perfumeLotBookValue(restored[0]), 800);
});

test("decant transfer reversal is blocked after transferred stock or lot cost changed", () => {
  const moved = transferPerfumeLotStock([lot({ stocks: { wh1: 8, wh2: 0 } })], "wh1", "wh2", 3);
  const soldFromDestination = structuredClone(moved.lots);
  soldFromDestination[0].stocks.wh2 = 2;
  soldFromDestination[0].remainingQuantity = 7;
  assert.throws(
    () => reversePerfumeLotTransfer(soldFromDestination, "wh1", "wh2", moved.allocations),
    /تم التصرف فيه/,
  );

  const revalued = structuredClone(moved.lots);
  revalued[0].liquidUnitCost = 80;
  revalued[0].landedUnitCost = 80;
  assert.throws(
    () => reversePerfumeLotTransfer(revalued, "wh1", "wh2", moved.allocations),
    /تكلفة الدفعة تغيرت/,
  );
});

test("decant reconciliation commands are specialized, reversible and noncash", async () => {
  const [route, commands, reports, ui, stockMovement, footer, bootstrap, coreCommands, lifecycle] = await Promise.all([
    readFile(new URL("../app/api/command/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/command/base-route.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/reports.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/perfume-divisions.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/stock-movement.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/report-footer.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/bootstrap/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/command/core-route.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/transaction-lifecycle.ts", import.meta.url), "utf8"),
  ]);
  for (const command of ["perfume-opening.post", "perfume-lot-consume.post", "perfume-lot-correct.post", "perfume-stock-operation.void"]) {
    assert.match(route, new RegExp(command.replaceAll(".", "\\.")));
  }
  assert.match(commands, /perfumeLotBefore/);
  assert.match(commands, /perfumeLotAfter/);
  assert.match(commands, /decantProductCreated/);
  assert.match(commands, /decantProductBefore/);
  assert.match(commands, /perfumeLotEquals/);
  assert.match(commands, /لا يمكن إلغاء الحركة لأن دفعة التقسيم تغيرت بعدها/);
  assert.match(commands, /inventoryLoss:consumed\.inventoryLoss/);
  const openingStart = commands.indexOf('if (type === "perfume-opening.post")');
  const openingEnd = commands.indexOf('if(type==="perfume-lot-consume.post")', openingStart);
  assert.ok(openingStart >= 0 && openingEnd > openingStart);
  assert.doesNotMatch(commands.slice(openingStart, openingEnd), /financialMovement\(/);
  assert.match(reports, /const netOperatingResult = profit\.profit - expenses - inventoryLoss \+ inventoryGain/);
  assert.match(reports, /performance=overviewPeriodPerformance\(facts,commercial,inventoryLoss,inventoryGain,payroll\.reserveChange\),netOperatingResult=performance\.netOperatingResult/);
  assert.match(reports, /productInventoryValueInWarehouse/);
  assert.match(stockMovement, /decant-consumption/);
  assert.match(stockMovement, /decant-yield-correction/);
  assert.match(footer, /netProfitAfterInventoryLoss/);
  assert.match(bootstrap, /managementKind\(document\)/);
  assert.match(bootstrap, /perfumeAccess/);
  assert.match(ui, /pm.openingHelp/);
  assert.match(ui, /pm.reasonCode/);
  assert.match(ui, /المتبقي الفعلي بالمل/);
  assert.match(ui, /فرق الجرد/);
  assert.match(ui, /divisionLiquidCost/);
  assert.doesNotMatch(ui, /roundedDivisionLiquidCost/);
  assert.match(coreCommands, /transferPerfumeLotStock/);
  assert.match(coreCommands, /perfumeTransferAllocations/);
  assert.match(lifecycle, /reverseDecantTransferLots/);
  assert.match(lifecycle, /applyDecantTransferLots/);
  assert.match(lifecycle, /perfumeTransferAllocations/);
});
