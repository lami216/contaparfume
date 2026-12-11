import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { SqliteDatabase, ensureDatabaseSchema } from '../lib/sqlite.ts';
import { buildReport, parseReportFilters } from '../lib/reports.ts';
import { execute } from '../app/api/command/route.ts';
import { filterFinancialMovements, filterTransfers } from '../app/bank-filters.ts';
import { FINANCIAL_MOVEMENT_SOURCES, NO_FINANCIAL_MOVEMENT_SOURCES } from '../app/report-types.ts';

function fixture(t) {
  const db = new SqliteDatabase(new Database(':memory:'));
  t.after(() => db.close());
  ensureDatabaseSchema(db);
  return db;
}

const origin = 'http://127.0.0.1:3481';

function reportUrl(sources, options = {}) {
  const url = new URL(origin + '/api/reports?type=financial&from=2026-11-02&to=2026-11-02');
  for (const source of sources) url.searchParams.append('movementSource', source);
  for (const [name, value] of Object.entries(options)) url.searchParams.set(name, String(value));
  return url;
}

const reportParams = (sources, options) => parseReportFilters(reportUrl(sources, options));

function movement(id, type, direction, amount, time, extra = {}) {
  return {
    id, type, direction, amount, documentId: id, documentNumber: id,
    occurredAt: `2026-11-02T${time}:00.000Z`, paymentMethod: 'cash', status: 'posted', ...extra,
  };
}

const ids = report => report.rows.map(row => row.id);
const totals = report => [report.summary.incoming, report.summary.outgoing, report.summary.net, report.meta.totalRows];

test('financial expense rows show the category as the party, with historical and empty fallbacks', async t => {
  withTimezone(t, 'UTC');
  const db = fixture(t);
  await db.collection('expenseCategories').insertMany([
    { id: 'utilities', name: 'Electricity' },
    { id: 21, name: 'Archived supplies', isArchived: true },
  ]);
  await db.collection('documents').insertMany([
    { id: 'utilities-expense', kind: 'expense', expenseCategoryId: 'utilities', expenseCategoryName: 'Old category label' },
    { id: 'supplies-expense', kind: 'expense', expenseCategoryId: '21' },
    { id: 'imported-expense', kind: 'expense', expenseCategoryName: 'Imported category' },
    { id: 'uncategorized-expense', kind: 'expense', expenseCategoryId: null },
  ]);
  await db.collection('financialMovements').insertMany([
    movement('utilities-expense', 'expense', 'out', 25, '09:00'),
    movement('supplies-expense', 'expense', 'out', 10, '10:00'),
    movement('imported-expense', 'expense', 'out', 15, '11:00'),
    movement('uncategorized-expense', 'expense', 'out', 5, '12:00', { partyName: 'Old payee' }),
    movement('sale', 'sale', 'in', 60, '13:00', { partyName: 'Customer' }),
  ]);

  const expenses = await buildReport(db, reportParams(['expense'], { unpaged: true }));
  assert.deepEqual(expenses.rows.map(row => row.party), ['', 'Imported category', 'Archived supplies', 'Electricity']);
  assert.deepEqual(totals(expenses), [0, 55, -55, 4]);
  const all = await buildReport(db, reportParams([]));
  assert.equal(all.rows[0].party, 'Customer');
});

function withTimezone(t, timezone) {
  const previous = process.env.TZ;
  process.env.TZ = timezone;
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
}

test('selecting sale and purchase sources includes both and intersects with the existing date, account and direction filters', async t => {
  withTimezone(t, 'UTC');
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

test('clearing all financial sources yields an empty report and export while leaving the all-sources default intact', async t => {
  withTimezone(t, 'UTC');
  const db = fixture(t);
  const movements = db.collection('financialMovements');
  await movements.insertMany([
    movement('sale-cash', 'sale', 'in', 120, '09:00'),
    movement('supplier-payment-cash', 'party-payment', 'out', 30, '10:00', { partyType: 'supplier' }),
    movement('legacy-other-cash', 'legacy-unknown', 'in', 5, '11:00'),
    movement('sale-bank', 'sale', 'in', 55, '12:00', { paymentMethod: 'bank' }),
  ]);

  const accountAndDirection = { paymentAccountId: 'cash', direction: 'in' };
  const report = (sources, options) => buildReport(db, reportParams(sources, { ...accountAndDirection, ...options }));
  const none = [NO_FINANCIAL_MOVEMENT_SOURCES];
  const empty = await report(none);
  assert.deepEqual(ids(empty), []);
  assert.deepEqual(totals(empty), [0, 0, 0, 0]);
  assert.equal(empty.meta.totalPages, 1);
  assert(Object.values(empty.summary).every(value => value === 0));

  const emptyExport = await report(none, { unpaged: true });
  assert.deepEqual(ids(emptyExport), []);
  assert.deepEqual(emptyExport.summary, empty.summary);
  assert.equal(emptyExport.meta.totalRows, 0);

  const saleOnly = await report(['sale']);
  assert.deepEqual(ids(saleOnly), ['sale-cash']);
  assert.deepEqual(totals(saleOnly), [120, 0, 120, 1]);

  const all = await report([]);
  assert.deepEqual(ids(all), ['legacy-other-cash', 'sale-cash']);
  assert.deepEqual(totals(all), [125, 0, 125, 2]);
  assert.deepEqual(await report(FINANCIAL_MOVEMENT_SOURCES), all);
});

test('bank movements and financial reports use the visible local day for actual timestamps while retaining an expense or payroll accounting day', async t => {
  withTimezone(t, 'Europe/Paris');
  const db = fixture(t);
  const rows = [
    movement('sale-at-local-midnight', 'sale', 'in', 40, '23:00', { occurredAt: '2026-11-01T23:00:00.000Z' }),
    movement('transfer-before-local-midnight', 'transfer-in', 'in', 20, '22:59', { occurredAt: '2026-11-02T22:59:59.999Z' }),
    movement('purchase-at-next-local-midnight', 'purchase', 'out', 70, '23:00'),
    movement('expense-on-selected-day', 'expense', 'out', 10, '23:20', { businessDate: '2026-11-02' }),
    movement('payroll-on-selected-day', 'employee-payment', 'out', 25, '23:45', { businessDate: '2026-11-02' }),
    movement('legacy-expense-on-prior-day', 'expense', 'out', 5, '23:45', { occurredAt: '2026-11-01T23:45:00.000Z' }),
  ];
  await db.collection('financialMovements').insertMany(rows);
  const period = { from: '2026-11-02', to: '2026-11-02' };
  const expected = ['sale-at-local-midnight', 'transfer-before-local-midnight', 'expense-on-selected-day', 'payroll-on-selected-day'].sort();
  assert.deepEqual(filterFinancialMovements(rows, period, 'cash').map(row => row.id).sort(), expected);
  assert.equal(filterTransfers([
    { occurredAt: rows[1].occurredAt, fromAccountId: 'source', toAccountId: 'cash' },
    { occurredAt: rows[2].occurredAt, fromAccountId: 'source', toAccountId: 'cash' },
  ], period, 'source', 'cash').length, 1);

  const all = await buildReport(db, reportParams([], { ...period, paymentAccountId: 'cash' }));
  assert.deepEqual(ids(all).sort(), expected);
  assert.deepEqual(totals(all), [60, 35, 25, 4]);
  const selected = await buildReport(db, reportParams(['sale', 'purchase'], { ...period, paymentAccountId: 'cash', direction: 'in', movementType: 'sale' }));
  assert.deepEqual(ids(selected), ['sale-at-local-midnight']);
  const next = await buildReport(db, reportParams([], { from: '2026-11-03', to: '2026-11-03' }));
  assert.deepEqual(ids(next), ['purchase-at-next-local-midnight']);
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
  assert.deepEqual(reportParams([NO_FINANCIAL_MOVEMENT_SOURCES]).movementSources, []);
  assert.deepEqual(reportParams(['sale', 'purchase', 'sale']).movementSources, ['sale', 'purchase']);
  assert.throws(() => reportParams([NO_FINANCIAL_MOVEMENT_SOURCES, 'sale']), /مصدر الحركة المالية غير صالح/);
  assert.throws(() => reportParams(['']), /مصدر الحركة المالية غير صالح/);
  assert.throws(() => reportParams(['sale', 'invalid-source']), /مصدر الحركة المالية غير صالح/);
});

test('native legacy backup restore retains sales for the selected bank and old supplier payments in the financial reports', async t => {
  const environment = {
    NODE_ENV: 'test',
    ALKARNA_DESKTOP: '1',
    ALKARNA_DATABASE_PATH: ':memory:',
    ALKARNA_TEST_LICENSE_BYPASS: '1',
  };
  const previous = Object.keys(environment).map(key => [key, process.env[key]]);
  Object.assign(process.env, environment);
  const { getDatabase, closeDatabase } = await import('../lib/sqlite.ts');
  closeDatabase();
  t.after(() => {
    closeDatabase();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const { createNativeBackup } = await import('../lib/backup.ts');
  const { POST: restore } = await import('../app/api/settings/restore/route.ts');
  const { GET: report } = await import('../app/api/reports/route.ts');
  const db = getDatabase();
  const backup = await createNativeBackup(db);
  const bank = { id: 'account-legacy-bank', code: 'legacy-bank', name: 'Test bank', balance: 275, isActive: true };
  const collidingBank = { id: 'account-colliding-bank', code: 'account-cash', name: 'Test conflicting bank code', balance: 0, isActive: true };
  const legacySupplierId = 'supplier-legacy-reference';
  const modernSupplierId = 'supplier-current-reference';
  const selectedBank = { paymentAccountId: bank.id };
  backup.collections.paymentAccounts.push(bank, collidingBank);
  backup.collections.parties.push(
    { _id: legacySupplierId, name: 'Test legacy supplier', receivable: 0, payable: 15 },
    { id: modernSupplierId, partyType: 'supplier', name: 'Test current supplier', receivable: 0, payable: 20 },
  );
  backup.collections.documents.push(
    {
      id: 'legacy-supplier-purchase', number: 'legacy-supplier-purchase', kind: 'purchase', partyId: legacySupplierId,
      occurredAt: '2026-11-01T10:00:00.000Z', paymentMethod: 'note', status: 'posted', lines: [],
      total: 40, dueTotal: 40, paidTotal: 0, cashAmount: 0,
    },
    {
      id: 'modern-supplier-purchase', number: 'modern-supplier-purchase', kind: 'purchase', partyId: modernSupplierId,
      occurredAt: '2026-11-02T12:00:00.000Z', paymentMethod: 'note', status: 'posted', lines: [],
      total: 20, dueTotal: 20, paidTotal: 0, cashAmount: 0,
    },
  );
  backup.collections.financialMovements.push(
    movement('legacy-sale', 'sale', 'in', 150, '08:00', { paymentMethod: bank.code }),
    movement('current-sale', 'sale', 'in', 100, '09:00', { paymentMethod: bank.id }),
    movement('cash-sale', 'sale', 'in', 60, '10:00', { paymentMethod: 'account-cash' }),
    movement('legacy-supplier-payment', 'party-payment', 'out', 25, '11:00', { paymentMethod: bank.id, partyId: legacySupplierId }),
  );
  for (const row of backup.collections.financialMovements) {
    backup.collections.documents.push({
      id: row.documentId, number: row.documentId, kind: row.type === 'sale' ? 'sale' : 'payment',
      occurredAt: row.occurredAt, paymentMethod: row.paymentMethod, status: 'posted', lines: [],
      total: row.amount, paidTotal: row.amount, cashAmount: row.amount, dueTotal: 0,
      ...(row.partyId ? { partyId: row.partyId, partyCashDirection: 'pay' } : {}),
    });
  }
  const restored = await restore(new Request(origin + '/api/settings/restore', {
    method: 'POST', headers: { Origin: origin, Host: '127.0.0.1:3481', 'Content-Type': 'application/json' },
    body: JSON.stringify(backup),
  }));
  const restoreBody = await restored.json();
  assert.equal(restored.status, 200, JSON.stringify(restoreBody));
  assert.equal(restoreBody.restored, true);
  assert.equal((await db.collection('parties').findOne({ _id: legacySupplierId })).partyType, 'supplier');
  assert.equal((await db.collection('financialMovements').findOne({ id: 'legacy-sale' })).paymentMethod, bank.code);

  const read = async (sources, options) => {
    const response = await report(new Request(reportUrl(sources, options)));
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body;
  };
  await t.test('selecting the bank includes sales paid under its current ID and its old code', async () => {
    assert.deepEqual(totals(await read(['sale'])), [310, 0, 310, 3]);
    const sales = await read(['sale'], { ...selectedBank, direction: 'in' });
    assert.deepEqual(ids(sales), ['current-sale', 'legacy-sale']);
    assert.deepEqual(totals(sales), [250, 0, 250, 2]);
  });
  await t.test('a current account ID takes precedence when a different bank shares that value as its code', async () => {
    assert.deepEqual(ids(await read(['sale'], { paymentAccountId: 'account-cash' })), ['cash-sale']);
    assert.deepEqual(ids(await read(['sale'], { paymentAccountId: collidingBank.id })), []);
  });
  await t.test('the saved supplier payment appears under suppliers and leaves the Other category', async () => {
    const suppliers = await read(['supplier'], { ...selectedBank, direction: 'out' });
    assert.deepEqual(ids(suppliers), ['legacy-supplier-payment']);
    assert.deepEqual(totals(suppliers), [0, 25, -25, 1]);
    assert.deepEqual(ids(await read(['other'], selectedBank)), []);
  });
  await t.test('combining legacy sources gives the same exact bank totals for pages and export', async () => {
    const sources = ['sale', 'supplier'];
    const page = await read(sources, { ...selectedBank, pageSize: 1 });
    const exportRows = await read(sources, { ...selectedBank, unpaged: true });
    assert.deepEqual(ids(page), ['legacy-supplier-payment']);
    assert.deepEqual(ids(exportRows), ['legacy-supplier-payment', 'current-sale', 'legacy-sale']);
    assert.deepEqual(totals(page), [250, 25, 225, 3]);
    assert.deepEqual(exportRows.summary, page.summary);
  });
  await t.test('supplier statements include an old supplier and its payment individually and across all suppliers', async () => {
    const scope = { type: 'party-ledger', partyType: 'supplier' };
    const supplier = await read([], { ...scope, partyId: legacySupplierId });
    assert.deepEqual(ids(supplier), ['legacy-supplier-payment']);
    const [payment] = supplier.rows;
    assert.deepEqual([payment.partyId, payment.movementCode], [legacySupplierId, 'party-payment']);
    assert.deepEqual([payment.balanceBefore, payment.balanceChange, payment.balanceAfter], [-40, 25, -15]);
    assert.deepEqual([
      supplier.summary.openingBalance, supplier.summary.closingBalance, supplier.summary.currentBalance,
      supplier.summary.paidTotal, supplier.summary.unreconciledAccounts,
    ], [-40, -15, -15, 25, 0]);

    const allSuppliers = await read([], scope);
    assert.deepEqual(ids(allSuppliers), ['modern-supplier-purchase', 'legacy-supplier-payment']);
    assert.deepEqual(allSuppliers.rows.find(row => row.partyId === legacySupplierId), payment);
    assert.deepEqual([
      allSuppliers.summary.partyCount, allSuppliers.summary.openingBalance, allSuppliers.summary.closingBalance,
      allSuppliers.summary.paidTotal, allSuppliers.summary.closingPayable, allSuppliers.summary.unreconciledAccounts,
    ], [2, -40, -35, 25, 35, 0]);
    const modernSupplier = await read([], { ...scope, partyId: modernSupplierId });
    assert.deepEqual(ids(modernSupplier), ['modern-supplier-purchase']);
    assert.deepEqual([modernSupplier.summary.closingBalance, modernSupplier.summary.paidTotal], [-20, 0]);
  });
});

test('financial notes show credit invoices and actual outstanding party balances after payments', async t => {
  withTimezone(t, 'UTC');
  const db = fixture(t);
  const command = body => db.transaction(session => execute(db, session, body));
  await db.collection('warehouses').insertOne({ _id: 'shop', name: 'Shop', isSalesDefault: true });
  await db.collection('products').insertOne({ id: 'item', name: 'Product', sku: 'PRODUCT', pieceCost: 50, piecePrice: 100, stocks: {} });
  await db.collection('parties').insertMany([
    { id: 'customer', name: 'Customer', partyType: 'customer', receivable: 0, payable: 0 },
    { id: 'supplier', name: 'Supplier', partyType: 'supplier', receivable: 0, payable: 0 },
  ]);
  await db.collection('paymentAccounts').updateOne({ code: 'cash' }, { $set: { isActive: true, balance: 1000 } });

  const totals = async options => {
    const filters = reportParams([], { movementMode: 'notes', ...options });
    return buildReport(db, filters);
  };
  const form = { warehouseId: 'shop', businessDate: '2026-11-02' };
  const purchase = await command({ ...form, type: 'purchase.post', partyId: 'supplier', paymentMethod: 'note',
    lines: [{ productId: 'item', quantity: 10, unitPrice: 50 }] });
  const sale = await command({ ...form, type: 'sale.post', partyId: 'customer', paymentMethod: 'note',
    lines: [{ productId: 'item', quantity: 3, piecePrice: 100 }] });
  const cashSale = await command({ ...form, type: 'sale.post', paymentMethod: 'cash',
    lines: [{ productId: 'item', quantity: 1, piecePrice: 95 }] });
  await db.collection('documents').updateOne({ id: cashSale }, { $set: { note: 'A cash invoice can have a text note' } });
  await command({ type: 'party-cash.post', partyId: 'customer', direction: 'receive', amount: 125, paymentMethod: 'cash' });
  await command({ type: 'party-cash.post', partyId: 'supplier', direction: 'pay', amount: 80, paymentMethod: 'cash' });

  const parsed = reportParams(['none'], { movementMode: 'notes', paymentAccountId: 'bank', movementType: 'expense' });
  assert.equal(parsed.movementSources, undefined);
  assert.equal(parsed.paymentAccountId, undefined);
  assert.equal(parsed.movementType, undefined);
  const report = await buildReport(db, parsed);
  assert.deepEqual(report.summary, { periodReceivable: 300, periodPayable: 500, receivable: 175, payable: 420 });
  assert.deepEqual(new Set(ids(report)), new Set([sale, purchase]));
  assert.deepEqual(report.rows.map(row => [row.businessDate, row.paymentMethod]), [['2026-11-02', undefined], ['2026-11-02', undefined]]);
  const saleRow = report.rows.find(row => row.id === sale);
  assert.deepEqual([saleRow.documentId, saleRow.party, saleRow.incoming, saleRow.outgoing], [sale, 'Customer', 300, 0]);


  const incoming = await totals({ direction: 'in' });
  assert.deepEqual(ids(incoming), [sale]);
  assert.deepEqual(incoming.summary, { periodReceivable: 300, periodPayable: 0, receivable: 175, payable: 420 });
  const outgoing = await totals({ direction: 'out', unpaged: true });
  assert.deepEqual(ids(outgoing), [purchase]);
  assert.deepEqual(outgoing.summary, { periodReceivable: 0, periodPayable: 500, receivable: 175, payable: 420 });

  const voidedSale = await command({ ...form, type: 'sale.post', partyId: 'customer', paymentMethod: 'note',
    lines: [{ productId: 'item', quantity: 1, piecePrice: 100 }] });
  await command({ type: 'sale.void', documentId: voidedSale });
  assert.deepEqual(await totals(), report);
  const wrongDay = await totals({ from: '2026-11-01', to: '2026-11-01' });
  assert.deepEqual(wrongDay.rows, []);
  assert.deepEqual(wrongDay.summary, { periodReceivable: 0, periodPayable: 0, receivable: 175, payable: 420 });
  const normal = await buildReport(db, reportParams([], { allTime: true }));
  assert.ok(ids(normal).length >= 3);
  assert.ok(normal.rows.every(row => row.documentId !== sale && row.documentId !== purchase));
});

test('financial notes handle legacy partial invoices and include full totals before paging and export', async t => {
  withTimezone(t, 'UTC');
  const db = fixture(t);
  const occurredAt = '2026-11-02T14:00:00.000Z';
  await db.collection('parties').insertOne({ id: 'legacy-trader', name: 'Trader', partyType: 'trader', receivable: 0, payable: 10 });
  await db.collection('documents').insertMany([
    { id: 'legacy-sale', number: '10', kind: 'decant-sale', status: 'posted', occurredAt, dueTotal: 30, total: 60, paidTotal: 30, paymentMethod: 'cash', partyId: 'legacy-trader', note: '  Partial legacy sale  ' },
    { id: 'legacy-purchase', number: '11', kind: 'decant-purchase', status: 'posted', occurredAt, dueTotal: 40, total: 40, paymentMethod: 'note', partyId: 'legacy-trader' },
    { id: 'legacy-void', kind: 'sale', status: 'voided', occurredAt, dueTotal: 100, paymentMethod: 'note', partyId: 'legacy-trader' },
    { id: 'opening', kind: 'party-opening', status: 'posted', occurredAt, dueTotal: 20, partyId: 'legacy-trader' },
  ]);
  const options = { movementMode: 'notes', sortKey: 'outgoing', sortDirection: 'desc', pageSize: 1 };
  const report = await buildReport(db, reportParams([], options));
  const exported = await buildReport(db, reportParams([], { ...options, unpaged: true }));
  assert.deepEqual(ids(report), ['legacy-purchase']);
  assert.deepEqual(ids(exported), ['legacy-purchase', 'legacy-sale']);
  assert.equal(exported.rows[1].description, 'Partial legacy sale');
  assert.equal(report.meta.totalRows, 2);
  assert.deepEqual(report.summary, { periodReceivable: 30, periodPayable: 40, receivable: 0, payable: 10 });
  assert.deepEqual(exported.summary, report.summary);
});
