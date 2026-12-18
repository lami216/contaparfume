"use client";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useI18n } from "../i18n/provider";
import { translateApiError } from "../i18n/api-errors";
import { OfflinePanel, ShopPasswordHelp, useAccess, useRemoteLogin } from "./device-access";

export function LoginForm({exitButton,deviceEntry=false}:{exitButton:ReactNode;deviceEntry?:boolean}) {
  const {t,locale}=useI18n();
  const {info:access,failed,retry}=useAccess(deviceEntry),remote=useRemoteLogin();
  const [online,setOnline]=useState<boolean>(),[offline,setOffline]=useState(false);
  const server=!!access?.online&&(online??access.setup);
  const loading=deviceEntry&&!access;
  const [username,setUsername]=useState(""),[password,setPassword]=useState(""),[error,setError]=useState(""),[submitting,setSubmitting]=useState(false);
  const usernameRef=useRef<HTMLInputElement>(null),passwordRef=useRef<HTMLInputElement>(null),router=useRouter();
  const active=useRef(false);
  useEffect(()=>{if(!error)return;const timer=window.setTimeout(()=>setError(""),2800);return()=>window.clearTimeout(timer)},[error]);
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(submitting||loading||remote.confirming||active.current)return;
    if(deviceEntry&&username==="0000"&&!password){setUsername("");setOffline(true);setError("");remote.clear();return}
    active.current=true;setSubmitting(true);setError("");
    try {
      if(server){setPassword("");await remote.login(username,password);return}
      const body=new FormData();body.set("username",username);body.set("password",password);
      const response=await fetch("/api/auth/login",{method:"POST",headers:{"x-alkarna-login-ui":"1"},body,signal:AbortSignal.timeout(15000)});
      const result=await response.json() as {ok:boolean;field?:"username"|"password";error?:string};
      if(response.ok&&result.ok){router.replace("/");router.refresh();return}
      setError(translateApiError(locale,result.error??"تعذر تسجيل الدخول"));
      if(result.field==="username"){setUsername("");requestAnimationFrame(()=>usernameRef.current?.focus())}
      else if(result.field==="password"){setPassword("");requestAnimationFrame(()=>passwordRef.current?.focus())}
    } catch {setError(t("تعذر الاتصال بالتطبيق"))} finally {active.current=false;setSubmitting(false)}
  }
  if(offline)return <OfflinePanel back={()=>setOffline(false)}/>;
  const local=locale==="ar"?"حساب محلي":"Compte local",cloud=locale==="ar"?"حساب المتجر":"Compte en ligne";
  return <>
    {deviceEntry&&<p className="login-title">{t("تسجيل الدخول")}{loading?"":server?" · "+cloud:" · "+local}</p>}
    {loading&&(failed?<div role="alert">
      <p>{locale==="ar"?"تعذّر تحديد طريقة الدخول على هذا الجهاز.":"Impossible de déterminer le mode de connexion de cet appareil."}</p>
      <button type="button" className="soft" onClick={retry}>{locale==="ar"?"إعادة المحاولة":"Réessayer"}</button>
    </div>:<p role="status">{locale==="ar"?"جارٍ التحقق من إعدادات الجهاز…":"Vérification des paramètres de l’appareil…"}</p>)}
    {server&&remote.message}
    {!remote.confirming&&<form onSubmit={submit}>
      <label>{t("اسم المستخدم")}<input ref={usernameRef} name="username" required disabled={loading} autoCapitalize="none" spellCheck={false} autoComplete={server||loading?"off":"username"} value={username} onChange={event=>setUsername(event.target.value)}/></label>
      <label>{t("كلمة المرور")}<input ref={passwordRef} name="password" type="password" disabled={loading} required={!deviceEntry||username!=="0000"} autoComplete={server||loading?"off":"current-password"} value={password} onChange={event=>setPassword(event.target.value)}/></label>
      {error&&<p className="login-error" role="alert">{error}</p>}
      <div className="login-actions"><button className="login-submit" type="submit" disabled={submitting||loading}>{submitting?t("جارٍ الدخول..."):t("تسجيل الدخول")}</button>{exitButton}</div>
      {server&&<ShopPasswordHelp/>}
      {access?.online&&!access.setup&&<button type="button" className="soft" disabled={submitting} onClick={()=>{setUsername("");setPassword("");setError("");remote.clear();setOnline(!server)}}>{server?local:cloud}</button>}
    </form>}
  </>;
}
