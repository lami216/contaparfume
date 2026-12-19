import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { POST } from "../app/api/unified/route.ts";
import { createSession, getPrincipalFromRequest, hashPassword } from "../lib/auth.ts";
import { getDatabase, closeDatabase } from "../lib/sqlite.ts";
import { getLicenseStatus, resetLicenseRuntimeState } from "../lib/license.ts";
import { ONLINE_WINDOWS_ISSUER, ONLINE_WINDOWS_PUBLIC_KEY } from "../lib/license-public-key.ts";
import { mirrorBinding, remaining } from "../lib/mirror-outbox.ts";
import { loginPreference, rememberLogin } from "../lib/login-preference.ts";

const origin="http://127.0.0.1:47210",deviceId="AKD-1122-3344-5566-7788-99AA";
const credentials={username:"synthetic",password:"never-saved"};
function post(action,data={},cookie=""){
  return POST(new Request(origin+"/api/unified",{method:"POST",headers:{
    "content-type":"application/json",origin,host:new URL(origin).host,cookie,
  },body:JSON.stringify({action,...data})}));
}
const cookie=response=>response.headers.get("set-cookie")?.split(";")[0]??"";
const principal=cookie=>getPrincipalFromRequest(new Request(origin,{headers:{cookie}}));
const localSession=user=> "conta_session="+createSession({principalType:"user",userId:user.id});
const manager={id:"first-manager",username:"first",usernameNormalized:"first",owner:false,isActive:true,
  passwordHash:hashPassword("test-only"),permissions:["settings.users.manage","settings.backup.manage","pos.view"]};
async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),"shop-session-"));
  const env={NODE_ENV:"test",ALKARNA_DESKTOP:"1",ALKARNA_TEST_DEVICE_ID:deviceId,ALKARNA_USER_DATA:dir,
    ALKARNA_DATABASE_PATH:join(dir,"data","synthetic.sqlite"),ALKARNA_V7_TRIAL:"0",ALKARNA_LICENSE_DISABLE_REGISTRY:"1",
    ALKARNA_LICENSE_STATE_PATH:join(dir,"license-test.json"),ALKARNA_DESKTOP_TOKEN:randomUUID(),
    ALKARNA_V7_INSTALL_SECRET:randomBytes(32).toString("hex"),ALKARNA_V7_ORIGIN:"https://shop.invalid"};
  closeDatabase();
  resetLicenseRuntimeState();
  for(const [key,value] of Object.entries(env)){
    const old=process.env[key];process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old});
  }
  // A throwaway public verifier and signature are scoped to this test process.
  const {privateKey,publicKey}=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const oldKey={...ONLINE_WINDOWS_PUBLIC_KEY};
  Object.assign(ONLINE_WINDOWS_PUBLIC_KEY,publicKey.export({format:"jwk"}));
  t.after(async()=>{
    Object.assign(ONLINE_WINDOWS_PUBLIC_KEY,oldKey);
    closeDatabase();resetLicenseRuntimeState();await rm(dir,{force:true,recursive:true});
  });
  const payload={licenseId:randomUUID(),storeId:"shop-id",customerName:"Test",storeName:"Test",deviceId,
    edition:"desktop",type:"temporary",durationSeconds:31536000,activationMode:"single-install",notes:"online:perfume"};
  const signature=sign("sha256",Buffer.from(JSON.stringify(payload)),{key:privateKey,dsaEncoding:"ieee-p1363"}).toString("base64url");
  const licenseText=JSON.stringify({schema:"alkarna-license",version:2,keyId:ONLINE_WINDOWS_ISSUER,algorithm:"ECDSA_P256_SHA256",payload,signature});
  const state={approved:false,shopId:"shop-id",dir};
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    assert.equal(url,env.ALKARNA_V7_ORIGIN+"/v7/device/login");
    const fields=JSON.parse(init.body);assert.equal(fields.desktop,1);assert.equal(fields.platform,"perfume");
    if(fields.username!==credentials.username||fields.password!==credentials.password)return Response.json({},{status:401});
    if(!state.approved)return Response.json({status:"pending"},{status:202});
    return Response.json({status:"approved",mode:"mirror",shopName:"Synthetic",shopId:state.shopId,licenseText});
  });
  return state;
}
test("approval once, no second sharing prompt or duplicate uploads on repeat login and restart",async t=>{
  const state=await setup(t),db=getDatabase();
  await db.collection("products").insertOne({id:"before",name:"existing"});
  assert.equal((await post("login",credentials)).status,202);
  assert.equal(loginPreference(),null);
  state.approved=true;
  const offer=await (await post("login",credentials)).json();
  assert.equal(offer.status,"confirm");
  assert.equal((await post("confirm",{token:offer.token})).status,400);
  assert.equal(mirrorBinding(db),null);
  const reply=await post("confirm",{token:offer.token,source:"existing"});
  assert.equal((await reply.json()).status,"mirror");
  assert.equal((await principal(cookie(reply))).principalType,"local");
  const count=remaining(db);assert.ok(count>=1);
  assert.equal((await post("confirm",{token:offer.token,source:"existing"})).status,409);
  assert.deepEqual(JSON.parse(await readFile(join(state.dir,"config","last-login.json"),"utf8")),{mode:"mirror",username:credentials.username});
  const info=await (await post("info")).json();
  assert.equal(info.preferred,"mirror");assert.equal(info.username,credentials.username);
  closeDatabase();resetLicenseRuntimeState();process.env.ALKARNA_DESKTOP_TOKEN=randomUUID();
  assert.equal((await getLicenseStatus()).valid,true);
  assert.equal((await post("login",{...credentials,password:"wrong"})).status,401);
  const second=await post("login",credentials);
  assert.deepEqual(await second.json(),{status:"mirror"});assert.ok(cookie(second));
  assert.equal(remaining(getDatabase()),count);
  state.shopId="wrong";assert.equal((await post("login",credentials)).status,409);
  state.shopId="shop-id";
  assert.equal((await post("unlink",{},"conta_session=cloud.invalid")).status,403);
  const before=mirrorBinding(getDatabase());
  delete before.loginId;
  getDatabase().native.prepare("UPDATE v7_binding SET binding=? WHERE id=1").run(JSON.stringify(before));
  const legacy=await post("login",credentials);
  assert.equal((await legacy.json()).status,"mirror");assert.ok(cookie(legacy));
  assert.equal(remaining(getDatabase()),count);
  await getDatabase().collection("users").insertOne(manager);
  assert.equal(await principal(cookie(legacy)),null);
  assert.equal((await post("login",credentials)).status,403);
});
test("a fresh checkout uses its own database and returns to the untouched original after explicit unlink",async t=>{
  const state=await setup(t);state.approved=true;
  await getDatabase().collection("products").insertOne({id:"before",name:"original"});
  const offer=await (await post("login",credentials)).json();
  const reply=await post("confirm",{token:offer.token,source:"fresh"});
  assert.equal(reply.status,200);
  assert.equal(await getDatabase().collection("products").countDocuments(),0);
  assert.equal((await principal(cookie(reply))).principalType,"local");
  assert.equal((await post("original")).status,409);
  assert.equal((await post("unlink")).status,200);
  assert.equal((await post("original")).status,200);
  assert.equal((await getDatabase().collection("products").findOne({id:"before"})).name,"original");
  assert.equal(mirrorBinding(getDatabase()),null);
  assert.equal((await post("resume")).status,200);
  assert.equal(await getDatabase().collection("products").countDocuments(),0);
});
test("existing local permissions are never granted merely by server approval or a remembered username",async t=>{
  const state=await setup(t);state.approved=true;
  const db=getDatabase();
  await db.collection("users").insertMany([manager,{...manager,id:"staff",username:"staff",usernameNormalized:"staff",permissions:["settings.users.manage"]}]);
  const local=localSession(manager);
  assert.equal((await post("login",credentials)).status,403);
  assert.equal((await post("login",credentials,localSession({id:"staff"}))).status,403);
  const offer=await (await post("login",credentials,local)).json();
  assert.equal((await post("confirm",{token:offer.token,source:"existing"},local)).status,200);
  assert.equal(loginPreference().mode,"local");
  rememberLogin("mirror",credentials.username);
  assert.equal((await (await post("info")).json()).preferred,"local");
  assert.equal((await post("login",credentials)).status,403);
  const consent=await (await post("login",credentials,local)).json();
  assert.equal(consent.linked,true);
  assert.equal((await post("confirm",{token:consent.token,source:"existing",allowOwnerLogin:true},local)).status,200);
  const logged=await post("login",credentials);
  assert.equal((await logged.json()).status,"mirror");
  const who=await principal(cookie(logged));
  assert.equal(who.principalType,"user");assert.equal(who.userId,manager.id);
  assert.ok(!who.permissions.includes("pos.delete"));
  await db.collection("users").updateOne({id:manager.id},{$set:{recoveryEpoch:randomUUID()}});
  assert.equal(await principal(cookie(logged)),null);
  assert.equal((await post("login",credentials)).status,403);
});

test("live cloud login does not reopen the login screen, stale cookie is cleared without a local mutation",async t=>{
  const state=await setup(t);
  state.approved=true;
  const {startCloud}=await import("../lib/cloud-session.ts");
  t.mock.method(globalThis,"fetch",async(url)=>{
    assert.equal(url,origin+"/v7/pos/start");
    return Response.json({ok:true,desktop:1},{headers:{"set-cookie":"ct7_pos=synthetic-only-accepted-session; HttpOnly"}});
  });
  const started=await startCloud(origin,"synthetic-only",credentials.username,"perfume","synthetic","Shop");
  const session=cookie(started);assert.ok(session.startsWith("conta_session=cloud."));
  assert.equal((await (await post("info",{},session)).json()).status,"already_cloud");
  assert.equal((await post("unlink",{},session)).status,403);
  process.env.ALKARNA_DESKTOP_TOKEN=randomUUID();
  const expired=await post("info",{},session);
  assert.equal(expired.status,200);
  assert.match(expired.headers.get("set-cookie"),/Max-Age=0/);
  assert.notEqual((await expired.json()).status,"already_cloud");
  assert.equal((await post("login",credentials,session)).status,403);
});
