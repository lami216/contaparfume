"use client";

import { Ban, ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { number } from "./domain";
import { tr, type MessageKey } from "./i18n/messages";
import { FINANCIAL_MOVEMENT_SOURCES, type FinancialMovementSource } from "./report-types";

const sourceLabels = {
  sale: "فواتير البيع",
  purchase: "فواتير الشراء",
  expense: "المصاريف",
  customer: "financialSources.customer",
  supplier: "financialSources.supplier",
  trader: "financialSources.trader",
  "manual-deposit": "financialSources.deposit",
  "manual-withdrawal": "financialSources.withdrawal",
  transfer: "financialSources.transfer",
  employee: "financialSources.employee",
  owner: "financialSources.owner",
  "opening-balance": "financialSources.opening",
  other: "financialSources.other",
} satisfies Record<FinancialMovementSource, MessageKey>;

export function financialSourceText(sources?: readonly string[]) {
  if (!sources || sources.length === FINANCIAL_MOVEMENT_SOURCES.length) return tr("financialSources.all");
  const labels = FINANCIAL_MOVEMENT_SOURCES.filter(source => sources.includes(source)).map(source => tr(sourceLabels[source]));
  return labels.length ? labels.join(" · ") : tr("financialSources.none");
}

export default function FinancialSourceFilter({ value, onChange, disabled }: {
  value: readonly FinancialMovementSource[];
  onChange: (sources: FinancialMovementSource[]) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const allSelected = value.length === FINANCIAL_MOVEMENT_SOURCES.length;
  const selection = financialSourceText(value);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  const toggle = (source: FinancialMovementSource, checked: boolean) => {
    const selected = new Set(value);
    if (checked) selected.add(source);
    else selected.delete(source);
    onChange(FINANCIAL_MOVEMENT_SOURCES.filter(item => selected.has(item)));
  };

  return <div className="combobox financial-source-filter" ref={container}
    onBlur={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}
    onKeyDown={event => {
      if (event.key !== "Escape" || !open) return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    }}>
    <button type="button" className="combobox-trigger" ref={trigger} disabled={disabled}
      aria-label={tr("financialSources.label")} aria-expanded={open}
      aria-controls={open ? panelId : undefined} title={selection}
      onClick={() => setOpen(previous => !previous)}>
      <span>{allSelected ? tr("financialSources.allShort") : value.length > 1 ? tr("financialSources.selected", { count: number(value.length) }) : selection}</span>
      {disabled ? <Ban aria-hidden="true"/> : <ChevronDown aria-hidden="true"/>}
    </button>
    {open && <div id={panelId} className="combobox-popover financial-source-popover">
      <div className="financial-source-options" role="group" aria-label={tr("financialSources.label")}>
        {FINANCIAL_MOVEMENT_SOURCES.map(source => <label key={source}>
          <input type="checkbox" value={source} checked={value.includes(source)} disabled={disabled}
            onChange={event => toggle(source, event.currentTarget.checked)}/>
          {tr(sourceLabels[source])}
        </label>)}
      </div>
      <button type="button" className="soft financial-source-reset" disabled={disabled}
        onClick={() => onChange(allSelected ? [] : [...FINANCIAL_MOVEMENT_SOURCES])}>
        {tr(allSelected ? "financialSources.clear" : "تحديد الكل")}
      </button>
    </div>}
  </div>;
}
