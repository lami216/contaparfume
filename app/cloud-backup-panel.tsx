"use client";
import {useState} from "react";
import {useI18n} from "./i18n/provider";
import type {BootstrapData} from "./domain";
type Cloud=NonNullable<BootstrapData["cloud"]>;
type Version={id:string;createdAt:string;revision:number;cause:string};
type Preview={token:string;requiredConfirmation:string;expiresAt:number;backup:Version;current:{revision:number}};
function isVersion(value:unknown):value is Version { if(!value||typeof value!=="object"||Array.isArray(value))return false; const x=value as Record<string,unknown>;return typeof x.id==="string"&&/^[a-f0-9]{64}$/.test(x.id)&&typeof x.createdAt==="string"&&Number.isFinite(Date.parse(x.createdAt))&&Number.isSafeInteger(x.revision)&&typeof x.cause==="string"; }
export default function CloudBackupPanel({cloud,onRestored}:{cloud:Cloud;onRestored:()=>Promise<void>}) {
  const {locale}=useI18n(),t=(ar:string,fr:string)=>locale==="ar"?ar:fr;
  const [password,setPassword]=useState(""),[versions,setVersions]=useState<Version[]>([]),[loaded,setLoaded]=useState(false);
  const [preview,setPreview]=useState<Preview|null>(null),[confirmation,setConfirmation]=useState(""),[busy,setBusy]=useState(""),[message,setMessage]=useState(""),[error,setError]=useState("");
  const date=(s:string)=>new Date(s).toLocaleString(locale==="ar"?"ar-MR":"fr-FR");
  async function run(action:"list"|"capture"|"prepare"|"confirm",id?:string){
    if(busy||!password||action==="confirm"&&(!preview||preview.requiredConfirmation!==confirmation))return;
    setBusy(action);setError("");setMessage("");
    const requested=preview;
    if(action!=="confirm"){setPreview(null);setConfirmation("")}
    const extra=action==="prepare"?{backupId:id}:action==="confirm"?{token:requested!.token,confirmation}:{};
    const payload={action,password,...extra};setPassword("");
    let restored=false;
    try{
      const response=await fetch("/api/cloud/backups",{method:"POST",cache:"no-store",headers:{"content-type":"application/json","X-Cloud-Shop":cloud.shopId},body:JSON.stringify(payload)});
      if(!response.ok){
        if(response.status===409){setPreview(null);setConfirmation("");throw Error(t("تغيرت بيانات المحل. راجع النسخة مجدداً.","Les données ont changé. Vérifiez à nouveau la sauvegarde."))}
        if(response.status===401||response.status===403)throw Error(t("تحقق من كلمة مرور المحل والصلاحية على الجهاز الرئيسي.","Vérifiez le mot de passe et l'autorisation de l'appareil principal."));
        throw Error(action==="confirm"?t("لم نتلق تأكيد النتيجة. حدّث البيانات وافحص النسخ قبل إعادة المحاولة.","Résultat non confirmé. Actualisez et vérifiez les sauvegardes avant toute nouvelle tentative."):t("تعذرت العملية. حاول مجدداً.","Opération indisponible. Réessayez."));
      }
      const result=await response.json();
      if(action==="list"){
        if(!Array.isArray(result.backups)||!result.backups.every(isVersion))throw Error();
        setVersions(result.backups);setLoaded(true);
      }else if(action==="capture"){
        if(!isVersion(result.backup))throw Error();
        setVersions(rows=>[result.backup,...rows.filter(x=>x.id!==result.backup.id)]);setLoaded(true);
        setMessage(t("حُفظت نسخة احتياطية.","Sauvegarde enregistrée."));
      }else if(action==="prepare"){
        if(!isVersion(result.backup)||result.backup.id!==id||typeof result.token!=="string"||!/^[a-f0-9]{64}$/.test(result.token)||result.requiredConfirmation!=="RESTORE:"+id||!Number.isFinite(result.expiresAt)||!Number.isSafeInteger(result.current?.revision))throw Error();
        setPreview(result);setConfirmation("");
      }else{
        if(result.restored!==true||result.backupId!==requested?.backup.id||typeof result.recoveryBackupId!=="string"||!/^[a-f0-9]{64}$/.test(result.recoveryBackupId))throw Error();
        restored=true;setPreview(null);setConfirmation("");setLoaded(false);setVersions([]);
        setMessage(result.projectionPending===true?t("تمت الاستعادة؛ إعادة بناء لوحة المدير قيد الانتظار.","Restauration terminée ; mise à jour du tableau de gestion en attente."):t("تمت الاستعادة. حُفظت البيانات السابقة في نسخة أمان قبل الاستعادة.","Restauration terminée. Une copie de sécurité des données précédentes a été conservée."));
        await onRestored().catch(()=>setError(t("تمت الاستعادة لكن التحديث لم يكتمل. حدّث الصفحة.","Restauration effectuée ; actualisez la page.")));
      }
    }catch(e){
      if(!restored&&action==="confirm"){setPreview(null);setConfirmation("");}
      setError(e instanceof Error&&e.message?e.message:action==="confirm"?t("لم نتلق تأكيد النتيجة؛ افحص البيانات قبل محاولة أخرى.","Résultat non confirmé ; vérifiez les données avant de réessayer."):t("تعذرت العملية.","Opération indisponible."));
    }finally{setBusy("")}
  }
  // Rendering follows the server-issued capability but is not an auth check.
  if(!cloud.full||cloud.backupAvailable!==true)return null;
  return <fieldset className="erp-fieldset">
    <legend>{t("النسخ الاحتياطية السحابية","Sauvegardes cloud")}</legend>
    <div className="license-section">
      <p>{t("تُحفظ النسخ تلقائياً على الخادم. إدارة النسخ والاستعادة متاحة لصاحب المحل من الجهاز الرئيسي فقط.","Les sauvegardes sont conservées automatiquement sur le serveur. Gestion et restauration réservées au propriétaire depuis l'appareil principal.")}</p>
      <label>{t("كلمة مرور المحل","Mot de passe du magasin")}<input type="password" autoComplete="off" value={password} maxLength={512} onChange={e=>setPassword(e.target.value)} disabled={!!busy}/></label>
      <div className="final-actions">
        <button type="button" className="soft" disabled={!!busy||!password} onClick={()=>void run("list")}>{t("عرض النسخ","Afficher les sauvegardes")}</button>
        <button type="button" className="primary" disabled={!!busy||!password} onClick={()=>void run("capture")}>{t("حفظ نسخة الآن","Sauvegarder maintenant")}</button>
      </div>
      {loaded&&<div className="table-scroll"><table><thead><tr><th>{t("التاريخ","Date")}</th><th>{t("المراجعة","Révision")}</th><th>{t("النوع","Type")}</th><th>{t("الاستعادة","Restauration")}</th></tr></thead><tbody>
        {versions.map(v=><tr key={v.id}><td>{date(v.createdAt)}</td><td dir="ltr">{v.revision}</td><td>{v.cause==="before-restore"?t("أمان قبل الاستعادة","Sécurité avant restauration"):t("نسخة محفوظة","Sauvegarde")}</td>
          <td><button type="button" className="soft" disabled={!!busy||!password} onClick={()=>void run("prepare",v.id)}>{t("مراجعة الاستعادة","Vérifier la restauration")}</button></td></tr>)}
      </tbody></table>{versions.length===0&&<p>{t("لا توجد نسخ محفوظة بعد.","Aucune sauvegarde enregistrée.")}</p>}</div>}
      {preview&&<div className="license-section" role="group" aria-label={t("تأكيد الاستعادة","Confirmer la restauration")}>
        <h3>{t("استعادة نسخة سابقة","Restaurer une version précédente")}</h3>
        <p>{t("سيستبدل محتوى المحاسبة الحالي لجميع الأجهزة بالنسخة المحددة. ستُحفظ نسخة أمان قبل الاستعادة. لن تتغير حسابات الدخول أو تراخيص الأجهزة.","Les données comptables actuelles de tous les appareils seront remplacées. Une copie de sécurité sera créée avant restauration ; comptes de connexion et licences restent inchangés.")}</p>
        <p>{date(preview.backup.createdAt)} — {t("المراجعة المختارة","Révision choisie")} {preview.backup.revision} / {t("الحالية","Actuelle")} {preview.current.revision}</p>
        <label>{t("أدخل عبارة التأكيد التالية وأعد إدخال كلمة المرور","Saisissez cette phrase et ressaisissez le mot de passe")}<code dir="ltr">{preview.requiredConfirmation}</code>
          <input dir="ltr" value={confirmation} onChange={e=>setConfirmation(e.target.value)} disabled={!!busy}/></label>
        <div className="final-actions">
          <button type="button" className="soft" disabled={!!busy} onClick={()=>{setPreview(null);setConfirmation("");setPassword("");}}>{t("إلغاء","Annuler")}</button>
          <button type="button" className="primary" disabled={!!busy||!password||confirmation!==preview.requiredConfirmation} onClick={()=>void run("confirm")}>{t("تأكيد الاستعادة","Confirmer la restauration")}</button>
        </div>
      </div>}
      {!!busy&&<p role="status">{t("جاري تنفيذ العملية…","Opération en cours…")}</p>}
      {message&&<p className="success" role="status">{message}</p>}
      {error&&<p className="error" role="alert">{error}</p>}
    </div>
  </fieldset>;
}
