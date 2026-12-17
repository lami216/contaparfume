import test from "node:test";
import assert from "node:assert/strict";
import { packing, pricePair, normalizeLine, editAmount, split, addMethod, removeMethod, withManualPack, repricePack, restoreEntry, lockPack } from "../app/pack-math.mjs";
import { isReportChange } from "../lib/activity-changes.ts";

const p={pieceCost:8,piecePrice:10,boxCost:160,boxPrice:200,packSize:20};
const accounts=["cash","bank","wallet"].map(id=>({id,isActive:true})).concat({id:"old",isActive:false});
const sale=(quantity,price,extra={})=>packing(p,{quantity,piecePrice:price,...extra},"piecePrice");
const cash={method:"cash",amount:null},bank={method:"bank",amount:null};
test("product prices are reversible and changing size respects the last entered price",()=>{
  assert.deepEqual(pricePair("160",20,true),["8","160"]);
  assert.deepEqual(pricePair("10",20,false),["10","200"]);
  assert.deepEqual(pricePair("160",10,true),["16","160"]);
  assert.deepEqual(pricePair("10",10,false),["10","100"]);
});
test("a single carton, a discounted carton, a single item and 21 pieces have distinct stock effects",()=>{
  assert.equal(sale(1,10).pieces,1);assert.equal(sale(1,200).pieces,20);
  assert.equal(sale(1,185).pieces,20);
  for(const n of [1, 2, 19, 20, 21, 24, 100]){
    assert.deepEqual([sale(n,200).pieces,sale(n,200).amount],[20*n,200*n]);
    assert.deepEqual([sale(n,10).pieces,sale(n,10).amount],[n,10*n]);
    const buy=packing(p,{quantity:n,unitPrice:160},"unitPrice");
    assert.deepEqual([buy.pieces,buy.amount],[n*20,n*160]);
  }
  const m=sale(21,200,{countUnit:"piece"});
  assert.deepEqual([m.boxes,m.rest,m.amount,m.pieces],[1,1,210,21]);
  assert.equal(sale(1,200,{forceUnit:"piece"}).pieces,1);
  assert.equal(sale(2,45).pieces,2);
});
test("a price edit or tier change preserves a committed count unit",()=>{
  const line=lockPack(p,{quantity:"19",piecePrice:"200"},"piecePrice");
  const estimate=(entry)=>packing(p,entry,"piecePrice");
  assert.equal(estimate({...line,quantity:"20"}).pieces,400);
  assert.equal(estimate({...line,piecePrice:"10",forceUnit:undefined}).pieces,380);
  for(const count of [line, {quantity:"2",piecePrice:"10"},withManualPack({},20,1,2)]){
    const base={piecePrice:"10",...count};
    const next=repricePack(p,base,9);
    assert.equal(estimate(next).pieces,estimate(base).pieces);
    assert.equal(estimate(next).amount,estimate(base).pieces*9);
  }
});
test("older entries follow their stored stock effect, including the former boundary",()=>{
  for(const [q,actual] of [[19,380],[20,20],[21,21]]) {
    const old={quantity:actual,unitPrice:10,entry:{quantity:String(q),piecePrice:"200",packSnapshot:{size:20,unit:10,box:200}}};
    const restored=packing({...p,packSize:40},restoreEntry(old,"piecePrice"),"piecePrice");
    assert.equal(restored.pieces,actual);
    assert.equal(restored.amount,actual*10);
  }
  assert.equal(restoreEntry({quantity:20},"piecePrice"),null);
});
test("purchase and sale post normalized pieces and unit cost while retaining entered quantity",()=>{
  const l={quantity:"1",unitPrice:"160"};
  const a=normalizeLine(p,l,"unitPrice");
  assert.deepEqual([a.quantity,a.unitPrice,a.lineTotal],["20","8","160"]);
  assert.equal(l.quantity,"1");
  const custom=editAmount(p,{quantity:"21",piecePrice:"200",countUnit:"piece"},"piecePrice","189");
  assert.equal(custom.piecePrice,"180");assert.equal(normalizeLine(p,custom,"piecePrice").piecePrice,"9");
  const historic={...l,packSnapshot:packing(p,l,"unitPrice").snapshot};
  assert.equal(packing({...p,packSize:40},historic,"unitPrice").pieces,20);
  assert.equal(normalizeLine({},l,"unitPrice"),l);
});
test("mixed counts keep the same stock and amount across the two price bases",()=>{
  for(const [boxes,loose] of [[4,4],[1,2],[2,0],[0,2],[22,1]]){
    const pieces=boxes*20+loose;
    const mixed=withManualPack({},20,boxes,loose);
    for(const [field,unit] of [["piecePrice",10],["unitPrice",8]]){
      for(const [forceUnit,rate] of [["piece",unit],["carton",unit*20]]){
        const result=packing(p,{...mixed,forceUnit,[field]:String(rate)},field);
        assert.deepEqual([result.boxes,result.rest,result.pieces,result.amount],[boxes,loose,pieces,pieces*unit]);
      }
    }
  }
  for(const [boxes,loose] of [[0,0],[1.5,0],[1,-1]])assert.equal(withManualPack({},20,boxes,loose),null);
});
test("split can have three funding accounts plus a residual debt",()=>{
  const draft=addMethod([cash],split(210,[cash],accounts));
  draft[0].amount="100";assert.equal(split(210,draft,accounts).rows[1].amount,110);
  assert.equal(draft[1].method,"");assert.equal(split(210,draft,accounts).reason,"method");
  draft[1].method="bank";
  draft[1].amount="60";const r=split(210,draft,accounts);
  assert.deepEqual([r.paid,r.due,r.needsParty,r.implicit,r.reason],[160,50,true,true,""]);
  const three=addMethod(draft,r);assert.equal(split(210,three,accounts).rows[2].amount,50);
  assert.equal(three[2].method,"");assert.equal(split(210,three,accounts).reason,"method");
  three[2].method="wallet";
  three[2].amount="20";assert.equal(split(210,three,accounts).due,30);
  assert.equal(split(210,removeMethod(three,1),accounts).due,0);
});
test("explicit debt is a tender and never money received",()=>{
  const all=split(100,[{method:"note"}],accounts);
  assert.deepEqual([all.due,all.paid,all.needsParty,all.reason],[100,0,true,""]);
  const partial=split(100,[{...cash,amount:"35"},{method:"note",amount:null}],accounts);
  assert.deepEqual([partial.due,partial.paid,partial.needsParty,partial.reason],[65,35,true,""]);
  assert.equal(split(0.3,[{...cash,amount:"0.1"},bank],accounts).rows[1].amount,0.2);
});
test("payments preserve the exact line total, including a repriced 400/3 invoice",()=>{
  for(const total of [800/3,0.00000001,Number.MAX_SAFE_INTEGER]){
    const r=split(total,[cash],accounts);
    assert.deepEqual([r.reason,r.paid,r.left,r.allocations[0].amount],["",total,0,total]);
  }
  const r=split(800/3,[{...cash,amount:"100"},bank],accounts);
  assert.deepEqual([r.reason,r.paid,r.left,r.rows[1].amount],["",800/3,0,166.6666666666667]);
});
test("invalid, excessive, duplicate and disabled allocations are blocked",()=>{
  for(const [a,b] of [[-1,5],[101,1],[0,100],["",100],["x",2],[40,61]])assert(split(100,[{...cash,amount:a},{...bank,amount:b}],accounts).reason);
  assert(split(100,[{...cash,amount:1},cash],accounts).reason);
  assert(split(100,[{method:"old"}],accounts).reason);
});
test("edits report separates actual recording day from event time and ignores metadata-only updates",()=>{
  const after={kind:"sale",businessDate:"2026-12-12",recordedAt:"2026-12-11T23:58:00Z",recordedDay:"2026-12-12",total:100};
  const row={action:"sale.post",entityType:"document",entityId:"a",changes:[{entityType:"document",entityId:"a",before:null,after}]};
  assert.equal(isReportChange(row),false);
  after.businessDate="2026-12-10";assert(isReportChange(row));
  row.action="sale.update";row.changes[0].before={...after,revision:1,updatedAt:"2026-11-26"};
  assert.equal(isReportChange(row),false);
  after.total=101;assert(isReportChange(row));
  row.action="sale.void";assert(isReportChange(row));
  row.action="party-cash.post";assert.equal(isReportChange(row),false);
});
