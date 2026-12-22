import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp,readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { ensureDatabaseSchema,SqliteDatabase } from '../lib/sqlite.ts';
import { enroll,serviceConfig } from '../lib/unified-access.ts';
import { linkMirror,mirrorBinding,remaining } from '../lib/mirror-outbox.ts';
import { request } from '../app/login/device-request.ts';
test('local-only remote enrollment requires explicit contract and valid signed license; never grants POS or mirror session',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'alkarna-local-dev-'));
 const device='AKD-1111-2222-3333-4444-5555';
 const env={NODE_ENV:'test',ALKARNA_TEST_DEVICE_ID:device,ALKARNA_DESKTOP:'1',ALKARNA_V7_ORIGIN:'https://example.invalid',ALKARNA_V7_INSTALL_SECRET:randomBytes(32).toString('hex'),ALKARNA_LICENSE_DISABLE_REGISTRY:'1',ALKARNA_USER_DATA:dir,ALKARNA_LICENSE_STATE_PATH:join(dir,'state-v2.json')};
 for(const [key,value] of Object.entries(env)){const old=process.env[key];process.env[key]=value;t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old})}
 const db=new SqliteDatabase(new Database(':memory:'));ensureDatabaseSchema(db);t.after(()=>db.close());
 const cfg=serviceConfig();
 const context={db,sessionCookie:()=>{throw Error('local-only must never grant remote local auth')}};
 const approved={status:'approved',mode:'local',managerEnabled:false,shopId:'testshop',shopName:'Synthetic'};
 let response=approved,status=200,requests=0;
 t.mock.method(globalThis,'fetch',async(url,opts)=>{
  requests++;assert.equal(url,'https://example.invalid/v7/device/login');
  const sent=JSON.parse(opts.body);assert.equal(sent.localOnlyVersion,1);assert.equal(sent.deviceId,device);
  return Response.json(response,{status});
 });
 const login=()=>enroll(cfg,{username:'test',password:'test-only'},false,undefined,context);
 status=202;response={status:'pending'};assert.equal((await login()).status,202);
 status=200;response={...approved,managerEnabled:true};assert.equal((await login()).status,403);
 response={...approved,ticket:'unsafe'};assert.equal((await login()).status,403);
 response=approved;assert.equal((await login()).status,402);
 response={...approved,licenseText:'not-a-signed-license'};assert.equal((await login()).status,402);
 assert.equal(mirrorBinding(db),null);assert.equal(remaining(db),0);
 assert.equal(await readFile(join(dir,'config','last-login.json')).catch(()=>null),null);
 await linkMirror(db,{origin:cfg.origin,deviceId:device,storeId:'previous',shopName:'Old mirror',shopId:'old',keyHash:cfg.keyHash});
 response=approved;assert.equal((await login()).status,409);assert.equal(mirrorBinding(db).shopId,'old');
 assert.equal(requests,6);
});
test('browser request accepts only explicit local login result without a ticket',async t=>{
 const responses=[Response.json({status:'local'}),Response.json({status:'local',ticket:'unsafe'}),Response.json({status:'local'})];
 t.mock.method(globalThis,'fetch',async()=>responses.shift());
 assert.deepEqual(await request('login'),{status:'local'});
 assert.deepEqual(await request('login'),{error:'unavailable'});
 assert.deepEqual(await request('confirm'),{error:'unavailable'});
});
