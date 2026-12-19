import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { SqliteDatabase, ensureDatabaseSchema } from '../lib/sqlite.ts';
import { buildReport, parseReportFilters } from '../lib/reports.ts';

function fixture(t) {
  const db = new SqliteDatabase(new Database(':memory:'));
  ensureDatabaseSchema(db);
  const previous = process.env.TZ;
  process.env.TZ = 'UTC';
  t.after(() => {
    db.close();
    if (previous == null) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  return db;
}

function statement(db, options = {}) {
  const url = new URL('http://localhost/api/reports?type=financial&from=2026-12-18&to=2026-12-18');
  for (const [key, value] of Object.entries(options)) url.searchParams.set(key, String(value));
  return buildReport(db, parseReportFilters(url));
}
const values = report => report.rows.map(row => [row.id, row.balanceBefore, row.balanceChange, row.balanceAfter]);
const time = (day, hm) => '2026-12-' + day + 'T' + hm + ':00.000Z';
const movement = (id, type, delta, occurredAt, extra = {}) => ({
  id, type, documentId: id, documentNumber: id, paymentMethod: 'cash', direction: delta > 0 ? 'in' : 'out',
  amount: Math.abs(delta), occurredAt, ...extra,
});
const ascending = { sortKey: 'occurredAt', sortDirection: 'asc' };

test('running balances include hidden movements and prior cash but exclude voids and later days', async t => {
  const db = fixture(t);
  await db.collection('paymentAccounts').updateOne({ code: 'cash' }, { $set: { openingBalance: 110, balance: 153 } });
  const collection = db.collection('financialMovements');
  await collection.insertMany([
    movement('open', 'opening-balance', 100, time(17, '09:00')),
    movement('correct', 'opening-balance-correction', 10, time(17, '10:00')),
    movement('previous', 'purchase', -30, time(17, '11:00')),
    movement('sale-a', 'sale:old', 40, time(18, '09:00')),
    movement('expense', 'expense', -12, time(18, '10:00'), { paymentMethod: 'account-cash' }),
    movement('old-version', 'sale', 99, time(18, '10:10'), { status: 'reversed' }),
    movement('undo', 'sale:reversal', -99, time(18, '10:20'), { isReversal: true }),
    movement('reversal-ref', 'sale', -5, time(18, '10:30'), { reversalOfMovementId: 'old-version' }),
    movement('sale-b', 'sale', 25, time(18, '11:00'), { paymentMethod: 'account-cash' }),
    movement('later', 'manual-deposit', 20, time(19, '09:00')),
  ]);
  const before = await collection.find().toArray();
  const first = ['sale-a', 80, 40, 120], expense = ['expense', 120, -12, 108], last = ['sale-b', 108, 25, 133];
  assert.deepEqual(values(await statement(db)), [last, expense, first]);
  const selected = { paymentAccountId: 'cash', movementSource: 'sale', direction: 'in' };
  const page = await statement(db, { ...selected, ...ascending, pageSize: 1, page: 2 });
  assert.deepEqual(values(page), [last]);
  assert.equal(page.meta.totalRows, 2);
  assert.equal(page.summary.incoming, 65);
  assert.equal(page.summary.outgoing, 0);
  const exported = await statement(db, { ...selected, ...ascending, unpaged: true });
  assert.deepEqual(values(exported), [first, last]);
  assert.deepEqual(exported.summary, page.summary);
  assert.deepEqual(values(await statement(db, { movementType: 'expense' })), [expense]);
  assert.deepEqual(values(await statement(db, { sortKey: 'balanceChange' })), [expense, last, first]);
  assert.deepEqual(values(await statement(db, { sortKey: 'balanceBefore' })), [first, last, expense]);
  assert.deepEqual(values(await statement(db, { sortKey: 'balanceAfter' })), [expense, first, last]);
  assert.deepEqual(values(await statement(db, { ...ascending, allTime: true })), [
    ['open', 0, 100, 100], ['correct', 100, 10, 110], ['previous', 110, -30, 80],
    first, expense, last, ['later', 133, 20, 153],
  ]);
  assert.deepEqual(await collection.find().toArray(), before);
});

test('transfer sides and split tenders keep distinct account balances and original cash totals', async t => {
  const db = fixture(t);
  await db.collection('paymentAccounts').updateOne({ code: 'cash' }, { $set: { balance: 75 } });
  await db.collection('paymentAccounts').updateOne({ code: 'bankily' }, { $set: { balance: 115, isArchived: true } });
  const outgoing = time(18, '11:00'), saleTime = time(18, '12:00');
  await db.collection('accountTransfers').insertOne({ id: 'x', fromAccountId: 'account-cash', toAccountId: 'account-bankily', note: 'Move' });
  await db.collection('financialMovements').insertMany([
    movement('out', 'transfer-out', -40, outgoing, { documentId: 'x' }),
    movement('in', 'transfer-in', 40, outgoing, { documentId: 'x', paymentMethod: 'bankily' }),
    movement('tender-cash', 'sale', 15, saleTime, { documentId: 'sale', paymentMethod: 'account-cash' }),
    movement('tender-bank', 'sale', 25, saleTime, { documentId: 'sale', paymentMethod: 'account-bankily' }),
  ]);
  const transfers = await statement(db, { movementSource: 'transfer' });
  assert.equal(transfers.summary.net, 0);
  assert.equal(transfers.summary.businessIncoming, 0);
  assert.deepEqual(transfers.rows.map(r => [r.note, r.fromAccountId, r.toAccountId]), Array(2).fill(['Move', 'account-cash', 'account-bankily']));
  assert.deepEqual(values(await statement(db, { paymentAccountId: 'account-cash' })), [['tender-cash', 60, 15, 75], ['out', 100, -40, 60]]);
  assert.deepEqual(values(await statement(db, { paymentAccountId: 'bankily' })), [['tender-bank', 90, 25, 115], ['in', 50, 40, 90]]);
});

test('correcting the invoice day moves its original tenders, preserves the clock and leaves separate receipts alone', async t => {
  const db = fixture(t);
  const evening = time(18, '23:10'), overnight = time(19, '01:30');
  const invoices = db.collection('documents');
  await invoices.insertMany([
    { id: 'p', kind: 'purchase', invoiceDateVersion: 1, businessDate: '2026-12-18', recordedAt: evening, dayCutoff: '03:00' },
    { id: 's', kind: 'sale', invoiceDateVersion: 1, businessDate: '2026-12-18', recordedAt: overnight, dayCutoff: '03:00' },
  ]);
  await db.collection('paymentAccounts').updateOne({ code: 'cash' }, { $set: { balance: 111 } });
  await db.collection('financialMovements').insertMany([
    movement('late', 'sale', 25, overnight, { documentId: 's' }),
    movement('early', 'purchase', -20, evening, { documentId: 'p' }),
    movement('receipt', 'party-receipt', 6, time(19, '14:00'), { documentId: 's' }),
  ]);
  const original = await statement(db, ascending);
  assert.deepEqual(values(original), [['early', 100, -20, 80], ['late', 80, 25, 105]]);
  const row = original.rows[1];
  assert.deepEqual([row.recordedAt, row.businessDate, row.dayCutoff], [overnight, '2026-12-18', '03:00']);
  await invoices.updateOne({ id: 's' }, { $set: { businessDate: '2026-12-17' } });
  assert.deepEqual(values(await statement(db)), [['early', 125, -20, 105]]);
  assert.deepEqual(values(await statement(db, { from: '2026-12-17', to: '2026-12-17' })), [['late', 100, 25, 125]]);
  assert.deepEqual(values(await statement(db, { from: '2026-12-19', to: '2026-12-19' })), [['receipt', 105, 6, 111]]);
  await invoices.updateOne({ id: 'p' }, { $set: { businessDate: '2027-02-20' } });
  assert.deepEqual(values(await statement(db, { from: '2026-12-19', to: '2026-12-19' })), [['receipt', 125, 6, 131]]);
  assert.deepEqual(values(await statement(db, { from: '2027-02-20', to: '2027-02-20' })), [['early', 131, -20, 111]]);
});

test('equal times follow the document sequence and legacy opening balances are included exactly once', async t => {
  const db = fixture(t);
  const at = time(18, '11:00');
  await db.collection('paymentAccounts').insertOne({ id: 'old', code: 'old-code', openingBalance: 6 });
  await db.collection('documents').insertMany([{ id: 'a', sequence: 2 }, { id: 'z', sequence: 1 }]);
  await db.collection('financialMovements').insertMany([
    movement('a', 'sale', 0.2, at, { paymentMethod: 'old' }),
    movement('z', 'sale', 0.1, at, { paymentMethod: 'old-code' }),
    movement('c', 'opening-balance-correction', -4, time(18, '10:00'), { paymentMethod: 'old' }),
    movement('unlinked', 'purchase', -15, time(18, '13:00'), { paymentMethod: 'unlisted' }),
  ]);
  const rows = [['c', 10, -4, 6], ['z', 6, 0.1, 6.1], ['a', 6.1, 0.2, 6.3], ['unlinked', 0, -15, -15]];
  assert.deepEqual(values(await statement(db, ascending)), rows);
  assert.deepEqual(values(await statement(db)), rows.toReversed());
});

test('bounded queries preserve older history for accounts absent from an import', async t => {
  const db = fixture(t);
  const legacy = { paymentMethod: 'missing' };
  await db.collection('financialMovements').insertMany([
    movement('old', 'manual-deposit', 100, time(10, '08:00'), legacy),
    movement('prior', 'expense', -20, time(11, '09:00'), legacy),
    movement('today', 'sale', 15, time(18, '08:00'), legacy),
    movement('future', 'purchase', -7, time(20, '08:00'), legacy),
  ]);
  const expected = [['today', 80, 15, 95]];
  assert.deepEqual(values(await statement(db)), expected);
  assert.deepEqual(values(await statement(db, { paymentAccountId: 'missing' })), expected);
});

test('long statements resolve transfer references beyond the SQLite variable limit', async t => {
  const db = fixture(t);
  // Two identifiers per transfer and three alternative lookups exceed 32,766 variables.
  const count = 5500;
  await db.collection('paymentAccounts').updateOne({ code: 'cash' }, { $set: { balance: count } });
  const insert = db.native.prepare('INSERT INTO financial_movements (record_key, data_json) VALUES (?, ?)');
  db.native.transaction(() => {
    for (let i = 0; i < count; i++) {
      const record = movement('doc-' + i, 'transfer-in', 1, time(18, '09:00'), { transferId: 'transfer-' + i });
      insert.run(record.id, JSON.stringify(record));
    }
  })();
  await db.collection('accountTransfers').insertOne({ id: 'transfer-5499', note: 'Last batch' });
  const report = await statement(db, { allTime: true, unpaged: true });
  assert.equal(report.meta.totalRows, count);
  assert.equal(report.rows.find(row => row.id === 'doc-5499').note, 'Last batch');
  assert.equal(report.rows[0].balanceAfter, count);
  assert.equal(report.rows.at(-1).balanceBefore, 0);
});

test('decant, bottle and owner activity share one account ledger across midnight before source filters', async t => {
  const db = fixture(t);
  const day = '2026-12-18', cash = db.collection('paymentAccounts');
  const entries = [
    ['bottle', 'decant-purchase', -15, time(18, '23:45')],
    ['owner', 'expense', -10, time(19, '00:30')],
    ['split', 'decant-sale', 30, time(19, '02:50')],
  ];
  await db.collection('documents').insertMany(entries.map(([id, kind, , recordedAt]) => ({
    id, kind, recordedAt, occurredAt: recordedAt, dayCutoff: '04:00', businessDate: day,
    ...(kind === 'expense' ? {ownerId:'owner-id'} : {operationDateVersion: 1}),
  })));
  await cash.updateOne({ code: 'cash' }, { $set: { balance: 105 } });
  await db.collection('financialMovements').insertMany(entries.map(([id, kind, delta, recordedAt]) =>
    movement(id, kind, delta, recordedAt)));
  const expected = [['bottle',100,-15,85],['owner',85,-10,75],['split',75,30,105]];
  assert.deepEqual(values(await statement(db, ascending)), expected);
  assert.deepEqual(values(await statement(db, { movementSource: 'owner' })), [expected[1]]);
  assert.deepEqual(values(await statement(db, { movementType: 'sale', direction: 'in' })), [expected[2]]);
  assert.deepEqual(values(await statement(db, { movementType: 'purchase' })), [expected[0]]);
  assert.deepEqual(values(await statement(db, { from: '2026-12-19', to: '2026-12-19' })), []);
});
