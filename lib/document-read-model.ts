import { managementKind } from "../app/perfume-management.ts";
import { financialMovementKind } from "../app/bank-filters.ts";
import { statementNote } from "./movement-statement.ts";

export type ReadModelDocument = Record<string, unknown> & {
  kind?: unknown;
  note?: unknown;
  status?: unknown;
  partyId?: unknown;
  partyName?: unknown;
  partyNameOriginal?: unknown;
};

export type DocumentReadAccess = {
  can: (capability: string) => boolean;
  customerPartyIds: ReadonlySet<string>;
  supplierPartyIds: ReadonlySet<string>;
  traderPartyIds?: ReadonlySet<string>;
};

const partyIdOf = (document: ReadModelDocument) =>
  typeof document.partyId === "string" ? document.partyId : "";
const canAny = (can: DocumentReadAccess["can"], capabilities: readonly string[]) =>
  capabilities.some(capability => can(capability));

// Existing-record reads follow view/edit/delete authority. Create-only authority
// stays separate so it never broadens historical visibility by itself.
const saleAccess = ["pos.view", "pos.edit", "pos.delete"] as const;
const purchaseAccess = ["purchases.view", "purchases.edit", "purchases.delete"] as const;
const expenseAccess = ["expenses.view", "expenses.edit", "expenses.delete"] as const;
const customerAccess = ["customers.view", "customers.edit", "customers.delete", "customers.collect.edit", "customers.collect.delete"] as const;
const supplierAccess = ["suppliers.view", "suppliers.edit", "suppliers.delete", "suppliers.pay.edit", "suppliers.pay.delete"] as const;
const transferAccess = ["warehouses.transfer", "warehouses.transfer.edit", "warehouses.transfer.delete"] as const;
const adjustmentAccess = ["warehouses.adjust", "warehouses.adjust.edit", "warehouses.adjust.delete"] as const;
const accountTransferAccess = ["banks.view", "banks.movements.view", "banks.transfer.edit", "banks.transfer.delete"] as const;
const accountAdjustmentAccess = ["banks.view", "banks.movements.view", "banks.deposit_withdraw.edit", "banks.deposit_withdraw.delete"] as const;

/**
 * `documents` in bootstrap is the operational read model. Voided records stay in
 * storage for audit/history, but must not leak back into normal screens as if
 * they were still active transactions.
 */
export function isOperationalDocument(document: ReadModelDocument) {
  return document.status === "posted";
}

/** Coarse kind authorization, used before historical queries expose a kind. */
export function canReadDocumentKind(kind: string, access: Pick<DocumentReadAccess, "can">) {
  if (kind === "employee-opening" || kind === "employee-accrual" || kind === "employee-payment" || kind === "employee-closure") return access.can("employees.view");
  if (access.can("records.view")) return true;
  if (["decant-sale", "decant-purchase"].includes(kind)) return access.can("perfume.divisions.view") || access.can("perfume.divisions.manage");
  if (kind === "sale") return canAny(access.can, saleAccess) || canAny(access.can, customerAccess);
  if (kind === "purchase") return canAny(access.can, purchaseAccess) || canAny(access.can, supplierAccess);
  if (kind === "party-opening") return canAny(access.can, customerAccess) || canAny(access.can, supplierAccess) || access.can("party.opening.manage");
  if (kind === "employee-opening" || kind === "employee-accrual" || kind === "employee-payment" || kind === "employee-closure") return access.can("employees.view");
  if (kind === "expense") return canAny(access.can, expenseAccess) || access.can("owners.view");
  if (kind === "transfer") return canAny(access.can, transferAccess);
  if (kind === "adjustment") return canAny(access.can, adjustmentAccess) || access.can("perfume.divisions.view") || access.can("perfume.divisions.manage");
  if (kind === "account-transfer") return canAny(access.can, accountTransferAccess);
  if (kind === "account-adjustment") return canAny(access.can, accountAdjustmentAccess);
  if (["payment", "settlement", "offset", "return"].includes(kind)) return canAny(access.can, customerAccess) || canAny(access.can, supplierAccess);
  return false;
}

/** One authorization rule for both live documents and historical/audit reads. */
export function canReadDocument(document: ReadModelDocument, access: DocumentReadAccess) {
  if (["employee-opening", "employee-accrual", "employee-payment", "employee-closure"].includes(String(document.kind))) return access.can("employees.view");
  const kind = String(document.kind ?? ""), partyId = partyIdOf(document);
  const traderParty = Boolean(partyId) && access.traderPartyIds?.has(partyId) === true;
  if (traderParty && ["party-opening", "payment", "settlement", "offset", "return"].includes(kind)) return access.can("customers.view") && access.can("suppliers.view");
  if (access.can("records.view")) return true;

  if (managementKind(document) || ["decant-sale", "decant-purchase"].includes(String(document.kind))) return access.can("perfume.divisions.view") || access.can("perfume.divisions.manage");
  const customerParty = Boolean(partyId) && (access.customerPartyIds.has(partyId) || traderParty);
  const supplierParty = Boolean(partyId) && (access.supplierPartyIds.has(partyId) || traderParty);

  if (kind === "sale") return canAny(access.can, saleAccess) || (customerParty && canAny(access.can, customerAccess));
  if (kind === "purchase") return canAny(access.can, purchaseAccess) || (supplierParty && canAny(access.can, supplierAccess));
  if (kind === "party-opening") return access.can("party.opening.manage") || (customerParty && canAny(access.can, customerAccess)) || (supplierParty && canAny(access.can, supplierAccess));
  if (kind === "employee-opening" || kind === "employee-accrual" || kind === "employee-payment" || kind === "employee-closure") return access.can("employees.view");
  if (kind === "expense") return canAny(access.can, expenseAccess) || (Boolean(document.ownerId) && access.can("owners.view"));
  if (kind === "transfer") return canAny(access.can, transferAccess);
  if (kind === "adjustment") return canAny(access.can, adjustmentAccess);
  if (kind === "account-transfer") return canAny(access.can, accountTransferAccess);
  if (kind === "account-adjustment") return canAny(access.can, accountAdjustmentAccess);
  if (["payment", "settlement", "offset", "return"].includes(kind)) {
    return (customerParty && canAny(access.can, customerAccess)) || (supplierParty && canAny(access.can, supplierAccess));
  }
  return false;
}

/** Feature screens consume only active documents, on top of the shared access rule. */
export function canReadOperationalDocument(document: ReadModelDocument, access: DocumentReadAccess) {
  return isOperationalDocument(document) && canReadDocument(document, access);
}

/**
 * Operational consumers always see the current party identity by id. The first
 * stored name remains available separately for audit / as-issued presentation.
 */
export function resolveCurrentPartyName(
  document: ReadModelDocument,
  currentPartyNames: ReadonlyMap<string, string>,
) {
  const partyId = partyIdOf(document);
  if (!partyId) return document;
  const currentName = currentPartyNames.get(partyId)?.trim();
  if (!currentName) return document;
  const original = typeof document.partyNameOriginal === "string" ? document.partyNameOriginal.trim() : "";
  const stored = typeof document.partyName === "string" ? document.partyName.trim() : "";
  const snapshot = original || stored;
  return {
    ...document,
    ...(snapshot && snapshot !== currentName ? { partyNameSnapshot: snapshot } : {}),
    partyName: currentName,
  };
}

/** Reversal rows are audit evidence, never an additional operating cash effect. */
export function isEffectiveFinancialMovement(movement: Record<string, unknown>) {
  return movement.status !== "reversed" && movement.isReversal !== true;
}

const noteMovementKinds = new Map([
  ["sale", ["sale"]],
  ["decant-sale", ["sale"]],
  ["purchase", ["purchase"]],
  ["decant-purchase", ["purchase"]],
  ["expense", ["expense", "owner-draw"]],
  ["employee-payment", ["employee-payment"]],
  ["payment", ["party-receipt", "party-payment"]],
  ["settlement", ["party-receipt", "party-payment", "settlement"]],
  ["offset", ["party-receipt", "party-payment", "offset"]],
  ["account-adjustment", ["manual-deposit", "manual-withdrawal"]],
  ["account-transfer", ["transfer-in", "transfer-out"]],
]);

export function financialDocumentNeedsLegacyNote(document: ReadModelDocument) {
  return document.note === undefined &&
    document.status !== "voided" &&
    noteMovementKinds.has(String(document.kind ?? ""));
}

export function accountTransfersByDocumentReference<T extends Record<string, unknown>>(transfers: readonly T[]) {
  const byReference = new Map<string, T>();
  for (const transfer of transfers) {
    if (transfer.status === "voided") continue;
    for (const reference of [transfer.documentId, transfer.id, transfer._id]) {
      if (reference != null && String(reference)) byReference.set(String(reference), transfer);
    }
  }
  return byReference;
}

export function accountTransferForMovement<T extends Record<string, unknown>>(
  movement: Record<string, unknown>,
  byReference: ReadonlyMap<string, T>,
) {
  if (!isAccountTransferMovement(movement)) return undefined;
  return byReference.get(String(movement.documentId ?? "")) ?? byReference.get(String(movement.transferId ?? ""));
}

export function isAccountTransferMovement(movement: Record<string, unknown>) {
  return movement.type === "transfer-in" || movement.type === "transfer-out";
}

export function financialTransferStatement(
  movement: Record<string, unknown>,
  transfer?: Record<string, unknown>,
  document?: ReadModelDocument,
) {
  if (document?.kind === "account-transfer" && document.note !== undefined) return statementNote(document);
  if (transfer?.note !== undefined) return statementNote(transfer);
  return statementNote(movement);
}

export function financialMovementStatement(movement: Record<string, unknown>, document?: ReadModelDocument) {
  const documentKind = String(document?.kind ?? "");
  if (document?.note !== undefined && noteMovementKinds.get(documentKind)?.includes(financialMovementKind(movement.type))) {
    return statementNote(document);
  }
  return statementNote(movement);
}

/** Enrich a missing note in the read model with evidence from the same operation. */
export function withLegacyFinancialDocumentNotes<T extends ReadModelDocument>(
  documents: T[],
  movements: readonly Record<string, unknown>[],
  transfers: readonly Record<string, unknown>[],
): T[] {
  const pending = new Map(documents.filter(financialDocumentNeedsLegacyNote)
    .map(document => [String(document.id ?? document._id ?? ""), document]));
  if (!pending.size) return documents;
  const transfersByReference = accountTransfersByDocumentReference(transfers);
  const movementNotes = new Map<string, Set<string>>();
  for (const movement of movements) {
    const id = String(movement.documentId ?? "");
    const document = id ? pending.get(id) : undefined;
    if (!document || !isEffectiveFinancialMovement(movement)) continue;
    if (!noteMovementKinds.get(String(document.kind))?.includes(financialMovementKind(movement.type))) continue;
    const note = statementNote(movement);
    if (!note) continue;
    const notes = movementNotes.get(id) ?? new Set<string>();
    notes.add(note);
    movementNotes.set(id, notes);
  }
  return documents.map(document => {
    if (!financialDocumentNeedsLegacyNote(document)) return document;
    const id = String(document.id ?? document._id ?? "");
    const transfer = document.kind === "account-transfer" ? transfersByReference.get(id) : undefined;
    const notes = movementNotes.get(id);
    const note = transfer?.note !== undefined
      ? statementNote(transfer)
      : notes?.size === 1 ? notes.values().next().value : "";
    return note ? { ...document, note } : document;
  });
}
