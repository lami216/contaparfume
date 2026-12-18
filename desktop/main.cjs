/* eslint-disable @typescript-eslint/no-require-imports */
const {app,BrowserWindow,Menu,shell,dialog,session,ipcMain,safeStorage}=require('electron');
const {createNativeBackupService,registerNativeBackupHandler}=require('./native-backup.cjs');
const {createIsolatedBackupWriter}=require('./backup-writer.cjs');
const PRODUCT_NAME='الكرنة للعطور - تجربة 9';
const APP_ID='mr.alkarna.perfume.desktop.trial9';
const USER_DATA_DIR='AlKarna-Perfume-Trial9';
const LOCALE_COOKIE='alkarna_locale';
// Packaged credentials can only be sent to the configured service.
if(app.isPackaged)process.env.ALKARNA_V7_ORIGIN='https://www.alkarne.online';
app.setName(PRODUCT_NAME);
const isolatedUserData=require('node:path').join(app.getPath('appData'),USER_DATA_DIR);
require('node:fs').mkdirSync(isolatedUserData,{recursive:true});
app.setPath('userData',isolatedUserData);
const {spawn}=require('node:child_process');const {join}=require('node:path');const {mkdirSync,createWriteStream}=require('node:fs');const {writeFile,readFile}=require('node:fs/promises');const crypto=require('node:crypto');const net=require('node:net');const {createCloseFlow}=require('./close-flow.cjs');
let window,server,quitting=false,ready=false,logStream,logPath,closeFlow,serverUrl,nativeBackup;const desktopToken=crypto.randomBytes(32).toString('base64url');
const PRINT_PROFILES=new Set(['a4','thermal80','thermal58']);
const DEFAULT_PRINT_SETTINGS={deviceName:null,profile:'a4'};
const THERMAL_PAPER_WIDTH_MICRONS={thermal80:80000,thermal58:58000};
const lock=app.requestSingleInstanceLock();if(!lock)app.quit();
app.on('second-instance',()=>{if(window){if(window.isMinimized())window.restore();window.focus()}});
const freePort=()=>new Promise((resolve,reject)=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))});s.on('error',reject)});
const stamp=message=>{logStream?.write(`[${new Date().toISOString()}] ${message}\n`)};
async function currentLocale(){if(!serverUrl)return 'ar';try{const values=await session.defaultSession.cookies.get({url:serverUrl,name:LOCALE_COOKIE});return values[0]?.value==='fr'?'fr':'ar'}catch{return 'ar'}}
const normalizePrintSettings=value=>{const source=value&&typeof value==='object'?value:{},profile=PRINT_PROFILES.has(source.profile)?source.profile:'a4',deviceName=typeof source.deviceName==='string'&&source.deviceName.trim()?source.deviceName.trim():null;return{deviceName,profile}};
const printingSettingsPath=()=>join(app.getPath('userData'),'printing-settings.json');
async function getPrintingSettings(){try{return normalizePrintSettings(JSON.parse(await readFile(printingSettingsPath(),'utf8')))}catch{return{...DEFAULT_PRINT_SETTINGS}}}
async function savePrintingSettings(value){const settings=normalizePrintSettings(value),path=printingSettingsPath();mkdirSync(app.getPath('userData'),{recursive:true});await writeFile(path,JSON.stringify(settings,null,2),'utf8');return settings}
const safeExportName=(value,extension)=>{const base=String(value||'export').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').trim().replace(/[. ]+$/,'')||'export';return base.toLowerCase().endsWith(extension)?base:`${base}${extension}`};
async function chooseExportPath(owner,suggestedName,extension,filterName){const result=await dialog.showSaveDialog(owner,{title:PRODUCT_NAME,defaultPath:safeExportName(suggestedName,extension),filters:[{name:filterName,extensions:[extension.slice(1)]}]});return result.canceled||!result.filePath?null:result.filePath}
let printingHandlersRegistered=false;
function registerPrintingHandlers(){if(printingHandlersRegistered)return;printingHandlersRegistered=true;
 ipcMain.handle('alkarna:printing:list',async event=>(await event.sender.getPrintersAsync()).map(printer=>({name:printer.name,displayName:printer.displayName||printer.name,description:printer.description||'',status:printer.status,isDefault:Boolean(printer.isDefault)})));
 ipcMain.handle('alkarna:printing:get-settings',()=>getPrintingSettings());
 ipcMain.handle('alkarna:printing:set-settings',(_event,value)=>savePrintingSettings(value));
 ipcMain.handle('alkarna:printing:print',async(event,value)=>{
  const settings=normalizePrintSettings(value),silent=Boolean(value?.silent),printers=await event.sender.getPrintersAsync();
  if(settings.deviceName&&!printers.some(printer=>printer.name===settings.deviceName))return{ok:false,error:'printer-not-found'};
  const thermalWidth=THERMAL_PAPER_WIDTH_MICRONS[settings.profile],rawHeight=Number(value?.paperHeightMicrons),thermalHeight=Number.isFinite(rawHeight)?Math.max(50000,Math.min(1000000,Math.round(rawHeight))):null;
  const baseOptions={silent,printBackground:true,deviceName:settings.deviceName||undefined};
  const options=settings.profile==='a4'?{...baseOptions,pageSize:'A4',landscape:false}:thermalWidth&&thermalHeight?{...baseOptions,pageSize:{width:thermalWidth,height:thermalHeight},margins:{marginType:'none'},landscape:false}:{...baseOptions,usePrinterDefaultPageSize:true};
  const runPrint=printOptions=>new Promise(resolve=>event.sender.print(printOptions,(success,failureReason)=>{stamp(`print profile=${settings.profile} printer=${settings.deviceName||'windows-default'} silent=${silent} success=${success}${failureReason?` reason=${failureReason}`:''}`);resolve(success?{ok:true}:{ok:false,error:failureReason||'print-failed'})}));
  const result=await runPrint(options);
  if(result.ok||!thermalWidth||!thermalHeight||!/invalid printer settings/i.test(result.error))return result;
  stamp(`retry print profile=${settings.profile} with printer default page size`);
  return runPrint({...baseOptions,usePrinterDefaultPageSize:true});
 });
 ipcMain.handle('alkarna:printing:pdf',async(event,value)=>{
  const settings=normalizePrintSettings(value),thermalWidth=THERMAL_PAPER_WIDTH_MICRONS[settings.profile],rawHeight=Number(value?.paperHeightMicrons),thermalHeight=Number.isFinite(rawHeight)?Math.max(50000,Math.min(1000000,Math.round(rawHeight))):null;
  const filePath=await chooseExportPath(BrowserWindow.fromWebContents(event.sender),value?.suggestedName||'export','.pdf','PDF');
  if(!filePath)return{ok:false,canceled:true};
  const options=settings.profile==='a4'?{pageSize:'A4',landscape:false,printBackground:true,preferCSSPageSize:true}:thermalWidth&&thermalHeight?{pageSize:{width:thermalWidth/25400,height:thermalHeight/25400},landscape:false,printBackground:true,preferCSSPageSize:false}:{pageSize:'A4',landscape:false,printBackground:true,preferCSSPageSize:true};
  try{const pdf=await event.sender.printToPDF(options);await writeFile(filePath,pdf);stamp(`pdf export path=${filePath}`);return{ok:true,filePath}}catch(error){stamp(`pdf export failed: ${error?.stack||error}`);return{ok:false,error:error instanceof Error?error.message:'pdf-export-failed'}}
 });
 ipcMain.handle('alkarna:export:save',async(event,value)=>{
  const format=value?.format==='xlsx'?'xlsx':null;if(!format)return{ok:false,error:'unsupported-export-format'};
  const raw=value?.data;if(!(raw instanceof Uint8Array)&&!Buffer.isBuffer(raw))return{ok:false,error:'invalid-export-data'};
  const bytes=Buffer.from(raw);if(bytes.length>50*1024*1024)return{ok:false,error:'export-too-large'};
  const filePath=await chooseExportPath(BrowserWindow.fromWebContents(event.sender),value?.suggestedName||'export','.xlsx','Excel');
  if(!filePath)return{ok:false,canceled:true};
  try{await writeFile(filePath,bytes);stamp(`xlsx export path=${filePath}`);return{ok:true,filePath}}catch(error){stamp(`xlsx export failed: ${error?.stack||error}`);return{ok:false,error:error instanceof Error?error.message:'xlsx-export-failed'}}
 });
}
const stopServer=()=>new Promise(resolve=>{if(!server||server.exitCode!==null)return resolve();const timer=setTimeout(()=>{server?.kill('SIGKILL');resolve()},5000);server.once('exit',()=>{clearTimeout(timer);resolve()});server.kill()});
async function failStartup(){ready=false;stamp(`health timeout; log=${logPath}`);await stopServer();logStream?.end();dialog.showErrorBox(PRODUCT_NAME,`تعذر تشغيل الكرنة للعطور - تجربة 9.\nراجع سجل التشغيل:\n${logPath}`);app.quit()}
async function requestDesktopClose(){try{await nativeBackup?.waitForIdle()}catch{/* reported by the save caller */}return closeFlow.requestClose()}
async function installSecret(userData){
 if(!process.env.ALKARNA_V7_ORIGIN||!safeStorage.isEncryptionAvailable())return '';
 const folder=join(userData,'config'),file=join(folder,'install-v7.bin');
 try{
  try{return safeStorage.decryptString(await readFile(file))}
  catch(error){if(error.code!=='ENOENT')throw error}
  const secret=crypto.randomBytes(32).toString('hex');
  mkdirSync(folder,{recursive:true});
  await writeFile(file,safeStorage.encryptString(secret),{flag:'wx',mode:0o600});
  return secret;
 }catch{stamp('Device key unavailable. Local licensing remains available.');return ''}
}
function approvedPOS(target){
 if(!process.env.ALKARNA_V7_ORIGIN)return false;
 try{
  const url=new URL(target);
  if(url.protocol!=='https:'||url.username||url.password||url.origin!==new URL(process.env.ALKARNA_V7_ORIGIN).origin||
     url.pathname!=='/v7/pos'||!url.hash.startsWith('#ticket='))return false;
  const isolated=session.fromPartition('pos-'+crypto.randomUUID(),{cache:false});
  isolated.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
  const pos=new BrowserWindow({parent:window,show:false,width:1366,height:840,title:PRODUCT_NAME,webPreferences:{
   session:isolated,contextIsolation:true,nodeIntegration:false,sandbox:true,devTools:false
  }});
  const lock=(event,next)=>{try{if(new URL(next).origin===url.origin)return}catch{}event.preventDefault()};
  pos.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  pos.webContents.on('will-navigate',lock);
  pos.webContents.on('will-redirect',lock);
  // Bound the first navigation only. Never replay a sign-in ticket or close
  // an active checkout after a network interruption.
  let pending=true;
  const cancel=()=>{pending=false;clearTimeout(timer)};
  const fail=()=>{
   if(!pending)return;
   cancel();
   if(!pos.isDestroyed())pos.destroy();
   void currentLocale().then(locale=>{
    if(quitting||!window||window.isDestroyed())return;
    return dialog.showMessageBox(window,{type:'warning',title:PRODUCT_NAME,
     message:locale==='fr'?'Impossible d’ouvrir le magasin. Vérifiez la connexion puis reconnectez-vous.':
       'تعذّر فتح المتجر. تحقّق من اتصال الإنترنت ثم سجّل الدخول مجددًا.'});
   }).catch(()=>stamp('Unable to display the connection warning.'));
  };
  const timer=setTimeout(fail,15000);
  pos.once('closed',cancel);
  pos.webContents.once('did-navigate',(_event,_url,code)=>{if(code>=400)fail()});
  try{
   void pos.loadURL(target).then(()=>{
    if(!pending)return;
    cancel();
    if(!pos.isDestroyed())pos.show();
   },fail);
  }catch{fail()}
  return true;
 }catch{return true}
}
async function start(){
 registerPrintingHandlers();
 nativeBackup=createNativeBackupService({dialog,getWindow:()=>window,homeDirectory:app.getPath('home'),getLocale:currentLocale,log:stamp,writeBackup:createIsolatedBackupWriter()});
 registerNativeBackupHandler({ipcMain,service:nativeBackup,getWindow:()=>window,getOrigin:()=>serverUrl,fetchResponse:fetch,isClosing:()=>quitting||Boolean(closeFlow?.isActive())});
 const port=await freePort(),userData=app.getPath('userData'),root=app.isPackaged?join(process.resourcesPath,'alkarna-runtime'):process.cwd(),entry=app.isPackaged?join(root,'server.js'):join(root,'node_modules','next','dist','bin','next'),args=app.isPackaged?[entry]:[entry,'dev','-H','127.0.0.1','-p',String(port)];
 const logs=join(userData,'logs');mkdirSync(logs,{recursive:true});logPath=join(logs,'desktop-server.log');logStream=createWriteStream(logPath,{flags:'a'});stamp(`spawn port=${port} executable=${process.execPath} cwd=${root} entry=${entry}`);
 const installKey=await installSecret(userData);
 server=spawn(process.execPath,args,{cwd:root,env:{...process.env,ALKARNA_V7_INSTALL_SECRET:installKey,ALKARNA_V7_TRIAL:app.isPackaged?'1':'0',ELECTRON_RUN_AS_NODE:'1',NODE_ENV:app.isPackaged?'production':'development',ALKARNA_DESKTOP:'1',ALKARNA_DESKTOP_TOKEN:desktopToken,HOSTNAME:'127.0.0.1',PORT:String(port),ALKARNA_USER_DATA:userData,ALKARNA_DATABASE_PATH:join(userData,'data','alkarna-perfume.sqlite'),ALKARNA_LICENSE_STATE_PATH:join(process.env.LOCALAPPDATA||userData,'PayZone','AlKarna-Perfume-Trial9-Licensing','state-v2.json'),ALKARNA_LICENSE_DISABLE_REGISTRY:'1'},stdio:['ignore','pipe','pipe'],windowsHide:true});
 server.stdout.on('data',chunk=>logStream.write(chunk));server.stderr.on('data',chunk=>logStream.write(chunk));server.on('error',error=>stamp(`child error: ${error.stack||error}`));server.on('exit',(code,signal)=>{stamp(`child exit code=${code} signal=${signal}`);if(ready&&!quitting){dialog.showErrorBox(PRODUCT_NAME,`توقف خادم الكرنة بشكل غير متوقع.\nراجع سجل التشغيل:\n${logPath}`);window?.destroy();app.quit()}});
 const url=`http://127.0.0.1:${port}`;serverUrl=url;for(let i=0;i<120;i++){if(server.exitCode!==null)break;try{const response=await fetch(`${url}/api/health`);if(response.status===200){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,250))}if(!ready)return failStartup();stamp('health ready');stamp(`native-save app=${app.getVersion()} electron=${process.versions.electron} chrome=${process.versions.chrome} platform=${process.platform}`);
 window=new BrowserWindow({title:PRODUCT_NAME+' — '+app.getVersion(),width:1500,height:900,minWidth:1100,minHeight:700,icon:join(root,'public','alkarna-logo.png'),webPreferences:{preload:join(__dirname,'preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true}});const expectedOrigin=new URL(url).origin,isLocal=target=>{try{return new URL(target).origin===expectedOrigin}catch{return false}};
 window.on('page-title-updated',event=>{event.preventDefault();window.setTitle(PRODUCT_NAME+' — '+app.getVersion())});
 window.webContents.on('preload-error',(_event,_preloadPath,error)=>stamp(`preload failed code=${error?.code||'unknown'} message=${error?.message||'unknown'}`));
 Menu.setApplicationMenu(null);window.webContents.setWindowOpenHandler(({url:target})=>{if(isLocal(target))return{action:'allow'};if(!approvedPOS(target))shell.openExternal(target);return{action:'deny'}});window.webContents.on('will-navigate',(event,target)=>{if(!isLocal(target))event.preventDefault()});
 closeFlow=createCloseFlow({dialog,window:()=>window,saveBackup:()=>nativeBackup.save(signal=>fetch(`${serverUrl}/api/desktop/backup`,{signal,redirect:'error',headers:{'x-alkarna-desktop-token':desktopToken,'accept-encoding':'identity'}})),fetchBackup:async()=>{const response=await fetch(`${serverUrl}/api/desktop/backup`,{headers:{'x-alkarna-desktop-token':desktopToken}});if(!response.ok)throw Error(`backup HTTP ${response.status}`);return Buffer.from(await response.arrayBuffer())},writeBackup:writeFile,getLocale:currentLocale,onFailure:async error=>{stamp(`backup failed: ${error.stack||error}`)},approveQuit:async()=>{quitting=true;await stopServer();logStream?.end();app.quit()}});
 window.on('close',event=>{if(quitting||closeFlow.isApproved())return;event.preventDefault();void requestDesktopClose().then(closed=>{if(!closed&&window&&!window.isDestroyed()){window.focus();window.webContents.focus()}})});
 await session.defaultSession.cookies.remove(url,'conta_session');
 await window.loadURL(url);
 window.webContents.on('did-fail-load',(_event,errorCode,errorDescription,validatedURL,isMainFrame)=>{
  if(!isMainFrame||quitting||!isLocal(validatedURL))return;
  stamp(`main-frame load failed code=${errorCode} description=${errorDescription} url=${validatedURL}`);
  const recovery=`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>${PRODUCT_NAME}</title><style>body{font-family:Tahoma,Arial,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#f7f8fa;color:#1f2937}.card{width:min(520px,88vw);background:white;border:1px solid #ddd;border-radius:14px;padding:28px;text-align:center;box-shadow:0 12px 36px #0002}button{border:0;border-radius:9px;padding:10px 18px;background:#1967d2;color:white;font-weight:700;cursor:pointer}</style><body><div class="card"><h2>تعذر تحميل الصفحة داخل الكرنة للعطور - تجربة 9</h2><p>لم يتم إغلاق البرنامج أو تغيير البيانات. اضغط إعادة المحاولة للرجوع إلى النظام.</p><button onclick="location.replace('${url}')">إعادة المحاولة</button></div></body></html>`;
  void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(recovery)}`).catch(error=>stamp(`recovery page failed: ${error.stack||error}`));
 });
 window.maximize();
}
app.whenReady().then(()=>{app.setAppUserModelId(APP_ID);return start()}).catch(async error=>{stamp(`startup error: ${error.stack||error}`);await failStartup()});
app.on('before-quit',event=>{if(quitting)return;if(!ready||!closeFlow){quitting=true;return}event.preventDefault();void requestDesktopClose().then(closed=>{if(!closed&&window&&!window.isDestroyed()){window.focus();window.webContents.focus()}})});app.on('window-all-closed',()=>{if(quitting)app.quit()});
