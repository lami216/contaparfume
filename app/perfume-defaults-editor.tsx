"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { EditorReplacementGuard } from "./editor-replacement";
import { DEFAULT_PERFUME_SETTINGS, type PerfumeDefaults } from "./perfume-volume";
import type { Product } from "./domain";
import { tr } from "./i18n/messages";

export default function PerfumeDefaultsEditor({ defaults=DEFAULT_PERFUME_SETTINGS,bottles,run,disabled,registerEditorGuard }: {
  defaults?:PerfumeDefaults;bottles:Product[];disabled:boolean;
  run:(body:Record<string,unknown>,message:string)=>Promise<unknown>;
  registerEditorGuard?:(guard:EditorReplacementGuard|null)=>void;
}) {
  const [bottle,setBottle]=useState(defaults.bottleProductId),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const state=useRef({bottle:defaults.bottleProductId,original:defaults.bottleProductId,busy:false});
  const changeBottle=useCallback((next:string)=>{state.current.bottle=next;setBottle(next);setError("")},[]);
  useEffect(()=>{
    const dirty=()=>state.current.bottle!==state.current.original;
    registerEditorGuard?.({isEditing:dirty,isDirty:dirty,isBusy:()=>state.current.busy,discard:()=>changeBottle(state.current.original)});
    return()=>registerEditorGuard?.(null);
  },[registerEditorGuard,changeBottle]);
  const selected=bottles.find(p=>p.id===bottle);
  const save=async()=>{if(disabled||state.current.busy)return;state.current.busy=true;setBusy(true);setError("");try{await run({type:"perfume-defaults.update",bottleProductId:bottle},tr("تم حفظ العبوة الافتراضية"));state.current.original=state.current.bottle}catch(e){setError(e instanceof Error?e.message:tr("تعذر الحفظ"))}finally{state.current.busy=false;setBusy(false)}};
  return <form className="pm-defaults-row" onSubmit={event=>{event.preventDefault();void save()}}>
    <label>{tr("العبوة الافتراضية")}<select aria-label={tr("العبوة الافتراضية")} value={bottle} onChange={e=>changeBottle(e.target.value)} disabled={disabled||busy} required><option value="">{tr("اختر الزجاجة")}</option>{bottles.map(p=><option key={p.id} value={p.id}>{p.name} · {p.decantSizeMl} {tr("مل")}</option>)}</select></label>
    <small>{selected?`${tr("التعبئة")}: ${selected.decantSizeMl} ${tr("مل")}. `:""}{tr("يمكن اختيار زجاجة أخرى عند البيع، والتعبئة حسب سعتها المسجلة")}</small>
    <button type="submit" className="soft" disabled={disabled||busy}>{tr("حفظ")}</button>
    {error&&<small className="error" role="alert">{error}</small>}
  </form>;
}
