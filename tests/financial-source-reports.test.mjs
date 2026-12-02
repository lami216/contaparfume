import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { SqliteDatabase, ensureDatabaseSchema } from '../lib/sqlite.ts';
import { buildReport, parseReportFilters } from '../lib/reports.ts';

function fixture(t) {
  const db = new SqliteDatabase(new Database(':memory:'));
  t.after(() => db.close());
  ensureDatabaseSchema(db);
  return db;
}

function reportParams(sources, options = {}) {
  const url = new URL('http://local/api/reports?type=financial&from=2026-11-02&to=2026-11-02');
  for (const source of sources) url.searchParams.append('movementSource', source);
  for (const [name, value] of Object.entries(options)) url.searchParams.set(name, String(value));
  return parseReportFilters(url);
}

function movement(id, type, direction, amount, time, extra = {}) {
  return {
    id, type, direction, amount, documentId: id, documentNumber: id,
    occurredAt: `2026-11-02T${time}:00.000Z`, paymentMethod: 'cash', status: 'posted', ...extra,
  };
}

const ids = report => report.rows.map(row => row.id);
const totals = report => [report.summary.incoming, report.summary.outgoing, report.summary.net, report.meta.totalRows];

test('selecting sale and purchase sources includes both and intersects with the existing date, account and direction filters', async t => {
  const db = fixture(t);
  const movements = db.collection('financialMovements');
  await movements.insertMany([
    movement('sale-cash', 'sale', 'in', 120, '08:00'),
    movement('sale-legacy-cash', 'sale:legacy-1', 'in', 15, '09:00'),
    movement('decant-sale-cash', 'decant-sale', 'in', 35, '10:00'),
    movement('purchase-cash', 'purchase', 'out', 30, '11:00'),
    movement('purchase-legacy-cash', 'purchase:legacy-1', 'out', 12, '12:00'),
    movement('decant-purchase-bank', 'decant-purchase', 'out', 25, '13:00', { paymentMethod: 'bank' }),
    movement('expense-cash', 'expense', 'out', 8, '14:00'),
    movement('deposit-cash', 'manual-deposit', 'in', 100, '15:00'),
    movement('prior-day-sale-cash', 'sale', 'in', 200, '16:00', { occurredAt: '2026-11-01T23:59:59.999Z' }),
    movement('voided-sale-cash', 'sale', 'in', 28, '17:00', { status: 'reversed' }),
    movement('reversal-cash', 'sale:reversal', 'out', 28, '18:00', { isReversal: true }),
  ]);

  const before = await movements.find().toArray();
  const unfiltered = await buildReport(db, reportParams([]));
  assert.deepEqual(totals(unfiltered), [270, 75, 195, 8]);
  assert.deepEqual([unfiltered.summary.businessIncoming, unfiltered.summary.businessOutgoing], [170, 75]);

  const sources = ['sale', 'purchase', 'sale'];
  const saleAndPurchase = await buildReport(db, reportParams(sources));
  assert.deepEqual(ids(saleAndPurchase), [
    'decant-purchase-bank', 'purchase-legacy-cash', 'purchase-cash',
    'decant-sale-cash', 'sale-legacy-cash', 'sale-cash',
  ]);
  assert.deepEqual(totals(saleAndPurchase), [170, 67, 103, 6]);

  const onCash = { paymentAccountId: 'cash' };
  const incoming = await buildReport(db, reportParams(sources, { ...onCash, direction: 'in' }));
  assert.deepEqual(ids(incoming), ['decant-sale-cash', 'sale-legacy-cash', 'sale-cash']);
  assert.deepEqual(totals(incoming), [170, 0, 170, 3]);
  const outgoing = await buildReport(db, reportParams(sources, { ...onCash, direction: 'out' }));
  assert.deepEqual(ids(outgoing), ['purchase-legacy-cash', 'purchase-cash']);
  assert.deepEqual(totals(outgoing), [0, 42, -42, 2]);

  const sortedPages = { ...onCash, sortKey: 'occurredAt', sortDirection: 'asc', pageSize: 2, page: 2 };
  const page = await buildReport(db, reportParams(sources, sortedPages));
  assert.deepEqual(ids(page), ['decant-sale-cash', 'purchase-cash']);
  assert.deepEqual(totals(page), [170, 42, 128, 5]);
  assert.equal(page.meta.totalPages, 3);
  const exportRows = await buildReport(db, reportParams(sources, { ...sortedPages, unpaged: true }));
  assert.deepEqual(ids(exportRows), [
    'sale-cash', 'sale-legacy-cash', 'decant-sale-cash', 'purchase-cash', 'purchase-legacy-cash',
  ]);
  assert.deepEqual(exportRows.summary, page.summary);

  const oldTypeFilter = await buildReport(db, reportParams([], { movementType: 'sale' }));
  assert.deepEqual(ids(oldTypeFilter), ids(incoming));
  assert.deepEqual(await movements.find().toArray(), before);
});

test('party, owner, employee, manual and transfer sources use movement provenance without counting overlapping selections twice', async t => {
  const db = fixture(t);
  await db.collection('parties').insertMany([
    { id: 'customer', partyType: 'customer', name: 'Synthetic customer' },
    { id: 'supplier', partyType: 'supplier', name: 'Synthetic archived supplier', isArchived: true },
    { id: 'trader', partyType: 'trader', name: 'Synthetic trader' },
  ]);
  await db.collection('documents').insertMany([
    { id: 'supplier-payment', kind: 'payment', partyId: 'supplier' },
    { id: 'legacy-customer-receipt', kind: 'payment', partyType: 'customer' },
    { id: 'owner-draw', kind: 'expense', ownerId: 'owner' },
  ]);
  await db.collection('financialMovements').insertMany([
    movement('customer-receipt', 'party-receipt', 'in', 45, '08:00', { partyId: 'customer' }),
    movement('customer-payment', 'party-payment', 'out', 10, '08:01', { partyId: 'customer' }),
    movement('supplier-payment', 'party-payment', 'out', 65, '08:02'),
    movement('trader-receipt', 'party-receipt', 'in', 15, '08:03', { partyId: 'trader' }),
    movement('unlinked-party-receipt', 'party-receipt', 'in', 5, '08:04', { partyId: 'unresolved' }),
    movement('legacy-customer-receipt', 'party-receipt', 'in', 18, '08:04'),
    movement('customer-sale', 'sale', 'in', 500, '08:05', { partyId: 'customer' }),
    movement('expense', 'expense', 'out', 12, '08:06'),
    movement('owner-draw', 'expense', 'out', 20, '08:07'),
    movement('manual-deposit', 'manual-deposit', 'in', 40, '08:08'),
    movement('manual-withdrawal', 'manual-withdrawal', 'out', 15, '08:09'),
    movement('employee-deposit', 'employee-payment', 'in', 30, '08:10', { employeeId: 'worker' }),
    movement('employee-withdrawal', 'employee-payment', 'out', 25, '08:11', { employeeId: 'worker' }),
    movement('transfer-out', 'transfer-out', 'out', 50, '08:12'),
    movement('transfer-in', 'transfer-in', 'in', 50, '08:13', { paymentMethod: 'bank' }),
    movement('opening', 'opening-balance', 'in', 250, '08:14'),
    movement('opening-correction', 'opening-balance-correction', 'out', 8, '08:15'),
    movement('legacy-correction', 'balance-correction', 'in', 4, '08:16'),
    movement('unknown', 'legacy-unknown', 'in', 2, '08:17'),
  ]);

  const report = (sources, options) => buildReport(db, reportParams(sources, options));
  const parties = await report(['customer', 'supplier', 'trader']);
  assert.deepEqual(ids(parties), ['legacy-customer-receipt', 'trader-receipt', 'supplier-payment', 'customer-payment', 'customer-receipt']);
  assert.deepEqual(totals(parties), [78, 75, 3, 5]);
  assert.deepEqual(ids(await report(['supplier'])), ['supplier-payment']);
  assert.deepEqual(ids(await report(['other'])), ['unknown', 'unlinked-party-receipt']);

  const expensesWithOwner = await report(['expense', 'owner']);
  assert.deepEqual(ids(expensesWithOwner), ['owner-draw', 'expense']);
  assert.deepEqual(totals(expensesWithOwner), [0, 32, -32, 2]);
  assert.deepEqual(ids(await report(['owner'])), ['owner-draw']);

  const cashSources = await report(['manual-deposit', 'manual-withdrawal', 'employee', 'transfer', 'opening-balance']);
  assert.deepEqual(ids(cashSources), [
    'legacy-correction', 'opening-correction', 'opening', 'transfer-in', 'transfer-out',
    'employee-withdrawal', 'employee-deposit', 'manual-withdrawal', 'manual-deposit',
  ]);
  assert.deepEqual(totals(cashSources), [374, 98, 276, 9]);
  assert.deepEqual([cashSources.summary.businessIncoming, cashSources.summary.businessOutgoing], [30, 25]);
  const cashOutgoing = await report(['manual-deposit', 'manual-withdrawal', 'employee'], { direction: 'out' });
  assert.deepEqual(ids(cashOutgoing), ['employee-withdrawal', 'manual-withdrawal']);
  assert.deepEqual(totals(cashOutgoing), [0, 40, -40, 2]);
});

test('financial movement source values are opt-in and unknown source names are rejected', () => {
  assert.equal(reportParams([]).movementSources, undefined);
  assert.deepEqual(reportParams(['sale', 'purchase', 'sale']).movementSources, ['sale', 'purchase']);
  assert.throws(() => reportParams(['sale', 'invalid-source']), /مصدر الحركة المالية غير صالح/);
});
