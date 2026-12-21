import assert from 'node:assert/strict';
import test, { before, beforeEach, after } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';

const origin = 'http://127.0.0.1:3289', endpoint = '/api/invoice-date-alerts';
const prefix = 'alkarna-invoice-date-alerts-', environment = new Map();
let directory, sqlite, db, auth, command, alerts;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), prefix));
  for (const [key, value] of Object.entries({
    NODE_ENV: 'test', ALKARNA_DESKTOP: '1', ALKARNA_USER_DATA: join(directory, 'profile'),
    ALKARNA_DATABASE_PATH: join(directory, 'data.sqlite'), ALKARNA_LICENSE_STATE_PATH: join(directory, 'license.json'),
    ALKARNA_LICENSE_DISABLE_REGISTRY: '1', ALKARNA_TEST_LICENSE_BYPASS: '1',
  })) { environment.set(key, process.env[key]); process.env[key] = value; }
  sqlite = await import('../lib/sqlite.ts');
  sqlite.closeDatabase();
  db = sqlite.initializeDatabase();
  auth = await import('../lib/auth.ts');
  ({ POST: command } = await import('../app/api/command/route.ts'));
  alerts = await import('../app/api/invoice-date-alerts/route.ts');
});
beforeEach(async () => {
  await db.dropDatabase();
  await db.collection('users').insertMany([
    { id: 'owner', name: 'Synthetic owner', username: 'owner', usernameNormalized: 'owner', owner: true, isActive: true, permissions: [] },
    { id: 'staff', name: 'Synthetic cashier', username: 'staff', usernameNormalized: 'staff', isActive: true,
      permissions: ['activity.view', 'pos.view', 'pos.create', 'pos.edit', 'purchases.view', 'purchases.create', 'purchases.edit'] },
  ]);
  await db.collection('warehouses').insertOne({ _id: 'w', name: 'Synthetic warehouse', isSalesDefault: true });
  await db.collection('paymentAccounts').insertOne({ id: 'cash', code: 'cash', name: 'Synthetic cash', isActive: true, balance: 1000, openingBalance: 1000 });
  await db.collection('products').insertOne({ id: 'p', name: 'Synthetic product', sku: 'SYN-1', stocks: {}, pieceCost: 10 });
});
after(async () => {
  sqlite?.closeDatabase();
  for (const [key, value] of environment) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  if (directory) {
    const target = resolve(directory);
    assert(target.startsWith(resolve(tmpdir()) + sep) && target.split(sep).at(-1).startsWith(prefix));
    await rm(target, { recursive: true, force: true });
  }
});

function request(path, staff, body, key = randomUUID()) {
  const session = auth.createSession(staff ? { principalType: 'user', userId: 'staff' } : { principalType: 'owner' });
  return new Request(origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Host: '127.0.0.1:3289', Origin: origin, Cookie: 'conta_session=' + session,
      'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(body),
  });
}
async function save(body, key) {
  const operation = request('/api/command', true, body, key);
  if (body.businessDate) {
    const preview = operation.clone();
    preview.headers.set('X-Invoice-Date-Review','prepare');
    const response = await command(preview);
    const review = await response.json();
    assert.equal(response.status, 200,JSON.stringify(review));
    if (review.id) return review.id;
    assert.equal(review.day,body.businessDate);
    operation.headers.set('X-Invoice-Date-Review',review.ticket);
  }
  const response = await command(operation);
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  return result.id;
}
async function unread() {
  const response = await alerts.GET(request(endpoint, false));
  assert.equal(response.status, 200);
  const { rows, total } = await response.json();
  assert.equal(total, rows.length);
  return rows;
}
const acknowledge = (ids, staff = false) => alerts.POST(request(endpoint, staff, { ids }));
const accountingState = () => Promise.all(['documents', 'paymentAccounts', 'financialMovements', 'stockMovements', 'products', 'parties']
  .map(name => db.collection(name).find().sort({ id: 1 }).toArray()));
const correct = (kind, documentId, businessDate) => ({ type: kind + '.update', documentId, businessDate, dateOnly: true, expectedRevision: 0 });

test('only the owner can inspect and acknowledge exact staff date alerts, without hiding a later correction', async () => {
  const purchase = { type: 'purchase.post', warehouseId: 'w', paymentMethod: 'cash', lines: [{ productId: 'p', quantity: 10, unitPrice: 10 }] };
  const sale = { type: 'sale.post', warehouseId: 'w', paymentMethod: 'cash', lines: [{ productId: 'p', quantity: 1, piecePrice: 20 }] };
  await save(purchase);
  await save(sale);
  assert.deepEqual(await unread(), []);
  const start = Date.now(), key = randomUUID();
  const purchaseId = await save({ ...purchase, businessDate: '2024-04-14' });
  const saleId = await save({ ...sale, businessDate: '2024-04-15' });
  const edit = correct('sale', saleId, '2024-04-16');
  await save(edit, key);
  await save(edit, key);
  const first = await unread();
  assert.deepEqual(first.map(row => [row.operation, row.before, row.after]), [
    ['sale.update', '2024-04-15', '2024-04-16'],
    ['sale.post', null, '2024-04-15'],
    ['purchase.post', null, '2024-04-14'],
  ]);
  assert.equal(new Set(first.map(row => row.id)).size, 3);
  for (const row of first) {
    assert.ok(row.id && row.reference);
    assert.equal(row.actor, 'Synthetic cashier');
    assert.ok(Date.parse(row.recordedAt) >= start && Date.parse(row.recordedAt) <= Date.now());
  }
  const ids = first.map(row => row.id);
  assert.equal((await alerts.GET(request(endpoint, true))).status, 403);
  assert.equal((await acknowledge(ids, true)).status, 403);
  assert.deepEqual(await unread(), first);

  // The owner is still looking at the original rows when another event arrives.
  await save(correct('purchase', purchaseId, '2024-04-17'));
  const [newest, ...earlier] = await unread();
  assert.deepEqual(earlier, first);
  assert.deepEqual([newest.operation, newest.before, newest.after], ['purchase.update', '2024-04-14', '2024-04-17']);
  const beforeRead = await accountingState();
  for (let pass = 0; pass < 2; pass++) {
    assert.equal((await acknowledge([ids[0], ids[2]])).status, 200);
    assert.deepEqual(await unread(), [newest, first[1]]);
  }
  assert.equal((await acknowledge(ids)).status, 200);
  sqlite.closeDatabase();
  db = sqlite.initializeDatabase();
  assert.deepEqual(await unread(), [newest]);
  assert.equal((await acknowledge([newest.id])).status, 200);
  assert.deepEqual(await unread(), []);
  assert.deepEqual(await accountingState(), beforeRead);
});

test('owner - multi-page, batch frozen during concurrent entry, real month-end time and same day revision', async t => {
  const time = new Date(2026, 11, 31, 23, 59, 58, 0);
  t.mock.timers.enable({apis:['Date'],now:time.getTime()});
  const purchase = { type: 'purchase.post', warehouseId: 'w', paymentMethod: 'cash', lines: [{ productId: 'p', quantity: 1, unitPrice: 10 }] };
  const pending=async()=> (await alerts.GET(request(endpoint,false))).json();
  await save({...purchase,businessDate:'2026-12-31'});
  assert.equal((await pending()).total,0);
  t.mock.timers.tick(3100);
  for(let i=0;i<23;i++) await save({...purchase,businessDate:'2026-12-31'});
  const page = await pending();
  assert.equal(page.total,23);
  assert.equal(page.rows.length,10);
  assert.equal(page.rows.every(r=>r.after==='2026-12-31' && new Date(r.recordedAt).getFullYear()===2027),true);
  const ids = page.rows.map(r=>r.id);
  assert.equal((await acknowledge([...ids,ids[0]])).status,400);
  assert.equal((await acknowledge([ids[0],randomUUID()])).status,400);
  assert.deepEqual(await pending(),page);
  await save({...purchase,businessDate:'2026-12-14'});
  const next=await pending();
  assert.equal(next.total,24);
  assert.equal(next.rows[0].after,'2026-12-14');
  const saved=await accountingState();
  const allIds = new Set(ids);
  assert.equal((await acknowledge(ids)).status,200);
  let remain=await pending();
  assert.deepEqual(remain.rows[0],next.rows[0]);
  for(const n of [14,4]) {
    assert.equal(remain.total,n);
    const rest=remain.rows.map(r=>r.id);
    assert.equal(rest.length,Math.min(10,n));
    assert.ok(rest.every(id=>!allIds.has(id)));
    rest.forEach(id=>allIds.add(id));
    assert.equal((await acknowledge(rest)).status,200);
    sqlite.closeDatabase(); db=sqlite.initializeDatabase();
    remain=await pending();
  }
  assert.equal(allIds.size,24);
  assert.deepEqual(remain,{rows:[],total:0});
  assert.deepEqual(await accountingState(),saved);
});

test('sole legacy manager, additional manager and designated owner transitions preserve journal',async()=>{
 const purchase = { type:'purchase.post',warehouseId:'w',paymentMethod:'cash',lines:[{productId:'p',quantity:1,unitPrice:5}],businessDate:'2024-12-14'};
 await save(purchase);
 const users=db.collection('users');
 const perms=['settings.users.manage','purchases.view','activity.view'];
 const legacy=(id)=>({id,name:id,username:id,usernameNormalized:id,isActive:true,permissions:perms});
 await users.insertOne(legacy('manager'));
 const read=async id=>await alerts.GET(new Request(origin+endpoint,{headers:{Host:'127.0.0.1:3289',Cookie:'conta_session='+auth.createSession({principalType:'user',userId:id})}}));
 assert.equal((await read('manager')).status,403);
 assert.equal((await unread()).length,1);
 await users.deleteOne({id:'owner'});
 const r=await read('manager');assert.equal(r.status,200);
 assert.equal((await r.json()).total,1);
 await users.insertOne(legacy('other'));
 assert.equal((await read('manager')).status,403);
 assert.equal((await read('other')).status,403);
 await users.updateOne({id:'other'},{$set:{isActive:false}});
 assert.equal((await (await read('manager')).json()).total,1);
});
