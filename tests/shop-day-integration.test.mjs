import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, basename, join, resolve } from 'node:path';
import test, { after, before, beforeEach } from 'node:test';

const origin = 'http://127.0.0.1:3287';
const environment = new Map();
let directory, sqlite, db, auth, POST, activity, reports, backup;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'alkarna-shop-day-'));
  const overrides = {
    NODE_ENV: 'test', ALKARNA_DESKTOP: '1', ALKARNA_USER_DATA: join(directory, 'profile'),
    ALKARNA_DATABASE_PATH: join(directory, 'shop.sqlite'), ALKARNA_LICENSE_STATE_PATH: join(directory, 'license-state.json'),
    ALKARNA_LICENSE_DISABLE_REGISTRY: '1', ALKARNA_TEST_LICENSE_BYPASS: '1',
  };
  for (const [key, value] of Object.entries(overrides)) {
    environment.set(key, process.env[key]);
    process.env[key] = value;
  }
  sqlite = await import('../lib/sqlite.ts');
  sqlite.closeDatabase();
  db = sqlite.initializeDatabase();
  auth = await import('../lib/auth.ts');
  ({ POST } = await import('../app/api/command/route.ts'));
  activity = await import('../app/api/activity/route.ts');
  reports = await import('../lib/reports.ts');
  backup = await import('../lib/backup.ts');
});

after(async () => {
  sqlite?.closeDatabase();
  for (const [key, value] of environment) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (directory) {
    const target = resolve(directory);
    assert.equal(dirname(target), resolve(tmpdir()));
    assert(basename(target).startsWith('alkarna-shop-day-'));
    await rm(target, { recursive: true, force: true });
  }
});

beforeEach(async () => {
  await db.dropDatabase();
  await db.collection('users').insertMany([
    { id: 'owner', name: 'Test owner', username: 'owner', usernameNormalized: 'owner', isActive: true, permissions: [] },
    { id: 'staff', name: 'Test staff', username: 'staff', usernameNormalized: 'staff', isActive: true, permissions: ['pos.create', 'purchases.create'] },
  ]);
  await db.collection('warehouses').insertOne({ _id: 'w', name: 'Test warehouse', isSalesDefault: true });
  await db.collection('paymentAccounts').insertMany([
    { id: 'cash', code: 'cash', name: 'Test cash', isActive: true, balance: 1000, openingBalance: 1000 },
    { id: 'bank', code: 'bank', name: 'Test bank', isActive: true, balance: 500, openingBalance: 500 },
  ]);
  await db.collection('products').insertOne({ id: 'p', name: 'Test product', sku: 'SYN-1', stocks: {}, pieceCost: 10 });
  await db.collection('parties').insertOne({ id: 'c', name: 'Test customer', partyType: 'customer', receivable: 0, payable: 0 });
});

function headers(staff = false) {
  const principal = staff ? { principalType: 'user', userId: 'staff' } : { principalType: 'owner' };
  return { Host: '127.0.0.1:3287', Origin: origin, Cookie: 'conta_session=' + auth.createSession(principal) };
}

async function post(body, { staff, key = randomUUID() } = {}) {
  const request = new Request(origin + '/api/command', {
    method: 'POST', headers: { ...headers(staff), 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(body),
  });
  // Only an explicit invoice day requires a manual date confirmation.
  if (body.businessDate && /^(sale|purchase)\.(post|update)$/.test(body.type)) {
    const review = request.clone();
    review.headers.set('X-Invoice-Date-Review', 'prepare');
    const preview = await POST(review);
    const approval = await preview.json();
    assert.equal(preview.status, 200, JSON.stringify(approval));
    assert.equal(approval.day, body.businessDate);
    assert.ok(approval.ticket);
    request.headers.set('X-Invoice-Date-Review', approval.ticket);
  }
  const result = await POST(request);
  return { status: result.status, body: await result.json() };
}

async function ok(body, options) {
  const result = await post(body, options);
  assert.equal(result.status, 200, JSON.stringify(result));
  return result.body.id;
}

async function changes(day) {
  const response = await activity.GET(new Request(origin + '/api/activity?scope=changes&from=' + day + '&to=' + day, { headers: headers() }));
  assert.equal(response.status, 200);
  return (await response.json()).rows;
}

async function history(resource, day, extra = {}) {
  const { GET } = await import('../app/api/history/route.ts');
  const params = new URLSearchParams({ resource, from: day, to: day, ...extra });
  const response = await GET(new Request(origin + '/api/history?' + params, { headers: headers() }));
  assert.equal(response.status, 200);
  const { rows } = await response.json();
  return rows.map(row => resource === 'documents' ? row.id : row.documentId);
}

function report(type, day, extra = {}) {
  const params = new URLSearchParams({ type, from: day, to: day, unpaged: 'true', ...extra });
  return reports.buildReport(db, reports.parseReportFilters(new URL(origin + '/api/reports?' + params)));
}

async function ledger(day, paymentAccountId = 'cash', extra = {}) {
  const result = await report('financial', day, { paymentAccountId, sortKey: 'occurredAt', sortDirection: 'asc', ...extra });
  return result.rows.map(row => [row.documentId, row.balanceBefore, row.balanceChange, row.balanceAfter]);
}

const saved = id => db.collection('documents').findOne({ id });
const cutoff = (dayCutoff = '04:00') => ({ type: 'day-cutoff.update', dayCutoff });
const purchase = () => ({ type: 'purchase.post', warehouseId: 'w', paymentMethod: 'cash', lines: [{ productId: 'p', quantity: 10, unitPrice: 10 }] });
const sale = (price = 50) => ({ type: 'sale.post', warehouseId: 'w', paymentMethod: 'cash', lines: [{ productId: 'p', quantity: 1, piecePrice: price }] });
const expense = () => ({ type: 'expense.post', title: 'Test expense', amount: 5, useSaveDay: true, paymentMethod: 'cash' });
const receipt = () => ({ type: 'party-cash.post', partyId: 'c', partyType: 'customer', direction: 'receive', paymentMethod: 'cash', amount: 20 });

test('the manager sets a valid local cutoff, defaults remain midnight, and changing it never redates existing records', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: +new Date(2026, 11, 20, 0, 15) });
  const oldId = await ok(purchase());
  const original = await saved(oldId);
  assert.equal(original.businessDate, '2026-12-20');
  assert.equal((await post(cutoff(), { staff: true })).status, 403);
  for (const invalid of ['24:00', '04:60', '4:0', null, 4]) {
    assert.equal((await post(cutoff(invalid))).status, 400, String(invalid));
  }
  await ok(cutoff('04:30'));
  sqlite.closeDatabase();
  db = sqlite.initializeDatabase();
  t.mock.timers.setTime(+new Date(2026, 11, 20, 4, 29, 59, 999));
  const before = await ok(sale());
  assert.equal((await saved(before)).businessDate, '2026-12-19');
  t.mock.timers.tick(1);
  const after = await ok(sale());
  assert.equal((await saved(after)).businessDate, '2026-12-20');
  await ok(cutoff('00:00'));
  assert.deepEqual(await saved(oldId), original);
  assert.equal((await saved(before)).businessDate, '2026-12-19');
  assert.deepEqual((await report('financial', '2026-12-19')).rows.map(row => row.documentId), [before]);
});

test('New Year midnight uses the previous trading day, preserves actual times, and lists overnight invoices in changes', async t => {
  const yesterday = '2026-12-31', today = '2027-01-01';
  t.mock.timers.enable({ apis: ['Date'], now: +new Date(2026, 11, 31, 23, 59, 59, 999) });
  await ok(cutoff());
  const first = await ok(purchase());
  t.mock.timers.tick(1);
  const midnight = new Date().toISOString(), key = randomUUID();
  const second = await ok(sale(), { staff: true, key });
  const overnight = await saved(second);
  assert.deepEqual([overnight.recordedAt, overnight.occurredAt, overnight.businessDate, overnight.dailySequence], [midnight, midnight, yesterday, 1]);
  t.mock.timers.setTime(+new Date(2027, 0, 1, 3, 59, 59, 999));
  const lastTime = new Date().toISOString();
  const third = await ok(purchase());
  assert.equal((await saved(third)).businessDate, yesterday);
  t.mock.timers.tick(1);
  const fourth = await ok(sale());
  const daytime = await saved(fourth);
  assert.deepEqual([daytime.businessDate, daytime.dailySequence], [today, 1]);
  assert.equal(await ok(sale(), { staff: true, key }), second, 'a retry across the cutoff does not create a new invoice');
  assert.equal((await report('sales', yesterday)).summary.netSales, 50);
  assert.equal((await report('purchases', yesterday)).summary.total, 200);
  assert.equal((await report('purchases', today)).rows.length, 0);
  assert.deepEqual(await ledger(yesterday), [[first, 1000, -100, 900], [second, 900, 50, 950], [third, 950, -100, 850]]);
  assert.deepEqual(await ledger(today), [[fourth, 850, 50, 900]]);
  const changed = (await changes(today)).filter(row => ['sale.post', 'purchase.post'].includes(row.action));
  assert.deepEqual(changed.map(row => [row.entityId, row.recordedAt, row.businessDate]),
    [[third, lastTime, yesterday], [second, midnight, yesterday]]);
  assert.deepEqual(changed.map(row => row.changes.find(change => change.entityId === row.entityId)?.after?.overnightPosting),
    ['automatic', 'automatic']);
  assert.equal((await changes(yesterday)).some(row => [first, second, third, fourth].includes(row.entityId)), false);
  assert.deepEqual((await report('stock', yesterday)).rows.map(row => [row.documentId, row.change]),
    [[third, 10], [second, -1], [first, 10]]);
  assert.deepEqual((await report('stock', today)).rows.map(row => [row.documentId, row.change]), [[fourth, -1]]);
  for (const resource of ['documents', 'financialMovements', 'stockMovements']) {
    assert.deepEqual(await history(resource, yesterday), [third, second, first], resource);
    assert.deepEqual(await history(resource, yesterday, { page: 2, pageSize: 1 }), [second], resource);
    assert.deepEqual(await history(resource, today), [fourth], resource);
  }
});

test('overnight expense, bank transfer and party payment keep their own trading dates and real timestamps', async t => {
  const day = '2026-12-19', next = '2026-12-20';
  t.mock.timers.enable({ apis: ['Date'], now: +new Date(2026, 11, 19, 23, 55) });
  await ok(cutoff());
  const buy = await ok(purchase());
  await ok({ ...sale(), paymentMethod: 'note', partyId: 'c' });
  t.mock.timers.setTime(+new Date(2026, 11, 20, 0, 30));
  const ids = [];
  for (const body of [expense(), { type: 'account-transfer.post', fromAccountId: 'cash', toAccountId: 'bank', amount: 30 }, receipt()]) {
    const clock = new Date().toISOString();
    const id = await ok(body);
    ids.push(id);
    const doc = await saved(id);
    assert.deepEqual([doc.businessDate, doc.recordedAt], [day, clock], body.type);
    t.mock.timers.tick(60_000);
  }
  const [cost, transfer, received] = ids;
  await db.collection('warehouses').insertOne({ _id: 'w2', name: 'Second test warehouse' });
  const stockTransfer = await ok({ type: 'transfer.post', fromWarehouseId: 'w', toWarehouseId: 'w2', lines: [{ productId: 'p', quantity: 1 }] });
  assert.equal((await saved(stockTransfer)).businessDate, day);
  assert.equal((await report('stock', day)).rows.filter(row => row.documentId === stockTransfer).length, 2);
  assert.equal((await report('stock', next)).rows.filter(row => row.documentId === stockTransfer).length, 0);
  t.mock.timers.setTime(+new Date(2026, 11, 20, 4));
  const later = await ok(receipt());
  assert.equal((await saved(later)).businessDate, next);
  assert.equal((await report('expenses', day)).summary.total, 5);
  assert.deepEqual(await ledger(day), [[buy, 1000, -100, 900], [cost, 900, -5, 895], [transfer, 895, -30, 865], [received, 865, 20, 885]]);
  assert.deepEqual(await ledger(day, 'bank'), [[transfer, 500, 30, 530]]);
  assert.deepEqual(await ledger(day, 'cash', { direction: 'in' }), [[received, 865, 20, 885]]);
  assert.deepEqual(await ledger(next), [[later, 885, 20, 905]]);
});

test('a later invoice correction moves its original payment and replays subsequent balances without posting another cash receipt', async t => {
  const previous = '2026-12-18', day = '2026-12-19', next = '2026-12-20';
  t.mock.timers.enable({ apis: ['Date'], now: +new Date(2026, 11, 18, 11) });
  await ok(cutoff());
  const buy = await ok(purchase());
  t.mock.timers.setTime(+new Date(2026, 11, 20, 0, 30));
  const saleId = await ok(sale());
  const original = await saved(saleId);
  t.mock.timers.tick(60_000);
  const cost = await ok(expense());
  t.mock.timers.setTime(+new Date(2026, 11, 20, 7));
  const last = await ok(sale(80));
  t.mock.timers.setTime(+new Date(2027, 0, 20, 9));
  const update = { type: 'sale.update', documentId: saleId };
  await ok({ ...sale(70), ...update });
  assert.deepEqual(await ledger(day), [[saleId, 900, 70, 970], [cost, 970, -5, 965]]);
  assert.deepEqual(await ledger(next), [[last, 965, 80, 1045]]);
  await ok({ ...update, dateOnly: true, businessDate: previous, expectedRevision: 1 });
  assert.deepEqual(await ledger(previous), [[buy, 1000, -100, 900], [saleId, 900, 70, 970]]);
  assert.deepEqual(await ledger(day), [[cost, 970, -5, 965]]);
  assert((await history('financialMovements', previous, { kind: 'sale' })).includes(saleId));
  assert.deepEqual(await history('financialMovements', day, { kind: 'sale' }), []);
  assert.equal((await saved(saleId)).recordedAt, original.recordedAt);
  assert.equal((await report('sales', previous)).summary.netSales, 70);
  await ok({ ...sale(70), ...update, paymentMethod: 'bank' });
  assert.deepEqual(await ledger(previous, 'bank'), [[saleId, 500, 70, 570]]);
  assert.deepEqual(await ledger(next), [[last, 895, 80, 975]]);
  assert.deepEqual(await ledger('2027-01-20'), []);
  assert.equal((await changes('2027-01-20')).filter(row => row.entityId === saleId && row.action === 'sale.update').length, 3);
  await ok({ type: 'sale.void', documentId: saleId });
  assert.deepEqual(await ledger(previous, 'bank'), []);
  assert.equal((await db.collection('paymentAccounts').findOne({ id: 'bank' })).balance, 500);
});

test('native backup restores cutoff and recorded days, and older backups retain midnight defaults', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: +new Date(2026, 11, 20, 0, 30) });
  const snapshot = async () => backup.parseAndValidateBackup(backup.stringifyBackup(await backup.createNativeBackup(db)));
  const restore = data => db.transaction(session => backup.restoreNativeBackup(db, data, session));
  const earlier = await ok(purchase());
  const old = await snapshot();
  await ok(cutoff());
  const manual = await ok({ ...sale(), businessDate: '2026-12-17' });
  assert.equal((await saved(manual)).businessDate, '2026-12-17');
  const manualEntry = (await changes('2026-12-20')).find(row => row.entityId === manual);
  assert.equal(manualEntry?.changes.find(change => change.entityId === manual)?.after?.overnightPosting, 'manual');
  const recent = await snapshot();
  await ok(cutoff('00:00'));
  await restore(recent);
  assert.equal((await saved(await ok(sale()))).businessDate, '2026-12-19');
  assert.equal((await saved(earlier)).businessDate, '2026-12-20');
  assert.deepEqual((await report('financial', '2026-12-17')).rows.map(row => row.documentId), [manual]);
  await restore(old);
  assert.equal((await saved(await ok(sale()))).businessDate, '2026-12-20');
  assert.equal((await report('financial', '2026-12-17')).rows.length, 0);
});
