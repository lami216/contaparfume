// Quantities are posted as pieces. The operator's entry is kept separately for re-opening.
export const round = x => Number(Number(x).toFixed(6));
export const decimal = x => x === "" ? "" : String(round(x));
export function pricePair(amount, size, fromBox) {
  if (!(size >= 2) || amount === "") return fromBox ? ["", amount] : [amount, ""];
  return fromBox ? [decimal(+amount/size), amount] : [amount, decimal(+amount*size)];
}
export function packing(product, line, field) {
  const size = +(line.packSnapshot?.size ?? product?.packSize ?? 0);
  const q = +line.quantity, price = +line[field];
  const sale = field === "piecePrice";
  const unit = +(line.packSnapshot?.unit ?? (sale ? product?.piecePrice : product?.lastPurchaseCost ?? product?.pieceCost));
  const box = +(line.packSnapshot?.box ?? ((sale ? product?.boxPrice : product?.boxCost) || unit*size));
  const enabled = Number.isInteger(size) && size>1;
  // Prefer the nearer reference. Neither the quantity nor the price tier is a unit.
  const inferred = enabled && price>0 && box>unit && unit>0 && Math.abs(price-box)<Math.abs(price-unit);
  const byBox = enabled && (line.forceUnit ? line.forceUnit!=="piece" : inferred);
  const breakdown=line.manualPack;
  const countBoxes = enabled && (line.countUnit ? line.countUnit==="carton" : !breakdown && byBox);
  const pieces = countBoxes ? q*size : q;
  const manual=enabled && breakdown?.size===size && breakdown.boxes*size+breakdown.loose===pieces;
  const unitPrice = byBox ? price/size : price;
  const amount = round(line.lineTotal !== undefined ? +line.lineTotal : countBoxes && byBox ? q*price : pieces*unitPrice);
  return {size,enabled,byBox,countBoxes,manual,pieces,unitPrice,amount,
    boxes:manual?breakdown.boxes:enabled?Math.floor(pieces/size):0,
    rest:manual?breakdown.loose:enabled?round(pieces%size):pieces, snapshot:{size,unit,box}};
}
export function lockPack(product,line,field) {
  const p=packing(product,line,field);
  if(!p.enabled)return line;
  return {...line, countUnit:p.countBoxes?"carton":"piece",forceUnit:p.byBox?"carton":"piece",
    packSnapshot:p.snapshot, priceTouched:false};
}
// Re-open using the recorded quantity, never today's packaging or a new guess.
export function restoreEntry(saved,field){
  const line=saved.entry;
  if(!line)return null;
  const size=+line.packSnapshot?.size;
  const boxes=size>1 && +line.quantity*size===+saved.quantity;
  const cartonPrice=size>1 && Math.abs(+line[field]/size-saved.unitPrice)<Math.abs(+line[field]-saved.unitPrice);
  return {...line,countUnit:boxes?"carton":"piece",forceUnit:cartonPrice?"carton":"piece",
    priceTouched:false,packSnapshot:line.packSnapshot??{size:0}};
}
export function repricePack(product,line,unitRate) {
  const current=lockPack(product,line,"piecePrice");
  const plan=packing(product,current,"piecePrice");
  return {...current, piecePrice:decimal(plan.byBox?+unitRate*plan.size:+unitRate),
    lineTotal:undefined,lineTotalAwaitingQuantity:undefined};
}
export function incrementPack(product,line,field){
  const next=lockPack(product,line,field);
  const quantity=String(+line.quantity+1);
  const split=next.manualPack;
  return {...next,quantity,manualPack:split?{...split, [next.countUnit==="carton"?"boxes":"loose"]:
    (next.countUnit==="carton"?split.boxes:split.loose)+1}:undefined,
    lineTotal:undefined,lineTotalAwaitingQuantity:undefined};
}
export function withManualPack(line, size, full, singles) {
  const boxes=+full, loose=+singles, pieces=boxes*size+loose;
  if(!Number.isSafeInteger(size)||size<2||!Number.isSafeInteger(boxes)||!Number.isSafeInteger(loose)||
    boxes<0||loose<0||!Number.isSafeInteger(pieces)||pieces<=0) return null;
  const whole=boxes>0&&loose===0;
  return {...line,quantity:String(whole?boxes:pieces),manualPack:{size,boxes,loose},
    countUnit:whole?"carton":"piece",priceTouched:false,
    forceUnit:line.forceUnit==="boxes"?"carton":line.forceUnit,
    lineTotal:undefined,lineTotalAwaitingQuantity:undefined,lineTotalMode:"exact"};
}
export function normalizeLine(product,line,field) {
  const p=packing(product,line,field);
  if(!p.enabled) return line;
  const rate=p.pieces>0 && Math.abs(p.unitPrice*p.pieces-p.amount)>Number.EPSILON*4*Math.abs(p.amount)
    ?p.amount/p.pieces:p.unitPrice;
  return {...line,quantity:String(p.pieces),[field]:String(rate),
    lineTotalMode:"exact",lineTotal:String(p.amount)};
}
export function editAmount(product,line,field,value) {
  const plan=packing(product,line,field);
  if(!plan.enabled || !(plan.pieces>0))return null;
  const divisor=plan.byBox?plan.pieces/plan.size:plan.pieces;
  return {...lockPack(product,line,field), lineTotal:value, lineTotalMode:"exact", [field]:value===""?"":String(+value/divisor),
    forceUnit:line.forceUnit || (plan.byBox?"carton":"piece")};
}
// Match the invoice's decimal sum, including exact totals with more than six
// decimal places. A display or carton conversion must never round a payment.
function paymentParts(value) {
  const [mantissa, exponent="0"]=String(Number.isFinite(value)?value:0).split("e");
  return { amount:BigInt(mantissa.replace(".","")), places:(mantissa.split(".")[1]?.length??0)-Number(exponent) };
}
export function split(total, draft, accounts) {
  const choices = accounts.filter(a=>a.isActive && !a.isArchived).map(a=>a.id).concat("note");
  const multi=draft.length>1;
  const parts=[total,...draft.map(item=>Number(item.amount))].map(paymentParts);
  const scale=Math.max(0,...parts.map(p=>p.places));
  const [initial,...amounts]=parts.map(p=>p.amount*(10n**BigInt(scale-p.places)));
  const asNumber=value=>Number(String(value)+"e-"+scale);
  let remaining=initial, received=0n, credit=0n, reason="";
  const seen=new Set();
  const rows=draft.map(({method,amount},i)=>{
    const auto=!multi || (amount==null && i===draft.length-1);
    const portion=auto?(remaining>0n?remaining:0n):amounts[i];
    const text=auto?String(asNumber(portion)):String(amount??"");
    const value=+text;
    if(!choices.includes(method)) reason ||= "method";
    else if(seen.has(method)) reason ||= "duplicate";
    else if(!Number.isFinite(value)||value<=0||value>Number.MAX_SAFE_INTEGER) reason ||= "amount";
    seen.add(method);
    remaining-=portion;
    if(choices.includes(method)&&Number.isFinite(value)&&value>0){
      if(method==="note") credit+=portion;
      else received+=portion;
    }
    return {method,amount:value,text,auto};
  });
  const left=asNumber(remaining),paid=asNumber(received);
  if(left<0) reason="over";
  if(!(total>0) || !Number.isFinite(total)||total>Number.MAX_SAFE_INTEGER)reason="total";
  const implicit=multi && left>0 && !seen.has("note") && !reason;
  if(left>0&&!implicit) reason ||= "missing";
  const outstanding=credit+(implicit?remaining:0n);
  const due=asNumber(outstanding);
  const unassigned=Math.max(0,asNumber(initial-received-outstanding));
  const allocations=rows.map(({method,amount})=>({method,amount}));
  if(implicit)allocations.push({method:"note",amount:left});
  const needsParty=seen.has("note") || implicit;
  return {multi,rows,paid,due,implicit,left,needsParty,allocations,reason,choices,unassigned};
}
export function addMethod(draft, result) {
  if(draft.length>=result.choices.length)return draft;
  const next=draft.map(a=>({...a,amount:a.amount??""}));
  return [...next,{method:"",amount:null}];
}
export function removeMethod(rows,index){
  const next=rows.filter((_,i)=>i!==index);
  if(next.length)next[next.length-1]={...next.at(-1),amount:null};
  return next;
}
