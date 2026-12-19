import { useState, useRef } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Minus, Plus, X } from "lucide-react";
import { useI18n } from "../app/i18n/provider";
import { useCurrentShopDay } from "./use-current-shop-day";
import { money } from "../app/domain";
import { addMethod, decimal, round, packing, pricePair, removeMethod, withManualPack } from "./pack-math.mjs";

const digits=value=>value.replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632)).replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776));
const formatInput = value => digits(value).replace(/[٫,]/g,".").replace(/[^0-9.]/g,"").replace(/(\..*)\./g,"$1");
const txt=(ar,fr)=>typeof document!=="undefined"&&document.documentElement.lang==="fr"?fr:ar;
function unitLabel(n,box=false) {
  if(typeof document!=="undefined"&&document.documentElement.lang==="fr")return n+" "+(box?"carton":"unité")+(n>1?"s":"");
  const plural=n>=3&&n<=10;
  return n+" "+(box?(plural?"كراتين":"كرتون"):(plural?"أفراد":"فرد"));
}
function quantityLabel(plan){
  const {boxes,rest}=plan;
  return [boxes?unitLabel(boxes,true):"",rest?unitLabel(rest):""].filter(Boolean).join(txt(" و"," et "));
}
export function PriceBasis({product,line,field}) {
  const plan=packing(product,line,field);
  if(!plan.enabled)return null;
  return <span className="p3-basis">{plan.byBox?txt("للكرتون","par carton"):txt("للفرد","par unité")}</span>;
}
export function MixedQuantity({product,line,field,change,children}) {
  const {dir}=useI18n();
  const plan=packing(product,line,field);
  const [full,setFull]=useState(""),[singles,setSingles]=useState("");
  const [price,setPrice]=useState(["",false]);
  const dialog=useRef(null), boxesInput=useRef(null), singlesInput=useRef(null);
  if(!plan.enabled)return children;
  const [entered,carton]=price;
  const candidate=withManualPack(line,plan.size,full,singles);
  const next=candidate?{...candidate,[field]:entered,forceUnit:carton?"carton":"piece"}:null;
  const preview=next?packing(product,next,field):null;
  const unitPrice=entered===""?0:+entered/(carton?plan.size:1);
  const [unitValue,cartonValue]=pricePair(entered,plan.size,carton);
  const canSave=!!next&&unitPrice>0&&Number.isFinite(preview.amount)&&preview.amount>0;
  const label=plan.boxes&&plan.rest?txt("تعديل الكمية","Modifier"):
    plan.boxes?txt("إضافة أفراد","Ajouter unités"):txt("إضافة كرتون","Ajouter carton");
  const open=event=>{
    event.stopPropagation();
    setFull(plan.boxes?String(plan.boxes):"");
    setSingles(plan.rest?String(plan.rest):"");
    setPrice([line[field],plan.byBox]);
    dialog.current.showModal();
    requestAnimationFrame(()=>{
      const target=plan.boxes&&!plan.rest?singlesInput.current:boxesInput.current;
      target?.focus();target?.select();
    });
  };
  const count=(label,value,set,ref)=><label><span>{label}</span>
    <input ref={ref} dir="ltr" inputMode="numeric" autoComplete="off" value={value} placeholder="0"
      onFocus={e=>e.target.select()} onChange={e=>{
        const v=digits(e.target.value);
        if(/^\d*$/.test(v))set(v);
      }}/>
  </label>;
  const priceField=(label,value,isCarton)=><label><span>{label}</span>
    <input dir="ltr" inputMode="decimal" autoComplete="off" value={value} placeholder="0"
      onFocus={e=>e.target.select()} onChange={e=>setPrice([formatInput(e.target.value),isCarton])}/>
  </label>;
  const display=quantityLabel(plan);
  const short=dir==="ltr"&&plan.boxes&&plan.rest?plan.boxes+" cart. et "+plan.rest+" u.":display;
  return <>
    <div className="p3-quantity" dir={dir}>
      <label className="p3-entry" title={display}>
        {children}
        <span className="p3-qty-label">{short||line.quantity}</span>
        <span className="p3-edit-unit" aria-hidden="true">{plan.countBoxes?txt("كرتون","cart."):txt("فرد","u.")}</span>
      </label>
      <button type="button" className="p2-mixed-btn" aria-haspopup="dialog" onClick={open}>{label}</button>
    </div>
    {createPortal(<dialog ref={dialog} dir={dir} className="p2-mixed-dialog" aria-label={txt("تفصيل الكمية والسعر","Quantité et prix")}
      onClick={event=>{event.stopPropagation();if(event.target===dialog.current)dialog.current.close()}}
      onKeyDown={event=>event.stopPropagation()}>
      <form onSubmit={event=>{event.preventDefault();if(canSave){change(next);dialog.current.close()}}}>
        <div className="product-form-head"><h2>{product.name}</h2>
          <button type="button" className="icon" onClick={()=>dialog.current.close()} aria-label={txt("إغلاق","Fermer")}><X size={17}/></button>
        </div>
        <fieldset className="erp-fieldset p3-pairs">
          <legend>{txt("الكرتون","1 carton")} = {unitLabel(plan.size)}</legend>
          <div className="p3-columns">
            {count(txt("عدد الكراتين","Cartons"),full,setFull,boxesInput)}
            {count(txt("عدد الأفراد","Unités en vrac"),singles,setSingles,singlesInput)}
            {priceField(txt("سعر الكرتون","Prix du carton"),cartonValue,true)}
            {priceField(txt("سعر الفرد","Prix unitaire"),unitValue,false)}
            <div><span>{txt("قيمة الكراتين","Total cartons")}</span><bdi dir="ltr">{money(round(+full*plan.size*unitPrice))}</bdi></div>
            <div><span>{txt("قيمة الأفراد","Total unités")}</span><bdi dir="ltr">{money(round(+singles*unitPrice))}</bdi></div>
          </div>
        </fieldset>
        <div className="p3-sum" aria-live="polite">
          <div>{txt("إجمالي الكمية","Quantité totale")} <b>{unitLabel(preview?.pieces||0)}</b></div>
          <div>{txt("المجموع","Total")} <b dir="ltr">{money(preview?.amount||0)}</b></div>
        </div>
        <div className="product-form-actions"><button className="soft" type="button" onClick={()=>dialog.current.close()}>{txt("إلغاء","Annuler")}</button>
          <button className="primary" type="submit" disabled={!canSave}>{txt("تطبيق","Appliquer")}</button>
        </div>
      </form>
    </dialog>,document.querySelector(".transaction-page")||document.body)}
  </>;
}

export function PaymentPanel({draft,setDraft,result,accounts,partyLabel,partyId,partyField,hasLines,selectRef}) {
  const {t}=useI18n();
  const inputs=useRef([]), panel=useRef(null);
  const {rows,multi,implicit,paid,due,needsParty,choices,reason,left,unassigned}=result;
  const amend=(i,fields)=>setDraft(draft.map((a,j)=>i===j?{...a,...fields}:a));
  const names=Object.fromEntries(accounts.map(a=>[a.id,a.name]));
  names.note=txt("دين","Crédit");
  const add=()=>{
    const next=addMethod(draft,result);
    setDraft(next);
    requestAnimationFrame(()=>{
      const previous=next.length-2;
      if(!next[previous].method||next[previous].amount!==""){
        panel.current?.querySelector('select:has(option[value=""]:checked)')?.focus();
      }else{
        const field=inputs.current[previous];field?.focus();field?.select();
      }
    });
  };
  const errors={
    amount:txt("أدخل مبلغًا موجبًا لكل وسيلة","Saisissez un montant positif par moyen"),
    duplicate:txt("الوسيلة مكررة","Moyen déjà choisi"),
    missing:txt("وزّع المتبقي أو أعد الحساب التلقائي","Répartissez le solde ou utilisez le calcul automatique"),
    over:txt("تجاوزت الإجمالي بمبلغ ","Excédent de ")+money(Math.abs(left))
  };
  const needsName=needsParty&&!partyId;
  return <div className="p2-pay" ref={panel}>
    <div className="p2-label"><span>{t("وسيلة الدفع")}</span>{multi&&<span>{t("المبلغ")}</span>}</div>
    {rows.map((r,i)=><div className={"p2-row"+(multi?" is-split":"")} key={i}>
      <select ref={i===0?selectRef:undefined} className="payment-account-select" data-requirement-missing={hasLines&&!r.method?"true":undefined}
        aria-label={t("وسيلة الدفع")+" "+(i+1)} value={r.method} onChange={e=>amend(i,{method:e.target.value})}>
        <option value="">{multi?txt("اختر وسيلة الدفع","Choisir"):t("اختر وسيلة الدفع")}</option>
        {choices.filter(m=>!rows.some((x,j)=>j!==i&&x.method===m)).map(m=><option key={m} value={m}>{names[m]}</option>)}
      </select>
      {multi&&<><input ref={el=>{inputs.current[i]=el}} aria-label={t("المبلغ")+" "+(i+1)}
        className={r.auto?"auto":""} dir="ltr" inputMode="decimal" value={r.text} placeholder="0"
        onFocus={e=>e.target.select()} onChange={e=>amend(i,{amount:formatInput(e.target.value)})}/>
        <button type="button" className="p2-minus" aria-label={txt("حذف وسيلة الدفع ","Retirer ")+(i+1)} onClick={()=>setDraft(removeMethod(draft,i))}><Minus size={14}/></button></>}
    </div>)}
    {draft.length<choices.length&&<button type="button" className="p2-plus soft" onClick={add}><Plus size={14}/>{txt("إضافة وسيلة دفع","Ajouter un moyen")}</button>}
    {multi&&<div className="p2-balance" aria-live="polite">
      <div><span>{t("المدفوع")}</span><b>{money(paid)}</b></div>
      {unassigned>0&&<div><span>{txt("غير موزّع","À répartir")}</span><b>{money(unassigned)}</b></div>}
      {(needsParty||!unassigned)&&<div className={due?"due":""}><span>{implicit?txt("الباقي دين","Solde à crédit"):txt("الدين","Crédit")}</span><b>{money(due)}</b></div>}
      {!rows.at(-1).auto&&<button className="p2-recalc" type="button" onClick={()=>amend(rows.length-1,{amount:null})}>{txt("حساب الباقي تلقائيًا","Calculer le solde")}</button>}
      {hasLines&&errors[reason]&&<small role="alert">{errors[reason]}</small>}
    </div>}
    <div className="p2-label"><span>{partyLabel}</span><span className={needsParty?"p2-required":""}>{needsParty?txt("مطلوب للدين","Obligatoire"):txt("اختياري","Facultatif")}</span></div>
    <div className="p2-party" data-required={needsName}>{partyField}</div>
  </div>;
}

export function PackProduct({product,run,close,warehouses,categories,Picker,Num,Frame,canAdjustOpening}) {
  const {t}=useI18n();
  const defaultCategoryId=categories.find(c=>c.systemKind==="perfume-fragrances")?.id??"";
  const [name,setName]=useState(product?.name??""), [category,setCategory]=useState(product?.categoryId||defaultCategoryId);
  const [size,setSize]=useState(String(product?.packSize||""));
  const [purchase,setPurchase]=useState([String(product?.pieceCost??""),false]);
  const [sale,setSale]=useState([String(product?.piecePrice??""),false]);
  const [wholesale,setWholesale]=useState(String(product?.wholesalePrice??""));
  const [advanced,setAdvanced]=useState(false);
  const [openingDate,setOpeningDate]=useState(""), today=useCurrentShopDay();
  const [qty,setQty]=useState(""),[boxes,setBoxes]=useState("");
  const [warehouse,setWarehouse]=useState(warehouses.find(w=>w.isSalesDefault)?.id||warehouses[0]?.id||"");
  const [expiry,setExpiry]=useState(product?.expiryDate||""),[barcode,setBarcode]=useState(product?.barcode||""),[note,setNote]=useState(product?.note||"");
  const [error,setError]=useState(""), [busy,setBusy]=useState(false);
  const hasBox=Number.isSafeInteger(+size)&&+size>=2;
  const packed=hasBox?+boxes*+size:0;
  const opening=+qty+packed;
  const warnLoose=packed>0 && +qty>packed;
  const [pieceCost,boxCost]=pricePair(purchase[0],+size,purchase[1]);
  const [piecePrice,boxPrice]=pricePair(sale[0],+size,sale[1]);
  const invalidSize=(size!==""&&!hasBox)||(!hasBox&&(+boxes>0||purchase[1]||sale[1]));
  const invalidStock=(hasBox&&!Number.isSafeInteger(opening))||!Number.isSafeInteger(+boxes)||(opening>0&&(!warehouse||!(+pieceCost>0)));
  async function save(e){
    e.preventDefault();
    if(busy||invalidStock||invalidSize||!name.trim())return;
    setBusy(true);
    try {
      await run({type:product?"product.update":"product.create",id:product?.id,name:name.trim(),barcode,expiryDate:expiry,
        note,categoryId:category,pieceCost,piecePrice,wholesalePrice:wholesale,boxCost,boxPrice,packSize:+size||0,
        ...(!product?{openingStock:opening,openingPieces:+qty,openingCartons:+boxes,openingWarehouseId:warehouse,...(openingDate?{businessDate:openingDate}:{})}:{})},product?t("تم تعديل المنتج"):t("تم إنشاء المنتج"));
      close();
    } catch(err){setError(err.message);setBusy(false)}
  }
  const priceField=(label,value,set,carton=false)=><label>
    <span>{label}</span>
    <Num ariaLabel={label} placeholder={carton&&!hasBox?"—":"0"} disabled={carton&&!hasBox}
      value={value} onChange={v=>set([v,carton])}/>
  </label>;
  return <form className="panel product-form p2-product" onSubmit={save}>
    <div className="product-form-head"><div><h2>{product?t("تعديل المنتج"):t("إضافة منتج جديد")}</h2></div>
      <button type="button" className="icon" aria-label={t("إغلاق")} onClick={close}><X/></button></div>
    <div className="p2-content">
      <div className="p2-info p3-basic">
        <label>{t("اسم المنتج")}<input autoFocus required value={name} onChange={e=>setName(e.target.value)}/></label>
        <label>{t("الفئة")}<Picker value={category} onChange={id=>setCategory(id||defaultCategoryId)} options={categories.map(c=>({value:c.id,label:c.name}))} placeholder={t("بدون فئة")} searchPlaceholder={t("ابحث عن فئة")} allowEmpty floating/></label>
        <label className="p2-pack-size">{txt("عدد الأفراد في الكرتون","Unités par carton")}<Num value={size} placeholder="—" onChange={value=>{
          if(value===""&&hasBox){
            setPurchase([pieceCost,false]);setSale([piecePrice,false]);
          }
          setSize(value);
        }}/></label></div>
      {invalidSize&&<small role="alert">{txt("أدخل عددًا صحيحًا من 2 فما فوق للكرتون","Saisir un nombre entier ≥ 2")}</small>}
      <div className="p2-price-group">
        {priceField(txt("سعر الشراء للفرد","Achat / unité"),pieceCost,setPurchase)}
        {priceField(txt("سعر البيع للفرد","Vente / unité"),piecePrice,setSale)}
        {priceField(txt("سعر شراء الكرتون","Achat / carton"),boxCost,setPurchase,true)}
        {priceField(txt("سعر بيع الكرتون","Vente / carton"),boxPrice,setSale,true)}
      </div>
      <button type="button" aria-expanded={advanced} className="p2-expand" onClick={()=>setAdvanced(!advanced)}>
        {txt("خيارات إضافية","Options supplémentaires")}<ChevronDown size={16}/></button>
      {advanced&&<div className="p2-extra">
        {!product&&canAdjustOpening&&<Frame title={txt("رصيد البداية","Stock initial")} className="p2-opening">
          <div className="p2-info">
          <label>{txt("رصيد بداية الأفراد","Stock initial en unités")}<Num placeholder="0" value={qty} onChange={setQty}/></label>
          <label>{txt("رصيد بداية الكراتين","Stock initial en cartons")}<Num disabled={!hasBox&&!boxes} placeholder={hasBox?"0":"—"} value={boxes} onChange={setBoxes}/></label>
          {opening>0&&<label>{t("مخزن رصيد البداية")}<select value={warehouse} onChange={e=>setWarehouse(e.target.value)}>{warehouses.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select></label>}
          </div>
          {hasBox&&(warnLoose?
            <div className="p2-opening-warning" role="alert">
              <b>{txt("تأكد من رصيد الأفراد","Vérifiez le nombre d’unités")}</b>
              <span>{txt("الكراتين تحتوي على "+packed+" فردًا. احسب الكراتين وحدها، وأدخل فقط الأفراد الموجودة خارجها حتى لا تُحسب مرتين.","Les cartons contiennent "+packed+" unités. Saisissez uniquement les unités hors carton pour éviter de les compter deux fois.")}</span>
            </div>:
            <small className="p2-opening-hint">{txt("في رصيد الأفراد، أدخل فقط ما هو خارج الكراتين.","Saisissez uniquement les unités hors carton.")}</small>)}
          {opening>0&&<label className="p2-opening-date">{t("invoice.accountingDate")}<input type="date" dir="ltr" required value={openingDate||today} onChange={e=>setOpeningDate(e.target.value===today?"":e.target.value)}/></label>}
          {opening>0&&<div className="p2-stock-total" aria-live="polite"><span>{txt("إجمالي المخزون","Stock total")}</span>
            <strong><bdi dir="ltr">{packed>0&&+qty>0&&<span>{+boxes} × {+size} + {+qty} = </span>}{decimal(opening)}</bdi> {txt("فرد","unités")}</strong></div>}
        </Frame>}
        {product&&<small>{txt("المخزون الحالي محفوظ. عدّل كميته من تصحيح المخزون.","Stock conservé. Utiliser la correction de stock pour modifier la quantité.")}</small>}
        <div className="p2-info">
          <label>{t("تاريخ انتهاء الصلاحية — اختياري")}<input type="date" dir="ltr" value={expiry} onChange={e=>setExpiry(e.target.value)}/></label>
          <label>{t("الباركود")}<input autoComplete="off" dir="ltr" value={barcode} onKeyDown={e=>{if(e.key==="Enter")e.preventDefault()}} onChange={e=>setBarcode(e.target.value)}/></label>
        </div>
        <div className="p2-info">
          <label>{txt("سعر بيع الجملة للفرد (اختياري)","Prix de gros par unité (facultatif)")}<Num ariaLabel={txt("سعر بيع الجملة","Prix de gros")} placeholder="—" value={wholesale} onChange={setWholesale}/></label>
          <label>{t("ملاحظة عن المنتج — اختياري")}<input value={note} onChange={e=>setNote(e.target.value)}/></label>
        </div>
      </div>}
      {invalidStock&&<small role="alert">{txt("راجع الكميات وسعر الشراء ومخزن البداية","Vérifier les quantités, le prix d’achat et le dépôt")}</small>}
      {error&&<small role="alert">{error}</small>}
    </div>
    <div className="product-form-actions"><button type="button" className="soft" onClick={close}>{t("إلغاء")}</button><button className="primary" disabled={busy||!name.trim()||invalidSize||invalidStock}>{product?t("حفظ التعديلات"):t("حفظ المنتج")}</button></div>
  </form>
}
