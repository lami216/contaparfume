import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { SqliteDatabase, ensureDatabaseSchema } from '../lib/sqlite.ts';
import { accrueDueEmployees, handlePayrollCommand } from '../lib/payroll.ts';
import { buildReport, parseReportFilters } from '../lib/reports.ts';

const clock = day => new Date(`${day}T15:00:00.000Z`);
async function fixture(t) {
  const db = new SqliteDatabase(new Database(':memory:'));
  t.after(() => db.close());
  ensureDatabaseSchema(db);
  await db.dropDatabase();
  await db.collection('warehouses').insertOne({ _id: 'w', name: 'Synthetic warehouse', isSalesDefault: true });
  await db.collection('paymentAccounts').insertOne({ id: 'cash', code: 'cash', name: 'Synthetic cash', openingBalance: 10000, balance: 10000, isActive: true });
  await db.collection('products').insertOne({ id: 'p', name: 'Synthetic product', sku: '1', stocks: {} });
  await db.collection('documents').insertMany([
    { id: 'sale', number: 'SAL-SYNTHETIC', kind: 'sale', status: 'posted', businessDate: '2026-11-10', occurredAt: '2026-11-10T12:00:00.000Z',
      paymentMethod: 'note', total: 1000, paidTotal: 0, dueTotal: 1000,
      lines: [{ id: 'line', productId: 'p', quantity: 1, unitPrice: 1000, lineTotal: 1000, costAtSale: 100, grossProfit: 900 }] },
    { id: 'expense', number: 'EXP-SYNTHETIC', kind: 'expense', status: 'posted', occurredAt: '2026-11-11T12:00:00.000Z',
      total: 50, paidTotal: 0, dueTotal: 50, lines: [] },
  ]);
  const run = (body, at = '2026-11-20') => handlePayrollCommand(db, {}, body, clock(at));
  const create = (extra = {}) => run({ type: 'employee.create', name: 'Synthetic worker', startDate: '2026-11-01', amount: 600,
    intervalMonths: 1, entitlement: 'end', ...extra }, '2026-11-01');
  const sync = day => accrueDueEmployees(db, {}, { asOf: day, now: clock(day), context: 'synthetic-profit-periods' });
  const pay = (employeeId, amount, direction, at) => run({ type: 'employee-payment.post', employeeId, amount, direction, occurredAt: at, paymentMethod: 'cash' }, at);
  const employee = id => db.collection('employees').findOne({ id });
  const documents = () => db.collection('documents').find().toArray();
  const cash = async () => (await db.collection('paymentAccounts').findOne({ id: 'cash' })).balance;
  const snapshot = () => Promise.all(['employees', 'documents', 'financialMovements', 'paymentAccounts', 'auditEvents', 'products', 'stockMovements'].map(name => db.collection(name).find().toArray()));
  const report = async (from, to, type = 'overview') => {
    const before = await snapshot();
    const result = await buildReport(db, parseReportFilters(new URL(`http://local/?type=${type}&from=${from}&to=${to}&unpaged=true`)));
    assert.deepEqual(await snapshot(), before, 'Reading a profit or expense report never materializes salary, cash or an audit');
    return result;
  };
  return { db, run, create, sync, pay, employee, documents, cash, report };
}

const payrollValues = result => ['workersAccrued', 'workersPaid', 'workersReserveChange'].map(key => result.summary[key]);

test('creating or changing a future worker agreement cannot add available profit before the due date', async t => {
  const f = await fixture(t), baseline = await f.report('2026-11-01', '2026-11-29');
  const employeeId = await f.create();
  await f.create({ name: 'Synthetic future worker', startDate: '2026-12-01', entitlement: 'beginning', amount: 750 });
  assert.equal((await f.sync('2026-11-29')).created, 0);
  const employee = await f.employee(employeeId);
  await f.run({ type: 'employee.update', employeeId, expectedRevision: employee.revision, amount: 900, effectiveFrom: '2026-12-01', entitlement: 'end' });
  const result = await f.report('2026-11-01', '2026-11-29');
  assert.deepEqual(payrollValues(result), [0, 0, 0]);
  for (const key of ['sales', 'salesCost', 'expenses', 'netOperatingResult', 'ownerAvailableProfit']) assert.equal(result.summary[key], baseline.summary[key], key);
  assert.equal(result.summary.ownerAvailableProfit, 850);
  assert.equal(result.summary.workersProfitExpense, 0);
  assert.deepEqual(result.overviewDetails.workersAccrued, []);
  assert.equal(result.summary.currentWorkersUnpaidWages, 0);
  assert.equal((await f.documents()).some(row => row.kind === 'employee-accrual'), false);
  assert.equal(await f.cash(), 10000);
});

test('an advance has zero profit effect before due and the earned wage is charged exactly once on its real due date', async t => {
  const f = await fixture(t), employeeId = await f.create();
  const advance = await f.pay(employeeId, 200, 'withdraw', '2026-11-05');
  assert.equal((await f.sync('2026-11-29')).created, 0);
  const beforeDue = await f.report('2026-11-01', '2026-11-29');
  assert.deepEqual(payrollValues(beforeDue), [0, 0, 0]);
  assert.deepEqual([beforeDue.summary.expenses, beforeDue.summary.netOperatingResult, beforeDue.summary.ownerAvailableProfit], [50, 850, 850]);
  assert.deepEqual([beforeDue.summary.currentWorkersReceivable, beforeDue.summary.currentWorkersOwed], [200, 0]);
  assert.equal(beforeDue.invoices.some(row => row.documentId === advance), false);
  assert.equal(await f.cash(), 9800);
  assert.equal((await f.sync('2026-11-30')).created, 1);
  const earned = await f.report('2026-11-01', '2026-11-30');
  assert.deepEqual(payrollValues(earned), [600, 200, 400]);
  assert.deepEqual([earned.summary.expenses, earned.summary.netOperatingResult, earned.summary.ownerAvailableProfit], [250, 650, 250]);
  assert.equal(earned.summary.currentWorkersUnpaidWages, 400);
  assert.equal(earned.summary.workersProfitExpense, 600);
  const accrual = (await f.documents()).find(row => row.kind === 'employee-accrual');
  assert.deepEqual(earned.overviewDetails.workersAccrued.map(row => [row.documentId, row.value]), [[accrual.id, 600]]);
  assert.deepEqual(earned.overviewDetails.expenses.filter(row => row.employeeId).map(row => [row.documentId, row.value]), [[accrual.id, 200]]);
  const historical = await f.report('2026-11-01', '2026-11-29');
  assert.deepEqual(payrollValues(historical), [0, 0, 0]);
  assert.equal(historical.summary.ownerAvailableProfit, 850, 'Later salary entitlement must not leak into an earlier selected period');
  assert.equal((await f.sync('2026-11-30')).created, 0);
  assert.equal(await f.cash(), 9800);
});

test('paying an earlier earned wage releases only its already reserved part without adding profit or charging it twice', async t => {
  const f = await fixture(t), employeeId = await f.create();
  await f.sync('2026-11-30');
  const november = await f.report('2026-11-01', '2026-11-30');
  assert.deepEqual(payrollValues(november), [600, 0, 600]);
  assert.equal(november.summary.ownerAvailableProfit, 250);
  const payment = await f.pay(employeeId, 200, 'withdraw', '2026-12-02');
  const december = await f.report('2026-12-01', '2026-12-03');
  assert.deepEqual(payrollValues(december), [0, 200, -200]);
  assert.deepEqual([december.summary.expenses, december.summary.netOperatingResult, december.summary.ownerAvailableProfit], [200, -200, 0]);
  assert.equal((await f.report('2026-11-01', '2026-12-03')).summary.ownerAvailableProfit, 250);
  assert.equal((await f.report('2026-11-01', '2026-11-30')).summary.ownerAvailableProfit, 250);
  assert.equal(await f.cash(), 9800);
  await f.run({ type: 'employee-payment.void', documentId: payment, expectedRevision: 0, reason: 'Synthetic wage payment correction' }, '2026-12-03');
  const voided = await f.report('2026-12-01', '2026-12-03');
  assert.deepEqual(payrollValues(voided), [0, 0, 0]);
  assert.deepEqual([voided.summary.expenses, voided.summary.ownerAvailableProfit], [0, 0]);
  assert.equal((await f.report('2026-11-01', '2026-12-03')).summary.ownerAvailableProfit, 250);
  assert.equal(await f.cash(), 10000);
});

test('personal deposits before entitlement and refunds of earned wages never create extra available profit', async t => {
  const f = await fixture(t), employeeId = await f.create();
  await f.pay(employeeId, 100, 'deposit', '2026-11-05');
  const personalDeposit = await f.report('2026-11-01', '2026-11-29');
  assert.deepEqual(payrollValues(personalDeposit), [0, 0, 0]);
  assert.deepEqual([personalDeposit.summary.expenses, personalDeposit.summary.ownerAvailableProfit, personalDeposit.summary.currentWorkersOwed], [50, 850, 100]);
  await f.sync('2026-11-30');
  await f.pay(employeeId, 300, 'withdraw', '2026-11-30');
  const due = await f.report('2026-11-01', '2026-11-30');
  assert.deepEqual(payrollValues(due), [600, 200, 400]);
  assert.equal(due.summary.ownerAvailableProfit, 250);
  const refund = await f.pay(employeeId, 50, 'deposit', '2026-12-01');
  const refunded = await f.report('2026-12-01', '2026-12-01');
  assert.deepEqual(payrollValues(refunded), [0, -50, 50]);
  assert.deepEqual([refunded.summary.sales, refunded.summary.expenses, refunded.summary.netOperatingResult, refunded.summary.ownerAvailableProfit], [0, -50, 50, 0]);
  assert.deepEqual(refunded.overviewDetails.expenses.map(row => [row.documentId, row.value]), [[refund, -50]]);
  assert.equal((await f.report('2026-11-01', '2026-12-01')).summary.ownerAvailableProfit, 250);
  assert.equal(await f.cash(), 9850);
});

test('archiving or deleting a worker before their first due date cannot release an unearned salary reserve', async t => {
  const f = await fixture(t), employeeId = await f.create();
  await f.pay(employeeId, 80, 'deposit', '2026-11-05');
  const employee = await f.employee(employeeId);
  await f.run({ type: 'employee.archive', employeeId, expectedRevision: employee.revision, reason: 'Synthetic early departure' }, '2026-11-20');
  await f.run({ type: 'employee.delete', employeeId, expectedRevision: (await f.employee(employeeId)).revision, reason: 'Synthetic account closure' }, '2026-11-20');
  const result = await f.report('2026-11-01', '2026-11-30');
  assert.deepEqual(payrollValues(result), [0, 0, 0]);
  assert.deepEqual([result.summary.expenses, result.summary.ownerAvailableProfit, result.summary.currentWorkersUnpaidWages, result.summary.currentWorkersOwed], [50, 850, 0, 0]);
  const closure = (await f.documents()).find(row => row.kind === 'employee-closure');
  assert.deepEqual([closure.total, closure.salaryReserveReleased], [80, 0]);
  assert.equal((await f.documents()).some(row => row.kind === 'employee-accrual'), false);
  assert.equal(await f.cash(), 10080);
});

test('closing a previous-period earned wage reserve never creates profit in the closure period', async t => {
  const f = await fixture(t), employeeId = await f.create({ entitlement: 'beginning' });
  await f.sync('2026-11-01');
  await f.pay(employeeId, 200, 'withdraw', '2026-11-02');
  await f.run({ type: 'employee.archive', employeeId, expectedRevision: (await f.employee(employeeId)).revision, reason: 'Synthetic departure' }, '2026-11-20');
  const prior = await f.report('2026-11-01', '2026-11-30');
  assert.deepEqual([prior.summary.workersProfitExpense, prior.summary.ownerAvailableProfit], [600, 250]);
  const paidDocuments = (await f.documents()).filter(row => row.kind !== 'employee-closure');
  const cashBefore = await f.cash(), financeBefore = await f.db.collection('financialMovements').find().toArray();
  await f.run({ type: 'employee.delete', employeeId, expectedRevision: (await f.employee(employeeId)).revision, reason: 'Synthetic final debt closure' }, '2026-12-02');
  const closed = await f.report('2026-12-01', '2026-12-03');
  assert.deepEqual(payrollValues(closed), [0, 0, -400]);
  assert.deepEqual([closed.summary.workersProfitExpense, closed.summary.expenses, closed.summary.netOperatingResult, closed.summary.ownerAvailableProfit], [0, 0, 0, 0]);
  assert.deepEqual([closed.summary.currentWorkersOwed, closed.summary.currentWorkersUnpaidWages], [0, 0]);
  assert.deepEqual(closed.overviewDetails.workersAccrued, []);
  const combined = await f.report('2026-11-01', '2026-12-03');
  assert.deepEqual([combined.summary.expenses, combined.summary.workersProfitExpense, combined.summary.ownerAvailableProfit], [250, 600, 250]);
  assert.equal((await f.report('2026-11-01', '2026-11-30')).summary.ownerAvailableProfit, prior.summary.ownerAvailableProfit);
  assert.deepEqual((await f.documents()).filter(row => row.kind !== 'employee-closure'), paidDocuments);
  assert.equal(await f.cash(), cashBefore);
  assert.deepEqual(await f.db.collection('financialMovements').find().toArray(), financeBefore);
  assert.equal((await f.report('2026-12-01', '2026-12-03', 'expenses')).summary.total, 0);
});

test('closing unpaid wages in the same period cannot erase its earned wage cost either', async t => {
  const f = await fixture(t), employeeId = await f.create({ entitlement: 'beginning' });
  await f.sync('2026-11-01');
  await f.pay(employeeId, 200, 'withdraw', '2026-11-02');
  await f.run({ type: 'employee.archive', employeeId, expectedRevision: (await f.employee(employeeId)).revision, reason: 'Synthetic departure' }, '2026-11-20');
  const before = await f.report('2026-11-01', '2026-11-30');
  await f.run({ type: 'employee.delete', employeeId, expectedRevision: (await f.employee(employeeId)).revision, reason: 'Synthetic same-period closure' }, '2026-11-20');
  const after = await f.report('2026-11-01', '2026-11-30');
  assert.deepEqual(payrollValues(after), [600, 200, 0]);
  assert.deepEqual([after.summary.expenses, after.summary.netOperatingResult, after.summary.workersProfitExpense, after.summary.ownerAvailableProfit], [250, 650, 600, 250]);
  assert.equal(after.summary.ownerAvailableProfit, before.summary.ownerAvailableProfit);
  assert.deepEqual([after.summary.currentWorkersUnpaidWages, after.summary.currentWorkersOwed], [0, 0]);
  assert.equal(await f.cash(), 9800);
});
