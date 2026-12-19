import type { OwnerAccountsResponse, OwnerMonth, OwnerWithdrawal } from "../app/owner-account-types.ts";
import type { SqliteDatabase } from "./sqlite.ts";
import { displayDocumentNumber } from "./document-sequences.ts";
import { buildReport } from "./reports.ts";
import { getDayCutoff } from "./shop-day-settings.ts";
import { cutoffFields, shopDayAt } from "./shop-day.ts";
import { operationDateSortKey } from "./operation-dates.ts";
import {
  adjacentOwnerMonth, allocateOwnerPercentages, defaultOwnerPercentages, firstAccountingOwnerMonth,
  lastOwnerMonthDay, loadOwnerMonthRecords, roundOwnerMoney, validOwnerMonth,
  type OwnerPercentage,
} from "./owner-months.ts";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SCALE = 1000;

function validDay(value: unknown): string {
  if (typeof value !== "string" || !DAY.test(value)) throw new Error("تاريخ تقرير الملاك غير صالح");
  const date = new Date(value + "T00:00:00.000Z");
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value) throw new Error("تاريخ تقرير الملاك غير صالح");
  return value;
}

/** Notional shares use0.001 units; stable owner IDs receive the remainder, never display order. */
export function allocateOwnerProfit(profit: number, ownerIds: readonly string[]): Map<string, number> {
  if (!Number.isFinite(profit) || profit <= 0 || ownerIds.length === 0) return new Map();
  const ids = [...new Set(ownerIds)].sort();
  const units = Math.round(profit * SCALE);
  if (!Number.isSafeInteger(units)) throw new Error("قيمة توزيع ربح الملاك غير صالحة");
  const each = Math.floor(units / ids.length), remainder = units % ids.length;
  return new Map(ids.map((id, index) => [id, (each + (index < remainder ? 1 : 0)) / SCALE]));
}

export async function loadOwnerAccounting(db: SqliteDatabase, now: Date) {
  const today = shopDayAt(now, await getDayCutoff(db)), currentMonth = today.slice(0, 7);
  const [storedOwners, documents, records] = await Promise.all([
    db.collection("owners").find().toArray(),
    db.collection("documents").find({ kind: "expense", ownerId: { $exists: true, $ne: null }, status: { $in: ["posted", "voided"] } }).toArray(),
    loadOwnerMonthRecords(db),
  ]);
  const seen = new Set<string>();
  const owners = storedOwners.map(owner => {
    const id = typeof owner.id === "string" ? owner.id.trim() : "", name = typeof owner.name === "string" ? owner.name.trim() : "";
    const activeFromMonth = typeof owner.activeFromMonth === "string" ? owner.activeFromMonth : "";
    if (!id || seen.has(id) || !name || !validOwnerMonth(activeFromMonth)) throw new Error("بيانات سجل الملاك غير صالحة");
    seen.add(id);
    return { id, name, activeFromMonth, revision: Number(owner.revision ?? 0), allocated: 0, drawn: 0, balance: 0 };
  }).sort((left, right) => left.id.localeCompare(right.id, "en"));
  const byId = new Map(owners.map(owner => [owner.id, owner]));
  const withdrawals: OwnerWithdrawal[] = documents.map(document => {
    const ownerId = typeof document.ownerId === "string" ? document.ownerId : "", owner = byId.get(ownerId);
    const occurredAt = String(document.occurredAt ?? ""), businessDate = validDay(document.businessDate ?? occurredAt.slice(0, 10));
    if (!owner || businessDate < owner.activeFromMonth + "-01" || occurredAt.slice(0, 10) !== businessDate || typeof document.total !== "number" || !Number.isFinite(document.total) || document.total <= 0) throw new Error("بيانات سند سحب المالك غير صالحة");
    return {
      id: String(document.id), number: String(displayDocumentNumber(document)),
      ...(Number.isSafeInteger(document.sequence) && document.sequence > 0 ? { sequence: Number(document.sequence) } : {}),
      ownerId, ownerName: String(document.ownerName ?? owner.name), note: typeof document.note === "string" ? document.note : null,
      total: document.total, occurredAt, businessDate, ...cutoffFields(document.dayCutoff),
      ...(typeof document.recordedAt === "string" ? { recordedAt: document.recordedAt } : {}),
      paymentMethod: String(document.paymentMethod ?? ""),
      status: document.status as "posted" | "voided", revision: Number(document.revision ?? 0),
    };
  }).sort((left, right) => operationDateSortKey(right).localeCompare(operationDateSortKey(left)) || right.id.localeCompare(left.id));
  const drawnByMonth = new Map<string, Map<string, number>>();
  for (const withdrawal of withdrawals) {
    if (withdrawal.status !== "posted" || withdrawal.businessDate > today) continue;
    const month = withdrawal.businessDate.slice(0, 7), amounts = drawnByMonth.get(month) ?? new Map<string, number>();
    amounts.set(withdrawal.ownerId, (amounts.get(withdrawal.ownerId) ?? 0) + withdrawal.total);
    drawnByMonth.set(month, amounts);
  }
  const firstAccountingMonth = firstAccountingOwnerMonth(db, currentMonth);
  const firstMonth = [...owners.map(owner => owner.activeFromMonth), ...records.keys()]
    .reduce((first, month) => month < first ? month : first, firstAccountingMonth);
  return { today, currentMonth, firstMonth, owners, byId, withdrawals, drawnByMonth, records };
}

export async function projectOwnerMonth(
  db: SqliteDatabase, accounting: Awaited<ReturnType<typeof loadOwnerAccounting>>, month: string,
  percentages?: OwnerPercentage[],
): Promise<OwnerMonth> {
  const { today, currentMonth, owners, drawnByMonth, records } = accounting;
  const record = records.get(month), revision = record?.revision ?? 0;
  if (record?.closedAt && record.snapshot) {
    return { month, revision, closed: true, canClose: false, closedAt: record.closedAt, ...record.snapshot };
  }
  const distribution = percentages ?? record?.percentages ?? defaultOwnerPercentages(owners, month);
  const canClose = month < currentMonth;
  const monthDrawn = drawnByMonth.get(month) ?? new Map<string, number>();
  const drawn = roundOwnerMoney([...monthDrawn.values()].reduce((sum, amount) => sum + amount, 0));
  const performance = await buildReport(db, {
    type: "overview", from: month + "-01", to: canClose ? lastOwnerMonthDay(month) : today, page: 1, pageSize: 1,
  }, { overviewPerformanceOnly: true });
  const storedAvailable = performance.summary.ownerAvailableProfit;
  const costKnown = performance.summary.costKnown === true && typeof storedAvailable === "number" && Number.isFinite(storedAvailable);
  const availableProfit = costKnown ? roundOwnerMoney(storedAvailable as number) : null;
  const profitBeforeDraws = availableProfit === null ? null : roundOwnerMoney(availableProfit + drawn);
  const allocations = allocateOwnerPercentages(profitBeforeDraws, distribution);
  const rates = new Map(distribution.map(entry => [entry.ownerId, entry.basisPoints / 100]));
  const prior = records.get(adjacentOwnerMonth(month, -1));
  const carriedBalances = new Map(prior?.snapshot?.shares.map(share => [share.ownerId, share.carryAmount]));
  const shares = owners.map(owner => {
    const allocated = allocations.has(owner.id) ? allocations.get(owner.id)! : 0;
    const ownerDrawn = roundOwnerMoney(monthDrawn.get(owner.id) ?? 0), openingBalance = carriedBalances.get(owner.id) ?? 0;
    const balance = allocated === null ? null : roundOwnerMoney(openingBalance + allocated - ownerDrawn);
    return { ownerId: owner.id, percent: rates.get(owner.id) ?? 0, allocated, drawn: ownerDrawn, openingBalance, balance };
  });
  return { month, revision, closed: false, canClose, costKnown, profitBeforeDraws, drawn, availableProfit, shares };
}

/** Read-only projection. The explicit close command is the only way to persist an allocation. */
export async function buildOwnerAccountsReport(db: SqliteDatabase, now = new Date(), monthScope?: string): Promise<OwnerAccountsResponse> {
  const accounting = await loadOwnerAccounting(db, now);
  const { today, currentMonth, firstMonth, owners, byId, withdrawals, records } = accounting;
  const selectedMonth = monthScope === undefined ? undefined :
    validOwnerMonth(monthScope) && monthScope >= firstMonth && monthScope <= currentMonth ? monthScope : currentMonth;
  const months: OwnerMonth[] = [];
  for (let month = firstMonth; month <= currentMonth; month = adjacentOwnerMonth(month, 1)) {
    if (selectedMonth && selectedMonth !== month) {
      const record = records.get(month);
      months.push({ month, revision: record?.revision ?? 0, closed: Boolean(record?.closedAt),
        canClose: !record?.closedAt && month < currentMonth, ...(record?.closedAt ? { closedAt: record.closedAt } : {}),
        costKnown: false, profitBeforeDraws: null, availableProfit: null, drawn: 0, shares: [] });
      continue;
    }
    const projection = await projectOwnerMonth(db, accounting, month);
    for (const share of projection.shares) {
      const owner = byId.get(share.ownerId);
      if (!owner) continue;
      owner.allocated = roundOwnerMoney(owner.allocated + (share.allocated ?? 0));
      owner.drawn = roundOwnerMoney(owner.drawn + share.drawn);
      owner.balance = share.balance ?? roundOwnerMoney(share.openingBalance - share.drawn);
    }
    months.push(projection);
  }
  return { today, currentMonth, owners, months, withdrawals };
}
