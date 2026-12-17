"use client";
import { useEffect, useState, type ReactNode } from "react";
import { useI18n } from "../i18n/provider";
import { translateApiError } from "../i18n/api-errors";

type DeviceInfo={online:boolean;setup:boolean;manager:boolean;shopName?:string;pending?:number};
type Reply={status?:string;error?:string;token?:string;url?:string;shopId?:string;deviceId?:string;disconnected?:boolean}&Partial<DeviceInfo>;
async function request(action:string,options:Record<string,string>={}):Promise<Reply>{
  try{
    const response=await fetch("/api/unified",{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify({action,...options})});
    return await response.json();
  }catch{return {error:"unavailable"}}
}
export function useAccess(enabled:boolean){
  const [info,setInfo]=useState<DeviceInfo>();
  useEffect(()=>{
    if(!enabled)return;
    let stop=false;
    void request("info").then(r=>{if(!stop)setInfo({online:!!r.online,manager:!!r.manager,setup:!!r.setup,shopName:r.shopName,pending:r.pending})});
    return ()=>{stop=true};
  },[enabled]);
  return info;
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
export function useRemoteLogin(){
  const t=useLabels();
  const [reply,setReply]=useState<Reply>({}),[confirming,setConfirming]=useState(false);
  async function login(username:string,password:string){
    setReply({});
    const r=await request("login",{username,password});
    if(r.status==="cloud"&&r.url&&r.url.startsWith("https://")){
      window.open(r.url,"_blank","noopener,noreferrer");
      setReply({status:"cloud"});
    }else setReply(r);
  }
  async function confirm(){
    if(!reply.token)return;
    setConfirming(true);
    const result=await request("confirm",{token:reply.token});
    setConfirming(false);
    if(result.status==="mirror"){window.location.replace("/");return}
    setReply(result);
  }
  const clear=()=>setReply({});
  const message=reply.status==="confirm"?<div className="license-section">
    <h3>{reply.shopName}</h3><bdi>{reply.shopId}</bdi>
    <p>{t("عند التأكيد سيُرسل سجل المتجر المحلي والحركات الجديدة إلى حساب المدير للعرض فقط. تحقق من اسم المتجر ورقمه قبل الربط.","Après confirmation, l’historique et les nouvelles opérations seront transmis au responsable en lecture seule. Vérifiez le magasin et son identifiant.")}</p>
    <div className="login-actions"><button type="button" className="primary" disabled={confirming} onClick={()=>void confirm()}>{t("تأكيد الربط","Confirmer")}</button>
    <button type="button" className="soft" disabled={confirming} onClick={clear}>{t("إلغاء","Annuler")}</button></div>
  </div>:reply.status==="pending"?<p role="status">{t("طلب اعتماد الجهاز قيد الانتظار. أعد الدخول بعد الموافقة.","Demande envoyée. Reconnectez-vous après approbation.")} <bdi>{reply.deviceId}</bdi></p>:
  reply.status==="cloud"?<p role="status">{t("فُتحت نافذة المتجر المتصل.","Le magasin en ligne est ouvert.")}</p>:
  reply.error?<p role="alert" className="login-error">{failure(t,reply.error)}</p>:null;
  return {login,message,clear,confirming:reply.status==="confirm"};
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
  useEffect(()=>{
    let closed=false,timer:number|undefined,running=false;
    const pump=async()=>{
      if(closed||running)return;
      running=true;
      window.clearTimeout(timer);
      const result=await request("sync");
      running=false;
      if(!closed&&!result.disconnected)timer=window.setTimeout(pump,result.pending?1500:30000);
    };
    window.addEventListener("online",pump);
    void pump();
    return ()=>{closed=true;window.clearTimeout(timer);window.removeEventListener("online",pump)};
  },[]);
  return null;
}
export function ManagerConnection(){
  const info=useAccess(windowAvailable()),remote=useRemoteLogin(),t=useLabels();
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  if(!info?.manager||(!info.online&&!info.shopName))return null;
  let panel:ReactNode;
  if(info.shopName)panel=<><p>{info.shopName} · {t("حركات بانتظار الإرسال","Opérations en attente")} {info.pending}</p>
    <button type="button" className="soft" disabled={busy} onClick={async()=>{
      if(!window.confirm(t("سيُوقَف إرسال الحركات الجديدة. هل تريد فصل الربط؟","Dissocier ce magasin et arrêter l’envoi ?")))return;
      setBusy(true);const result=await request("unlink");setBusy(false);
      if(result.error)setError(failure(t,result.error));else window.location.reload();
    }}>{t("فصل الربط","Dissocier")}</button>{error&&<p role="alert">{error}</p>}</>;
  else panel=<form style={{display:"grid",gap:8}} onSubmit={async e=>{
    e.preventDefault();if(busy||remote.confirming)return;
    const form=e.currentTarget,body=new FormData(form);form.reset();
    setBusy(true);await remote.login(String(body.get("username")||""),String(body.get("password")||""));setBusy(false);
  }}>{!remote.confirming&&<>
    <label>{t("اسم حساب المتجر","Compte du magasin")}<input required name="username" autoComplete="off"/></label>
    <label>{t("كلمة المرور","Mot de passe")}<input required type="password" name="password" autoComplete="off"/></label>
    <button className="primary" disabled={busy}>{t("طلب اعتماد الجهاز","Demander l’approbation")}</button>
    <ShopPasswordHelp/>
  </>}{remote.message}</form>;
  return <details className="license-section"><summary style={{cursor:"pointer"}}>{t("ربط المتجر بحساب المدير","Associer le magasin au responsable")}</summary>{panel}</details>;
}
function windowAvailable(){return typeof window!=="undefined"&&window.location.protocol!=="file:"}
