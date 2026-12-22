"use client";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useI18n } from "../i18n/provider";
import { translateApiError } from "../i18n/api-errors";
import { OfflinePanel, ShopPasswordHelp, useAccess, useRemoteLogin } from "./device-access";
import styles from "./store-access.module.css";

export function LoginForm({exitButton,deviceEntry=false}:{exitButton:ReactNode;deviceEntry?:boolean}) {
  const {t,locale}=useI18n();
  const ar=locale==="ar";
  const {info:access,failed,retry}=useAccess(deviceEntry,true),remote=useRemoteLogin(access);
  const [offline,setOffline]=useState(false),[offerStore,setOfferStore]=useState(false);
  const [mode,setMode]=useState<"local"|"store">();
  const loading=deviceEntry&&!access;
  const transferred=false;
  const rememberedStore=access?.preferred==="mirror"||access?.preferred==="cloud";
  const server=transferred||!!access?.online&&(mode?mode==="store":access.setup||rememberedStore||access.hasUsers===false);
  const hasLocal=deviceEntry&&!!access&&!access.setup&&!transferred;
  const direct=hasLocal&&access?.hasLicense&&access?.hasUsers===false;
  const switchable=hasLocal&&access?.online&&!direct;
  const [entered,setUsername]=useState<string>(),[password,setPassword]=useState(""),[error,setError]=useState(""),[submitting,setSubmitting]=useState(false);
  const username=entered??(rememberedStore===server?access?.username??"":"");
  const usernameRef=useRef<HTMLInputElement>(null),passwordRef=useRef<HTMLInputElement>(null),router=useRouter();
  const active=useRef(false);
  useEffect(()=>{if(!error)return;const timer=window.setTimeout(()=>setError(""),2800);return()=>window.clearTimeout(timer)},[error]);
  function clearEntry(){
    setUsername("");setPassword("");setError("");setOfferStore(false);remote.clear();
  }
  function select(next:"local"|"store"){
    if(active.current||remote.confirming)return;
    clearEntry();setMode(next);setUsername(undefined);
  }
  async function loginOnline(){
    if(active.current)return;
    active.current=true;setSubmitting(true);setOfferStore(false);setPassword("");setError("");
    try{await remote.login(username,password)}
    finally{active.current=false;setSubmitting(false)}
  }
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(loading||submitting||remote.confirming||active.current||offerStore)return;
    if(!transferred&&deviceEntry&&username==="0000"&&!password){clearEntry();setOffline(true);return}
    if(server){
      // A different name can be a local employee. A remembered store only authorizes its own name.
      if(!mode&&!transferred&&!access?.setup&&access?.username&&username.trim()!==access.username){
        setOfferStore(true);return;
      }
      return loginOnline();
    }
    active.current=true;setSubmitting(true);setError("");remote.clear();
    try {
      const body=new FormData();body.set("username",username);body.set("password",password);
      const headers=new Headers({"x-alkarna-login-ui":"1"});
      const response=await fetch("/api/auth/login",{method:"POST",headers,body,redirect:"error",signal:AbortSignal.timeout(15000)});
      const result=await response.json() as {ok:boolean;field?:"username"|"password";error?:string;storeCandidate?:boolean};
      if(response.ok&&result.ok){router.replace("/");router.refresh();return}
      setError(translateApiError(locale,result.error??"تعذر تسجيل الدخول"));
      if(result.field==="username"){setUsername("");requestAnimationFrame(()=>usernameRef.current?.focus())}
      else if(result.field==="password"){setPassword("");requestAnimationFrame(()=>passwordRef.current?.focus())}
    } catch {setError(t("تعذر الاتصال بالتطبيق"))} finally {active.current=false;setSubmitting(false)}
  }
  if(access?.mirrorHeld)return <><p role="status">{ar?"استعادة نسخة احتياطية معلقة. ستستأنف تلقائياً عند الاتصال. لن تتغير حسابات الدخول أو الترخيص.":"Restauration de sauvegarde en attente. La vérification reprend automatiquement à la connexion. Les comptes et la licence restent inchangés."}</p>{exitButton}</>;
  if(offline)return <OfflinePanel back={()=>setOffline(false)}/>;
  if(offerStore)return <>
    <p className="login-title">{ar?"تسجيل الدخول بحساب آخر":"Autre compte"}</p>
    <strong style={{textAlign:"center",overflowWrap:"anywhere"}}><bdi>{username}</bdi></strong>
    <p style={{margin:0,fontSize:13,lineHeight:1.7}}>{ar?"هل تريد إرسال اسم المستخدم وكلمة المرور إلى خادم المتجر لتسجيل الدخول عبر الإنترنت؟":"Envoyer ces identifiants au serveur du magasin pour se connecter en ligne ?"}</p>
    <div className="login-actions">
      <button type="button" className="login-exit" onClick={()=>{setOfferStore(false);requestAnimationFrame(()=>usernameRef.current?.select())}}>{ar?"تصحيح الاسم":"Corriger le nom"}</button>
      <button type="button" className="login-submit" onClick={()=>{setMode("store");void loginOnline()}}>{ar?"دخول عبر الإنترنت":"Connexion en ligne"}</button>
    </div>
    {server&&switchable&&<button type="button" className={styles.localLink} onClick={()=>select("local")}>{ar?"حساب محلي":"Compte local"}</button>}
  </>;
  const directOnly=direct&&!server&&!access?.online;
  return <>
    {deviceEntry&&<p className="login-title">{server&&!switchable?(ar?"دخول المتجر عبر الإنترنت":"Connexion au magasin en ligne"):t("تسجيل الدخول")}</p>}
    {loading&&(failed?<div role="alert">
      <p>{ar?"تعذّر تحديد طريقة الدخول على هذا الجهاز.":"Impossible de déterminer le mode de connexion de cet appareil."}</p>
      <button type="button" className="soft" onClick={retry}>{ar?"إعادة المحاولة":"Réessayer"}</button>
    </div>:<p role="status">{ar?"جارٍ التحقق من إعدادات الجهاز…":"Vérification des paramètres de l’appareil…"}</p>)}
    {transferred&&<p role="status">{access?.shopName} · {ar?"تعدد الأجهزة مُفعّل. سجّل الدخول عبر الإنترنت.":"Mode en ligne actif. Connectez-vous."}</p>}
    {switchable&&!remote.confirming&&<div className={styles.tabs} role="group" aria-label={ar?"طريقة الدخول":"Mode de connexion"}>
      <button type="button" aria-pressed={!server} disabled={submitting} onClick={()=>{if(server)select("local")}}>{ar?"حساب محلي":"Compte local"}</button>
      <button type="button" aria-pressed={server} disabled={submitting} onClick={()=>{if(!server)select("store")}}>{ar?"المتجر عبر الإنترنت":"Magasin en ligne"}</button>
    </div>}
    {remote.message}
    {!remote.confirming&&!directOnly&&<form onSubmit={submit}>
      <label>{t("اسم المستخدم")}<input ref={usernameRef} name="username" required disabled={loading} readOnly={submitting} autoCapitalize="none" spellCheck={false} autoComplete={server||loading?"off":"username"} value={username} onChange={event=>{setUsername(event.target.value);remote.clear()}}/></label>
      <label>{t("كلمة المرور")}<input ref={passwordRef} name="password" type="password" disabled={loading} readOnly={submitting} required={transferred||!deviceEntry||username!=="0000"} autoComplete={server||loading?"off":"current-password"} value={password} onChange={event=>{setPassword(event.target.value);remote.clear()}}/></label>
      {server&&<ShopPasswordHelp/>}
      {error&&<p className="login-error" role="alert">{error}</p>}
      <div className="login-actions"><button className="login-submit" type="submit" disabled={submitting||loading}>{submitting?t("جارٍ الدخول..."):t("تسجيل الدخول")}</button>{exitButton}</div>
    </form>}
    {direct&&!remote.confirming&&<button type="button" className="soft" disabled={submitting} onClick={()=>window.location.replace("/?local=1")}>{ar?"فتح المتجر المحلي":"Ouvrir le magasin local"}</button>}
    {directOnly&&exitButton}
  </>;
}
