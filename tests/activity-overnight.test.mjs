import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { overnightInvoice } from '../lib/activity-changes.ts';

test('the changes journal preserves overnight and manual perfume invoices on the real recording date after restart', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'alkarna-overnight-activity-'));
  const settings = {
    NODE_ENV: 'test', ALKARNA_DESKTOP: '1', ALKARNA_USER_DATA: folder,
    ALKARNA_DATABASE_PATH: join(folder, 'test.sqlite'), ALKARNA_LICENSE_STATE_PATH: join(folder, 'license.json'),
    ALKARNA_LICENSE_DISABLE_REGISTRY: '1', ALKARNA_TEST_LICENSE_BYPASS: '1',
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  let sqlite;
  t.after(async () => {
    sqlite?.closeDatabase();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(folder, { recursive: true, force: true });
  });
  sqlite = await import('../lib/sqlite.ts');
  sqlite.closeDatabase();
  const db = sqlite.initializeDatabase();
  await db.dropDatabase();
  const { POST } = await import('../app/api/command/route.ts');
  const { GET } = await import('../app/api/activity/route.ts');
  const { createSession, CAPABILITIES } = await import('../lib/auth.ts');
  await db.collection('users').insertMany([
    { id: 'owner', owner: true, name: 'Owner', username: 'owner', isActive: true, permissions: [] },
    { id: 'staff', name: 'Cashier', username: 'staff', isActive: true, permissions: CAPABILITIES },
  ]);
  await db.collection('warehouses').insertOne({ _id: 'w', name: 'Warehouse', isSalesDefault: true });
  await db.collection('paymentAccounts').insertOne({ id: 'cash', code: 'cash', name: 'Cash', isActive: true, balance: 1000, openingBalance: 1000 });
  await db.collection('products').insertOne({ id: 'p', sku: 'P1', name: 'Product', stocks: {}, pieceCost: 10 });

  await db.collection('products').insertMany([
    {id:'bottle',sku:'B1',name:'Bottle',perfumeForm:'bottle',stocks:{w:0},decantSizeMl:10,pieceCost:4},
    {id:'liquid',sku:'L1',name:'Decant',perfumeForm:'decant',perfumeStockUnit:'ml',stocks:{w:40},
      perfumeLots:[{id:'lot',sourceProductId:'p',sourceProductName:'Product',quantityUnit:'ml',originalQuantity:40,
        remainingQuantity:40,liquidUnitCost:1,landedUnitCost:1,stocks:{w:40},createdAt:'2026-01-01T00:00:00.000Z',conversionDocumentId:'split'}]},
  ]);

  const host = '127.0.0.1:3289', origin = 'http://' + host;
  function request(path, owner = true, body, key = randomUUID()) {
    const token = createSession(owner ? { principalType: 'owner' } : { principalType: 'user', userId: 'staff' });
    return new Request(origin + path, {
      method: body ? 'POST' : 'GET',
      headers: { Origin: origin, Host: host, Cookie: 'conta_session=' + token, 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(body),
    });
  }
  async function data(response) {
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  }
  async function save(body, owner = false, key = randomUUID()) {
    const input = request('/api/command', owner, body, key);
    return (await data(await POST(input))).id;
  }
  const journal = async (query, owner) => data(await GET(request('/api/activity?scope=changes&' + query, owner)));
  const purchase = { type: 'purchase.post', warehouseId: 'w', paymentMethod: 'cash', lines: [{ productId: 'p', quantity: 10, unitPrice: 10 }] };
  const sale = { type: 'sale.post', warehouseId: 'w', paymentMethod: 'cash', lines: [{ productId: 'p', quantity: 1, piecePrice: 30 }] };
  const cutoff = dayCutoff => save({ type: 'day-cutoff.update', dayCutoff }, true);
  const midnight = new Date(2027, 0, 1, 0, 0, 0, 0).valueOf();
  t.mock.timers.enable({ apis: ['Date'], now: midnight - 1000 });
  await cutoff('04:00');
  const before = await save(purchase);
  t.mock.timers.tick(1000);
  const start = await save(purchase, true);
  t.mock.timers.tick(30 * 60 * 1000);
  const key = randomUUID();
  const middle = await save(sale, false, key);
  assert.equal(await save(sale, false, key), middle);
  const bottles = await save({type:'decant-purchase.post',paymentMethod:'cash',cashAmount:12,
    lines:[{productId:'bottle',quantity:3,unitPrice:4}]});
  const decant = await save({type:'decant-sale.post',paymentMethod:'cash',cashAmount:25,
    lines:[{productId:'liquid',bottleProductId:'bottle',quantity:1,fillMl:10,unitPrice:25}]});
  const remainder = await save({type:'perfume-remainder-sale.post',productId:'liquid',lotId:'lot',warehouseId:'w',
    quantityMl:5,totalPrice:15,paymentMethod:'cash',cashAmount:15});
  // The operator can select a civil date explicitly during the overnight
  // window. It must still be visible even when it equals the calendar day.
  const { GET: notices } = await import('../app/api/invoice-date-alerts/route.ts');
  const pending = () => notices(request('/api/invoice-date-alerts')).then(data);
  assert.deepEqual(await pending(), { rows: [], total: 0 });
  const manual = await save({ ...sale, businessDate: '2027-01-01' });
  const reviewed = await pending();
  assert.equal(reviewed.total, 1);
  assert.deepEqual(reviewed.rows.map(row => [row.actor, row.operation, row.after]), [['Cashier', 'sale.post', '2027-01-01']]);
  t.mock.timers.tick(midnight + 4 * 60 * 60 * 1000 - 1 - Date.now());
  const end = await save(sale);
  t.mock.timers.tick(1);
  const closed = await save(sale);
  await cutoff('00:00');
  sqlite.closeDatabase();
  sqlite.initializeDatabase();

  const { rows } = await journal('entityType=document&from=2027-01-01&to=2027-01-01&export=1');
  assert.deepEqual(rows.map(row => row.entityId), [end, manual, remainder, decant, bottles, middle, start]);
  assert.equal(rows.some(row => row.entityId === before || row.entityId === closed), false);
  assert.deepEqual(rows.map(row => overnightInvoice(row).mode), ['automatic', 'manual', 'automatic', 'automatic', 'automatic', 'automatic', 'automatic']);
  assert.deepEqual(rows.map(row => row.businessDate), ['2026-12-31', '2027-01-01', ...Array(5).fill('2026-12-31')]);
  for (const row of rows) {
    assert.equal(overnightInvoice(row).time, '04:00');
    assert.equal(overnightInvoice(row).recordedAt, row.recordedAt);
    assert.equal(row.changes.find(c => c.entityId === row.entityId).after.recordedDay, '2027-01-01');
  }
  assert.equal((await journal('entityType=document&from=2026-12-31&to=2026-12-31')).total, 0);
  const filtered = await journal('action=perfume-remainder-sale.post&pageSize=1');
  assert.equal(filtered.total, 1);
  assert.equal(filtered.rows[0].entityId, remainder);
  assert.equal(overnightInvoice(filtered.rows[0]).mode, 'automatic');
  const edits = await journal('action=day-cutoff.update');
  assert.deepEqual(edits.rows.map(row => [row.changes[0].before.dayCutoff, row.changes[0].after.dayCutoff]),
    [['04:00', '00:00'], ['00:00', '04:00']]);
  assert.equal((await journal('action=day-cutoff.update', false)).total, 0);
});
