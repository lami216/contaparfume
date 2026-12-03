"use client";

import { useEffect, useState } from "react";
import { PencilLine, Plus, X } from "lucide-react";
import { useAppConfirm } from "./app-confirm";
import { readApiResponse } from "./api-response";
import { activePaymentAccounts, money, type BootstrapData } from "./domain";
import { formatOperationDateTime } from "./invoice-date-display";
import { useI18n } from "./i18n/provider";
import { translateApiError } from "./i18n/api-errors";
import type { OwnerAccountsResponse, OwnerWithdrawal } from "./owner-account-types";
import { canUseCapability } from "./transaction-ui";

type OwnerForm = { kind: "owner"; id?: string; revision?: number; name: string };
type DrawForm = { kind: "draw"; ownerId: string; document?: OwnerWithdrawal; amount: string; account: string; date: string; note: string };
type Form = OwnerForm | DrawForm;
type EditorGuard = { isEditing: () => boolean; isDirty: () => boolean; discard: () => void };
type Props = {
  data: BootstrapData;
  run: (body: Record<string, unknown>, notice: string) => Promise<string>;
  openDoc: (id: string) => void;
  sourceId: string | null;
  clearSource: () => void;
  registerEditorGuard: (guard: EditorGuard | null) => void;
};

const tone = (amount: number) => amount > 0 ? "positive" : amount < 0 ? "negative" : "";

export default function OwnersPage({ data, run, openDoc, sourceId, clearSource, registerEditorGuard }: Props) {
  const { t, locale } = useI18n();
  const confirm = useAppConfirm();
  const canManage = canUseCapability(data.principal, "owners.manage");
  const canDraw = canUseCapability(data.principal, "owners.draw");
  const [report, setReport] = useState<OwnerAccountsResponse | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [ownerId, setOwnerId] = useState("");
  const [selectedMonth, setSelectedMonth] = useState("");
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/owners", { signal: controller.signal, cache: "no-store" })
      .then(readApiResponse)
      .then(payload => {
        if (!controller.signal.aborted) setReport(payload as unknown as OwnerAccountsResponse);
      })
      .catch(error => {
        if (!controller.signal.aborted) setProblem(error instanceof Error ? error.message : "تعذر تحميل البيانات");
      });
    return () => controller.abort();
  }, [data, refresh]);

  const selectedOwner = report?.owners.find(owner => owner.id === (sourceId || ownerId)) ?? report?.owners[0];
  const month = report?.months.find(row => row.month === (selectedMonth || report.currentMonth)) ?? report?.months[0];
  const withdrawals = report?.withdrawals.filter(row => row.ownerId === selectedOwner?.id) ?? [];
  const monthRows = report?.months.filter(row => row.closed && selectedOwner && row.month >= selectedOwner.activeFromMonth).reverse() ?? [];
  const accounts = activePaymentAccounts(data.paymentAccounts);
  const originalAccount = form?.kind === "draw" && form.document
    ? data.paymentAccounts.find(account => account.id === form.document?.paymentMethod || account.code === form.document?.paymentMethod)
    : undefined;
  const availableAccounts = originalAccount && !accounts.some(account => account.id === originalAccount.id) ? [...accounts, originalAccount] : accounts;
  const displayAmount = (value: number | null) => value === null ? t("ac.unknown") : money(value);

  const dirty = form?.kind === "owner"
    ? Boolean(form.id || form.name.trim())
    : form?.kind === "draw" && Boolean(form.document || form.amount || form.account || form.note || form.date !== report?.today);
  useEffect(() => {
    registerEditorGuard({ isEditing: () => Boolean(form) || busy, isDirty: () => Boolean(dirty) || busy, discard: () => setForm(null) });
    return () => registerEditorGuard(null);
  });

  const replaceForm = async (next: Form | null) => {
    if (busy || (dirty && !await confirm({ message: t("تجاهل التغييرات غير المحفوظة؟"), confirmLabel: t("متابعة") }))) return false;
    setProblem("");
    setForm(next);
    return true;
  };
  const selectOwner = async (id: string) => {
    if (!await replaceForm(null)) return;
    clearSource();
    setOwnerId(id);
  };
  const act = async (body: Record<string, unknown>) => {
    if (busy) return;
    setProblem("");
    setBusy(true);
    try {
      const id = await run(body, t("تم حفظ العملية"));
      if (body.type === "owner.create") {
        clearSource();
        setOwnerId(id);
      }
      setForm(null);
      setRefresh(value => value + 1);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "تعذر تنفيذ العملية");
    } finally {
      setBusy(false);
    }
  };
  const saveForm = () => {
    if (!form) return;
    if (form.kind === "owner" && canManage && form.name.trim()) {
      void act(form.id
        ? { type: "owner.update", id: form.id, name: form.name, expectedRevision: form.revision }
        : { type: "owner.create", name: form.name });
    }
    if (form.kind === "draw" && canDraw && Number(form.amount) > 0 && form.account && form.date) {
      const fields = { amount: Number(form.amount), paymentMethod: form.account, occurredAt: form.date, note: form.note };
      void act(form.document
        ? { type: "owner-draw.update", documentId: form.document.id, expectedRevision: form.document.revision, ...fields }
        : { type: "owner-draw.post", ownerId: form.ownerId, ...fields });
    }
  };
  const openDraw = (document?: OwnerWithdrawal) => {
    if (!selectedOwner || !report || !canDraw) return;
    void replaceForm({ kind: "draw", ownerId: selectedOwner.id, document,
      amount: document ? String(document.total) : "", account: document?.paymentMethod ?? "",
      date: document?.businessDate ?? report.today, note: document?.note ?? "" });
  };
  const voidDraw = async (document: OwnerWithdrawal) => {
    if (!canDraw || document.status !== "posted" || !await replaceForm(null)) return;
    if (!await confirm({ message: t("owners.voidConfirm"), confirmLabel: t("إلغاء السند"), tone: "danger" })) return;
    await act({ type: "owner-draw.void", documentId: document.id, expectedRevision: document.revision, reason: t("owners.voidReason") });
  };

  return <section className="owners-workspace workspace-page">
    {problem && <div className="error" role="alert">{translateApiError(locale, problem)}</div>}
    {!report && !problem && <div className="report-loading">{t("جاري تحميل السجلات…")}</div>}
    {report && <>
      <fieldset className="erp-fieldset owners-performance">
        <legend>{t("owners.monthlyProfit")}</legend>
        <div className="owners-month-toolbar">
          <label>{t("owners.month")}<select value={month?.month ?? ""} onChange={event => setSelectedMonth(event.target.value)}>
            {report.months.map(row => <option key={row.month} value={row.month}>{row.month}</option>)}
          </select></label>
          <small>{t(month?.closed ? "owners.rule" : "owners.openMonth")}</small>
        </div>
        {month && <div className="owners-totals">
          <span>{t("owners.beforeDraws")}<b className={tone(month.profitBeforeDraws ?? 0)}>{displayAmount(month.profitBeforeDraws)}</b></span>
          <span>{t("owners.withdrawals")}<b className="negative">{money(month.drawn)}</b></span>
          <span>{t("owners.storeProfit")}<b className={tone(month.availableProfit ?? 0)}>{displayAmount(month.availableProfit)}</b></span>
        </div>}
      </fieldset>
      <div className="owners-grid">
        <fieldset className="erp-fieldset owners-list">
          <legend>{t("owners.title")}</legend>
          {canManage && <button type="button" className="soft owner-new-button" onClick={() => void replaceForm({ kind: "owner", name: "" })} disabled={busy}>
            <Plus size={16}/>{t("owners.new")}
          </button>}
          <div className="erp-table-wrap"><table className="erp-table">
            <thead><tr><th>{t("الاسم")}</th><th>{t("owners.allocated")}</th><th>{t("owners.withdrawals")}</th><th>{t("owners.balance")}</th></tr></thead>
            <tbody>{report.owners.map(owner => <tr key={owner.id} className={selectedOwner?.id === owner.id ? "selected" : ""}>
              <td className="name-cell"><button type="button" className="source-link" onClick={() => void selectOwner(owner.id)}>{owner.name}</button></td>
              <td className="num-cell">{money(owner.allocated)}</td><td className="num-cell">{money(owner.drawn)}</td><td className={`num-cell ${tone(owner.balance)}`}>{money(owner.balance)}</td>
            </tr>)}
            {!report.owners.length && <tr><td colSpan={4}>{t("owners.empty")}</td></tr>}</tbody>
          </table></div>
        </fieldset>
        <fieldset className="erp-fieldset owners-account">
          <legend>{selectedOwner?.name ?? t("owners.account")}</legend>
          {selectedOwner && <div className="owners-account-actions">
            {canManage && <button type="button" className="soft" disabled={busy} onClick={() => void replaceForm({ kind: "owner", id: selectedOwner.id, revision: selectedOwner.revision, name: selectedOwner.name })}>
              <PencilLine size={16}/>{t("owners.rename")}
            </button>}
            {canDraw && <button type="button" className="primary owner-draw-button" disabled={busy} onClick={() => openDraw()}>
              <Plus size={16}/>{t("owners.newDraw")}
            </button>}
          </div>}
          {form && <form className={`owners-form owners-${form.kind}-form`} onSubmit={event => { event.preventDefault(); saveForm(); }}>
            {form.kind === "owner" ? <label>{t("owners.name")}<input required aria-label={t("owners.name")} maxLength={120} disabled={busy}
              value={form.name} onChange={event => setForm({ ...form, name: event.target.value })}/></label>
              : <>
                <label>{t("المبلغ")}<input type="number" inputMode="decimal" required min="0.001" step="0.001" disabled={busy} value={form.amount} onChange={event => setForm({ ...form, amount: event.target.value })}/></label>
                <label>{t("وسيلة الدفع")}<select required disabled={busy} value={form.account} onChange={event => setForm({ ...form, account: event.target.value })}>
                  <option value="">{t("اختر وسيلة الدفع")}</option>
                  {availableAccounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
                  {originalAccount && form.account === originalAccount.code && form.account !== originalAccount.id && <option value={originalAccount.code}>{originalAccount.name}</option>}
                </select></label>
                <label>{t("التاريخ")}<input type="date" required max={report.today} disabled={busy} value={form.date} onChange={event => setForm({ ...form, date: event.target.value })}/></label>
                <label>{t("ملاحظة")}<input maxLength={1000} disabled={busy} value={form.note} onChange={event => setForm({ ...form, note: event.target.value })}/></label>
              </>}
            <div className="owners-form-actions"><button type="submit" className="primary" disabled={busy}>{t("حفظ")}</button>
              <button type="button" className="soft" disabled={busy} onClick={() => void replaceForm(null)}><X size={16}/>{t("إلغاء")}</button></div>
          </form>}
          {selectedOwner && <div className="erp-table-wrap"><table className="erp-table owners-shares-table">
            <thead><tr><th>{t("owners.month")}</th><th>{t("owners.share")}</th><th>{t("owners.withdrawals")}</th></tr></thead>
            <tbody>{monthRows.map(row => {
              const share = row.shares.find(value => value.ownerId === selectedOwner.id);
              return <tr key={row.month} className={row.month === month?.month ? "selected" : ""}><td dir="ltr">{row.month}</td><td className="num-cell">{!row.costKnown ? t("ac.unknown") : money(share?.allocated ?? 0)}</td><td className="num-cell">{money(share?.drawn ?? 0)}</td></tr>;
            })}{!monthRows.length && <tr><td colSpan={3}>{t("owners.noClosedMonths")}</td></tr>}</tbody>
          </table></div>}
        </fieldset>
      </div>
      {selectedOwner && <fieldset className="erp-fieldset owners-withdrawals">
        <legend>{t("owners.history")}</legend>
        <div className="erp-table-wrap"><table className="erp-table">
          <thead><tr><th>{t("المستند")}</th><th>{t("التاريخ")}</th><th>{t("وسيلة الدفع")}</th><th>{t("ملاحظة")}</th><th>{t("المبلغ")}</th><th>{t("الحالة")}</th>{canDraw && <th>{t("إجراءات")}</th>}</tr></thead>
          <tbody>{withdrawals.map(draw => <tr key={draw.id}>
            <td><button type="button" className="source-link" onClick={() => openDoc(draw.id)}>{draw.sequence ?? draw.number}</button></td>
            <td dir="ltr">{formatOperationDateTime(draw)}</td>
            <td>{data.paymentAccounts.find(account => account.id === draw.paymentMethod || account.code === draw.paymentMethod)?.name ?? "—"}</td>
            <td title={draw.note ?? undefined}>{draw.note || "—"}</td>
            <td className="num-cell">{money(draw.total)}</td><td>{t(draw.status === "posted" ? "معتمد" : "ملغى")}</td>
            {canDraw && <td>{draw.status === "posted" && <div className="owners-row-actions"><button type="button" className="soft" disabled={busy} onClick={() => openDraw(draw)}>{t("تعديل")}</button>
              <button type="button" className="danger compact-delete" disabled={busy} onClick={() => void voidDraw(draw)}>{t("إلغاء السند")}</button></div>}</td>}
          </tr>)}{!withdrawals.length && <tr><td colSpan={canDraw ? 7 : 6}>{t("owners.noWithdrawals")}</td></tr>}</tbody>
        </table></div>
      </fieldset>}
    </>}
  </section>;
}
