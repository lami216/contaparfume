import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, writeFile, lstat, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import copy from './desktop-runtime-copy.cjs';
const {runtimeCopyFilter, assertNoDevelopmentState, copyRuntimeWithoutDevelopmentState}=copy;

test('stage and final copy omit exact fallback development path components, preserve source and outside profile',async t=>{
  const root=await mkdtemp(join(tmpdir(),'perfume-copy-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const source=join(root,'standalone'),stage=join(root,'stage'),destination=join(root,'packaged'),profile=join(root,'user-profile');
  for(const directory of [join(source,'.dev-data','config'),join(source,'.dev-data','data'),join(source,'node_modules','sample','.dev-data'),join(source,'.dev-data-lookalike'),join(source,'legacy'),join(source,'node_modules','sql.js','dist'),profile]) await mkdir(directory,{recursive:true});
  await writeFile(join(source,'.dev-data','config','session-secret'),'synthetic-build-secret');
  await writeFile(join(source,'.dev-data','data','example.sqlite'),'synthetic-dev-db');
  await writeFile(join(source,'server.js'),'synthetic-server');
  await writeFile(join(source,'node_modules','sample','.dev-data','fixture'),'nested-dependency-fixture');
  await writeFile(join(source,'.dev-data-lookalike','fixture'),'unrelated-lookalike');
  await writeFile(join(profile,'business.sqlite'),'synthetic-profile-db');
  await writeFile(join(source,'legacy','fixture.json'),'legacy fixture');
  await writeFile(join(source,'node_modules','sql.js','dist','sql-wasm.wasm'),'wasm fixture');
  const filter=runtimeCopyFilter(source);
  assert.equal(await filter(source),true);
  assert.equal(await filter(join(source,'.DEV-DATA','config')),false);
  assert.equal(await filter(join(source,'.dev-data-lookalike')),true);
  await assert.rejects(filter(profile),/escapes/);
  await copyRuntimeWithoutDevelopmentState(source,stage,{dereference:true});
  await assert.rejects(lstat(join(stage,'.dev-data')),error=>error.code==='ENOENT');
  // Defense-in-depth: even if build/runtime smoke creates fallback state again,
  // final after-pack copy must not package it.
  await mkdir(join(stage,'.dev-data'));
  await writeFile(join(stage,'.dev-data','late-build-secret'),'synthetic-stage-secret');
  await copyRuntimeWithoutDevelopmentState(stage,destination,{dereference:true,force:true});
  await assert.rejects(lstat(join(destination,'.dev-data')),error=>error.code==='ENOENT');
  assert.equal(await readFile(join(destination,'server.js'),'utf8'),'synthetic-server');
  await assert.rejects(lstat(join(destination,'node_modules','sample','.dev-data')),error=>error.code==='ENOENT');
  assert.equal(await readFile(join(destination,'legacy','fixture.json'),'utf8'),'legacy fixture');
  assert.equal(await readFile(join(destination,'node_modules','sql.js','dist','sql-wasm.wasm'),'utf8'),'wasm fixture');
  assert.equal(await readFile(join(destination,'.dev-data-lookalike','fixture'),'utf8'),'unrelated-lookalike');
  assert.equal(await readFile(join(source,'.dev-data','config','session-secret'),'utf8'),'synthetic-build-secret');
  assert.equal(await readFile(join(source,'.dev-data','data','example.sqlite'),'utf8'),'synthetic-dev-db');
  assert.equal(await readFile(join(stage,'.dev-data','late-build-secret'),'utf8'),'synthetic-stage-secret');
  assert.equal(await readFile(join(profile,'business.sqlite'),'utf8'),'synthetic-profile-db');
});
test('already-present destination fallback data causes failure rather than deletion',async t=>{
  const root=await mkdtemp(join(tmpdir(),'perfume-copy-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const source=join(root,'source'),destination=join(root,'destination');
  await mkdir(source);await mkdir(join(destination,'.dev-data'),{recursive:true});
  await writeFile(join(destination,'.dev-data','sentinel'),'must-stay');
  await assert.rejects(copyRuntimeWithoutDevelopmentState(source,destination),/Development state/);
  assert.equal(await readFile(join(destination,'.dev-data','sentinel'),'utf8'),'must-stay');
});

test('dereferenced traced aliases to fallback development data are excluded',async t=>{
  const root=await mkdtemp(join(tmpdir(),'perfume-copy-alias-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const source=join(root,'source'),destination=join(root,'destination');
  await mkdir(join(source,'.dev-data'),{recursive:true});
  await writeFile(join(source,'.dev-data','secret'),'synthetic');
  await writeFile(join(source,'server.js'),'server fixture');
  try {await symlink(join(source,'.dev-data'),join(source,'traced-alias'),process.platform==='win32'?'junction':'dir');}
  catch(error){if(process.env.GITHUB_ACTIONS!=='true'&&['EPERM','EACCES','ENOTSUP'].includes(error?.code))return t.skip('Local sandbox disallows junction creation; hosted CI must pass real alias test');throw error;}
  assert.equal(await runtimeCopyFilter(source)(join(source,'traced-alias')),false);
  await copyRuntimeWithoutDevelopmentState(source,destination,{dereference:true});
  await assert.rejects(lstat(join(destination,'traced-alias')),error=>error.code==='ENOENT');
  assert.equal(await readFile(join(destination,'server.js'),'utf8'),'server fixture');
  assert.equal(await readFile(join(source,'.dev-data','secret'),'utf8'),'synthetic');
});
