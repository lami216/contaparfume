"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { Printer } from "lucide-react";
import type { ActivityActor, ActivityEntityType, ActivityResult, ActivityRow } from "./activity-types";
import ActivityDetailView, { activityPrimaryChange } from "./activity-detail-view";
import { isPayrollDocumentKind, payrollOperationDates } from "../lib/operation-dates";
import { readApiResponse } from "./api-response";
import { documentKindLabel, type DocumentKind } from "./domain";
import { isDatedPost, overnightInvoice } from "../lib/activity-changes";
import { localShopDay, validInvoiceDay } from "../lib/invoice-dates";
import { translateApiError } from "./i18n/api-errors";
import { formatAccountingMoney, formatAccountingNumber } from "./i18n/formatting";
import { useI18n } from "./i18n/provider";
import type { MessageKey } from "./i18n/messages";
import { printPreparedReport, saveExcelFile, savePreparedReportPdf } from "./printing";
import { createXlsx } from "./xlsx-export";

type OutputChoice = "printer" | "pdf" | "excel";
type Filters = { from: string; to: string; action: string; actorId: string; entityType: string; search: string };
type Props = {
  canExport: boolean;
  openDocument: (id: string) => void;
  outputDialog: (props: { title: string; busy: boolean; close: () => void; onChoose: (choice: OutputChoice) => Promise<void> }) => ReactNode;
};
const entityLabels: Record<ActivityEntityType, MessageKey> = {
  document: "المستند", product: "المنتج", "product-category": "activity.productCategory", party: "الطرف", employee: "عامل",
  owner: "owners.title", warehouse: "المخزن", "payment-account": "وسيلة الدفع", "expense-category": "فئة المصروف",
  user: "activity.userAccount", settings: "الإعدادات", backup: "النسخ الاحتياطي",
  import: "activity.import", session: "activity.session",
};
const actionLabels: Record<string, MessageKey> = {
  create: "activity.create", post: "activity.create", update: "تعديل", edit: "تعديل",
  void: "activity.void", delete: "حذف", archive: "activity.archive", restore: "activity.restore",
  export: "activity.export", login: "activity.login", logout: "خروج", started: "activity.started",
  completed: "activity.completed", set: "تعديل", apply: "activity.apply", correct: "activity.correct",
  close: "activity.close",
};
const groupLabels: Record<string, MessageKey> = {
  sale: "فاتورة بيع", purchase: "فاتورة شراء", expense: "مصروف", "party-cash": "حركة مالية",
  "party-opening": "رصيد بداية الديون", "employee-opening": "رصيد بداية عامل",
  "employee-payment": "حركة حساب عامل", employee: "عامل", "expense-category": "فئة المصروف",
  adjustment: "تصحيح مخزون", transfer: "تحويل", product: "المنتج", party: "الطرف",
  trader: "تاجر", warehouse: "المخزن", "payment-account": "وسيلة الدفع", users: "activity.userAccount",
  settings: "الإعدادات", backup: "النسخ الاحتياطي", import: "activity.import", auth: "activity.session", session: "activity.session", "product-category": "activity.productCategory",
  "account-adjustment": "activity.accountAdjustment", "account-transfer": "activity.accountTransfer",
  owner: "owners.title", "owner-draw": "owners.drawVoucher",
  "owner-month": "activity.ownerMonth",
  "decant-sale": "فاتورة التقسيمات", "decant-purchase": "فاتورة شراء زجاج التقسيمات",
  "perfume-remainder-sale": "activity.remainderSale", "perfume-split": "pm.split", "perfume-recombine": "pm.recombine",
  "perfume-opening": "pm.opening", "perfume-lot-consume": "pm.consumption", "perfume-lot-correct": "pm.correction",
  "perfume-stock-operation": "activity.perfumeStock", "perfume-management": "activity.perfumeStock",
  "perfume-bottle": "pm.tab.bottles", "perfume-bottle-stock": "pm.bottleStock", "perfume-defaults": "activity.perfumeDefaults",
  "account-opening-balance-correction": "تصحيح رصيد البداية", "opening-stock-correction": "تصحيح رصيد البداية",
  "opening-stock-initial": "رصيد بداية", "employee-accrual": "استحقاق عامل", "legacy-party-document": "المستند",
};
const specificActions: Record<string, MessageKey> = {
  "perfume-volume.migrate": "activity.perfumeVolume",
  "import.phase.warehouses": "activity.importWarehouses", "import.phase.parties": "activity.importParties",
  "import.phase.accounts": "activity.importAccounts", "import.phase.products": "activity.importProducts",
  "import.phase.stocks": "activity.importStocks", "import.phase.sales": "activity.importSales",
  "import.phase.purchases": "activity.importPurchases", "import.phase.expenses": "activity.importExpenses",
  "import.phase.finalize": "activity.importFinalize",
  "payroll.employee-accrual.automatic": "activity.payrollAccrual", "payroll.employee.resume-repair": "activity.payrollRepair",
  "sale-cost-recovery.automatic": "activity.costRecovery", "stock-data-recovery.automatic": "activity.stockRecovery",
};
const fieldLabels: Record<string, MessageKey> = {
  number: "رقم المستند", businessDate: "invoice.accountingDate", occurredAt: "invoice.actualRecordedAt",
  total: "الإجمالي", paidTotal: "المدفوع", dueTotal: "المستحق", amount: "المبلغ",
  status: "الحالة", partyName: "الطرف", employeeName: "عامل", warehouseName: "المخزن",
  destinationWarehouseName: "إلى المخزن", paymentMethod: "وسيلة الدفع", name: "الاسم",
  phone: "الهاتف", note: "ملاحظة", title: "العنوان", lines: "المنتجات", username: "اسم المستخدم",
  stocks: "المخزون", piecePrice: "السعر", lastPurchaseCost: "سعر الشراء", quantity: "الكمية",
  unitPrice: "سعر الوحدة", lineTotal: "المجموع", description: "البيان", costAtSale: "التكلفة",
  balance: "الرصيد", openingBalance: "رصيد بداية", startDate: "تاريخ البداية",
  periodStart: "من تاريخ", periodEnd: "إلى تاريخ", currencyCode: "العملة",
  receivable: "مستحق لنا", payable: "مستحق علينا", reason: "السبب",
  cashAmount: "المبلغ", partyBalanceBefore: "الرصيد قبل الحركة", partyBalanceDelta: "تغيّر الرصيد", partyBalanceAfter: "الرصيد بعد الحركة",
  color: "activity.accountColor", dayCutoff: "settings.dayCutoff",
  remainingMl: "activity.remainingMl", initialMl: "activity.initialMl", filledMl: "activity.filledMl",
  sizeMl: "activity.bottleSize", bottleSizeMl: "activity.bottleSize", sourceProductName: "المنتج",
  perfumeLotBefore: "activity.lot", perfumeLotAfter: "activity.lot", lotId: "activity.lot",
};
const presentationMetadata = new Set(["id", "number", "sequence", "voucherSequence", "voucherPrefix", "settlementSequence", "revision", "createdAt", "updatedAt", "recordedAt", "voidedAt","recordedDay","overnightPosting"]);
const actorKey = (actor: ActivityActor) => actor.id ?? actor.type;
const trimName = (name: string) => name.trim().replace(/[<>:"/\\|?*]/g, " ");
const stableField = (value: unknown): string => JSON.stringify(value) ?? "";
const emptyField = (value: unknown) => value == null || (typeof value === "string" && value.trim() === "");
const numericFieldsWithCurrency = new Set([
  "total", "paidTotal", "dueTotal", "amount", "piecePrice", "lastPurchaseCost", "unitPrice", "lineTotal", "costAtSale",
  "balance", "openingBalance", "receivable", "payable", "cashAmount", "partyBalanceBefore", "partyBalanceDelta", "partyBalanceAfter",
]);

const displayActivityDay = (day: string) => day.split("-").reverse().join("/");

const activityTime = (row: ActivityRow) => overnightInvoice(row)?.recordedAt ?? row.recordedAt;

function actualTimestamp(recordedAt: string) {
  const time = new Date(recordedAt);
  if (!Number.isFinite(time.getTime())) return "—";
  const clock = [time.getHours(), time.getMinutes(), time.getSeconds()].map(value => String(value).padStart(2, "0")).join(":");
  return `${displayActivityDay(localShopDay(time))} ${clock}`;
}

function fetchActivity(filters: Filters, page: number, signal?: AbortSignal, through?: number, exportMode = false) {
  const query = new URLSearchParams({ scope: "changes", page: String(page), pageSize: exportMode ? "250" : "50" });
  for (const [key, value] of Object.entries(filters)) if (value.trim()) query.set(key, value.trim());
  if (exportMode) query.set("export", "1");
  if (through !== undefined) query.set("through", String(through));
  return fetch("/api/activity?" + query, { signal }).then(readApiResponse).then(value => value as unknown as ActivityResult);
}

export default function ActivityReport({ canExport, openDocument, outputDialog }: Props) {
  const { t, locale, dir, formatNumber } = useI18n();
  const [draft, setDraft] = useState<Filters>(() => ({ from: localShopDay(), to: localShopDay(), action: "", actorId: "", entityType: "", search: "" }));
  const [query, setQuery] = useState(() => ({ filters: draft, page: 1, cycle: 0, through: undefined as number | undefined }));
  const [result, setResult] = useState<ActivityResult | null>(null);
  const [choices, setChoices] = useState<{ actions: string[]; actors: ActivityActor[] }>({ actions: [], actors: [] });
  const [pending, setPending] = useState(true), [error, setError] = useState("");
  const [detail, setDetail] = useState<ActivityRow | null>(null);
  const [choosingOutput, setChoosingOutput] = useState(false), [exporting, setExporting] = useState(false);
  const [printRows, setPrintRows] = useState<ActivityRow[] | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const outputController = useRef<AbortController | null>(null);
  const title = t("activity.title");
  const dirty = JSON.stringify(draft) !== JSON.stringify(query.filters);
  const pages = Math.max(1, Math.ceil((result?.total ?? 0) / (result?.pageSize ?? 50)));
  const feedback = (problem: unknown) => translateApiError(locale, problem instanceof Error ? problem.message : t("تعذر تنفيذ العملية"));
  const actorLabel = (actor: ActivityActor) => actor.type === "system" ? t("activity.system") : actor.type === "local" ? t("دخول مباشر") : actor.name || t("activity.unrecorded");

  useEffect(() => {
    const controller = new AbortController();
    fetchActivity(query.filters, query.page, controller.signal, query.through)
      .then(value => {
        if (controller.signal.aborted) return;
        setResult(value);
        setChoices(current => ({
          actions: [...new Set([...current.actions, ...value.actions])],
          actors: [...new Map([...current.actors, ...value.actors].map(actor => [actorKey(actor), actor])).values()],
        }));
      })
      .catch(problem => { if (!controller.signal.aborted) { setResult(null); setError(problem instanceof Error ? problem.message : String(problem)); } })
      .finally(() => { if (!controller.signal.aborted) setPending(false); });
    return () => controller.abort();
  }, [query]);
  useEffect(() => () => outputController.current?.abort(), []);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (detail && dialog && !dialog.open) dialog.showModal();
  }, [detail]);

  function apply(filters: Filters, page = 1, through?: number) {
    if (filters.from && filters.to && filters.from > filters.to) { setError(t("تاريخ البداية يجب ألا يتجاوز تاريخ النهاية")); return; }
    setError(""); setPending(true); setQuery(previous => ({ filters, page, cycle: previous.cycle + 1, through }));
  }
  function change(key: keyof Filters, value: string) {
    setDraft(previous => ({ ...previous, [key]: value }));
  }
  function activityLabel(action: string, row?: ActivityRow) {
    if (action === "day-cutoff.update") return t("تعديل") + " · " + t("settings.dayCutoff");
    if (specificActions[action]) return t(specificActions[action]);
    const parts = action.split("."), group = groupLabels[parts[0]], verb = actionLabels[parts.at(-1) ?? ""];
    if (isDatedPost(action)) {
      const label = action === "sale.post" ? t("فاتورة بيع") : action === "purchase.post" ? t("فاتورة شراء")
        : group ? t(group) : t("activity.unknownAction");
      return row ? t(overnightInvoice(row) ? "changes.afterMidnight" : "changes.otherDay") + " · " + label : label;
    }
    if (group && verb) return t(verb) + " · " + t(group);
    return group ? t(group) + " · " + t("activity.unknownAction") : t("activity.unknownAction");
  }
  function overnightReason(row: ActivityRow) {
    const posted = overnightInvoice(row);
    return posted ? t(posted.mode === "automatic" ? "changes.automaticDay" : "changes.overrideDay", { time: posted.time }) : "";
  }
  function entityLabel(row: ActivityRow) {
    const label = row.documentKind ? documentKindLabel({ kind: row.documentKind as DocumentKind }) : undefined;
    return label ? t(label as MessageKey) : t(entityLabels[row.entityType]);
  }
  function visibleFieldLabel(key: string) { return fieldLabels[key] ? t(fieldLabels[key]) : key; }
  function fieldValue(key: string, value: unknown): string {
    if (emptyField(value)) return "—";
    if (key === "status" && value === "posted") return t("معتمد");
    if (key === "status" && value === "voided") return t("ملغى");
    if (typeof value === "boolean") return value ? t("activity.yes") : t("activity.no");
    if (typeof value === "number") return numericFieldsWithCurrency.has(key)
      ? formatAccountingMoney(locale, value, { maximumFractionDigits: 6 })
      : formatAccountingNumber(locale, value, { maximumFractionDigits: 6 });
    if (key === "occurredAt" && typeof value === "string") return actualTimestamp(value);
    if (key === "businessDate" && typeof value === "string") return displayActivityDay(value);
    if (Array.isArray(value)) return value.map(item => fieldValue(key, item)).join("\n");
    if (typeof value === "object" && value) {
      return Object.entries(value).filter(([name]) => !presentationMetadata.has(name) && name !== "productId")
        .map(([name, field]) => visibleFieldLabel(name) + " — " + fieldValue(name, field)).join(" · ");
    }
    return String(value);
  }
  function changes(row: ActivityRow) {
    return row.changes.flatMap((change, index) => {
      const displaySnapshot = (snapshot?: Record<string, unknown> | null): Record<string, unknown> => {
        if (!snapshot) return {};
        if (isPayrollDocumentKind(snapshot.kind)) return { ...snapshot, occurredAt: payrollOperationDates(snapshot).recordedAt };
        if (snapshot.kind === "expense" && typeof snapshot.businessDate === "string") return { ...snapshot, occurredAt: snapshot.recordedAt };
        return snapshot;
      };
      const before = displaySnapshot(change.before), after = displaySnapshot(change.after);
      const who = [after.name ?? before.name ?? after.partyName ?? before.partyName ?? after.employeeName ?? before.employeeName, t(entityLabels[change.entityType])].filter(Boolean).join(" · ");
      return Array.from(new Set([...Object.keys(before), ...Object.keys(after)]))
        .filter(key => !presentationMetadata.has(key) && !(emptyField(before[key]) && emptyField(after[key])) && stableField(before[key]) !== stableField(after[key]))
        .map(key => ({ key: index + "-" + key, label: who + " · " + visibleFieldLabel(key), before: fieldValue(key, before[key]), after: fieldValue(key, after[key]), technical: !Object.hasOwn(fieldLabels, key) }));
    });
  }
  const headlines = [t("invoice.actualRecordedAt"), t("نوع العملية"), t("المرجع"), t("activity.actor"), t("البيان")];
  function summary(row: ActivityRow) {
    const primary = activityPrimaryChange(row);
    const values = primary?.after ?? primary?.before;
    const name = row.entityType === "session" && values?.name === row.actor.name ? undefined : values?.name;
    const before = validInvoiceDay(primary?.before?.businessDate);
    const after = validInvoiceDay(primary?.after?.businessDate);
    let date: string | undefined;
    if (row.action.endsWith(".update") && before && after && before !== after) {
      date = [t("invoice.accountingDate"), t("قبل") + "  " + displayActivityDay(before),
        t("بعد") + "  " + displayActivityDay(after)].join("\n");
    } else if (isDatedPost(row.action) && after) {
      date = t("invoice.accountingDate") + " " + displayActivityDay(after);
    }
    const description = [...new Set([row.reason, values?.note, values?.title, values?.partyName, values?.employeeName, values?.ownerName, name]
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0))].join(" · ");
    return [date, overnightReason(row), description].filter(Boolean).join("\n");
  }
  function cells(row: ActivityRow) {
    return [actualTimestamp(activityTime(row)), activityLabel(row.action, row), row.entityType === "session" ? "—" : row.reference || "—", actorLabel(row.actor), summary(row) || (row.entityType === "session" ? "—" : entityLabel(row))];
  }
  async function output(choice: OutputChoice) {
    if (!result || pending || dirty || exporting || !canExport) return;
    const controller = new AbortController();
    outputController.current = controller;
    setChoosingOutput(false);
    setExporting(true); setError("");
    try {
      const rows: ActivityRow[] = [];
      let requestedPage = 1;
      const through = result.through;
      for (;;) {
        const part = await fetchActivity(query.filters, requestedPage++, controller.signal, through, true);
        rows.push(...part.rows);
        if (rows.length >= part.total || part.rows.length === 0) break;
      }
      if (controller.signal.aborted) return;
      const base = trimName(title) + "-" + localShopDay();
      if (choice === "excel") {
        const workbook = createXlsx([
          { name: title, rtl: dir === "rtl", rows: [headlines, ...rows.map(cells)] },
          { name: t("activity.details"), rtl: dir === "rtl", rows: [
            [...headlines.slice(0, 4), t("البيان"), t("قبل"), t("بعد")],
            ...rows.flatMap(row => changes(row).map(change => [actualTimestamp(activityTime(row)), activityLabel(row.action, row), row.reference || "—", actorLabel(row.actor), change.label, change.before, change.after])),
          ] },
        ]);
        const saved = await saveExcelFile(base, workbook);
        if (!saved.ok && !saved.canceled) throw new Error(saved.error || "تعذر حفظ ملف التقرير");
      } else {
        flushSync(() => setPrintRows(rows));
        if (choice === "printer") await printPreparedReport();
        else {
          const saved = await savePreparedReportPdf(base);
          if (!saved.ok && !saved.canceled) throw new Error(saved.error || "تعذر حفظ ملف التقرير");
        }
      }
    } catch (problem) {
      if (!controller.signal.aborted) setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      if (!controller.signal.aborted) { setPrintRows(null); setExporting(false); }
    }
  }
  function renderRows(rows: ActivityRow[], printable: boolean) {
    return <table className="erp-table activity-table">
      <thead><tr>{headlines.map(label => <th key={label}>{label}</th>)}{!printable && <th>{t("activity.details")}</th>}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.id} data-activity-action={!printable ? row.action : undefined}>{cells(row).map((value, index) => <td key={headlines[index]} className={index === 0 ? "activity-time-cell" : index === 2 ? "activity-reference-cell" : undefined} title={value}>{index === 0 ? <time dateTime={activityTime(row)} dir="ltr">{value}</time> : <bdi>{value}</bdi>}</td>)}
        {!printable && <td><button type="button" className="soft" onClick={() => setDetail(row)}>{t("activity.details")}</button></td>}
      </tr>)}</tbody>
    </table>;
  }
  return <section className="reports-workspace activity-workspace">
    <fieldset className="erp-fieldset"><legend>{t("بيانات البحث")}</legend>
      <form className="activity-filters" onSubmit={event => { event.preventDefault(); apply(draft); }}>
        <label>{t("من تاريخ")}<input type="date" dir="ltr" value={draft.from} onChange={event => change("from", event.target.value)} /></label>
        <label>{t("إلى تاريخ")}<input type="date" dir="ltr" value={draft.to} onChange={event => change("to", event.target.value)} /></label>
        <label>{t("نوع العملية")}<select value={draft.action} onChange={event => change("action", event.target.value)}>
          <option value="">{t("activity.allActions")}</option>
          {choices.actions.map(action => <option key={action} value={action}>{activityLabel(action)}</option>)}
        </select></label>
        <label>{t("activity.entity")}<select value={draft.entityType} onChange={event => change("entityType", event.target.value)}>
          <option value="">{t("activity.allEntities")}</option>
          {(Object.entries(entityLabels).filter(([id])=>!["import","backup","session"].includes(id)) as Array<[ActivityEntityType, MessageKey]>).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
        </select></label>
        <label>{t("activity.actor")}<select value={draft.actorId} onChange={event => change("actorId", event.target.value)}>
          <option value="">{t("activity.allActors")}</option>
          {choices.actors.map(actor => <option key={actorKey(actor)} value={actorKey(actor)}>{actorLabel(actor)}</option>)}
        </select></label>
        <label className="activity-search">{t("بحث")}<input type="search" value={draft.search} onChange={event => change("search", event.target.value)} placeholder={t("activity.searchPlaceholder")} /></label>
        <div className="activity-filter-actions">
          <button type="submit" className="primary" disabled={exporting}>{t("عرض")}</button>
          <button type="button" className="soft" disabled={exporting} onClick={() => { const all = { ...draft, from: "", to: "" }; setDraft(all); apply(all); }}>{t("عرض الكل")}</button>
          {canExport && <button type="button" className="soft" disabled={!result || dirty || pending || exporting} onClick={() => setChoosingOutput(true)}><Printer />{t("طباعة")}</button>}
        </div>
      </form>
    </fieldset>
    <fieldset className="erp-fieldset activity-results" aria-busy={pending}>
      <legend>{title}</legend>
      {error && <p className="error report-error" role="alert">{feedback(error)}</p>}
      <div className="erp-table-wrap">
        {result?.rows.length ? renderRows(result.rows, false) : <p role="status" className="activity-empty">{pending ? t("جاري إعداد التقرير…") : t("لا توجد حركات")}</p>}
      </div>
      {result && <div className="report-pagination">
        <button className="soft" type="button" disabled={pending || query.page <= 1} onClick={() => apply(query.filters, query.page - 1, result.through)}>{t("السابق")}</button>
        <span><bdi dir="ltr">{formatNumber(query.page)} / {formatNumber(pages)}</bdi> · {formatNumber(result.total)} {t("سجل")}</span>
        <button className="soft" type="button" disabled={pending || query.page >= pages} onClick={() => apply(query.filters, query.page + 1, result.through)}>{t("التالي")}</button>
      </div>}
    </fieldset>
    <small className="activity-legacy-note">{t("activity.historyNote")}</small>
    {detail && <dialog className="activity-detail modal-card" ref={dialogRef} onClose={() => setDetail(null)} aria-label={t("activity.details")}>
      <div className="activity-detail-heading">
        <div>
          <h2>{activityLabel(detail.action, detail)}</h2>
          {overnightInvoice(detail) && <p>{overnightReason(detail)}</p>}
          <p className="activity-detail-meta">
            {detail.entityType === "document" && detail.reference && detail.reference !== detail.entityId &&
              <span>{t("رقم المستند")} <bdi>{detail.reference}</bdi></span>}
            <span>{t("invoice.actualRecordedAt")} <time dateTime={activityTime(detail)} dir="ltr">{actualTimestamp(activityTime(detail))}</time></span>
            <span>{t("activity.actor")} <bdi>{actorLabel(detail.actor)}</bdi></span>
          </p>
          {detail.origin === "imported" && <p>{t("activity.imported")}</p>}
        </div>
        <button type="button" className="soft" autoFocus onClick={() => dialogRef.current?.close()}>{t("إغلاق")}</button>
      </div>
      <ActivityDetailView row={detail} />
      {detail.entityType === "document" && detail.entityId && <button type="button" className="soft" onClick={() => { dialogRef.current?.close(); openDocument(detail.entityId); }}>{t("activity.openCurrentDocument")}</button>}
    </dialog>}
    {choosingOutput && outputDialog({ title, busy: exporting, close: () => setChoosingOutput(false), onChoose: output })}
    {printRows && createPortal(<div className="report-print-portal" dir={dir}>
      <div className="print-report-title"><h2>{title}</h2><span>{query.filters.from || "—"} — {query.filters.to || "—"}</span></div>
      {renderRows(printRows, true)}
    </div>, document.body)}
  </section>;
}
