import test from 'node:test';
import assert from 'node:assert/strict';
import { publishPreparedProductRelease, readProductPublishSource } from './product-release-publish.mjs';
import { productAssetUrl } from '../../config/product-update-contract.mjs';
import { signedProductFixture } from '../../apps/install-gateway/test/product-release-fixture.mjs';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const notesFile = fileURLToPath(new URL('../release/PRODUCT-RELEASE-NOTES.md', import.meta.url));
const notes = readFileSync(notesFile, 'utf8');

function fixtureBatch() {
  const mac=signedProductFixture(), win=signedProductFixture({target:'windows-amd64',publishedAt:mac.candidate.publishedAt,expiresAt:mac.candidate.expiresAt},undefined,mac.privateKey);
  return {releaseId:mac.candidate.releaseId,version:mac.candidate.version,sourceRevision:mac.candidate.sourceRevision,channel:'beta',releases:[mac.candidate,win.candidate],files:[{name:mac.candidate.asset.name,path:'/prepared/pkg',size:7,sha256:'b'.repeat(64)},{name:'nimi-update-macos-arm64.json',path:'/prepared/json',size:8,sha256:'c'.repeat(64)}]};
}
const githubAssetUrl = (releaseId,name) => productAssetUrl(releaseId,name).replace(encodeURIComponent(releaseId),releaseId);

test('a clean newer main publisher reads the frozen payload version and rejects dirty, unrelated or unadmitted source',async(t)=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'nimi-publish-source-'));
  t.after(async()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));await rm(root,{recursive:true,force:true});});
  const git=args=>{const r=spawnSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
  git(['init','-b','main']);git(['config','user.name','Release test']);git(['config','user.email','release-test@example.invalid']);git(['config','core.autocrlf','false']);
  const desktop=path.join(root,'apps','desktop');await mkdir(desktop,{recursive:true});
  const manifest=path.join(desktop,'package.json');await writeFile(manifest,'{"version":"0.2.0"}\n');git(['add','.']);git(['commit','-m','payload']);const source=git(['rev-parse','HEAD']);
  await writeFile(manifest,'{"version":"0.3.0"}\n');git(['add','.']);git(['commit','-m','newer operator']);git(['update-ref','refs/remotes/origin/main','HEAD']);
  assert.deepEqual(readProductPublishSource(source,root),{version:'0.2.0'});
  const dirty=path.join(root,'dirty.txt');await writeFile(dirty,'unreviewed');assert.throws(()=>readProductPublishSource(source,root),/PRODUCT_RELEASE_OPERATOR_DIRTY/);await rm(dirty);
  git(['checkout','--orphan','unrelated']);git(['commit','--allow-empty','-m','unrelated']);const unrelated=git(['rev-parse','HEAD']);git(['checkout','main']);
  assert.throws(()=>readProductPublishSource(unrelated,root),/PRODUCT_RELEASE_SOURCE_NOT_ANCESTOR/);
  git(['checkout','-b','unadmitted']);await writeFile(manifest,'{"version":"0.4.0"}\n');git(['add','.']);git(['commit','-m','unadmitted operator']);
  assert.throws(()=>readProductPublishSource(source,root),/PRODUCT_RELEASE_OPERATOR_NOT_MAIN/);
});
function remoteApi(batch,{initial='none',fault,onUpload=()=>undefined}={}) {
  const calls=[]; let nextId=73;
  const assets=batch.files.map(file=>({name:file.name,state:'uploaded',size:file.size,digest:`sha256:${file.sha256}`,browser_download_url:initial==='published'?githubAssetUrl(batch.releaseId,file.name):`https://github.com/nimiplatform/nimi/releases/download/untagged-e24b64cbee08717f0417/${file.name}`}));
  let release=initial==='none'?null:{id:72,tag_name:batch.releaseId,target_commitish:batch.sourceRevision,body:notes,prerelease:true,draft:initial!=='published',immutable:initial==='published',assets:initial==='published'?structuredClone(assets):[structuredClone(assets[0])]};
  let tag=initial==='published'?{object:{type:'commit',sha:batch.sourceRevision}}:null;
  const gh=async(args)=>{
    calls.push(args);const endpoint=args.at(-1);const method=args.includes('--method')?args[args.indexOf('--method')+1]:'GET';
    if(endpoint.endsWith('immutable-releases'))return {enabled:fault!=='immutable-off'};
    if(endpoint.includes('/git/ref/'))return fault==='wrong-tag'?{object:{type:'commit',sha:'e'.repeat(40)}}:tag;
    // Published-only tag API: drafts deliberately produce the same missing result as 404.
    if(endpoint.includes('/releases/tags/'))return release && !release.draft?structuredClone(release):null;
    if(method==='GET' && endpoint.endsWith('/releases?per_page=100'))return [release?[structuredClone(release),...(fault==='duplicate-draft'?[{...release,id:71}]:[])]:[]];
    if(method==='POST' && endpoint.endsWith('/releases')) {
      const body = readFileSync(args.find(arg => arg.startsWith('body=@')).slice('body=@'.length), 'utf8');
      release={id:nextId++,tag_name:batch.releaseId,target_commitish:fault==='wrong-source'?'e'.repeat(40):batch.sourceRevision,body,prerelease:true,draft:true,immutable:false,assets:[]};return structuredClone(release);
    }
    if(endpoint.includes('uploads.github.com')) {
      const id=Number(/\/releases\/(\d+)\//u.exec(endpoint)?.[1]);assert.equal(id,release.id);
      const name=new URL(endpoint).searchParams.get('name'), file=batch.files.find(f=>f.name===name);
      release.assets.push({...assets.find(a=>a.name===name),digest:`sha256:${fault==='digest'?'d'.repeat(64):file.sha256}`});onUpload();return release.assets.at(-1);
    }
    if(method==='PATCH') {assert.ok(endpoint.endsWith(`/releases/${release.id}`));release.draft=false;release.immutable=true;release.assets.forEach(asset=>{asset.browser_download_url=fault==='published-url'?'https://example.invalid/asset':githubAssetUrl(batch.releaseId,asset.name);});tag={object:{type:'commit',sha:batch.sourceRevision}};return structuredClone(release);}
    if(method==='GET' && /\/releases\/\d+$/u.test(endpoint)) {assert.ok(endpoint.endsWith(`/releases/${release.id}`));return structuredClone(release);}
    throw Error('Unexpected GitHub API '+args.join(' '));
  };
  return {gh,calls,getRelease:()=>release};
}

test('published-only tag API does not prevent draft creation or exact-ID uploads and publication',async()=>{
  const batch=fixtureBatch(),remote=remoteApi(batch);const release=await publishPreparedProductRelease(batch,remote.gh,notesFile);
  assert.equal(release.id,73);assert.equal(release.immutable,true);
  assert.equal(release.body, notes);
  assert.ok(remote.calls.some(c=>c.includes('--slurp')));assert.ok(!remote.calls.some(c=>c.at(-1).includes('/releases/tags/')));
  const writes=remote.calls.filter(c=>c.includes('--method'));assert.deepEqual(writes.map(c=>c[c.indexOf('--method')+1]),['POST','POST','POST','PATCH']);
  assert.ok(writes[0].includes('draft=true'));assert.ok(writes.slice(1).every(c=>c.at(-1).includes('/releases/73')));
});
test('existing exact draft resumes by ID without creating another and only uploads missing assets',async()=>{
  const batch=fixtureBatch(),remote=remoteApi(batch,{initial:'draft'});
  remote.getRelease().body = notes.trimEnd().replaceAll('\n', '\r\n');
  await publishPreparedProductRelease(batch,remote.gh,notesFile);
  assert.equal(remote.getRelease().id,72);assert.equal(remote.calls.filter(c=>c.at(-1).includes('uploads.github.com')).length,1);
  assert.ok(!remote.calls.some(c=>c.includes('draft=true')));
});
test('edited or outdated draft notes block publication without overwriting the draft', async () => {
  const batch = fixtureBatch(), remote = remoteApi(batch, {initial:'draft'});
  remote.getRelease().body = 'An older release summary with manual edits';
  await assert.rejects(publishPreparedProductRelease(batch, remote.gh, notesFile), /PRODUCT_RELEASE_DRAFT_NOTES_MISMATCH/);
  assert.ok(!remote.calls.some(call => call.includes('--method')));
});
test('already published immutable release is idempotently verified without writes',async()=>{
  const batch=fixtureBatch(),remote=remoteApi(batch,{initial:'published'});await publishPreparedProductRelease(batch,remote.gh,notesFile);
  assert.ok(!remote.calls.some(c=>c.includes('--method')));
});
test('published final URLs remain strict after draft-only temporary URLs disappear',async()=>{
  const batch=fixtureBatch(),remote=remoteApi(batch,{fault:'published-url'});
  await assert.rejects(publishPreparedProductRelease(batch,remote.gh,notesFile),/PRODUCT_RELEASE_REMOTE_ASSET_MISMATCH/);
  assert.equal(remote.getRelease().draft,false,'a failure after publication must not be reported as an unpublished draft');
});
test('disabled immutable, conflicting tag/source/draft and mismatched remote bytes never publishes',async()=>{
  for(const fault of ['immutable-off','digest','wrong-tag','wrong-source','duplicate-draft']) {
    const batch=fixtureBatch(),remote=remoteApi(batch,{fault,initial:fault==='duplicate-draft'?'draft':'none'});
    await assert.rejects(publishPreparedProductRelease(batch,remote.gh,notesFile));assert.ok(!remote.calls.some(c=>c.includes('PATCH')));
  }
});
test('upload crossing authenticated metadata expiry leaves draft; valid window publishes unchanged payload',async()=>{
  for(const expired of [true,false]) {
    const batch=fixtureBatch();let time=Date.parse(batch.releases[0].publishedAt)+1000;
    const original=JSON.stringify(batch.releases);const remote=remoteApi(batch,{onUpload:()=>{if(expired)time=Date.parse(batch.releases[0].expiresAt)+1;}});
    if(expired){await assert.rejects(publishPreparedProductRelease(batch,remote.gh,notesFile,()=>time),/UPDATE_METADATA_EXPIRED/);assert.equal(remote.getRelease().draft,true);assert.ok(!remote.calls.some(c=>c.includes('PATCH')));}
    else {await publishPreparedProductRelease(batch,remote.gh,notesFile,()=>time);assert.equal(remote.getRelease().immutable,true);}
    assert.equal(JSON.stringify(batch.releases),original,'publication must never refresh payload times');
  }
});
