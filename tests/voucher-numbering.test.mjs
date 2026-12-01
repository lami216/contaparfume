import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { SqliteDatabase, ensureDatabaseSchema } from '../lib/sqlite.ts';
import { execute } from '../app/api/command/route.ts';
import { accrueDueEmployees, handlePayrollCommand } from '../lib/payroll.ts';
import { createNativeBackup, parseAndValidateBackup, restoreNativeBackup } from '../lib/backup.ts';
import { serializeBusinessError } from '../lib/business-error.ts';
import { VOUCHER_PREFIX_BY_KIND, voucherCounterId, voucherDisplayNumber, displayDocumentNumber, displayStockMovementDocumentNumber,
  displayFinancialMovementDocumentNumber, documentReferenceSearchValues, validateVoucherNumberingSnapshot,
  backfillVoucherNumbers, assignPendingVoucherNumbers, numberVoucherDocument, VoucherNumberingError } from '../lib/document-sequences.ts';

function fixture(t) { const db = new SqliteDatabase(new Database(':memory:')); ensureDatabaseSchema(db); t.after(() => db.close()); return db; }
const row = (id, kind = 'adjustment', more = {}) => ({ id, number: 'legacy-reference-' + id, kind, status: 'posted', occurredAt: '2026-01-01T12:34:56.000Z', lines: [], total: 0, paidTotal: 0, dueTotal: 0, ...more });
const rows = (db, collection) => db.collection(collection).find().sort({ id: 1 }).toArray();
const stripNumber = source => { const result = { ...source }; delete result.voucherPrefix; delete result.voucherSequence; return result; };
const snapshot = db => Promise.all(['products', 'documents', 'stockMovements', 'financialMovements', 'paymentAccounts', 'parties', 'counters', 'auditEvents'].map(name => rows(db, name)));
const changes = db => db.native.prepare('SELECT total_changes() n').get().n;

test('short family numbers preserve original references and the three existing invoice sequence families', () => {
  for (const [kind, prefix] of Object.entries(VOUCHER_PREFIX_BY_KIND)) {
    const source = row(kind, kind, { voucherPrefix: prefix, voucherSequence: 7, settlementSequence: 19 });
    assert.equal(displayDocumentNumber(source), prefix + '7');
    assert(documentReferenceSearchValues(source).includes(source.number));
    assert(documentReferenceSearchValues(source).includes(prefix + '7'));
    assert(documentReferenceSearchValues(source).includes('19'));
  }
  for (const kind of ['sale', 'purchase', 'expense', 'decant-sale', 'decant-purchase']) assert.equal(displayDocumentNumber(row(kind, kind, { sequence: 27, dailySequence: 2 })), '27');
  assert.equal(voucherDisplayNumber(row('unknown', 'toString')), null);
  assert.equal(displayDocumentNumber(row('old', 'transfer')), 'legacy-reference-old');
  assert.throws(() => validateVoucherNumberingSnapshot([row('wrong', 'sale', { voucherPrefix: 'AD', voucherSequence: 1 })]), /غير صالح/);
  assert.deepEqual(serializeBusinessError(new VoucherNumberingError('رقم السند القصير مكرر: AD1')), { status: 409, body: { error: 'رقم السند القصير مكرر: AD1' } });
});

test('deterministic backfill retains old short codes, issued voided numbers and high-water counters without touching accounting', async t => {
  const db = fixture(t);
  await db.collection('documents').insertMany([
    row('old-adjustment'), row('short', 'adjustment', { number: 'AD9' }),
    row('voided', 'adjustment', { status: 'voided', voucherPrefix: 'AD', voucherSequence: 3 }),
    row('transfer', 'transfer'), row('sale', 'sale', { number: 'original-sale', sequence: 91, dailySequence: 5 }),
  ]);
  await db.collection('counters').insertOne({ _id: voucherCounterId('AD'), value: 30 });
  const before = await rows(db, 'documents'); await backfillVoucherNumbers(db);
  const after = await rows(db, 'documents'), map = new Map(after.map(document => [document.id, document]));
  assert.equal(displayDocumentNumber(map.get('short')), 'AD9'); assert.equal(displayDocumentNumber(map.get('voided')), 'AD3');
  assert.equal(displayDocumentNumber(map.get('old-adjustment')), 'AD31'); assert.equal(displayDocumentNumber(map.get('transfer')), 'TR1');
  assert.deepEqual(after.map(stripNumber), before.map(stripNumber));
  assert.deepEqual(map.get('sale'), before.find(document => document.id === 'sale'));
  const count = changes(db), stable = await snapshot(db); await backfillVoucherNumbers(db); await assignPendingVoucherNumbers(db);
  assert.equal(changes(db), count); assert.deepEqual(await snapshot(db), stable, 'Healthy repeated reads/resumes write no counters, dates or documents');
});

test('malformed and conflicting issued tuples fail closed and never get silently renumbered', async t => {
  for (const bad of [{ voucherPrefix: 'AD' }, { voucherSequence: 1 }, { voucherPrefix: 'TR', voucherSequence: 1 }, { voucherPrefix: 'AD', voucherSequence: '1' }, { voucherPrefix: 'AD', voucherSequence: 0 }]) {
    const db = fixture(t); await db.collection('documents').insertMany([row('good'), row('bad', 'adjustment', bad)]);
    const before = await snapshot(db); await assert.rejects(backfillVoucherNumbers(db), /غير صالح/); assert.deepEqual(await snapshot(db), before);
  }
  const db = fixture(t); await db.collection('documents').insertMany([row('a', 'transfer', { voucherPrefix: 'TR', voucherSequence: 1 }), row('b', 'transfer', { voucherPrefix: 'TR', voucherSequence: 1 })]);
  const before = await snapshot(db); await assert.rejects(backfillVoucherNumbers(db), /مكرر: TR1/); assert.deepEqual(await snapshot(db), before);
});

test('late numbering failure rolls back all assignments and counters, including inside a caller savepoint', async t => {
  const db = fixture(t); await db.collection('documents').insertMany([row('a'), row('b')]);
  db.native.exec("CREATE TRIGGER synthetic_voucher_failure BEFORE UPDATE ON documents WHEN json_extract(NEW.data_json,'$.id')='b' BEGIN SELECT RAISE(ABORT,'SYNTHETIC_VOUCHER_FAILURE'); END");
  const before = await snapshot(db);
  await db.transaction(async session => { await assert.rejects(backfillVoucherNumbers(db, session), /SYNTHETIC_VOUCHER_FAILURE/); assert.deepEqual(await snapshot(db), before); });
  assert.deepEqual(await snapshot(db), before);
  db.native.exec('DROP TRIGGER synthetic_voucher_failure'); await backfillVoucherNumbers(db);
  assert.deepEqual((await rows(db, 'documents')).map(displayDocumentNumber), ['AD1', 'AD2']);
});

test('serialized concurrent reservations are distinct and a rolled-back number is not consumed', async t => {
  const db = fixture(t);
  await assert.rejects(db.transaction(async session => { const document = await numberVoucherDocument(db, row('rollback', 'employee-payment'), session); await db.collection('documents').insertOne(document); throw Error('SYNTHETIC_ROLLBACK'); }), /SYNTHETIC_ROLLBACK/);
  const numbers = await Promise.all(Array.from({ length: 12 }, (_, i) => db.transaction(async session => { const document = await numberVoucherDocument(db, row('parallel-' + i, 'employee-payment'), session); await db.collection('documents').insertOne(document); return displayDocumentNumber(document); })));
  assert.deepEqual(numbers, Array.from({ length: 12 }, (_, i) => 'WP' + (i + 1)));
  await db.collection('documents').updateOne({ id: 'parallel-11' }, { $set: { status: 'voided' } });
  const next = await db.transaction(session => numberVoucherDocument(db, row('next', 'employee-payment'), session)); assert.equal(displayDocumentNumber(next), 'WP13');
});

test('financial-only openings and corrections share one number with reversals without inventing documents or changing balances', async t => {
  const db = fixture(t), original = { id: 'opening', documentId: 'source-opening', documentNumber: 'OPEN-original', type: 'opening-balance', paymentMethod: 'cash', direction: 'in', amount: 100, delta: 100, occurredAt: '2026-01-01T12:00:00.000Z', status: 'reversed' };
  await db.collection('financialMovements').insertMany([original, { ...original, id: 'reversal', type: 'opening-balance:reversal', direction: 'out', amount: 100, delta: -100, isReversal: true, status: 'posted' }, { ...original, id: 'correction', documentId: 'source-correction', documentNumber: 'OPEN-COR-original', type: 'opening-balance-correction', amount: 10, delta: 10, status: 'posted' }]);
  const before = await rows(db, 'financialMovements'); await backfillVoucherNumbers(db); const after = await rows(db, 'financialMovements');
  assert.deepEqual(after.map(stripNumber), before.map(stripNumber));
  assert.deepEqual(after.map(movement => displayFinancialMovementDocumentNumber(movement)), ['BC1', 'BO1', 'BO1']);
  assert.equal(await db.collection('documents').countDocuments(), 0);
  validateVoucherNumberingSnapshot([], after);
  const invalid = structuredClone(after); invalid.find(row => row.id === 'reversal').voucherSequence = 2;
  assert.throws(() => validateVoucherNumberingSnapshot([], invalid), /غير متطابق/);
  const count = changes(db); await assignPendingVoucherNumbers(db); assert.equal(changes(db), count);
});

test('native old/new restore and import completion preserve short ids and reject independent AD1 collisions atomically', async t => {
  const db = fixture(t); await db.collection('warehouses').deleteMany({}); await db.collection('warehouses').insertOne({ _id: 'w', name: 'Synthetic warehouse', isSalesDefault: true });
  await db.collection('documents').insertOne(row('old-import', 'transfer'));
  const legacy = parseAndValidateBackup(JSON.stringify(await createNativeBackup(db))); await db.transaction(session => restoreNativeBackup(db, legacy, session));
  const assigned = await rows(db, 'documents'); assert.equal(displayDocumentNumber(assigned[0]), 'TR1');
  const raw = JSON.stringify(await createNativeBackup(db)), parsed = parseAndValidateBackup(raw); await db.transaction(session => restoreNativeBackup(db, parsed, session));
  assert.deepEqual(await rows(db, 'documents'), assigned); assert.equal(JSON.stringify(parsed), raw);
  await db.collection('documents').insertOne(row('issued', 'adjustment', { voucherPrefix: 'AD', voucherSequence: 1 })); await backfillVoucherNumbers(db);
  const incoming = row('independent-import', 'adjustment', { number: 'AD1' }), before = await snapshot(db);
  await assert.rejects(db.transaction(async session => { await db.collection('documents').insertOne(incoming); await assignPendingVoucherNumbers(db, session); }), /مكرر: AD1/);
  assert.deepEqual(await snapshot(db), before, 'An import collision is explicit, with no hidden remap or partial merge');
  assert.throws(() => validateVoucherNumberingSnapshot([...(before[1]), row('foreign', 'adjustment', { voucherPrefix: 'AD', voucherSequence: 1 })]), /مكرر: AD1/);
});

test('real command and automatic payroll paths issue stable vouchers while existing commercial sequences stay unchanged', async t => {
  const db = fixture(t); await db.collection('warehouses').deleteMany({}); await db.collection('warehouses').insertOne({ _id: 'w', name: 'Synthetic warehouse', isSalesDefault: true });
  const run = body => db.transaction(session => execute(db, session, body));
  const account = await run({ type: 'payment-account.create', name: 'Synthetic account', openingBalance: 100 });
  const opening = await db.collection('financialMovements').findOne({ type: 'opening-balance' }); assert.equal(displayFinancialMovementDocumentNumber(opening), 'BO1');
  const correction = await run({ type: 'account-opening-balance-correction.post', accountId: account, newOpeningBalance: 120, reason: 'Synthetic correction' });
  assert.equal(displayFinancialMovementDocumentNumber(await db.collection('financialMovements').findOne({ id: correction })), 'BC1');
  const product = await run({ type: 'product.create', name: 'Synthetic stock', openingStock: 3, openingWarehouseId: 'w', pieceCost: 10, piecePrice: 20 });
  const initial = await db.collection('documents').findOne({ title: 'رصيد بداية' }); assert.equal(displayDocumentNumber(initial), 'AD1');
  const sale = await run({ type: 'sale.post', warehouseId: 'w', paymentMethod: account, lines: [{ productId: product, quantity: 1, piecePrice: 20 }] });
  assert.equal(displayDocumentNumber(await db.collection('documents').findOne({ id: sale })), '1');
  assert.equal((await db.collection('documents').findOne({ id: sale })).voucherPrefix, undefined);
  const count = await run({ type: 'adjustment.post', warehouseId: 'w', reason: 'Synthetic count', lines: [{ productId: product, actualQuantity: 1 }] });
  const saved = await db.collection('documents').findOne({ id: count }), movement = await db.collection('stockMovements').findOne({ documentId: count });
  assert.equal(displayDocumentNumber(saved), 'AD2'); assert.equal(displayStockMovementDocumentNumber(movement, saved), 'AD2'); assert.equal(movement.documentNumber, saved.number);
  await run({ type: 'adjustment.void', documentId: count }); assert.equal(displayDocumentNumber(await db.collection('documents').findOne({ id: count })), 'AD2');
  const today = new Date().toISOString().slice(0, 10);
  await db.transaction(session => handlePayrollCommand(db, session, { type: 'employee.create', name: 'Synthetic worker', amount: 10, startDate: today, intervalMonths: 1, entitlement: 'beginning' }));
  await db.transaction(session => accrueDueEmployees(db, session, { asOf: today }));
  const accrual = await db.collection('documents').findOne({ kind: 'employee-accrual' }); assert(accrual); assert.equal(displayDocumentNumber(accrual), 'WA1');
  const payroll = body => db.transaction(session => handlePayrollCommand(db, session, body));
  const employeeId = await payroll({ type: 'employee.create', name: 'Direct payroll source', amount: 0, startDate: today, intervalMonths: 1, entitlement: 'end', openingBalance: { direction: 'payable', amount: 30, occurredAt: today } });
  const workerOpening = await db.collection('documents').findOne({ employeeId, kind: 'employee-opening' }); assert.equal(displayDocumentNumber(workerOpening), 'WO1');
  await payroll({ type: 'employee-opening.update', documentId: workerOpening.id, expectedRevision: 0, amount: 40, reason: 'Synthetic opening correction' });
  const editedOpening = await db.collection('documents').findOne({ id: workerOpening.id });
  assert.equal(displayDocumentNumber(editedOpening), 'WO1'); assert.equal(editedOpening.number, workerOpening.number);
  const paymentId = await payroll({ type: 'employee-payment.post', employeeId, direction: 'withdraw', amount: 5, occurredAt: today, paymentMethod: account });
  const payment = await db.collection('documents').findOne({ id: paymentId }); assert.equal(displayDocumentNumber(payment), 'WP1');
  await payroll({ type: 'employee-payment.update', documentId: paymentId, expectedRevision: 0, amount: 7, reason: 'Synthetic payment correction' });
  const editedPayment = await db.collection('documents').findOne({ id: paymentId }); assert.equal(displayDocumentNumber(editedPayment), 'WP1'); assert.equal(editedPayment.number, payment.number);
  await payroll({ type: 'employee.archive', employeeId, expectedRevision: 0 });
  await payroll({ type: 'employee.delete', employeeId, expectedRevision: 1, reason: 'Synthetic closure' });
  const closure = await db.collection('documents').findOne({ employeeId, kind: 'employee-closure' }); assert.equal(displayDocumentNumber(closure), 'WC1'); assert.equal(closure.total, 33);
  for (const source of [editedOpening, editedPayment, closure]) {
    const proof = (await db.collection('auditEvents').find({ entityId: source.id }).toArray()).find(event => event.after?.revision === source.revision);
    assert(proof); assert.equal(displayDocumentNumber(proof.after), displayDocumentNumber(source), 'The source audit already contains its issued voucher number');
  }
  const before = await snapshot(db); await assignPendingVoucherNumbers(db); assert.deepEqual(await snapshot(db), before);
});

test('healthy command checks load no history and pending/high-water lookups use covering indexes', async t => {
  const db = fixture(t);
  await db.collection('documents').insertMany(Array.from({ length: 500 }, (_, i) => row('seed-' + i, i % 2 ? 'sale' : 'transfer', i % 2 ? { sequence: i + 1 } : {})));
  await backfillVoucherNumbers(db);
  const prepare = db.native.prepare.bind(db.native), queries = new Set(), collection = db.collection.bind(db);
  db.native.prepare = sql => { if (/^SELECT record_key FROM|^SELECT MAX\(value\)/.test(sql)) queries.add(sql); return prepare(sql); };
  db.collection = () => { throw Error('Healthy numbering must not materialize history through Collection'); };
  try { assert.deepEqual(await assignPendingVoucherNumbers(db), { updated: 0 }); }
  finally { db.collection = collection; }
  await db.transaction(session => numberVoucherDocument(db, row('new', 'employee-opening'), session));
  db.native.prepare = prepare;
  assert.equal(queries.size, 3, 'Both missing-only paths and the shared maximum query were actually exercised');
  for (const sql of queries) {
    const financial = sql.includes('FROM financial_movements INDEXED BY financial_missing_voucher_idx');
    const params = sql.startsWith('SELECT MAX(value)') ? ['WO', 'WO'] : financial
      ? ['opening-balance', 'opening-balance:reversal', 'opening-balance-correction', 'opening-balance-correction:reversal'] : Object.keys(VOUCHER_PREFIX_BY_KIND);
    const details = prepare('EXPLAIN QUERY PLAN ' + sql).all(...params).map(row => row.detail).join('\n');
    assert(!/SCAN (?:TABLE )?(?:documents|financial_movements)(?:\s|$)/.test(details), details);
    if (sql.startsWith('SELECT MAX(value)')) { assert.match(details, /documents_voucher_sequence_idx/); assert.match(details, /financial_voucher_sequence_idx/); }
    else assert.match(details, financial ? /financial_missing_voucher_idx/ : /documents_missing_voucher_idx/);
  }
});
