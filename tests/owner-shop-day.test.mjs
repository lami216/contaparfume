import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { SqliteDatabase, ensureDatabaseSchema } from '../lib/sqlite.ts';
import { handleOwnerCommand, validateOwnerSnapshot } from '../lib/owners.ts';
import { buildOwnerAccountsReport } from '../lib/owner-share-report.ts';
import { execute as expenseCommand } from '../app/api/command/core-route.ts';
import { saveDayCutoff } from '../lib/shop-day-settings.ts';

test('owner withdrawals follow the posting cutoff through New Year; a previous month cannot close early', async t => {
  const db = new SqliteDatabase(new Database(':memory:'));
  t.after(() => db.close());
  ensureDatabaseSchema(db);
  await db.dropDatabase();
  await db.collection('paymentAccounts').insertOne({
    id: 'cash', code: 'cash', name: 'Test', balance: 1000, openingBalance: 1000, isActive: true,
  });
  await saveDayCutoff(db, '04:00');
  const old = new Date(2026, 11, 31, 23, 55);
  t.mock.timers.enable({ apis: ['Date'], now: old });
  const run = input => db.transaction(session => handleOwnerCommand(db, session, input, expenseCommand));
  const ownerId = await run({ type: 'owner.create', name: 'A' });
  const draw = { type: 'owner-draw.post', ownerId, amount: 25, paymentMethod: 'cash', useSaveDay: true };
  const first = await run(draw);
  const midnight = new Date(2027, 0, 1, 0, 30);
  t.mock.timers.setTime(midnight.valueOf());
  const second = await run(draw);
  const december = await buildOwnerAccountsReport(db);
  assert.equal(december.today, '2026-12-31');
  assert.equal(december.currentMonth, '2026-12');
  assert.equal(december.months.at(-1).canClose, false);
  assert.equal(december.months.at(-1).drawn, 50);
  assert.deepEqual(december.withdrawals.map(row => row.id), [second, first]);
  assert.equal(december.withdrawals[0].recordedAt, midnight.toISOString());
  await assert.rejects(run({ type: 'owner-month.close', month: '2026-12', expectedRevision: 0 }), error => error.status === 409);
  await assert.rejects(run({ ...draw, occurredAt: '2027-01-01' }), error => error.status === 400);
  t.mock.timers.setTime(new Date(2027, 0, 1, 4, 0).valueOf());
  await run(draw);
  const january = await buildOwnerAccountsReport(db);
  assert.equal(january.today, '2027-01-01');
  assert.deepEqual(january.months.map(row => [row.month, row.canClose, row.drawn]), [['2026-12', true, 50], ['2027-01', false, 25]]);
  assert.equal((await db.collection('paymentAccounts').findOne({ id: 'cash' })).balance, 925);
  const rows = name => db.collection(name).find().toArray();
  validateOwnerSnapshot(await rows('owners'), await rows('documents'), await rows('financialMovements'));
});
