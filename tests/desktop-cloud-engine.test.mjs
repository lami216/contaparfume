import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDesktopEngine } from "../lib/desktop-cloud-engine.ts";

const device = { shopId: "one", shopName: "Test store", edition: "perfume",
  deviceId: "cashier-a", deviceRef:"dev-a", actor: "A", authorize() {} };
const second = { ...device, deviceId:"cashier-b", deviceRef:"dev-b", actor:"B" };
const shop = { ...device, shopId:"two" };
const read = (path="/api/bootstrap") => ({path,method:"GET"});
const write = (revision,body,key=randomUUID()) => ({path:"/api/command",method:"POST",revision,key,body:JSON.stringify(body)});
const create = {type:"product.create",name:"Oud",openingWarehouseId:"wh-boutique",pieceCost:100,piecePrice:200,openingStock:3};
const sell = id => ({type:"sale.post",warehouseId:"wh-boutique",paymentMethod:"cash",lines:[{productId:id,quantity:1,piecePrice:200}]});
const cutoff = (value="04:00") => ({type:"day-cutoff.update",dayCutoff:value});
const ok = reply => { assert.equal(reply.status,200,JSON.stringify(reply.body).slice(0,180)); return reply; };

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(),"alkarna-engine-"));
  const engine = createDesktopEngine(dir);
  t.after(async () => { engine.close(); await rm(dir,{recursive:true,force:true}); });
  return engine;
}

test("native desktop accounting is shared across devices but not shops, with durable manager stock events",async t => {
  const engine = await setup(t);
  const original = ok(await engine(device,read()));
  assert.equal(original.body.products.length,0);
  assert.equal(original.body.dayCutoff,"00:00");
  assert.equal(original.body.principal.principalType,"user");
  for (const capability of ["settings.users.manage","settings.backup.manage","settings.legacy.import"]) {
    assert.ok(!original.body.principal.permissions.includes(capability));
  }
  const saved = ok(await engine(device,write(original.revision,create)));
  assert.equal(saved.revision,original.revision+1);
  const product = saved.events.find(e=>e.kind==="product");
  assert.equal(product.label,"Oud");
  assert.equal(product.stock,3);
  assert.equal(product.deviceRef,"dev-a");
  const sale = write(saved.revision,sell(saved.body.id));
  const posted = ok(await engine(second,sale));
  assert.equal(posted.revision,saved.revision+1);
  assert.equal(posted.events.find(e=>e.kind==="sale").total,200);
  assert.equal(posted.events.find(e=>e.kind==="sale").deviceRef,"dev-b");
  assert.equal(posted.events.filter(e=>e.kind==="product").at(-1).stock,2);
  assert.deepEqual(posted.events.slice(0,saved.events.length),saved.events);
  // Simulate a process restart before acknowledging the manager projection.
  engine.close();
  const retry = ok(await engine(second,sale));
  assert.deepEqual(retry.body,posted.body);
  assert.equal(retry.revision,posted.revision);
  assert.deepEqual(retry.events,posted.events);
  await saved.ack(posted.events.map(e=>e.id));
  const again = ok(await engine(device,read()));
  assert.equal(again.body.products[0].stocks["wh-boutique"],2);
  assert.equal(again.body.documents.filter(d=>d.kind==="sale").length,1);
  assert.deepEqual(again.events,posted.events.slice(saved.events.length));
  await again.ack(again.events.map(e=>e.id));
  const changes = ok(await engine(second,read("/api/cloud/changes")));
  assert.equal(changes.body.revision,posted.revision);
  assert.equal(changes.events,undefined);
  assert.equal((await engine(device,sale)).status,409);
  assert.equal((await engine(second,write(posted.revision,cutoff(),sale.key))).status,409);
  assert.equal(ok(await engine(shop,read())).body.products.length,0);
  const changesOnOther = ok(await engine(shop,read("/api/cloud/changes")));
  assert.equal(changesOnOther.revision,0);
});

test("concurrent writes conflict, rolled back requests release their key, and a revoked device cannot commit",async t => {
  const engine = await setup(t);
  const pending = [write(0,cutoff()),write(0,cutoff("06:00"))];
  const result = await Promise.all([engine(device,pending[0]),engine(second,pending[1])]);
  assert.deepEqual(result.map(x=>x.status).sort(),[200,409]);
  const active = result.findIndex(x=>x.status===200);
  assert.equal(ok(await engine(device,read())).body.dayCutoff,active===0?"04:00":"06:00");
  const attempted = write(1,create);
  let calls = 0;
  await assert.rejects(engine({...device,authorize(){ if (++calls===3) throw Error("revoked"); }},attempted),/revoked/);
  const after = ok(await engine(second,read()));
  assert.equal(after.revision,1);
  assert.equal(after.body.products.length,0);
  assert.equal(after.events.some(e=>e.kind==="product"),false);
  assert.equal(ok(await engine(device,attempted)).revision,2);
  const bad = await engine(device,write(2,{type:"product.create",name:""}));
  assert.equal(bad.status,400);
  assert.equal(bad.revision,2);
  assert.equal(ok(await engine(device,read())).body.products.length,1);
});

test("invoice review is confined to its approved shop and device and does not increment revision",async t => {
  const engine = await setup(t);
  const product = ok(await engine(device,write(0,create)));
  const payload = write(product.revision,{ ...sell(product.body.id), businessDate:"2026-01-31" });
  const review = ok(await engine(device,{...payload,review:"prepare"}));
  assert.equal(review.revision,product.revision);
  const save = {...payload,review:review.body.ticket};
  assert.equal((await engine(second,save)).status,409);
  const result = ok(await engine(device,save));
  assert.equal(result.events.find(e=>e.kind==="sale").day,"2026-01-31");
  assert.equal(ok(await engine(device,save)).revision,result.revision);
});

test("the server dispatch table excludes local-only routes and rejects malformed or unversioned writes",async t => {
  const engine = await setup(t);
  for (const path of ["/api/license/install","/api/settings/users","/api/settings/restore","/api/desktop/backup",
    "/api/unified","/api/cloud/../bootstrap","/api/invoice-date-alerts"]) {
    assert.equal((await engine(device,read(path))).status,403);
  }
  assert.equal((await engine({...device,edition:"standard"},read())).status,403);
  assert.equal((await engine(device,write(undefined,create))).status,409);
  assert.equal((await engine(device,{...write(0,create),key:""})).status,409);
  assert.equal((await engine(device,{...write(0,create),body:"{"})).status,400);
  assert.equal(ok(await engine(device,read("/api/cloud/changes"))).revision,0);
});
