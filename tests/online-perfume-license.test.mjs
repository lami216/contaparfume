import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import {
  getLicenseStatus, installLicense, installOnlineLicense, readInstalledLicense,
  resetLicenseRuntimeState, verifyLicenseFile,
} from "../lib/license.ts";
import { ONLINE_WINDOWS_ISSUER, ONLINE_WINDOWS_PUBLIC_KEY, PUBLIC_LICENSE_KEYS } from "../lib/license-public-key.ts";
import { ensureDatabaseSchema, SqliteDatabase } from "../lib/sqlite.ts";
import { mirrorBinding, disconnectMirror } from "../lib/mirror-outbox.ts";
import { confirmMirror, enroll } from "../lib/unified-access.ts";

// Server-format fixture signed with a disposable test-only key.
// Only the public half is kept, and the production pin must reject these fixtures.
const testKey={"kty":"EC","x":"RHcSmR0CDSTc02cq3w2j5IcLr46Sl2S4ukRFbbgGauM","y":"uxVpZ3yjIzpzF2jaLMQ8Pmmv5WNOkHuqGAKjJot_IBA","crv":"P-256"};
const deviceId="AKD-1122-3344-5566-7788-99AA";
const cfg={origin:"https://shop.invalid",deviceKey:"abcdef".repeat(10)+"1111",keyHash:"test-digest"};
function grant(perpetual=false){
  const payload={
    licenseId:perpetual?"89cada03-b6e0-490e-8403-986a65036713":"4d82b64a-a0ed-4173-be4d-c88e931e9ce9",
    storeId:"SHOP",customerName:"متجر الاختبار",storeName:"متجر الاختبار",deviceId,edition:"desktop",
    type:perpetual?"perpetual":"temporary",durationSeconds:perpetual?null:31536000,
    activationMode:"single-install",notes:"online:perfume",
  };
  const signature=perpetual?"ppuPf1x9H3kjRseotldE-jPe-y8nn4WK90hOR4iDoo3eQEZjukUH5r9JUY5GP3iq9Zgiu5gMClrTLJVElFTBVw":"YAZGOc0gxwLZLloKecZn-UwaMPSD7KwJZl8jB_KULUmbdJkKP7pQ9vgdd4TQ2_G9pRykkyZegCK_qcY9_eMTtg";
  return {schema:"alkarna-license",version:2,keyId:"alkarna-online-windows-v1",algorithm:"ECDSA_P256_SHA256",payload,signature};
}
async function setup(t,packaged=false){
  const dir=await mkdtemp(join(tmpdir(),"online-license-"));
  const environment={NODE_ENV:"test",ALKARNA_DESKTOP:"1",ALKARNA_V7_TRIAL:"0",
    ALKARNA_TEST_DEVICE_ID:deviceId,ALKARNA_USER_DATA:dir,ALKARNA_LICENSE_DISABLE_REGISTRY:"1",
    ALKARNA_LICENSE_STATE_PATH:join(dir,"state-v2.json")};
  if(packaged){
    const userData=join(dir,"AlKarna-Perfume-Trial9");
    Object.assign(environment,{
      ALKARNA_V7_TRIAL:"1",ALKARNA_USER_DATA:userData,
      ALKARNA_DATABASE_PATH:join(userData,"data","alkarna-perfume.sqlite"),
      ALKARNA_LICENSE_STATE_PATH:join(dir,"AlKarna-Perfume-Trial9-Licensing","state-v2.json"),
    });
  }
  resetLicenseRuntimeState();
  for(const [key,value] of Object.entries(environment)){
    const old=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old});
  }
  const original={...ONLINE_WINDOWS_PUBLIC_KEY};
  t.after(async()=>{
    resetLicenseRuntimeState();
    Object.assign(ONLINE_WINDOWS_PUBLIC_KEY,original);
    await rm(dir,{force:true,recursive:true});
  });
  await assert.rejects(installOnlineLicense(JSON.stringify(grant()),"SHOP"));
  Object.assign(ONLINE_WINDOWS_PUBLIC_KEY,testKey);
  const native=new Database(":memory:");
  t.after(()=>native.close());
  ensureDatabaseSchema(native);
  const db=new SqliteDatabase(native);
  let shopId="SHOP",licenseText=JSON.stringify(grant());
  t.mock.method(globalThis,"fetch",async (url,req)=>{
    assert.equal(url,cfg.origin+"/v7/device/login");
    const body=JSON.parse(req.body);
    assert.equal(body.platform,"perfume");
    assert.equal(body.deviceId,deviceId);
    assert.equal(body.onlineIssuer,"alkarna-online-windows-v1");
    return Response.json({status:"approved",mode:"mirror",shopId,shopName:"متجر الاختبار",licenseText});
  });
  async function request(id="SHOP",text=JSON.stringify(grant())){
    shopId=id;licenseText=text;
    const reply=await (await enroll(cfg,{username:"test",password:"synthetic"},true)).json();
    assert.equal(reply.status,"confirm");
    assert.equal(reply.licenseText,undefined);
    return reply.token;
  }
  return {db,request};
}

test("packaged perfume manager enrollment validates the profile and retains its official license offline",async t=>{
  const {db,request}=await setup(t,true);
  const path=process.env.ALKARNA_DATABASE_PATH;
  try{
    process.env.ALKARNA_DATABASE_PATH=join(process.env.ALKARNA_USER_DATA,"data","different.sqlite");
    assert.equal((await confirmMirror(cfg,db,await request())).status,402);
    assert.equal(await readInstalledLicense(),null);
    assert.equal(mirrorBinding(db),null);
  }finally{process.env.ALKARNA_DATABASE_PATH=path}
  assert.equal((await confirmMirror(cfg,db,await request())).status,200);
  resetLicenseRuntimeState();
  const status=await getLicenseStatus();
  assert.equal(status.valid,true);
  assert.equal(status.license.onlineIssuer,ONLINE_WINDOWS_ISSUER);
  assert.equal(mirrorBinding(db).shopId,"SHOP");
});

for(const perpetual of [false,true])test("approved perfume workstation "+(perpetual?"perpetual":"annual")+" survives offline restart and rejects replay",async t=>{
  const {db,request}=await setup(t);
  const text=JSON.stringify(grant(perpetual));
  const token=await request("SHOP",text);
  assert.equal(await readInstalledLicense(),null);
  assert.equal((await confirmMirror(cfg,db,token)).status,200);
  assert.equal(mirrorBinding(db).storeId,"SHOP");
  assert.equal((await confirmMirror(cfg,db,token)).status,409);
  assert.equal(await readInstalledLicense(),text);
  resetLicenseRuntimeState();
  const status=await getLicenseStatus();
  assert.equal(status.valid,true);
  assert.equal(status.license.onlineIssuer,ONLINE_WINDOWS_ISSUER);
  assert.equal(status.license.durationSeconds,perpetual?null:31536000);
  await assert.rejects(installOnlineLicense(text,"SHOP"),{code:"LICENSE_ALREADY_USED"});
  assert.equal((await confirmMirror(cfg,db,await request("SHOP",JSON.stringify(grant(!perpetual))))).status,200);
  assert.equal(await readInstalledLicense(),text);
  disconnectMirror(db);
  assert.equal((await confirmMirror(cfg,db,await request("OTHER"))).status,409);
  assert.equal(mirrorBinding(db),null);
  assert.equal(await readInstalledLicense(),text);
});

test("missing and wrong-shop grants fail before installation or upload",async t=>{
  const {db,request}=await setup(t);
  for(const token of [await request("OTHER"),await request("SHOP","")]){
    assert.equal((await confirmMirror(cfg,db,token)).status,402);
    assert.equal(mirrorBinding(db),null);
    assert.equal(await readInstalledLicense(),null);
  }
  assert.equal((await confirmMirror(cfg,db,await request())).status,200);
});

test("manual imports cannot claim the online issuer and online approval enforces its own scope",async t=>{
  await setup(t);
  const doc=grant(),text=JSON.stringify(doc);
  await assert.rejects(verifyLicenseFile(text,deviceId,{[ONLINE_WINDOWS_ISSUER]:testKey}));
  await assert.rejects(installLicense(text));
  for(const patch of [{keyId:"alkarna-v7-trial"},{keyId:"alkarna-license-v2"},{version:1},{algorithm:"other"},{schema:"other"}])
    await assert.rejects(installOnlineLicense(JSON.stringify({...doc,...patch}),"SHOP"));
  for(const patch of [{notes:"online:windows"},{notes:""},{extra:"x"},{edition:"mobile"},{activationMode:"other"},
      {type:"perpetual"},{durationSeconds:30*86400},{durationSeconds:0},{storeName:"tamper"}])
    await assert.rejects(installOnlineLicense(JSON.stringify({...doc,payload:{...doc.payload,...patch}}),"SHOP"));
  process.env.ALKARNA_TEST_DEVICE_ID="AKD-0000-0000-0000-0000-0000";
  await assert.rejects(installOnlineLicense(text,"SHOP"),/جهاز آخر/);
  process.env.ALKARNA_TEST_DEVICE_ID=deviceId;
  process.env.ALKARNA_DESKTOP="0";
  await assert.rejects(installOnlineLicense(text,"SHOP"));
  assert.equal(await readInstalledLicense(),null);
});

test("linking preserves a valid legacy file license and its independent store ID",async t=>{
  const {db,request}=await setup(t);
  // The signature covers the V2 payload. Simulate a previously installed manual
  // license with the fixture's public verifier in this isolated process only.
  const manualKey=PUBLIC_LICENSE_KEYS["alkarna-license-v2"];
  const original={...manualKey};
  t.after(()=>Object.assign(manualKey,original));
  Object.assign(manualKey,testKey);
  const text=JSON.stringify({...grant(true),keyId:"alkarna-license-v2"});
  await installLicense(text);
  const token=await request("OTHER","");
  assert.equal((await confirmMirror(cfg,db,token)).status,200);
  assert.equal(await readInstalledLicense(),text);
  assert.equal(mirrorBinding(db).shopId,"OTHER");
  assert.equal(mirrorBinding(db).storeId,"SHOP");
});

test("a previously uploaded V2 license can still activate on approval, with its own store ID",async t=>{
  const {db,request}=await setup(t);
  const manualKey=PUBLIC_LICENSE_KEYS["alkarna-license-v2"];
  const original={...manualKey};
  t.after(()=>Object.assign(manualKey,original));
  Object.assign(manualKey,testKey);
  const doc={...grant(true),keyId:"alkarna-license-v2"};
  for(const bad of [
    {...doc,keyId:"alkarna-v7-trial"},
    {...doc,keyId:"alkarna-license-v1",version:1},
    {...doc,signature:Buffer.alloc(64).toString("base64url")},
    {...doc,payload:{...doc.payload,storeId:"OTHER"}},
  ]){
    const token=await request("OTHER",JSON.stringify(bad));
    assert.equal((await confirmMirror(cfg,db,token)).status,402);
    assert.equal(mirrorBinding(db),null);
    assert.equal(await readInstalledLicense(),null);
  }
  const token=await request("OTHER",Buffer.from(JSON.stringify(doc)).toString("base64url"));
  assert.equal((await confirmMirror(cfg,db,token)).status,200);
  assert.equal(await readInstalledLicense(),JSON.stringify(doc));
  assert.equal(mirrorBinding(db).shopId,"OTHER");
  assert.equal(mirrorBinding(db).storeId,"SHOP");
});
