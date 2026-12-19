import assert from 'node:assert/strict';
import test, { before, beforeEach, after } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertInvoiceDateSnapshot, invoiceCreateDateTime, invoiceEffectiveDay, localShopDay, validInvoiceDay } from '../lib/invoice-dates.ts';

const origin = 'http://127.0.0.1:3287', environment = new Map();
let directory, sqlite, db, auth, POST, execute, reports, backup;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'alkarna-invoice-effective-date-'));
  for (const [key, value] of Object.entries({ NODE_ENV: 'test', ALKARNA_DESKTOP: '1', ALKARNA_USER_DATA: join(directory, 'profile'), ALKARNA_DATABASE_PATH: join(directory, 'data.sqlite'), ALKARNA_LICENSE_STATE_PATH: join(directory, 'license-state.json'), ALKARNA_LICENSE_DISABLE_REGISTRY: '1', ALKARNA_TEST_LICENSE_BYPASS: '1' })) { environment.set(key, process.env[key]); process.env[key] = value; }
  sqlite = await import('../lib/sqlite.ts'); sqlite.closeDatabase(); db = sqlite.initializeDatabase(); auth = await import('../lib/auth.ts');
  ({ POST, execute } = await import('../app/api/command/route.ts')); reports = await import('../lib/reports.ts'); backup = await import('../lib/backup.ts');
});
after(async () => {
  sqlite?.closeDatabase();
  for (const [key, value] of environment) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  if (directory) { const target = resolve(directory); assert(target.startsWith(resolve(tmpdir()) + sep) && target.split(sep).at(-1).startsWith('alkarna-invoice-effective-date-')); await rm(target, { recursive: true, force: true }); }
});
beforeEach(async () => {
  await db.dropDatabase();
  await db.collection('users').insertOne({ id: 'owner', username: 'owner', usernameNormalized: 'owner', name: 'Synthetic owner', isActive: true, permissions: [] });
  await db.collection('warehouses').insertOne({ _id: 'w', name: 'Synthetic warehouse', isSalesDefault: true });
  await db.collection('paymentAccounts').insertOne({ id: 'cash', code: 'cash', name: 'Synthetic cash', isActive: true, balance: 1000, openingBalance: 1000 });
  await db.collection('products').insertOne({ id: 'p', name: 'Synthetic product', sku: 'SYN-1', stocks: {}, pieceCost: 10 });
  await db.collection('parties').insertOne({ id: 'c', name: 'Synthetic customer', partyType: 'customer', receivable: 0, payable: 0 });
  await db.collection('parties').insertOne({ id: 's', name: 'Synthetic supplier', partyType: 'supplier', receivable: 0, payable: 0 });
});
const rows = name => db.collection(name).find().sort({ id: 1 }).toArray();
const document = id => db.collection('documents').findOne({ id });
const command = body => db.transaction(session => execute(db, session, body));
const purchase = (extra = {}) => ({ type: 'purchase.post', warehouseId: 'w', paymentMethod: 'cash', lines: [{ productId: 'p', quantity: 10, unitPrice: 10 }], ...extra });
const sale = (extra = {}) => ({ type: 'sale.post', warehouseId: 'w', paymentMethod: 'cash', lines: [{ productId: 'p', quantity: 2, piecePrice: 20 }], ...extra });
const snapshot = () => Promise.all(['documents', 'paymentAccounts', 'financialMovements', 'auditEvents', 'commandReceipts', 'products', 'stockMovements', 'parties', 'counters'].map(rows));
const report = (type, from, to = from, extra = {}) => reports.buildReport(db, { ...reports.parseReportFilters(new URL(`${origin}/api/reports?type=${type}&from=${from}&to=${to}&unpaged=true`)), ...extra });
const post = async (body, key = randomUUID(), user) => {
  const response = await POST(new Request(origin + '/api/command', { method: 'POST', headers: { Origin: origin, Host: '127.0.0.1:3287', 'Content-Type': 'application/json', Cookie: 'conta_session=' + auth.createSession(user ? { principalType: 'user', userId: user } : { principalType: 'owner' }), 'Idempotency-Key': key }, body: JSON.stringify(body) }));
  return { status: response.status, body: await response.json() };
};
const ok = async (body, key) => { const result = await post(body, key); assert.equal(result.status, 200, JSON.stringify(result)); return result.body.id; };
const actualInstant = (value, start, end) => { assert.equal(typeof value, 'string'); assert(Date.parse(value) >= start && Date.parse(value) <= end, 'Recording timestamps must come from the server, not the selected day or supplied timestamps'); };

test('calendar validation, local default and real recording clock are independent and legacy dates remain opt-in', () => {
  const now = new Date('2026-12-01T17:26:31.123Z');
  assert.deepEqual(invoiceCreateDateTime('2024-02-29', now), { invoiceDateVersion: 1, businessDate: '2024-02-29', occurredAt: now.toISOString(), recordedAt: now.toISOString(), createdAt: now.toISOString() });
  class LocalClock extends Date { getFullYear() { return 2026; } getMonth() { return 11; } getDate() { return 2; } }
  const nearMidnight = new LocalClock('2026-12-01T23:30:00.000Z');
  assert.equal(localShopDay(nearMidnight), '2026-12-02');
  assert.equal(invoiceCreateDateTime(undefined, nearMidnight).businessDate, '2026-12-02');
  assert.equal(invoiceCreateDateTime(undefined, nearMidnight).recordedAt, '2026-12-01T23:30:00.000Z');
  for (const value of ['', '2026-02-29', '2026-04-31', '2026-13-01', '2026-1-01', ' 2026-01-01 ', '2026-01-01T12:00:00Z', null, true, 20260101]) { assert.equal(validInvoiceDay(value), null); assert.throws(() => invoiceCreateDateTime(value, now), error => error.status === 400); }
  assert.throws(() => invoiceCreateDateTime(undefined, new Date(NaN)), error => error.status === 500);
  const legacy = { kind: 'sale', businessDate: '2026-01-01', occurredAt: '2026-02-02T12:00:00Z' };
  assert.equal(invoiceEffectiveDay(legacy), '2026-02-02');
  assert.equal(invoiceEffectiveDay({ ...legacy, invoiceDateVersion: 1 }), '2026-01-01');
  assert.equal(invoiceEffectiveDay({ ...legacy, invoiceDateVersion: 1, businessDate: 'invalid' }), '2026-02-02');
  assert.equal(invoiceEffectiveDay({ ...legacy, kind: 'expense', invoiceDateVersion: 1 }), '2026-02-02');
  assert.equal(invoiceEffectiveDay({ ...legacy, kind: 'decant-sale', invoiceDateVersion: 1 }), '2026-02-02');
  assert.doesNotThrow(() => assertInvoiceDateSnapshot(legacy));
  const current = { kind: 'sale', ...invoiceCreateDateTime('2024-02-29', now) }; assert.doesNotThrow(() => assertInvoiceDateSnapshot(current));
  for (const extra of [{ invoiceDateVersion: 2 }, { kind: 'expense' }, { kind: 'decant-sale' }, { kind: 'decant-purchase' }, { businessDate: '2026-02-30' }, { recordedAt: '2000-01-01T00:00:00.000Z' }, { createdAt: undefined }, { occurredAt: '2026-02-30T12:00:00.000Z' }]) assert.throws(() => assertInvoiceDateSnapshot({ ...current, ...extra }), error => error.status === 400);
});

test('actual invoice POST saves a chosen day, real immutable clock, daily/global numbering and idempotent cash/stock effects', async () => {
  await ok(purchase({ businessDate: '2026-02-27' }));
  const key = randomUUID(), body = sale({ businessDate: '2026-02-28', occurredAt: '2000-01-01T00:00:00Z', recordedAt: '2000-01-01T00:00:00Z', createdAt: '2000-01-01T00:00:00Z' }), start = Date.now();
  const id = await ok(body, key), end = Date.now(), saved = await document(id);
  assert.equal(saved.businessDate, '2026-02-28'); assert.equal(saved.invoiceDateVersion, 1);
  actualInstant(saved.occurredAt, start, end); assert.equal(saved.recordedAt, saved.occurredAt); assert.equal(saved.createdAt, saved.occurredAt);
  assert.deepEqual([saved.sequence, saved.dailySequence, saved.lines[0].costAtSale], [1, 1, 10]);
  assert.equal((await db.collection('financialMovements').findOne({ documentId: id, type: 'sale' })).occurredAt, saved.occurredAt);
  assert.equal((await db.collection('stockMovements').findOne({ documentId: id, type: 'sale' })).occurredAt, saved.occurredAt);
  const beforeRetry = await snapshot(); assert.equal(await ok(body, key), id); assert.deepEqual(await snapshot(), beforeRetry);
  const second = await document(await ok(sale({ businessDate: '2026-02-28' }))), otherDay = await document(await ok(sale({ businessDate: '2026-02-26' })));
  assert.deepEqual([second.sequence, second.dailySequence, otherDay.sequence, otherDay.dailySequence], [2, 2, 3, 1]);
  assert.equal((await db.collection('paymentAccounts').findOne({ id: 'cash' })).balance, 1020);
  assert.equal((await db.collection('products').findOne({ id: 'p' })).stocks.w, 4);
  const selected = await report('sales', '2026-02-28'); assert.equal(selected.summary.netSales, 80); assert.equal(selected.rows[0].businessDate, '2026-02-28'); assert.equal(selected.rows.find(row => row.documentId === id).occurredAt, saved.occurredAt);
  assert.equal((await report('sales', saved.occurredAt.slice(0, 10))).summary.netSales, 0, 'Actual save day must not leak into the selected business period');
});

test('omitted day defaults locally while invalid create/date-moving edits fail atomically and read-only permissions stay enforced', async () => {
  await command(purchase());
  const start = new Date(), id = await ok(sale()), saved = await document(id), end = new Date();
  assert.ok([localShopDay(start), localShopDay(end)].includes(saved.businessDate));
  for (const businessDate of ['2026-02-30', '', null, true, '2026-12-01T00:00:00Z']) {
    const before = await snapshot(); assert.equal((await post(sale({ businessDate }))).status, 400); assert.deepEqual(await snapshot(), before);
  }
  const before = await snapshot(), changedDay = saved.businessDate === '2026-01-01' ? '2026-01-02' : '2026-01-01';
  assert.equal((await post({ ...sale({ businessDate: changedDay }), type: 'sale.update', documentId: id })).status, 409); assert.deepEqual(await snapshot(), before);
  await db.collection('users').insertOne({ id: 'reader', username: 'reader', usernameNormalized: 'reader', name: 'Synthetic reader', isActive: true, permissions: ['sales.view', 'purchases.view'] });
  const readOnly = await snapshot(); assert.equal((await post(sale({ businessDate: '2026-01-01' }), randomUUID(), 'reader')).status, 403); assert.deepEqual(await snapshot(), readOnly);
});

test('ordinary edit and void retain the effective day and original COGS while physical and financial inverses use real action times', async () => {
  const purchaseId = await command(purchase({ businessDate: '2026-01-01' }));
  const id = await command(sale({ businessDate: '2026-01-02' })), original = await document(id);
  await command(purchase({ businessDate: '2025-12-01', lines: [{ productId: 'p', quantity: 2, unitPrice: 31 }] }));
  const updateStart = Date.now(); await ok({ ...sale({ businessDate: '2026-01-02', lines: [{ productId: 'p', quantity: 1, piecePrice: 25 }] }), type: 'sale.update', documentId: id });
  const edited = await document(id);
  for (const key of ['occurredAt', 'recordedAt', 'createdAt', 'businessDate', 'invoiceDateVersion', 'sequence', 'dailySequence']) assert.equal(edited[key], original[key], key);
  assert.equal(edited.lines[0].costAtSale, 10); assert.equal(edited.lines[0].grossProfit, 15); assert.ok(new Date(edited.updatedAt).valueOf() >= updateStart);
  assert.equal((await report('sales', '2026-01-02')).summary.cost, 10);
  const stockEdit = await db.collection('stockMovements').findOne({ documentId: id, type: 'sale-edit' }); actualInstant(stockEdit.occurredAt, updateStart, Date.now());
  const voidStart = Date.now(); await ok({ type: 'sale.void', documentId: id }); const canceled = await document(id);
  assert.equal(canceled.status, 'voided'); assert.equal(canceled.businessDate, original.businessDate); assert.equal(canceled.occurredAt, original.occurredAt); assert.ok(new Date(canceled.voidedAt).valueOf() >= voidStart);
  assert.equal((await report('sales', '2026-01-02')).summary.netSales, 0);
  assert.equal((await db.collection('products').findOne({ id: 'p' })).stocks.w, 12);
  assert.equal((await db.collection('paymentAccounts').findOne({ id: 'cash' })).balance, 838);
  assert.equal((await document(purchaseId)).businessDate, '2026-01-01');
});

test('purchase date and initial clock survive edits and consumption guards, and a later purchase void never rewrites sale COGS', async () => {
  const id = await command(purchase({ businessDate: '2026-06-01' })), original = await document(id);
  const saleId = await command(sale({ businessDate: '2026-06-02' }));
  await command({ ...purchase({ businessDate: original.businessDate, lines: [{ productId: 'p', quantity: 9, unitPrice: 15 }] }), type: 'purchase.update', documentId: id });
  const edited = await document(id);
  for (const key of ['occurredAt', 'recordedAt', 'createdAt', 'businessDate', 'invoiceDateVersion', 'sequence']) assert.equal(edited[key], original[key], key);
  assert.equal((await report('purchases', '2026-06-01')).summary.total, 135);
  assert.equal((await document(saleId)).lines[0].costAtSale, 10);
  const before = await snapshot(); assert.equal((await post({ type: 'purchase.void', documentId: id })).status, 409); assert.deepEqual(await snapshot(), before, 'The date feature cannot bypass consumed-stock guards');
  await command({ type: 'sale.void', documentId: saleId }); const start = Date.now(); await ok({ type: 'purchase.void', documentId: id });
  const canceled = await document(id); assert.equal(canceled.occurredAt, original.occurredAt); assert.equal(canceled.recordedAt, original.recordedAt); assert.equal(canceled.businessDate, original.businessDate); assert.ok(new Date(canceled.voidedAt).valueOf() >= start);
  assert.equal((await report('purchases', '2026-06-01')).summary.total, 0);
  assert.equal((await db.collection('paymentAccounts').findOne({ id: 'cash' })).balance, 1000);
  assert.equal((await db.collection('products').findOne({ id: 'p' })).stocks.w, 0);
  assert.equal((await document(saleId)).lines[0].costAtSale, 10);
});

test('a selected future reporting day cannot change expiry validation of an otherwise valid original sale', async () => {
  await command(purchase()); const tomorrow = new Date(); tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  await db.collection('products').updateOne({ id: 'p' }, { $set: { expiryDate: tomorrow.toISOString().slice(0, 10) } });
  const id = await command(sale({ businessDate: '2090-01-01' }));
  await command({ ...sale({ lines: [{ productId: 'p', quantity: 2, piecePrice: 21 }] }), type: 'sale.update', documentId: id });
  assert.equal((await document(id)).businessDate, '2090-01-01'); assert.equal((await report('sales', '2090-01-01')).summary.netSales, 42);
  const yesterday = new Date(); yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  await db.collection('products').updateOne({ id: 'p' }, { $set: { expiryDate: yesterday.toISOString().slice(0, 10) } });
  const before = await snapshot(); assert.equal((await post(sale({ businessDate: '2020-01-01' }))).status, 400); assert.deepEqual(await snapshot(), before, 'Backdating is not permission to sell an already expired product');
});

test('original cash tenders follow the selected invoice date while physical inventory retains its movement date', async () => {
  await command(purchase({ businessDate: '2026-02-27' }));
  await command(sale({ businessDate: '2026-02-28' })); await command(sale({ businessDate: '2026-03-01', lines: [{ productId: 'p', quantity: 1, piecePrice: 30 }] }));
  const before = await snapshot();
  for (const [type, key, value] of [['sales', 'netSales', 40], ['profit', 'revenue', 40], ['product-sales', 'sales', 40], ['overview', 'sales', 40]]) assert.equal((await report(type, '2026-02-28')).summary[key], value, type);
  assert.equal((await report('purchases', '2026-02-27')).summary.total, 100);
  const overview = await report('overview', '2026-02-28'); assert.deepEqual([overview.summary.salesCost, overview.summary.ownerAvailableProfit], [20, 20]);
  assert.equal(overview.invoices[0].businessDate, '2026-02-28'); assert.equal(overview.overviewDetails.sales[0].businessDate, '2026-02-28');
  assert.equal((await report('financial', '2026-02-27')).summary.net, -100);
  assert.equal((await report('financial', '2026-02-28')).summary.net, 40);
  assert.equal((await report('financial', '2026-03-01')).summary.net, 30); assert.equal((await report('stock', '2026-02-28')).rows.length, 0);
  const today = new Date().toISOString().slice(0, 10); assert.equal((await report('financial', today)).rows.length, 0); assert.equal((await report('stock', today)).summary.netChange, 7);
  const page = await report('sales', '2026-02-01', '2026-03-31', { unpaged: false, page: 2, pageSize: 1, sortKey: 'occurredAt', sortDirection: 'asc' });
  assert.equal(page.summary.netSales, 70); assert.equal(page.meta.totalRows, 2); assert.equal(page.rows[0].businessDate, '2026-03-01');
  const grouped = await report('sales', '2026-02-28', '2026-02-28', { groupBy: 'product' }); assert.deepEqual([grouped.summary.soldQuantity, grouped.summary.netSales], [2, 40]);
  assert.deepEqual(await snapshot(), before, 'Reporting does not rewrite clocks, cost snapshots, cash or physical balances');
});

test('party ledger replays the invoice business day before later settlements, including period opening and reconciliation', async () => {
  await command(purchase());
  await db.collection('documents').insertOne({ id: 'opening', number: 'OPEN-SYN', kind: 'party-opening', status: 'posted', partyId: 'c', total: 100, partyBalanceDelta: 100, occurredAt: '2026-03-01T09:00:00Z', lines: [] });
  await db.collection('parties').updateOne({ id: 'c' }, { $set: { receivable: 100 } });
  const id = await command(sale({ businessDate: '2026-03-02', partyId: 'c', paymentMethod: 'note' }));
  await db.collection('documents').insertOne({ id: 'receipt', number: 'REC-SYN', kind: 'payment', status: 'posted', partyId: 'c', partyCashDirection: 'receive', total: 10, cashAmount: 10, partyBalanceDelta: -10, occurredAt: '2026-03-03T10:00:00Z', lines: [] });
  await db.collection('parties').updateOne({ id: 'c' }, { $set: { receivable: 130 } });
  const all = await report('party-ledger', '2026-03-01', '2026-03-03', { partyId: 'c', partyType: 'customer' });
  const invoice = all.rows.find(row => row.documentId === id); assert.deepEqual([invoice.businessDate, invoice.balanceBefore, invoice.balanceChange, invoice.balanceAfter], ['2026-03-02', 100, 40, 140]);
  const period = await report('party-ledger', '2026-03-03', '2026-03-03', { partyId: 'c', partyType: 'customer' });
  assert.deepEqual([period.summary.openingBalance, period.summary.closingBalance, period.summary.currentBalance, period.summary.unreconciledAccounts], [140, 130, 130, 0]);
  assert.deepEqual([period.rows[0].balanceBefore, period.rows[0].balanceChange, period.rows[0].balanceAfter], [140, -10, 130]);
});

test('party ledger replays the displayed times of invoices backdated to the same day across different recording days', async t => {
  const businessDate = '2026-11-30';
  const afternoonRecordedAt = new Date(2026, 11, 1, 17);
  const morningRecordedAt = new Date(2026, 11, 2, 9);
  t.mock.timers.enable({ apis: ['Date'], now: afternoonRecordedAt });
  await ok(purchase());
  const creditSale = piecePrice => sale({ businessDate, partyId: 'c', paymentMethod: 'note', lines: [{ productId: 'p', quantity: 1, piecePrice }] });
  const afternoonId = await ok(creditSale(100));
  t.mock.timers.setTime(+morningRecordedAt);
  const morningId = await ok(creditSale(50));

  const ledger = extra => report('party-ledger', businessDate, businessDate, { partyType: 'customer', ...extra });
  const balances = ({ rows }) => rows.map(row => [row.documentId, row.balanceBefore, row.balanceChange, row.balanceAfter]);
  const morning = [morningId, 0, 50, 50];
  const afternoon = [afternoonId, 50, 100, 150];
  const filtered = await ledger({ partyId: 'c' });
  assert.deepEqual(balances(filtered), [afternoon, morning]);
  assert.deepEqual([filtered.summary.openingBalance, filtered.summary.closingBalance, filtered.summary.currentBalance, filtered.summary.unreconciledAccounts], [0, 150, 150, 0]);
  assert.deepEqual(balances(await ledger()), [afternoon, morning]);
  const inDateOrder = await ledger({ sortKey: 'occurredAt', sortDirection: 'asc', unpaged: false, page: 2, pageSize: 1 });
  assert.equal(inDateOrder.meta.totalRows, 2);
  assert.deepEqual(balances(inDateOrder), [afternoon]);
  assert.deepEqual(inDateOrder.summary, (await ledger()).summary);

  const events = await db.collection('auditEvents').find({ action: 'activity.operation', operation: 'sale.post' }).sort({ sequence: 1 }).toArray();
  assert.deepEqual(events.map(event => [event.entityId, event.recordedAt]), [
    [afternoonId, afternoonRecordedAt.toISOString()], [morningId, morningRecordedAt.toISOString()],
  ]);
});

test('party ledger ascending and descending date sorts preserve replay order for identical invoice timestamps', async t => {
  const businessDate = '2026-11-30';
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 2, 9) });
  await command(purchase());
  const creditSale = piecePrice => command(sale({ businessDate, partyId: 'c', paymentMethod: 'note', lines: [{ productId: 'p', quantity: 1, piecePrice }] }));
  const firstId = await creditSale(100);
  const secondId = await creditSale(50);
  const storedFirst = await document(firstId), storedSecond = await document(secondId);
  assert.equal(storedFirst.occurredAt, storedSecond.occurredAt);
  assert(storedFirst.sequence < storedSecond.sequence);

  const ascending = [[firstId, 0, 100], [secondId, 100, 150]];
  const descending = [...ascending].reverse();
  for (const partyId of ['c', undefined]) {
    for (const [sortDirection, expected] of [['asc', ascending], ['desc', descending]]) {
      const result = await report('party-ledger', businessDate, businessDate, { partyType: 'customer', partyId, sortKey: 'occurredAt', sortDirection });
      assert.deepEqual(result.rows.map(row => [row.documentId, row.balanceBefore, row.balanceAfter]), expected);
    }
  }
});

test('unmarked imported and old invoices retain timestamp-based reporting and missing-cost fallback despite a different legacy businessDate', async () => {
  await db.collection('documents').insertMany([
    { id: 'old-purchase', number: 'PUR-OLD', kind: 'purchase', status: 'posted', occurredAt: '2026-04-01T10:00:00Z', businessDate: '2026-01-01', total: 14, lines: [{ id: 'old-p', productId: 'p', quantity: 1, unitPrice: 14, lineTotal: 14 }] },
    { id: 'old-sale', number: 'SAL-OLD', kind: 'sale', status: 'posted', occurredAt: '2026-04-02T11:00:00Z', businessDate: '2026-01-01', importedFrom: 'mobile-v23', total: 20, paidTotal: 0, dueTotal: 20, lines: [{ id: 'old-s', productId: 'p', quantity: 1, unitPrice: 20, lineTotal: 20, costAtSale: null }] },
  ]);
  const before = await snapshot(); assert.equal((await report('sales', '2026-01-01')).summary.netSales, 0);
  const result = await report('sales', '2026-04-02'); assert.deepEqual([result.summary.netSales, result.summary.cost, result.rows[0].businessDate], [20, 14, '2026-04-02']);
  assert.equal((await report('purchases', '2026-04-01')).summary.total, 14); assert.deepEqual(await snapshot(), before);
});

test('native backup round-trip keeps both clocks, legacy fallback and numbering without inventing historical recording time', async () => {
  await command(purchase({ businessDate: '2026-07-01' })); const id = await command(sale({ businessDate: '2026-07-02' }));
  await db.collection('documents').insertOne({ id: 'legacy-empty', number: 'LEG-SYN', kind: 'sale', status: 'posted', sequence: 99, dailySequence: 1, occurredAt: '2025-01-02T12:00:00Z', businessDate: '2024-01-01', paymentMethod: 'note', total: 0, paidTotal: 0, dueTotal: 0, lines: [] });
  const saved = backup.parseAndValidateBackup(backup.stringifyBackup(await backup.createNativeBackup(db))), original = await document(id), old = await document('legacy-empty');
  await command({ ...sale({ lines: [{ productId: 'p', quantity: 1, piecePrice: 40 }] }), type: 'sale.update', documentId: id });
  await db.transaction(session => backup.restoreNativeBackup(db, saved, session));
  assert.deepEqual(await document(id), original); assert.deepEqual(await document('legacy-empty'), old);
  assert.equal(Object.hasOwn(await document('legacy-empty'), 'recordedAt'), false);
  assert.equal((await report('sales', '2026-07-02')).summary.netSales, 40);
  await command({ ...sale(), type: 'sale.update', documentId: id }); assert.equal((await document(id)).recordedAt, original.recordedAt); assert.equal((await document(id)).businessDate, original.businessDate);
});

test('late invoice persistence failure rolls back clock, serial, stock, cash and receipt and the identical request can retry', async () => {
  await command(purchase()); const key = randomUUID(), body = sale({ businessDate: '2026-05-01' }), before = await snapshot();
  db.native.exec("CREATE TRIGGER invoice_date_failure BEFORE INSERT ON documents WHEN json_extract(NEW.data_json,'$.kind')='sale' BEGIN SELECT RAISE(ABORT,'SYNTHETIC_INVOICE_DATE_FAILURE'); END");
  try { assert.equal((await post(body, key)).status, 500); assert.deepEqual(await snapshot(), before); }
  finally { db.native.exec('DROP TRIGGER invoice_date_failure'); }
  const id = await ok(body, key), saved = await document(id); assert.deepEqual([saved.sequence, saved.dailySequence, saved.businessDate], [1, 1, '2026-05-01']); assert.equal(saved.occurredAt, saved.recordedAt);
});

async function perfumeFixture() {
  await db.collection('products').insertMany([
    { id: 'full', sku: 'SYN-FULL', name: 'Synthetic date-isolation perfume', perfumeForm: 'full', stocks: { w: 4 }, openingCost: 1000, lastPurchaseCost: 1000, piecePrice: 1500 },
    { id: 'bottle', sku: 'SYN-BOTTLE', name: 'Synthetic date-isolation bottle', perfumeForm: 'bottle', decantSizeMl: 10, openingCost: 2, lastPurchaseCost: 2, pieceCost: 2, stocks: { w: 20 } },
  ]);
  const conversionId = await ok({ type: 'perfume-split.post', sourceProductId: 'full', warehouseId: 'w', volumeMl: 100, priceBasisMl: 10, salePrice: 200 });
  const conversion = await document(conversionId), productId = conversion.decantProductId, lotId = conversion.perfumeLotId;
  const product = () => db.collection('products').findOne({ id: productId });
  const lots = async () => (await product()).perfumeLots.map(lot => [lot.id, lot.createdAt, lot.liquidUnitCost]);
  const stock = async () => (await product()).stocks.w;
  const cash = async () => (await db.collection('paymentAccounts').findOne({ id: 'cash' })).balance;
  return { conversionId, productId, lotId, product, lots, stock, cash };
}

test('pooled reports include dated decant sales while preserving FIFO, saved COGS and partial-edit refunds', async () => {
  await command(purchase({ businessDate: '2025-01-01' }));
  await command(sale({ businessDate: '2025-01-02', paymentMethod: 'note', partyId: 'c' }));
  const f = await perfumeFixture(), order = await f.lots(), startCash = await f.cash();
  const id = await ok({ type: 'decant-sale.post', businessDate: '2025-01-02', warehouseId: 'w', paymentMethod: 'cash', lines: [{ productId: f.productId, quantity: 2, bottleProductId: 'bottle', unitPrice: 200 }] });
  const saved = await document(id), actualDay = saved.occurredAt.slice(0, 10);
  assert.equal(Object.hasOwn(saved, 'invoiceDateVersion'), false);
  assert.equal(saved.operationDateVersion, 1); assert.equal(saved.recordedAt, saved.occurredAt);
  assert.equal(invoiceEffectiveDay(saved), '2025-01-02'); assert.notEqual(actualDay, '2025-01-02');
  assert.deepEqual([saved.total, saved.lines[0].costAtSale], [400, 102]); assert.equal(await f.stock(), 80); assert.equal(await f.cash(), startCash + 400); assert.deepEqual(await f.lots(), order);
  const prior = await report('sales', '2025-01-02'), current = await report('sales', actualDay);
  assert.deepEqual([prior.summary.netSales, prior.summary.cost], [440, 224]);
  assert.deepEqual([current.summary.netSales, current.summary.cost], [0, 0]);
  assert.equal(prior.rows.find(row => row.documentId === id).operationDateVersion, 1);
  assert.equal((await report('overview', '2025-01-02')).summary.ownerAvailableProfit, 216);
  const filters = reports.parseReportFilters(new URL(`${origin}/api/reports?type=overview&from=2025-01-02&to=2025-01-02`));
  assert.equal((await reports.buildReport(db, filters, { overviewPerformanceOnly: true })).summary.ownerAvailableProfit, 216, 'Owner fast basis uses the same mixed-document period');
  assert.equal((await report('stock', '2025-01-02')).rows.some(row => row.documentId === id && row.occurredAt === saved.occurredAt), true);
  const all = await report('sales', actualDay, actualDay, { allTime: true }); assert.deepEqual([all.summary.netSales, all.summary.cost], [440, 224]);
  const allocations = structuredClone(saved.lines[0].perfumeAllocations);
  await ok({ type: 'decant-sale.update', documentId: id, expectedRevision: saved.revision, businessDate: '2020-01-01', warehouseId: 'w', paymentMethod: 'cash', lines: [{ productId: f.productId, quantity: 2, bottleProductId: 'bottle', unitPrice: 210 }] });
  const priceEdit = await document(id); assert.equal(priceEdit.occurredAt, saved.occurredAt); assert.equal(priceEdit.recordedAt, saved.recordedAt); assert.equal(priceEdit.businessDate, '2020-01-01'); assert.deepEqual(priceEdit.lines[0].perfumeAllocations, allocations); assert.equal(priceEdit.lines[0].costAtSale, 102); assert.equal(await f.stock(), 80);
  assert.equal((await report('sales', '2020-01-01')).summary.netSales, 420);
  assert.equal((await report('financial', '2025-01-02')).rows.some(row => row.documentId === id), false);
  const corrected = (await report('financial', '2020-01-01')).rows.filter(row => row.documentId === id);
  assert.equal(corrected.length, 1);
  assert.equal(corrected[0].balanceChange, 420);
  assert.equal(corrected[0].balanceAfter - corrected[0].balanceBefore, 420);
  assert.equal(corrected[0].recordedAt, saved.recordedAt);
  const history = await import('../app/api/history/route.ts');
  const cashDay = async day => {
    const request = new Request(origin + '/api/history?resource=financialMovements&scope=perfume&pageSize=1&from=' + day + '&to=' + day, {
      headers: { Cookie: 'conta_session=' + auth.createSession({ principalType: 'owner' }) },
    });
    const response = await history.GET(request);
    assert.equal(response.status, 200);
    return response.json();
  };
  const currentHistory = await cashDay('2020-01-01');
  assert.equal(currentHistory.rows[0].documentId, id);
  assert.equal(currentHistory.rows[0].businessDate, '2020-01-01');
  assert.equal(currentHistory.rows[0].recordedAt, saved.recordedAt);
  assert.equal((await cashDay('2025-01-02')).total, 0);
  await ok({ type: 'decant-sale.update', documentId: id, expectedRevision: priceEdit.revision, warehouseId: 'w', paymentMethod: 'cash', lines: [{ productId: f.productId, quantity: 1, bottleProductId: 'bottle', unitPrice: 220 }] });
  const reduced = await document(id); assert.equal(reduced.occurredAt, saved.occurredAt); assert.equal(reduced.lines[0].costAtSale, 102); assert.equal(await f.stock(), 90); assert.equal(await f.cash(), startCash + 220); assert.deepEqual(await f.lots(), order);
  await ok({ type: 'decant-sale.void', documentId: id }); assert.equal(await f.stock(), 100); assert.equal(await f.cash(), startCash); assert.deepEqual(await f.lots(), order);
  assert.equal((await db.collection('products').findOne({ id: 'bottle' })).stocks.w, 20); assert.equal((await report('sales', actualDay)).summary.netSales, 0);
  assert.deepEqual([(await report('sales', '2025-01-02')).summary.netSales, (await document(id)).lines[0].costAtSale], [40, 102]);
});

test('remainder sale date changes preserve its original recording, valuation and refund', async () => {
  const f = await perfumeFixture(), order = await f.lots(), startCash = await f.cash();
  const body = { type: 'perfume-remainder-sale.post', businessDate: '2025-02-01', productId: f.productId, lotId: f.lotId, warehouseId: 'w', quantityMl: 20.5, totalPrice: 410, paymentMethod: 'cash' };
  const id = await ok(body), saved = await document(id), actualDay = saved.occurredAt.slice(0, 10);
  assert.equal(saved.recordedAt, saved.occurredAt); assert.equal(saved.operationDateVersion, 1); assert.equal(invoiceEffectiveDay(saved), '2025-02-01');
  assert.deepEqual([saved.total, saved.lines[0].costAtSale, await f.stock(), await f.cash()], [410, 205, 79.5, startCash + 410]);
  assert.equal((await report('sales', '2025-02-01')).summary.netSales, 410); assert.equal((await report('sales', actualDay)).summary.cost, 0);
  await ok({ ...body, type: 'perfume-remainder-sale.update', documentId: id, expectedRevision: saved.revision, quantityMl: 12.5, totalPrice: 250, businessDate: '2020-01-01' });
  const reduced = await document(id); assert.equal(reduced.occurredAt, saved.occurredAt); assert.equal(reduced.recordedAt, saved.recordedAt); assert.equal(reduced.businessDate, '2020-01-01'); assert.deepEqual([reduced.lines[0].costAtSale, await f.stock(), await f.cash()], [125, 87.5, startCash + 250]); assert.deepEqual(await f.lots(), order);
  await ok({ type: 'decant-sale.void', documentId: id, expectedRevision: reduced.revision }); assert.equal(await f.stock(), 100); assert.equal(await f.cash(), startCash); assert.deepEqual(await f.lots(), order); assert.equal((await report('sales', actualDay)).summary.netSales, 0);
});

test('bottle purchases are counted on the chosen day and keep stock and recording clocks correct through edit and void', async () => {
  await perfumeFixture();
  const body = { type: 'decant-purchase.post', businessDate: '2025-03-01', warehouseId: 'w', paymentMethod: 'cash', lines: [{ productId: 'bottle', quantity: 5, unitPrice: 4 }] };
  const id = await ok(body), saved = await document(id), actualDay = saved.occurredAt.slice(0, 10);
  assert.equal(saved.operationDateVersion, 1); assert.equal(saved.recordedAt, saved.occurredAt); assert.equal(saved.businessDate, '2025-03-01');
  assert.equal((await report('purchases', '2025-03-01')).summary.total, 20); assert.equal((await report('purchases', actualDay)).summary.total, 0);
  await ok({ ...body, type: 'decant-purchase.update', documentId: id, expectedRevision: saved.revision, lines: [{ productId: 'bottle', quantity: 4, unitPrice: 3 }] });
  const revised = await document(id); assert.equal(revised.occurredAt, saved.occurredAt); assert.equal(Object.hasOwn(revised, 'invoiceDateVersion'), false); assert.equal(revised.total, 12); assert.equal((await db.collection('products').findOne({ id: 'bottle' })).stocks.w, 24);
  await ok({ type: 'decant-purchase.void', documentId: id }); assert.equal((await db.collection('products').findOne({ id: 'bottle' })).stocks.w, 20); assert.equal((await db.collection('paymentAccounts').findOne({ id: 'cash' })).balance, 1000); assert.equal((await report('purchases', actualDay)).summary.total, 0);
});
