"use client";
import {useCallback,useEffect,useState} from "react";
import {useI18n} from "../i18n/provider";

type Version={id:string;createdAt:string;revision:number;cause:string};
type Pending={requestId:string;status:"requested"|"applied";backup:Version};
type Preview={token:string;expiresAt:number;requiredConfirmation:string;backup:Version;current:{revision:number}};
const validVersion=(x:unknown):x is Version=>!!x&&typeof x==="object"&&/^[a-f0-9]{64}$/.test(String((x as Version).id))&&Number.isSafeInteger((x as Version).revision)&&Number.isFinite(Date.parse((x as Version).createdAt));
const validPending=(x:unknown):x is Pending=>!!x&&typeof x==="object"&&typeof (x as Pending).requestId==="string"&&["requested","applied"].includes((x as Pending).status)&&validVersion((x as Pending).backup);

export function MirrorBackupPanel(){
  const {locale}=useI18n(),t=(ar:string,fr:string)=>locale==="ar"?ar:fr;
  const [available,setAvailable]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[error,setError]=useState("");
  const [password,setPassword]=useState(""),[phrase,setPhrase]=useState(""),[versions,setVersions]=useState<Version[]>([]),[loaded,setLoaded]=useState(false);
  const [preview,setPreview]=useState<Preview|null>(null),[pending,setPending]=useState<Pending|null>(null),[held,setHeld]=useState(false);
  const date=(s:string)=>new Date(s).toLocaleString(locale==="ar"?"ar-MR":"fr-FR");
  const call=useCallback(async (operation:string,extra:Record<string,string>={})=>{
    const r=await fetch("/api/unified",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"content-type":"application/json"},
      body:JSON.stringify({action:"mirrorBackup",operation,...extra})});
    const v=await r.json();
    if(v.mirrorHeld===true)setHeld(true);
    if(!r.ok||v.busy||v.error)throw Error();
    return v;
  },[]);
  const refresh=useCallback(async ()=>{
    try{
      const v=await call("status");
      if(!Number.isSafeInteger(v.revision)||!["object"].includes(typeof v.pending))return;
      if(v.pending!==null&&!validPending(v.pending))return;
      setAvailable(true);setPending(v.pending);setHeld(v.held===true);
    }catch{}
  },[call]);
  useEffect(()=>{
    const initial=window.setTimeout(()=>void refresh(),0);
    const interval=window.setInterval(()=>void refresh(),10000);
    return ()=>{window.clearTimeout(initial);window.clearInterval(interval)};
  },[refresh]);
  async function run(operation:string,id?:string){
    if(busy||!password)return;
    setBusy(true);setError("");setMessage("");
    const secret=password;setPassword("");
    try{
      const extra:Record<string,string>={password:secret};
      if(operation==="prepare"&&id)extra.backupId=id;
      if(operation==="confirm"&&preview&&phrase===preview.requiredConfirmation)Object.assign(extra,{backupId:preview.backup.id,token:preview.token,confirmation:phrase});
      else if(operation==="confirm")throw Error();
      if(operation==="apply"&&pending&&phrase==="RESTORE-DEVICE:"+pending.requestId)Object.assign(extra,{requestId:pending.requestId,confirmation:phrase});
      else if(operation==="apply")throw Error();
      if(operation==="cancel"&&pending)extra.requestId=pending.requestId;
      const result=await call(operation,extra);
      setPhrase("");
      if(operation==="list"){
        if(!Array.isArray(result.backups)||!result.backups.every(validVersion))throw Error();
        setVersions(result.backups);setLoaded(true);
      }else if(operation==="prepare"){
        if(!validVersion(result.backup)||result.backup.id!==id||typeof result.token!=="string"||result.requiredConfirmation!=="RESTORE:"+id||!Number.isFinite(result.expiresAt))throw Error();
        setPreview(result);
      }else if(operation==="confirm"){
        if(result.requested!==true||!validPending(result.pending))throw Error();
        setPreview(null);setPending(result.pending);setMessage(t("تم إرسال طلب الاستعادة. يجب تأكيده على هذا الجهاز.","Demande enregistrée. Confirmez-la sur cet appareil."));
      }else if(operation==="apply"){
        if(result.restored!==true)throw Error();
        window.location.reload();return;
      }else if(operation==="cancel"){
        if(result.cancelled!==true)throw Error();
        setPending(null);setMessage(t("تم إلغاء طلب الاستعادة.","Demande annulée."));
      }
      await refresh();
    }catch{
      setError(t("تعذر تأكيد العملية. راجع حالة الاستعادة وتحقق من كلمة مرور صاحب المحل والاتصال.","Résultat non confirmé. Vérifiez l’état, le mot de passe du propriétaire et la connexion."));
      if(operation==="confirm"||operation==="apply"){setPreview(null);setPhrase("");}
      await refresh();
    }finally{setBusy(false)}
  }
  if(!available)return null;
  return <details className="license-section" open={!!pending||held||undefined}>
    <summary style={{cursor:"pointer"}}>{t("النسخ الاحتياطية للمحل","Sauvegardes du magasin")}</summary>
    <p>{t("يتم حفظ نسخ كاملة مشفرة من بيانات المحل تلقائياً عند الاتصال. الحسابات وكلمات المرور والترخيص محفوظة على هذا الجهاز.","Les données du magasin sont sauvegardées automatiquement et chiffrées en ligne. Les comptes, mots de passe et licences restent sur cet appareil.")}</p>
    {held&&<p role="alert">{t("الاستعادة معلقة. لا تغلق البرنامج ولا تسجل عمليات جديدة؛ سيستأنف التحقق تلقائياً.","Restauration en attente. Ne saisissez pas de nouvelles opérations : la vérification reprendra automatiquement.")}</p>}
    <label>{t("كلمة مرور صاحب المحل","Mot de passe du propriétaire")}<input type="password" autoComplete="off" value={password} onChange={e=>setPassword(e.target.value)} disabled={busy} maxLength={512}/></label>
    <button type="button" className="soft" disabled={busy||!password||held} onClick={()=>void run("list")}>{t("عرض النسخ","Afficher les sauvegardes")}</button>
    {loaded&&<div className="table-scroll"><table><thead><tr><th>{t("التاريخ","Date")}</th><th>{t("النسخة","Révision")}</th><th>{t("استعادة","Restauration")}</th></tr></thead><tbody>
      {versions.map(v=><tr key={v.id}><td>{date(v.createdAt)}</td><td>{v.revision}</td><td><button type="button" className="soft" disabled={busy||!password||!!pending||held} onClick={()=>void run("prepare",v.id)}>{t("مراجعة","Examiner")}</button></td></tr>)}
    </tbody></table>{!versions.length&&<p>{t("لا توجد نسخ محفوظة.","Aucune sauvegarde.")}</p>}</div>}
    {preview&&!pending&&<div className="license-section">
      <h3>{t("طلب استعادة نسخة","Demander une restauration")}</h3><p>{date(preview.backup.createdAt)} - {preview.backup.revision}</p>
      <p>{t("سيتم استبدال بيانات العمل بالنسخة المختارة بعد تأكيد ثانٍ على الجهاز. سيتم حفظ نسخة أمان من البيانات الحالية أولاً.","Les données seront remplacées après une seconde confirmation sur cet appareil. Une copie de sécurité des données actuelles sera conservée.")}</p>
      <label>{t("اكتب العبارة وأعد إدخال كلمة المرور","Saisissez la phrase et le mot de passe")}<code dir="ltr">{preview.requiredConfirmation}</code><input dir="ltr" value={phrase} onChange={e=>setPhrase(e.target.value)}/></label>
      <button type="button" className="primary" disabled={busy||!password||phrase!==preview.requiredConfirmation} onClick={()=>void run("confirm")}>{t("طلب الاستعادة","Demander")}</button>
      <button type="button" className="soft" disabled={busy} onClick={()=>{setPreview(null);setPhrase("");setPassword("")}}>{t("رجوع","Retour")}</button>
    </div>}
    {pending&&<div className="license-section">
      <h3>{t("طلب استعادة على هذا الجهاز","Restauration demandée sur cet appareil")}</h3><p>{date(pending.backup.createdAt)} - {pending.backup.revision}</p>
      {pending.status==="requested"&&!held&&<>
        <p>{t("أغلق الفواتير المفتوحة أولاً. هذا التأكيد سيوقف الكتابة مؤقتاً ويستعيد بيانات النسخة المختارة.","Terminez les opérations ouvertes. Cette confirmation bloque temporairement les écritures et restaure la version choisie.")}</p>
        <label>{t("اكتب عبارة التأكيد","Saisissez la phrase de confirmation")}<code dir="ltr">RESTORE-DEVICE:{pending.requestId}</code><input dir="ltr" value={phrase} onChange={e=>setPhrase(e.target.value)}/></label>
        <button type="button" className="primary" disabled={busy||!password||phrase!=="RESTORE-DEVICE:"+pending.requestId} onClick={()=>void run("apply")}>{t("تنفيذ الاستعادة","Restaurer sur cet appareil")}</button>
        <button type="button" className="soft" disabled={busy||!password} onClick={()=>void run("cancel")}>{t("إلغاء الطلب","Annuler la demande")}</button>
      </>}
    </div>}
    {busy&&<p role="status">{t("جاري التحقق...","Vérification en cours...")}</p>}{message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
  </details>;
}
