import { invoiceEffectiveDay, validInvoiceDay } from "./invoice-dates.ts";

export type Metric = "revenue" | "paid" | "profit" | "due" | "count";
export type SalesPoint = Record<Metric,number> & { key:string; costKnown:boolean };
export type RankedProduct = {
  id:string; name:string; sku:string; units:number; invoices:number; revenue:number;
  archived:boolean; activity:boolean;
};
export type SalesGroup = {id:string; name:string; revenue:number; units:number; invoices:number};
export type Performance = {
  hours:SalesPoint[]; unclocked:SalesPoint; groups:SalesGroup[]; customers:SalesGroup[];
  discounts:number; discountedSales:number;
  from:string; to:string; monthly:boolean; totals:SalesPoint; series:SalesPoint[]; products:RankedProduct[];
};
type Row = Record<string,unknown>;
const amount=(v:unknown)=>Number.isFinite(Number(v))?Number(v):0;
const point=(key:string):SalesPoint=>({key,revenue:0,paid:0,due:0,count:0,profit:0,costKnown:true});
export function shiftDay(day:string,offset:number){
  const instant=new Date(day+"T00:00:00Z");
  instant.setUTCDate(instant.getUTCDate()+offset);
  return instant.toISOString().slice(0,10);
}
// Facts carry the same signed quantities, revenue and historic cost flags as the sales report.
// Header settlements belong to an invoice and must never be added once per product.
export function summarizePerformance(from:string,to:string,documents:Row[],facts:Row[],catalog:Row[],categories:Row[]=[]):Performance {
  if(!validInvoiceDay(from)||!validInvoiceDay(to)||from>to||Date.parse(to)-Date.parse(from)>3660*86400000)
    throw new Error("الفترة غير صالحة");
  const monthly=Date.parse(to)-Date.parse(from)>=60*86400000;
  const group=(day:string)=>monthly?day.slice(0,7):day;
  const buckets=new Map<string,SalesPoint>();
  for(let day=from;;day=shiftDay(day,1)){
    const key=group(day);
    if(!buckets.has(key))buckets.set(key,point(key));
    if(day===to)break;
  }
  const hours=Array.from({length:24},(_,i)=>point(String(i).padStart(2,"0")));
  const unclocked=point("unknown");
  const categoryNames=new Map(categories.map(c=>[String(c.id),String(c.name??"")]));
  const categoryIds=new Map(catalog.map(p=>[String(p.id),String(p.categoryId??"")]));
  const customers=new Map<string,SalesGroup>(),groups=new Map<string,SalesGroup>();
  function groupRow(target:Map<string,SalesGroup>,id:string,name:string){
    const row=target.get(id)??{id,name,revenue:0,units:0,invoices:0};
    target.set(id,row);
    return row;
  }
  let discounts=0,discountedSales=0;
  const byInvoice=new Map<string,{bucket:SalesPoint;hour:SalesPoint;customer:SalesGroup;groups:Set<string>;isSale:boolean}>();
  for(const doc of documents){
    if(doc.status!=="posted"||(doc.kind!=="sale"&&doc.kind!=="decant-sale"&&doc.kind!=="return"))continue;
    const day=invoiceEffectiveDay(doc),id=String(doc.id);
    if(day<from||day>to||byInvoice.has(id))continue;
    const bucket=buckets.get(group(day));
    if(!bucket)continue;
    // Group by the invoice day above, then by local clock time. A date alone has no known hour.
    const time=String(doc.occurredAt??"");
    const localHour=/[T ]\d{2}:\d{2}/.test(time)?new Date(time).getHours():NaN;
    const hour=hours[localHour]??unclocked;
    const partyId=String(doc.partyId??"");
    const customer=groupRow(customers,partyId,partyId?String(doc.partyName||partyId):"");
    const isSale=doc.kind==="sale"||doc.kind==="decant-sale";
    byInvoice.set(id,{bucket,hour,customer,groups:new Set(),isSale});
    if(isSale){
      customer.invoices++;
      for(const target of [bucket,hour]){
        target.count++;
        target.paid+=amount(doc.paidTotal);
        target.due+=amount(doc.dueTotal);
      }
      // Count only recorded header reductions. A different list price is not a discount.
      const lines=Array.isArray(doc.lines)?doc.lines as Row[]:[];
      if(doc.total!=null&&Number.isFinite(+doc.total)&&+doc.total>=0&&lines.every(l=>l.lineTotal!=null&&Number.isFinite(+l.lineTotal))){
        const reduction=lines.reduce((sum,l)=>sum+amount(l.lineTotal),0)-Number(doc.total);
        if(reduction>1e-6){discounts+=reduction;discountedSales++}
      }
    }
  }
  const products=new Map<string,RankedProduct>();
  const invoices=new Map<string,Set<string>>();
  const add=(id:string,name:unknown,sku:unknown,archived:boolean)=>{
    const row={id,name:String(name||sku||id),sku:String(sku??""),archived,activity:false,units:0,invoices:0,revenue:0};
    products.set(id,row);
    return row;
  };
  for(const p of catalog)add(String(p.id),p.name,p.sku,!!p.isArchived);
  for(const fact of facts){
    const docId=String(fact.documentId),entry=byInvoice.get(docId);
    if(!entry)continue;
    const revenue=amount(fact.revenue),units=amount(fact.quantity);
    for(const target of [entry.bucket,entry.hour]){
      target.revenue+=revenue;
      if(fact.costKnown===false||fact.profit==null)target.costKnown=false;
      else target.profit+=amount(fact.profit);
    }
    const id=String(fact.productId??"");
    const categoryId=categoryIds.get(id)??"";
    const group=groupRow(groups,categoryId,categoryNames.get(categoryId)??"");
    if(entry.isSale&&!entry.groups.has(categoryId)){
      entry.groups.add(categoryId);
      group.invoices++;
    }
    for(const row of [entry.customer,group]){
      row.revenue+=revenue;row.units+=units;
    }
    if(!id||id==="null"||id==="undefined")continue;
    const p=products.get(id)??add(id,fact.product,fact.sku,true);
    p.activity=true;
    p.units+=units;
    p.revenue+=revenue;
    if(units>0){
      const seen=invoices.get(id)??new Set<string>();
      seen.add(docId);
      invoices.set(id,seen);
      p.invoices=seen.size;
    }
  }
  const totals=point("total"),series=[...buckets.values()];
  for(const b of series){
    totals.count+=b.count;totals.revenue+=b.revenue;totals.paid+=b.paid;totals.due+=b.due;
    totals.profit+=b.profit;totals.costKnown&&=b.costKnown;
  }
  const sorted=(rows:Map<string,SalesGroup>)=>[...rows.values()].filter(r=>r.invoices||r.revenue||r.units)
    .sort((a,b)=>b.revenue-a.revenue||a.name.localeCompare(b.name));
  // Keep inactive categories available for the "without sales" view only.
  for(const c of categories)if(!c.isArchived)groupRow(groups,String(c.id),String(c.name??""));
  return {from,to,monthly,totals,series,hours,unclocked,discounts,discountedSales,groups:[...groups.values()],customers:sorted(customers),products:[...products.values()].filter(p=>!p.archived||p.activity)};
}
export type Ranking = "units"|"invoices"|"revenue";
export function rankProducts(products:RankedProduct[],key:Ranking,mode:"top"|"bottom"|"idle"){
  return products.filter(p=>mode==="idle"?!p.archived&&!p.activity:p.activity&&p[key]>0)
    .sort((a,b)=>(mode==="bottom"?1:-1)*(a[key]-b[key])||a.name.localeCompare(b.name,"ar")||a.id.localeCompare(b.id));
}

export function rankCategories(groups:SalesGroup[],mode:"top"|"bottom"|"idle"){
  return groups.filter(g=>mode==="idle"?!g.invoices&&!g.units&&!g.revenue:g.units>0)
    .sort((a,b)=>(mode==="bottom"?1:-1)*(a.units-b.units)||a.name.localeCompare(b.name,"ar")||a.id.localeCompare(b.id));
}

type Slice={id:string|null;name:string;units:number;revenue:number;tenths:number};
export function productMix(products:RankedProduct[]){
  // Subtract returns per product before ranking. A net credit cannot form a pie slice.
  const rows=rankProducts(products,"units","top");
  const total=rows.reduce((sum,p)=>sum+p.units,0);
  const slices:Slice[]=rows.slice(0,5).map(({id,name,units,revenue})=>({id,name,units,revenue,tenths:0}));
  if(rows.length>5){
    const rest:Slice={id:null,name:"",units:0,revenue:0,tenths:0};
    for(const p of rows.slice(5)){rest.units+=p.units;rest.revenue+=p.revenue}
    slices.push(rest);
  }
  // Distribute the rounding remainder so the legend adds up to exactly 100.0%.
  const fractions=slices.map(s=>{
    const exact=s.units/total*1000;
    s.tenths=Math.floor(exact);
    return {slice:s,remainder:exact-s.tenths};
  }).sort((a,b)=>b.remainder-a.remainder);
  const missing=1000-slices.reduce((sum,s)=>sum+s.tenths,0);
  for(const {slice} of fractions.slice(0,missing))slice.tenths++;
  return {total,slices,rows};
}

export type Period={from:string;to:string};
export function calendarPeriod(year:number,month?:number):Period{
  if(!Number.isInteger(year)||year<1000||year>9999||month!==undefined&&(!Number.isInteger(month)||month<1||month>12))
    throw new RangeError("Invalid calendar selection");
  const start=year+"-"+String(month??1).padStart(2,"0")+"-01";
  return {from:start,to:month==null?year+"-12-31":new Date(Date.UTC(year,month,0)).toISOString().slice(0,10)};
}
export function bestMonth(months:SalesPoint[]){
  return months.reduce<SalesPoint|null>((best,p)=>p.revenue>0&&(!best||p.revenue>best.revenue)?p:best,null);
}
