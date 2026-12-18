import test from "node:test";
import assert from "node:assert/strict";
import {isDeviceInfo,request} from "../app/login/device-request.ts";

test("unknown setup never selects local login, a confirmed local configuration still works offline",async t=>{
  const replies=[
    Response.json({error:"unavailable"},{status:503}),
    Response.json({}),
    Response.json({online:false,manager:true,setup:"unknown"}),
    Response.json(null),
    new Response("not a JSON response"),
    Response.json({online:false,manager:true,setup:true})
  ];
  t.mock.method(globalThis,"fetch",async()=>replies.shift());
  for(let n=0;n<5;n++)assert.equal(isDeviceInfo(await request("info")),false);
  const info=await request("info");
  assert.ok(isDeviceInfo(info));
  assert.equal(info.online,false);
});

test("the desktop releases a slow request without replaying credentials and accepts a manual retry",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  let attempts=0;
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    attempts++;
    assert.equal(url,"/api/unified");
    assert.equal(options.credentials,"same-origin");
    assert.equal(options.cache,"no-store");
    assert.equal(JSON.parse(options.body).password,"0");
    if(attempts===2)return Response.json({status:"pending"},{status:202});
    return new Promise((_,reject)=>options.signal.addEventListener("abort",()=>reject(options.signal.reason)));
  });
  const login=()=>request("login",{username:"00220077",password:"0"});
  const stalled=login();
  t.mock.timers.tick(16000);
  assert.deepEqual(await stalled,{error:"timeout"});
  t.mock.timers.tick(60000);
  assert.equal(attempts,1);
  assert.equal((await login()).status,"pending");
  assert.equal(attempts,2);
});

test("cancelled metadata, incomplete responses, a busy sync and rate limits remain distinct",async t=>{
  const replies=[
    Response.json({status:"cloud"}),
    Response.json({error:"limited"},{status:429}),
    Response.json({busy:true},{status:202}),
    Response.json({status:"cloud",url:"https://example.invalid/v7/pos#ticket=test"})
  ];
  const stop=new AbortController();
  stop.abort();
  t.mock.method(globalThis,"fetch",async()=>replies.shift());
  assert.equal((await request("info",{},stop.signal)).error,"unavailable");
  assert.equal((await request("login")).error,"unavailable");
  assert.equal((await request("login")).error,"limited");
  assert.equal((await request("sync")).busy,true);
  assert.equal((await request("login")).status,"cloud");
});
