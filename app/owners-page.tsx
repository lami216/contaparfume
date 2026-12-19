"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LockKeyhole, PencilLine, Plus, X } from "lucide-react";
import { useAppConfirm } from "./app-confirm";
import { useCurrentShopDay } from "./use-current-shop-day";
import { readApiResponse } from "./api-response";
import { activePaymentAccounts, money, type BootstrapData } from "./domain";
import { formatOperationDateTime } from "./invoice-date-display";
import { useI18n } from "./i18n/provider";
import { translateApiError } from "./i18n/api-errors";
import type { OwnerAccountSource, OwnerAccountsResponse, OwnerMonth, OwnerWithdrawal } from "./owner-account-types";
import { canUseCapability } from "./transaction-ui";

type OwnerForm = { kind: "owner"; id?: string; revision?: number; name: string };
type DrawForm = { kind: "draw"; ownerId: string; document?: OwnerWithdrawal; amount: string; account: string; date: string; initialDate: string; useSaveDay: boolean; note: string };
type PercentageForm = { kind: "percentages"; month: string; revision: number; values: Record<string, string> };
type CarryChoice = "" | "carry" | "reset";
type CloseForm = { kind: "close"; month: string; revision: number; choices: Record<string, CarryChoice> };
type Form = OwnerForm | DrawForm | PercentageForm | CloseForm;
type EditorGuard = { isEditing: () => boolean; isDirty: () => boolean; discard: () => void };
type Props = {
  data: BootstrapData;
  run: (body: Record<string, unknown>, notice: string) => Promise<string>;
  openDoc: (id: string) => void;
  source: OwnerAccountSource | null;
  clearSource: () => void;
  registerEditorGuard: (guard: EditorGuard | null) => void;
};

const tone = (amount: number) => amount > 0 ? "positive" : amount < 0 ? "negative" : "";

function lastDayOfMonth(month: string) {
  const date = new Date(month + "-01T00:00:00.000Z");
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  return date.toISOString().slice(0, 10);
}

function MonthCloseDialog({ month, report, form, busy, problem, setForm, close, save }: {
  month: OwnerMonth;
  report: OwnerAccountsResponse;
  form: CloseForm;
  busy: boolean;
  problem: string;
  setForm: (form: CloseForm) => void;
  close: () => void;
  save: () => void;
}) {
  const { t, locale } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);
  const shares = month.shares.filter(share => share.balance !== null && share.balance !== 0);
  const index = report.months.findIndex(row => row.month === month.month);
  const nextIsClosed = report.months[index + 1]?.closed === true;
  const ready = shares.every(share => form.choices[share.ownerId] === "reset" || form.choices[share.ownerId] === "carry" && !nextIsClosed);
  return createPortal(<dialog className="modal-card owners-close-dialog section-owners" ref={dialog}
    aria-labelledby="owners-close-heading" onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <form onSubmit={event => { event.preventDefault(); if (ready && !busy) save(); }}>
      <div className="modal-heading">
        <h3 id="owners-close-heading">{t("owners.closeMonth")} · <bdi>{month.month}</bdi></h3>
        <button className="icon" type="button" disabled={busy} onClick={close} aria-label={t("إغلاق")}><X size={18}/></button>
      </div>
      <p>{t("owners.closeInstruction")}</p>
      {nextIsClosed && shares.length > 0 && <p>{t("owners.nextMonthClosed")}</p>}
      {shares.length > 0 && <div className="erp-table-wrap"><table className="erp-table owners-carry-table">
        <thead><tr><th>{t("owners.name")}</th><th>{t("owners.monthEndBalance")}</th><th>{t("owners.nextMonthBalance")}</th></tr></thead>
        <tbody>{shares.map(share => {
          const name = report.owners.find(owner => owner.id === share.ownerId)?.name ?? "—";
          return <tr key={share.ownerId}>
            <td>{name}</td>
            <td className={`num-cell ${tone(share.balance ?? 0)}`}>{money(share.balance ?? 0)}</td>
            <td><select required className="owners-carry-choice" data-owner-id={share.ownerId}
              aria-label={t("owners.carryForOwner", { name })} disabled={busy}
              value={form.choices[share.ownerId] ?? ""}
              onChange={event => setForm({ ...form, choices: { ...form.choices, [share.ownerId]: event.target.value as CarryChoice } })}>
              <option value="">{t("owners.chooseNextMonth")}</option>
              <option value="carry" disabled={nextIsClosed}>{t((share.balance ?? 0) > 0 ? "owners.carryCredit" : "owners.carryDebit")}</option>
              <option value="reset">{t("owners.resetBalance")}</option>
            </select></td>
          </tr>;
        })}</tbody>
      </table></div>}
      {problem && <div className="error" role="alert">{translateApiError(locale, problem)}</div>}
      <div className="owners-form-actions"><button type="submit" className="primary owners-confirm-close" disabled={busy || !ready}>{t("owners.confirmClose")}</button>
        <button type="button" className="soft" onClick={close} disabled={busy}>{t("إلغاء")}</button></div>
    </form>
  </dialog>, document.body);
}

export default function OwnersPage({ data, run, openDoc, source, clearSource, registerEditorGuard }: Props) {
  const { t, locale } = useI18n();
  const today = useCurrentShopDay();
  const confirm = useAppConfirm();
  const canManage = canUseCapability(data.principal, "owners.manage");
  const canDraw = canUseCapability(data.principal, "owners.draw");
  const [loaded, setLoaded] = useState<{ report: OwnerAccountsResponse; period: string; refresh: number } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [ownerId, setOwnerId] = useState("");
  const [selectedMonth, setSelectedMonth] = useState("");
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const period = source?.month || selectedMonth || "current";
  const report = loaded?.report;
  const pending = loaded?.period !== period || loaded?.refresh !== refresh;

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/owners?month=${encodeURIComponent(period)}`, { signal: controller.signal, cache: "no-store" })
      .then(readApiResponse)
      .then(payload => {
        if (!controller.signal.aborted) setLoaded({ report: payload as unknown as OwnerAccountsResponse, period, refresh });
      })
      .catch(error => {
        if (!controller.signal.aborted) setProblem(error instanceof Error ? error.message : "تعذر تحميل البيانات");
      });
    return () => controller.abort();
  }, [data, period, refresh, today]);

  const selectedOwner = report?.owners.find(owner => owner.id === (source?.ownerId || ownerId)) ?? report?.owners[0];
  const month = report?.months.find(row => row.month === (period === "current" ? report.currentMonth : period))
    ?? report?.months.find(row => row.month === report.currentMonth);
  const selectedShare = month?.shares.find(share => share.ownerId === selectedOwner?.id);
  const withdrawals = report?.withdrawals.filter(row => row.ownerId === selectedOwner?.id && row.businessDate.slice(0, 7) === month?.month) ?? [];
  const canDistribute = Boolean(!pending && canManage && month && !month.closed && report?.owners.some(owner => owner.activeFromMonth <= month.month));
  const canCloseMonth = Boolean(!pending && canManage && month?.canClose && month.shares.every(share => share.balance !== null));
  const percentageForm = form?.kind === "percentages" ? form : null;
  const percentageTotal = percentageForm && Object.values(percentageForm.values)
    .reduce((sum, value) => sum + Math.round(Number(value) * 100), 0);
  const validPercentageTotal = percentageTotal !== null && percentageTotal >= 0 && percentageTotal <= 10000;
  const accounts = activePaymentAccounts(data.paymentAccounts);
  const originalAccount = form?.kind === "draw" && form.document
    ? data.paymentAccounts.find(account => account.id === form.document?.paymentMethod || account.code === form.document?.paymentMethod)
    : undefined;
  const availableAccounts = originalAccount && !accounts.some(account => account.id === originalAccount.id) ? [...accounts, originalAccount] : accounts;
  const displayAmount = (value: number | null) => value === null ? t("ac.unknown") : money(value);

  const dirty = form?.kind === "owner"
    ? Boolean(form.id || form.name.trim())
    : form?.kind === "draw"
      ? Boolean(form.document || form.amount || form.account || form.note || form.date !== form.initialDate)
      : Boolean(form);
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
    if (source) setSelectedMonth(source.month);
    clearSource();
    setOwnerId(id);
  };
  const selectMonth = async (period: string) => {
    if (!await replaceForm(null)) return;
    if (source) {
      setOwnerId(source.ownerId);
      clearSource();
    }
    setSelectedMonth(period);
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
        setSelectedMonth(report?.currentMonth ?? "");
      }
      if (body.type === "owner-draw.post" || body.type === "owner-draw.update") {
        if (source) {
          setOwnerId(source.ownerId);
          clearSource();
        }
        setSelectedMonth(typeof body.occurredAt === "string" ? body.occurredAt.slice(0, 7) : "");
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
      const fields = { amount: Number(form.amount), paymentMethod: form.account, ...(form.useSaveDay ? { useSaveDay: true } : { occurredAt: form.date }), note: form.note };
      void act(form.document
        ? { type: "owner-draw.update", documentId: form.document.id, expectedRevision: form.document.revision, ...fields }
        : { type: "owner-draw.post", ownerId: form.ownerId, ...fields });
    }
  };
  const openDraw = (document?: OwnerWithdrawal) => {
    if (!selectedOwner || !report || !month || month.closed || !canDraw || selectedOwner.activeFromMonth > month.month) return;
    const date = document?.businessDate ?? (month.month === report.currentMonth ? report.today : lastDayOfMonth(month.month));
    void replaceForm({ kind: "draw", ownerId: selectedOwner.id, document,
      amount: document ? String(document.total) : "", account: document?.paymentMethod ?? "",
      date, initialDate: date, useSaveDay: !document && month.month === report.currentMonth, note: document?.note ?? "" });
  };
  const voidDraw = async (document: OwnerWithdrawal) => {
    if (!canDraw || document.status !== "posted" || !await replaceForm(null)) return;
    if (!await confirm({ message: t("owners.voidConfirm"), confirmLabel: t("إلغاء السند"), tone: "danger" })) return;
    await act({ type: "owner-draw.void", documentId: document.id, expectedRevision: document.revision, reason: t("owners.voidReason") });
  };
  const editPercentages = () => {
    if (!month || !canDistribute) return;
    void replaceForm({ kind: "percentages", month: month.month, revision: month.revision,
      values: Object.fromEntries(month.shares.map(share => [share.ownerId, String(share.percent)])) });
  };
  const savePercentages = () => {
    if (!percentageForm || !validPercentageTotal || !canDistribute) return;
    void act({ type: "owner-month.update", month: percentageForm.month, expectedRevision: percentageForm.revision,
      percentages: Object.entries(percentageForm.values).map(([id, value]) => ({ ownerId: id, percent: Number(value) })) });
  };
  const beginClose = () => {
    if (!month || !canCloseMonth) return;
    void replaceForm({ kind: "close", month: month.month, revision: month.revision, choices: {} });
  };
  const saveClose = () => {
    if (form?.kind !== "close" || !month || !canCloseMonth) return;
    if (month.shares.some(share => share.balance && !form.choices[share.ownerId])) return;
    void act({ type: "owner-month.close", month: form.month, expectedRevision: form.revision,
      carry: month.shares.map(share => ({ ownerId: share.ownerId, carryForward: form.choices[share.ownerId] === "carry" })) });
  };

  return <section className="owners-workspace workspace-page">
    {problem && form?.kind !== "close" && <div className="error" role="alert">{translateApiError(locale, problem)}</div>}
    {!report && !problem && <div className="report-loading">{t("جاري تحميل السجلات…")}</div>}
    {report && <>
      <fieldset className="erp-fieldset owners-performance">
        <legend>{t("owners.monthlyProfit")}</legend>
        <div className="owners-month-toolbar">
          <label>{t("owners.month")}<select className="owners-month-select" value={month?.month ?? report.currentMonth} disabled={busy} onChange={event => void selectMonth(event.target.value)}>
            {[...report.months].reverse().map(row => <option key={row.month} value={row.month}>{row.month}</option>)}
          </select></label>
          {month && <span className={`owners-month-status ${month.closed ? "is-closed" : ""}`}>{month.closed && <LockKeyhole size={14}/>}{t(month.closed ? "owners.monthClosed" : "owners.monthOpen")}</span>}
          {month && canManage && !month.closed && <button type="button" className="soft owners-close-month"
            title={t(month.canClose && !canCloseMonth ? "owners.costBlocksClosing" : month.canClose ? "owners.closeMonth" : "owners.closeAfterEnd")}
            disabled={!canCloseMonth || busy || Boolean(percentageForm)} onClick={beginClose}><LockKeyhole size={16}/>{t("owners.closeMonth")}</button>}
        </div>
        {!pending && month?.canClose && canManage && !canCloseMonth && <small className="owners-month-hint">{t("owners.costBlocksClosing")}</small>}
        {!pending && month && <div className="owners-totals">
          <span>{t("owners.beforeDraws")}<b className={tone(month.profitBeforeDraws ?? 0)}><bdi dir="ltr">{displayAmount(month.profitBeforeDraws)}</bdi></b></span>
          <span>{t("owners.withdrawals")}<b className={month.drawn ? "negative" : ""}><bdi dir="ltr">{money(month.drawn)}</bdi></b></span>
          <span>{t("owners.storeProfit")}<b className={tone(month.availableProfit ?? 0)}><bdi dir="ltr">{displayAmount(month.availableProfit)}</bdi></b></span>
        </div>}
      </fieldset>
      {pending && !problem && <div className="report-loading" role="status">{t("جاري تحميل السجلات…")}</div>}
      {!pending && <>
      <div className="owners-grid">
        <fieldset className="erp-fieldset owners-list">
          <legend>{t("owners.title")}</legend>
          <div className="owners-list-actions">
            {canManage && <button type="button" className="soft owner-new-button" onClick={() => void replaceForm({ kind: "owner", name: "" })} disabled={busy}>
              <Plus size={16}/>{t("owners.new")}
            </button>}
            {canDistribute && !percentageForm && <button type="button" className="soft owners-edit-shares" onClick={editPercentages} disabled={busy}>
              <PencilLine size={16}/>{t("owners.editPercentages")}
            </button>}
          </div>
          <form className="owners-percentage-form" onSubmit={event => { event.preventDefault(); savePercentages(); }}>
            <div className="erp-table-wrap"><table className="erp-table owners-month-table">
              <thead><tr><th>{t("الاسم")}</th><th>{t("owners.rate")}</th><th>{t("owners.share")}</th><th>{t("owners.paid")}</th><th>{t("owners.remaining")}</th></tr></thead>
              <tbody>{report.owners.map(owner => {
                const share = month?.shares.find(row => row.ownerId === owner.id);
                const editing = percentageForm && month && owner.activeFromMonth <= month.month;
                return <tr key={owner.id} className={selectedOwner?.id === owner.id ? "selected" : ""}>
                  <td className="name-cell"><button type="button" className="source-link" onClick={() => void selectOwner(owner.id)}>{owner.name}</button></td>
                  <td className="num-cell">{editing ? <input type="number" inputMode="decimal" dir="ltr" required min={0} max={100} step={0.01}
                    className="owners-share-percent" data-owner-id={owner.id} disabled={busy}
                    aria-label={t("owners.rateForOwner", { name: owner.name })}
                    value={percentageForm.values[owner.id] ?? "0"}
                    onChange={event => setForm({ ...percentageForm, values: { ...percentageForm.values, [owner.id]: event.target.value } })}/>
                    : <bdi>{share?.percent ?? 0}%</bdi>}</td>
                  <td className="num-cell">{displayAmount(share ? share.allocated : 0)}</td>
                  <td className="num-cell">{money(share?.drawn ?? 0)}</td>
                  <td className={`num-cell ${tone(share?.balance ?? 0)}`}>{displayAmount(share ? share.balance : 0)}</td>
                </tr>;
              })}
              {!report.owners.length && <tr><td colSpan={5}>{t("owners.empty")}</td></tr>}</tbody>
            </table></div>
            {percentageForm && <div className="owners-form-actions owners-percentage-actions">
              <small className={validPercentageTotal ? "" : "negative"}>{t("owners.totalPercentage", { percent: (percentageTotal ?? 0) / 100 })}</small>
              <button type="submit" className="primary owners-save-shares" disabled={busy || !validPercentageTotal}>{t("حفظ")}</button>
              <button type="button" className="soft" disabled={busy} onClick={() => void replaceForm(null)}>{t("إلغاء")}</button>
            </div>}
          </form>
        </fieldset>
        <fieldset className="erp-fieldset owners-account">
          <legend>{selectedOwner?.name ?? t("owners.account")}</legend>
          {selectedOwner && <div className="owners-account-actions">
            {canManage && <button type="button" className="soft" disabled={busy} onClick={() => void replaceForm({ kind: "owner", id: selectedOwner.id, revision: selectedOwner.revision, name: selectedOwner.name })}>
              <PencilLine size={16}/>{t("owners.rename")}
            </button>}
            {canDraw && month && !month.closed && month.month >= selectedOwner.activeFromMonth && <button type="button" className="primary owner-draw-button" disabled={busy} onClick={() => openDraw()}>
              <Plus size={16}/>{t("owners.newDraw")}
            </button>}
          </div>}
          {(form?.kind === "owner" || form?.kind === "draw") && <form className={`owners-form owners-${form.kind}-form`} onSubmit={event => { event.preventDefault(); saveForm(); }}>
            {form.kind === "owner" ? <label>{t("owners.name")}<input required aria-label={t("owners.name")} maxLength={120} disabled={busy}
              value={form.name} onChange={event => setForm({ ...form, name: event.target.value })}/></label>
              : <>
                <label>{t("المبلغ")}<input type="number" inputMode="decimal" required min="0.001" step="0.001" disabled={busy} value={form.amount} onChange={event => setForm({ ...form, amount: event.target.value })}/></label>
                <label>{t("وسيلة الدفع")}<select required disabled={busy} value={form.account} onChange={event => setForm({ ...form, account: event.target.value })}>
                  <option value="">{t("اختر وسيلة الدفع")}</option>
                  {availableAccounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
                  {originalAccount && form.account === originalAccount.code && form.account !== originalAccount.id && <option value={originalAccount.code}>{originalAccount.name}</option>}
                </select></label>
                <label>{t("التاريخ")}<input type="date" required min={selectedOwner ? selectedOwner.activeFromMonth + "-01" : undefined} max={today} disabled={busy} value={form.useSaveDay ? today : form.date} onChange={event => setForm({ ...form, useSaveDay: false, date: event.target.value })}/></label>
                <label>{t("ملاحظة")}<input maxLength={1000} disabled={busy} value={form.note} onChange={event => setForm({ ...form, note: event.target.value })}/></label>
              </>}
            <div className="owners-form-actions"><button type="submit" className="primary" disabled={busy}>{t("حفظ")}</button>
              <button type="button" className="soft" disabled={busy} onClick={() => void replaceForm(null)}><X size={16}/>{t("إلغاء")}</button></div>
          </form>}
          {selectedShare && <dl className="owners-month-account">
            <div><dt>{t("owners.carriedIn")}</dt><dd className={tone(selectedShare.openingBalance)}>{money(selectedShare.openingBalance)}</dd></div>
            <div><dt>{t("owners.share")}</dt><dd>{displayAmount(selectedShare.allocated)}</dd></div>
            <div><dt>{t("owners.paid")}</dt><dd className={selectedShare.drawn ? "negative" : ""}>{money(selectedShare.drawn)}</dd></div>
            <div><dt>{t("owners.remaining")}</dt><dd className={tone(selectedShare.balance ?? 0)}>{displayAmount(selectedShare.balance)}</dd></div>
            {month?.closed && <div><dt>{t("owners.nextMonthBalance")}</dt><dd className={tone(selectedShare.carryAmount ?? 0)}>{money(selectedShare.carryAmount ?? 0)}</dd></div>}
          </dl>}
        </fieldset>
      </div>
      {selectedOwner && <fieldset className="erp-fieldset owners-withdrawals">
        <legend>{t("owners.history")} · <bdi>{month?.month}</bdi></legend>
        <div className="erp-table-wrap"><table className="erp-table">
          <thead><tr><th>{t("المستند")}</th><th>{t("التاريخ")}</th><th>{t("وسيلة الدفع")}</th><th>{t("ملاحظة")}</th><th>{t("المبلغ")}</th><th>{t("الحالة")}</th>{canDraw && <th>{t("إجراءات")}</th>}</tr></thead>
          <tbody>{withdrawals.map(draw => <tr key={draw.id}>
            <td><button type="button" className="source-link" onClick={() => openDoc(draw.id)}>{draw.sequence ?? draw.number}</button></td>
            <td className="owners-draw-time" dir="ltr">{formatOperationDateTime(draw)}</td>
            <td>{data.paymentAccounts.find(account => account.id === draw.paymentMethod || account.code === draw.paymentMethod)?.name ?? "—"}</td>
            <td title={draw.note ?? undefined}>{draw.note || "—"}</td>
            <td className="num-cell">{money(draw.total)}</td><td>{t(draw.status === "posted" ? "معتمد" : "ملغى")}</td>
            {canDraw && <td>{!month?.closed && draw.status === "posted" && <div className="owners-row-actions"><button type="button" className="soft" disabled={busy} onClick={() => openDraw(draw)}>{t("تعديل")}</button>
              <button type="button" className="danger compact-delete" disabled={busy} onClick={() => void voidDraw(draw)}>{t("إلغاء السند")}</button></div>}</td>}
          </tr>)}{!withdrawals.length && <tr><td colSpan={canDraw ? 7 : 6}>{t("owners.noWithdrawals")}</td></tr>}</tbody>
        </table></div>
      </fieldset>}
      {form?.kind === "close" && month?.month === form.month && <MonthCloseDialog month={month} report={report} form={form} busy={busy}
        problem={problem} setForm={setForm} close={() => { setForm(null); setProblem(""); }} save={saveClose}/>}
      </>}
    </>}
  </section>;
}
