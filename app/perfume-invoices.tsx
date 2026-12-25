"use client";
import {PaymentPanel} from "./pack-components.jsx";
import {split} from "./pack-math.mjs";
type SplitPart={method:string;amount:string|null};
function reopenParts(doc:DocumentRecord,accounts:BootstrapData["paymentAccounts"]):SplitPart[]{
  const rows=doc.tenders?.length?doc.tenders:[{method:doc.paymentMethod??"",amount:0}];
  return rows.map((part,i)=>({method:accounts.find(a=>a.id===part.method||a.code===part.method)?.id??part.method,amount:i===rows.length-1?null:String(part.amount)}));
}
import { defaultWarehouse as preferredWarehouse } from "./warehouse-selection";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject, type SetStateAction } from "react";
import ProductName from "./product-name";
import { createPortal } from "react-dom";
import { Banknote, ChevronDown, PencilLine, Plus, Search, X } from "lucide-react";
import {
  activePaymentAccounts,
  activeProducts,
  displayDocumentNumber,
  money,
  stockInWarehouse,
  supportsPartyRole,
  type BootstrapData,
  type DocumentRecord,
  type PartyType,
  type Product,
} from "./domain";
import { tr } from "./i18n/messages";
import { filterDocumentsByDate } from "./history-filters";
import { useCurrentShopDay, useShopRange } from "./use-current-shop-day";
import { invoiceHistoryDisplayDay } from "./invoice-date-display";
import { SortableTableHeader, useSortableRows } from "./table-sorting";
import { canUseCapability } from "./transaction-ui";
import { useAppConfirm } from "./app-confirm";
import type { EditorReplacementGuard } from "./editor-replacement";
import { useI18n } from "./i18n/provider";
import { translateApiError } from "./i18n/api-errors";
import DecantInvoiceProductSearch, { type DecantInvoiceSearchItem } from "./decant-invoice-product-search";
import DecantFillPicker from "./decant-fill-picker";
import { DEFAULT_PERFUME_SETTINGS, lineLiquidMl, roundMl, suggestedDecantPrice } from "./perfume-volume";


function decantAccounts(data: BootstrapData, doc: DocumentRecord | null) {
  if (!doc) return activePaymentAccounts(data.paymentAccounts);
  const retained = new Set(doc.tenders?.map(part => part.method) ?? [doc.paymentMethod]);
  return data.paymentAccounts.map(account => retained.has(account.id) || retained.has(account.code)
    ? { ...account, isActive: true, isArchived: false }
    : account);
}
function useDecantDate(key:string) {
  const [explicit,setExplicit] = useDecantSessionDraft(key, "");
  const today = useCurrentShopDay();
  // Only a deliberate choice is posted; a draft crossing the cutoff uses the save-time clock.
  return [explicit || today, setExplicit, explicit || undefined, today] as const;
}

type RunCommand = (body: Record<string, unknown>, message: string, afterSuccess?: () => void) => Promise<unknown>;
type Props = { data: BootstrapData; run: RunCommand; openDoc: (id: string) => void; requestPrint: (id: string) => void; editRequest?: string | null; clearEditRequest?: () => void; onRemainderEdit?: (id:string)=>void; registerEditorGuard?: (guard: EditorReplacementGuard | null) => void; prepareEditorReplacement?: () => Promise<boolean> };
type DraftLine = { key: string; productId: string; quantity: string; unitPrice: string; bottleProductId: string; fillMl?: string; priceIsManual?:boolean };

const lineKey = () => crypto.randomUUID();
const n = (value: string) => value.trim() === "" ? 0 : Number(value);

// The normal invoice screens preserve drafts per browser session. Use isolated
// keys here so specialized stock lines cannot appear in a normal invoice.
function useDecantSessionDraft<T>(key: string, initial: T, restore = true) {
  const storageKey = `conta:decant-${key}`;
  const [value, setValue] = useState<T>(() => {
    if (!restore || typeof window === "undefined") return initial;
    try { const stored = sessionStorage.getItem(storageKey); return stored ? JSON.parse(stored) as T : initial; }
    catch { return initial; }
  });
  // Persist in the setter rather than an effect: a successful discard immediately
  // followed by navigation/unmount must never leave the preceding invoice on disk.
  const current = useRef(value);
  const update = useCallback((action: SetStateAction<T>) => {
    const next = typeof action === "function" ? (action as (previous:T)=>T)(current.current) : action;
    current.current = next;
    try { sessionStorage.setItem(storageKey, JSON.stringify(next)); } catch {}
    setValue(next);
  }, [storageKey]);
  return [value, update] as const;
}

type DecantEditorVersion = { id: string; revision: number };
const staleDecantRevisionMessage = "تغيّرت الفاتورة منذ فتحها. أعد فتحها قبل التعديل.";
export function decantEditorIsCurrent(id: string | null, version: DecantEditorVersion | null, document: DocumentRecord | null) {
  return !id ? version === null : Boolean(document && version && document.id === id && version.id === id && version.revision === Number(document.revision ?? 0));
}
function clearDecantDraft(mode: "sale" | "purchase") {
  for (const suffix of ["editing", "editor-version", "lines", "party", "parts", "payment", "business-date"]) {
    try { sessionStorage.removeItem(`conta:decant-${mode}-${suffix}`); } catch {}
  }
}
function useDecantEditorGuard({ registerEditorGuard, prepareEditorReplacement, confirmAction, busyLock, editing, dirty, reset }: {
  registerEditorGuard: Props["registerEditorGuard"]; prepareEditorReplacement: Props["prepareEditorReplacement"];
  confirmAction: ReturnType<typeof useAppConfirm>; busyLock: RefObject<boolean>;
  editing: boolean; dirty: boolean; reset: () => void;
}) {
  const current = useRef({ editing, dirty, reset });
  useLayoutEffect(() => { current.current = { editing, dirty, reset }; });
  const discard = useCallback(() => {
    const clear = current.current.reset;
    current.current = { editing: false, dirty: false, reset: clear };
    clear();
  }, []);
  useEffect(() => {
    registerEditorGuard?.({
      isEditing: () => current.current.editing,
      isDirty: () => current.current.dirty,
      isBusy: () => busyLock.current,
      discard,
    });
    return () => registerEditorGuard?.(null);
  }, [registerEditorGuard, busyLock, discard]);
  async function replace(message: string) {
    if (busyLock.current) return false;
    if (prepareEditorReplacement) return prepareEditorReplacement();
    if (current.current.dirty && !await confirmAction({ message })) return false;
    if (busyLock.current) return false;
    if (current.current.editing) discard();
    return true;
  }
  return { discard, replace };
}

function InvoicePanel({ title, className = "", children }: { title: string; className?: string; children: ReactNode }) {
  return <fieldset className={`erp-fieldset ${className}`.trim()}><legend>{title}</legend>{children}</fieldset>;
}

function InvoiceToolbar({ number: invoiceNumber, onNew, scanner, editing = false }: { number: string; onNew: () => void; scanner?: ReactNode; editing?: boolean }) {
  return <div className="invoice-editor-toolbar">
    <div className="invoice-toolbar-main">
      <button type="button" className="invoice-new-button" onClick={onNew}>{tr("فاتورة جديدة")}</button>
      <span className="invoice-number-status">{editing ? tr("تعديل الفاتورة") : tr("رقم")} <b>{invoiceNumber}</b></span>
    </div>
    {scanner && <div className="invoice-toolbar-scanner">{scanner}</div>}
  </div>;
}

function InvoiceBarcodeScanner({ products, onPick, onError }: {
  products: Product[]; onPick: (productId: string) => void; onError: (message: string) => void;
}) {
  const [active, setActive] = useState(false);
  const buffer = useRef("");
  const lastKeyAt = useRef(0);
  useEffect(() => {
    if (!active) { buffer.current = ""; return; }
    const keydown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
      const target = event.target as HTMLElement | null;
      const editable = target?.closest("input, textarea, select, [contenteditable='true']");
      if (editable && !(target instanceof HTMLInputElement && target.dataset.barcodeScannerInput === "true")) return;
      const now = performance.now();
      if (now - lastKeyAt.current > 120) buffer.current = "";
      lastKeyAt.current = now;
      if (event.key === "Enter" || event.key === "Tab") {
        const barcode = buffer.current.trim();
        buffer.current = "";
        if (!barcode) return;
        event.preventDefault();
        const product = products.find(item => !item.isArchived && item.barcode === barcode);
        if (product) onPick(product.id); else onError(tr("لا يوجد منتج بهذا الباركود"));
      } else if (event.key.length === 1) buffer.current += event.key;
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, [active, products, onPick, onError]);
  return <button type="button" className="scanner-switch" aria-pressed={active} onClick={() => setActive(value => !value)}>
    <span className="scanner-indicator" aria-hidden="true">{active && <span className="scanner-indicator-dot"/>}</span>
    <span>{tr("قارئ الباركود")}</span>
  </button>;
}

export function PaymentModeButtons({ note, onDirect, onNote, purchase = false }: { note: boolean; onDirect: () => void; onNote: () => void; purchase?: boolean }) {
  return <div className="invoice-meta-row" aria-label={tr("نوع الفاتورة")}>
    <button type="button" className="meta-option selection-option" aria-pressed={!note} onClick={onDirect}>
      <Banknote/><span><small>{tr("طريقة التحصيل")}</small><b>{tr("دفع مباشر")}</b></span>
    </button>
    <button type="button" className="meta-option selection-option secondary" aria-pressed={note} onClick={onNote}>
      <PencilLine/><span><small>{purchase ? tr("نوع التسوية") : tr("نوع البيع")}</small><b>{tr("ملاحظة")}</b></span>
    </button>
  </div>;
}

type PartyOption = { id: string; name: string; phone?: string; partyType?: PartyType };
const invoicePartyLabel = (party: PartyOption) => party.partyType === "trader" ? `${party.name} (${tr("تاجر")})` : party.name;

function QuickInvoiceParty({ kind, run, anchor, onDone, close }: {
  kind: "customer" | "supplier"; run: RunCommand;
  anchor: RefObject<HTMLButtonElement | null>; onDone: (id: string) => void; close: () => void;
}) {
  const [name, setName] = useState(""), [phone, setPhone] = useState(""), [saving, setSaving] = useState(false);
  const rect = anchor.current?.getBoundingClientRect();
  const style: CSSProperties = rect
    ? { position: "fixed", zIndex: 1100, width: 250, top: rect.bottom + 5, left: Math.max(8, rect.right - 250) }
    : {};
  const isCustomer = kind === "customer";
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !name.trim()) return;
    setSaving(true);
    try {
      const id = await run({ type: "party.create", partyType: kind, name: name.trim(), phone: phone.trim() },
        isCustomer ? tr("تمت إضافة العميل") : tr("تمت إضافة المورد"));
      if (typeof id === "string" && id) onDone(id);
    } finally { setSaving(false); }
  };
  return createPortal(<form className="pos-quick-customer-popover" style={style} onSubmit={event => void submit(event)}
    onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); close(); anchor.current?.focus(); } }}>
    <label>{isCustomer ? tr("اسم العميل") : tr("اسم المورد *")}<input autoFocus required value={name} onChange={event => setName(event.target.value)}/></label>
    <label>{tr("رقم الهاتف")} <small>{tr("اختياري")}</small><input dir="ltr" value={phone} onChange={event => setPhone(event.target.value)}/></label>
    <div><button className="primary" disabled={saving || !name.trim()}>{tr("حفظ")}</button>
      <button className="soft" type="button" onClick={close}>{tr("إلغاء")}</button></div>
  </form>, document.body);
}

export function InvoicePartyPicker({ partyId, onChange, parties, isCustomer, note, run, canCreate }: {
  partyId: string; onChange: (value: string) => void; parties: PartyOption[];
  isCustomer: boolean; note: boolean; run: RunCommand; canCreate: boolean;
}) {
  const [quick, setQuick] = useState(false), [open, setOpen] = useState(false), [search, setSearch] = useState("");
  const buttonRef = useRef<HTMLButtonElement>(null), pickerRef = useRef<HTMLDivElement>(null),
    popoverRef = useRef<HTMLDivElement>(null);
  const [floatingStyle, setFloatingStyle] = useState<CSSProperties>({});
  const positionPopover = useCallback(() => {
    const rect = pickerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const margin = 8, below = window.innerHeight - rect.bottom - margin, above = rect.top - margin;
    const width = Math.min(Math.max(rect.width, isCustomer ? rect.width : 280), window.innerWidth - margin * 2);
    const left = Math.min(Math.max(margin, rect.right - width), window.innerWidth - width - margin);
    const desired = Math.min(265, window.innerHeight - margin * 2);
    const upwards = below < 220 && above > below;
    setFloatingStyle({
      position: "fixed", zIndex: 1000, width, maxWidth: width, left, right: "auto",
      top: upwards ? Math.max(margin, rect.top - Math.min(desired, above) - 5) : rect.bottom + 5,
      maxHeight: upwards ? above : below,
    });
  }, [isCustomer]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!pickerRef.current?.contains(target) && !popoverRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);
  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(positionPopover);
    window.addEventListener("resize", positionPopover);
    window.addEventListener("scroll", positionPopover, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", positionPopover);
      window.removeEventListener("scroll", positionPopover, true);
    };
  }, [open, positionPopover]);
  const selected = parties.find(party => party.id === partyId);
  const display = selected ? invoicePartyLabel(selected) : (note ? (isCustomer ? tr("اختر العميل") : tr("اختر المورد")) :
    (isCustomer ? tr("بيع تقسيمات مباشر") : tr("شراء زجاج مباشر")));
  const visible = parties.filter(party => (party.name + " " + (party.phone ?? "")).toLocaleLowerCase().includes(search.toLocaleLowerCase()));
  return <>
    <div className={isCustomer ? "pos-customer-compact" : "purchase-supplier"}><div ref={pickerRef} className={`combobox ${isCustomer ? "combobox-pos-customer " : ""}decant-party-picker`}>
      <button type="button" className="combobox-trigger" aria-haspopup="listbox" aria-expanded={open} aria-label={isCustomer ? tr("العميل") : tr("المورد")}
        onClick={() => { if (!open) positionPopover(); setOpen(value => !value); }}><span>{display}</span><ChevronDown/></button>
      {open && createPortal(<div ref={popoverRef} style={floatingStyle} className={`combobox-popover combobox-popover-floating ${isCustomer ? "combobox-popover-pos-customer " : ""}decant-party-options`}><label className="search"><Search/><input autoFocus type="search" aria-label={tr("بحث بالاسم أو الهاتف")} placeholder={tr("بحث بالاسم أو الهاتف")}
          value={search} onChange={event => setSearch(event.target.value)}
          onKeyDown={event => { if (event.key === "Escape") setOpen(false); }}/></label>
        <div className="combobox-results" role="listbox">{!note && <button type="button" onPointerDown={event => { event.preventDefault(); onChange(""); setOpen(false); setSearch(""); }}>
          {isCustomer ? tr("بيع تقسيمات مباشر") : tr("شراء زجاج مباشر")}</button>}
        {visible.map(party => <button type="button" key={party.id} onPointerDown={event => { event.preventDefault(); onChange(party.id); setOpen(false); setSearch(""); }}>
          {invoicePartyLabel(party)}{party.phone ? <small dir="ltr">{party.phone}</small> : null}</button>)}
        {!visible.length && <div className="combobox-empty">{tr("لا توجد نتائج")}</div>}
        </div></div>, document.body)}
    </div></div>
    {canCreate && <button ref={buttonRef} type="button" className="pos-quick-customer-button"
      aria-label={isCustomer ? tr("إضافة العميل") : tr("إضافة المورد")}
      title={isCustomer ? tr("إضافة العميل") : tr("إضافة المورد")}
      onClick={() => { setOpen(false); setQuick(value => !value); }}><Plus/></button>}
    {quick && canCreate && <QuickInvoiceParty kind={isCustomer ? "customer" : "supplier"} run={run} anchor={buttonRef}
      close={() => setQuick(false)} onDone={id => { onChange(id); setQuick(false); }}/>}
  </>;
}

function InvoiceHistory({ title, emptyLabel, documents, openDoc, onEdit, canManage, kind }: {
  title: string; emptyLabel: string; documents: DocumentRecord[];
  openDoc: (id: string) => void; onEdit: (document: DocumentRecord) => void; canManage: boolean;
  kind: "sale" | "purchase";
}) {
  const today = useCurrentShopDay(), [from, setFrom, to, setTo] = useShopRange(today),
    [allTime, setAllTime] = useState(false);
  const visible = filterDocumentsByDate(documents.filter(document => document.status === "posted"), from, to, allTime);
  const statusParty = (document: DocumentRecord) => {
    const isNote = document.paymentMethod === "note" || Number(document.dueTotal ?? 0) > 0;
    const party = document.partyName?.trim() || (kind === "sale" ? tr("بيع تقسيمات مباشر") : tr("شراء زجاج مباشر"));
    const outstanding = Number(document.dueTotal ?? 0);
    return party + " · " + (isNote ? ((outstanding > 0 && outstanding < document.total ? money(outstanding) + " " : "") + tr("ملاحظة / دين")) : tr("مدفوعة"));
  };
  const columns = useMemo(() => [
    { key: "number", type: "number" as const, get: (document: DocumentRecord) => document.sequence ?? document.number },
    { key: "party", type: "text" as const, get: (document: DocumentRecord) => statusParty(document) },
    { key: "total", type: "money" as const, get: (document: DocumentRecord) => document.total },
  ], [kind]);
  const { sort, sortedRows, toggle } = useSortableRows(visible, columns);
  return <InvoicePanel title={title} className="quick-invoices">
    <div className="quick-invoice-head"><div className="compact-date-range">
      <label><span>{tr("من")}</span><input aria-label={tr("من")} type="date" dir="ltr" value={from} onChange={event => { setFrom(event.target.value); setAllTime(false); }}/></label>
      <label><span>{tr("إلى")}</span><input aria-label={tr("إلى")} type="date" dir="ltr" value={to} onChange={event => { setTo(event.target.value); setAllTime(false); }}/></label>
      <button type="button" className={allTime ? "soft active" : "soft"} aria-pressed={allTime} onClick={() => setAllTime(true)}>{tr("عرض الكل")}</button>
    </div></div>
    <div className="erp-table-wrap quick-invoice-list">
      <table className="erp-table" style={{ width: "100%", minWidth: 0, tableLayout: "fixed" }}>
        <colgroup><col style={{ width: canManage ? "24%" : "30%" }}/><col style={canManage ? undefined : { width: "44%" }}/><col style={{ width: "26%" }}/>{canManage && <col style={{ width: 44 }}/>}</colgroup>
        <thead><tr><SortableTableHeader column="number" label={tr("رقم الفاتورة")} sort={sort} toggle={toggle}/>
          <SortableTableHeader column="party" label={tr("الحالة / العميل")} sort={sort} toggle={toggle}/>
          <SortableTableHeader column="total" label={tr("المبلغ")} sort={sort} toggle={toggle}/>{canManage && <th style={{ padding: "1px", textAlign: "center" }}>{tr("تعديل")}</th>}</tr></thead>
        <tbody>{sortedRows.map(document => <tr key={document.id} onClick={() => openDoc(document.id)}>
          <td dir="ltr">{displayDocumentNumber(document)}</td>
          <td>{statusParty(document)}{document.perfumeSaleMode==="remainder"&&<small>{tr("بيع المتبقي")}</small>}</td>
          <td className="num-cell"><span className="financial-amount money-neutral">{money(document.total)}</span></td>
          {canManage && <td style={{ padding: "1px", textAlign: "center", height: 32, overflow: "visible" }}><button type="button" className="soft" title={tr("تعديل الفاتورة")} aria-label={tr("تعديل الفاتورة")} style={{ display: "flex", margin: "0 auto", width: 34, height: 26, minWidth: 0, maxWidth: "100%", minHeight: 26, padding: 0, lineHeight: 1, boxSizing: "border-box", borderRadius: 5 }} onClick={event=>{event.stopPropagation();onEdit(document);}}><PencilLine aria-hidden="true" size={16}/></button></td>}
        </tr>)}{!sortedRows.length && <tr><td colSpan={canManage ? 4 : 3}>{allTime ? emptyLabel : tr("لا توجد فواتير في هذه الفترة")}</td></tr>}</tbody>
      </table>
    </div>
  </InvoicePanel>;
}

export function DecantSaleInvoice({ data, run, openDoc, requestPrint, editRequest, clearEditRequest, onRemainderEdit, registerEditorGuard, prepareEditorReplacement }: Props) {
  const confirmAction = useAppConfirm();
  const { locale } = useI18n();
  const defaults=data.perfumeDefaults??DEFAULT_PERFUME_SETTINGS;
  const defaultWarehouse = preferredWarehouse(data.warehouses) ?? null;
  const [editingDocumentId, setEditingDocumentId] = useDecantSessionDraft<string | null>("sale-editing", null);
  // A remount may recover the draft for review, never authorization to update it.
  const [editorVersion, setEditorVersion] = useDecantSessionDraft<DecantEditorVersion | null>("sale-editor-version", null, false);
  const editingDocument = editingDocumentId ? data.documents.find(document => document.id === editingDocumentId && document.kind === "decant-sale" && document.perfumeSaleMode!=="remainder" && document.status === "posted") ?? null : null;
  const editorStale = !decantEditorIsCurrent(editingDocumentId, editorVersion, editingDocument);
  const warehouseId = editingDocument?.warehouseId ?? defaultWarehouse?.id ?? "";
  const accounts = decantAccounts(data, editingDocument);
  const customers = data.parties.filter(party => supportsPartyRole(party, "customer") && (!party.isArchived||party.id===editingDocument?.partyId));
  const decants = data.products.filter(product => product.perfumeForm === "decant"&&(!product.isArchived||editingDocument?.lines.some(line=>line.productId===product.id)));
  const bottles = data.products.filter(product => product.perfumeForm === "bottle"&&(!product.isArchived||editingDocument?.lines.some(line=>line.productId===product.id||line.bottleProductId===product.id)));
  const saleProducts = [...decants,...bottles];
  const recent = useMemo(() => data.documents.filter(document => document.kind === "decant-sale"), [data.documents]);
  const [parts,setParts] = useDecantSessionDraft<SplitPart[]>("sale-parts", [{method:"",amount:null}]);
  const [partyId, setPartyId] = useDecantSessionDraft("sale-party", "");
  const [lines, setLines] = useDecantSessionDraft<DraftLine[]>("sale-lines", []);
  const [businessDate, setBusinessDate, chosenDay, today] = useDecantDate("sale-business-date");
  const [busy, setBusy] = useState(false);
  const busyLock = useRef(false), [baseline, setBaseline] = useState("");
  const [localError, setLocalError] = useState("");
  const [printAfterSave, setPrintAfterSave] = useState(false);
  const total = lines.reduce((sum, line) => sum + n(line.quantity) * n(priceTextForLine(line)), 0);
  const result=split(total,parts,accounts);
  const paymentMethod=result.needsParty?"note":parts[0].method;
  const restoredStock = (productId: string) => (editingDocument?.lines ?? []).reduce((total, line) => {
    const product=data.products.find(item=>item.id===productId);
    const liquid=product?.perfumeStockUnit==="ml"?lineLiquidMl(line,product):line.quantity;
    return total+(line.productId===productId?liquid:0)+(line.bottleProductId===productId?Number(line.bottleQuantity??line.quantity):0);
  },0);
  const pickerItems: DecantInvoiceSearchItem[] = saleProducts.filter(product=>!product.isArchived).map(product => ({
    id: product.id,
    name: product.name,
    sku: product.sku ?? "",
    barcode: product.barcode ?? "",
    categoryId: product.categoryId,
    price: product.piecePrice ?? 0,
    available: stockInWarehouse(product, warehouseId) + restoredStock(product.id),
    disabled: stockInWarehouse(product, warehouseId) + restoredStock(product.id) <= 0,
  }));

  const draftSnapshot = JSON.stringify({ lines, partyId, parts, businessDate: chosenDay ?? "" });
  const newDraftDirty = lines.length > 0 || Boolean(partyId || chosenDay) || parts.length !== 1 || Boolean(parts[0]?.method || parts[0]?.amount);
  const dirty = editingDocumentId ? draftSnapshot !== baseline : newDraftDirty || editorVersion !== null;
  const reset = () => { setLines([]); setPartyId(""); setParts([{method:"",amount:null}]); setBusinessDate(""); setEditingDocumentId(null); setEditorVersion(null); setLocalError(""); setBaseline(""); clearDecantDraft("sale"); };
  const { discard, replace } = useDecantEditorGuard({ registerEditorGuard, prepareEditorReplacement, confirmAction, busyLock, editing: Boolean(editingDocumentId) || dirty, dirty, reset });
  const newInvoice = async () => { if (await replace(tr("لديك تغييرات غير محفوظة. هل تريد بدء فاتورة جديدة؟"))) discard(); };
  const loadDocument = async (document: DocumentRecord) => {
    if (!canUseCapability(data.principal, "perfume.divisions.manage") || document.status !== "posted" || document.kind !== "decant-sale") { openDoc(document.id); return; }
    // The hub guards the mode replacement into the remainder editor itself.
    if(document.perfumeSaleMode==="remainder"){if(onRemainderEdit)onRemainderEdit(document.id);else openDoc(document.id);return;}
    if (!await replace(tr("لديك تغييرات غير محفوظة. هل تريد تجاهلها وفتح الفاتورة الأخرى؟"))) return;
    const loadedDate = invoiceHistoryDisplayDay(document), loadedParty = document.partyId ?? "", loadedParts = reopenParts(document,data.paymentAccounts);
    const loadedLines: DraftLine[] = document.lines.map(line => ({
      key: line.id || lineKey(), productId: line.productId ?? "", quantity: String(line.quantity),
      unitPrice: String(line.unitPrice), bottleProductId: line.bottleProductId ?? "", fillMl:String(line.fillMl??data.products.find(p=>p.id===line.productId)?.legacyDecantUnitMl??defaults.fillMl),priceIsManual:true,
    }));
    setEditingDocumentId(document.id); setEditorVersion({id:document.id, revision:Number(document.revision??0)});
    setBusinessDate(loadedDate); setPartyId(loadedParty); setParts(loadedParts); setLines(loadedLines);
    setBaseline(JSON.stringify({lines:loadedLines, partyId:loadedParty, parts:loadedParts, businessDate:loadedDate}));
    setLocalError("");
  };
  const add = (productId: string) => {
    const product = saleProducts.find(item => item.id === productId);
    if (!product||product.isArchived) return;
    if(product.perfumeForm==="decant"&&product.perfumeStockUnit!=="ml"){setLocalError(tr("هيئ الدفعة بالمل من تسوية المخزون"));return;}
    const bottle=(defaults.bottleProductId?bottles.find(p=>!p.isArchived&&p.id===defaults.bottleProductId&&Number(p.decantSizeMl)>0):undefined)??bottles.find(p=>!p.isArchived&&Number(p.decantSizeMl)>0&&stockInWarehouse(p,warehouseId)>0);
    const fillMl=product.perfumeForm==="decant"&&bottle?String(bottle.decantSizeMl):undefined;
    const bottleProductId=product.perfumeForm==="decant"?bottle?.id??"":"";
    setLines(current=>{
      const existing=current.find(line=>line.productId===product.id&&line.bottleProductId===bottleProductId);
      return existing?current.map(line=>line.key===existing.key?{...line,quantity:String(n(line.quantity)+1)}:line):[...current,{key:lineKey(),productId:product.id,quantity:"1",unitPrice:String(fillMl?suggestedDecantPrice(product,Number(fillMl)):product.piecePrice??0),bottleProductId,fillMl,priceIsManual:false}];
    });
    
    setLocalError("");
  };
  useEffect(() => {
    if (!editRequest) return;
    const document = data.documents.find(item => item.id === editRequest && item.status === "posted");
    if (document?.kind !== "decant-sale") return;
    const timer = window.setTimeout(() => { void loadDocument(document).finally(() => clearEditRequest?.()); }, 0);
    return () => window.clearTimeout(timer);
    // Explicit edit request is consumed once; later draft updates are independent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editRequest]);
  function fillForLine(line:DraftLine){
    const prior=editingDocument?.lines.find(saved=>saved.id===line.key&&saved.productId===line.productId&&saved.quantity===n(line.quantity)&&String(saved.bottleProductId??"")===line.bottleProductId);
    if(prior){const product=data.products.find(p=>p.id===line.productId);return Number(prior.fillMl??(product?lineLiquidMl(prior,product)/prior.quantity:0));}
    return Number(bottles.find(bottle=>bottle.id===line.bottleProductId)?.decantSizeMl??0);
  }
  function priceTextForLine(line:DraftLine){
    const product=saleProducts.find(p=>p.id===line.productId);if(product?.perfumeForm!=="decant")return line.unitPrice;
    const historical=editingDocument?.lines.some(saved=>saved.id===line.key&&saved.productId===line.productId&&saved.quantity===n(line.quantity)&&String(saved.bottleProductId??"")===line.bottleProductId);
    const recordedFill=Number(line.fillMl)||fillForLine(line),manual=line.priceIsManual??n(line.unitPrice)!==suggestedDecantPrice(product,recordedFill);
    return historical||manual||fillForLine(line)<=0?line.unitPrice:String(suggestedDecantPrice(product,fillForLine(line)));
  }
  const patch = (key: string, value: Partial<DraftLine>) => setLines(current => current.map(line => {
    if(line.key!==key)return line;const next={...line,...value},product=saleProducts.find(p=>p.id===line.productId);
    if(product?.perfumeForm!=="decant"||(!Object.hasOwn(value,"quantity")&&!Object.hasOwn(value,"bottleProductId")))return next;
    const oldFill=fillForLine(line),nextFill=fillForLine(next),manual=line.priceIsManual??n(line.unitPrice)!==suggestedDecantPrice(product,Number(line.fillMl)||oldFill);
    return {...next,fillMl:String(nextFill),priceIsManual:manual,...(!manual&&nextFill>0?{unitPrice:String(suggestedDecantPrice(product,nextFill))}:{})};
  }));
  const remove = (key: string) => setLines(current => current.filter(line => line.key !== key));
  const patchFill=(line:DraftLine,value:{bottleProductId:string})=>patch(line.key,value);

  const submit = async () => {
    if (busyLock.current || !canUseCapability(data.principal, "perfume.divisions.manage")) return;
    if (!decantEditorIsCurrent(editingDocumentId, editorVersion, editingDocument)) { setLocalError(translateApiError(locale, staleDecantRevisionMessage)); return; }
    setLocalError("");
    if (!(editingDocument ? data.warehouses.find(warehouse => warehouse.id === editingDocument.warehouseId) : defaultWarehouse)) { setLocalError("مخزن الفاتورة غير موجود."); return; }
    if (!lines.length) { setLocalError(tr("أضف منتجًا")); return; }
    if (paymentMethod === "note" && !partyId) { setLocalError(tr("اختر عميلاً عند البيع الآجل")); return; }
    if (result.reason || !paymentMethod) { setLocalError(tr("اختر وسيلة الدفع")); return; }
    for (const line of lines) {
      const product = saleProducts.find(item => item.id === line.productId);
      if (!product || !Number.isInteger(n(line.quantity)) || n(line.quantity) <= 0 || n(priceTextForLine(line)) <= 0) { setLocalError(tr("راجع الكمية والسعر في الفاتورة")); return; }
      if (product.perfumeForm === "decant" && !line.bottleProductId) { setLocalError(tr("اختر زجاجة لكل عطر تقسيمات")); return; }
      const requested=lines.filter(item=>item.productId===product.id).reduce((sum,item)=>sum+n(item.quantity)*(product.perfumeStockUnit==="ml"?fillForLine(item):1),0);
      if (stockInWarehouse(product, warehouseId) + restoredStock(product.id) < roundMl(requested)) { setLocalError(tr("الكمية المطلوبة أكبر من المتوفر")); return; }
      if (product.perfumeForm === "decant") {
        const bottle = bottles.find(item => item.id === line.bottleProductId);
        const fill=fillForLine(line);
        if(!Number.isFinite(fill)||fill<=0||!bottle){setLocalError(tr("راجع حجم التعبئة وسعة العبوة"));return;}
        const needed=lines.reduce((sum,item)=>sum+(item.bottleProductId===bottle.id||item.productId===bottle.id?n(item.quantity):0),0);
        if (stockInWarehouse(bottle, warehouseId) + restoredStock(bottle.id) < needed) { setLocalError(tr("مخزون زجاج التقسيمات غير كافٍ")); return; }
      }
    }
    const unchanged = editingDocument && businessDate === invoiceHistoryDisplayDay(editingDocument);
    busyLock.current = true; setBusy(true);
    try {
      if (!unchanged && businessDate !== today && !await confirmAction({tone:"warning", title:tr("invoice.accountingDate"), message:tr("changes.confirmDate", {day:businessDate, today})})) return;
      const savedId = await run({
        type: editingDocumentId ? "decant-sale.update" : "decant-sale.post",
        ...(editingDocumentId ? { documentId: editingDocumentId, expectedRevision: editorVersion!.revision } : {}),
        businessDate: unchanged ? undefined : chosenDay,
        paymentMethod,
        partyId: partyId || null,
        tenders: result.allocations, cashAmount:result.paid,
        lines: lines.map(line => ({ productId: line.productId, quantity: n(line.quantity), unitPrice: n(priceTextForLine(line)), bottleProductId: line.bottleProductId || null, fillMl: saleProducts.find(p=>p.id===line.productId)?.perfumeForm==="decant"?fillForLine(line):undefined })),
      }, tr("تم اعتماد فاتورة التقسيمات"));
      if (!savedId) return;
      discard();
      if (printAfterSave && typeof savedId === "string" && savedId) requestPrint(savedId);
    } finally { busyLock.current = false; setBusy(false); }
  };
  const voidInvoice = async (document: DocumentRecord) => {
    if (busyLock.current || !canUseCapability(data.principal, "perfume.divisions.manage")) return;
    const currentTarget = data.documents.find(item=>item.id===document.id && item.kind==="decant-sale" && item.perfumeSaleMode!=="remainder" && item.status==="posted");
    const expectedRevision = Number(document.revision ?? 0);
    if (document.kind!=="decant-sale" || document.perfumeSaleMode==="remainder" || document.status!=="posted" || !currentTarget || !Number.isSafeInteger(expectedRevision) || expectedRevision<0 || Number(currentTarget.revision??0)!==expectedRevision || (editingDocumentId===document.id && !decantEditorIsCurrent(editingDocumentId,editorVersion,editingDocument))) { setLocalError(translateApiError(locale, staleDecantRevisionMessage)); return; }
    busyLock.current = true; setBusy(true);
    try {
      if (!await confirmAction({message:tr("إلغاء الفاتورة") + " " + displayDocumentNumber(document) + "؟",confirmLabel:tr("إلغاء الفاتورة"),tone:"danger"})) return;
      await run({ type: "decant-sale.void", documentId: document.id, expectedRevision }, tr("تم إلغاء فاتورة التقسيمات")); if (editingDocumentId === document.id) discard();
    } finally { busyLock.current = false; setBusy(false); }
  };

  return <section className="transaction-page decant-transaction-page">
    {(localError || editorStale) && <div className="toast stock-toast decant-invoice-error">{localError || translateApiError(locale, staleDecantRevisionMessage)}</div>}
    <div className="transaction-workspace pos-workspace decant-sale-workspace">
      <div className="workspace-discovery">
        <InvoicePanel title={tr("بحث المنتجات")} className="search-panel">
          <DecantInvoiceProductSearch items={pickerItems} categories={data.categories} mode="sale" onPick={add}/>
        </InvoicePanel>
        <InvoiceHistory kind="sale" title={tr("سجل الفواتير")} emptyLabel={tr("لا توجد فواتير تقسيمات حتى الآن")} documents={recent} openDoc={openDoc} onEdit={document => void loadDocument(document)} canManage={canUseCapability(data.principal, "perfume.divisions.manage")}/>
      </div>

      <InvoicePanel title={tr("الفاتورة")} className="invoice-card workspace-invoice">
        <InvoiceToolbar number={editingDocumentId ? (editingDocument ? displayDocumentNumber(editingDocument) : "—") : String(data.nextDocumentSequences.decantSale)} editing={Boolean(editingDocumentId)} onNew={newInvoice} scanner={<InvoiceBarcodeScanner products={saleProducts} onPick={add} onError={setLocalError}/>}/>
        <div className={lines.length ? "invoice-preview has-items" : "invoice-preview"}>
          <div className="erp-table-wrap invoice-preview-list">
            <table className="erp-table invoice-table" aria-label={tr("فاتورة التقسيمات")}>
              <colgroup><col style={{width:"30%"}}/><col style={{width:"16%"}}/><col style={{width:"10%"}}/><col style={{width:"16%"}}/><col style={{width:"20%"}}/><col style={{width:"8%"}}/></colgroup>
              <thead><tr><th>{tr("الاسم")}</th><th>{tr("الزجاجة")}</th><th>{tr("العدد")}</th><th>{tr("السعر")}</th><th>{tr("المجموع")}</th><th>{tr("حذف")}</th></tr></thead>
              <tbody>{lines.length === 0 ? <tr className="invoice-empty-row"><td colSpan={6}>{tr("الفاتورة فارغة")}</td></tr> : lines.map(line => {
                const product = saleProducts.find(item => item.id === line.productId);
                const isDecant = product?.perfumeForm === "decant";
                return <tr key={line.key}>
                  <td className="name-cell decant-compact-name" title={product?.name}><ProductName name={product?.name??tr("المنتج غير متاح؛ احذف السطر وأعد اختياره")}/></td>
                  <td>{isDecant?<DecantFillPicker fillMl={String(fillForLine(line)||"")} bottleProductId={line.bottleProductId} bottles={bottles.map(bottle=>({...bottle,stocks:{...bottle.stocks,[warehouseId]:stockInWarehouse(bottle,warehouseId)+restoredStock(bottle.id)}}))} warehouseId={warehouseId} count={n(line.quantity)} onChange={value=>patchFill(line,value)}/>:"—"}</td>
                  <td className="num-cell"><input className="num" dir="ltr" type="number" min="1" step="1" value={line.quantity} onChange={event => patch(line.key, { quantity: event.target.value })}/></td>
                  <td className="num-cell"><input className="num" dir="ltr" type="number" min="0" value={priceTextForLine(line)} onChange={event => patch(line.key, { unitPrice: event.target.value, priceIsManual:true })}/></td>
                  <td className="num-cell"><span className="financial-amount money-neutral">{money(n(line.quantity) * n(priceTextForLine(line)))}</span></td>
                  <td className="action-cell"><button type="button" className="row-delete" aria-label={tr("حذف")} onClick={() => remove(line.key)}><X/></button></td>
                </tr>;
              })}</tbody>
            </table>
          </div>
        </div>
      </InvoicePanel>


      <InvoicePanel title={tr("الدفع")} className="workspace-checkout">
        <div className="checkout-layout">
          <div className="checkout-body">
            <PaymentPanel draft={parts} setDraft={setParts} accounts={accounts} hasLines={!!lines.length} result={result} selectRef={null}
              partyId={partyId} partyLabel={tr("العميل")} partyField={<InvoicePartyPicker partyId={partyId} onChange={setPartyId} parties={customers} isCustomer={true} note={paymentMethod === "note"} run={run} canCreate={canUseCapability(data.principal, "customers.create")}/>}/>
            <label className="invoice-accounting-date"><span>{tr("invoice.accountingDate")}</span><input type="date" dir="ltr" value={businessDate} onChange={event=>setBusinessDate(event.target.value)} required/></label>
            <div className="checkout-invoice-actions">
              <button type="button" className="print-toggle" aria-pressed={printAfterSave} onClick={() => setPrintAfterSave(value => !value)}><span>{printAfterSave && <i/>}</span>{tr("طباعة")}</button>
              <button type="button" className="invoice-void" disabled={busy || (!lines.length && !editingDocumentId)} onClick={() => { void (async () => { if (editingDocumentId) { if(editingDocument) await voidInvoice(editingDocument); else setLocalError(translateApiError(locale,staleDecantRevisionMessage)); return; } if (await confirmAction({message:tr("هل تريد حذف مسودة الفاتورة؟"),confirmLabel:tr("حذف المسودة"),tone:"danger"})) discard(); })(); }}>{editingDocumentId ? tr("حذف الفاتورة") : tr("حذف المسودة")}</button>
            </div>
            
          </div>
          <div className="checkout-footer">
            <div className="total invoice-total"><span>{tr("الإجمالي")}</span><strong>{money(total)}</strong></div>
            <button className="primary wide" type="button" disabled={busy || !canUseCapability(data.principal, "perfume.divisions.manage") || (!defaultWarehouse && !editingDocument) || !businessDate || !lines.length || !!result.reason || (paymentMethod === "note" ? !partyId : !paymentMethod)} onClick={() => void submit()}>{busy ? tr("جاري الحفظ…") : editingDocumentId ? tr("حفظ التعديلات") : tr("إتمام البيع")}</button>
          </div>
        </div>
      </InvoicePanel>
    </div>
  </section>;
}

export function DecantBottlePurchaseInvoice({ data, run, openDoc, requestPrint, editRequest, clearEditRequest, registerEditorGuard, prepareEditorReplacement }: Props) {
  const confirmAction = useAppConfirm();
  const { locale } = useI18n();
  const defaultWarehouse = preferredWarehouse(data.warehouses) ?? null;
  const bottles = useMemo(() => activeProducts(data.products).filter(product => product.perfumeForm === "bottle"), [data.products]);
  const recent = useMemo(() => data.documents.filter(document => document.kind === "decant-purchase"), [data.documents]);
  const [editingDocumentId, setEditingDocumentId] = useDecantSessionDraft<string | null>("purchase-editing", null);
  const [editorVersion, setEditorVersion] = useDecantSessionDraft<DecantEditorVersion | null>("purchase-editor-version", null, false);
  const editingDocument = editingDocumentId ? data.documents.find(document => document.id === editingDocumentId && document.kind === "decant-purchase" && document.status === "posted") ?? null : null;
  const editorStale = !decantEditorIsCurrent(editingDocumentId, editorVersion, editingDocument);
  const accounts = decantAccounts(data, editingDocument);
  const suppliers = data.parties.filter(party => supportsPartyRole(party, "supplier") && (!party.isArchived || party.id===editingDocument?.partyId));
  const [parts,setParts] = useDecantSessionDraft<SplitPart[]>("purchase-parts", [{method:"",amount:null}]);
  const [partyId, setPartyId] = useDecantSessionDraft("purchase-party", "");
  const [lines, setLines] = useDecantSessionDraft<DraftLine[]>("purchase-lines", []);
  const [businessDate, setBusinessDate, chosenDay, today] = useDecantDate("purchase-business-date");
  const [busy, setBusy] = useState(false);
  const busyLock = useRef(false), [baseline, setBaseline] = useState("");
  const [localError, setLocalError] = useState("");
  const [printAfterSave, setPrintAfterSave] = useState(false);
  const total = lines.reduce((sum, line) => sum + n(line.quantity) * n(line.unitPrice), 0);
  const result=split(total,parts,accounts);
  const paymentMethod=result.needsParty?"note":parts[0].method;
  const purchaseWarehouseId = editingDocument?.warehouseId ?? defaultWarehouse?.id ?? "";
  const pickerItems: DecantInvoiceSearchItem[] = bottles.map(product => ({
    id: product.id,
    name: product.name,
    sku: product.sku ?? "",
    barcode: product.barcode ?? "",
    categoryId: product.categoryId,
    price: product.lastPurchaseCost ?? product.pieceCost ?? 0,
    available: stockInWarehouse(product, purchaseWarehouseId),
  }));

  const draftSnapshot = JSON.stringify({ lines, partyId, parts, businessDate: chosenDay ?? "" });
  const newDraftDirty = lines.length > 0 || Boolean(partyId || chosenDay) || parts.length !== 1 || Boolean(parts[0]?.method || parts[0]?.amount);
  const dirty = editingDocumentId ? draftSnapshot !== baseline : newDraftDirty || editorVersion !== null;
  const reset = () => { setLines([]); setPartyId(""); setParts([{method:"",amount:null}]); setBusinessDate(""); setEditingDocumentId(null); setEditorVersion(null); setLocalError(""); setBaseline(""); clearDecantDraft("purchase"); };
  const { discard, replace } = useDecantEditorGuard({ registerEditorGuard, prepareEditorReplacement, confirmAction, busyLock, editing: Boolean(editingDocumentId) || dirty, dirty, reset });
  const newInvoice = async () => { if (await replace(tr("لديك تغييرات غير محفوظة. هل تريد بدء فاتورة جديدة؟"))) discard(); };
  const loadDocument = async (document: DocumentRecord) => {
    if (!canUseCapability(data.principal, "perfume.divisions.manage") || document.status !== "posted" || document.kind !== "decant-purchase") { openDoc(document.id); return; }
    if (!await replace(tr("لديك تغييرات غير محفوظة. هل تريد تجاهلها وفتح الفاتورة الأخرى؟"))) return;
    const loadedDate = invoiceHistoryDisplayDay(document), loadedParty = document.partyId ?? "", loadedParts = reopenParts(document,data.paymentAccounts);
    const loadedLines: DraftLine[] = document.lines.map(line => ({
      key: line.id || lineKey(), productId: line.productId ?? "", quantity: String(line.quantity),
      unitPrice: String(line.unitPrice), bottleProductId: "",
    }));
    setEditingDocumentId(document.id); setEditorVersion({id:document.id, revision:Number(document.revision??0)});
    setBusinessDate(loadedDate); setPartyId(loadedParty); setParts(loadedParts); setLines(loadedLines);
    setBaseline(JSON.stringify({lines:loadedLines, partyId:loadedParty, parts:loadedParts, businessDate:loadedDate}));
    setLocalError("");
  };
  const add = (productId: string) => {
    const product = bottles.find(item => item.id === productId);
    if (!product || lines.some(line => line.productId === product.id)) return;
    setLines(current => [...current, { key: lineKey(), productId: product.id, quantity: "1", unitPrice: String(product.lastPurchaseCost ?? product.pieceCost ?? 0), bottleProductId: "" }]);
    
    setLocalError("");
  };
  useEffect(() => {
    if (!editRequest) return;
    const document = data.documents.find(item => item.id === editRequest && item.status === "posted");
    if (document?.kind !== "decant-purchase") return;
    const timer = window.setTimeout(() => { void loadDocument(document).finally(() => clearEditRequest?.()); }, 0);
    return () => window.clearTimeout(timer);
    // Explicit edit request is consumed once; later draft updates are independent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editRequest]);
  const patch = (key: string, value: Partial<DraftLine>) => setLines(current => current.map(line => line.key === key ? { ...line, ...value } : line));
  const remove = (key: string) => setLines(current => current.filter(line => line.key !== key));

  const submit = async () => {
    if (busyLock.current || !canUseCapability(data.principal, "perfume.divisions.manage")) return;
    if (!decantEditorIsCurrent(editingDocumentId, editorVersion, editingDocument)) { setLocalError(translateApiError(locale, staleDecantRevisionMessage)); return; }
    setLocalError("");
    if (!(editingDocument ? data.warehouses.find(warehouse => warehouse.id === editingDocument.warehouseId) : defaultWarehouse)) { setLocalError("مخزن الفاتورة غير موجود."); return; }
    if (!lines.length) { setLocalError(tr("أضف زجاجة")); return; }
    if (paymentMethod === "note" && !partyId) { setLocalError(tr("اختر موردًا عند الشراء الآجل")); return; }
    if (result.reason || !paymentMethod) { setLocalError(tr("اختر وسيلة الدفع")); return; }
    if (lines.some(line => !Number.isInteger(n(line.quantity)) || n(line.quantity) <= 0 || n(line.unitPrice) <= 0)) { setLocalError(tr("راجع الكمية وسعر الشراء")); return; }
    const unchanged = editingDocument && businessDate === invoiceHistoryDisplayDay(editingDocument);
    busyLock.current = true; setBusy(true);
    try {
      if (!unchanged && businessDate !== today && !await confirmAction({tone:"warning", title:tr("invoice.accountingDate"), message:tr("changes.confirmDate", {day:businessDate, today})})) return;
      const savedId = await run({
        type: editingDocumentId ? "decant-purchase.update" : "decant-purchase.post",
        ...(editingDocumentId ? { documentId: editingDocumentId, expectedRevision: editorVersion!.revision } : {}),
        businessDate: unchanged ? undefined : chosenDay,
        paymentMethod,
        partyId: partyId || null,
        tenders: result.allocations, cashAmount:result.paid,
        lines: lines.map(line => ({ productId: line.productId, quantity: n(line.quantity), unitPrice: n(line.unitPrice) })),
      }, tr("تم اعتماد فاتورة شراء زجاج التقسيمات"));
      if (!savedId) return;
      discard();
      if (printAfterSave && typeof savedId === "string" && savedId) requestPrint(savedId);
    } finally { busyLock.current = false; setBusy(false); }
  };
  const voidInvoice = async (document: DocumentRecord) => {
    if (busyLock.current || !canUseCapability(data.principal, "perfume.divisions.manage")) return;
    const currentTarget = data.documents.find(item=>item.id===document.id && item.kind==="decant-purchase" && item.status==="posted");
    const expectedRevision = Number(document.revision ?? 0);
    if (document.kind!=="decant-purchase" || document.status!=="posted" || !currentTarget || !Number.isSafeInteger(expectedRevision) || expectedRevision<0 || Number(currentTarget.revision??0)!==expectedRevision || (editingDocumentId===document.id && !decantEditorIsCurrent(editingDocumentId,editorVersion,editingDocument))) { setLocalError(translateApiError(locale, staleDecantRevisionMessage)); return; }
    busyLock.current = true; setBusy(true);
    try {
      if (!await confirmAction({message:tr("إلغاء الفاتورة") + " " + displayDocumentNumber(document) + "؟",confirmLabel:tr("إلغاء الفاتورة"),tone:"danger"})) return;
      await run({ type: "decant-purchase.void", documentId: document.id, expectedRevision }, tr("تم إلغاء فاتورة شراء زجاج التقسيمات")); if (editingDocumentId === document.id) discard();
    } finally { busyLock.current = false; setBusy(false); }
  };

  return <section className="transaction-page decant-transaction-page">
    {(localError || editorStale) && <div className="toast stock-toast decant-invoice-error">{localError || translateApiError(locale, staleDecantRevisionMessage)}</div>}
    <div className="transaction-workspace purchase-workspace decant-purchase-workspace">
      <div className="workspace-discovery">
        <InvoicePanel title={tr("بحث المنتجات")} className="search-panel">
          <DecantInvoiceProductSearch items={pickerItems} categories={data.categories} mode="purchase" onPick={add}/>
        </InvoicePanel>
        <InvoiceHistory kind="purchase" title={tr("سجل فواتير الشراء")} emptyLabel={tr("لا توجد فواتير تقسيمات حتى الآن")} documents={recent} openDoc={openDoc} onEdit={document => void loadDocument(document)} canManage={canUseCapability(data.principal, "perfume.divisions.manage")}/>
      </div>

      <InvoicePanel title={tr("فاتورة الشراء")} className="invoice-card workspace-invoice">
        <InvoiceToolbar number={editingDocumentId ? (editingDocument ? displayDocumentNumber(editingDocument) : "—") : String(data.nextDocumentSequences.decantPurchase)} editing={Boolean(editingDocumentId)} onNew={newInvoice} scanner={<InvoiceBarcodeScanner products={bottles} onPick={add} onError={setLocalError}/>}/>
        <div className={lines.length ? "invoice-preview has-items" : "invoice-preview"}>
          <div className="erp-table-wrap invoice-preview-list">
            <table className="erp-table invoice-table" aria-label={tr("فاتورة شراء زجاج التقسيمات")}>
              <colgroup><col style={{width:"38%"}}/><col style={{width:"14%"}}/><col style={{width:"17%"}}/><col style={{width:"19%"}}/><col style={{width:"12%"}}/></colgroup>
              <thead><tr><th>{tr("الاسم")}</th><th>{tr("الكمية")}</th><th>{tr("سعر الشراء")}</th><th>{tr("المجموع")}</th><th>{tr("حذف")}</th></tr></thead>
              <tbody>{lines.length === 0 ? <tr className="invoice-empty-row"><td colSpan={5}>{tr("الفاتورة فارغة")}</td></tr> : lines.map(line => {
                const product = bottles.find(item => item.id === line.productId)!;
                return <tr key={line.key}>
                  <td className="name-cell"><ProductName name={product.name}/>{product.decantSizeMl ? <small className="muted decant-bottle-size">{String(product.decantSizeMl) + " ml"}</small> : null}</td>
                  <td className="num-cell"><input className="num" dir="ltr" type="number" min="1" step="1" value={line.quantity} onChange={event => patch(line.key, { quantity: event.target.value })}/></td>
                  <td className="num-cell"><input className="num" dir="ltr" type="number" min="0" value={line.unitPrice} onChange={event => patch(line.key, { unitPrice: event.target.value })}/></td>
                  <td className="num-cell"><span className="financial-amount money-neutral">{money(n(line.quantity) * n(line.unitPrice))}</span></td>
                  <td className="action-cell"><button type="button" className="row-delete" aria-label={tr("حذف")} onClick={() => remove(line.key)}><X/></button></td>
                </tr>;
              })}</tbody>
            </table>
          </div>
        </div>
      </InvoicePanel>


      <InvoicePanel title={tr("الدفع")} className="workspace-checkout purchase-checkout">
        <div className="checkout-layout">
          <div className="checkout-body purchase-details">
            <PaymentPanel draft={parts} setDraft={setParts} accounts={accounts} hasLines={!!lines.length} result={result} selectRef={null}
              partyId={partyId} partyLabel={tr("المورد")} partyField={<InvoicePartyPicker partyId={partyId} onChange={setPartyId} parties={suppliers} isCustomer={false} note={paymentMethod === "note"} run={run} canCreate={canUseCapability(data.principal, "suppliers.create")}/>}/>
            <label className="invoice-accounting-date"><span>{tr("invoice.accountingDate")}</span><input type="date" dir="ltr" value={businessDate} onChange={event=>setBusinessDate(event.target.value)} required/></label>
            <div className="checkout-invoice-actions">
              <button type="button" className="print-toggle" aria-pressed={printAfterSave} onClick={() => setPrintAfterSave(value => !value)}><span>{printAfterSave && <i/>}</span>{tr("طباعة")}</button>
              <button type="button" className="invoice-void" disabled={busy || (!lines.length && !editingDocumentId)} onClick={() => { void (async () => { if (editingDocumentId) { if(editingDocument) await voidInvoice(editingDocument); else setLocalError(translateApiError(locale,staleDecantRevisionMessage)); return; } if (await confirmAction({message:tr("هل تريد حذف مسودة الفاتورة؟"),confirmLabel:tr("حذف المسودة"),tone:"danger"})) discard(); })(); }}>{editingDocumentId ? tr("حذف الفاتورة") : tr("حذف المسودة")}</button>
            </div>
            <label className="decant-fixed-warehouse">{tr("مخزن الاستلام")}<span className="combobox-trigger">{data.warehouses.find(warehouse => warehouse.id === purchaseWarehouseId)?.name ?? "—"}</span></label>
          </div>
          <div className="checkout-footer">
            <div className="total invoice-total"><span>{tr("الإجمالي")}</span><strong>{money(total)}</strong></div>
            <button className="primary wide" type="button" disabled={busy || !canUseCapability(data.principal, "perfume.divisions.manage") || (!defaultWarehouse && !editingDocument) || !businessDate || !lines.length || !!result.reason || (paymentMethod === "note" ? !partyId : !paymentMethod)} onClick={() => void submit()}>{busy ? tr("جاري الحفظ…") : editingDocumentId ? tr("حفظ التعديلات") : tr("إتمام الشراء")}</button>
          </div>
        </div>
      </InvoicePanel>
    </div>
  </section>;
}
