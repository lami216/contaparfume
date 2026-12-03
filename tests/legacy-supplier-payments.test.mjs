import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { POST as command } from '../app/api/command/route.ts';
import { POST as restore } from '../app/api/settings/restore/route.ts';
import { createSession } from '../lib/auth.ts';
import { createNativeBackup } from '../lib/backup.ts';
import { closeDatabase, getDatabase } from '../lib/sqlite.ts';

const origin = 'http://127.0.0.1:3481';
const headers = { Host: '127.0.0.1:3481', Origin: origin, 'Content-Type': 'application/json' };
const supplierId = 'legacy-supplier';
const bankId = 'account-bankily';

function setup(t, databasePath = ':memory:') {
  const env = {
    NODE_ENV: 'test',
    ALKARNA_DESKTOP: '1',
    ALKARNA_DATABASE_PATH: databasePath,
    ALKARNA_TEST_LICENSE_BYPASS: '1',
    SESSION_SECRET: 'synthetic-legacy-supplier-test-secret',
  };
  const previous = Object.keys(env).map(key => [key, process.env[key]]);
  Object.assign(process.env, env);
  closeDatabase();
  t.after(() => {
    closeDatabase();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  return getDatabase();
}

async function addUser(db, id, permissions) {
  await db.collection('users').insertOne({ id, username: id, name: id, isActive: true, permissions });
  return `conta_session=${createSession({ principalType: 'user', userId: id })}`;
}

const submit = async (body, cookie, key = crypto.randomUUID()) => {
  const response = await command(new Request(origin + '/api/command', {
    method: 'POST', headers: { ...headers, Cookie: cookie, 'Idempotency-Key': key }, body: JSON.stringify(body),
  }));
  return { status: response.status, body: await response.json() };
};

test('legacy supplier payments post, edit and void after restoring an _id-only supplier', async t => {
  const db = setup(t);
  const backup = await createNativeBackup(db);
  backup.collections.parties.push({ _id: supplierId, name: 'Test legacy supplier', receivable: 0, payable: 15 });
  const purchase = {
    id: 'synthetic-purchase', number: 'synthetic-purchase', kind: 'purchase', partyId: supplierId,
    status: 'posted', occurredAt: '2026-11-01T10:00:00.000Z', paymentMethod: 'note',
    total: 40, dueTotal: 40, paidTotal: 0, cashAmount: 0, lines: [],
  };
  const payment = {
    id: 'synthetic-payment', number: 'synthetic-payment', kind: 'payment', partyId: supplierId,
    status: 'posted', occurredAt: '2026-11-02T10:00:00.000Z', paymentMethod: bankId,
    partyCashDirection: 'pay', total: 25, dueTotal: 0, paidTotal: 25, cashAmount: 25, lines: [],
  };
  backup.collections.documents.push(purchase, payment);
  backup.collections.financialMovements.push({
    id: 'synthetic-bank-movement', documentId: payment.id, documentNumber: payment.number,
    partyId: supplierId, type: 'party-payment', direction: 'out', amount: 25, status: 'posted',
    occurredAt: payment.occurredAt, paymentMethod: bankId,
  });
  backup.collections.paymentAccounts.find(account => account.id === bankId).balance = 567;
  const restored = await restore(new Request(origin + '/api/settings/restore', {
    method: 'POST', headers, body: JSON.stringify(backup),
  }));
  assert.equal(restored.status, 200, JSON.stringify(await restored.json()));

  const payer = await addUser(db, 'payer', ['suppliers.pay', 'suppliers.pay.edit', 'suppliers.pay.delete']);
  const collector = await addUser(db, 'collector', ['customers.collect', 'customers.collect.edit', 'customers.collect.delete']);
  const originalDocuments = await db.collection('documents').find().toArray();
  const originalFinancial = await db.collection('financialMovements').find().toArray();
  const balances = async () => {
    const party = await db.collection('parties').findOne({ _id: supplierId });
    const bank = await db.collection('paymentAccounts').findOne({ id: bankId });
    return [party.receivable, party.payable, bank.balance];
  };
  const draft = { type: 'party-cash.post', partyId: supplierId, partyType: 'customer', direction: 'pay', amount: 5, paymentMethod: bankId };
  assert.equal((await submit(draft, collector)).status, 403, 'Caller-supplied party type cannot grant a supplier permission');
  assert.deepEqual(await balances(), [0, 15, 567]);
  const created = await submit(draft, payer, 'record-legacy-supplier-payment');
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.deepEqual(await submit(draft, payer, 'record-legacy-supplier-payment'), created);
  const documentId = created.body.id;
  const saved = await db.collection('documents').findOne({ id: documentId });
  assert.deepEqual([saved.partyId, saved.partyBalanceBefore, saved.partyBalanceDelta, saved.partyBalanceAfter], [supplierId, -15, 5, -10]);
  assert.deepEqual(await balances(), [0, 10, 562]);

  const edit = { ...draft, type: 'party-cash.update', documentId, amount: 7 };
  assert.equal((await submit(edit, collector)).status, 403);
  assert.equal((await submit(edit, payer)).status, 200);
  assert.deepEqual(await balances(), [0, 8, 560]);
  const voidPayment = { type: 'party-cash.void', documentId };
  assert.equal((await submit(voidPayment, collector)).status, 403);
  assert.equal((await submit(voidPayment, payer)).status, 200);
  assert.deepEqual(await balances(), [0, 15, 567]);
  assert.equal((await db.collection('parties').findOne({ _id: supplierId })).id, supplierId);
  for (const document of originalDocuments) assert.deepEqual(await db.collection('documents').findOne({ id: document.id }), document);
  for (const movement of originalFinancial) assert.deepEqual(await db.collection('financialMovements').findOne({ id: movement.id }), movement);
});

test('startup repairs previously restored identifiers once without reassigning ambiguous or current parties', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'alkarna-legacy-supplier-'));
  const db = setup(t, join(directory, 'test.sqlite'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const legacy = { _id: supplierId, name: 'Legacy supplier', payable: 15 };
  const legacyNull = { _id: 'legacy-null', id: null, name: 'Legacy supplier with null id', payable: 20 };
  const conflicted = { _id: 'in-use', name: 'Ambiguous legacy supplier', payable: 30 };
  const current = { _id: 'current-row', id: 'in-use', name: 'Current customer', partyType: 'customer', receivable: 100 };
  await db.collection('parties').insertMany([legacy, legacyNull, conflicted, current]);
  closeDatabase();
  const normalized = await getDatabase().collection('parties').find().toArray();
  assert.deepEqual(normalized, [{ ...legacy, id: supplierId }, { ...legacyNull, id: legacyNull._id }, conflicted, current]);
  closeDatabase();
  assert.deepEqual(await getDatabase().collection('parties').find().toArray(), normalized);
});
