import { paymentAccountsByReference } from "../app/bank-filters.ts";
import type { ReportFilters } from "../app/report-types.ts";
import { validInvoiceDay } from "./invoice-dates.ts";
import { financialOperationDates, operationDateSortKey, stockReferenceBatches } from "./operation-dates.ts";
import type { SqliteDatabase, DbDocument } from "./sqlite.ts";

const openingTypes = new Set(["opening-balance", "opening-balance-correction", "balance-correction"]);
const numeric = (value: unknown) => value != null && value !== "" && Number.isFinite(Number(value));
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

// Retain fractional units. Only absorb rounding noise from cancelling amounts.
function add(left: number, right: number) {
  const result = left + right;
  if (Number.isSafeInteger(left) && Number.isSafeInteger(right)) return result;
  const noise = Number.EPSILON * Math.max(Math.abs(left), Math.abs(right)) * 4;
  if (Math.abs(result) <= Math.min(1e-9, noise)) return 0;
  const rounded = Number(result.toPrecision(15));
  return Math.abs(rounded - result) <= Math.min(1e-9, noise) ? rounded : result;
}

function effectiveDates(row: DbDocument, document?: DbDocument) {
  const dates: { businessDate?: string; dayCutoff?: string; recordedAt?: string | null; operationDateVersion?: 1 } =
    financialOperationDates(row, document);
  if (dates.businessDate || (row.type !== "expense" && row.type !== "employee-payment")) return dates;
  // Historical expenses and payroll encoded their effective day in the UTC prefix.
  const day = validInvoiceDay(row.businessDate) ?? validInvoiceDay(String(row.occurredAt ?? "").slice(0, 10));
  return day ? { ...dates, businessDate: day } : dates;
}

// The current account balance lets a recent statement skip older history. Include
// movements re-dated on their documents, even when recorded years earlier, and
// replay the complete history if the legacy account has no known end balance.
function movementCandidates(db: SqliteDatabase, from: string | undefined, refs: string[] | null, known: string[]) {
  const rows = db.native.prepare(`
    SELECT m.data_json FROM financial_movements m
    WHERE COALESCE(json_extract(m.data_json, '$.status'), 'posted') <> 'reversed'
      AND COALESCE(json_extract(m.data_json, '$.isReversal'), 0) <> 1
      AND (@refs IS NULL OR json_extract(m.data_json, '$.paymentMethod') IN (SELECT value FROM json_each(@refs)))
      AND (
        @from IS NULL
        OR COALESCE(json_extract(m.data_json, '$.paymentMethod'), '') NOT IN (SELECT value FROM json_each(@known))
        OR json_extract(m.data_json, '$.occurredAt') >= date(@from, '-2 days')
        OR json_extract(m.data_json, '$.recordedAt') >= date(@from, '-2 days')
        OR json_extract(m.data_json, '$.businessDate') >= @from
        OR json_extract(m.data_json, '$.documentId') IN (
          SELECT json_extract(data_json, '$.id') FROM documents
          WHERE json_extract(data_json, '$.businessDate') >= @from
            OR (json_extract(data_json, '$.kind') = 'employee-payment' AND json_extract(data_json, '$.occurredAt') >= @from)
        )
      )
    ORDER BY m.rowid`).all({ from: from ?? null, refs: refs ? JSON.stringify(refs) : null,
      known: JSON.stringify(known) }) as { data_json: string }[];
  return rows.map(entry => JSON.parse(entry.data_json) as DbDocument);
}

/** Compute a separate ledger per payment account before display filters or pagination.
 * The stored balance already includes the opening, corrections and every posted tender.
 * Unwind later movements first so a bounded statement has the same balances as all time.
 */
export async function financialStatementRows(db: SqliteDatabase, f: ReportFilters) {
  const linkedById = new Map<string, DbDocument>();
  if (f.movementSources?.length === 0) return { candidates: [] as DbDocument[], linkedById };
  const accounts = await db.collection("paymentAccounts").find().toArray();
  const byRef = paymentAccountsByReference(accounts.map(account => ({ id: String(account.id ?? account._id),
    code: account.code, balance: account.balance, openingBalance: account.openingBalance })));
  const selected = f.paymentAccountId ? byRef.get(f.paymentAccountId) : undefined;
  const refs = selected ? [...byRef].filter(([, account]) => account === selected).map(([ref]) => ref)
    : f.paymentAccountId ? [f.paymentAccountId] : null;
  const known = [...byRef].filter(([, account]) => numeric(account.balance)).map(([ref]) => ref);
  const movements = movementCandidates(db, f.allTime ? undefined : f.from, refs, known);
  const ids = [...new Set(movements.map(row => String(row.documentId ?? "")).filter(Boolean))];
  const fields = { id: 1, kind: 1, number: 1, sequence: 1, voucherPrefix: 1, voucherSequence: 1, partyId: 1, partyType: 1, ownerId: 1,
    invoiceDateVersion: 1, operationDateVersion: 1, businessDate: 1, dayCutoff: 1, occurredAt: 1, recordedAt: 1,
    createdAt: 1, note: 1, expenseCategoryId: 1, expenseCategoryName: 1 };
  // A corrected invoice may have moved either into or out of the requested period.
  for (const batch of stockReferenceBatches(ids)) {
    const documents = await db.collection("documents").find({ id: { $in: batch } }).project(fields).toArray();
    for (const document of documents) linkedById.set(String(document.id), document);
  }

  const balances = new Map<string, number>();
  const period: { row: DbDocument; key: string; sequence: number; account: string; change: number }[] = [];
  for (const row of movements) {
    if (row.reversalOfMovementId != null || String(row.type).endsWith(":reversal")) continue;
    const reference = String(row.paymentMethod ?? "");
    const account = byRef.get(reference);
    const id = account?.id ?? reference;
    const change = row.direction === "in" ? Number(row.amount) : -Number(row.amount);
    const document = linkedById.get(String(row.documentId));
    const dates = effectiveDates(row, document);
    const key = operationDateSortKey({ occurredAt: row.occurredAt, ...dates });
    const day = dates.businessDate ?? key.slice(0, 10);
    const future = !f.allTime && !!f.to && day > f.to;
    const currentKnown = numeric(account?.balance);
    const basisKnown = numeric(account?.openingBalance);
    let balance = balances.get(id) ?? Number(currentKnown ? account?.balance : basisKnown ? account?.openingBalance : 0);
    if (currentKnown) {
      if (future) balance = add(balance, -change);
    } else {
      // Legacy records can lack a current balance or even a payment account.
      // A stored opening already incorporates all explicit opening corrections.
      if (basisKnown && openingTypes.has(String(row.type))) balance = add(balance, -change);
      if (!future) balance = add(balance, change);
    }
    balances.set(id, balance);
    if (future || (!f.allTime && f.from && day < f.from)) continue;
    period.push({ row: { ...row, effectiveDates: dates }, key, account: id, change,
      sequence: Number(document?.sequence ?? row.openingCorrectionSequence ?? 0) || 0 });
  }
  period.sort((a, b) => compare(b.key, a.key) || b.sequence - a.sequence ||
    compare(String(b.row.documentId), String(a.row.documentId)) || compare(String(b.row.id), String(a.row.id)));
  const candidates: DbDocument[] = period.map(({ row, account, change }) => {
    const balanceAfter = balances.get(account)!;
    const balanceBefore = add(balanceAfter, -change);
    balances.set(account, balanceBefore);
    return { ...row, balanceBefore, balanceChange: change, balanceAfter };
  });
  return { candidates, linkedById };
}
