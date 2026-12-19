// Run with Playwright and esbuild installed, optionally with CHROME_PATH set.
// Only bundled components are exercised. All requests are mocked.
async function main(){
  const {default:assert}=await import("node:assert/strict");
  const path=await import("node:path");
  const {createRequire}=await import("node:module");
  const dependencies=createRequire(__filename);
  const {chromium}=dependencies("playwright");
  const {build}=dependencies("esbuild");
  const bundle=await build({
    stdin:{resolveDir:path.resolve(__dirname,".."),loader:"jsx",contents:`
      import {createRoot} from "react-dom/client";
      import {ManagerConnection} from "./app/login/device-access";
      import {LoginForm} from "./app/login/login-form";
      import {LocaleProvider} from "./app/i18n/provider";
      createRoot(document.querySelector("main")).render(
        <LocaleProvider initialLocale={location.search==="?fr"?"fr":"ar"}>
          {location.pathname==="/settings"?<ManagerConnection/>:<LoginForm deviceEntry exitButton={null}/>}
        </LocaleProvider>);`},
    bundle:true,write:false,platform:"browser",format:"iife",jsx:"automatic",outfile:"login.js",
    define:{"process.env.NODE_ENV":'"production"'},nodePaths:(process.env.NODE_PATH||"").split(path.delimiter),
    alias:{react:path.dirname(dependencies.resolve("react/package.json"))},
    plugins:[{name:"mock-router",setup(b){
      b.onResolve({filter:/^next\/navigation$/},()=>({path:"mock",namespace:"mock"}));
      b.onLoad({filter:/.*/,namespace:"mock"},()=>({contents:"export const useRouter=()=>({replace(url){window.route=url},refresh(){}})"}));
    }}]
  });
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
  try{
    const page=await browser.newPage({viewport:{width:390,height:820}});
    page.setDefaultTimeout(5000);
    const url="http://127.0.0.1:3575/",local=[],remote=[],choices=[],errors=[];
    const js=bundle.outputFiles.find(f=>f.path.endsWith(".js")).text;
    const loginInfo={online:true,manager:true,setup:false,hasUsers:true,hasLicense:true};
    let info={...loginInfo,preferred:"mirror",username:"stored"},answer={status:"mirror"};
    page.on("pageerror",e=>{console.error(e.message);errors.push(e.message)});
    page.on("dialog",d=>d.accept());
    page.on("popup",()=>errors.push("Unexpected window"));
    // Control only the 10-second approval poll. No timers or real services are needed.
    await page.addInitScript(()=>{
      const set=window.setTimeout,clear=window.clearTimeout;
      window.setTimeout=(fn,ms,...args)=>{
        if(ms!==10000)return set(fn,ms,...args);
        window.pendingCheck=fn;
        return -1;
      };
      window.clearTimeout=id=>{if(id===-1)window.pendingCheck=null;else clear(id)};
    });
    const css=bundle.outputFiles.find(f=>f.path.endsWith(".css")).text;
    await page.route("**/*",async route=>{
      const req=route.request(),target=new URL(req.url());
      if(target.origin!==new URL(url).origin){errors.push("Unexpected external request");return route.abort()}
      const reply=(json,status=200)=>route.fulfill({json,status});
      if(target.pathname==="/")return route.fulfill({contentType:"text/html",body:"<p>App home</p>"});
      if(target.pathname==="/login"||target.pathname==="/settings")return route.fulfill({
        contentType:"text/html",body:'<!doctype html><meta charset=utf-8><style>'+css+'</style><main></main><script src="/app.js"></script>'});
      if(target.pathname==="/app.js")return route.fulfill({contentType:"text/javascript",body:js});
      if(target.pathname==="/api/auth/login"){local.push(true);return reply({ok:true})}
      if(target.pathname==="/api/unified"){
        const body=req.postDataJSON();
        if(body.action==="info")return reply(info);
        if(body.action==="login"){remote.push(body);return reply(answer,answer.status==="pending"?202:answer.error?403:200)}
        choices.push(body);
        if(body.action==="confirm")return reply({status:"mirror"});
        if(body.action==="original"||body.action==="resume")return reply({status:"switched"});
      }
      errors.push(target.pathname);return route.abort();
    });
    const user=page.locator("input[name=username]"),pass=page.locator("input[name=password]");
    const button=name=>page.getByRole("button",{name,exact:true});
    const load=async(lang="")=>{await page.goto(url+"login"+lang);await page.locator("input[name=username]:enabled").waitFor()};
    const enter=async(name="stored")=>{
      await user.fill(name);await pass.fill("fixture");
      await page.locator("form").evaluate(form=>{form.requestSubmit();form.requestSubmit()});
    };
    const home=()=>page.waitForURL(url);
    const settings=async()=>{
      await page.goto(url+"settings");await page.locator("summary").first().click();
    };
    await load();
    assert.equal(await user.inputValue(),"stored");
    assert.equal(await pass.inputValue(),"");
    await enter();await home();
    assert.equal(remote.length,1);
    assert.equal(local.length,0);
    assert.equal(choices.length,0);
    await load();await enter("cashier");
    await button("دخول عبر الإنترنت").waitFor();assert.equal(remote.length,1);
    await button("حساب محلي").click();assert.equal(await pass.inputValue(),"");
    await enter("cashier");await page.waitForFunction(()=>window.route==="/");
    assert.equal(local.length,1);assert.equal(remote.length,1);
    info={...loginInfo,preferred:"cloud",username:"shop"};
    await load("?fr");assert.equal(await user.inputValue(),"shop");
    assert.equal(await button("Magasin en ligne").getAttribute("aria-pressed"),"true");
    answer={status:"pending",deviceId:"example"};await enter("shop");
    await button("Arrêter l’attente").click();
    assert.equal(await page.evaluate(()=>!!window.pendingCheck),false);
    assert.equal(await pass.inputValue(),"");assert.equal(remote.length,2);
    await enter("shop");await button("Arrêter l’attente").waitFor();
    answer={status:"cloud"};await page.evaluate(()=>{window.pendingCheck()});await home();
    assert.equal(remote.length,4);assert.equal(local.length,1);
    assert.deepEqual(remote[2],remote[3]);
    assert.equal(choices.length,0);
    assert.equal(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes("fixture")),false);
    info={...loginInfo,setup:true,hasUsers:false,hasLicense:false};
    answer={status:"confirm",token:"fixture",shopId:"shopId",shopName:"Demo"};
    await load();await enter();
    const confirm=button("تأكيد الربط");await confirm.waitFor();
    assert.equal(await confirm.isDisabled(),true);
    assert.equal(await page.locator("input[name=source]:checked").count(),0);
    assert.equal(choices.length,0);
    await page.evaluate(()=>{sessionStorage.setItem("conta:sale-lines","draft");sessionStorage.setItem("other","kept")});
    await page.locator("input[value=fresh]").check();await confirm.click();await home();
    assert.deepEqual(await page.evaluate(()=>[sessionStorage.getItem("conta:sale-lines"),sessionStorage.getItem("other")]),[null,"kept"]);
    assert.deepEqual(choices.shift(),{action:"confirm",source:"fresh",allowOwnerLogin:false,token:"fixture"});
    info={...loginInfo,preferred:"local",username:"cashier"};
    await load();assert.equal(await user.inputValue(),"cashier");
    await button("المتجر عبر الإنترنت").click();assert.equal(await user.inputValue(),"");
    await enter();await page.locator("input[value=existing]").check();
    assert.equal(await page.locator("input[name=allowOwnerLogin]").isChecked(),false);
    await confirm.click();await home();
    assert.deepEqual(choices.shift(),{action:"confirm",source:"existing",allowOwnerLogin:false,token:"fixture"});
    info={...loginInfo,shopName:"Demo",ownerLogin:false,pending:0};answer={...answer,linked:true};
    await settings();await enter();
    const grant=button("تفعيل الدخول");await grant.waitFor();assert.equal(await grant.isDisabled(),true);
    assert.equal(await page.locator("input[name=source]").count(),0);
    await page.locator("input[name=allowOwnerLogin]").check();await grant.click();await home();
    assert.deepEqual(choices.shift(),{action:"confirm",source:"existing",allowOwnerLogin:true,token:"fixture"});
    info={...loginInfo,isFresh:true,hasFreshShop:true};
    await settings();await button("العودة إلى المتجر الأصلي").click();await page.waitForURL(url+"login");
    assert.deepEqual(choices.shift(),{action:"original"});
    info={...loginInfo,hasFreshShop:true};
    await settings();await button("فتح المتجر المنفصل").click();await page.waitForURL(url+"login");
    assert.deepEqual(choices.shift(),{action:"resume"});
    info={...loginInfo,hasUsers:false,preferred:"mirror",username:"stored"};
    await load();await button("فتح المتجر المحلي").click();await page.waitForURL(url+"?local=1");
    info={...loginInfo,status:"already_cloud",manager:false,hasUsers:false,hasLicense:false};
    const attempts=remote.length;
    await page.goto(url+"login");await home();
    assert.equal(remote.length,attempts);
    assert.deepEqual(errors,[]);
    console.log("PASS remembered store and local login, same-window cloud, approval poll and cancel, consent and separated shops.");
  }finally{await browser.close()}
}
main().catch(error=>{console.error(error);process.exitCode=1});
