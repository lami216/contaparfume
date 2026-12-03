import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { SqliteDatabase, ensureDatabaseSchema } from '../lib/sqlite.ts';
import { allocateOwnerProfit, buildOwnerAccountsReport } from '../lib/owner-share-report.ts';
import { buildReport, parseReportFilters } from '../lib/reports.ts';
import { handleOwnerCommand } from '../lib/owners.ts';
import { execute as expenseCommand } from '../app/api/command/core-route.ts';
import { accrueDueEmployees, handlePayrollCommand } from '../lib/payroll.ts';
import { sqliteHarness } from './sqlite-harness.mjs';

const clock = day => new Date(day + 'T15:00:00.000Z');
const near = (actual, expected, message) => assert(Math.abs(actual - expected) < 1e-8, `${message}: ${actual} vs ${expected}`);
async function fixture(t) {
  const db = new SqliteDatabase(new Database(':memory:'));
  ensureDatabaseSchema(db); await db.dropDatabase(); t.after(() => db.close());
  await db.collection('paymentAccounts').insertOne({ id: 'cash', code: 'cash', name: 'Synthetic owner cash', balance: 10000, openingBalance: 10000, isActive: true });
  await db.collection('warehouses').insertOne({ _id: 'w', name: 'Synthetic warehouse', isSalesDefault: true });
  await db.collection('products').insertOne({ id: 'p', name: 'Synthetic source', pieceCost: 100, openingCost: 100, openingStock: 10, stocks: { w: 10 }, piecePrice: 200 });
  const owner = (name, day = '2026-08-01') => db.transaction(session => handleOwnerCommand(db, session, { type: 'owner.create', name }, expenseCommand, { now: clock(day) }));
  const action = (body, day = '2026-08-20') => db.transaction(session => handleOwnerCommand(db, session, body, expenseCommand, { now: clock(day) }));
  const draw = (ownerId, amount = 50, day = '2026-08-20') => action({ type: 'owner-draw.post', ownerId, amount, occurredAt: day, paymentMethod: 'cash', note: 'شراء\nSynthetic literal drawing note' }, day);
  const sale = async (id = 'sale-august', day = '2026-08-15', revenue = 1000, cost = 100) => db.collection('documents').insertOne({
    id, number: id, kind: 'sale', status: 'posted', revision: 0, occurredAt: day + 'T13:00:00.000Z', businessDate: day,
    partyId: null, partyName: 'Synthetic direct sale', paymentMethod: 'cash', warehouseId: 'w', total: revenue, paidTotal: revenue, dueTotal: 0,
    lines: [{ id: id + '-line', productId: 'p', description: 'Synthetic source', quantity: 5, unitPrice: revenue / 5, lineTotal: revenue, ...(cost === null ? {} : { costAtSale: cost, grossProfit: revenue - cost * 5 }) }],
  });
  const state = () => Promise.all(['owners', 'documents', 'financialMovements', 'paymentAccounts', 'products', 'stockMovements', 'parties', 'employees', 'auditEvents', 'appSettings', 'commandReceipts'].map(name => db.collection(name).find().toArray()));
  const report = day => buildOwnerAccountsReport(db, clock(day));
  const overview = (from, to, fast = false) => buildReport(db, parseReportFilters(new URL(`http://local/?type=overview&from=${from}&to=${to}&unpaged=true`)), { overviewPerformanceOnly: fast });
  return { db, owner, action, draw, sale, state, report, overview };
}

test('notional allocation uses stable IDs and0.001 remainder without changing actual stored money', () => {
  assert.deepEqual([...allocateOwnerProfit(500, ['b', 'a'])], [['a', 250], ['b', 250]]);
  assert.deepEqual([...allocateOwnerProfit(1, ['c', 'b', 'a'])], [['a', 0.334], ['b', 0.333], ['c', 0.333]]);
  near([...allocateOwnerProfit(1.23456, ['a', 'b', 'c'])].reduce((sum, [, amount]) => sum + amount, 0), 1.235, 'Only allocation precision is rounded');
  for (const value of [0, -100, NaN, Infinity]) assert.equal(allocateOwnerProfit(value, ['a']).size, 0);
  assert.equal(allocateOwnerProfit(500, []).size, 0);
});

test('profit of 500 assigns 250 each; actual drawing of 50 gives store 450 and monthly balances of 200 and 250 exactly once', async t => {
  const f = await fixture(t), a = await f.owner('Synthetic A'), b = await f.owner('Synthetic B');
  await f.sale(); const withdrawal = await f.draw(a), before = await f.state();
  const report = await f.report('2026-09-10'), august = report.months.find(row => row.month === '2026-08');
  assert.equal(report.today, '2026-09-10'); assert.equal(report.currentMonth, '2026-09');
  assert.deepEqual([august.closed, august.canClose, august.costKnown, august.profitBeforeDraws, august.drawn, august.availableProfit], [false, true, true, 500, 50, 450]);
  assert.equal(august.shares.find(row => row.ownerId === a).balance, 200);
  assert.equal(august.shares.find(row => row.ownerId === b).balance, 250);
  assert.equal(report.withdrawals.find(row => row.id === withdrawal).note, 'شراء\nSynthetic literal drawing note');
  const repeated = await f.report('2026-09-10'); assert.deepEqual(repeated, report);
  assert.deepEqual(await f.state(), before, 'Report creates no allocation document, accrual, audit marker, cash/debt/stock mutation or cache write');
  const original = await f.db.collection('documents').findOne({ id: withdrawal });
  await f.action({ type: 'owner-draw.update', documentId: withdrawal, expectedRevision: original.revision, amount: 70 });
  const edited = await f.report('2026-09-10');
  assert.equal(edited.months[0].shares.find(row => row.ownerId === a).balance, 180); assert.equal(edited.months[0].availableProfit, 430); assert.equal(edited.months[0].profitBeforeDraws, 500);
  const revised = await f.db.collection('documents').findOne({ id: withdrawal });
  await f.action({ type: 'owner-draw.void', documentId: withdrawal, expectedRevision: revised.revision });
  const canceled = await f.report('2026-09-10');
  assert.equal(canceled.months[0].shares.find(row => row.ownerId === a).balance, 250); assert.equal(canceled.months[0].drawn, 0); assert.equal(canceled.withdrawals.find(row => row.id === withdrawal).status, 'voided');
  assert.equal((await f.db.collection('paymentAccounts').findOne({ id: 'cash' })).balance, 10000);
});

test('an open month shows provisional allocations and only an ended month can be closed manually', async t => {
  const f = await fixture(t), a = await f.owner('Synthetic month A'), b = await f.owner('Synthetic month B');
  await f.sale(); await f.draw(a);
  const open = await f.report('2026-08-31');
  assert.equal(open.months[0].closed, false); assert.equal(open.months[0].canClose, false); assert.equal(open.months[0].availableProfit, 450);
  assert.deepEqual(open.months[0].shares.map(row => row.allocated), [250, 250]);
  assert.equal(open.months[0].shares.find(row => row.ownerId === a).balance, 200);
  await assert.rejects(f.action({ type: 'owner-month.close', month: '2026-08', expectedRevision: 0, carry: [] }, '2026-08-31'));
  const before = await f.state(), ended = await f.report('2026-09-01');
  assert.equal(ended.months[0].closed, false); assert.equal(ended.months[0].canClose, true);
  assert.equal(ended.months[0].shares.find(row => row.ownerId === b).allocated, 250);
  assert.deepEqual(await f.state(), before, 'Crossing a month boundary does not post a closing');
});

test('later enrollment does not dilute older months and renaming preserves original drawing names', async t => {
  const f = await fixture(t), a = await f.owner('Synthetic original name'), b = await f.owner('Synthetic peer');
  await f.sale(); await f.draw(a); const c = await f.owner('Synthetic later owner', '2026-09-10');
  await f.sale('sale-september', '2026-09-15', 800, 100);
  const renamed = await f.db.collection('owners').findOne({ id: a });
  await f.action({ type: 'owner.update', id: a, expectedRevision: renamed.revision, name: 'Synthetic renamed owner' }, '2026-09-20');
  const report = await f.report('2026-10-01');
  assert.deepEqual(report.months.map(row => row.month), ['2026-08', '2026-09', '2026-10']);
  const [august, september] = report.months;
  assert.equal(august.shares.find(row => row.ownerId === a).balance, 200);
  assert.equal(august.shares.find(row => row.ownerId === b).balance, 250);
  assert.equal(august.shares.find(row => row.ownerId === c)?.allocated ?? 0, 0);
  assert.equal(september.shares.length, 3);
  assert.equal(september.shares.reduce((sum, row) => sum + row.allocated, 0), 300);
  for (const row of september.shares) assert(Math.abs(row.balance - 100) <= 0.021);
  assert.equal(report.withdrawals[0].ownerName, 'Synthetic original name'); assert.equal(report.owners.find(row => row.id === a).name, 'Synthetic renamed owner');
});

test('fast monthly basis equals the full overview with earned wages once, ordinary expense and unchanged decant effects', async t => {
  const f = await fixture(t), a = await f.owner('Synthetic basis A'); await f.owner('Synthetic basis B'); await f.sale(); await f.draw(a);
  await f.db.transaction(session => expenseCommand(f.db, session, { type: 'expense.post', title: 'Synthetic shop expense', amount: 40, paymentMethod: 'cash', occurredAt: '2026-08-18' }));
  await f.db.collection('documents').updateOne({ title: 'Synthetic shop expense' }, { $set: { ownerId: null, ownerName: null } });
  const worker = await f.db.transaction(session => handlePayrollCommand(f.db, session, { type: 'employee.create', name: 'Synthetic basis worker', amount: 100, startDate: '2026-08-01', intervalMonths: 1, entitlement: 'beginning' }, clock('2026-08-01')));
  assert.equal(await f.db.collection('documents').countDocuments({ kind: 'employee-accrual', employeeId: worker }), 0, 'Creating a worker card alone does not materialize salary');
  await f.db.transaction(session => accrueDueEmployees(f.db, session, { asOf: '2026-08-20', now: clock('2026-08-20'), context: 'synthetic-owner-report-basis' }));
  const accruals = await f.db.collection('documents').find({ kind: 'employee-accrual', employeeId: worker, status: 'posted' }).toArray();
  assert.equal(accruals.reduce((sum, document) => sum + document.total, 0), 100, 'The fixture explicitly posts the actual August entitlement before withdrawing');
  await f.db.transaction(session => handlePayrollCommand(f.db, session, { type: 'employee-payment.post', employeeId: worker, direction: 'withdraw', amount: 20, occurredAt: '2026-08-20', paymentMethod: 'cash' }, clock('2026-08-20')));
  await f.db.collection('documents').insertMany([
    { id: 'synthetic-consumption', kind: 'adjustment', status: 'posted', occurredAt: '2026-08-21T12:00:00.000Z', perfumeStockOperationType: 'consumption', inventoryLoss: 25, lines: [] },
    { id: 'synthetic-bottle-gain', kind: 'adjustment', status: 'posted', occurredAt: '2026-08-22T12:00:00.000Z', perfumeStockOperationType: 'bottle-reconciliation', inventoryGain: 10, lines: [] },
    { id: 'synthetic-neutral-count', kind: 'adjustment', status: 'posted', occurredAt: '2026-08-23T12:00:00.000Z', perfumeStockOperationType: 'reconciliation', perfumeStockTreatment: 'quantity-correction', inventoryLoss: 9999, lines: [] },
  ]);
  const before = await f.state(), ordinary = await f.overview('2026-08-01', '2026-08-31'), fast = await f.overview('2026-08-01', '2026-08-31', true);
  for (const key of ['salesProfit', 'costKnown', 'unknownRevenue', 'expenses', 'ordinaryExpenses', 'inventoryLoss', 'inventoryGain', 'netOperatingResult', 'workersReserveChange', 'workersProfitExpense', 'ownerAvailableProfit']) assert.equal(fast.summary[key], ordinary.summary[key], key);
  assert.deepEqual([ordinary.summary.workersAccrued, ordinary.summary.workersExpense, ordinary.summary.workersReserveChange, ordinary.summary.workersProfitExpense], [100, 20, 80, 100], 'Cash wage expense and reserve remain visible, but the earned wage is charged once');
  assert.deepEqual([ordinary.summary.ordinaryExpenses, ordinary.summary.inventoryLoss, ordinary.summary.inventoryGain], [90, 25, 10], 'Owner drawing50 and ordinary expense40 retain the same independent decant loss/gain basis');
  const report = await f.report('2026-09-01'), august = report.months[0];
  assert.deepEqual([august.profitBeforeDraws, august.drawn, august.availableProfit], [345, 50, 295]);
  assert.deepEqual(august.shares.map(row => row.allocated), [172.5, 172.5]);
  assert.deepEqual(await f.state(), before, 'Monthly computation does not synchronize payroll or touch decant lots');
});

test('paying and closing an older worker wage cannot create a later owner share or dilute existing shares', async t => {
  const f = await fixture(t), a = await f.owner('Synthetic wage owner A'); await f.owner('Synthetic wage owner B');
  await f.sale(); await f.draw(a);
  const payroll = (body, at) => f.db.transaction(session => handlePayrollCommand(f.db, session, body, clock(at)));
  const employee = id => f.db.collection('employees').findOne({ id });
  const worker = await payroll({ type: 'employee.create', name: 'Synthetic old-wage worker', amount: 100, startDate: '2026-08-01', intervalMonths: 1, entitlement: 'beginning' }, '2026-08-01');
  await f.db.transaction(session => accrueDueEmployees(f.db, session, { asOf: '2026-08-20', now: clock('2026-08-20') }));
  await payroll({ type: 'employee-payment.post', employeeId: worker, direction: 'withdraw', amount: 20, paymentMethod: 'cash', occurredAt: '2026-08-20' }, '2026-08-20');
  await payroll({ type: 'employee.archive', employeeId: worker, expectedRevision: (await employee(worker)).revision, reason: 'Synthetic August departure' }, '2026-08-21');
  const before = await f.report('2026-10-01');
  const augustBefore = before.months.find(row => row.month === '2026-08');
  assert.deepEqual([augustBefore.profitBeforeDraws, augustBefore.drawn, augustBefore.availableProfit], [400, 50, 350]);
  assert.deepEqual(before.owners.map(row => row.allocated), [200, 200]);
  await payroll({ type: 'employee-payment.post', employeeId: worker, direction: 'withdraw', amount: 30, paymentMethod: 'cash', occurredAt: '2026-09-02' }, '2026-09-02');
  const septemberPaid = await f.overview('2026-09-01', '2026-09-30');
  assert.deepEqual([septemberPaid.summary.expenses, septemberPaid.summary.workersReserveChange, septemberPaid.summary.workersProfitExpense, septemberPaid.summary.ownerAvailableProfit], [30, -30, 0, 0]);
  assert.deepEqual((await f.report('2026-10-01')).owners, before.owners, 'An old wage cash payment creates no new allocation or second wage charge');
  const moneyBefore = await f.db.collection('paymentAccounts').find().toArray();
  const financeBefore = await f.db.collection('financialMovements').find().toArray();
  const documentsBefore = await f.db.collection('documents').find().toArray();
  await payroll({ type: 'employee.delete', employeeId: worker, expectedRevision: (await employee(worker)).revision, reason: 'Synthetic September closure' }, '2026-09-03');
  const closure = await f.db.collection('documents').findOne({ employeeId: worker, kind: 'employee-closure' });
  assert.deepEqual([closure.total, closure.salaryReserveReleased], [50, 50]);
  const ordinary = await f.overview('2026-09-01', '2026-09-30'), fast = await f.overview('2026-09-01', '2026-09-30', true);
  for (const key of ['ordinaryExpenses', 'workersProfitExpense', 'workersReserveChange', 'ownerAvailableProfit']) assert.equal(fast.summary[key], ordinary.summary[key], key);
  assert.deepEqual([ordinary.summary.expenses, ordinary.summary.workersReserveChange, ordinary.summary.workersProfitExpense, ordinary.summary.ownerAvailableProfit], [30, -80, 0, 0]);
  const after = await f.report('2026-10-01'), september = after.months.find(row => row.month === '2026-09');
  assert.deepEqual([september.profitBeforeDraws, september.availableProfit], [0, 0]);
  assert.deepEqual(september.shares.map(row => row.allocated), [0, 0]);
  assert.deepEqual(after.owners, before.owners);
  assert.deepEqual(after.months.find(row => row.month === '2026-08'), augustBefore);
  for (const document of documentsBefore) assert.deepEqual(await f.db.collection('documents').findOne({ id: document.id }), document);
  assert.deepEqual(await f.db.collection('paymentAccounts').find().toArray(), moneyBefore);
  assert.deepEqual(await f.db.collection('financialMovements').find().toArray(), financeBefore);
  const saved = await f.state(); await f.report('2026-10-01'); assert.deepEqual(await f.state(), saved, 'Repeating owner projection never writes an allocation or cash movement');
});

test('negative and unknown closed months do not invent shares; empty enrollment still exposes current store performance', async t => {
  for (const cost of [100, null]) await t.test(cost === null ? 'unknown' : 'loss', async t => {
    const f = await fixture(t), a = await f.owner('Synthetic loss owner'); await f.sale('sale-uncertain', '2026-08-15', 100, cost); await f.draw(a);
    const before = await f.state(), report = await f.report('2026-09-01'), august = report.months[0];
    assert.equal(august.shares[0].allocated, cost === null ? null : 0);
    assert.equal(august.shares[0].balance, cost === null ? null : -50);
    assert.equal(august.costKnown, cost !== null); assert.equal(august.profitBeforeDraws, cost === null ? null : -400); assert.equal(august.availableProfit, cost === null ? null : -450);
    assert.deepEqual(await f.state(), before);
    if (cost === null) {
      const close = { type: 'owner-month.close', month: '2026-08', expectedRevision: 0, carry: [{ ownerId: a, carryForward: false }] };
      await assert.rejects(f.action(close, '2026-09-01'), /تكلفة بعض المبيعات/);
      await f.action({ ...close, percentages: [{ ownerId: a, percent: 0 }] }, '2026-09-01');
      const zero = (await f.report('2026-09-01')).months[0];
      assert.deepEqual([zero.closed, zero.costKnown, zero.shares[0].allocated, zero.shares[0].balance, zero.shares[0].carryAmount], [true, false, 0, -50, 0]);
    }
  });
  const f = await fixture(t); await f.sale('current-unenrolled', '2026-08-15');
  const empty = await f.report('2026-08-20'); assert.deepEqual(empty.owners, []); assert.equal(empty.months.length, 1); assert.equal(empty.months[0].availableProfit, 500); assert.deepEqual(empty.months[0].shares, []);
});

test('monthly percentages, positive or negative carry and explicit reset stay isolated and freeze at close', async t => {
  const f = await fixture(t), a = await f.owner('Synthetic August A'), b = await f.owner('Synthetic August B');
  await f.sale('earlier-sale', '2026-07-11');
  await f.sale('synthetic-august', '2026-08-15', 800);
  await f.sale('synthetic-september', '2026-09-15', 1000);
  const drawId = await f.draw(a, 200);
  await f.draw(b, 100);
  const month = async (day, key) => (await f.report(day)).months.find(row => row.month === key);
  const share = (row, ownerId) => row.shares.find(entry => entry.ownerId === ownerId);
  const percentages = (month, values, expectedRevision = 0) => ({ type: 'owner-month.update', month, percentages: values.map(([ownerId, percent]) => ({ ownerId, percent })), expectedRevision });
  const close = (month, carry, expectedRevision = 0) => ({ type: 'owner-month.close', month, expectedRevision, carry: carry.map(([ownerId, carryForward]) => ({ ownerId, carryForward })) });
  const july = await month('2026-08-19', '2026-07');
  assert.equal(july.profitBeforeDraws, 500);
  assert(july.shares.every(row => row.percent === 0 && row.allocated === 0));
  await f.action(close('2026-07', july.shares.map(row => [row.ownerId, false]), july.revision), '2026-08-19');
  assert.equal((await month('2026-08-19', '2026-07')).closed, true);
  const revision = (await month('2026-08-30', '2026-08')).revision;
  await assert.rejects(f.action(percentages('2026-08', [[a, 70], [b, 40]], revision), '2026-08-30'));
  await f.action(percentages('2026-08', [[a, 70], [b, 20]], revision), '2026-08-30');
  let august = await month('2026-08-30', '2026-08');
  assert.deepEqual([august.profitBeforeDraws, august.availableProfit, share(august, a).allocated, share(august, b).allocated], [300, 0, 210, 60]);
  await f.action(percentages('2026-08', [[a, 50], [b, 50]], august.revision), '2026-08-30');
  august = await month('2026-09-20', '2026-08');
  assert.deepEqual([share(august, a).balance, share(august, b).balance], [-50, 50]);
  const cashBefore = await f.db.collection('paymentAccounts').findOne({ id: 'cash' });
  const movementsBefore = await f.db.collection('financialMovements').find().toArray();
  const documentsBefore = await f.db.collection('documents').find().toArray();
  await f.action(close('2026-08', [[a, true], [b, true]], august.revision), '2026-09-20');
  const frozen = await month('2026-09-20', '2026-08');
  assert.equal(frozen.closed, true);
  assert.deepEqual([share(frozen, a).carryAmount, share(frozen, b).carryAmount], [-50, 50]);
  let september = await month('2026-09-20', '2026-09');
  assert.deepEqual([share(september, a).openingBalance, share(september, b).openingBalance], [-50, 50]);
  await f.action(percentages('2026-09', [[a, 20], [b, 80]], september.revision), '2026-09-20');
  september = await month('2026-09-20', '2026-09');
  assert.deepEqual([share(september, a).balance, share(september, b).balance], [50, 450]);
  const scoped = await buildOwnerAccountsReport(f.db, clock('2026-09-20'), '2026-09');
  assert.deepEqual(scoped.months.find(row => row.month === '2026-09'), september);
  assert.deepEqual(scoped.months.map(row => [row.month, row.closed]), [['2026-07', true], ['2026-08', true], ['2026-09', false]]);
  await assert.rejects(f.action(percentages('2026-08', [[a, 0], [b, 100]], frozen.revision), '2026-09-20'));
  await assert.rejects(f.action({ type: 'owner-draw.void', documentId: drawId, expectedRevision: 0 }, '2026-09-20'));
  assert.deepEqual(await f.db.collection('paymentAccounts').findOne({ id: 'cash' }), cashBefore);
  assert.deepEqual(await f.db.collection('financialMovements').find().toArray(), movementsBefore);
  assert.deepEqual(await f.db.collection('documents').find().toArray(), documentsBefore);
  await f.action(close('2026-09', [[a, false], [b, false]], september.revision), '2026-10-03');
  const october = await month('2026-10-03', '2026-10');
  assert.deepEqual(october.shares.map(row => row.openingBalance), [0, 0]);
  await f.db.collection('documents').updateOne({ id: 'synthetic-august' }, { $set: { status: 'voided' } });
  assert.deepEqual(await month('2026-10-03', '2026-08'), frozen, 'Later changes elsewhere do not rewrite the closed owner statement');
});

test('actual GET requires license and owners.view and performs no database writes for a viewer', async t => {
  const keys = ['ALKARNA_USER_DATA', 'ALKARNA_DATABASE_PATH', 'ALKARNA_LICENSE_STATE_PATH', 'ALKARNA_LICENSE_DISABLE_REGISTRY', 'ALKARNA_TEST_LICENSE_BYPASS', 'ALKARNA_DESKTOP'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]])), h = await sqliteHarness();
  Object.assign(process.env, { ALKARNA_USER_DATA: h.directory, ALKARNA_LICENSE_STATE_PATH: join(h.directory, 'synthetic-license.json'), ALKARNA_LICENSE_DISABLE_REGISTRY: '1', ALKARNA_TEST_LICENSE_BYPASS: '1', ALKARNA_DESKTOP: '1' });
  t.after(async () => { await h.close(); for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; } });
  await h.reset();
  const { GET } = await import('../app/api/owners/route.ts'), auth = await import('../lib/auth.ts');
  const request = token => new Request('http://127.0.0.1:3219/api/owners', { headers: token ? { Cookie: `conta_session=${token}` } : {} });
  assert.equal((await GET(request())).status, 200, 'Standard zero-user local principal can read');
  await h.db.collection('users').insertMany([
    { id: 'viewer', name: 'Synthetic owner viewer', username: 'viewer', isActive: true, permissions: ['owners.view'] },
    { id: 'reporter', name: 'Synthetic ordinary reporter', username: 'reporter', isActive: true, permissions: ['reports.view'] },
  ]);
  assert.equal((await GET(request())).status, 401);
  assert.equal((await GET(request(auth.createSession({ principalType: 'user', userId: 'reporter' })))).status, 403);
  const token = auth.createSession({ principalType: 'user', userId: 'viewer' });
  const snapshot = () => Promise.all(['owners', 'employees', 'documents', 'auditEvents', 'appSettings', 'commandReceipts', 'paymentAccounts', 'products'].map(name => h.db.collection(name).find().toArray()));
  const before = await snapshot(), response = await GET(request(token)); assert.equal(response.status, 200);
  assert.equal((await response.json()).today, new Date().toISOString().slice(0, 10)); assert.deepEqual(await snapshot(), before);
  process.env.ALKARNA_TEST_LICENSE_BYPASS = '0'; assert.equal((await GET(request(token))).status, 402);
});
