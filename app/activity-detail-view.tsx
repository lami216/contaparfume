import type { ActivityChange, ActivityRow, ActivityValues } from "./activity-types";
import { commercialDocumentFamily, documentKindLabel, type DocumentKind, type PartyType } from "./domain";
import { formatAccountingMoney, formatAccountingNumber } from "./i18n/formatting";
import { useI18n } from "./i18n/provider";
import type { MessageKey } from "./i18n/messages";
import { validInvoiceDay } from "../lib/invoice-dates";

type Side = "before" | "after";
type Value = string | number | boolean | null | undefined;
type Field = readonly [MessageKey, Value, ("money" | "date")?];
type DisplayField = { label: string; value: string };
type Line = { key: string; name: string; quantity?: number; unitPrice?: number; total?: number; volume?: number };

function savedText(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function savedNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^[+-]?\d+(?:\.\d+)?$/.test(value.trim())) {
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
}

function savedBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export function activityPrimaryChange(row: ActivityRow) {
  return row.changes.find(change => change.entityType === row.entityType && change.entityId === row.entityId);
}

function relatedName(row: ActivityRow, type: ActivityChange["entityType"], reference: unknown, side: Side) {
  const key = savedText(reference);
  if (!key) return "";
  for (const change of row.changes) {
    if (change.entityType !== type) continue;
    const snapshot = change[side] ?? change[side === "before" ? "after" : "before"];
    if (snapshot && [change.entityId, snapshot.id, snapshot.code].includes(key)) return savedText(snapshot.name);
  }
  return "";
}

function readLines(row: ActivityRow, snapshot: ActivityValues, side: Side): Line[] {
  if (!Array.isArray(snapshot.lines)) return [];
  const occurrences = new Map<string, number>();
  return snapshot.lines.flatMap((raw: unknown, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
    const line = raw as ActivityValues;
    const product = savedText(line.productId);
    const name = savedText(line.description) || relatedName(row, "product", product, side);
    const identity = product || name || String(index);
    const number = (occurrences.get(identity) ?? 0) + 1;
    occurrences.set(identity, number);
    return [{
      key: identity + "-" + number, name,
      quantity: savedNumber(line.quantity), unitPrice: savedNumber(line.unitPrice), total: savedNumber(line.lineTotal),
      volume: savedNumber(line.fillMl ?? line.liquidQuantityMl),
    }];
  });
}

function accountingDay(snapshot: ActivityValues) {
  return validInvoiceDay(snapshot.businessDate) ?? validInvoiceDay(savedText(snapshot.occurredAt).slice(0, 10));
}

function totalStock(snapshot?: ActivityValues | null) {
  if (!snapshot?.stocks || typeof snapshot.stocks !== "object" || Array.isArray(snapshot.stocks)) return undefined;
  const quantities = Object.values(snapshot.stocks).map(savedNumber);
  if (quantities.some(quantity => quantity === undefined)) return undefined;
  return quantities.reduce<number>((total, quantity) => total + (quantity ?? 0), 0);
}

function latestAgreement(snapshot: ActivityValues): ActivityValues | undefined {
  if (!Array.isArray(snapshot.agreements)) return undefined;
  return snapshot.agreements.filter((agreement): agreement is ActivityValues => Boolean(agreement && !agreement.canceledAt && validInvoiceDay(agreement.startDate)))
    .sort((a, b) => String(b.startDate).localeCompare(String(a.startDate)))[0];
}

function labelForDocument(row: ActivityRow, snapshot: ActivityValues): MessageKey {
  const kind = savedText(snapshot.kind) || row.documentKind || "";
  if (row.action.startsWith("owner-draw.")) return "owners.drawVoucher";
  if (kind === "account-adjustment") {
    if (snapshot.accountAdjustmentDirection === "deposit") return "financialSources.deposit";
    if (snapshot.accountAdjustmentDirection === "withdrawal") return "financialSources.withdrawal";
  }
  const role = snapshot.partyType as PartyType | undefined;
  const label = documentKindLabel({
    kind: kind as DocumentKind,
    partyCashDirection: snapshot.partyCashDirection as "receive" | "pay" | undefined,
    employeePaymentDirection: snapshot.employeePaymentDirection as "deposit" | "withdraw" | undefined,
  }, role);
  return label as MessageKey || "المستند";
}

function lineDetails(line: Line, other: Line | undefined, labels: { quantity: string; unitPrice: string; total: string; volume: string }, number: (value: number) => string, money: (value: number) => string) {
  return [
    line.quantity === undefined || line.quantity === other?.quantity ? "" : labels.quantity + " " + number(line.quantity),
    line.unitPrice === undefined || line.unitPrice === other?.unitPrice ? "" : labels.unitPrice + " " + money(line.unitPrice),
    line.total === undefined || line.total === other?.total ? "" : labels.total + " " + money(line.total),
    line.volume === undefined || line.volume === other?.volume ? "" : labels.volume + " " + number(line.volume),
  ].filter(Boolean).join(" · ");
}

export default function ActivityDetailView({ row }: { row: ActivityRow }) {
  const { t, locale } = useI18n();
  const primary = activityPrimaryChange(row);
  const voided = primary?.after?.status === "voided" || row.action.endsWith(".void");
  const snapshot = voided
    ? { ...primary?.before, ...primary?.after }
    : primary?.after ?? primary?.before ?? {};
  const side: Side = primary?.after ? "after" : "before";
  const kind = String(snapshot.kind ?? row.documentKind ?? "");
  const family = commercialDocumentFamily(kind as DocumentKind);
  const document = row.entityType === "document";
  const invoice = document && family !== null;
  const money = (value: number) => formatAccountingMoney(locale, value, { maximumFractionDigits: 6 });
  const number = (value: number) => formatAccountingNumber(locale, value, { maximumFractionDigits: 6 });
  const totals = (source: ActivityValues): Field[] => [
    ["الإجمالي", savedNumber(source.total ?? source.amount), "money"],
    ["المدفوع", savedNumber(source.paidTotal), "money"],
    ["المستحق", savedNumber(source.dueTotal), "money"],
  ];

  function fields(source: ActivityValues, at: Side): Field[] {
    const from = savedText(source.fromAccountName) || relatedName(row, "payment-account", source.fromAccountId, at);
    const to = savedText(source.toAccountName) || relatedName(row, "payment-account", source.toAccountId, at);
    const payment = savedText(source.paymentAccountName) || relatedName(row, "payment-account", source.paymentMethod, at);
    const partyField = family === "sale" ? "العميل" : family === "purchase" ? "المورد" : "الطرف";
    const party = savedText(source.partyName) || (family === "sale" && !source.partyId ? t("بيع مباشر") : "");
    const partyDelta = savedNumber(source.partyBalanceDelta);
    const openingDirection = kind === "employee-opening" ? source.employeeOpeningDirection
      : kind === "party-opening" ? source.partyOpeningDirection ??
        (partyDelta ? partyDelta > 0 ? "receivable" : "payable" : undefined)
        : undefined;
    const movementDirection = openingDirection === "receivable" ? t("مستحق لنا")
      : openingDirection === "payable" ? t("مستحق علينا")
        : ["payment", "employee-payment", "account-adjustment"].includes(kind) ? t(labelForDocument(row, source)) : "";
    if (document) return [
      ["invoice.accountingDate", accountingDay(source), "date"],
      [partyField, party],
      ["عامل", savedText(source.employeeName)],
      ["owners.name", savedText(source.ownerName)],
      [kind === "transfer" ? "من المخزن" : "المخزن", savedText(source.warehouseName)],
      ["إلى المخزن", savedText(source.destinationWarehouseName)],
      ["من الحساب", from],
      ["إلى الحساب", to],
      ["وسيلة الدفع", kind === "account-transfer" ? "" : payment || (source.paymentMethod === "note" ? t("آجل") : "")],
      ["فئة المصروف", savedText(source.expenseCategoryName)],
      ["activity.movementDirection", movementDirection],
      ["العنوان", kind === "expense" ? savedText(source.title) : ""],
      ["المبلغ", invoice ? undefined : savedNumber(source.amount ?? source.total ?? source.cashAmount), "money"],
      ["تغيّر الرصيد", invoice ? undefined : savedNumber(source.balanceDelta ?? source.partyBalanceDelta), "money"],
      ["الرصيد بعد الحركة", invoice ? undefined : savedNumber(source.partyBalanceAfter), "money"],
      ["الكمية", kind === "adjustment" ? savedNumber(source.stockDelta) : undefined],
      ["بداية الفترة", validInvoiceDay(source.periodStart), "date"],
      ["نهاية الفترة", validInvoiceDay(source.periodEnd), "date"],
      ["activity.remainingMl", savedNumber((source.perfumeLotAfter as ActivityValues | undefined)?.remainingQuantity)],
      ["ملاحظة", savedText(source.note)],
      ["السبب", savedText(source.reason)],
    ];
    if (row.entityType === "settings") return [
      ["اسم المحل", savedText(source.storeName)],
      ["الهاتف", savedText(source.storePhone)],
      ["العنوان", savedText(source.storeAddress)],
      ["الرقم الضريبي", savedText(source.taxNumber)],
      ["activity.registrationNumber", savedText(source.registrationNumber)],
      ["activity.invoiceFooter", savedText(source.footerNote)],
      ["activity.logoPresent", savedBoolean(source.logoPresent)],
      ["العملة", savedText(source.code)],
      ["settings.dayCutoff", savedText(source.dayCutoff)],
      ["activity.filledMl", savedNumber(source.fillMl)],
    ];
    if (row.entityType === "backup" || row.entityType === "import") return [
      ["activity.version", savedText(source.appVersion)],
      ["activity.recordCount", savedNumber(source.recordCount ?? source.processed)],
      ["activity.create", savedNumber(source.created)],
    ];
    const agreement = latestAgreement(source);
    return [
      ["الاسم", row.entityType === "session" ? "" : savedText(source.name || source.storeName)],
      ["الهاتف", savedText(source.phone || source.storePhone)],
      ["اسم المستخدم", row.entityType === "session" ? "" : savedText(source.username)],
      ["activity.code", savedText(source.sku || source.code)],
      ["activity.accountColor", savedText(source.color)],
      ["owners.month", savedText(source.month)],
      ["activity.ownerMonthStatus", source.month ? t(source.closedAt ? "activity.monthClosed" : "activity.monthOpen") : ""],
      ["activity.ownerPercentages", Array.isArray(source.percentages)
        ? source.percentages.flatMap(entry => {
          const name = savedText(entry?.ownerName), points = savedNumber(entry?.basisPoints);
          return name && points !== undefined ? [name + " " + number(points / 100) + "%"] : [];
        }).join(" · ") : ""],
      ["activity.ownerCarry", Array.isArray(source.carriedBalances)
        ? source.carriedBalances.flatMap(entry => {
          const name = savedText(entry?.ownerName), amount = savedNumber(entry?.carryAmount);
          return name && amount !== undefined ? [name + " " + money(amount)] : [];
        }).join(" · ") : ""],
      ["تاريخ البداية", validInvoiceDay(source.startDate), "date"],
      ["activity.agreementStart", validInvoiceDay(agreement?.startDate), "date"],
      ["مبلغ الاستحقاق", savedNumber(agreement?.amount), "money"],
      ["المدة بالأشهر", savedNumber(agreement?.intervalMonths)],
      ["تاريخ الاستحقاق", agreement?.entitlement === "beginning" ? t("بداية الفترة") : agreement?.entitlement === "end" ? t("نهاية الفترة") : ""],
      ["السعر", savedNumber(source.piecePrice), "money"],
      ["سعر الشراء", savedNumber(source.lastPurchaseCost), "money"],
      ["المخزون", row.entityType === "product" ? totalStock(source) : undefined],
      ["الرصيد", savedNumber(source.balance), "money"],
      ["رصيد بداية", savedNumber(source.openingBalance), "money"],
      ["مستحق لنا", savedNumber(source.receivable), "money"],
      ["مستحق علينا", savedNumber(source.payable), "money"],
      ["activity.active", savedBoolean(source.isActive)],
      ["activity.archived", savedBoolean(source.isArchived)],
      ["activity.passwordChanged", savedBoolean(source.passwordChanged)],
      ["activity.expenseType", row.entityType === "expense-category" && (source.kind === "recurring" || source.kind === "nonrecurring")
        ? t(source.kind === "recurring" ? "متكررة" : "غير متكررة") : ""],
      ["ملاحظة", savedText(source.note)],
    ];
  }

  function displayFields(selected: Field[]): DisplayField[] {
    return selected.flatMap(([key, value, format]) => {
      if (value == null || value === "") return [];
      const formatted = typeof value === "boolean" ? t(value ? "activity.yes" : "activity.no")
        : typeof value === "number" ? (format === "money" ? money(value) : number(value))
        : format === "date" ? value.split("-").reverse().join("/") : value;
      return [{ label: t(key), value: formatted }];
    });
  }

  const shown = displayFields(fields(snapshot, side));
  const amounts = invoice ? displayFields(totals(snapshot)) : [];
  const lines = document ? readLines(row, snapshot, side) : [];
  const reason = savedText(snapshot.voidReason ?? row.reason);
  const allChanges: { key: string; label: string; before?: string; after?: string }[] = [];
  if (primary?.before && primary.after && !voided) {
    const byLabel = (source: ActivityValues, at: Side) =>
      new Map(displayFields([...fields(source, at), ...(invoice ? totals(source) : [])]).map(field => [field.label, field.value]));
    const before = byLabel(primary.before, "before");
    const after = byLabel(primary.after, "after");
    const totalLabel = t("الإجمالي"), dueLabel = t("المستحق");
    const dueRepeatsTotal = invoice && before.get(totalLabel) === before.get(dueLabel) && after.get(totalLabel) === after.get(dueLabel);
    for (const label of new Set([...before.keys(), ...after.keys()])) {
      if (label === dueLabel && dueRepeatsTotal) continue;
      if (before.get(label) !== after.get(label)) allChanges.push({ key: label, label, before: before.get(label), after: after.get(label) });
    }
    if (invoice) {
      const labels = { quantity: t("الكمية"), unitPrice: t("سعر الوحدة"), total: t("المجموع"), volume: t("activity.filledMl") };
      const beforeLines = new Map(readLines(row, primary.before, "before").map(line => [line.key, line]));
      const afterLines = new Map(lines.map(line => [line.key, line]));
      for (const key of new Set([...beforeLines.keys(), ...afterLines.keys()])) {
        const old = beforeLines.get(key), updated = afterLines.get(key);
        const previousValue = old && lineDetails(old, updated, labels, number, money);
        const newValue = updated && lineDetails(updated, old, labels, number, money);
        if (previousValue !== newValue) allChanges.push({ key, label: updated?.name || old?.name || t("المنتج"), before: previousValue, after: newValue });
      }
    }
  }
  if (document && !invoice && !voided && (kind === "transfer" || kind === "adjustment")) {
    for (const change of row.changes) {
      if (change.entityType !== "product") continue;
      const name = savedText(change.after?.name ?? change.before?.name);
      const before = totalStock(change.before), after = totalStock(change.after);
      if (!name || before === after || before === undefined || after === undefined) continue;
      allChanges.push({ key: change.entityId, label: name + " · " + t("المخزون"), before: number(before), after: number(after) });
    }
  }

  function facts(items: DisplayField[], className: string) {
    return items.length > 0 && <dl className={className}>
      {items.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd><bdi>{value}</bdi></dd></div>)}
    </dl>;
  }

  return <>
    {voided && <div className="activity-void-status"><strong>{t("ملغى")}</strong>{reason && <span dir="auto">{reason}</span>}</div>}
    {!voided && reason && !shown.some(field => field.value === reason) && <p className="activity-detail-reason" dir="auto">{reason}</p>}
    {facts(shown, "activity-detail-facts")}
    {lines.length > 0 && <div className="erp-table-wrap">
      <table className="erp-table activity-invoice-lines" aria-label={t("المنتجات")}>
        <thead><tr><th>{t("المنتج")}</th><th>{t("الكمية")}</th>{invoice && <><th>{t("سعر الوحدة")}</th><th>{t("المجموع")}</th></>}</tr></thead>
        <tbody>{lines.map(line => <tr key={line.key}>
          <th scope="row" dir="auto">{line.name || t("activity.unrecorded")}{line.volume !== undefined && <small>{t("activity.filledMl")} <bdi>{number(line.volume)}</bdi></small>}</th>
          <td><bdi>{line.quantity === undefined ? "—" : number(line.quantity)}</bdi></td>
          {invoice && <><td><bdi>{line.unitPrice === undefined ? "—" : money(line.unitPrice)}</bdi></td><td><bdi>{line.total === undefined ? "—" : money(line.total)}</bdi></td></>}
        </tr>)}</tbody>
      </table>
    </div>}
    {facts(amounts, "activity-document-totals")}
    {allChanges.length > 0 && <section className="activity-change-list">
      <h3>{t("activity.whatChanged")}</h3>
      <dl>{allChanges.map(change => <div key={change.key}>
        <dt>{change.label}</dt>
        <dd><span><small>{t("قبل")}</small><bdi>{change.before || "—"}</bdi></span>
          <span className="activity-change-arrow" aria-hidden="true">{locale === "ar" ? "←" : "→"}</span>
          <span><small>{t("بعد")}</small><bdi>{change.after || "—"}</bdi></span></dd>
      </div>)}</dl>
    </section>}
    {invoice && lines.length === 0 && <p className="activity-detail-empty">{t("activity.noSavedLines")}</p>}
    {!invoice && !shown.length && !lines.length && !voided && !reason && row.entityType !== "session" &&
      <p className="activity-detail-empty">{t("activity.noChanges")}</p>}
  </>;
}
