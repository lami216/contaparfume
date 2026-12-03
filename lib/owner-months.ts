import type { OwnerMonth, OwnerMonthShare } from "../app/owner-account-types.ts";
import type { DbDocument, SqliteDatabase, SqliteSession } from "./sqlite.ts";
import { validInvoiceDay } from "./invoice-dates.ts";

type OwnerIdentity = { id: string; activeFromMonth: string };
export type OwnerPercentage = { ownerId: string; basisPoints: number };
export type StoredOwnerMonth = DbDocument & {
  id: string;
  ownerMonthVersion: 1;
  month: string;
  revision: number;
  percentages: OwnerPercentage[];
  closedAt?: string;
  snapshot?: Pick<OwnerMonth, "costKnown" | "profitBeforeDraws" | "drawn" | "availableProfit" | "shares">;
};

const MONEY_SCALE = 1000;
const PERCENTAGE_SCALE = 100;
const TOTAL_BASIS_POINTS = PERCENTAGE_SCALE * 100;
const KEY_PREFIX = "owner-month-";
const invalidSnapshot = () => new Error("بيانات إقفال شهر الملاك غير صالحة");
export const ownerMonthId = (month: string) => KEY_PREFIX + month;
export const ownerMonthError = (message: string, status = 400) => Object.assign(new Error(message), { status });

export function validOwnerMonth(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && validInvoiceDay(value + "-01") !== null;
}

export function adjacentOwnerMonth(month: string, offset: number) {
  const date = new Date(month + "-01T00:00:00.000Z");
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}

export function lastOwnerMonthDay(month: string) {
  const date = new Date(adjacentOwnerMonth(month, 1) + "-01T00:00:00.000Z");
  date.setUTCDate(0);
  return date.toISOString().slice(0, 10);
}

export function roundOwnerMoney(value: number) {
  const units = Math.round(value * MONEY_SCALE);
  if (!Number.isSafeInteger(units)) throw ownerMonthError("قيمة توزيع ربح الملاك غير صالحة");
  return units === 0 ? 0 : units / MONEY_SCALE;
}

function percentageEntry(entry: unknown) {
  if (entry === null || typeof entry !== "object") return null;
  return entry as Record<string, unknown>;
}

function checkPercentages(
  input: unknown, owners: OwnerIdentity[], month: string, units: "percent" | "basisPoints", fail: () => Error,
): OwnerPercentage[] {
  if (!Array.isArray(input) || input.length > owners.length) throw fail();
  const ownersById = new Map(owners.map(owner => [owner.id, owner]));
  const seen = new Set<string>();
  let total = 0;
  const percentages = input.map(item => {
    const entry = percentageEntry(item);
    const id = entry?.ownerId;
    const owner = typeof id === "string" ? ownersById.get(id) : undefined;
    const value = entry?.[units];
    if (!owner || seen.has(owner.id) || typeof value !== "number" || !Number.isFinite(value)) throw fail();
    const scale = units === "percent" ? PERCENTAGE_SCALE : 1;
    const basisPoints = Math.round(value * scale);
    if (value !== basisPoints / scale || basisPoints < 0 || basisPoints > TOTAL_BASIS_POINTS ||
      (basisPoints > 0 && owner.activeFromMonth > month)) throw fail();
    total += basisPoints;
    seen.add(owner.id);
    return { ownerId: owner.id, basisPoints };
  });
  if (total > TOTAL_BASIS_POINTS) throw fail();
  return percentages.sort((left, right) => left.ownerId.localeCompare(right.ownerId, "en"));
}

export function inputOwnerPercentages(input: unknown, owners: OwnerIdentity[], month: string) {
  return checkPercentages(input, owners, month, "percent", () =>
    ownerMonthError("أدخل نسبًا صالحة بحدّ أقصى منزلتين عشريتين. مجموع النسب لا يتجاوز 100٪، وحصة المالك قبل انضمامه 0٪"));
}

export function defaultOwnerPercentages(owners: OwnerIdentity[], month: string): OwnerPercentage[] {
  const eligible = owners.filter(owner => owner.activeFromMonth <= month)
    .sort((left, right) => left.id.localeCompare(right.id, "en"));
  if (!eligible.length) return [];
  const share = Math.floor(TOTAL_BASIS_POINTS / eligible.length);
  const remainder = TOTAL_BASIS_POINTS % eligible.length;
  return eligible.map(({ id }, index) => ({ ownerId: id, basisPoints: share + Number(index < remainder) }));
}

/** Assign the fractional thousandths to the highest remainders first. */
export function allocateOwnerPercentages(profit: number | null, percentages: OwnerPercentage[]) {
  const payouts = new Map<string, number | null>();
  const positive = percentages.filter(entry => entry.basisPoints > 0);
  if (profit === null) return new Map(positive.map(entry => [entry.ownerId, null]));
  if (profit <= 0 || positive.length === 0) return payouts;
  const units = BigInt(Math.round(roundOwnerMoney(profit) * MONEY_SCALE));
  const divisor = BigInt(TOTAL_BASIS_POINTS);
  const total = positive.reduce((sum, entry) => sum + entry.basisPoints, 0);
  const distributable = (units * BigInt(total) + divisor / BigInt(2)) / divisor;
  const parts = positive.map(entry => {
    const weighted = units * BigInt(entry.basisPoints);
    return { ownerId: entry.ownerId, units: weighted / divisor, remainder: Number(weighted % divisor) };
  }).sort((left, right) => right.remainder - left.remainder || left.ownerId.localeCompare(right.ownerId, "en"));
  const remainder = Number(distributable - parts.reduce((sum, entry) => sum + entry.units, BigInt(0)));
  for (const [index, part] of parts.entries()) {
    payouts.set(part.ownerId, (Number(part.units) + Number(index < remainder)) / MONEY_SCALE);
  }
  return payouts;
}

export function ownerCarryChoices(input: unknown, shares: OwnerMonthShare[]) {
  const ids = new Set(shares.map(share => share.ownerId));
  const choices = new Map<string, boolean>();
  if (!Array.isArray(input) || input.length > shares.length) throw ownerMonthError("حدد قرار ترحيل أرصدة الملاك");
  for (const item of input) {
    const entry = percentageEntry(item);
    if (typeof entry?.ownerId !== "string" || !ids.has(entry.ownerId) || choices.has(entry.ownerId) ||
      typeof entry.carryForward !== "boolean") throw ownerMonthError("اختيار ترحيل رصيد المالك غير صالح");
    choices.set(entry.ownerId, entry.carryForward);
  }
  if (shares.some(share => share.balance !== 0 && !choices.has(share.ownerId))) {
    throw ownerMonthError("حدد الترحيل أو التصفير لكل مالك لديه رصيد");
  }
  return choices;
}

export async function loadOwnerMonthRecords(db: SqliteDatabase) {
  const records = await db.collection("appSettings").find({ ownerMonthVersion: 1 }).toArray() as StoredOwnerMonth[];
  return new Map(records.map(record => [record.month, record]));
}

/** Owner closing locks the allocation and its withdrawals. General accounting corrections
 * may continue in their own ledgers without rewriting the signed owner closing result. */
export async function assertOwnerMonthOpen(db: SqliteDatabase, session: SqliteSession, month: string) {
  const record = await db.collection<StoredOwnerMonth>("appSettings").findOne({ _id: ownerMonthId(month) }, { session });
  if (record?.closedAt) throw ownerMonthError("شهر الملاك مغلق. اختر شهرًا مفتوحًا للسحب أو التصحيح", 409);
}

/** Accounting records may predate the first owner, so use the oldest recorded accounting day. */
export function firstAccountingOwnerMonth(db: SqliteDatabase, current: string) {
  const candidates = ["documents", "financial_movements", "stock_movements", "account_transfers"].map(table => {
    const statuses = table === "documents" ? "WHERE json_extract(data_json,'$.status') IN ('posted','voided')" : "";
    return `SELECT CASE WHEN json_extract(data_json,'$.invoiceDateVersion')=1 OR json_extract(data_json,'$.operationDateVersion')=1
      THEN json_extract(data_json,'$.businessDate') ELSE substr(json_extract(data_json,'$.occurredAt'),1,10) END AS day
      FROM ${table} ${statuses}`;
  });
  const earliest = db.native.prepare(`SELECT min(day) AS earliest FROM (${candidates.join(" UNION ALL ")})
    WHERE length(day)=10 AND date(day,'+0 days')=day`).get() as { earliest: string | null };
  const month = earliest.earliest?.slice(0, 7);
  return validOwnerMonth(month) && month < current ? month : current;
}

export function validateOwnerMonthSnapshots(settings: DbDocument[], owners: DbDocument[], documents: DbDocument[]) {
  const rows = settings.filter(row => row?.ownerMonthVersion !== undefined ||
    String(row?.id ?? "").startsWith(KEY_PREFIX) || String(row?._id ?? "").startsWith(KEY_PREFIX));
  const identities = owners.map(owner => ({ id: String(owner.id), activeFromMonth: String(owner.activeFromMonth) }));
  const byId = new Map(identities.map(owner => [owner.id, owner]));
  const records = new Map<string, StoredOwnerMonth>();
  for (const raw of rows) {
    const row = raw as StoredOwnerMonth;
    if (row.ownerMonthVersion !== 1 || !validOwnerMonth(row.month) || records.has(row.month) ||
      row.id !== ownerMonthId(row.month) || (row._id !== undefined && row._id !== row.id) ||
      !Number.isSafeInteger(row.revision) || row.revision < 1) throw invalidSnapshot();
    checkPercentages(row.percentages, identities, row.month, "basisPoints", invalidSnapshot);
    if (row.closedAt === undefined ? row.snapshot !== undefined :
      typeof row.closedAt !== "string" || !Number.isFinite(Date.parse(row.closedAt)) ||
      new Date(row.closedAt).toISOString() !== row.closedAt || !row.snapshot || !Array.isArray(row.snapshot.shares) ||
      // The clock can legitimately differ from UTC by one civil day around midnight.
      row.month >= new Date(Date.parse(row.closedAt) + 86400000).toISOString().slice(0, 7)) throw invalidSnapshot();
    records.set(row.month, row);
  }
  if (!records.size) return;
  const drawings = new Map<string, Map<string, number>>();
  for (const document of documents) {
    const month = String(document.businessDate ?? document.occurredAt ?? "").slice(0, 7);
    if (document.kind !== "expense" || document.status !== "posted" || !document.ownerId || !records.get(month)?.closedAt) continue;
    const amounts = drawings.get(month) ?? new Map<string, number>();
    amounts.set(document.ownerId, (amounts.get(document.ownerId) ?? 0) + document.total);
    drawings.set(month, amounts);
  }
  const validMoney = (value: unknown): value is number => {
    if (typeof value !== "number") return false;
    const units = Math.round(value * MONEY_SCALE);
    return Number.isSafeInteger(units) && value === units / MONEY_SCALE;
  };
  for (const [month, row] of records) {
    const snapshot = row.snapshot;
    if (!snapshot) continue;
    const payouts = allocateOwnerPercentages(snapshot.profitBeforeDraws, row.percentages);
    const prior = new Map(records.get(adjacentOwnerMonth(month, -1))?.snapshot?.shares.map(share => [share.ownerId, share.carryAmount]));
    const basisPoints = new Map(row.percentages.map(entry => [entry.ownerId, entry.basisPoints]));
    const monthDrawn = drawings.get(month) ?? new Map<string, number>();
    const seen = new Set<string>();
    if (!validMoney(snapshot.drawn) || snapshot.drawn !== roundOwnerMoney([...monthDrawn.values()].reduce((total, amount) => total + amount, 0)) ||
      typeof snapshot.costKnown !== "boolean" || (snapshot.costKnown ?
        !validMoney(snapshot.profitBeforeDraws) || !validMoney(snapshot.availableProfit) ||
          snapshot.availableProfit !== roundOwnerMoney(snapshot.profitBeforeDraws - snapshot.drawn) :
        snapshot.profitBeforeDraws !== null || snapshot.availableProfit !== null || [...basisPoints.values()].some(value => value > 0))) {
      throw invalidSnapshot();
    }
    for (const share of snapshot.shares) {
      if (!share || !byId.has(share.ownerId) || seen.has(share.ownerId) || share.percent !== (basisPoints.get(share.ownerId) ?? 0) / PERCENTAGE_SCALE ||
        share.allocated !== (payouts.get(share.ownerId) ?? 0) || share.drawn !== roundOwnerMoney(monthDrawn.get(share.ownerId) ?? 0) ||
        share.openingBalance !== (prior.get(share.ownerId) ?? 0) || !validMoney(share.balance) ||
        share.balance !== roundOwnerMoney(share.openingBalance + share.allocated - share.drawn) ||
        typeof share.carryForward !== "boolean" || share.carryAmount !== (share.carryForward ? share.balance : 0)) throw invalidSnapshot();
      seen.add(share.ownerId);
    }
    if ([...basisPoints.keys(), ...monthDrawn.keys(), ...[...prior].filter(([, amount]) => amount).map(([id]) => id)].some(id => !seen.has(id))) {
      throw invalidSnapshot();
    }
  }
}
