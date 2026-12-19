import { randomUUID } from "node:crypto";
import type { DbDocument as Row, SqliteDatabase, SqliteSession } from "./sqlite.ts";
import { expenseBusinessDate } from "../app/expense-date-time.ts";
import { getDayCutoff } from "./shop-day-settings.ts";
import { shopDayAt } from "./shop-day.ts";
import { loadOwnerAccounting, projectOwnerMonth } from "./owner-share-report.ts";
import {
  adjacentOwnerMonth, assertOwnerMonthOpen, defaultOwnerPercentages, inputOwnerPercentages, ownerCarryChoices,
  ownerMonthId, validOwnerMonth, type StoredOwnerMonth,
} from "./owner-months.ts";

type Input = Record<string, unknown>;
type ExpenseCommand = (db: SqliteDatabase, session: SqliteSession, input: Input) => Promise<unknown>;
export type BusinessOwner = Row & { id: string; name: string; activeFromMonth: string; revision: number; createdAt: string; updatedAt: string };
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });
const validInstant = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const validMonth = (value: unknown): value is string => typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
function nameInput(value: unknown) {
  const name = text(value);
  if (!name || name.length > 120) throw fail("اسم المالك مطلوب ولا يتجاوز 120 حرفًا");
  return name;
}
function noteInput(value: unknown) {
  if (value !== null && typeof value !== "string") throw fail("ملاحظة سحب المالك غير صالحة");
  return text(value) || null;
}
function assertRevision(row: Row, expected: unknown) {
  if (!Number.isSafeInteger(row.revision) || row.revision < 0 || !Number.isSafeInteger(expected) || expected !== row.revision) throw fail("تغير السجل. حدّث الصفحة وأعد المحاولة", 409);
}
async function audit(db: SqliteDatabase, session: SqliteSession, action: string, before: Row | null, after: Row, now: Date) {
  await db.collection("auditEvents").insertOne({ id: `owner-audit-${randomUUID()}`, action, status: "committed", entityId: after.id,
    ownerId: after.ownerId ?? after.id, createdAt: now.toISOString(), before: before ? structuredClone(before) : null, after: structuredClone(after) }, { session });
}
async function ownerFor(db: SqliteDatabase, session: SqliteSession, id: string) {
  const owner = id ? await db.collection<BusinessOwner>("owners").findOne({ id }, { session }) : null;
  if (!owner) throw fail("المالك غير موجود", 404);
  return owner;
}
function drawDay(value: unknown, owner: BusinessOwner, today: string) {
  const day = expenseBusinessDate(value);
  if (day > today) throw fail("لا يمكن تسجيل سحب مالك بتاريخ مستقبلي");
  if (day < `${owner.activeFromMonth}-01`) throw fail("تاريخ السحب يسبق شهر انضمام المالك", 409);
  return day;
}
async function assertAccount(db: SqliteDatabase, session: SqliteSession, key: string, original?: Row) {
  const account = key ? await db.collection("paymentAccounts").findOne({ $or: [{ id: key }, { code: key }] }, { session }) : null;
  const originalKey = String(original?.paymentMethod ?? "");
  const retained = Boolean(account && original && [account.id, account.code].includes(originalKey));
  if (!account || (!retained && (account.isActive !== true || account.isArchived === true))) throw fail("يجب اختيار وسيلة دفع صالحة", 409);
  const raw = account.balance;
  const balance = typeof raw === "number" ? raw : typeof raw === "string" && /^[+-]?\d+(?:\.\d+)?$/.test(raw.trim()) ? Number(raw) : NaN;
  if (!Number.isFinite(balance)) throw fail("بيانات رصيد الحساب غير صالحة", 409);
  return account;
}
async function attachDraw(db: SqliteDatabase, session: SqliteSession, documentId: string, owner: BusinessOwner, note: string | null, original?: Row) {
  await db.collection("documents").updateOne({ id: documentId, kind: "expense", status: "posted" }, { $set: { ownerId: owner.id, ownerName: original?.ownerName ?? owner.name, note } }, { session });
  await db.collection("financialMovements").updateOne({ documentId, type: "expense", status: { $ne: "reversed" }, isReversal: { $ne: true } }, { $set: { note } }, { session });
  const after = await db.collection("documents").findOne({ id: documentId }, { session });
  if (!after) throw fail("تعذر حفظ سند سحب المالك", 409);
  return after;
}

async function saveOwnerMonth(db: SqliteDatabase, session: SqliteSession, input: Input, now: Date) {
  const month = input.month;
  if (!validOwnerMonth(month)) throw fail("اختر شهرًا صالحًا للملاك");
  const accounting = await loadOwnerAccounting(db, now);
  if (month < accounting.firstMonth || month > accounting.currentMonth) throw fail("هذا الشهر خارج الفترة المحاسبية");
  const closing = input.type === "owner-month.close";
  const original = accounting.records.get(month), revision = original?.revision ?? 0;
  if (original?.closedAt) throw fail("شهر الملاك مغلق ولا يمكن تغيير نسبه أو ترحيله مرة أخرى", 409);
  if (input.expectedRevision !== revision) throw fail("تغيرت بيانات الشهر. حدّث الصفحة وأعد المحاولة", 409);
  if (closing && month === accounting.currentMonth) throw fail("يمكن إقفال الشهر بعد انتهائه", 409);
  const percentages = input.percentages === undefined && closing
    ? original?.percentages ?? defaultOwnerPercentages(accounting.owners, month)
    : inputOwnerPercentages(input.percentages, accounting.owners, month);
  const id = ownerMonthId(month);
  const settings = db.collection<StoredOwnerMonth>("appSettings");
  const change: StoredOwnerMonth = { id, _id: id, month, revision: revision + 1, ownerMonthVersion: 1, percentages };
  if (closing) {
    const { costKnown, profitBeforeDraws, drawn, availableProfit, shares } = await projectOwnerMonth(db, accounting, month, percentages);
    if (shares.some(share => share.balance === null)) throw fail("تعذر إقفال الشهر لأن تكلفة بعض المبيعات غير معروفة", 409);
    const choices = ownerCarryChoices(input.carry, shares);
    const approved = shares.map(share => {
      const carryForward = choices.get(share.ownerId) === true;
      return { ...share, carryForward, carryAmount: carryForward ? share.balance ?? 0 : 0 };
    });
    if (approved.some(share => share.carryAmount !== 0) && accounting.records.get(adjacentOwnerMonth(month, 1))?.closedAt) {
      throw fail("الشهر التالي مغلق. يمكن قفل هذا الشهر بتصفير الأرصدة", 409);
    }
    change.closedAt = now.toISOString();
    change.snapshot = { costKnown, profitBeforeDraws, drawn, availableProfit, shares: approved };
  }
  if (!original) await settings.insertOne(change, { session });
  else {
    const saved = await settings.updateOne({ _id: id, revision }, { $set: change }, { session });
    if (!saved.matchedCount) throw fail("تغيرت بيانات الشهر. حدّث الصفحة وأعد المحاولة", 409);
  }
  return id;
}

/** Uses the existing expense writer inside the same command transaction. No
 * accrual, debt, balance on the owner card, or second cash movement is created. */
export async function handleOwnerCommand(db: SqliteDatabase, session: SqliteSession, input: Input, expenseCommand: ExpenseCommand, options: { now?: Date } = {}) {
  const now = options.now ?? new Date();
  if (!Number.isFinite(now.valueOf())) throw fail("وقت العملية غير صالح");
  const work = async (activeSession: SqliteSession) => {
    const type = text(input.type);
    if (type === "owner-month.update" || type === "owner-month.close") return saveOwnerMonth(db, activeSession, input, now);
    const today = shopDayAt(now, await getDayCutoff(db));
    if (type === "owner.create") {
      const owner: BusinessOwner = { id: `owner-${randomUUID()}`, name: nameInput(input.name), activeFromMonth: today.slice(0, 7), revision: 0, createdAt: now.toISOString(), updatedAt: now.toISOString() };
      await db.collection("owners").insertOne(owner, { session: activeSession });
      await audit(db, activeSession, type, null, owner, now);
      return owner.id;
    }
    if (type === "owner.update") {
      const owner = await ownerFor(db, activeSession, text(input.id));
      assertRevision(owner, input.expectedRevision);
      const name = nameInput(input.name);
      if (name === owner.name) return owner.id;
      const changed = await db.collection("owners").updateOne({ id: owner.id, revision: owner.revision }, { $set: { name, revision: owner.revision + 1, updatedAt: now.toISOString() } }, { session: activeSession });
      if (!changed.matchedCount) throw fail("تغير السجل. حدّث الصفحة وأعد المحاولة", 409);
      const after = await ownerFor(db, activeSession, owner.id);
      await audit(db, activeSession, type, owner, after, now);
      return owner.id;
    }
    if (type === "owner-draw.post") {
      const owner = await ownerFor(db, activeSession, text(input.ownerId));
      // Check the month and pass this exact day to the expense writer once.
      const occurredAt = drawDay(input.occurredAt === undefined ? today : input.occurredAt, owner, today);
      await assertOwnerMonthOpen(db, activeSession, occurredAt.slice(0, 7));
      await assertAccount(db, activeSession, text(input.paymentMethod));
      const note = Object.hasOwn(input, "note") ? noteInput(input.note) : null;
      const title = text(input.title) || `سحب مالك — ${owner.name}`;
      const result = await expenseCommand(db, activeSession, { type: "expense.post", title, amount: input.amount, paymentMethod: input.paymentMethod, occurredAt });
      if (typeof result !== "string") throw fail("تعذر حفظ سند سحب المالك", 409);
      const after = await attachDraw(db, activeSession, result, owner, note);
      await audit(db, activeSession, type, null, after, now);
      return result;
    }
    if (type !== "owner-draw.update" && type !== "owner-draw.void") throw fail("العملية غير مدعومة");
    const original = await db.collection("documents").findOne({ id: text(input.documentId), kind: "expense", status: "posted" }, { session: activeSession });
    if (!original || !text(original.ownerId)) throw fail("سند سحب المالك غير موجود أو ملغى", 404);
    assertRevision(original, input.expectedRevision);
    const originalDay = original.businessDate ?? String(original.occurredAt).slice(0, 10);
    await assertOwnerMonthOpen(db, activeSession, expenseBusinessDate(originalDay).slice(0, 7));
    if (Object.hasOwn(input, "ownerId") && input.ownerId !== original.ownerId) throw fail("لا يمكن تغيير مالك السحب المسجل", 409);
    const owner = await ownerFor(db, activeSession, original.ownerId);
    await assertAccount(db, activeSession, String(original.paymentMethod), original);
    if (type === "owner-draw.void") {
      await expenseCommand(db, activeSession, { type: "expense.void", documentId: original.id });
      const after = await db.collection("documents").findOne({ id: original.id }, { session: activeSession });
      if (!after) throw fail("تعذر إلغاء سند سحب المالك", 409);
      await audit(db, activeSession, type, original, after, now);
      return String(original.id);
    }
    const occurredAt = drawDay(Object.hasOwn(input, "occurredAt") ? input.occurredAt : originalDay, owner, today);
    await assertOwnerMonthOpen(db, activeSession, occurredAt.slice(0, 7));
    const paymentMethod = Object.hasOwn(input, "paymentMethod") ? text(input.paymentMethod) : String(original.paymentMethod);
    await assertAccount(db, activeSession, paymentMethod, original);
    const note = Object.hasOwn(input, "note") ? noteInput(input.note) : original.note ?? null;
    await expenseCommand(db, activeSession, { type: "expense.update", documentId: original.id, amount: Object.hasOwn(input, "amount") ? input.amount : original.total,
      title: Object.hasOwn(input, "title") ? input.title : original.title, paymentMethod, occurredAt });
    const after = await attachDraw(db, activeSession, String(original.id), owner, note, original);
    await audit(db, activeSession, type, original, after, now);
    return String(original.id);
  };
  return db.native.inTransaction ? work(session) : db.transaction(work);
}

function matchesEnrollmentMonth(month: string, createdAt: string) {
  const instant = Date.parse(createdAt);
  // Preserve older UTC-based owner enrollments, including after a restore in
  // a different timezone. The shop's calendar month can differ near midnight.
  return [0, -86400000, 86400000].some(offset => new Date(instant + offset).toISOString().slice(0, 7) === month);
}

/** Opt-in validation: old backups without owners or tagged expenses are unchanged. */
export function validateOwnerSnapshot(owners: Row[], documents: Row[], financialMovements: Row[], stockMovements: Row[] = []) {
  const byId = new Map<string, Row>();
  for (const owner of owners) {
    if (!text(owner.id) || owner.id !== text(owner.id) || byId.has(owner.id) || !text(owner.name) || owner.name.length > 120 ||
      !validMonth(owner.activeFromMonth) || !Number.isSafeInteger(owner.revision) || owner.revision < 0 || !validInstant(owner.createdAt) ||
      !validInstant(owner.updatedAt) || Date.parse(owner.updatedAt) < Date.parse(owner.createdAt) || !matchesEnrollmentMonth(owner.activeFromMonth, owner.createdAt)) throw fail("بيانات الملاك غير صالحة");
    byId.set(owner.id, owner);
  }
  const tagged = documents.filter(document => document.ownerId != null || document.ownerName != null);
  if (!tagged.length) return;
  const ids = new Set(tagged.map(document => document.id)), movements = new Map<string, Row[]>(), stockIds = new Set(stockMovements.filter(row => ids.has(row.documentId)).map(row => row.documentId));
  for (const movement of financialMovements) {
    if (!ids.has(movement.documentId)) continue;
    const list = movements.get(movement.documentId) ?? []; list.push(movement); movements.set(movement.documentId, list);
  }
  for (const document of tagged) {
    const owner = byId.get(document.ownerId), day = expenseBusinessDate(document.businessDate);
    const lines = document.lines;
    if (!owner || document.kind !== "expense" || !text(document.ownerName) || !["posted", "voided"].includes(document.status) ||
      !Number.isSafeInteger(document.revision) || document.revision < 0 || day < `${owner.activeFromMonth}-01` ||
      !validInstant(document.occurredAt) || document.occurredAt.slice(0, 10) !== day || !text(document.paymentMethod) || document.paymentMethod === "note" ||
      typeof document.total !== "number" || !Number.isFinite(document.total) || document.total <= 0 || document.paidTotal !== document.total || document.cashAmount !== document.total || document.dueTotal !== 0 ||
      document.partyId != null || document.warehouseId != null || document.destinationWarehouseId != null || stockIds.has(document.id) ||
      !Array.isArray(lines) || lines.length !== 1 || lines[0].productId != null || lines[0].quantity !== 1 || lines[0].unitPrice !== document.total || lines[0].lineTotal !== document.total ||
      (document.note != null && typeof document.note !== "string")) throw fail("سند سحب المالك غير صالح");
    const active = (movements.get(document.id) ?? []).filter(row => row.status !== "reversed" && row.isReversal !== true);
    if (document.status === "voided" ? active.length !== 0 : active.length !== 1 || active[0].type !== "expense" || active[0].direction !== "out" ||
      active[0].amount !== document.total || ![active[0].paymentMethod, active[0].paymentCode].includes(document.paymentMethod) || active[0].occurredAt !== document.occurredAt || active[0].revision !== document.revision) throw fail("الحركة النقدية لسحب المالك غير متطابقة");
  }
}
