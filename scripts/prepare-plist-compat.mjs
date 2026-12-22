// Pinned build-tool compatibility for audited plist 5.0.1 (GHSA-rwwr-mcmf-whxp).
// Preserve the patched parser; adapt only the seven exact incompatible imports
// in pre-existing dev-only tools. Fail closed whenever any package/file drifts.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const entries=[
  {
    "name": "app-builder-lib",
    "version": "27.0.0-alpha.17",
    "path": "dist/util/mac/macosIconComposer.js",
    "beforeSha256": "f52e05114b163585a823b3a1f1756bb7ddf359be9f286fae28a09620501290d8",
    "afterSha256": "a456ab95378d84216c4d04a5f7fb16eec7dbdaa352f19c9bd0adbd5d2a77126c",
    "replacements": [
      {
        "before": "import plist from \"plist\";",
        "after": "import * as plist from \"plist\";"
      }
    ]
  },
  {
    "name": "app-builder-lib",
    "version": "27.0.0-alpha.17",
    "path": "dist/util/mac/plist.js",
    "beforeSha256": "aca89e052b68c9b64c03c25566493fa88bdb12111d66fdfd49f9fbc31c7c2199",
    "afterSha256": "7a98f3591c939ae451861399a3573c651047032fca3b7dbc1fe5b99313a8c4a0",
    "replacements": [
      {
        "before": "import plist_1 from \"plist\";",
        "after": "import * as plist_1 from \"plist\";"
      }
    ]
  },
  {
    "name": "@electron/osx-sign",
    "version": "2.7.2",
    "path": "dist/pkg-utils/pkg.js",
    "beforeSha256": "61bb21612937236bd2fbbab7a7f9e212a861abf02f309b8b406ca0c6dd1c14a0",
    "afterSha256": "a3b98f34b36a8a2cecf3f5ef2d4f4fecefe8e7be7bbe411d90a1d4a8c75a14e8",
    "replacements": [
      {
        "before": "import plist from 'plist';",
        "after": "import * as plist from 'plist';"
      }
    ]
  },
  {
    "name": "@electron/osx-sign",
    "version": "2.7.2",
    "path": "dist/sign.js",
    "beforeSha256": "6e3bdbfa78290a4ac8cf4bdf3301cbbb2ab28ad5cd59d3938055ad736b943e02",
    "afterSha256": "d34a73105a23a89a81dd214481cd20ac906bda5d524a26b08b30c8d71c283a62",
    "replacements": [
      {
        "before": "import plist from 'plist';",
        "after": "import * as plist from 'plist';"
      }
    ]
  },
  {
    "name": "@electron/osx-sign",
    "version": "2.7.2",
    "path": "dist/util-entitlements.js",
    "beforeSha256": "687a91b71ee0ee9040a692f791c57278ab8e2a8b637c3b4a673e962df612778f",
    "afterSha256": "f457220e61fe89eacda0c609b4c504c3f47992ee6059d05f3e43de7c63252715",
    "replacements": [
      {
        "before": "import plist from 'plist';",
        "after": "import * as plist from 'plist';"
      }
    ]
  },
  {
    "name": "@electron/osx-sign",
    "version": "2.7.2",
    "path": "dist/util-provisioning-profiles.js",
    "beforeSha256": "25eff4318183bfb3926ec2d3e450b7f14f8e110a8ccc5f0876eaee1ec7c996e1",
    "afterSha256": "84cb9daa7dd188345cbe7299038caa49f5acaccd1eb6987102ca05e1b90af646",
    "replacements": [
      {
        "before": "import plist from 'plist';",
        "after": "import * as plist from 'plist';"
      }
    ]
  },
  {
    "name": "@electron/universal",
    "version": "3.0.6",
    "path": "dist/index.js",
    "beforeSha256": "56e53746d2214e712115e39d31a5187488c20743eaa7e3b8a69141ad311bfb16",
    "afterSha256": "805f4417d4ad00984f7b1c8db4aed037ad58bd7df2201aa23a5466a5cf7bcd85",
    "replacements": [
      {
        "before": "import plist from 'plist';",
        "after": "import * as plist from 'plist';"
      }
    ]
  }
];
const root=fs.realpathSync('node_modules');
const require=createRequire(path.resolve('package.json'));
const sha=b=>createHash('sha256').update(b).digest('hex');
assert.equal(JSON.parse(fs.readFileSync(path.join(root,'plist/package.json'),'utf8')).version,'5.0.1');
for(const e of entries){
  const packageRoot=fs.realpathSync(path.join(root,e.name));
  assert(packageRoot.startsWith(root+path.sep),'Package escaped the build node_modules directory');
  assert.equal(JSON.parse(fs.readFileSync(path.join(packageRoot,'package.json'),'utf8')).version,e.version);
  const file=fs.realpathSync(path.join(packageRoot,e.path));
  assert(file.startsWith(packageRoot+path.sep),'File escaped the pinned build package');
  const b=fs.readFileSync(file);
  if(sha(b)===e.afterSha256)continue;
  assert.equal(sha(b),e.beforeSha256,'Unexpected source bytes: '+e.name+'/'+e.path);
  let s=b.toString('utf8');
  for(const r of e.replacements){
    assert.equal(s.split(r.before).length,2,'Expected exact one import: '+e.path);
    s=s.replace(r.before,r.after);
  }
  assert.equal(sha(s),e.afterSha256,'Compatibility bytes drifted: '+e.path);
  fs.writeFileSync(file,s,'utf8');
}
for(const e of entries)assert.equal(sha(fs.readFileSync(path.join(root,e.name,e.path))),e.afterSha256);
const plist=require('plist');assert.equal(typeof plist.parse,'function');assert.equal(typeof plist.build,'function');
assert.equal(plist.parse(plist.build({probe:'AlKarna'})).probe,'AlKarna');
require('app-builder-lib');require('electron-builder');
console.log('PASS audited plist and seven hash-pinned build-tool import adaptations');
