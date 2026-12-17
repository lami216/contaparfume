"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, ChevronDown, X, Search } from "lucide-react";
import { useI18n } from "./i18n/provider";
import { accountingNumber as num, money, type BootstrapData } from "./domain";
import { localShopDay } from "../lib/invoice-dates.ts";
import { getDisplayCurrencyCode } from "../lib/currency-core";
import { bestMonth, calendarPeriod, productMix, rankCategories, rankProducts, shiftDay, type Metric, type Performance, type Period, type Ranking, type SalesGroup } from "../lib/performance.ts";

const colors=["#0d7065","#243f73","#b46b19","#3978a0","#816293","#8295a7"];
const monthColors=["#284676","#315887","#386d98","#176668","#0d7065","#1a8074","#254979","#305c8a","#39729a","#146365","#0d7065","#1a8074"];
const shade=(i:number)=>colors[i%colors.length];
const yearMonth=(key:string)=>Number(key.slice(5,7));
const dateText=(key:string)=>key.split("-").reverse().join("/");
const rangeText=(p:Period)=>p.from===p.to?dateText(p.from):dateText(p.from)+" – "+dateText(p.to);
const same=(a:Period,b:Period)=>a.from===b.from&&a.to===b.to;
const periodQuery=(p:Period)=>new URLSearchParams({from:p.from,to:p.to}).toString();
const short=(v:number)=>{
  const n=Math.abs(v);
  const [mult,suffix]:[number,string]=n>=1e12?[1e12,"T"]:n>=1e9?[1e9,"B"]:n>=1e6?[1e6,"M"]:n>=1e4?[1e3,"K"]:[1,""];
  return mult===1?num(Number(v.toFixed(2))):Number((v/mult).toFixed(2))+suffix;
};
type Mode="top"|"bottom"|"idle";
type HourMode="revenue"|"count";
const fmt=(v:number,key:Metric|Ranking)=>key==="count"||key==="invoices"||key==="units"?num(v):money(v);
function useText(){
  const {locale,dir}=useI18n();
  const t=(ar:string,fr:string)=>locale==="ar"?ar:fr;
  const months=locale==="ar"?["يناير","فبراير","مارس","أبريل","مايو","يونيو","يوليو","أغسطس","سبتمبر","أكتوبر","نوفمبر","ديسمبر"]:["Janvier","Février","Mars","Avril","Mai","Juin","Juillet","Août","Septembre","Octobre","Novembre","Décembre"];
  const l={revenue:t("صافي المبيعات","Ventes nettes"),units:t("الكمية","Quantité"),invoices:t("عدد الفواتير","Factures"),count:t("عدد الفواتير","Factures"),paid:t("المقبوض من الفواتير","Encaissé à la vente"),due:t("الدين على الفواتير","Ventes à crédit"),profit:t("مجمل الربح","Marge brute"),top:t("الأكثر مبيعًا","Meilleures ventes"),bottom:t("الأقل مبيعًا","Faibles ventes"),idle:t("بدون مبيعات","Sans ventes"),empty:t("لا توجد مبيعات في هذه الفترة","Aucune vente sur cette période"),unit:getDisplayCurrencyCode(),close:t("إغلاق","Fermer"),custom:t("فترة مخصّصة","Période personnalisée")};
  return {t,l,months,dir};
}

type ChartProps={
  values:number[];names:string[];onSelect?:(i:number)=>void;selected?:number;
  unit:Metric;valuesOn?:boolean;kind:"year"|"hour"|"trend";monthKeys?:string[];
};
// A long date range can scroll independently of the report. Keep the full value visible.
function TrendTip({at,name,value}:{at:number;name:string;value:string}){
  const ref=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const tip=ref.current,plot=tip?.parentElement,viewport=plot?.closest(".ak-trend-scroll");
    if(!tip||!plot||!viewport)return;
    const position=()=>{
      const left=viewport.getBoundingClientRect().left-plot.getBoundingClientRect().left;
      const margin=tip.offsetWidth/2+4;
      tip.style.left=Math.max(left+margin,Math.min(left+viewport.clientWidth-margin,at*plot.clientWidth))+"px";
    };
    position();
    const observer=new ResizeObserver(position);
    observer.observe(viewport);
    observer.observe(tip);
    viewport.addEventListener("scroll",position);
    return ()=>{observer.disconnect();viewport.removeEventListener("scroll",position)};
  },[at]);
  return <div ref={ref} className="ak-tooltip" role="status"><span dir="auto">{name}</span><bdi dir="ltr">{value}</bdi></div>;
}
function Chart({values,names,onSelect,selected,unit,valuesOn=true,kind,monthKeys}:ChartProps){
  const {t}=useText();
  const [hover,setHover]=useState<number|null>(null);
  const [pinned,pin]=useState<number|null>(null);
  const showYears=monthKeys&&monthKeys[0]?.slice(0,4)!==monthKeys.at(-1)?.slice(0,4);
  const title=(i:number)=>monthKeys?names[i]+" "+monthKeys[i].slice(0,4):names[i];
  const min=Math.min(0,...values),max=Math.max(0,...values);
  const scale=(max-min)/4||1;
  const magnitude=Math.pow(10,Math.floor(Math.log10(scale)));
  const step=unit==="count"?Math.max(1,Math.ceil(scale)):Math.ceil(scale/magnitude)*magnitude;
  const lo=Math.floor(min/step)*step,hi=Math.max(lo+step,Math.ceil(max/step)*step);
  const y=(n:number)=>(hi-n)*100/(hi-lo);
  const ticks=Array.from({length:1+Math.round((hi-lo)/step)},(_,i)=>Number((lo+i*step).toPrecision(10)));
  const bar=(i:number)=>monthKeys?monthColors[yearMonth(monthKeys[i])-1]:kind==="year"?monthColors[i]:kind==="hour"&&values[i]===max?"var(--navy)":"var(--accent)";
  const sparse=kind!=="year"&&values.length>9;
  const interval=Math.ceil(values.length/(kind==="trend"?10:7));
  const tip=hover!=null&&hover<values.length?hover:pinned;
  return <div className={"ak-chart ak-"+kind+(monthKeys?" ak-monthly":"")+(showYears?" ak-multiyear":"")} dir="ltr"
    style={monthKeys?{minWidth:monthKeys.length*65+54}:undefined} onPointerLeave={()=>setHover(null)}
    onKeyDown={e=>{if(e.key==="Escape"){pin(null);setHover(null)}}}>
    <div className="ak-plot">
      {ticks.map(n=><div className={"ak-gridline"+(n===0?" zero":"")} key={n} style={{top:y(n)+"%"}}><span>{short(n)}</span></div>)}
      {values.map((v,i)=>{
        const info=title(i)+" · "+fmt(v,unit);
        const percent=Math.abs(y(v)-y(0));
        const isSelected=i===(monthKeys?pinned:selected);
        return <button type="button" className="ak-column" key={i} aria-label={info} aria-pressed={monthKeys||onSelect?isSelected:undefined}
          onPointerEnter={()=>setHover(i)} onFocus={()=>setHover(i)} onBlur={()=>setHover(null)}
          onClick={()=>{
            if(monthKeys){pin(isSelected?null:i);setHover(null)}
            else if(onSelect)onSelect(i);
            else setHover(i);
          }}>
          <span className="ak-block" style={{backgroundColor:bar(i),top:Math.min(y(v),y(0))+"%",height:percent+"%"}}/>
          {valuesOn&&!sparse&&<strong className={percent>23&&v>0?"inside":""} style={{top:Math.min(y(v),y(0))+"%"}}>{short(v)}</strong>}
          {(monthKeys||!sparse||i%interval===0)&&<span className="ak-xlabel">
            {(kind==="year"||monthKeys)&&<i style={{background:bar(i)}}/>}{names[i]}
            {showYears&&<small>{monthKeys[i].slice(0,4)}</small>}
          </span>}
        </button>;
      })}
      {tip!=null&&(kind==="trend"?
        <TrendTip at={(tip+.5)/values.length} name={title(tip)} value={fmt(values[tip],unit)}/>:
        <div className="ak-tooltip" style={{left:Math.max(19,Math.min(81,(tip+.5)/values.length*100))+"%"}}><span>{names[tip]}</span><bdi dir="ltr">{fmt(values[tip],unit)}</bdi></div>)}
    </div>
    {kind==="year"&&<span className="ak-axistitle">{t("الشهر","Mois")}</span>}
  </div>;
}

type Loader={query:string;value?:Performance;error?:boolean};
function useReport(query:string,data:BootstrapData,revision:number){
  const [res,setRes]=useState<Loader>();
  useEffect(()=>{
    if(!query)return;
    const stop=new AbortController();
    fetch("/api/reports?type=sales&view=performance&"+query,{cache:"no-store",signal:stop.signal})
      .then(async r=>{if(!r.ok)throw Error();return r.json()})
      .then(value=>{if(!stop.signal.aborted)setRes({query,value})})
      .catch(()=>{if(!stop.signal.aborted)setRes({query,error:true})});
    return ()=>stop.abort();
  },[query,data,revision]);
  return query===res?.query?res:undefined;
}
function Notice({failed,retry}:{failed?:boolean;retry:()=>void}){
  const {t}=useText();
  return <div className="ak-empty" role="status">{failed?<button onClick={retry}>{t("تعذّر تحميل البيانات · إعادة المحاولة","Réessayer le chargement")}</button>:t("جارٍ تحميل المبيعات…","Chargement des ventes…")}</div>;
}
function PeriodChooser({period,year,apply}:{period:Period;year:number;apply:(p:Period)=>void}){
  const {t,l,months}=useText();
  const dialog=useRef<HTMLDialogElement>(null);
  const [draft,edit]=useState(period),[custom,setCustom]=useState(false),[pickYear,chooseYear]=useState(year);
  const today=localShopDay(),yesterday=shiftDay(today,-1);
  const weekDay=(new Date(today+"T00:00:00Z").getUTCDay()+6)%7;
  const presets=[
    {name:t("اليوم","Aujourd’hui"),p:{from:today,to:today}},
    {name:t("أمس","Hier"),p:{from:yesterday,to:yesterday}},
    {name:t("هذا الأسبوع","Cette semaine"),p:{from:shiftDay(today,-weekDay),to:today}},
    {name:t("السنة كاملة","Année entière"),p:calendarPeriod(pickYear)}
  ];
  const invalid=!draft.from||!draft.to||draft.from>draft.to||Date.parse(draft.to)-Date.parse(draft.from)>3660*86400000;
  function select(p:Period){apply(p);dialog.current?.close()}
  return <>
    <button className="ak-calendar" aria-haspopup="dialog" onClick={()=>{edit(period);chooseYear(year);setCustom(false);dialog.current?.showModal()}}>
      <span>{t("تقارير الفترة","Rapports périodiques")}</span><bdi dir="ltr">{rangeText(period)}</bdi><CalendarDays size={19}/><ChevronDown size={14}/>
    </button>
    <dialog ref={dialog} className="ak-modal ak-date" aria-label={t("اختيار الفترة","Choisir la période")} onClick={e=>{if(e.target===dialog.current)dialog.current.close()}}>
      <div><div className="ak-heading"><h3>{t("اختيار الفترة","Choisir la période")}</h3><button className="ak-icon" aria-label={l.close} onClick={()=>dialog.current?.close()}><X/></button></div>
        <div className="ak-picks">{presets.map(({name,p})=><button key={name} aria-pressed={same(p,period)} onClick={()=>select(p)}>{name}</button>)}</div>
        <div className="ak-picker-year" dir="ltr"><button className="ak-icon" aria-label={t("العام السابق","Année antérieure")} disabled={pickYear<=1000} onClick={()=>chooseYear(pickYear-1)}><ChevronLeft/></button><strong>{pickYear}</strong><button className="ak-icon" aria-label={t("العام التالي","Année suivante")} disabled={pickYear>=9999} onClick={()=>chooseYear(pickYear+1)}><ChevronRight/></button></div>
        <div className="ak-months">{months.map((name,i)=><button key={i} aria-pressed={same(period,calendarPeriod(pickYear,i+1))} onClick={()=>select(calendarPeriod(pickYear,i+1))}>{name}</button>)}</div>
        <button className="ak-custom" aria-expanded={custom} onClick={()=>setCustom(!custom)}>{l.custom}<ChevronDown size={16}/></button>
        {custom&&<form onSubmit={e=>{e.preventDefault();if(!invalid)select(draft)}}>
          <label>{t("من","Du")}<input type="date" dir="ltr" min="1000-01-01" max="9999-12-31" value={draft.from} required onChange={e=>edit({...draft,from:e.target.value})}/></label>
          <label>{t("إلى","Au")}<input type="date" dir="ltr" min="1000-01-01" max="9999-12-31" value={draft.to} required onChange={e=>edit({...draft,to:e.target.value})}/></label>
          <button className="ak-confirm" disabled={invalid}>{t("عرض","Afficher")}</button>
          {invalid&&<small role="alert">{t("راجع التاريخين. الحد الأقصى 3660 يومًا.","Vérifiez les dates. Maximum 3 660 jours.")}</small>}
        </form>}
      </div>
    </dialog>
  </>;
}

type ListProps={initialRows:SalesGroup[]} & (
  {categoryMode:Mode;catalog?:never;total?:never} |
  {categoryMode?:never;catalog:Performance["products"];total:number}
);
function SalesList({initialRows,categoryMode,catalog,total}:ListProps){
  const {t,l}=useText();
  const [by,setBy]=useState<Ranking>("units"),[mode,setMode]=useState<Mode>("top");
  const [search,setSearch]=useState(""),[page,setPage]=useState(0);
  const modal=useRef<HTMLDialogElement>(null);
  const products=!!catalog;
  const showShare=products&&mode!=="idle";
  const rows=useMemo(()=>!catalog||by==="units"&&mode==="top"?initialRows:rankProducts(catalog,by,mode),[catalog,initialRows,by,mode]);
  const percentage=(units:number)=>{
    if(!total||units<=0)return "—";
    const value=Number((units/total*100).toFixed(2));
    return (value?num(value):"<"+num(.01))+"%";
  };
  const query=search.trim().toLowerCase();
  const title=t("بدون فئة","Sans catégorie");
  const label=(p:SalesGroup)=>p.name||title;
  const sku=(p:SalesGroup)=>"sku" in p?String(p.sku):"";
  const matches=query?rows.filter(p=>(label(p)+" "+sku(p)).toLowerCase().includes(query)):rows;
  const heading=products?t("المنتجات","Produits"):t("الفئات","Catégories");
  return <>
    <button type="button" className="ak-list-link" onClick={()=>{setSearch("");setPage(0);setMode("top");setBy("units");modal.current?.showModal()}}><Search size={13}/>{t("عرض الكل","Tout voir")} ({initialRows.length})</button>
    <dialog ref={modal} className="ak-modal" aria-label={heading} onKeyDown={e=>{if(e.key==="Escape"){e.stopPropagation();modal.current?.close()}}}>
      <div><div className="ak-heading"><h3>{heading} · {l[categoryMode??mode]} ({matches.length})</h3><button className="ak-icon" aria-label={l.close} onClick={()=>modal.current?.close()}><X/></button></div>
        {products&&<div className="ak-controls">
          <select aria-label={t("ترتيب المنتجات","Classement des produits")} value={mode} onChange={e=>{setMode(e.target.value as Mode);setPage(0)}}>
            {(["top","bottom","idle"] as const).map(name=><option value={name} key={name}>{l[name]}</option>)}
          </select>
          {mode!=="idle"&&<select aria-label={t("الترتيب حسب","Trier par")} value={by} onChange={e=>{setBy(e.target.value as Ranking);setPage(0)}}>
            <option value="units">{l.units}</option><option value="invoices">{l.invoices}</option><option value="revenue">{l.revenue}</option>
          </select>}
        </div>}
        <input type="text" aria-label={t("بحث","Recherche")} placeholder={products?t("بحث باسم المنتج أو رمزه","Nom ou référence"):t("بحث باسم الفئة","Nom de catégorie")} value={search} onChange={e=>{setSearch(e.target.value);setPage(0)}}/>
        <div className="ak-all"><table><thead><tr>
          {products&&<th>{t("الرمز","Réf.")}</th>}<th>{heading}</th><th>{l.units}</th>
          {showShare&&<th>{t("نسبة الكمية","Part du volume")}</th>}<th>{l.invoices}</th><th>{l.revenue}</th>
        </tr></thead>
          <tbody>{matches.slice(page*60,page*60+60).map(p=><tr key={p.id}>
            {products&&<td>{sku(p)}</td>}<td>{label(p)}</td><td>{num(p.units)}</td>
            {showShare&&<td><bdi dir="ltr">{percentage(p.units)}</bdi></td>}
            <td>{num(p.invoices)}</td><td><bdi dir="ltr">{money(p.revenue)}</bdi></td>
          </tr>)}</tbody></table>
          {!matches.length&&<div className="ak-empty">{t("لا توجد نتائج","Aucun résultat")}</div>}
        </div>
        {matches.length>60&&<div className="ak-heading"><button disabled={!page} onClick={()=>setPage(page-1)}>{t("السابق","Précédent")}</button>{page+1} / {Math.ceil(matches.length/60)}<button disabled={(page+1)*60>=matches.length} onClick={()=>setPage(page+1)}>{t("التالي","Suivant")}</button></div>}
      </div>
    </dialog>
  </>;
}

function CategoryTable({report}:{report:Performance}){
  const {t,l}=useText();
  const [mode,setMode]=useState<Mode>("top"),[limit,setLimit]=useState(5);
  const rows=useMemo(()=>rankCategories(report.groups,mode),[report,mode]);
  return <div className="ak-panel ak-categories">
    <div className="ak-heading">
      <select className="ak-as-title" aria-label={t("ترتيب الفئات","Classement des catégories")} value={mode} onChange={e=>setMode(e.target.value as Mode)}>
        <option value="top">{t("الفئات الأكثر مبيعًا","Meilleures catégories")}</option>
        <option value="bottom">{t("الفئات الأقل مبيعًا","Catégories les moins vendues")}</option>
        <option value="idle">{t("فئات بدون مبيعات","Catégories sans ventes")}</option>
      </select>
      <select aria-label={t("عدد الفئات","Nombre de catégories")} value={limit} onChange={e=>setLimit(Number(e.target.value))}>
        {[5,10,20,50].map(n=><option key={n}>{n}</option>)}
      </select>
    </div>
    <div className="ak-cols"><span>{t("الفئة","Catégorie")}</span><span>{t("الكمية المبيعة","Quantité vendue")}</span></div>
    <div className="ak-rows">{rows.slice(0,limit).map(g=>
      <div className="ak-category" key={g.id}><span title={g.name}>{g.name||t("بدون فئة","Sans catégorie")}</span><bdi dir="ltr">{num(g.units)}</bdi></div>)}
      {!rows.length&&<div className="ak-empty">{mode==="idle"?t("كل الفئات لها حركة","Toutes les catégories ont une activité"):l.empty}</div>}
    </div>
    <SalesList initialRows={rows} categoryMode={mode}/>
  </div>;
}

function ProductBreakdown({report}:{report:Performance}){
  const {t,l}=useText();
  const [focus,setFocus]=useState<number|null>(null);
  const {slices,total,rows}=useMemo(()=>productMix(report.products),[report]);
  const selected=focus!=null?slices[focus]:null;
  const share=(tenths:number)=>(tenths?num(tenths/10):"<"+num(.1))+"%";
  const name=(s:typeof slices[number])=>s.id===null?t("باقي المنتجات","Autres produits"):s.name;
  const info=(s:typeof slices[number])=>[name(s),share(s.tenths),l.units+" "+num(s.units),money(s.revenue)].join(" · ");
  return <div className="ak-panel ak-mix">
    <div className="ak-heading"><h3>{t("المنتجات الأكثر مبيعًا","Meilleurs produits")}</h3><SalesList initialRows={rows} catalog={report.products} total={total}/></div>
    <small>{t("حصة كل منتج من صافي الكمية المبيعة","Part des quantités nettes vendues par produit")}</small>
    {!slices.length?<div className="ak-empty">{t("لا توجد كميات مبيعة موجبة","Aucune quantité nette positive")}</div>:<div className="ak-donut">
      <div className="ak-ring" dir="ltr">
        <svg viewBox="0 0 120 120" aria-label={t("توزيع الكميات حسب المنتج","Quantités par produit")} role="img">
          {slices.map((s,i)=>{
            const offset=slices.slice(0,i).reduce((v,r)=>v+r.units,0)*100/total;
            const size=100*s.units/total;
            return <circle key={i} cx="60" cy="60" r="45" pathLength="100" fill="none" stroke={shade(i)} strokeWidth={i===focus?25:21}
              strokeDasharray={(slices.length===1?size:size-Math.min(.32,size*.05))+" 100"} strokeDashoffset={-offset} transform="rotate(-90 60 60)"
              onPointerEnter={()=>setFocus(i)} onPointerLeave={()=>setFocus(null)}>
              <title>{info(s)}</title></circle>;
          })}
        </svg>
        <div><strong>{selected?share(selected.tenths):"100%"}</strong><small>{short(selected?.units??total)} {t("وحدة","unités")}</small></div>
      </div>
      <div className="ak-key">{slices.map((s,i)=><button type="button" key={i} title={info(s)} aria-label={info(s)} onFocus={()=>setFocus(i)} onBlur={()=>setFocus(null)}
        onPointerEnter={()=>setFocus(i)} onPointerLeave={()=>setFocus(null)} onClick={()=>setFocus(i)}><i style={{background:shade(i)}}/><span>{name(s)}</span><bdi dir="ltr">{share(s.tenths)}</bdi></button>)}</div>
    </div>}
  </div>;
}

function Customers({customers}:{customers:SalesGroup[]}){
  const {t,l}=useText();
  const [includeDirect,setDirect]=useState(true);
  const main=customers.filter(r=>(includeDirect||r.id)&&r.revenue>0).slice(0,5);
  const top=main[0]?.revenue||1;
  return <div className="ak-panel ak-customers">
    <div className="ak-heading">
      <h3>{t("كبار العملاء","Meilleurs clients")}</h3>
      <label><input type="checkbox" checked={includeDirect} onChange={e=>setDirect(e.target.checked)}/>{t("تضمين البيع المباشر","Inclure les ventes anonymes")}</label>
    </div>
    <small>{t("أعلى خمسة حسب قيمة المشتريات","Les cinq premiers par montant des achats")}</small>
    {main.length?<div className="ak-hbars">
      {main.map((customer,i)=>{
        const name=customer.name||t("بيع مباشر","Vente directe");
        return <div key={customer.id} className="ak-client" title={name+" · "+money(customer.revenue)+" · "+l.invoices+" "+num(customer.invoices)}>
          <span>{name}</span>
          <div><i style={{background:shade(i),width:100*customer.revenue/top+"%"}}/></div>
          <bdi dir="ltr">{num(customer.revenue)}</bdi>
        </div>;
      })}
      <div className="ak-client ak-ticks"><span/><div>{[0,1,2,3,4].map(i=><span key={i}>{short(top*i/4)}</span>)}</div></div>
    </div>:<div className="ak-empty">{t("لا توجد مبيعات مطابقة","Aucune vente correspondante")}</div>}
  </div>;
}

function Details({report}:{report:Performance}){
  const {l,t,months}=useText();
  const [metric,select]=useState<Metric>("revenue");
  const totals=report.totals;
  const known=totals.costKnown;
  return <div className="ak-panel ak-details">
    <div className="ak-heading">
      <h3>{report.monthly?t("حركة المبيعات بالأشهر","Évolution mensuelle"):t("حركة المبيعات بالأيام","Évolution journalière")}</h3>
      <small dir="ltr">{rangeText(report)}</small>
    </div>
    <div className="ak-metrics">{(["revenue","paid","due","profit","count"] as const).map(id=>
      <button key={id} onClick={()=>select(id)} aria-pressed={metric===id}>
        <span>{l[id]}</span><bdi>{id==="profit"&&!known?t("تكلفة غير مكتملة","Coût incomplet"):fmt(totals[id],id)}</bdi>
      </button>)}</div>
    {metric==="profit"&&!known?<div className="ak-empty">{t("تكلفة بعض المبيعات غير معروفة","Coût inconnu pour certaines ventes")}</div>:
     <div className="ak-trend-scroll" dir="ltr">
       <Chart kind="trend" values={report.series.map(r=>r[metric])} unit={metric}
         monthKeys={report.monthly?report.series.map(r=>r.key):undefined}
         names={report.series.map(r=>report.monthly?months[yearMonth(r.key)-1]:r.key.split("-").reverse().slice(0,2).join("/"))}/>
     </div>}
    <div className="ak-foot"><span>{t("خصومات الفواتير المسجّلة","Remises sur factures")} <bdi dir="ltr">{money(report.discounts)}</bdi></span>
      <span>{t("فواتير بخصم","Factures remisées")} <bdi>{report.discountedSales}</bdi></span>
      <span>{t("متوسط صافي البيع لكل فاتورة","Vente nette par facture")} <bdi dir="ltr">{totals.count?money(totals.revenue/totals.count):"—"}</bdi></span>
    </div>
  </div>;
}

function PeriodPanels({report}:{report:Performance}){
  const {l,t}=useText();
  const [mode,setMode]=useState<HourMode>("revenue");
  const {totals,unclocked}=report;
  const occupied=report.hours.filter(row=>row.count||row.revenue);
  const hours=occupied.length?report.hours.slice(+occupied[0].key,+occupied[occupied.length-1].key+1):[];
  const best=hours.filter(h=>h[mode]>0).sort((a,b)=>b[mode]-a[mode])[0];
  const name=mode==="count"?t("العدد","Nombre"):t("المبلغ","Montant");
  return <>
    <div className="ak-three">
      <CategoryTable report={report}/>
      <div className="ak-panel ak-hourly">
        <div className="ak-heading"><h3>{t("المبيعات حسب الساعة","Ventes par heure")}</h3>
          <select aria-label={t("مقياس المبيعات","Mesure des ventes")} value={mode} onChange={e=>setMode(e.target.value as HourMode)}>
            <option value="revenue">{t("المبلغ","Montant")}</option><option value="count">{t("العدد","Nombre")}</option>
          </select>
        </div>
        {hours.length?<Chart kind="hour" values={hours.map(h=>h[mode])} names={hours.map(h=>h.key+":00")} unit={mode}/>:<div className="ak-empty">{unclocked.count?t("لا تتوفر أوقات الفواتير","Horaires indisponibles"):l.empty}</div>}
        <small>{unclocked.count||unclocked.revenue?t("دون ساعة محددة","Heure inconnue")+" · "+fmt(unclocked[mode],mode):best?t("ساعة الذروة","Heure de pointe")+"  "+best.key+":00  ·  "+fmt(best[mode],mode):""}</small>
      </div>
      <div className="ak-panel ak-period-total">
        <h3>{t("إجمالي المبيعات","Total des ventes")} <small>({name})</small></h3>
        <div className="ak-value" title={fmt(totals[mode],mode)}><bdi dir="ltr">{short(totals[mode])}</bdi>
          <span>{mode==="revenue"?<bdi dir="ltr">{money(totals.revenue)}</bdi>:l.count}</span>
        </div>
        <div className="ak-total-footer"><span>{mode==="revenue"?l.count:l.revenue}</span><bdi dir="ltr">{mode==="revenue"?num(totals.count):money(totals.revenue)}</bdi></div>
      </div>
    </div>
    <div className="ak-three ak-grouprow"><ProductBreakdown report={report}/><Customers customers={report.customers}/></div>
    <Details report={report}/>
  </>;
}
export default function PerformanceReport({data}:{data:BootstrapData}){
  const {t,l,months}=useText();
  const current=Number(localShopDay().slice(0,4));
  const [year,setYear]=useState(current);
  const annual=calendarPeriod(year);
  const [period,setPeriod]=useState<Period>(annual);
  const [valuesOn,showValues]=useState(true),[revision,reload]=useState(0);
  const refresh=()=>reload(v=>v+1);
  const result=useReport(periodQuery(annual),data,revision);
  const custom=useReport(same(annual,period)?"":periodQuery(period),data,revision);
  const details=same(annual,period)?result:custom;
  const sales=result?.value;
  const peak=bestMonth(sales?.series??[]);
  const month=months.findIndex((_,i)=>same(period,calendarPeriod(year,i+1)));
  function applyPeriod(p:Period){setYear(+p.from.slice(0,4));setPeriod(p)}
  function jump(y:number){applyPeriod(calendarPeriod(y))}
  return <div className="ak-dashboard" role="region" aria-label={t("ملخّص الأداء","Bilan des ventes")}>
    <div className="ak-yearline">
      <div className="ak-panel ak-annual">
        <div className="ak-heading">
          <div>
            <div className="ak-year-title">
              <h2>{t("المبيعات الشهرية","Ventes mensuelles")} – <bdi>{year}</bdi></h2>
              <div className="ak-nav" dir="ltr">
                <button type="button" className="ak-icon" aria-label={t("السنة السابقة","Année précédente")} disabled={year===1000} onClick={()=>jump(year-1)}><ChevronLeft/></button>
                <button type="button" className="ak-icon" aria-label={t("السنة التالية","Année suivante")} disabled={year===9999} onClick={()=>jump(year+1)}><ChevronRight/></button>
              </div>
            </div>
            <small>{t("صافي المبيعات حسب الشهر","Ventes nettes par mois")} · {l.unit}</small></div>
          <div className="ak-controls">
            <button type="button" className="ak-now" onClick={()=>jump(current)}>{t("السنة الحالية","Année en cours")}</button>
            <button type="button" className="ak-switch" aria-label={t("إظهار القيم","Afficher les valeurs")} title={t("إظهار القيم","Afficher les valeurs")} role="switch" aria-checked={valuesOn} onClick={()=>showValues(!valuesOn)}><i/></button>
          </div>
        </div>
        {sales?<Chart values={sales.series.map(p=>p.revenue)} names={months} unit="revenue" kind="year" valuesOn={valuesOn} selected={month}
          onSelect={i=>setPeriod(month===i?annual:calendarPeriod(year,i+1))}/>:<Notice failed={result?.error} retry={refresh}/>}
      </div>
      <div className="ak-panel ak-year-total">
        <h3>{t("إجمالي مبيعات السنة","Ventes annuelles")}</h3>
        <strong dir="ltr" title={sales?money(sales.totals.revenue):""}>{sales?short(sales.totals.revenue):"—"} <small>{l.unit}</small></strong>
        <small>{t("الشهر الأعلى مبيعًا","Meilleur mois")}</small>
        <b>{peak?months[yearMonth(peak.key)-1]:"—"}</b>
        <bdi dir="ltr">{peak?money(peak.revenue):"—"}</bdi>
      </div>
    </div>
    <div className="ak-period">
      <PeriodChooser period={period} year={year} apply={applyPeriod}/>
      {month!==-1&&<span>{months[month]} {year}</span>}
      {!same(annual,period)&&<button className="ak-reset" onClick={()=>setPeriod(annual)}>{t("عرض السنة كاملة","Année entière")} <X size={14}/></button>}
    </div>
    {details?.value?<PeriodPanels key={periodQuery(period)} report={details.value}/>:<Notice failed={details?.error} retry={refresh}/>}
  </div>;
}
