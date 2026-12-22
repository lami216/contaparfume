// Invoked exclusively by the hosted Windows installer upgrade gate. The
// prior installed executable creates its real SQLite schema through /api/health;
// a synthetic product is inserted/read using that same shipped SQLite addon.
// No activation bypass, external service, real account, or live user profile.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {readFile,stat,realpath} from 'node:fs/promises';
import {join,relative,isAbsolute,basename} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';

if(process.env.GITHUB_ACTIONS!=='true'||process.env.RUNNER_ENVIRONMENT!=='github-hosted'||process.env.RUNNER_OS!=='Windows')throw Error('Installer gate runs only on a disposable hosted Windows Actions runner');
const [mode,edition,target,profile,proof]=process.argv.slice(2);
assert(['seed','verify'].includes(mode));assert(['standard','perfume'].includes(edition));
assert.equal(basename(profile),edition==='standard'?'الكرنه':'AlKarna-Perfume');
const localPrograms=await realpath(join(process.env.LOCALAPPDATA,'Programs')),actualTarget=await realpath(target);
const rel=relative(localPrograms,actualTarget);assert(rel&&!rel.startsWith('..')&&!isAbsolute(rel),'Installed program must be in current user Programs');
const exe=join(actualTarget,edition==='standard'?'الكرنه.exe':'AlKarnaPerfume.exe'),runtime=join(actualTarget,'resources','alkarna-runtime'),entry=join(runtime,'server.js');
const dbPath=join(profile,'data',edition==='standard'?'alkarna.sqlite':'alkarna-perfume.sqlite');
assert((await stat(exe)).isFile());assert((await stat(entry)).isFile());
const port=await new Promise((resolve,reject)=>{const s=createServer();s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})});
const env={...process.env,ELECTRON_RUN_AS_NODE:'1',NODE_ENV:'production',ALKARNA_DESKTOP:'1',HOSTNAME:'127.0.0.1',PORT:String(port),ALKARNA_USER_DATA:profile,ALKARNA_DATABASE_PATH:dbPath,ALKARNA_LICENSE_STATE_PATH:join(profile,'config','qa-license-state.json'),ALKARNA_LICENSE_DISABLE_REGISTRY:'1'};
for(const key of Object.keys(env)){if(key.startsWith('ALKARNA_TEST_')||key==='ALKARNA_V7_INSTALL_SECRET'||key==='ALKARNA_SIGNING_BUNDLE')delete env[key]}
const child=spawn(exe,[entry],{cwd:runtime,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
child.stdout.pipe(process.stdout);child.stderr.pipe(process.stderr);
let failure;child.on('error',error=>{failure=error});const closed=new Promise(resolve=>child.once('close',resolve));
try{
 let ready=false;
 for(let i=0;i<100;i++){
   if(failure)throw failure;if(child.exitCode!==null||child.signalCode!==null)throw Error('Installed server exited before health check');
   try{const r=await fetch(`http://127.0.0.1:${port}/api/health`,{signal:AbortSignal.timeout(1000)});if(r.status===200&&(await r.json()).database==='connected'){ready=true;break}}catch{}
   await pause(300);
 }
 assert(ready,'Actual installed server failed SQLite health check');
 console.log(`${edition} ${mode} installed server /api/health and SQLite schema: PASS`);
}finally{if(child.exitCode===null&&child.signalCode===null)child.kill();await closed;}
const probe=`const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module');
const [mode,dbPath,proof,runtime]=process.argv.slice(1);const r=createRequire(path.join(runtime,'server.js'));const SQLite=r('better-sqlite3');const db=new SQLite(dbPath,{fileMustExist:true});
try{
 assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
 const tables=['products','warehouses','payment_accounts','documents','stock_movements','financial_movements','users','product_stocks','document_lines'];
 const snapshot=()=>Object.fromEntries(tables.map(t=>[t,db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()]));
 if(mode==='seed'){
   const id='ci-upgrade-synthetic-product',warehouse='wh-boutique';assert(db.prepare('SELECT record_key FROM warehouses WHERE record_key=?').get(warehouse));
   const product={id,_id:id,name:'CI synthetic preservation product',sku:'CI-UPGRADE-PRODUCT',barcode:'',productType:'ordinary',unit:'piece',stocks:{[warehouse]:5},openingWarehouseId:warehouse,openingStock:5,openingCost:2,pieceCost:2,piecePrice:7,isArchived:false,createdAt:'2026-01-01T00:00:00.000Z',updatedAt:'2026-01-01T00:00:00.000Z'};
   db.transaction(()=>{db.prepare('INSERT INTO products(record_key,data_json) VALUES(?,?)').run(id,JSON.stringify(product));db.prepare('INSERT INTO product_stocks(product_id,warehouse_id,quantity) VALUES(?,?,?)').run(id,warehouse,5)})();
   const data=snapshot();assert(data.products.some(x=>x.record_key===id));assert(data.warehouses.length>0);assert(data.payment_accounts.length>0);fs.writeFileSync(proof,JSON.stringify(data,null,2)+'\\n',{flag:'wx'});console.log('Old installed SQLite synthetic product, warehouse and stock rows captured');
 }else{
   const before=JSON.parse(fs.readFileSync(proof,'utf8')),after=snapshot();
   for(const table of tables)assert.deepEqual(after[table],before[table],'Existing rows altered: '+table);
   assert.equal(db.prepare('SELECT quantity FROM product_stocks WHERE product_id=? AND warehouse_id=?').get('ci-upgrade-synthetic-product','wh-boutique').quantity,5);
   console.log('Same actual SQLite product, warehouse quantities and prior rows preserved after upgrade and migration');
 }
 assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
}finally{db.close()}`;
const checked=spawnSync(exe,['-e',probe,mode,dbPath,proof,runtime],{cwd:runtime,env,windowsHide:true,encoding:'utf8',timeout:30000});
if(checked.error||checked.status!==0)throw Error(`Installed native SQLite proof failed: ${checked.error?.message??checked.stderr}`);console.log(checked.stdout.trim());
