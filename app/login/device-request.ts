export type DeviceInfo={
  online:boolean;
  setup:boolean;
  manager:boolean;
  shopName?:string;
  pending?:number;
};
export type Reply={
  busy?:boolean;
  status?:string;
  error?:string;
  token?:string;
  url?:string;
  shopId?:string;
  deviceId?:string;
  disconnected?:boolean;
}&Partial<DeviceInfo>;

// Leave time for the desktop server’s 12-second remote call to finish.
const deadline={info:6000,login:15000,confirm:15000,unlink:15000,sync:15000};

export function isDeviceInfo(reply:Reply):reply is DeviceInfo {
  return !reply.error&&typeof reply.online==="boolean"&&typeof reply.setup==="boolean"&&typeof reply.manager==="boolean";
}

export async function request(action:keyof typeof deadline,options:Record<string,string>={},cancel?:AbortSignal):Promise<Reply>{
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
      return {error:typeof result.error==="string"?result.error:"unavailable"};
    }
    if(action==="info")return isDeviceInfo(result)?result:{error:"unavailable"};
    if(action==="login"&&!(result.status==="pending"||result.status==="confirm"&&result.token||
      result.status==="cloud"&&result.url?.startsWith("https://")))return {error:"unavailable"};
    return result;
  }catch{
    return {error:controller.signal.aborted?"timeout":"unavailable"};
  }finally{
    clearTimeout(timer);
    cancel?.removeEventListener("abort",abort);
  }
}
