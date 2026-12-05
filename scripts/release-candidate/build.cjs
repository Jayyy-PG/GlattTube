// Normal GlattTube NSIS build. No backups, migration, app or installer execution.
const fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto'),assert=require('assert/strict');
const repo=path.resolve(__dirname,'../..'),commit=cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8',windowsHide:true}).trim(),root=fs.mkdtempSync(path.join(repo,'.superpowers/normal-windows-')),artifacts=path.join(root,'artifacts');
for(const name of ['artifacts','source','tmp'])fs.mkdirSync(path.join(root,name));console.log('NORMAL_BUILD_ROOT='+root);
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),launches=[];
for(const method of ['spawn','spawnSync','execFile','execFileSync']){const old=cp[method];cp[method]=function(file,args,options,callback){const absolute=path.resolve(String(file));if(/^(electron|glatttube|glatttubepilot|chrome|msedge|explorer)(?:\.exe)?$/i.test(path.basename(absolute))||/\.exe$/i.test(absolute)&&absolute.toLowerCase().startsWith(root.toLowerCase()+path.sep))throw Error('Application/installer execution forbidden');launches.push({file:String(file),method});if(typeof options==='function'){callback=options;options={}}return old.call(this,file,args,{...options,windowsHide:true},callback)}}
cp.exec=cp.execSync=()=>{throw Error('Shell execution forbidden')};
process.env.TEMP=path.join(root,'tmp');process.env.TMP=process.env.TEMP;process.env.CSC_IDENTITY_AUTO_DISCOVERY='false';process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL='1';
function cli(file,args,extra={}){const r=cp.spawnSync(file,args,{cwd:repo,encoding:'utf8',timeout:300000,maxBuffer:20*1024*1024,...extra});if(r.error||r.status!==0)throw Error((r.stderr||'')+(r.stdout||'')+String(r.error||''));return r.stdout}
async function main(){
 assert.equal(cli('git',['rev-parse','HEAD']).trim(),commit);assert.equal(cli('git',['diff','HEAD','--','src','package.json','package-lock.json','resources','logo.ico']).trim(),'');
 const source=path.join(root,'source'),archive=path.join(root,'source.tar');cli('git',['archive','--format=tar','-o',archive,commit]);cli('tar',['-xf',archive,'-C',source]);
 const log=cli(process.execPath,['node_modules/electron-vite/bin/electron-vite.js','build','--config','scripts/release-candidate/build.config.mjs'],{env:{...process.env,GT_NORMAL_WINDOWS_ROOT:root}});fs.writeFileSync(path.join(root,'bundle.log'),log);
 const electron=path.join(root,'electron-dist');fs.mkdirSync(electron);fs.mkdirSync(path.join(electron,'locales'));fs.mkdirSync(path.join(electron,'resources'));
 const from=path.join(repo,'node_modules/electron/dist'),runtime=['electron.exe','chrome_100_percent.pak','chrome_200_percent.pak','d3dcompiler_47.dll','dxcompiler.dll','electron_wer.dll','ffmpeg.dll','icudtl.dat','LICENSE','LICENSES.chromium.html','resources.pak','snapshot_blob.bin','v8_context_snapshot.bin','vk_swiftshader.dll','vk_swiftshader_icd.json','vulkan-1.dll','version','resources/default_app.asar',...fs.readdirSync(path.join(from,'locales')).filter(x=>/^[a-zA-Z0-9-]+\.pak$/.test(x)).map(x=>'locales/'+x)];
 for(const name of runtime){assert.ok(!fs.lstatSync(path.join(from,name)).isSymbolicLink());fs.copyFileSync(path.join(from,name),path.join(electron,name),fs.constants.COPYFILE_EXCL);assert.equal(sha(path.join(from,name)),sha(path.join(electron,name)))}
 const base=require('../../package.json'),{releaseConfig,productionFileSets,assertRetiredResourcesAbsent}=require('../build-inventory.cjs'),output=path.join(root,'production'),config=releaseConfig(output,base.build);
 const mode=process.argv[2]??'local';
 assert.ok(['local','update-fixture','release'].includes(mode),'Unknown packaging mode');
 const version=mode==='update-fixture'?'1.0.1':base.version;
 const buildVersion=mode==='update-fixture'?`${version}.0`:base.build.buildVersion;
 const publicRelease=mode==='release';
 const setupName=publicRelease?`GlattTube-Setup-${version}.exe`:`GlattTube Setup ${version}.exe`;
 const updateTrust=publicRelease?require('./release-inputs.cjs').readReleaseInputs():null;
 const publish=updateTrust?{provider:'github',owner:updateTrust.repository.split('/')[0],repo:updateTrust.repository.split('/')[1],publishAutoUpdate:false}:
   mode==='update-fixture'?{provider:'generic',url:'https://example.invalid/glatttube-fixture/'}:null;
 config.files.push('!**/*.map');
 Object.assign(config,{buildVersion,publish,directories:{output:artifacts},electronDist:electron,
   extraMetadata:{name:'glatttube',productName:'GlattTube',version,main:'out/main/index.js',
     glatttubeBuild:{commit,buildVersion,channel:mode,publicUpdates:!!updateTrust},...(updateTrust?{glatttubeUpdate:updateTrust}:{})},
   win:{...config.win,signAndEditExecutable:true,signExecutable:false,verifyUpdateCodeSignature:false},
   nsis:{...config.nsis,deleteAppDataOnUninstall:false,runAfterFinish:false,artifactName:setupName,...(publicRelease?{differentialPackage:false}:{}),include:path.join(__dirname,'upgrade-guard.nsh')}});
 assert.equal(config.appId,'com.glatttube.app');assert.equal(config.productName,'GlattTube');
 config.extraResources.push({from:path.join(source,'THIRD_PARTY_NOTICES.md'),to:'THIRD_PARTY_NOTICES.md'});
 const nsis=require('./prepare-nsis.cjs'),toolset=await nsis.prepareToolset(path.join(repo,'.superpowers'));
 Object.assign(process.env,toolset.env);
 const installerSourcesSha256=await nsis.writeInstallerSources(root,source,toolset);
 const licenseFile=require('./licenses.cjs').writeLicenses(root,toolset);
 config.extraResources.push({from:licenseFile,to:'THIRD_PARTY_LICENSES.txt'});
 const file=path.join(root,'builder-config.json');fs.writeFileSync(file,JSON.stringify(config,null,2));
 // The NSIS compiler copies its final uninstaller through !uninstfinalize.
 // Retain electron-builder's two-pass flow without launching either executable.
 const {WineVmManager}=require('app-builder-lib/out/vm/WineVm');let extracted=0;
 WineVmManager.prototype.exec=async function(installer,args){
  assert.equal(path.dirname(installer),artifacts);
  assert.deepEqual(args,[]);
  assert.equal(path.basename(installer),setupName);
  const uninstaller=path.join(artifacts,path.basename(installer,'exe')+'__uninstaller.exe');
  const bytes=fs.readFileSync(uninstaller);
  assert.ok(bytes.length>32768 && bytes.toString('ascii',0,2)==='MZ','Compiler did not produce a valid uninstaller');
  fs.copyFileSync(uninstaller,path.join(root,'verified-uninstaller.exe'),fs.constants.COPYFILE_EXCL);
  extracted++;
  return '';
 };
 const {build,Platform}=require('electron-builder');await build({targets:Platform.WINDOWS.createTarget('nsis'),publish:'never',config:file,effectiveOptionComputed:async([defines,commands])=>{
 assert.equal(defines.APP_ID,'com.glatttube.app');assert.equal(defines.VERSION,version);
 const sha512=file=>crypto.createHash('sha512').update(fs.readFileSync(file)).digest('hex').toUpperCase();
 defines.LOCAL_EXPECTED_ASAR_SHA512=sha512(path.join(artifacts,'win-unpacked/resources/app.asar'));
 defines.LOCAL_EXPECTED_EXE_SHA512=sha512(path.join(artifacts,'win-unpacked/GlattTube.exe'));
 fs.writeFileSync(path.join(root,'nsis-defines.json'),JSON.stringify({defines,commands},null,2));return false;
 }});assert.equal(extracted,1);
 const app=path.join(artifacts,'win-unpacked'),asar=require('@electron/asar'),appAsar=path.join(app,'resources/app.asar'),files=asar.listPackage(appAsar).map(x=>x.replaceAll('\\','/'));
 const metadata=JSON.parse(asar.extractFile(appAsar,'package.json'));assert.equal(metadata.name,'glatttube');assert.equal(metadata.productName,'GlattTube');assert.equal(metadata.main,'out/main/index.js');assert.equal(metadata.version,version);assert.equal(metadata.glatttubePilot,undefined);
 assert.ok(!files.some(x=>/pilot|testkopie|\.map$/i.test(x)));assertRetiredResourcesAbsent(path.join(app,'resources'),files);
 assert.equal(fs.existsSync(path.join(app,'resources/app-update.yml')),Boolean(publish));
 assert.deepEqual(metadata.glatttubeUpdate,updateTrust??undefined);
 const code=asar.extractFile(appAsar,path.join('out','main','index.js')).toString();assert.doesNotMatch(code,/Private Pilot/);
 const expected=productionFileSets(output).flatMap(set=>set.filter.map(x=>'/'+set.to+'/'+x)).sort(),actual=files.filter(x=>x.startsWith('/out/')&&!files.some(y=>y.startsWith(x+'/'))).sort();assert.deepEqual(actual,expected);
 const setup=path.join(artifacts,setupName),hash=sha(setup);fs.writeFileSync(path.join(artifacts,'SHA256SUMS.txt'),hash+'  '+setupName+'\n');
 fs.writeFileSync(path.join(root,'subprocesses.json'),JSON.stringify(launches,null,2));
 fs.writeFileSync(path.join(artifacts,'BUILD-MANIFEST.json'),JSON.stringify({pass:true,commit,version,mode,name:'GlattTube',appId:'com.glatttube.app',userData:'%APPDATA%/glatttube',normalNsisUpgradeSemantics:true,staticUninstallerExtraction:true,installerExecuted:false,publicUpdates:!!updateTrust,productionDataReadOrCopied:false,backupsCreated:false,signed:false,setup,sha256:hash,asarSha256:sha(appAsar),buildVersion,sourceArchiveSha256:sha(archive),strictUpgradeGuard:true,installedPayloadHashGuard:true,nsis:toolset.receipt,installerSourcesSha256,guiAcceptance:false},null,2));console.log('NORMAL_INSTALLER_PASS='+setup);
}
main().catch(error=>{fs.writeFileSync(path.join(root,'failure.txt'),String(error.stack));console.error(error);process.exitCode=1});
