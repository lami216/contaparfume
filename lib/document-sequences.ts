import type { SqliteSession as ClientSession, SqliteDatabase as Db } from "./sqlite.ts";
import { isStockSettlementDocument, validSettlementSequence } from "../app/stock-settlement.ts";
export const SEQUENCED_DOCUMENT_KINDS = ["sale", "purchase", "expense", "decant-sale", "decant-purchase"] as const;
export type SequencedDocumentKind = typeof SEQUENCED_DOCUMENT_KINDS[number];
export const STOCK_SETTLEMENT_COUNTER_ID = "documentSequence:stock-settlement";
export class VoucherNumberingError extends Error {
  readonly status = 409;
}
/** Prefixes describe immutable document families, never mutable payment direction. */
export const VOUCHER_PREFIX_BY_KIND = {
  adjustment: "AD", transfer: "TR", payment: "PT", "party-opening": "PO",
  "employee-opening": "WO", "employee-accrual": "WA", "employee-payment": "WP", "employee-closure": "WC",
  "account-transfer": "BT", "account-adjustment": "BA", return: "RT", settlement: "PS", offset: "OF",
  "opening-balance": "BO", "opening-balance-correction": "BC",
} as const;
type VoucherDocument = Record<string, unknown>;
const voucherKinds = Object.keys(VOUCHER_PREFIX_BY_KIND);
const voucherPrefixes = new Set<string>(Object.values(VOUCHER_PREFIX_BY_KIND));
export const voucherCounterId = (prefix: string) => `documentVoucherSequence:${prefix}`;
const voucherIndex = "documents_voucher_sequence_unique";
const validVoucherSequence = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const voucherPrefix = (document: VoucherDocument): string | undefined => Object.hasOwn(VOUCHER_PREFIX_BY_KIND, String(document.kind)) ? VOUCHER_PREFIX_BY_KIND[document.kind as keyof typeof VOUCHER_PREFIX_BY_KIND] : undefined;
const financialVoucherPrefix = (movement: VoucherDocument) => {
  const type = String(movement.type ?? "").replace(/:reversal$/, "");
  return type === "opening-balance" ? "BO" : type === "opening-balance-correction" ? "BC" : undefined;
};
const financialVoucherSource = (movement: VoucherDocument) => typeof movement.documentId === "string" && movement.documentId.trim() ? movement.documentId : String(movement.id ?? "");
const financialVoucherReversal = (movement: VoucherDocument) => movement.isReversal === true || String(movement.type ?? "").endsWith(":reversal");
export function voucherDisplayNumber(document: VoucherDocument): string | null {
  const prefix = voucherPrefix(document);
  return prefix && document.voucherPrefix === prefix && validVoucherSequence(document.voucherSequence) ? `${prefix}${document.voucherSequence}` : null;
}
/** Old references stay searchable after the additive display-number migration. */
export function documentReferenceSearchValues(document: VoucherDocument) {
  return [...new Set([document.id, document.number, document.legacyBillCode, document.sequence, document.dailySequence,
    document.settlementSequence, voucherDisplayNumber(document)].filter(value => value !== null && value !== undefined).map(String))];
}
export function displayFinancialMovementDocumentNumber(movement: VoucherDocument, document?: VoucherDocument) {
  if (document) return displayDocumentNumber(document);
  const prefix = financialVoucherPrefix(movement);
  return prefix && movement.voucherPrefix === prefix && validVoucherSequence(movement.voucherSequence)
    ? `${prefix}${movement.voucherSequence}` : String(movement.documentNumber ?? "—");
}
/** Legacy absence is accepted. An issued tuple is never silently changed. */
export function validateVoucherNumberingSnapshot(documents: readonly VoucherDocument[], financialMovements: readonly VoucherDocument[] = []) {
  const used = new Map<string, string>();
  for (const document of documents) {
    if (!Object.hasOwn(document, "voucherPrefix") && !Object.hasOwn(document, "voucherSequence")) continue;
    const number = voucherDisplayNumber(document);
    if (!number) throw new VoucherNumberingError("ترقيم السند القصير غير صالح");
    if (used.has(number)) throw new VoucherNumberingError(`رقم السند القصير مكرر: ${number}`);
    used.set(number, String(document.id));
  }
  const groups = new Map<string, string>(), originals = new Set<string>();
  for (const movement of financialMovements) {
    if (!Object.hasOwn(movement, "voucherPrefix") && !Object.hasOwn(movement, "voucherSequence")) continue;
    const prefix = financialVoucherPrefix(movement), source = financialVoucherSource(movement);
    if (!prefix || movement.voucherPrefix !== prefix || !validVoucherSequence(movement.voucherSequence) || !source) throw new VoucherNumberingError("ترقيم حركة الحساب القصير غير صالح");
    const number = `${prefix}${movement.voucherSequence}`, existing = groups.get(source);
    if (existing && existing !== number) throw new VoucherNumberingError("ترقيم حركات السند الواحد غير متطابق");
    if (used.has(number) && used.get(number) !== source) throw new VoucherNumberingError(`رقم السند القصير مكرر: ${number}`);
    if (!financialVoucherReversal(movement)) {
      if (originals.has(source)) throw new VoucherNumberingError("سند الحساب القصير له أكثر من حركة أصلية");
      originals.add(source);
    }
    groups.set(source, number); used.set(number, source);
  }
}
async function voucherTransaction<T>(db: Db, session: ClientSession | undefined, work: (session: ClientSession | undefined) => Promise<T>): Promise<T> {
  if (!db.native.inTransaction) return db.transaction(work);
  // Restore and commands already own a transaction; retain atomicity even if a
  // caller catches a numbering error without aborting its enclosing transaction.
  db.native.exec("SAVEPOINT voucher_numbering");
  try { const result = await work(session); db.native.exec("RELEASE voucher_numbering"); return result; }
  catch (error) { db.native.exec("ROLLBACK TO voucher_numbering; RELEASE voucher_numbering"); throw error; }
}
function installVoucherIndexes(db: Db) {
  db.native.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${voucherIndex} ON documents(json_extract(data_json,'$.voucherPrefix'),json_extract(data_json,'$.voucherSequence')) WHERE json_type(data_json,'$.voucherPrefix')='text' AND json_type(data_json,'$.voucherSequence')='integer';
    CREATE INDEX IF NOT EXISTS documents_voucher_sequence_idx ON documents(json_extract(data_json,'$.voucherPrefix'),json_extract(data_json,'$.voucherSequence'));
    CREATE INDEX IF NOT EXISTS documents_missing_voucher_idx ON documents(json_extract(data_json,'$.kind')) WHERE json_type(data_json,'$.voucherPrefix') IS NULL OR json_type(data_json,'$.voucherSequence') IS NULL;
    CREATE INDEX IF NOT EXISTS financial_voucher_sequence_idx ON financial_movements(json_extract(data_json,'$.voucherPrefix'),json_extract(data_json,'$.voucherSequence'));
    CREATE UNIQUE INDEX IF NOT EXISTS financial_voucher_sequence_original_unique ON financial_movements(json_extract(data_json,'$.voucherPrefix'),json_extract(data_json,'$.voucherSequence')) WHERE json_type(data_json,'$.voucherPrefix')='text' AND json_type(data_json,'$.voucherSequence')='integer' AND json_extract(data_json,'$.isReversal') IS NOT 1 AND json_extract(data_json,'$.type') NOT LIKE '%:reversal';
    CREATE INDEX IF NOT EXISTS financial_missing_voucher_idx ON financial_movements(json_extract(data_json,'$.type')) WHERE json_type(data_json,'$.voucherPrefix') IS NULL OR json_type(data_json,'$.voucherSequence') IS NULL;`);
}
const voucherIndexesReady = (db: Db) => (db.native.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='index' AND name IN ('documents_voucher_sequence_unique','documents_voucher_sequence_idx','documents_missing_voucher_idx','financial_voucher_sequence_idx','financial_voucher_sequence_original_unique','financial_missing_voucher_idx')").get() as { n: number }).n === 6;
async function pendingVoucherRows(db: Db, financial: boolean, values: string[], session?: ClientSession) {
  const table = financial ? "financial_movements" : "documents", collection = financial ? "financialMovements" : "documents";
  const field = financial ? "type" : "kind", index = financial ? "financial_missing_voucher_idx" : "documents_missing_voucher_idx";
  // These fields are deliberately not added to Sqlite's general query compiler.
  // Use the exact partial-index predicate; healthy commands never load history.
  const sql = `SELECT record_key FROM ${table} INDEXED BY ${index} WHERE (json_type(data_json,'$.voucherPrefix') IS NULL OR json_type(data_json,'$.voucherSequence') IS NULL) AND json_extract(data_json,'$.${field}') IN (${values.map(() => "?").join(",")}) ORDER BY json_extract(data_json,'$.occurredAt'),json_extract(data_json,'$.id')`;
  const keys = db.native.prepare(sql).all(...values) as { record_key: string }[], result: VoucherDocument[] = [];
  for (const { record_key } of keys) {
    const document = await db.collection(collection).findOne({ _id: record_key }, { session });
    if (!document) throw new VoucherNumberingError("تغير السند أثناء الترقيم؛ أعد المحاولة");
    result.push(document);
  }
  return result;
}
async function voucherMaximum(db: Db, prefix: string, session?: ClientSession) {
  const counter = await db.collection("counters").findOne({ _id: voucherCounterId(prefix) }, { session });
  if (counter && (typeof counter.value !== "number" || !Number.isSafeInteger(counter.value) || counter.value < 0)) throw new VoucherNumberingError("عداد السندات القصيرة غير صالح");
  const row = db.native.prepare("SELECT MAX(value) AS maximum FROM (SELECT MAX(json_extract(data_json,'$.voucherSequence')) value FROM documents INDEXED BY documents_voucher_sequence_idx WHERE json_extract(data_json,'$.voucherPrefix')=? UNION ALL SELECT MAX(json_extract(data_json,'$.voucherSequence')) value FROM financial_movements INDEXED BY financial_voucher_sequence_idx WHERE json_extract(data_json,'$.voucherPrefix')=?)").get(prefix, prefix) as { maximum: number | null };
  return { counter, maximum: Math.max(Number(counter?.value ?? 0), row.maximum ?? 0) };
}
async function assignFinancialOpeningVouchers(db: Db, session?: ClientSession) {
  const types = ["opening-balance", "opening-balance:reversal", "opening-balance-correction", "opening-balance-correction:reversal"];
  const pending = await pendingVoucherRows(db, true, types, session);
  if (!pending.length) return 0;
  const sources = [...new Set(pending.map(financialVoucherSource))];
  const all = await db.collection("financialMovements").find({ type: { $in: types }, $or: [{ documentId: { $in: sources } }, { id: { $in: sources } }] }, { session }).sort({ occurredAt: 1, id: 1 }).toArray();
  const documents = await db.collection("documents").find({ id: { $in: all.map(financialVoucherSource) } }, { session }).toArray();
  validateVoucherNumberingSnapshot(documents, all);
  const nativeIds = new Set(documents.map(document => String(document.id))), groups = new Map<string, typeof all>();
  for (const movement of all) {
    const source = financialVoucherSource(movement);
    if (!source) throw new VoucherNumberingError("مرجع سند الحساب غير صالح");
    if (nativeIds.has(source)) continue;
    const rows = groups.get(source) ?? []; rows.push(movement); groups.set(source, rows);
  }
  let updated = 0;
  for (const rows of groups.values()) {
    const prefix = financialVoucherPrefix(rows[0])!;
    if (rows.some(row => financialVoucherPrefix(row) !== prefix)) throw new VoucherNumberingError("نوع حركات سند الحساب غير متطابق");
    const missing = rows.filter(row => !Object.hasOwn(row, "voucherPrefix") && !Object.hasOwn(row, "voucherSequence"));
    if (!missing.length) continue;
    const saved = rows.find(row => validVoucherSequence(row.voucherSequence));
    const { maximum } = await voucherMaximum(db, prefix, session);
    if (!saved && maximum >= Number.MAX_SAFE_INTEGER) throw new VoucherNumberingError("تعذر تخصيص رقم سند قصير صالح");
    const sequence = saved ? saved.voucherSequence as number : maximum + 1;
    for (const movement of missing) {
      const changed = await db.collection("financialMovements").updateOne({ _id: movement._id, voucherPrefix: { $exists: false }, voucherSequence: { $exists: false } }, { $set: { voucherPrefix: prefix, voucherSequence: sequence } }, { session });
      if (!changed.matchedCount) throw new VoucherNumberingError("تغير ترقيم حركات الحساب أثناء التهيئة؛ أعد المحاولة");
      updated++;
    }
    await saveVoucherMaximum(db, prefix, Math.max(maximum, sequence), session);
  }
  return updated;
}
async function saveVoucherMaximum(db: Db, prefix: string, maximum: number, session?: ClientSession) {
  const previous = await db.collection("counters").findOne({ _id: voucherCounterId(prefix) }, { session });
  if (!previous || previous.value !== maximum) await db.collection("counters").updateOne({ _id: voucherCounterId(prefix) },
    { $set: { value: maximum, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } }, { upsert: true, session });
}
async function assignMissingVouchers(db: Db, documents: VoucherDocument[], session?: ClientSession) {
  validateVoucherNumberingSnapshot(documents);
  let updated = 0;
  for (const prefix of voucherPrefixes) {
    const missing = documents.filter(document => voucherPrefix(document) === prefix && !Object.hasOwn(document, "voucherPrefix") && !Object.hasOwn(document, "voucherSequence"));
    const state = await voucherMaximum(db, prefix, session);
    let maximum = state.maximum;
    // An old genuinely short reference keeps that value; it is not parsed from
    // timestamp/UUID references, and is never allowed to steal an issued tuple.
    const reserved = new Map<number, VoucherDocument>();
    for (const document of missing) {
      const match = new RegExp(`^${prefix}([1-9][0-9]*)$`).exec(String(document.number ?? ""));
      if (!match) continue;
      const sequence = Number(match[1]);
      if (!validVoucherSequence(sequence) || reserved.has(sequence)) throw new VoucherNumberingError(`مرجع السند القصير متعارض: ${prefix}${match[1]}`);
      const collision = await db.collection("documents").findOne({ voucherPrefix: prefix, voucherSequence: sequence }, { session });
      if (collision) throw new VoucherNumberingError(`رقم السند القصير مكرر: ${prefix}${sequence}`);
      const financialCollision = await db.collection("financialMovements").findOne({ voucherPrefix: prefix, voucherSequence: sequence }, { session });
      if (financialCollision && financialVoucherSource(financialCollision) !== String(document.id)) throw new VoucherNumberingError(`رقم السند القصير مكرر: ${prefix}${sequence}`);
      reserved.set(sequence, document); maximum = Math.max(maximum, sequence);
    }
    for (const document of missing) {
      const saved = [...reserved].find(([, source]) => source === document)?.[0];
      if (saved === undefined && maximum >= Number.MAX_SAFE_INTEGER) throw new VoucherNumberingError("تعذر تخصيص رقم سند قصير صالح");
      const sequence = saved ?? ++maximum;
      const changed = await db.collection("documents").updateOne({ _id: document._id, voucherPrefix: { $exists: false }, voucherSequence: { $exists: false } },
        { $set: { voucherPrefix: prefix, voucherSequence: sequence } }, { session });
      if (!changed.matchedCount) throw new VoucherNumberingError("تغير ترقيم السندات أثناء التهيئة؛ أعد المحاولة");
      updated++;
    }
    if (missing.length || state.counter || maximum > 0) await saveVoucherMaximum(db, prefix, maximum, session);
  }
  return { updated };
}
/** Full replacement/import/startup normalization. Never rewrites a valid tuple,
 * including a voided source. Restore uses its own saved counters/high-water mark. */
export async function backfillVoucherNumbers(db: Db, session?: ClientSession) {
  return voucherTransaction(db, session, async current => {
    const documents = await db.collection("documents").find({}, { session: current }).sort({ occurredAt: 1, id: 1 }).toArray();
    const financial = await db.collection("financialMovements").find({}, { session: current }).toArray();
    validateVoucherNumberingSnapshot(documents, financial);
    installVoucherIndexes(db);
    const result = await assignMissingVouchers(db, documents, current);
    result.updated += await assignFinancialOpeningVouchers(db, current);
    return result;
  });
}
/** Indexed missing-only pass, after execute and before the command commits. */
export async function assignPendingVoucherNumbers(db: Db, session?: ClientSession) {
  if (!voucherIndexesReady(db)) return backfillVoucherNumbers(db, session);
  return voucherTransaction(db, session, async current => {
    const documents = await pendingVoucherRows(db, false, voucherKinds, current);
    const result = documents.length ? await assignMissingVouchers(db, documents, current) : { updated: 0 };
    result.updated += await assignFinancialOpeningVouchers(db, current);
    return result;
  });
}
/** Automatic payroll can create a source outside the command endpoint. */
export async function numberVoucherDocument<T extends VoucherDocument>(db: Db, document: T, session?: ClientSession): Promise<T> {
  const prefix = voucherPrefix(document);
  if (!prefix) return document;
  validateVoucherNumberingSnapshot([document]);
  if (voucherDisplayNumber(document)) return document;
  return voucherTransaction(db, session, async current => {
    await assignPendingVoucherNumbers(db, current);
    const { maximum } = await voucherMaximum(db, prefix, current);
    if (maximum >= Number.MAX_SAFE_INTEGER) throw new VoucherNumberingError("تعذر تخصيص رقم سند قصير صالح");
    const sequence = maximum + 1;
    await saveVoucherMaximum(db, prefix, sequence, current);
    return { ...document, voucherPrefix: prefix, voucherSequence: sequence };
  });
}
const counterId = (kind: SequencedDocumentKind) => `documentSequence:${kind}`;
export async function nextDocumentSequence(db: Db, kind: SequencedDocumentKind, session?: ClientSession) {
  const counter = await db.collection<{ _id: string; value: number }>("counters").findOneAndUpdate({ _id: counterId(kind) }, { $inc: { value: 1 }, $set: { updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } }, { upsert: true, returnDocument: "after", session });
  if (!counter) throw new Error("تعذر توليد رقم المستند");
  return counter.value;
}
/** Read the next informational number without reserving or mutating it. */
export async function peekNextDocumentSequence(db: Db, kind: SequencedDocumentKind) {
  const counter = await db.collection<{ _id: string; value: number }>("counters").findOne({ _id: counterId(kind) });
  return Number(counter?.value ?? 0) + 1;
}
/** Allocate the lowest free positive numbers without assuming that existing rows are contiguous. */
export function allocateAvailableSequences(usedValues: Iterable<number>, count: number) {
  const used = new Set([...usedValues].filter(value => Number.isSafeInteger(value) && value > 0));
  const allocated: number[] = [];
  let candidate = 1;
  while (allocated.length < count) {
    while (used.has(candidate)) candidate++;
    allocated.push(candidate);
    used.add(candidate++);
  }
  return allocated;
}
const preferred = (value: unknown) => { const raw=String(value??"").trim(); if(!/^\d+$/.test(raw))return null;const n=Number(raw);return Number.isSafeInteger(n)&&n>0?n:null; };
/** Additive/idempotent compatibility migration used by startup, restore and import. */
export async function backfillDocumentSequences(db: Db, session?: ClientSession): Promise<void> {
  if (!db.native.inTransaction) return db.transaction(current => backfillDocumentSequences(db, current));
  for (const kind of SEQUENCED_DOCUMENT_KINDS) {
    const documents=await db.collection("documents").find({kind}).sort({occurredAt:1,id:1}).toArray();
    const used=new Set(documents.map(d=>Number(d.sequence)).filter(n=>Number.isSafeInteger(n)&&n>0));
    const missing=documents.filter(d=>!("sequence" in d)), counts=new Map<number,number>();
    for(const d of missing){const n=preferred(d.legacyBillCode);if(n)counts.set(n,(counts.get(n)??0)+1)}
    let next=used.size?Math.max(...used):0;
    const operations=missing.map(d=>{const candidate=preferred(d.legacyBillCode);let sequence:number;if(candidate&&counts.get(candidate)===1&&!used.has(candidate))sequence=candidate;else{do sequence=++next;while(used.has(sequence))}used.add(sequence);next=Math.max(next,sequence);return{updateOne:{filter:{_id:d._id,sequence:{$exists:false}},update:{$set:{sequence}}}}});
    if(operations.length)await db.collection("documents").bulkWrite(operations);
    await db.collection<{_id:string;value:number;updatedAt?:Date;createdAt?:Date}>("counters").updateOne({_id:counterId(kind)},{$max:{value:used.size?Math.max(...used):0},$set:{updatedAt:new Date()},$setOnInsert:{createdAt:new Date()}},{upsert:true});
  }
  await backfillStockSettlementSequences(db, session);
  await backfillVoucherNumbers(db, session);
}
export const rebuildDocumentSequenceCounters=backfillDocumentSequences;
export function displayDocumentNumber(document:Record<string,unknown>){return voucherDisplayNumber(document)??(isStockSettlementDocument(document)&&validSettlementSequence(document.settlementSequence)?String(document.settlementSequence):SEQUENCED_DOCUMENT_KINDS.includes(document.kind as SequencedDocumentKind)&&Number.isSafeInteger(Number(document.sequence))&&Number(document.sequence)>0?String(document.sequence):String(document.number??"—"))}
/** Display projection only: stored stock movement references remain intact. */
export function displayStockMovementDocumentNumber(movement:Record<string,unknown>, document?:Record<string,unknown>) {
  if (document && voucherDisplayNumber(document)) return voucherDisplayNumber(document)!;
  return document&&isStockSettlementDocument(document)&&validSettlementSequence(document.settlementSequence)
    ? String(document.settlementSequence) : String(movement.documentNumber??document?.number??"");
}

/** Preserve every valid first assignment (including voided revisions), and put
 * missing/invalid/duplicate metadata above the saved high-water mark. Original
 * reference numbers and invoice sequences are never rewritten. */
export async function backfillStockSettlementSequences(db: Db, session?: ClientSession) {
  const normalize = async (currentSession: ClientSession | undefined) => {
    const documents = (await db.collection("documents").find({ kind: "adjustment" }, { session: currentSession }).toArray()).filter(isStockSettlementDocument);
    const counter = await db.collection("counters").findOne({ _id: STOCK_SETTLEMENT_COUNTER_ID }, { session: currentSession });
    const saved = counter?.value;
    if (saved !== undefined && (typeof saved !== "number" || !Number.isSafeInteger(saved) || saved < 0)) throw new Error("عداد التسويات غير صالح");
    let maximum = typeof saved === "number" ? saved : 0;
    const used = new Set<number>(), missing: typeof documents = [];
    for (const document of documents) {
      const sequence = document.settlementSequence;
      if (validSettlementSequence(sequence) && !used.has(sequence)) { used.add(sequence); maximum = Math.max(maximum, sequence); }
      else missing.push(document);
    }
    for (const document of missing) {
      if (maximum >= Number.MAX_SAFE_INTEGER) throw new Error("تعذر تخصيص رقم تسوية صالح");
      const sequence = ++maximum;
      const changed = await db.collection("documents").updateOne(
        { _id: document._id, settlementSequence: Object.hasOwn(document, "settlementSequence") ? document.settlementSequence : { $exists: false } },
        { $set: { settlementSequence: sequence } }, { session: currentSession },
      );
      if (!changed.matchedCount) throw new Error("تغير ترقيم التسويات أثناء التهيئة؛ أعد المحاولة");
    }
    if (documents.length && (!counter || saved !== maximum)) await db.collection("counters").updateOne(
      { _id: STOCK_SETTLEMENT_COUNTER_ID }, { $set: { value: maximum, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } }, { upsert: true, session: currentSession },
    );
    return { updated: missing.length, maximum };
  };
  return db.native.inTransaction ? normalize(session) : db.transaction(normalize);
}

const ready = new WeakMap<Db, Promise<unknown>>();
/** Once per database process for authenticated reads. Restore/import call the
 * uncached normalizer above after replacing rows, so an old backup is never
 * hidden by a process marker. An outer transaction must not cache rolled-back
 * work as ready. Healthy reads perform no writes or repeated history replay. */
export async function ensureStockSettlementNumberingReady(db: Db, session?: ClientSession) {
  if (db.native.inTransaction) {
    const result = await backfillStockSettlementSequences(db, session);
    await assignPendingVoucherNumbers(db, session);
    return result;
  }
  let pending = ready.get(db);
  if (!pending) {
    pending = db.transaction(async current => {
      const result = await backfillStockSettlementSequences(db, current);
      await backfillVoucherNumbers(db, current);
      return result;
    });
    ready.set(db, pending);
    try { await pending; } catch (error) { ready.delete(db); throw error; }
  }
  return pending;
}

/** Allocate inside the caller's financial transaction; rollback also rolls back
 * the reservation. Committed canceled/replaced documents keep their numbers. */
export async function nextStockSettlementSequence(db: Db, session?: ClientSession) {
  const allocate = async (currentSession: ClientSession | undefined) => {
    const normalized = await backfillStockSettlementSequences(db, currentSession);
    if (normalized.maximum >= Number.MAX_SAFE_INTEGER) throw new Error("تعذر تخصيص رقم تسوية صالح");
    const counter = await db.collection("counters").findOneAndUpdate(
      { _id: STOCK_SETTLEMENT_COUNTER_ID }, { $inc: { value: 1 }, $set: { updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true, returnDocument: "after", session: currentSession },
    );
    if (!counter || !validSettlementSequence(counter.value)) throw new Error("تعذر تخصيص رقم تسوية صالح");
    return counter.value;
  };
  return db.native.inTransaction ? allocate(session) : db.transaction(allocate);
}
