"use client";
import { useState } from "react";
import { createPortal } from "react-dom";
import { soleWarehouseId } from "./warehouse-selection";
import { displayDocumentNumber, formatDateTime, kindLabels, money, number, type BootstrapData, type DocumentKind, type DocumentRecord } from "./domain";
import { formatInvoiceDateTime, invoiceHistoryDisplayDay } from "./invoice-date-display";
import { useAppConfirm } from "./app-confirm";
import { tr } from "./i18n/messages";
import { isOpeningStockCorrectionDocument, isOpeningStockDocument, optionalFiniteNumber } from "./stock-movement";

type RunCommand = (body: Record<string, unknown>, message: string) => Promise<unknown>;
type OpeningCorrectionBlocker = {
  documentId: string;
  documentNumber: string;
  kind: string;
  title: string;
  status: string;
  occurredAt: string;
  movementTypes: string[];
  warehouses: Array<{ warehouseId: string; warehouseName: string; quantityDelta: number }>;
};
type OpeningCorrectionBlockedPayload = {
  code: "OPENING_CORRECTION_BLOCKED" | "OPENING_STOCK_BLOCKED" | "OPENING_INITIAL_HAS_CORRECTION";
  productId: string;
  productName: string;
  deficits: Array<{ warehouseId: string; required: number; available: number; missing: number }>;
  blockers: OpeningCorrectionBlocker[];
};

const correctionProductId = (document: DocumentRecord) => {
  const ids = [...new Set(document.lines.map(line => line.productId).filter((value): value is string => Boolean(value)))];
  return ids.length === 1 ? ids[0] : null;
};

const asBlockedPayload = (reason: unknown, data: BootstrapData): OpeningCorrectionBlockedPayload | null => {
  const payload = (reason as { payload?: unknown } | null)?.payload as (Partial<OpeningCorrectionBlockedPayload> & { correctionDocumentId?: unknown }) | undefined;
  if (payload?.code === "OPENING_INITIAL_HAS_CORRECTION" && typeof payload.productId === "string" && typeof payload.correctionDocumentId === "string" && payload.productId.trim() && payload.correctionDocumentId.trim()) {
    const productId = payload.productId.trim(), documentId = payload.correctionDocumentId.trim();
    const source = data.documents.find(document => document.id === documentId);
    const movements = data.movements.filter(movement => movement.documentId === documentId);
    const effects = new Map<string, OpeningCorrectionBlocker["warehouses"][number]>();
    for (const movement of movements) {
      const delta = Number(movement.quantityDelta);
      if (!Number.isFinite(delta)) continue;
      const effect = effects.get(movement.warehouseId) ?? { warehouseId: movement.warehouseId, warehouseName: movement.warehouseName ?? data.warehouses.find(warehouse => warehouse.id === movement.warehouseId)?.name ?? movement.warehouseId, quantityDelta: 0 };
      effect.quantityDelta += delta; effects.set(movement.warehouseId, effect);
    }
    return { code: payload.code, productId, productName: data.products.find(product => product.id === productId)?.name ?? "", deficits: [], blockers: [{
      documentId, documentNumber: source ? displayDocumentNumber(source) : documentId,
      kind: source?.kind ?? "adjustment", title: source?.title ?? tr("تصحيح رصيد البداية"), status: source?.status ?? "posted", occurredAt: source?.occurredAt ?? "",
      movementTypes: [...new Set(movements.map(movement => movement.type))], warehouses: [...effects.values()],
    }] };
  }
  if (!payload || !["OPENING_CORRECTION_BLOCKED","OPENING_STOCK_BLOCKED"].includes(String(payload.code)) || !Array.isArray(payload.blockers) || !Array.isArray(payload.deficits)) return null;
  return payload as OpeningCorrectionBlockedPayload;
};

function OpeningCorrectionEditor({ document, data, run, close, onBlocked }: { document: DocumentRecord; data: BootstrapData; run: RunCommand; close: () => void; onBlocked: (payload: OpeningCorrectionBlockedPayload) => void }) {
  const productId = correctionProductId(document);
  const product = data.products.find(item => item.id === productId);
  const currentWarehouseId = product?.openingWarehouseId ?? document.destinationWarehouseId ?? document.warehouseId ?? soleWarehouseId(data.warehouses);
  const initialOpening = optionalFiniteNumber(document.openingStockAfter) ?? optionalFiniteNumber(product?.openingStock) ?? 0;
  const initialCost = optionalFiniteNumber(document.openingCostAfter) ?? optionalFiniteNumber(product?.openingCost);
  const [openingStock, setOpeningStock] = useState(String(initialOpening));
  const [openingCost, setOpeningCost] = useState(initialCost == null ? "" : String(initialCost));
  const [warehouseId, setWarehouseId] = useState(currentWarehouseId);
  const previousDay = invoiceHistoryDisplayDay(document);
  const [businessDate, setBusinessDate] = useState(previousDay);
  const quantityValue = Number(openingStock), costValue = openingCost === "" ? null : Number(openingCost);
  const invalid = !businessDate || !Number.isInteger(quantityValue) || quantityValue < 0 || (quantityValue > 0 && (!warehouseId || costValue == null || !Number.isFinite(costValue) || costValue <= 0));
  const warehouseOptions = data.warehouses.filter(warehouse => !warehouse.isArchived || warehouse.id === currentWarehouseId);

  return createPortal(<div className="modal-overlay section-adjustments opening-correction-editor-overlay" role="dialog" aria-modal="true" aria-label={tr("تعديل تصحيح رصيد البداية")}>
    <form className="modal-card account-dialog opening-correction-editor" onSubmit={async event => {
      event.preventDefault();
      if (invalid) return;
      try {
        await run({
          type: "opening-stock-correction.update",
          documentId: document.id,
          newOpeningStock: quantityValue,
          openingCost: quantityValue > 0 ? costValue : null,
          openingWarehouseId: warehouseId || null,
          relocateOpeningStock: Boolean(warehouseId && currentWarehouseId && warehouseId !== currentWarehouseId),
          ...(businessDate !== previousDay ? { businessDate } : {}),
        }, tr("تم تعديل تصحيح رصيد البداية"));
        close();
      } catch (reason) {
        const payload = asBlockedPayload(reason, data);
        if (payload) { close(); onBlocked(payload); }
      }
    }}>
      <div className="modal-heading"><h3>{tr("تعديل تصحيح رصيد البداية")}</h3><button type="button" className="icon" aria-label={tr("إغلاق")} onClick={close}>×</button></div>
      <label>{tr("المنتج")}<input readOnly value={product?.name ?? document.lines[0]?.description ?? "—"} /></label>
      <label>{tr("رصيد البداية الحالي")}<input readOnly value={String(product?.openingStock ?? initialOpening)} /></label>
      <label>{tr("رصيد البداية الصحيح")}<input type="number" min="0" step="1" dir="ltr" required value={openingStock} onChange={event => setOpeningStock(event.target.value)} /></label>
      <label>{tr("opening.cost")}<input type="number" min="0" step="any" dir="ltr" disabled={quantityValue === 0} required={quantityValue > 0} value={openingCost} onChange={event => setOpeningCost(event.target.value)} /></label>
      <label>{tr("مخزن رصيد البداية")}<select required={quantityValue > 0} disabled={quantityValue === 0} value={warehouseId} onChange={event => setWarehouseId(event.target.value)}><option value="">{tr("اختر المخزن")}</option>{warehouseOptions.map(warehouse => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}</select></label>
      <label className="stock-accounting-date">{tr("invoice.accountingDate")}<input type="date" dir="ltr" required value={businessDate} onChange={event=>setBusinessDate(event.target.value)}/></label>
      <div className="dialog-actions"><button type="button" className="soft" onClick={close}>{tr("إلغاء")}</button><button className="primary" disabled={invalid}>{tr("حفظ التعديل")}</button></div>
    </form>
  </div>, window.document.body);
}

function OpeningCorrectionBlockers({ payload, data, openSource, openProductMovements, close }: { payload: OpeningCorrectionBlockedPayload; data: BootstrapData; openSource: (id: string) => void; openProductMovements: (productId: string) => void; close: () => void }) {
  const operationLabel = (blocker: OpeningCorrectionBlocker) => {
    if (payload.code === "OPENING_INITIAL_HAS_CORRECTION") return tr("تصحيح رصيد البداية");
    const kind = blocker.kind as DocumentKind;
    return kindLabels[kind] ? tr(kindLabels[kind]) : blocker.title || blocker.movementTypes.join(" / ") || tr("عملية غير معروفة");
  };
  const deficitSummary = payload.deficits.map(deficit => {
    const warehouse = data.warehouses.find(item => item.id === deficit.warehouseId)?.name ?? deficit.warehouseId;
    return `${warehouse}: ${tr("المتاح")} ${number(deficit.available)} / ${tr("المطلوب")} ${number(deficit.required)}`;
  }).join(" · ");

  const latestCorrection = payload.code === "OPENING_INITIAL_HAS_CORRECTION";
  const initialOpening = payload.code === "OPENING_STOCK_BLOCKED" || latestCorrection;
  const dialogTitle = initialOpening ? tr("تعذر حذف رصيد البداية") : tr("تعذر حذف تصحيح رصيد البداية");
  return createPortal(<div className="modal-overlay section-adjustments opening-correction-blockers-overlay" role="dialog" aria-modal="true" aria-label={dialogTitle}>
    <section className="modal-card opening-correction-blockers">
      <div className="modal-heading"><h3>{dialogTitle}</h3><button type="button" className="icon" aria-label={tr("إغلاق")} onClick={close}>×</button></div>
      <div className="opening-correction-blocker-copy"><strong>{payload.productName || tr("المنتج")}</strong><p>{latestCorrection ? tr("opening.latestCorrectionBlocker") : initialOpening?tr("تم التصرف في جزء من رصيد البداية. افتح حركات المنتج لمعرفة العمليات التي استهلكت أو نقلت الكمية، ثم ألغِ العمليات اللازمة وأعد المحاولة."):tr("تم التصرف في جزء من مخزون هذا المنتج بعد التصحيح. راجع العمليات التالية ثم حاول الحذف مرة أخرى.")}</p>{deficitSummary && <small>{deficitSummary}</small>}<div className="opening-blocker-actions"><button type="button" className="primary" onClick={()=>{close();openProductMovements(payload.productId)}}>{tr("عرض حركات المنتج")}</button></div></div>
      <div className="erp-table-wrap opening-correction-blocker-table"><table className="erp-table">
        <thead><tr><th>{tr("التاريخ")}</th><th>{tr("العملية")}</th><th>{tr("المستند")}</th><th>{tr("المخزن")}</th><th>{tr("الأثر على المخزون")}</th><th>{tr("الحالة")}</th><th>{tr("إجراءات")}</th></tr></thead>
        <tbody>{payload.blockers.map(blocker => {
          const warehouseEffect = blocker.warehouses.map(effect => `${effect.warehouseName}: ${effect.quantityDelta > 0 ? "+" : ""}${number(effect.quantityDelta)}`).join("، ");
          return <tr key={blocker.documentId}><td>{blocker.occurredAt ? formatDateTime(blocker.occurredAt) : "—"}</td><td>{operationLabel(blocker)}</td><td dir="ltr">{blocker.documentNumber || "—"}</td><td>{blocker.warehouses.map(effect => effect.warehouseName).join("، ") || "—"}</td><td className="num-cell">{warehouseEffect || "—"}</td><td>{blocker.status === "voided" ? tr("ملغى") : blocker.status === "posted" ? tr("معتمد") : blocker.status || "—"}</td><td className="action-cell"><button type="button" className="soft" onClick={() => { close(); openSource(blocker.documentId); }}>{tr("الانتقال إلى المصدر")}</button></td></tr>;
        })}{!payload.blockers.length && <tr><td colSpan={7}>{tr("لا توجد تفاصيل حركات متاحة. راجع حركة المنتج ثم حاول مرة أخرى.")}</td></tr>}</tbody>
      </table></div>
      <div className="dialog-actions"><button type="button" className="primary" onClick={close}>{tr("إغلاق")}</button></div>
    </section>
  </div>, window.document.body);
}

export default function OpeningStockHistory({ data, docs, openDoc, openSource, openOpeningSource, openProductMovements, run, canEdit, canDelete }: { data: BootstrapData; docs: DocumentRecord[]; openDoc: (id: string) => void; openSource: (id: string) => void; openOpeningSource: (productId: string) => void; openProductMovements: (productId: string) => void; run: RunCommand; canEdit: boolean; canDelete: boolean }) {
  const confirmAction = useAppConfirm();
  const [editing, setEditing] = useState<DocumentRecord | null>(null);
  const [blocked, setBlocked] = useState<OpeningCorrectionBlockedPayload | null>(null);
  const [sourceDocumentId, setSourceDocumentId] = useState<string | null>(null);
  const rows = docs.filter(isOpeningStockDocument).slice().sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt)));
  const latestCorrectionByProduct = new Map<string, string>();
  for (const document of rows) {
    if (document.status !== "posted" || !isOpeningStockCorrectionDocument(document)) continue;
    const productId = correctionProductId(document);
    if (productId && !latestCorrectionByProduct.has(productId)) latestCorrectionByProduct.set(productId, document.id);
  }
  const remove = async (document: DocumentRecord) => {
    const approved = await confirmAction({ message: tr("هل تريد حذف آخر تصحيح لرصيد البداية؟ سيتم عكس أثره مع الاحتفاظ بسجل التدقيق."), confirmLabel: tr("حذف"), tone: "danger" });
    if (!approved) return;
    try {
      await run({ type: "opening-stock-correction.void", documentId: document.id }, tr("تم إلغاء تصحيح رصيد البداية"));
    } catch (reason) {
      const payload = asBlockedPayload(reason, data);
      if (payload) setBlocked(payload);
    }
  };
  const removeInitial = async (document: DocumentRecord) => {
    const approved = await confirmAction({ message: tr("هل تريد حذف رصيد البداية الأصلي؟ سيتم إنقاصه من المخزون أينما بقيت كميته، ولن يسمح النظام بالحذف إذا تم التصرف في جزء منه."), confirmLabel: tr("حذف"), tone: "danger" });
    if (!approved) return;
    try {
      await run({ type: "opening-stock-initial.void", documentId: document.id }, tr("تم حذف رصيد البداية"));
    } catch (reason) {
      const payload = asBlockedPayload(reason, data);
      if (payload) setBlocked(payload);
    }
  };

  const revealBlockedSource = (documentId: string) => {
    if (blocked?.code === "OPENING_INITIAL_HAS_CORRECTION" && rows.some(document => document.id === documentId)) {
      setSourceDocumentId(documentId);
      window.requestAnimationFrame(() => {
        const row = window.document.getElementById(`opening-stock-source-${documentId}`);
        row?.scrollIntoView({ block: "center", inline: "nearest" });
        ((row?.querySelector(".compact-delete") ?? row?.querySelector("button") ?? row) as HTMLElement | null)?.focus();
      });
      return;
    }
    openSource(documentId);
  };

  return <section className="records recent-table opening-stock-history">
    <div className="heading"><h2>{tr("سجل التصحيحات")} — {tr("تصحيح رصيد البداية")}</h2></div>
    <div className="erp-table-wrap"><table className="erp-table" aria-label={`${tr("سجل التصحيحات")} — ${tr("تصحيح رصيد البداية")}`}>
      <thead><tr><th>{tr("رقم")}</th><th>{tr("التاريخ")}</th><th>{tr("المستند")}</th><th>{tr("المنتج")}</th><th>{tr("العملية")}</th><th>{tr("التغيير")}</th><th>{tr("رصيد البداية")}</th><th>{tr("opening.cost")}</th><th>{tr("المخزن")}</th><th>{tr("الحالة")}</th><th>{tr("إجراءات")}</th></tr></thead>
      <tbody>{rows.map((document, index) => {
        const correction = isOpeningStockCorrectionDocument(document);
        const movements = data.movements.filter(movement => movement.documentId === document.id);
        const movementDelta = movements.reduce((sum, movement) => sum + Number(movement.quantityDelta ?? 0), 0);
        const lineDelta = document.lines.reduce((sum, line) => sum + Number(line.quantity ?? 0), 0);
        const delta = movements.length ? movementDelta : lineDelta;
        const initialAfter = document.lines.reduce((sum, line) => sum + Math.max(0, Number(line.quantity ?? 0)), 0);
        const productId = correctionProductId(document);
        const product = productId ? data.products.find(item => item.id === productId) : null;
        const explicitAfter = optionalFiniteNumber(document.openingStockAfter);
        const inferredCurrentAfter = correction && document.status === "posted" && productId && latestCorrectionByProduct.get(productId) === document.id ? optionalFiniteNumber(product?.openingStock) : null;
        const after = explicitAfter ?? inferredCurrentAfter ?? (correction ? null : initialAfter);
        const explicitBefore = correction ? optionalFiniteNumber(document.openingStockBefore) : 0;
        const before = explicitBefore ?? (correction && after !== null ? after - delta : null);
        const costBefore = optionalFiniteNumber(document.openingCostBefore);
        const costAfter = optionalFiniteNumber(document.openingCostAfter) ?? optionalFiniteNumber(product?.openingCost) ?? optionalFiniteNumber(document.lines[0]?.unitPrice);
        const stockBasis = before !== null && after !== null ? `${number(before)} → ${number(after)}` : "—";
        const cost = costAfter === null ? "—" : correction && costBefore !== null && costBefore !== costAfter ? `${money(costBefore)} → ${money(costAfter)}` : money(costAfter);
        const productNames = [...new Set(document.lines.map(line => data.products.find(product => product.id === line.productId)?.name ?? line.description.split(" — ")[0]).filter(Boolean))].join("، ") || "—";
        const from = document.warehouseName || movements[0]?.warehouseName || "—", to = document.destinationWarehouseName;
        const warehouse = to && to !== from ? `${from} → ${to}` : from;
        const manageable = Boolean(correction && document.status === "posted" && productId && latestCorrectionByProduct.get(productId) === document.id);
        const initialSource = Boolean(!correction && document.status === "posted" && productId);
        return <tr key={document.id} id={`opening-stock-source-${document.id}`} tabIndex={-1} className={sourceDocumentId === document.id ? "selected" : undefined} onClick={() => openDoc(document.id)}><td className="num-cell">{number(index + 1)}</td><td>{formatInvoiceDateTime(document)}</td><td dir="ltr">{displayDocumentNumber(document)}</td><td className="name-cell" title={productNames}>{productNames}</td><td>{correction ? tr("تصحيح رصيد البداية") : tr("رصيد بداية")}</td><td className="num-cell">{delta > 0 ? "+" : ""}{number(delta)}</td><td className="num-cell">{stockBasis}</td><td className="num-cell">{cost}</td><td>{warehouse}</td><td>{document.status === "voided" ? tr("ملغى") : tr("معتمد")}</td><td className="action-cell">{manageable && (canEdit || canDelete) ? <div className="party-row-actions lifecycle-row-actions">{canEdit && <button type="button" className="soft" onClick={event => { event.stopPropagation(); setEditing(document); }}>{tr("تعديل")}</button>}{canDelete && <button type="button" className="danger compact-delete" onClick={event => { event.stopPropagation(); void remove(document); }}>{tr("حذف")}</button>}</div> : initialSource && productId ? <div className="party-row-actions lifecycle-row-actions"><button type="button" className="soft" onClick={event => { event.stopPropagation(); openOpeningSource(productId); }}>{tr("الانتقال إلى المصدر")}</button>{canDelete&&<button type="button" className="danger compact-delete" onClick={event=>{event.stopPropagation();void removeInitial(document)}}>{tr("حذف")}</button>}</div> : "—"}</td></tr>;
      })}{!rows.length && <tr><td colSpan={11}>{tr("لا توجد فواتير ضمن الفترة المحددة")}</td></tr>}</tbody>
    </table></div>
    {editing && <OpeningCorrectionEditor key={editing.id} document={editing} data={data} run={run} close={() => setEditing(null)} onBlocked={setBlocked} />}
    {blocked && <OpeningCorrectionBlockers payload={blocked} data={data} openSource={revealBlockedSource} openProductMovements={openProductMovements} close={() => setBlocked(null)} />}
  </section>;
}
