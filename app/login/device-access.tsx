"use client";
import { useEffect, useRef, useState } from "react";
import { MirrorBackupPanel } from "./mirror-backup-panel";
import { useI18n } from "../i18n/provider";
import { translateApiError } from "../i18n/api-errors";
import { isDeviceInfo, request, type DeviceInfo, type Reply } from "./device-request";

export function useAccess(enabled:boolean,loginScreen=false){
  const [info,setInfo]=useState<DeviceInfo>();
  const [failed,setFailed]=useState(false),[attempt,setAttempt]=useState(0);
  useEffect(()=>{
    if(!enabled)return;
    const controller=new AbortController();
    let timer:number|undefined;
    async function check(retry=true){
      const response=await request("info",{},controller.signal);
      if(controller.signal.aborted)return;
      if(loginScreen&&response.status==="already_cloud"){enterShop("/");return}
      if(isDeviceInfo(response)){
        setInfo(response);setFailed(false);
        if(loginScreen&&response.mirrorHeld){
          const result=await request("resumeRestore",{},controller.signal);
          if(!controller.signal.aborted)timer=window.setTimeout(()=>void check(),result.error||result.busy?6000:500);
        }
      }else{
        // Only retry the read. Never fall back to local auth or resend passwords.
        setFailed(true);
        if(retry)timer=window.setTimeout(()=>void check(false),2000);
      }
    }
    void check();
    return ()=>{controller.abort();window.clearTimeout(timer)};
  },[enabled,attempt,loginScreen]);
  return {info,failed,retry:()=>{setFailed(false);setAttempt(n=>n+1)}};
}
function useLabels(){
  const {locale}=useI18n();
  return (ar:string,fr:string)=>locale==="ar"?ar:fr;
}
export function ShopPasswordHelp(){
  const t=useLabels();
  return <details style={{fontSize:12,lineHeight:1.6,color:"#475467"}}>
    <summary style={{cursor:"pointer",fontWeight:700,color:"#145b47"}}>
      {t("نسيت كلمة مرور المتجر؟","Mot de passe du magasin oublié ?")}
    </summary>
    <p style={{margin:"5px 0 0"}}>{t(
      "اطلب من مسؤول ContaTools تغيير كلمة مرور الأجهزة من «المتاجر» ثم «إعدادات الدخول». أعد الدخول بالحساب نفسه دون فصل الجهاز أو إعادة تفعيله.",
      "Demandez au responsable de ContaTools de changer le mot de passe des appareils dans « Magasins » puis « Paramètres de connexion ». Reconnectez-vous avec le même compte, sans dissocier ni réactiver l’appareil."
    )}</p>
  </details>;
}
function failure(t:ReturnType<typeof useLabels>,code:string){
  switch(code){
    case "desktop_required":return t("تحقق من نوع المتجر وإصدار البرنامج. هذا المتجر يتطلب نسخة ويندوز متوافقة.","Vérifiez le type de magasin et la version du logiciel. Une version Windows compatible est requise.");
    case "expired":return t("توقف انتظار الاعتماد. سجّل الدخول مجددًا عند الموافقة.","Délai d’attente dépassé. Reconnectez-vous après approbation.");
    case "timeout":return t("تأخر الرد. تحقّق من الاتصال وحاول مجددًا.","Le délai de réponse est dépassé. Vérifiez la connexion et réessayez.");
    case "denied":return t("لم تتم الموافقة على هذا الجهاز.","Cet appareil n’est pas autorisé.");
    case "credentials":return t("تحقق من اسم المستخدم وكلمة المرور.","Vérifiez vos identifiants.");
    case "limited":return t("محاولات كثيرة. انتظر دقيقة ثم أعد المحاولة.","Trop de tentatives. Réessayez dans une minute.");
    case "owner":return t("ادخل بحساب المالك المحلي واربط الجهاز من إعدادات الترخيص.","Connectez-vous comme propriétaire local puis ouvrez les réglages de licence.");
    case "linked":return t("افصل المتجر السابق قبل الربط.","Dissociez le magasin précédent.");
    case "license":return t("يلزم ترخيص صالح لهذا الجهاز للعمل المحلي.","Une licence valide est nécessaire pour le mode local.");
    case "retry":return t("أعد تسجيل الدخول لتأكيد الربط.","Reconnectez-vous pour confirmer.");
    default:return t("تعذّر الاتصال بالخدمة. حاول مجددًا.","Service indisponible. Réessayez.");
  }
}
type Source="fresh"|"existing";
function LinkChoice({reply,info,busy,confirm,cancel}:{
  reply:Reply;info?:DeviceInfo;busy:boolean;confirm:(source:Source,owner:boolean)=>void;cancel:()=>void;
}){
  const t=useLabels();
  const [chosen,setChosen]=useState<Source>();
  const [allowOwnerLogin,setAllowOwnerLogin]=useState(false);
  const linked=reply.linked===true;
  const source=linked?"existing":chosen;
  const canCreate=!(reply.hasFreshShop??info?.hasFreshShop)&&!(reply.isFresh??info?.isFresh);
  const ownerChoice=linked||(source==="existing"&&(reply.hasUsers??info?.hasUsers)===true);
  return <div className="store-link-decision">
    <div><strong>{linked?t("الدخول بحساب المتجر","Connexion au magasin"):t("متابعة المدير","Suivi par le responsable")}</strong>
      <p><bdi>{reply.shopName}</bdi> · <bdi>{reply.shopId}</bdi></p>
    </div>
    {!linked&&<fieldset disabled={busy} className="store-link-sources">
      <legend>{t("أي سجل تريد ربطه؟","Quel historique associer ?")}</legend>
      {canCreate&&<label className="store-link-option">
        <input type="radio" name="source" value="fresh" checked={source==="fresh"} onChange={()=>{setChosen("fresh");setAllowOwnerLogin(false)}}/>
        <span><strong>{t("متجر جديد من الصفر","Nouveau magasin vide")}</strong>
          <small>{t("يبدأ المدير بمتابعة الحركات الجديدة فقط. تبقى بياناتك الحالية على هذا الجهاز.","Seules les nouvelles opérations seront partagées. Vos données actuelles restent sur cet appareil.")}</small></span>
      </label>}
      <label className="store-link-option">
        <input type="radio" name="source" value="existing" checked={source==="existing"} onChange={()=>setChosen("existing")}/>
        <span><strong>{t("المتجر الحالي","Magasin actuel")}</strong>
          <small>{t("يُرسل سجل هذا المتجر وحركاته القادمة إلى المدير للقراءة فقط.","Son historique et ses prochaines opérations seront transmis au responsable en lecture seule.")}</small></span>
      </label>
      {!canCreate&&<small>{info?.isFresh?t("أنت في المتجر المنفصل حاليًا.","Vous utilisez le magasin séparé."):t("لديك متجر منفصل. يمكنك فتحه من إعدادات الربط.","Un magasin séparé existe déjà. Ouvrez-le depuis les réglages de liaison.")}</small>}
    </fieldset>}
    {ownerChoice&&<label className="store-link-option">
      <input type="checkbox" name="allowOwnerLogin" disabled={busy} checked={allowOwnerLogin} onChange={e=>setAllowOwnerLogin(e.target.checked)}/>
      <span><strong>{t("السماح بالدخول بصلاحيات حسابي المحلي","Utiliser les droits de mon compte local")}</strong>
        <small>{t("كل من لديه بيانات حساب المتجر يستطيع الدخول على هذا الجهاز بنفس صلاحيات حسابي المحلي.","Sur cet appareil, toute personne disposant des identifiants du magasin aura les mêmes droits que mon compte local.")}</small></span>
    </label>}
    <div className="login-actions">
      <button type="button" className="primary" disabled={busy||!source||(linked&&!allowOwnerLogin)} onClick={()=>{if(source)confirm(source,ownerChoice&&allowOwnerLogin)}}>{busy?t("جارٍ الحفظ…","Enregistrement…"):linked?t("تفعيل الدخول","Activer"):t("تأكيد الربط","Confirmer")}</button>
      <button type="button" className="soft" disabled={busy} onClick={cancel}>{t("إلغاء","Annuler")}</button>
    </div>
  </div>;
}
function enterShop(path:"/"|"/login"){
  // Settings can switch shops without passing through the login page first.
  // The previous shop’s draft must never appear in the destination.
  for(const key of Object.keys(sessionStorage))if(key.startsWith("conta:"))sessionStorage.removeItem(key);
  window.location.replace(path);
}
export function useRemoteLogin(info?:DeviceInfo){
  const t=useLabels();
  const [reply,setReply]=useState<Reply>({}),[confirming,setConfirming]=useState(false);
  const current=useRef<AbortController|null>(null);
  const timer=useRef<number|undefined>(undefined);
  function stop(){
    current.current?.abort();
    current.current=null;
    window.clearTimeout(timer.current);
  }
  useEffect(()=>()=>stop(),[]);
  function clear(){stop();setReply({});setConfirming(false)}
  function finish(result:Reply){
    current.current=null;
    if(result.status==="cloud"||result.status==="mirror"||result.status==="local"){enterShop("/");return}
    setReply(result);
  }
  async function login(username:string,password:string){
    if(current.current)return;
    const controller=new AbortController();
    current.current=controller;
    const deadline=Date.now()+10*60_000;
    setReply({});
    // A password is held only for this pending attempt. Never retry a failed,
    // timed-out or rejected login. Never store it on the device.
    async function check(){
      if(controller.signal.aborted)return;
      if(Date.now()>=deadline){finish({error:"expired"});return}
      const result=await request("login",{username,password},controller.signal);
      if(controller.signal.aborted)return;
      if(result.status==="pending"){
        setReply(result);
        timer.current=window.setTimeout(()=>void check(),10_000);
        return;
      }
      finish(result);
    }
    await check();
  }
  async function confirm(source:Source,allowOwnerLogin:boolean){
    if(!reply.token||current.current)return;
    const controller=new AbortController();
    current.current=controller;
    setConfirming(true);
    const result=await request("confirm",{token:reply.token,source,allowOwnerLogin},controller.signal);
    if(controller.signal.aborted)return;
    setConfirming(false);
    finish(result);
  }
  const message=reply.status==="confirm"?<LinkChoice reply={reply} info={info} busy={confirming} confirm={confirm} cancel={clear}/>:
  reply.status==="pending"?<div className="store-link-decision">
    <div role="status">
      <strong>{t("طلب اعتماد الجهاز قيد الانتظار","Approbation de l’appareil en attente")}</strong>
      <p>{t("سيُفتح المتجر تلقائيًا بعد الموافقة. اترك هذه الشاشة مفتوحة.","Le magasin s’ouvrira après approbation. Gardez cet écran ouvert.")}</p>
      {reply.deviceId&&<bdi>{reply.deviceId}</bdi>}
    </div>
    <button type="button" className="soft" onClick={clear}>{t("إيقاف الانتظار","Arrêter l’attente")}</button>
  </div>:reply.error?<p role="alert" className="login-error">{failure(t,reply.error)}</p>:null;
  return {login,message,clear,confirming:reply.status==="confirm"||reply.status==="pending"};
}
export function ActivationText({disabled,install}:{disabled:boolean;install:(file:File)=>Promise<void>}){
  const t=useLabels();
  const [code,setCode]=useState(""),[invalid,setInvalid]=useState(false);
  async function paste(){
    const raw=code.trim();
    try{
      if(!raw||raw.length>131072)throw Error();
      const value=raw.startsWith("{")?raw:Uint8Array.from(atob(raw.replace(/\s/g,"").replace(/_/g,"/").replace(/-/g,"+")),x=>x.charCodeAt(0));
      const file=new File([value],"activation.alkarna-license",{type:"application/json"});
      if(file.size>65536)throw Error();
      await install(file);
    }catch{setInvalid(true)}
  }
  return <details className="license-section"><summary style={{cursor:"pointer",fontWeight:700}}>{t("لصق نص التفعيل","Coller le code d’activation")}</summary>
    <textarea rows={3} style={{width:"100%",resize:"vertical",marginBlock:8}} dir="ltr" spellCheck={false} autoComplete="off" aria-label={t("نص التفعيل","Code d’activation")} value={code} disabled={disabled} onChange={e=>{setCode(e.target.value);setInvalid(false)}}/>
    <button type="button" className="primary" disabled={disabled||!code.trim()} onClick={()=>void paste()}>{t("تفعيل بالنص","Activer par code")}</button>
    {invalid&&<p role="alert">{t("نص التفعيل غير صالح.","Code invalide.")}</p>}
  </details>;
}
export function OfflinePanel({back}:{back:()=>void}){
  const t=useLabels(),{locale}=useI18n();
  const [device,setDevice]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState("");
  useEffect(()=>{
    let stop=false;
    void fetch("/api/license/device").then(async r=>r.ok?r.json():Promise.reject()).then(v=>{if(!stop)setDevice(v.deviceId)}).catch(()=>{if(!stop)setDevice("—")});
    return ()=>{stop=true};
  },[]);
  async function install(file:File){
    setBusy(true);setError("");
    try{
      const response=await fetch("/api/license/install",{method:"POST",headers:{"content-type":"application/json"},body:file});
      if(!response.ok){
        const value=await response.json();
        setError(response.status===401?t("سجّل دخولك المحلي ثم افتح إعدادات الترخيص.","Connectez-vous localement puis ouvrez les réglages de licence."):translateApiError(locale,value.error));return;
      }
      window.location.replace("/");
    }catch{setError(t("تعذّر قراءة التفعيل.","Impossible de lire la licence."))}
    finally{setBusy(false)}
  }
  return <>
    <p className="login-title">{t("التفعيل بدون إنترنت","Activation hors ligne")}</p>
    <label>{t("رقم الجهاز","Identifiant de l’appareil")}<input readOnly dir="ltr" value={device} onFocus={e=>e.target.select()}/></label>
    <button type="button" className="soft" disabled={!device||device==="—"} onClick={()=>void navigator.clipboard.writeText(device).catch(()=>setError(t("حدّد الرقم وانسخه يدويًا.","Sélectionnez l’identifiant et copiez-le.")))}>{t("نسخ الرقم","Copier l’identifiant")}</button>
    <label className="file-button license-upload">{t("رفع ملف الترخيص","Importer la licence")}
      <input type="file" hidden accept=".alkarna-license,.json,.txt" disabled={busy} onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value="";if(file)void install(file)}}/></label>
    <ActivationText disabled={busy} install={install}/>
    {error&&<p role="alert" className="login-error">{error}</p>}
    <button type="button" className="soft" disabled={busy} onClick={back}>{t("العودة لتسجيل الدخول","Retour à la connexion")}</button>
  </>;
}
export function MirrorSync(){
  const t=useLabels();
  const [restore,setRestore]=useState(false);
  useEffect(()=>{
    let closed=false,timer:number|undefined,running=false;
    const pump=async()=>{
      if(closed||running)return;
      running=true;
      window.clearTimeout(timer);
      const result=await request("sync");
      running=false;
      if(closed)return;
      if(result.mirrorRestored){window.location.reload();return}
      if(result.mirrorHeld||result.mirrorRestore)setRestore(true);else if(!result.error&&!result.busy)setRestore(false);
      if(!closed&&!result.disconnected)timer=window.setTimeout(pump,result.pending||result.busy?1500:result.error?15000:5000);
    };
    window.addEventListener("online",pump);
    void pump();
    return ()=>{closed=true;window.clearTimeout(timer);window.removeEventListener("online",pump)};
  },[]);
  return restore?<aside className="license-section" role="alert" style={{position:"fixed",insetInlineEnd:18,bottom:18,zIndex:2000,padding:16,background:"white"}}>{t("طلب استعادة نسخة احتياطية. افتح إعدادات ربط المحل لمراجعتها؛ وإذا كانت الاستعادة معلقة فانتظر التحقق.","Une restauration est demandée. Ouvrez les paramètres du magasin pour la vérifier, ou attendez la confirmation si elle est en cours.")}</aside>:null;
}
export function ManagerConnection(){
  const {info,failed,retry}=useAccess(windowAvailable()),remote=useRemoteLogin(info),t=useLabels();
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  if(failed)return <button type="button" className="soft" onClick={retry}>{t("إعادة تحميل إعدادات الربط","Recharger les paramètres de connexion")}</button>;
  if(!info?.manager||(!info.online&&!info.shopName&&!info.hasFreshShop&&!info.isFresh))return null;
  const linked=!!info.shopName;
  const enable=linked&&info.hasUsers&&!info.ownerLogin;
  async function change(action:"unlink"|"original"|"resume"){
    if(busy||remote.confirming)return;
    const message=action==="unlink"?
      t("سيُوقَف إرسال الحركات الجديدة. هل تريد فصل الربط؟","Dissocier ce magasin et arrêter l’envoi ?"):
      t("سيُغلق المتجر الحالي مع حفظ بياناته على الجهاز. هل تريد تبديل المتجر؟","Fermer ce magasin et en ouvrir un autre ? Les données resteront sur cet appareil.");
    if(!window.confirm(message))return;
    setBusy(true);setError("");
    const result=await request(action);
    if(result.error){setError(failure(t,result.error));setBusy(false);return}
    if(action==="unlink")window.location.reload();
    else enterShop("/login");
  }
  return <details className="license-section">
    <summary style={{cursor:"pointer"}}>{t("ربط المتجر بحساب المدير","Associer le magasin au responsable")}</summary>
    {linked&&!remote.confirming&&<>
      <MirrorBackupPanel/>
      <p><bdi>{info.shopName}</bdi> · {t("حركات بانتظار الإرسال","Opérations en attente")} {info.pending}</p>
      <button type="button" className="soft" disabled={busy} onClick={()=>void change("unlink")}>{t("فصل الربط","Dissocier")}</button>
    </>}
    {!remote.confirming&&(info.isFresh||info.hasFreshShop)&&<div className="store-link-profile">
      <small>{info.isFresh?t("هذا هو المتجر المنفصل.","Ce magasin est séparé."):t("يوجد متجر منفصل على هذا الجهاز.","Un autre magasin existe sur cet appareil.")} {linked&&t("افصل الربط قبل التبديل.","Dissociez le magasin avant de changer.")}</small>
      {!linked&&<button type="button" className="soft" disabled={busy} onClick={()=>void change(info.isFresh?"original":"resume")}>
        {info.isFresh?t("العودة إلى المتجر الأصلي","Revenir au magasin d’origine"):t("فتح المتجر المنفصل","Ouvrir le magasin séparé")}
      </button>}
    </div>}
    {error&&<p role="alert" className="login-error">{error}</p>}
    {info.online&&(!linked||enable)&&<form style={{display:"grid",gap:8,marginTop:10}} onSubmit={async e=>{
      e.preventDefault();if(busy||remote.confirming)return;
      const form=e.currentTarget,body=new FormData(form);
      if(!body.get("username")||!body.get("password"))return;
      const secret=form.elements.namedItem("password");
      if(secret instanceof HTMLInputElement)secret.value="";
      setBusy(true);setError("");
      await remote.login(String(body.get("username")||""),String(body.get("password")||""));
      setBusy(false);
    }}>{!remote.confirming&&<>
      <label>{t("اسم حساب المتجر","Compte du magasin")}<input required name="username" disabled={busy} autoComplete="off"/></label>
      <label>{t("كلمة المرور","Mot de passe")}<input required type="password" name="password" disabled={busy} autoComplete="off"/></label>
      <ShopPasswordHelp/>
      <button className="primary" disabled={busy}>{busy?t("جارٍ التحقق…","Vérification…"):enable?t("تفعيل الدخول بحساب المتجر","Activer la connexion au magasin"):t("طلب اعتماد الجهاز","Demander l’approbation")}</button>
    </>}{remote.message}</form>}
  </details>;
}
function windowAvailable(){return typeof window!=="undefined"&&window.location.protocol!=="file:"}
