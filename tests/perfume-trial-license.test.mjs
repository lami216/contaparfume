import assert from "node:assert/strict";
import test from "node:test";
import { webcrypto } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { canonicalLicensePayloadV2,verifyLicenseFile } from "../lib/license.ts";

test("trial issuer only works for this isolated profile, temporary licenses and the correct device",async t=>{
  const dir=join(tmpdir(),"AlKarna-Perfume-Trial9");
  const env={
    ALKARNA_DESKTOP:"1",ALKARNA_V7_TRIAL:"1",ALKARNA_LICENSE_DISABLE_REGISTRY:"1",
    ALKARNA_USER_DATA:dir,ALKARNA_DATABASE_PATH:join(dir,"data","alkarna-perfume.sqlite"),
    ALKARNA_LICENSE_STATE_PATH:join(tmpdir(),"AlKarna-Perfume-Trial9-Licensing","state-v2.json")
  };
  for(const [k,v] of Object.entries(env)){
    const old=process.env[k];process.env[k]=v;t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old});
  }
  const issuer=await webcrypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
  const pub=await webcrypto.subtle.exportKey("jwk",issuer.publicKey);
  const device="AKD-1111-2222-3333-4444-5555";
  const trial="alkarna-v7-trial",standard="alkarna-license-v2";
  async function make(changes={},keyId=trial){
    const payload={licenseId:"trial-only",storeId:"fixture",customerName:"Test",storeName:"Store",deviceId:device,edition:"desktop",
      type:"temporary",durationSeconds:30*86400,activationMode:"single-install",notes:"",...changes};
    const canonical=new TextEncoder().encode(canonicalLicensePayloadV2(payload));
    const signature=Buffer.from(await webcrypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},issuer.privateKey,canonical)).toString("base64url");
    return JSON.stringify({schema:"alkarna-license",version:2,algorithm:"ECDSA_P256_SHA256",keyId,payload,signature});
  }
  const verify=(raw,d=device)=>verifyLicenseFile(raw,d,{[trial]:pub});
  const raw=await make();
  assert.equal((await verify(raw)).keyId,trial);
  await assert.rejects(verifyLicenseFile(raw,device));
  await assert.rejects(verify(raw,"another-device"));
  await assert.rejects(verify(raw.replace("Store","Tampered")));
  await assert.rejects(verify(await make({durationSeconds:2592001})));
  await assert.rejects(verify(await make({durationSeconds:0})));
  await assert.rejects(verify(await make({type:"perpetual",durationSeconds:null})));
  await assert.rejects(verify(await make({untrusted:"extra"})));
  await assert.rejects(verify(await make({},standard)));
  for(const variable of Object.keys(env)){
    delete process.env[variable];
    await assert.rejects(verify(raw));
    process.env[variable]=env[variable];
  }
  process.env.ALKARNA_V7_TRIAL="0";
  const perpetual=await make({type:"perpetual",durationSeconds:null},standard);
  assert.equal((await verifyLicenseFile(perpetual,device,{[standard]:pub})).keyId,standard);
  await assert.rejects(verify(raw));
});
