export type DeviceInfo={
  mirrorHeld?:boolean;
  online:boolean;
  setup:boolean;
  manager:boolean;
  preferred?:"local"|"cloud"|"mirror";
  username?:string;
  hasUsers?:boolean;
  hasLicense?:boolean;
  ownerLogin?:boolean;
  isFresh?:boolean;
  hasFreshShop?:boolean;
  shopName?:string;
  pending?:number;
};
export type Reply={
  mirrorRestore?:boolean;
  mirrorRestored?:boolean;
  busy?:boolean;
  status?:string;
  error?:string;
  token?:string;
  linked?:boolean;
  shopId?:string;
  deviceId?:string;
  disconnected?:boolean;
}&Partial<DeviceInfo>;

// Login can take both a 12-second device check and a 15-second session exchange.
const deadline={info:6000,login:32000,confirm:55000,original:15000,resume:15000,unlink:15000,sync:300000,resumeRestore:300000};

export function isDeviceInfo(reply:Reply):reply is DeviceInfo {
  return !reply.error&&typeof reply.online==="boolean"&&typeof reply.setup==="boolean"&&typeof reply.manager==="boolean"&&
    (reply.username===undefined||typeof reply.username==="string")&&
    (reply.preferred===undefined||reply.preferred==="local"||reply.preferred==="mirror"||reply.preferred==="cloud")&&
    [reply.hasUsers,reply.hasLicense,reply.ownerLogin,reply.isFresh,reply.hasFreshShop].every(v=>v===undefined||typeof v==="boolean");
}

export async function request(action:keyof typeof deadline,options:Record<string,string|boolean>={},cancel?:AbortSignal):Promise<Reply>{
  const controller=new AbortController();
  const abort=()=>controller.abort();
  if(cancel?.aborted)return {error:"unavailable"};
  cancel?.addEventListener("abort",abort,{once:true});
  const timer=setTimeout(abort,deadline[action]);
  try{
    const response=await fetch("/api/unified",{
      method:"POST",credentials:"same-origin",cache:"no-store",signal:controller.signal,
      headers:{"content-type":"application/json"},body:JSON.stringify({...options,action})
    });
    const result:Reply=await response.json();
    if(!result||typeof result!=="object"||Array.isArray(result))return {error:"unavailable"};
    if(!response.ok){
      return {error:typeof result.error==="string"?result.error:"unavailable",mirrorHeld:result.mirrorHeld};
    }
    if(action==="info")return isDeviceInfo(result)?result:{error:"unavailable"};
    // The desktop session is now set by the local server. Never follow a ticket or URL.
    if(action==="login"||action==="confirm"){
      if("url" in result||"ticket" in result)return {error:"unavailable"};
      if(result.status==="mirror"||result.status==="cloud"||(action==="login"&&result.status==="local"))return {status:result.status};
      if(action==="login"&&(result.status==="pending"||
        (result.status==="confirm"&&typeof result.token==="string"&&result.token&&typeof result.shopId==="string"&&result.shopId)))return result;
      return {error:"unavailable"};
    }
    if((action==="original"||action==="resume")&&result.status!=="switched")return {error:"unavailable"};
    return result;
  }catch{
    return {error:controller.signal.aborted?"timeout":"unavailable"};
  }finally{
    clearTimeout(timer);
    cancel?.removeEventListener("abort",abort);
  }
}
