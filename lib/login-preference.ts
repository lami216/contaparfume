import { createHmac, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Binding } from "./mirror-outbox.ts";
import type { SqliteDatabase } from "./sqlite.ts";

type LoginMode="mirror"|"cloud"|"local";
type LoginPreference={mode:LoginMode;username:string};
export type LinkedShop=Binding&{loginId?:string;loginUserId?:string;ownerGrant?:string};

function preferencePath(){
  const dir=process.env.ALKARNA_USER_DATA;
  return process.env.ALKARNA_DESKTOP==="1"&&dir?join(dir,"config","last-login.json"):null;
}
export function loginPreference():LoginPreference|null{
  const file=preferencePath();
  if(file)try{
    const {mode,username}=JSON.parse(readFileSync(file,"utf8"));
    if((mode==="local"||mode==="mirror"||mode==="cloud")&&typeof username==="string"&&username.length<=180)
      return {mode,username};
  }catch{/* An unavailable hint cannot grant or prevent a login. */}
  return null;
}
export function rememberLogin(mode:LoginMode,username:string){
  const file=preferencePath();
  if(!file)return;
  const temp=file+"."+randomUUID()+".tmp";
  try{
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(temp,JSON.stringify({mode,username:username.trim().slice(0,180)}),{flag:"wx",mode:0o600});
    renameSync(temp,file);
  }catch{try{unlinkSync(temp)}catch{/* best effort, only a non-secret preference */}}
}

// This grant is attached to the device binding, never to an exported account.
// Changing or recovering the local owner password invalidates the grant.
// The sign-in hint on disk is intentionally never consulted for authorization.
export function localOwnerProof(db:SqliteDatabase,id?:string){
  const secret=process.env.ALKARNA_V7_INSTALL_SECRET;
  if(!id||!secret||!/^[\da-f]{64}$/.test(secret))return null;
  const row=db.native.prepare(`SELECT data_json FROM users WHERE json_extract(data_json,'$.id')=?`).get(id) as {data_json:string}|undefined;
  if(!row)return null;
  const user=JSON.parse(row.data_json);
  if(!user.passwordHash||!user.usernameNormalized||user.isActive!==true||user.id!==id)return null;
  const rights=Array.isArray(user.permissions)?user.permissions:[];
  if(id==="owner"){
    if(user.owner!==true)return null;
  }else if(user.owner===true||!rights.includes("settings.users.manage")||!rights.includes("settings.backup.manage")||
    db.native.prepare("SELECT 1 FROM users WHERE json_extract(data_json,'$.id')='owner' OR json_extract(data_json,'$.owner')=1").get())return null;
  return createHmac("sha256",Buffer.from(secret,"hex")).update(JSON.stringify([
    "mirror-owner-v1",id,user.usernameNormalized,user.passwordHash,user.recoveryEpoch,rights,
  ])).digest("hex");
}
export function localOwnerGrant(proof:string,binding:LinkedShop){
  return createHmac("sha256",proof).update(JSON.stringify([
    binding.loginId,binding.deviceId,binding.origin,binding.keyHash,binding.shopId,binding.storeId,
  ])).digest("hex");
}
export function mirrorOwnerAllowed(db:SqliteDatabase,binding:LinkedShop){
  const proof=localOwnerProof(db,binding.loginUserId);
  return !!proof&&!!binding.loginId&&binding.ownerGrant===localOwnerGrant(proof,binding);
}
export function mirrorLoginUserId(db:SqliteDatabase,binding:LinkedShop):string|null{
  return mirrorOwnerAllowed(db,binding)?binding.loginUserId??null:null;
}
