import { createHash,randomUUID } from "node:crypto";
import type { SqliteDatabase } from "./sqlite.ts";
import { invoiceEffectiveDay, validInvoiceDay } from "./invoice-dates.ts";
import type { ActivityRow, ActivityValues } from "../app/activity-types.ts";

type Row=ActivityValues;
type Kind="sale"|"purchase"|"return"|"expense"|"product"|"party"|"payment"|"stock"|"transfer"|"other";
export type Binding={origin:string;deviceId:string;shopId:string;shopName:string;storeId:string;keyHash:string};
const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const name=(x:unknown,n=250)=>typeof x==="string"||typeof x==="number"?String(x).trim().slice(0,n):"";
const amount=(x:unknown)=>typeof x==="number"&&Number.isFinite(x)?x:undefined;
// Restored stock fields sometimes contain decimal strings.
const stockAmount=(value:unknown)=>amount(typeof value==="string"&&/^[+-]?\d+(?:\.\d+)?$/.test(value.trim())?Number(value):value)??0;
const identifier=(x:string)=>x.length>160?hash(x):x;
const linesOf=(v:unknown)=>Array.isArray(v)?v.filter((x):x is Row=>!!x&&typeof x==="object"):[];
function kind(type:string,row:Row):Kind{
  if(type==="product"||type==="party")return type;
  if(type!=="document")return "other";
  switch(row.kind){
    case "decant-sale":return "sale";
    case "decant-purchase":return "purchase";
    case "perfume-split":case "perfume-transfer":return "stock";
    case "sale":case "return":case "expense":case "purchase":case "payment":case "transfer":return row.kind;
    case "adjustment":case "inventory":case "opening":case "stock-transfer":return "stock";
    case "account-transfer":return "transfer";
    case "settlement":case "offset":return "payment";
    default:return "other";
  }
}
// The journal does not include credentials but may contain phone numbers, notes
// and addresses. Build a second, narrower projection before crossing the device.
function project(row:Row,entityType:string,category:(id:string)=>string){
  const lines=linesOf(row.lines);
  const stocks=row.stocks&&typeof row.stocks==="object"?Object.values(row.stocks):null;
  const day=validInvoiceDay(row.businessDate)??validInvoiceDay(invoiceEffectiveDay(row));
  const tenders=linesOf(row.tenders).filter(t=>name(t.method)&&amount(t.amount)!=null);
  const key=kind(entityType,row);
  const operation=name(row.perfumeConversionType||row.perfumeStockOperationType||row.perfumeSaleMode||row.kind||entityType);
  const split=operation==="perfume-split",recombine=operation==="perfume-recombine";
  const outgoing=lines.find(l=>Number(l.quantity)<0),incoming=lines.find(l=>Number(l.quantity)>0);
  const sourceProductId=name(row.sourceProductId||(split&&outgoing?.productId));
  const decantProductId=name(row.decantProductId||(split&&incoming?.productId)||(recombine&&outgoing?.productId));
  const partialProductId=name(row.partialProductId||(recombine&&incoming?.productId));
  const measure=(unit:unknown)=>unit==="ml"?"ml":unit==="portion"?"portion":"piece";
  const quantityUnit=key==="product"&&row.perfumeForm==="decant"&&row.perfumeStockUnit!=="ml"
    ?"portion":measure(row.perfumeStockUnit??row.quantityUnit);
  const lineUnit=(l:Row)=>{
    if(l.quantityUnit)return measure(l.quantityUnit);
    if(key==="stock"&&name(l.productId)&&[sourceProductId,partialProductId,name(row.bottleProductId)].includes(name(l.productId)))return "piece";
    if(key==="stock"&&quantityUnit==="ml")return "ml";
    if(key==="stock"&&decantProductId&&name(l.productId)===decantProductId)return "portion";
    // Quantity is the billed count, not the volume taken from the liquid lot.
    if(row.kind==="decant-sale"&&l.liquidQuantityMl==null&&l.bottleProductId)return "portion";
    return "piece";
  };
  const liquidLines=lines.filter(l=>amount(l.liquidQuantityMl)!=null);
  const usedBottles=lines.filter(l=>amount(l.bottleQuantity)!=null);
  const profitKnown=(key==="sale"||key==="return")&&lines.length>0&&lines.every(l=>{
    if(amount(l.grossProfit)==null)return false;
    // Some retired returns included the full invoice line with a partial profit.
    return key!=="return"||amount(l.costAtSale)==null||amount(l.lineTotal)==null||
      Math.abs(Number(l.grossProfit)-(Number(l.lineTotal)-Number(l.quantity)*Number(l.costAtSale)))<1e-6;
  });
  return {
    edition:"perfume",operation,quantityUnit,
    perfumeForm:name(row.perfumeForm),parentProductId:name(row.parentProductId||row.partialSourceProductId),
    sourceProductId,decantProductId,partialProductId,bottleProductId:name(row.bottleProductId),
    decantSizeMl:amount(row.perfumeBottleVolumeMl??row.decantSizeMl),decantPriceBasisMl:amount(row.decantPriceBasisMl),
    partialVolumeMl:amount(row.partialVolumeMl),
    liquidQuantityMl:amount(row.liquidQuantityMl)??(liquidLines.length?liquidLines.reduce((n,l)=>n+Number(l.liquidQuantityMl),0):undefined),
    bottleQuantity:amount(row.bottleQuantity)??(usedBottles.length?usedBottles.reduce((n,l)=>n+Number(l.bottleQuantity),0):undefined),
    number:name(row.number),label:name(row.name||row.title||row.expenseCategoryName||row.kind||entityType),
    party:name(row.partyName),warehouse:name(row.warehouseName),method:name(row.paymentMethod||row.paymentAccountName),
    ...(row.fromAccountId&&row.toAccountId?{fromMethod:name(row.fromAccountId,160),toMethod:name(row.toAccountId,160)}:{}),
    ...((row.partyCashDirection==="in"||row.partyCashDirection==="out")?{direction:row.partyCashDirection}:{}),
    ...(row.overnightPosting?{lateEntry:true}:{}),
    ...(typeof row.dayCutoff==="string"&&/^([01]\d|2[0-3]):[0-5]\d$/.test(row.dayCutoff)?{dayCutoff:row.dayCutoff}:{}),
    ...(typeof row.recordedAt==="string"&&Number.isFinite(Date.parse(row.recordedAt))?{recordedAt:new Date(row.recordedAt).toISOString()}:{}),
    ...(day?{day}:{}),total:amount(row.total??row.amount),paid:amount(row.paidTotal),due:amount(row.dueTotal),
    price:amount(row.piecePrice),cost:amount(row.pieceCost),packSize:amount(row.packSize),balance:amount(row.net??row.balance),
    sku:name(row.sku),category:key==="product"?category(name(row.id)):"",
    stock:stocks?.reduce<number>((sum,x)=>sum+stockAmount(x),0),
    ...(profitKnown?{profit:lines.reduce((sum,l)=>sum+Number(l.grossProfit),0)}:{}),
    ...(tenders.length?{tenders:tenders.map(t=>({method:name(t.method,160),amount:t.amount}))}:{}),
    ...(lines.length?{lines:lines.map(l=>({
      name:name(l.description||l.name||l.productId)||"—",productId:name(l.productId),quantity:amount(l.quantity)??0,
      unitPrice:amount(l.unitPrice)??0,lineTotal:amount(l.lineTotal),cost:amount(l.costAtSale),category:category(name(l.productId)),
      packSize:amount(l.packSize),boxes:amount(l.boxes),pieces:amount(l.pieces),
      quantityUnit:lineUnit(l),liquidQuantityMl:amount(l.liquidQuantityMl),fillMl:amount(l.fillMl),
      bottleQuantity:amount(l.bottleQuantity),bottleProductId:name(l.bottleProductId),bottleProductName:name(l.bottleProductName)
    }))}:{})
  };
}
export function toMirrorEvents(event:ActivityRow,category:(id:string)=>string=()=>""){
  return event.changes.flatMap(({entityType,entityId,before,after},index)=>{
    if(entityType==="user"||entityType==="session"||!entityId||(!before&&!after))return [];
    const current=after??before!;
    const action=!after||after.isArchived===true||after.isDeleted===true?"delete":after.status==="voided"?"void":before?"update":"create";
    return [{
      id:identifier(event.id+"."+index),entityId:identifier(entityId),at:event.recordedAt,
      actor:name(event.actor?.name,160),kind:kind(entityType,current),action,
      ...project(current,entityType,category),
      ...(before?{before:project(before,entityType,category)}:{})
    }];
  });
}

const ready=(db:SqliteDatabase)=>!!db.native.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='v7_binding'").get();
export function mirrorBinding(db:SqliteDatabase){
  if(!ready(db))return null;
  const row=db.native.prepare("SELECT binding FROM v7_binding WHERE id=1").get() as {binding:string}|undefined;
  return row?JSON.parse(row.binding) as Binding:null;
}
export function disconnectMirror(db:SqliteDatabase){
  if(ready(db)) db.native.exec("DELETE FROM v7_binding; DELETE FROM v7_outbox;");
}
export function remaining(db:SqliteDatabase){
  if(!ready(db))return 0;
  return (db.native.prepare("SELECT count(*) AS n FROM v7_outbox").get() as {n:number}).n;
}
// These device-local tables are deliberately outside business backup/restore.
// Attach and enqueue atomically, including offline activity committed after enrollment.
export async function linkMirror(db:SqliteDatabase,binding:Binding){
  await db.transaction(async()=>{
    db.native.exec(`
      CREATE TABLE IF NOT EXISTS v7_binding(id INTEGER PRIMARY KEY CHECK(id=1), binding TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS v7_outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT UNIQUE NOT NULL, payload TEXT);
      CREATE TRIGGER IF NOT EXISTS v7_after_activity AFTER INSERT ON audit_events
        WHEN EXISTS(SELECT 1 FROM v7_binding) AND json_extract(NEW.data_json,'$.action')='activity.operation'
          AND json_extract(NEW.data_json,'$.status')='committed' AND json_extract(NEW.data_json,'$.entityType') NOT IN ('session','user')
        BEGIN INSERT OR IGNORE INTO v7_outbox(key) VALUES(NEW.record_key); END;
      CREATE TRIGGER IF NOT EXISTS v7_on_restore AFTER DELETE ON audit_events
        WHEN EXISTS(SELECT 1 FROM v7_binding) AND json_extract(OLD.data_json,'$.action')='activity.operation'
        BEGIN DELETE FROM v7_binding; DELETE FROM v7_outbox; END;
    `);
    const active=mirrorBinding(db);
    if(active){
      if(active.shopId!==binding.shopId||active.origin!==binding.origin||active.deviceId!==binding.deviceId||
         active.keyHash!==binding.keyHash||active.storeId!==binding.storeId)throw Error("Disconnect the previous store first");
      return;
    }
    db.native.prepare("INSERT INTO v7_binding VALUES(1,?)").run(JSON.stringify(binding));
    // Older invoices and products may predate the transaction journal.
    const seen=new Set<string>(),lastProducts=new Map<string,Row|null>();
    for(const row of db.native.prepare("SELECT data_json FROM audit_events WHERE json_extract(data_json,'$.action')='activity.operation' AND json_extract(data_json,'$.status')='committed' ORDER BY rowid").iterate() as Iterable<{data_json:string}>){
      const event=JSON.parse(row.data_json) as ActivityRow;
      for(const change of event.changes??[]){
        seen.add(change.entityType+":"+change.entityId);
        if(change.entityType==="product")lastProducts.set(change.entityId,change.after);
      }
    }
    const insert=db.native.prepare("INSERT OR IGNORE INTO v7_outbox(key,payload) VALUES(?,?)");
    const category=categoryReader(db);
    // Release each SQLite cursor before writing the queue. A live .iterate()
    // cursor on better-sqlite3 holds the connection busy during insert.run().
    function* sourceRows(table:string){
      const page=db.native.prepare("SELECT rowid,data_json FROM "+table+" WHERE rowid>? ORDER BY rowid LIMIT 100");
      let cursor=0;
      for(;;){
        const batch=page.all(cursor) as {rowid:number;data_json:string}[];
        if(!batch.length)return;
        yield* batch;
        cursor=batch[batch.length-1].rowid;
      }
    }
    for(const type of ["product","party","document"] as const){
      const table=type==="party"?"parties":type+"s";
      for(const row of sourceRows(table)){
        const after=JSON.parse(row.data_json) as Row,entityId=name(after.id,512);
        if(!entityId||seen.has(type+":"+entityId)||type==="document"&&!["posted","voided"].includes(String(after.status)))continue;
        const id="initial-"+hash(binding.storeId+":"+type+":"+entityId);
        const stamp=Date.parse(name(after.recordedAt||after.createdAt||after.occurredAt));
        const recordedAt=Number.isFinite(stamp)?new Date(stamp).toISOString():new Date().toISOString();
        const events=toMirrorEvents({id,sequence:0,action:"initial",reference:"",actor:{type:"system",name:"الرصيد السابق"},
          origin:"imported",recordedAt,entityType:type,entityId,changes:[{entityType:type,entityId,before:null,after}]},category);
        insert.run(id,JSON.stringify(events));
      }
    }
    db.native.exec(`INSERT OR IGNORE INTO v7_outbox(key)
      SELECT record_key FROM audit_events WHERE json_extract(data_json,'$.action')='activity.operation'
        AND json_extract(data_json,'$.status')='committed' AND json_extract(data_json,'$.entityType') NOT IN ('session','user')
      ORDER BY rowid`);
    // A journal imported from older editions can predate lot fields or the last
    // stock correction. Reconcile only stale products after the history, without
    // inventing a purchase or applying any sale to the balance a second time.
    for(const row of sourceRows("products")){
      const product=JSON.parse(row.data_json) as Row,entityId=name(product.id,512);
      if(!lastProducts.has(entityId))continue;
      const before=lastProducts.get(entityId),current=project(product,"product",category);
      if(before&&Boolean(before.isArchived)===Boolean(product.isArchived)&&
        JSON.stringify(project(before,"product",category))===JSON.stringify(current))continue;
      const id="snapshot-"+randomUUID();
      const event={...current,id,entityId:identifier(entityId),at:new Date().toISOString(),kind:"product",
        operation:"inventory-snapshot",action:product.isArchived?"delete":"update",actor:"مطابقة المخزون"};
      insert.run(id,JSON.stringify([event]));
    }
  });
}
function categoryReader(db:SqliteDatabase){
  const find=db.native.prepare("SELECT json_extract(c.data_json,'$.name') AS label FROM products p JOIN product_categories c ON c.record_key=json_extract(p.data_json,'$.categoryId') WHERE p.record_key=?");
  return (id:string)=>name((find.get(id) as {label:string}|undefined)?.label);
}
type Event=ReturnType<typeof toMirrorEvents>[number];
export async function deliverBatch(db:SqliteDatabase,binding:Binding,post:(events:Event[])=>Promise<string[]>){
  const packed:{seq:number;events:Event[];sent:number}[]=[];
  const events:Event[]=[];
  const same=()=>JSON.stringify(mirrorBinding(db))===JSON.stringify(binding);
  // Freeze the exact payload before calling the network, including category names.
  await db.transaction(async()=>{
    if(!same())throw Error("Binding changed");
    const next=db.native.prepare("SELECT q.seq,q.payload,a.data_json FROM v7_outbox q LEFT JOIN audit_events a ON a.record_key=q.key ORDER BY q.seq LIMIT 50").all() as {seq:number;payload:string|null;data_json:string|null}[];
    const update=db.native.prepare("UPDATE v7_outbox SET payload=? WHERE seq=?");
    const category=categoryReader(db);
    let bytes=0;
    for(const item of next){
      if(!item.payload&&!item.data_json)throw Error("Journal entry missing");
      const rows:Event[]=item.payload?JSON.parse(item.payload):toMirrorEvents(JSON.parse(item.data_json!),category);
      if(!item.payload)update.run(JSON.stringify(rows),item.seq);
      const batch={seq:item.seq,events:rows,sent:0};
      packed.push(batch);
      for(const row of rows){
        bytes+=Buffer.byteLength(JSON.stringify(row))+1;
        if(bytes>1_950_000||events.length===50)break;
        events.push(row);
        batch.sent++;
      }
      if(batch.sent<rows.length||events.length===50)break;
    }
  });
  if(events.length){
    const accepted=new Set(await post(events));
    if(!events.every(e=>accepted.has(e.id)))throw Error("Incomplete acknowledgement");
  }
  return db.transaction(async()=>{
    if(!same())return 0;
    for(const item of packed){
      if(item.sent===item.events.length)db.native.prepare("DELETE FROM v7_outbox WHERE seq=?").run(item.seq);
      else if(item.sent)db.native.prepare("UPDATE v7_outbox SET payload=? WHERE seq=?").run(JSON.stringify(item.events.slice(item.sent)),item.seq);
    }
    if(!events.length&&packed.some(r=>r.events.length))throw Error("Event too large");
    return remaining(db);
  });
}
