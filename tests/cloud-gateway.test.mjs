import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readdir,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {startCloud} from "../lib/cloud-session.ts";
import {GET as bootstrap} from "../app/api/bootstrap/route.ts";
import {GET as history} from "../app/api/history/route.ts";
import {GET as changes} from "../app/api/cloud/changes/route.ts";
import {GET as users} from "../app/api/settings/users/route.ts";
import {GET as backup} from "../app/api/settings/backup/route.ts";
import {GET as desktopBackup} from "../app/api/desktop/backup/route.ts";
import {POST as install} from "../app/api/license/install/route.ts";
import {POST as command} from "../app/api/command/route.ts";
import {POST as logout} from "../app/api/auth/logout/route.ts";

// Only the transport is replaced. The desktop handlers, session registry,
// projection, command conversion, revision fences and SQLite all run normally.
const local="http://127.0.0.1:5114", remote="http://127.0.0.1:5115";
const serverCookie="ct7_pos=mock_tests_private_cookie_012345";
const ticket="one-time-fake-demo-access";
const sale={type:"sale.post",warehouseId:"wh-boutique",paymentMethod:"account-cash",
  lines:[{productId:"p",quantity:1,piecePrice:100}]};

async function open(t,full=false){
  const root=await mkdtemp(join(tmpdir(),"alkarna-cloud-test-"));
  const settings={ALKARNA_USER_DATA:root,ALKARNA_DATABASE_PATH:join(root,"never-create.sqlite"),
    ALKARNA_DESKTOP:"1",ALKARNA_DESKTOP_TOKEN:"test-only-launch"};
  for(const [k,v] of Object.entries(settings)){
    const old=process.env[k];process.env[k]=v;
    t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old});
  }
  t.after(async()=>{
    const files=await readdir(root);
    await rm(root,{recursive:true,force:true});
    assert.deepEqual(files,[],"no local shop files may be opened or created");
  });

  const state={shopId:"test-a",shopName:"المتجر أ",revision:1,next:1,docs:[],
    products:[{id:"p",name:"عود",cost:70,price:100,stock:10,packSize:1,boxPrice:100,boxCost:70}]};
  const events=[{seq:5,at:"2026-12-17T08:00:00.000Z",id:"e1",kind:"product",entityId:"p",action:"create",label:"عود",stock:10}];
  const fixture={state,events,calls:[],submissions:[],fullRequests:[],status:200,loseAck:false,offline:false};
  const committed=new Map();
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    const route=new URL(url), headers=new Headers(init.headers);
    assert.equal(route.origin,remote);
    assert.equal(headers.get("origin"),remote);
    assert.equal(init.redirect,"error");
    const body=init.body ? JSON.parse(init.body) : null;
    fixture.calls.push(route.pathname);
    if(route.pathname==="/v7/pos/start"){
      assert.equal(body.ticket,ticket);
      assert.equal(headers.has("cookie"),false);
      return Response.json({ok:true,...(full?{desktop:1}:{})},{headers:{"Set-Cookie":serverCookie+"; Path=/; HttpOnly; SameSite=Strict"}});
    }
    assert.equal(headers.get("cookie"),serverCookie);
    if(fixture.offline)throw Error("test private network exception");
    if(fixture.status!==200)return Response.json({error:"test private server exception"},{status:fixture.status});
    switch(route.pathname){
      case "/v7/pos/state":{
        const unchanged=route.searchParams.get("revision")===String(state.revision)&&route.searchParams.get("shop")===state.shopId;
        return Response.json(unchanged?{shopId:state.shopId,revision:state.revision,unchanged:true}:state);
      }
      case "/v7/pos/events":{
        const rows=events.filter(e=>e.seq>Number(route.searchParams.get("after")));
        return Response.json({shopId:state.shopId,events:rows.slice(0,1),more:rows.length>1});
      }
      case "/v7/pos/command":{
        fixture.submissions.push(init.body);
        const previous=committed.get(body.requestId);
        if(previous){
          assert.equal(previous,init.body,"a lost ACK must replay the exact wire request");
          return Response.json({entityId:"s1",revision:state.revision,replayed:true});
        }
        assert.equal(body.shopId,state.shopId);
        assert.equal(body.revision,state.revision);
        assert.deepEqual(body.tenders,[{method:"cash",amount:100}]);
        assert.equal(body.lines[0].productId,"p");assert.equal(body.kind,"sale");
        const doc={kind:"sale",entityId:"s1",number:"1",day:body.day,paid:100,due:0,total:100,tenders:body.tenders,
          lines:[{productId:"p",name:"عود",quantity:1,unitPrice:100,lineTotal:100,cost:70}]};
        events.push({...doc,action:"create",seq:8,id:"e2",at:"2026-12-18T15:00:00.000Z"});
        state.products[0].stock--;state.docs.push(doc);state.revision++;state.next++;
        committed.set(body.requestId,init.body);
        if(fixture.loseAck){fixture.loseAck=false;throw Error("lost after commit")}
        return Response.json({entityId:doc.entityId,revision:state.revision});
      }
      case "/v7/pos/desktop":
        fixture.fullRequests.push(body);
        return Response.json({revision:state.revision,status:200,body:{native:true}});
      case "/v7/logout":
        assert.deepEqual(body,{role:"pos"});return Response.json({ok:true});
      default: throw Error("unexpected test route");
    }
  });
  const session=await startCloud(remote,ticket,"demo","standard",state.shopId,state.shopName);
  assert.equal(session.status,200);
  assert.deepEqual(await session.json(),{status:"cloud"});
  const set=session.headers.get("set-cookie");
  assert.match(set,/^conta_session=cloud\.[A-Za-z0-9_-]+;.*HttpOnly.*SameSite=Strict/);
  assert(!set.includes(ticket)&&!set.includes(serverCookie));
  const cookie=set.split(";")[0];
  function request(path,payload,extra={}){
    const headers={host:new URL(local).host,origin:local,cookie,"content-type":"application/json",...extra};
    return new Request(local+"/api/"+path,{headers,...(payload ? {method:"POST",body:JSON.stringify(payload)}:{})});
  }
  const send=(key,revision,body=sale,headers={})=>command(request("command",body,{
    "Idempotency-Key":key,"X-Cloud-Revision":String(revision),"X-Cloud-Shop":"test-a",...headers}));
  return {...{request,send},fixture};
}

test("desktop cloud reads stock and posts to the server with revision and origin checks",async t=>{
  const {request,send,fixture}=await open(t);
  const data=await (await bootstrap(request("bootstrap"))).json();
  assert.deepEqual(data.cloud,{shopName:"المتجر أ",shopId:"test-a",revision:1,full:false});
  assert.equal(data.products[0].stocks["wh-boutique"],10);
  assert.equal(data.products[0].lastPurchaseCost,70);
  assert.equal((await send("mismatch",1,sale,{"X-Cloud-Shop":"test-b"})).status,409);
  assert.equal((await send("nostamp",1,sale,{"X-Cloud-Revision":""})).status,409);
  assert.equal((await send("origin",1,sale,{origin:"https://another.invalid"})).status,403);
  assert.equal((await send("bad-key",1,sale,{"Idempotency-Key":""})).status,400);
  fixture.state.revision++;
  assert.equal((await send("stale",1)).status,409);
  assert.equal(fixture.submissions.length,0);
  assert.equal((await (await changes(request("cloud/changes"))).json()).revision,2);
  const posted=await send("new-sale",2);
  assert.equal(posted.status,200);assert.equal((await posted.json()).id,"s1");
  const next=await (await bootstrap(request("bootstrap"))).json();
  assert.equal(next.products[0].stocks["wh-boutique"],9);
  assert.equal(next.cloud.revision,3);
  assert.equal(next.paymentAccounts.find(a=>a.code==="cash").balance,100);
  const rows=await (await history(request("history?resource=documents&id=s1"))).json();
  assert.equal(rows.total,1);assert.equal(rows.rows[0].total,100);
  assert.equal((await send("new-sale",2,{...sale,partyName:"تعديل"})).status,409);
  assert.equal(fixture.submissions.length,1);
  await logout(request("auth/logout",{}));
});

test("one server commit survives a lost acknowledgement and exact client retry",async t=>{
  const {request,send,fixture}=await open(t);
  fixture.loseAck=true;
  assert.equal((await send("sale-lost",1)).status,503);
  assert.equal((await send("sale-lost",1,{...sale,partyName:"مختلف"})).status,409);
  assert.deepEqual(await (await send("sale-lost",1)).json(),{id:"s1",replayed:true});
  assert.deepEqual(await (await send("sale-lost",1)).json(),{id:"s1",replayed:true});
  assert.equal(fixture.submissions.length,2);
  assert.equal(fixture.submissions[0],fixture.submissions[1]);
  assert.equal(fixture.state.docs.length,1);assert.equal(fixture.state.products[0].stock,9);
  await logout(request("auth/logout",{}));
});

test("outage, revocation and logout fail closed without a local shop fallback",async t=>{
  const {request,send,fixture}=await open(t);
  assert.equal((await bootstrap(request("bootstrap"))).status,200);
  for(const [handler,path,body] of [[users,"settings/users"],[backup,"settings/backup"],[desktopBackup,"desktop/backup"],[install,"license/install",{}]]){
    assert.equal((await handler(request(path,body))).status,403,path);
  }
  fixture.offline=true;
  assert.equal((await bootstrap(request("bootstrap"))).status,503);
  assert.equal((await send("offline",1)).status,503);
  fixture.offline=false;fixture.status=500;
  const failed=await bootstrap(request("bootstrap"));assert.equal(failed.status,503);
  assert.doesNotMatch(await failed.text(),/private/);
  fixture.status=403;assert.equal((await bootstrap(request("bootstrap"))).status,401);
  const count=fixture.calls.length;fixture.status=200;
  assert.equal((await bootstrap(request("bootstrap"))).status,401);
  assert.equal(fixture.calls.length,count);
  assert.equal(fixture.submissions.length,0);
});

test("logout invalidates the launch handle even while disconnected",async t=>{
  const {request,send,fixture}=await open(t);
  fixture.offline=true;
  const response=await logout(request("auth/logout",{}));
  assert.equal(response.status,303);assert.match(response.headers.get("set-cookie"),/Max-Age=0/);
  assert.equal(fixture.calls.at(-1),"/v7/logout");
  fixture.offline=false;
  assert.equal((await bootstrap(request("bootstrap"))).status,401);
  assert.equal((await send("gone",1)).status,401);
  assert.equal(fixture.submissions.length,0);
});

test("a server supporting the native contract gets the original request and no projected write",async t=>{
  const {request,send,fixture}=await open(t,true);
  const result=await (await bootstrap(request("bootstrap"))).json();
  assert.equal(result.native,true);assert.equal(result.cloud.full,true);
  assert.equal((await send("native",1)).status,200);
  assert.equal(fixture.fullRequests.length,2);
  const payload=fixture.fullRequests[1];
  assert.equal(payload.path,"/api/command");assert.equal(payload.key,"native");assert.equal(payload.revision,1);
  assert.deepEqual(JSON.parse(payload.body),sale);assert.equal(fixture.submissions.length,0);
  await logout(request("auth/logout",{}));
});
