// Read/package inspection only: never execute Electron, GlattTube or NSIS.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto'),assert=require('node:assert/strict'),asar=require('@electron/asar');
const repo=path.resolve(__dirname,'../..'),root=path.resolve(process.env.GT_NORMAL_WINDOWS_ROOT||'');
assert.match(path.relative(path.join(repo,'.superpowers'),root),/^normal-windows-[a-zA-Z0-9-]+$/);
const artifacts=path.join(root,'artifacts'),manifest=JSON.parse(fs.readFileSync(path.join(artifacts,'BUILD-MANIFEST.json'))),config=JSON.parse(fs.readFileSync(path.join(root,'builder-config.json'))),defs=JSON.parse(fs.readFileSync(path.join(root,'nsis-defines.json'))),app=path.join(artifacts,'win-unpacked'),archive=path.join(app,'resources/app.asar'),executable=path.join(app,'GlattTube.exe');
const hash=(input,algorithm='sha256')=>crypto.createHash(algorithm).update(input).digest('hex'),sha=file=>hash(fs.readFileSync(file));
const extract=name=>asar.extractFile(archive,path.normalize(name));
const commit=JSON.parse(extract('package.json')).glatttubeBuild.commit;assert.equal(manifest.commit,commit);assert.equal(manifest.sourceArchiveSha256,sha(path.join(root,'source.tar')));assert.equal(sha(manifest.setup),manifest.sha256);
const metadata=JSON.parse(extract('package.json'));
const sourcePackage=JSON.parse(fs.readFileSync(path.join(root,'source/package.json'),'utf8'));
assert.equal(sourcePackage.license,'MIT');assert.equal(metadata.license,'MIT');
assert.deepEqual(extract('LICENSE'),fs.readFileSync(path.join(root,'source/LICENSE')));
const expectedVersion=manifest.mode==='update-fixture'?'1.0.1':sourcePackage.version;
assert.equal(metadata.name,'glatttube');assert.equal(metadata.productName,'GlattTube');assert.equal(metadata.version,expectedVersion);assert.equal(metadata.glatttubeBuild.commit,commit);assert.equal(metadata.glatttubeBuild.buildVersion,manifest.buildVersion);assert.equal(metadata.glatttubeBuild.publicUpdates,manifest.mode==='release');
assert.equal(config.appId,'com.glatttube.app');assert.equal(defs.defines.APP_GUID,'b50fb53d-43a5-5231-8c83-2dd806638a41');assert.equal(defs.defines.VERSION,expectedVersion);assert.equal(config.nsis.runAfterFinish,false);assert.equal(config.nsis.deleteAppDataOnUninstall,false);assert.ok(Object.hasOwn(defs.defines,'HIDE_RUN_AFTER_FINISH'));
assert.equal(defs.defines.LOCAL_EXPECTED_ASAR_SHA512,hash(fs.readFileSync(archive),'sha512').toUpperCase());assert.equal(defs.defines.LOCAL_EXPECTED_EXE_SHA512,hash(fs.readFileSync(executable),'sha512').toUpperCase());
assert.equal(fs.existsSync(path.join(app,'resources/app-update.yml')),manifest.mode!=='local');
assert.equal(config.win.signExecutable,false);
assert.equal(config.win.verifyUpdateCodeSignature,false);
assert.equal(manifest.signed,false);
if(manifest.mode!=='local'){
 const updaterConfig=require('js-yaml').load(fs.readFileSync(path.join(app,'resources/app-update.yml'),'utf8'));
 assert.equal(updaterConfig.publisherName,undefined);
}
if(!manifest.publicUpdates)assert.equal(metadata.glatttubeUpdate,undefined);
else {
 const trust=metadata.glatttubeUpdate;
 assert.equal(trust.repository,'Jayyy-PG/GlattTube');
 assert.equal(trust.scheme,'ed25519-v1');
 assert.equal(trust.publisher,undefined);
 assert.equal(crypto.createPublicKey(trust.publicKey).asymmetricKeyType,'ed25519');
}
if(manifest.mode==='local')assert.equal(config.publish,null);
const finalRelease=process.argv.includes('--final-release');
if(finalRelease)assert.equal(manifest.mode,'release');
if(manifest.mode==='update-fixture'||finalRelease){
 const latest=fs.readFileSync(path.join(artifacts,'latest.yml')),info=require('js-yaml').load(latest.toString('utf8'));
 assert.equal(info.version,expectedVersion);
 assert.equal(info.files.length,1);
 assert.equal(info.files[0].sha512,crypto.createHash('sha512').update(fs.readFileSync(manifest.setup)).digest('base64'));
 assert.equal(info.files[0].size,fs.statSync(manifest.setup).size);
 if(finalRelease){
  const signature=Buffer.from(fs.readFileSync(path.join(artifacts,'latest.yml.sig'),'ascii').trim(),'base64');
  assert.ok(crypto.verify(null,latest,metadata.glatttubeUpdate.publicKey,signature));
 }
}
assert.ok(fs.statSync(path.join(app,'resources/THIRD_PARTY_LICENSES.txt')).size > 10000);
assert.ok(fs.existsSync(path.join(app,'resources/THIRD_PARTY_NOTICES.md')));
const main=extract('out/main/index.js').toString(),preload=extract('out/preload/index.js').toString();
assert.doesNotMatch(main,/Private Pilot/);assert.doesNotMatch(preload,/updates:open|updates:trigger/);
for(const channel of ['updates:state','updates:check','updates:download','updates:cancel','updates:install','media:setMpegType','tasks:clearWatcherHistory'])assert.ok(main.includes(channel)&&preload.includes(channel),channel);
for(const term of ['FILE_IDENTITY_CONFLICT','FILE_IDENTITY_UNVERIFIED','identity-replaced','scan_file_state','requestSingleInstanceLock','midpoint-v2','library:volumes','media:setTags'])assert.ok(main.includes(term),'Missing Batch 2 code: '+term);
assert.ok(preload.includes('media:setTags')&&preload.includes('library:volumes'));
const html=extract('out/renderer/index.html').toString();assert.ok(html.includes("script-src 'self';"));
const files=asar.listPackage(archive).map(file=>file.replaceAll('\\','/')),css=files.filter(file=>file.startsWith('/out/renderer/')&&file.endsWith('.css')).map(file=>extract(file.slice(1)).toString()).join('\n');assert.ok(/--brand-rgb:\s*214 58 58/.test(css) && /--accent-rgb:\s*var\(--brand-rgb\)/.test(css),"Original red brand tokens missing");
const inventory=require('../build-inventory.cjs'),expected=inventory.productionFileSets(path.join(root,'production')).flatMap(set=>set.filter.map(file=>'/'+set.to+'/'+file)).sort();assert.deepEqual(files.filter(file=>file.startsWith('/out/')&&!files.some(other=>other.startsWith(file+'/'))).sort(),expected);inventory.assertRetiredResourcesAbsent(path.join(app,'resources'),files);
assert.deepEqual(files.filter(file=>file.endsWith('.node')),['/node_modules/better-sqlite3/prebuilds/win32-x64.node']);
assert.ok(!files.some(file=>/(?:^|\/)(?:tests?|__tests__|fixtures|docs|scripts|\.superpowers)(?:\/|$)|\.(?:test|spec)\.[cm]?[jt]sx?$|\.map$/i.test(file)), 'Development artifacts in ASAR');
assert.ok(!files.some(file=>/node_modules\/@fontsource\//.test(file)), 'Retired dependencies in ASAR');
assert.ok(files.includes('/node_modules/electron-updater/package.json'));
const renderer=files.filter(file=>file.startsWith('/out/renderer/')&&file.endsWith('.js')).map(file=>extract(file.slice(1)).toString()).join('\n');
for(const term of ['Videovorschau beim Darüberfahren','Windows-Einstellung verwenden','gt.hoverPreview'])assert.ok(renderer.includes(term), 'Final preview setting absent: '+term);
for(const term of ['Ordner suchen','Ordner werden überprüft','Einige Ordner sind nicht erreichbar'])assert.ok(renderer.includes(term), '4.0.1 interface missing: '+term);
for(const term of ['library:indexedDirectories','mpeg_probed','mpegAudio'])assert.ok(main.includes(term)&&preload.includes(term === 'mpeg_probed' ? 'media:mpegAudio' : term), '4.0.1 media or library support missing: '+term);
assert.doesNotMatch(renderer,/Release Candidate|Private Pilot|Testkopie|4\.0\.0-rc\./);
const runtime=JSON.parse(fs.readFileSync(path.join(root,'source/resources/ffmpeg-runtime.json'))),nativeFiles={};
for(const name of runtime.binaries){const relative='resources/bin/ffmpeg/'+name;assert.equal(sha(path.join(app,relative)),runtime.binarySha256[name]);nativeFiles[relative]=sha(path.join(app,relative));}
for(const name of ['LICENSE','README.txt','provenance.json'])assert.equal(fs.readFileSync(path.join(app,'resources/bin/ffmpeg',name),'utf8').replace(/\r\n/g,'\n'),fs.readFileSync(path.join(root,'source/resources/bin/ffmpeg',name),'utf8').replace(/\r\n/g,'\n'),'Committed license/provenance text differs: '+name);
const pins=require('../../resources/licenses/nsis-inputs.json');
assert.equal(manifest.nsis.version,'3.13');
assert.equal(manifest.nsis.archiveSha256,pins.toolset.sha256);
assert.deepEqual(manifest.nsis.binaries,pins.binaries);
assert.equal(manifest.nsis.shell.sourceSha256,sha(path.join(root,'source/scripts/release-candidate/nsis-shell/shell.cpp')));
assert.equal(manifest.installerSourcesSha256,sha(path.join(artifacts,'installer-sources.tar.gz')));
const elevate='resources/elevate.exe';assert.equal(sha(path.join(app,elevate)),pins.binaries['elevate.exe']);nativeFiles[elevate]=sha(path.join(app,elevate));
const addon='resources/app.asar.unpacked/node_modules/better-sqlite3/prebuilds/win32-x64.node';assert.equal(sha(path.join(app,addon)),sha(path.join(repo,'node_modules/better-sqlite3/prebuilds/win32-x64.node')));nativeFiles[addon]=sha(path.join(app,addon));
assert.equal(sha(path.join(app,'resources/bin/media-runner.exe')),sha(path.join(repo,'resources/bin/media-runner.exe')));nativeFiles['resources/bin/media-runner.exe']=sha(path.join(app,'resources/bin/media-runner.exe'));
// Verify every ASAR file digest, the header hash embedded in the PE, and fuses.
let integrityFiles=0;const raw=asar.getRawHeader(archive);
function visit(entries,prefix=''){for(const[name,entry]of Object.entries(entries)){const relative=prefix+name;if(entry.files)visit(entry.files,relative+'/');else if(entry.integrity){assert.equal(entry.integrity.algorithm,'SHA256');assert.equal(hash(extract(relative)),entry.integrity.hash,relative);integrityFiles++;}}}visit(raw.header.files);
const resedit=require('resedit'),pe=resedit.NtExecutable.from(fs.readFileSync(executable),{ignoreCert:true}),resource=resedit.NtExecutableResource.from(pe),embedded=resource.entries.find(entry=>entry.type==='INTEGRITY'&&entry.id==='ELECTRONASAR');assert.ok(embedded);
const integrity=JSON.parse(Buffer.from(embedded.bin).toString());assert.deepEqual(integrity.map(entry=>entry.file).sort(),['resources\\app.asar','resources\\default_app.asar']);
for(const entry of integrity){assert.equal(entry.alg,'SHA256');assert.equal(entry.value,hash(asar.getRawHeader(path.join(app,entry.file)).headerString));}
assert.equal(sha(path.join(app,'resources/default_app.asar')),sha(path.join(root,'electron-dist/resources/default_app.asar')));
const version=resedit.Resource.VersionInfo.fromEntries(resource.entries)[0],values=version.getStringValues(version.getAllLanguagesForStringValues()[0]);assert.equal(values.ProductName,'GlattTube');assert.equal(values.FileVersion,manifest.buildVersion);
async function mainCheck(){
 const {getCurrentFuseWire,FuseV1Options:F}=require('@electron/fuses'),wire=await getCurrentFuseWire(executable);
 for(const key of ['EnableEmbeddedAsarIntegrityValidation','OnlyLoadAppFromAsar'])assert.equal(wire[F[key]],49);
 for(const key of ['EnableNodeOptionsEnvironmentVariable','EnableNodeCliInspectArguments','GrantFileProtocolExtraPrivileges'])assert.equal(wire[F[key]],48);
 // Check compressed installer, then inspect its actual embedded application.
 const seven=JSON.parse(fs.readFileSync(path.join(root,'subprocesses.json'))).map(call=>call.file).find(file=>/[/\\]7za\.exe$/i.test(file));assert.ok(seven);
 function run(args,label){const r=cp.spawnSync(seven,args,{windowsHide:true,encoding:'utf8',timeout:300000,maxBuffer:4*1024*1024});fs.writeFileSync(path.join(root,label+'.log'),(r.stdout||'')+(r.stderr||''));assert.equal(r.status,0,r.stderr);return r.stdout;}
 run(['t',manifest.setup],'installer-archive-test');
 const inspect=fs.mkdtempSync(path.join(root,'installer-inspection-'));
 run(['x','-y','-o'+inspect,manifest.setup],'installer-extract');
 const payloads=[];function find(folder){for(const entry of fs.readdirSync(folder,{withFileTypes:true})){const file=path.join(folder,entry.name);if(entry.isDirectory())find(file);else if(/app-64\.7z$/.test(entry.name))payloads.push(file);}}find(inspect);
 let payload=inspect;if(!fs.existsSync(path.join(payload,'resources/app.asar'))){assert.equal(payloads.length,1);payload=fs.mkdtempSync(path.join(root,'payload-inspection-'));run(['x','-y','-o'+payload,payloads[0]],'payload-extract');}
 for(const relative of ['GlattTube.exe','resources/app.asar',...Object.keys(nativeFiles)])assert.equal(sha(path.join(payload,relative)),sha(path.join(app,relative)),'Installer payload differs: '+relative);
 const uninstaller=fs.readdirSync(inspect).find(name=>/^Uninstall .+\.exe$/i.test(name));
 if(uninstaller)assert.equal(sha(path.join(inspect,uninstaller)),sha(path.join(root,'verified-uninstaller.exe')));
 const result={pass:true,commit,version:metadata.version,buildVersion:values.FileVersion,setup:manifest.setup,sha256:sha(manifest.setup),asarSha256:sha(archive),appId:config.appId,upgradeGuid:defs.defines.APP_GUID,installationPathPolicy:'Preserve existing NSIS directory; manual upgrade not executed',userData:'%APPDATA%\\glatttube',publicUpdatesDisabled:!manifest.publicUpdates,allAsarIntegrityFiles:integrityFiles,embeddedAsarIntegrity:true,fusesVerified:true,installerArchiveVerified:true,embeddedPayloadMatches:true,sourceArchiveSha256:manifest.sourceArchiveSha256,nativeFiles,nsis:manifest.nsis,installerSourcesSha256:manifest.installerSourcesSha256,appExecuted:false,installerExecuted:false,productionDataAccess:false,backups:false,guiUpgradeTest:false,signed:manifest.signed};
 fs.writeFileSync(path.join(artifacts,'CHECKS.json'),JSON.stringify(result,null,2));console.log('FINAL_INSTALLER_VERIFIED='+manifest.setup);console.log('SHA256='+result.sha256);
}
mainCheck().catch(error=>{console.error(error);process.exitCode=1});
