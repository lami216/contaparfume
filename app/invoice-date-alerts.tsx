"use client";

import { cloudHeaders } from "./invoice-editor-date";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BellRing, Check, X } from "lucide-react";
import type { DateAlerts } from "./invoice-date-alert-types";
import { useI18n } from "./i18n/provider";
import { formatInvoiceDayLabel, formatDateTime } from "./i18n/formatting";
import type { MessageKey } from "./i18n/messages";

const endpoint = "/api/invoice-date-alerts";
const kinds: Record<string,MessageKey> = {
  "decant-sale":"بيع تقسيمات مباشر", "decant-purchase":"فاتورة شراء زجاج التقسيمات",
  "perfume-remainder-sale":"activity.remainderSale",
  sale:"فاتورة بيع", purchase:"فاتورة شراء", expense:"مصروف", "party-cash":"حركة مالية",
  "party-opening":"رصيد بداية الديون", "employee-payment":"حركة حساب عامل",
  adjustment:"تصحيح مخزون", transfer:"تحويل", "account-adjustment":"activity.accountAdjustment",
  "account-transfer":"activity.accountTransfer",
};

export default function InvoiceDateAlerts({cloud}:{cloud?:{shopId:string;revision:number}}={}) {
  const { t, locale, dir, formatNumber } = useI18n();
  const [data, setData] = useState<DateAlerts>({rows:[],total:0});
  const [open, setOpen] = useState(false), [saving, setSaving] = useState(false);
  const [error, setError] = useState<"load" | "save" | null>(null);
  const dialog = useRef<HTMLDialogElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const pending = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    try {
      const response = await fetch(endpoint, {cache:"no-store", signal:controller.signal});
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        setOpen(false); setData({rows:[],total:0}); setError(null); return;
      }
      if (!response.ok) throw new Error();
      const next: DateAlerts = await response.json();
      if (controller.signal.aborted) return;
      setData(next); setError(null);
      if (!next.total) setOpen(false);
    } catch {
      if (!controller.signal.aborted) setError("load");
    }
  }, []);

  // Freeze the displayed batch during review. A concurrent change cannot be
  // silently included in a click on the previously displayed confirmation.
  useEffect(() => {
    if (open || saving) return;
    const refresh = () => { if (!document.hidden) void load(); };
    const first = window.setTimeout(refresh,0), timer = window.setInterval(refresh,30000);
    window.addEventListener("focus",refresh);
    document.addEventListener("visibilitychange",refresh);
    return () => {
      clearTimeout(first); clearInterval(timer); pending.current?.abort();
      window.removeEventListener("focus",refresh);
      document.removeEventListener("visibilitychange",refresh);
    };
  }, [open,saving,load]);
  useEffect(() => {
    if (open && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [open]);

  function close() {
    if (saving) return;
    setOpen(false);
    trigger.current?.focus();
  }
  async function acknowledge() {
    if (saving || !data.rows.length) return;
    setSaving(true); setError(null);
    try {
      const response = await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json",...cloudHeaders(cloud)},
        body:JSON.stringify({ids:data.rows.map(row=>row.id)})});
      if (!response.ok) throw new Error();
      await load();
      dialog.current?.querySelector(".date-review-list")?.scrollTo(0,0);
    } catch { setError("save"); }
    finally { setSaving(false); }
  }
  if (!data.total && !error) return null;
  const title = error === "load" ? t("dateAlerts.loadError") : t("dateAlerts.title");
  return <>
    <button ref={trigger} type="button" className="date-alert-button no-print" aria-haspopup="dialog"
      aria-label={title + " " + formatNumber(data.total)} title={title}
      onClick={()=> data.total ? setOpen(true) : void load()}>
      <BellRing aria-hidden="true" size={16}/><span>{title}</span>
      <b aria-live="polite">{data.total ? formatNumber(data.total) : "!"}</b>
    </button>
    {open && createPortal(<dialog ref={dialog} dir={dir} className="date-review no-print" aria-labelledby="date-review-title"
      onCancel={event=>{event.preventDefault();close()}}>
      <div className="date-review-heading">
        <BellRing size={21} aria-hidden="true"/><h2 id="date-review-title">{t("dateAlerts.title")}</h2>
        <button className="icon" type="button" disabled={saving} aria-label={t("إغلاق")} onClick={close}><X size={19}/></button>
      </div>
      <p>{t("dateAlerts.more",{shown:formatNumber(data.rows.length),total:formatNumber(data.total)})}</p>
      <ol className="date-review-list">
        {data.rows.map(row=><li key={row.id}>
          <div className="date-review-event">
            <strong>{t(kinds[row.operation.split(".")[0]] ?? "المستند")} <bdi>{row.reference}</bdi></strong>
            <span><bdi>{row.actor}</bdi> {t(row.before?"dateAlerts.changed":"dateAlerts.entered")}</span>
          </div>
          <dl>
            <div><dt>{t(row.before?"dateAlerts.time":"invoice.actualRecordedAt")}</dt>
              <dd><time dir="ltr" dateTime={row.recordedAt}>{formatDateTime(locale,row.recordedAt)}</time></dd></div>
            {row.before && <div><dt>{t("قبل")}</dt><dd>{formatInvoiceDayLabel(locale,row.before)}</dd></div>}
            <div><dt>{t(row.before?"بعد":"invoice.accountingDate")}</dt>
              <dd>{formatInvoiceDayLabel(locale,row.after)}</dd></div>
          </dl>
          {row.originalRecordedAt && <small>{t("dateAlerts.first")} <time dir="ltr" dateTime={row.originalRecordedAt}>{formatDateTime(locale,row.originalRecordedAt)}</time></small>}
        </li>)}
      </ol>
      {error && <p role="alert">{t(error==="save"?"dateAlerts.saveError":"dateAlerts.loadError")}</p>}
      <div className="date-review-actions">
        <button type="button" className="soft" disabled={saving} onClick={close}>{t("dateAlerts.later")}</button>
        <button type="button" className="primary" disabled={saving} onClick={()=>void acknowledge()}>
          <Check size={16} aria-hidden="true"/>{t("dateAlerts.reviewed")}
        </button>
      </div>
    </dialog>,document.body)}
  </>;
}
