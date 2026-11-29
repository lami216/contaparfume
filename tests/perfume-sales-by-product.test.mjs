import assert from 'node:assert/strict';
import test from 'node:test';
import { sqliteHarness } from './sqlite-harness.mjs';
import { execute } from '../app/api/command/route.ts';
import { buildReport, parseReportFilters } from '../lib/reports.ts';
import { buildReportFooterMetrics } from '../app/report-footer.ts';
import { createNativeBackup, parseAndValidateBackup, restoreNativeBackup } from '../lib/backup.ts';

const near = (actual, expected, label) => assert(Math.abs(actual - expected) < 1e-8, `${label}: ${actual} vs ${expected}`);
async function fixture(t) {
  const h = await sqliteHarness(); t.after(() => h.close()); await h.reset(); const db = h.db;
  await db.collection('warehouses').insertOne({ id: 'w', name: 'Synthetic sales warehouse', isSalesDefault: true });
  await db.collection('paymentAccounts').insertOne({ id: 'cash', code: 'cash', name: 'Synthetic cash', isActive: true, balance: 10000, openingBalance: 10000 });
  await db.collection('products').insertMany([
    { id: 'full', name: 'Synthetic source perfume', sku: 'source', perfumeForm: 'full', stocks: { w: 2 }, openingCost: 10000, lastPurchaseCost: 10000, piecePrice: 15000 },
    { id: 'b10', name: 'Synthetic10ml bottle', sku: 'glass', perfumeForm: 'bottle', decantSizeMl: 10, stocks: { w: 20 }, openingCost: 30, lastPurchaseCost: 30 },
    { id: 'ordinary', name: 'Synthetic ordinary article', sku: 'ordinary', stocks: { w: 5 }, openingCost: 20, lastPurchaseCost: 20, piecePrice: 50 },
  ]);
  const run = body => db.transaction(session => execute(db, session, body));
  await run({ type: 'perfume-split.post', sourceProductId: 'full', warehouseId: 'w', volumeMl: 100, priceBasisMl: 10, salePrice: 1500 });
  const product = await db.collection('products').findOne({ perfumeForm: 'decant' }), productId = product.id, lotId = product.perfumeLots[0].id;
  const bottled = await run({ type: 'decant-sale.post', paymentMethod: 'cash', lines: [{ productId, bottleProductId: 'b10', quantity: 2, unitPrice: 1500 }] });
  const remainder = await run({ type: 'perfume-remainder-sale.post', productId, lotId, warehouseId: 'w', quantityMl: 5.5, totalPrice: 900, paymentMethod: 'cash' });
  const ordinary = await run({ type: 'sale.post', warehouseId: 'w', paymentMethod: 'cash', lines: [{ productId: 'ordinary', quantity: 2, piecePrice: 50 }] });
  const report = extra => buildReport(db, { ...parseReportFilters(new URL('http://local/?type=sales&allTime=true&unpaged=true&groupBy=product')), ...extra });
  const state = () => Promise.all(['products', 'documents', 'financialMovements', 'stockMovements', 'paymentAccounts', 'parties', 'auditEvents'].map(name => db.collection(name).find().toArray()));
  return { db, run, report, state, productId, lotId, bottled, remainder, ordinary };
}

test('native bottled decants and remainder sales share one product identity and ml quantity while ordinary pieces stay separate', async t => {
  const f = await fixture(t), before = await f.state(), report = await f.report();
  assert.equal(report.rows.length, 2);
  const liquid = report.rows.find(row => row.productId === f.productId), pieces = report.rows.find(row => row.productId === 'ordinary');
  assert.deepEqual([liquid.quantityUnit, liquid.quantity, liquid.revenue], ['ml', 25.5, 3900]);
  assert.deepEqual([pieces.quantityUnit, pieces.quantity, pieces.revenue], ['piece', 2, 100]);
  assert.deepEqual([report.summary.soldProducts, report.summary.soldPieces, report.summary.soldMl, report.summary.soldQuantity, report.summary.netSales], [2, 2, 25.5, 0, 4000]);
  assert.equal(report.summary.hasVolumeUnits, true); assert.equal(report.summary.hasPieceUnits, true);
  near(report.summary.cost, 2650, 'Glass costs and saved liquid COGS remain in the existing monetary basis');
  near(report.summary.profit, 1350, 'Grouping never revalues perfume or ordinary sales');
  const invoice = await f.report({ groupBy: 'invoice' });
  assert.equal(invoice.rows.length, 3); assert.equal('soldMl' in invoice.summary, false);
  for (const key of Object.keys(invoice.summary)) assert.deepEqual(report.summary[key], invoice.summary[key], key);
  const footer = buildReportFooterMetrics({ type: 'sales', result: report, salesByProduct: true });
  assert.deepEqual(footer.map(metric => metric.key), ['soldProducts', 'soldPieces', 'soldMl', 'netSales']);
  assert.deepEqual(footer.map(metric => metric.value), [2, 2, 25.5, 4000]);
  assert(!footer.some(metric => metric.format === 'percent'));
  assert.deepEqual(await f.state(), before, 'Sales grouping and both summaries do not change lots, glass, stock, cash, debt, documents or audit');
});

test('unit-aware product/category/account filters and complete exports retain the same source scope', async t => {
  const f = await fixture(t), product = await f.db.collection('products').findOne({ id: f.productId });
  const liquid = await f.report({ productId: f.productId, paymentAccountId: 'cash', pageSize: 1, unpaged: false });
  assert.deepEqual([liquid.summary.soldProducts, liquid.summary.soldPieces, liquid.summary.soldMl, liquid.summary.soldQuantity], [1, 0, 25.5, 25.5]);
  assert.deepEqual(buildReportFooterMetrics({ type: 'sales', result: liquid, salesByProduct: true }).map(metric => metric.key), ['soldProducts', 'soldMl', 'netSales']);
  const category = await f.report({ categoryId: product.categoryId, productId: f.productId });
  assert.deepEqual(category.rows, liquid.rows); assert.equal(category.summary.netSales, 3900);
  const ordinary = await f.report({ productId: 'ordinary' });
  assert.deepEqual(buildReportFooterMetrics({ type: 'sales', result: ordinary, salesByProduct: true }).map(metric => metric.key), ['soldProducts', 'soldQuantity', 'netSales']);
  assert.equal((await f.report({ productId: f.productId, paymentAccountId: 'not-this-account' })).rows.length, 0);
  const full = await f.report({ pageSize: 1, unpaged: false }), exported = await f.report({ pageSize: 1, unpaged: true });
  assert.equal(full.rows.length, 1); assert.equal(full.meta.totalRows, 2); assert.equal(exported.rows.length, 2);
  assert.deepEqual(exported.summary, full.summary);
});

test('voiding actual remainder and bottled sources removes only their saved quantities and values', async t => {
  const f = await fixture(t);
  await f.run({ type: 'perfume-remainder-sale.void', documentId: f.remainder, expectedRevision: 0 });
  const afterRemainder = await f.report();
  assert.deepEqual([afterRemainder.summary.soldMl, afterRemainder.summary.soldPieces, afterRemainder.summary.netSales], [20, 2, 3100]);
  await f.run({ type: 'decant-sale.void', documentId: f.bottled });
  const afterBottled = await f.report();
  assert.equal(afterBottled.rows.length, 1); assert.equal(afterBottled.rows[0].productId, 'ordinary');
  assert.deepEqual([afterBottled.summary.soldMl, afterBottled.summary.soldPieces, afterBottled.summary.netSales], [0, 2, 100]);
  const liquid = await f.db.collection('products').findOne({ id: f.productId });
  assert.equal(liquid.stocks.w, 100); assert.equal(liquid.perfumeLots[0].liquidUnitCost, 100);
});

test('historical signed decant returns retain ml identity and source snapshot amounts without a new return workflow', async t => {
  const f = await fixture(t), original = await f.db.collection('documents').findOne({ id: f.bottled });
  await f.db.collection('documents').insertOne({
    id: 'synthetic-legacy-return', number: 'SYN-RETURN', kind: 'return', status: 'posted', legacyKey: 'synthetic-legacy-return',
    parentDocumentId: f.bottled, occurredAt: original.occurredAt, businessDate: original.businessDate, paymentMethod: 'cash', total: 1500, paidTotal: 1500,
    lines: [{ id: 'returned-bottle', productId: f.productId, description: original.lines[0].description, quantity: 1, fillMl: 10, liquidQuantityMl: 10, unitPrice: 1500, lineTotal: 1500, costAtSale: 1030, grossProfit: 470 }],
  });
  const before = await f.state(), report = await f.report(), row = report.rows.find(item => item.productId === f.productId);
  assert.deepEqual([row.quantityUnit, row.quantity, row.revenue], ['ml', 15.5, 2400]);
  assert.deepEqual([report.summary.soldMl, report.summary.soldPieces, report.summary.netSales], [15.5, 2, 2500]);
  near(report.summary.cost, 1620, 'Signed return uses its preserved total COGS');
  assert.deepEqual(await f.state(), before, 'Legacy return reporting does not replay old stock/cash or enable a new return command');
});

test('native backup roundtrip preserves combined perfume report quantities, fixed lots and saved sales costs', async t => {
  const f = await fixture(t), before = await f.report(), backup = parseAndValidateBackup(JSON.stringify(await createNativeBackup(f.db)));
  await f.db.transaction(session => restoreNativeBackup(f.db, backup, session));
  assert.deepEqual(await f.report(), before);
  assert.equal((await f.db.collection('products').findOne({ id: f.productId })).perfumeLots[0].liquidUnitCost, 100);
});
