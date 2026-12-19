import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { ensureDatabaseSchema, SqliteDatabase } from "../lib/sqlite.ts";
import { activityNotice, activityValues } from "../lib/activity.ts";
import { deliverBatch, disconnectMirror, linkMirror, mirrorBinding, remaining } from "../lib/mirror-outbox.ts";
import { confirmMirror, enroll, serviceConfig, signedText } from "../lib/unified-access.ts";
import { canonicalLicensePayload, verifyLicenseFile } from "../lib/license.ts";

const device="AKD-1111-2222-3333-4444-5555";
const binding={origin:"https://example.invalid",deviceId:device,storeId:"test",shopName:"Synthetic",shopId:"s",keyHash:"h"};
const actor={type:"local",name:"Test"};
const doc={id:"sale",kind:"sale",status:"posted",partyName:"Buyer",total:10,paidTotal:8,dueTotal:2,
  occurredAt:"2026-01-01T01:00:00Z",tenders:[{method:"cash",amount:8,secret:"must-hide"},{method:"note",amount:2}],
  lines:[{description:"Tea",productId:"p",quantity:2,unitPrice:5,grossProfit:4}],note:"must-hide"};
const fixture=t=>{
  const db=new SqliteDatabase(new Database(":memory:"));
  ensureDatabaseSchema(db);t.after(()=>db.close());
  return db;
};
test("0000 is only a route to the standard local signature verifier",async()=>{
  const form=readFileSync(new URL("../app/login/login-form.tsx",import.meta.url),"utf8");
  assert.match(form,/deviceEntry&&username==="0000"&&!password/);
  assert.match(form,/if\(offline\)return <OfflinePanel/);
  const keys=await webcrypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
  const pub=await webcrypto.subtle.exportKey("jwk",keys.publicKey);
  const payload={licenseId:"fixture-001",storeId:"store-001",customerName:"Test",storeName:"Demo",deviceId:device,edition:"desktop",type:"perpetual",issuedAt:"2026-01-01T00:00:00.000Z",notes:""};
  const signature=Buffer.from(await webcrypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},keys.privateKey,new TextEncoder().encode(canonicalLicensePayload(payload)))).toString("base64url");
  const raw=JSON.stringify({schema:"alkarna-license",version:1,keyId:"alkarna-license-v1",algorithm:"ECDSA_P256_SHA256",payload,signature});
  assert.equal(signedText(Buffer.from(raw).toString("base64url")),raw);
  await verifyLicenseFile(signedText(raw),device,{"alkarna-license-v1":pub});
  await assert.rejects(async()=>verifyLicenseFile(signedText(raw.replace("Demo","Fake")),device,{"alkarna-license-v1":pub}));
  await assert.rejects(async()=>verifyLicenseFile(signedText("0000"),device,{"alkarna-license-v1":pub}));
});
test("remote enrollment requires a configured secure origin and explicit authorization",async t=>{
  const original=globalThis.fetch;
  const updates={NODE_ENV:"test",ALKARNA_TEST_DEVICE_ID:device,ALKARNA_DESKTOP:"1",ALKARNA_V7_ORIGIN:binding.origin,ALKARNA_V7_INSTALL_SECRET:randomBytes(32).toString("hex")};
  for(const [k,v] of Object.entries(updates)){
    const old=process.env[k];process.env[k]=v;t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old});
  }
  t.after(()=>{globalThis.fetch=original});
  const cfg=serviceConfig();
  assert.match(cfg.deviceKey,/^[a-f0-9]{64}$/);
  for(const origin of ["http://example.invalid","https://example.invalid/path","https://user@example.invalid"]){
    process.env.ALKARNA_V7_ORIGIN=origin;assert.equal(serviceConfig(),null);
  }
  let status=202,response={status:"pending"},lastBody;
  const localOrigin="http://127.0.0.1:48120";
  let redemption;
  globalThis.fetch=async (url,options)=>{
    if(url===localOrigin+"/v7/pos/start"){
      redemption=JSON.parse(options.body);
      assert.equal(options.redirect,"error");
      return Response.json({ok:true},{headers:{"set-cookie":"ct7_pos=synthetic-cookie-never-returned; HttpOnly"}});
    }
    assert.equal(url,(response.mode==="cloud"?localOrigin:binding.origin)+"/v7/device/login");
    assert.equal(options.redirect,"error");
    const body=JSON.parse(options.body);
    lastBody=body;
    assert.equal(body.deviceId,device);assert.equal(body.deviceKey,cfg.deviceKey);
    return Response.json(response,{status});
  };
  for(const password of ["00001234","1","٠","a"," 9 "]){
    const answer=await enroll(cfg,{username:"00001234",password},true);
    assert.equal(answer.status,202);
    assert.equal(lastBody.username,"00001234");
    assert.equal(lastBody.password,password);
    assert.equal((await answer.json()).password,undefined);
  }
  const creds={username:"demo",password:"sample-only"};
  lastBody=null;
  assert.equal((await enroll(cfg,{...creds,password:""},true)).status,400);
  assert.equal(lastBody,null);
  status=429;
  const limited=await enroll(cfg,creds,true);
  assert.equal(limited.status,429);
  assert.equal((await limited.json()).error,"limited");
  status=202;
  assert.equal((await enroll(cfg,creds,false)).status,202);
  status=403;assert.equal((await enroll(cfg,creds,true)).status,403);
  status=200;response={status:"approved",mode:"cloud",shopId:"cloud-shop",shopName:"Synthetic",ticket:"single-use"};
  const started=await enroll({...cfg,origin:localOrigin},creds,false);
  const cloud=await started.json();
  assert.deepEqual(redemption,{ticket:"single-use",desktop:1,edition:"perfume"});
  assert.match(started.headers.get("set-cookie"),/^conta_session=cloud\.[a-zA-Z0-9_-]+; Path=\/; HttpOnly; SameSite=Strict$/);
  assert.doesNotMatch(started.headers.get("set-cookie"),/synthetic-cookie|single-use/);
  assert.deepEqual(cloud,{status:"cloud"});
  assert.doesNotMatch(JSON.stringify(cloud),/ticket|url|single-use/);
  response={status:"approved",mode:"mirror",shopName:"Synthetic",shopId:"s"};
  assert.equal((await enroll(cfg,creds,false)).status,403);
  const db=fixture(t);
  const offer=await (await enroll(cfg,creds,true)).json();
  assert.equal(offer.status,"confirm");assert.equal(mirrorBinding(db),null);
  assert.equal((await confirmMirror(cfg,db,"expired")).status,409);
});
test("offline operations are queued transactionally, redacted, replayed exactly and removed only on acknowledgement",async t=>{
  const db=fixture(t);
  await db.collection("products").insertOne({id:"p",name:"Tea",packSize:20,stocks:{w:60},note:"must-hide"});
  await db.collection("parties").insertOne({id:"person",name:"Test",phone:"must-hide"});
  await linkMirror(db,binding);
  assert.equal(remaining(db),2);
  await assert.rejects(linkMirror(db,{...binding,shopId:"unrelated"}));
  const add=()=>activityNotice(db,actor,"sale.post","document","sale",null,doc);
  await assert.rejects(db.transaction(async()=>{await add();throw Error("rollback")}));
  assert.equal(remaining(db),2);
  await add();
  await activityNotice(db,actor,"sale.edit","document","sale",doc,{...doc,partyName:"New"});
  await activityNotice(db,actor,"sale.void","document","sale",doc,{...doc,status:"voided"});
  await activityNotice(db,actor,"user.edit","user","secret-user",null,{id:"secret-user",username:"must-hide"});
  assert.equal(remaining(db),5);
  let retry;
  await assert.rejects(deliverBatch(db,binding,async rows=>{retry=JSON.stringify(rows);throw Error("offline")}));
  await assert.rejects(deliverBatch(db,binding,async rows=>[rows[0].id]));
  assert.equal(remaining(db),5);
  await deliverBatch(db,binding,async rows=>{
    assert.equal(JSON.stringify(rows),retry);
    assert.doesNotMatch(retry,/must-hide|secret-user/);
    assert.deepEqual(rows.slice(-3).map(r=>r.action),["create","update","void"]);
    assert.deepEqual(rows[2].tenders,[{method:"cash",amount:8},{method:"note",amount:2}]);
    assert.equal(rows[2].profit,4);
    assert.equal(rows[3].before.party,"Buyer");
    return rows.map(r=>r.id);
  });
  assert.equal(remaining(db),0);
  assert.equal(activityValues("product",{packSize:20}).packSize,20);
  await db.transaction(async()=>disconnectMirror(db));
  assert.equal(mirrorBinding(db),null);
});
test("a single bulk operation can be uploaded in order across the server page boundary",async t=>{
  const db=fixture(t);await linkMirror(db,binding);
  const changes=Array.from({length:55},(_,n)=>({entityType:"product",entityId:"p"+n,before:null,after:{name:"p"+n}}));
  const {appendActivity}=await import("../lib/activity.ts");
  await db.transaction(()=>appendActivity(db,{action:"import",actor,changes,entityType:"product",entityId:"p0",reference:"p0",origin:"imported"}));
  const ids=[];const send=async rows=>{ids.push(...rows.map(r=>r.entityId));return rows.map(r=>r.id)};
  assert.equal(await deliverBatch(db,binding,send),1);assert.equal(ids.length,50);
  assert.equal(await deliverBatch(db,binding,send),0);assert.deepEqual(ids,changes.map(c=>c.entityId));
  db.native.exec("DELETE FROM audit_events");
  assert.equal(mirrorBinding(db),null);
});
