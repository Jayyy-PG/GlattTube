// Native compiler/download tools only; never launch Electron as a GUI.
const cp=require('child_process'),path=require('path')
for(const key of ['spawn','spawnSync','execFile','execFileSync']){
 const original=cp[key]
 cp[key]=function(file,args,options,callback){
  if(/(?:^|[/\\])(?:electron|glatttube|explorer|msedge|chrome)(?:\.exe)?$/i.test(String(file)))throw Error('GUI launch forbidden in native rebuild')
  if(typeof options==='function'){callback=options;options={}}
  return original.call(this,file,args,{...options,windowsHide:true},callback)
 }
}
async function main(){
 const fs=require('fs'),crypto=require('crypto'),repo=path.resolve(__dirname,'..'),root=fs.mkdtempSync(path.join(repo,'.superpowers/sqlite-rebuild-')),moduleRoot=path.dirname(require.resolve('better-sqlite3/package.json')),version=require('../node_modules/electron/package.json').version
 const prebuild=path.join(moduleRoot,'prebuilds/win32-x64.node');if(fs.existsSync(prebuild))fs.copyFileSync(prebuild,path.join(root,'vendor-prebuild.node'))
 const gyp=require.resolve('node-gyp/bin/node-gyp.js'),args=['rebuild','--target='+version,'--arch=x64','--dist-url=https://www.electronjs.org/headers','--devdir='+path.join(root,'headers'),'--force_build=1','--release','--jobs=2']
 // better-sqlite3 v13 is N-API10 and gypfile:false. The generic rebuilder
 // intentionally skips it; force the real source target, then replace only
 // the platform prebuild slot which its binding loader actually prefers.
 const bootstrap=path.join(root,'compiler.cjs')
 fs.writeFileSync(bootstrap,`const cp=require('child_process');for(const key of ['spawn','spawnSync','execFile','execFileSync']){const old=cp[key];cp[key]=function(file,args,options,callback){if(typeof options==='function'){callback=options;options={}}return old.call(this,file,args,{...options,windowsHide:true},callback)}}process.argv=${JSON.stringify([process.execPath,gyp,...args])};require(${JSON.stringify(gyp)})`)
 const result=cp.spawnSync(process.execPath,[bootstrap],{cwd:moduleRoot,windowsHide:true,encoding:'utf8',maxBuffer:16*1024*1024});fs.writeFileSync(path.join(root,'build.log'),(result.stdout||'')+(result.stderr||''));if(result.error||result.status!==0)throw Error('Native build failed; evidence '+root+': '+(result.error||result.stderr))
 const compiled=path.join(moduleRoot,'build/Release/better_sqlite3.node');if(!fs.existsSync(compiled))throw Error('Compiler produced no native addon')
 fs.copyFileSync(compiled,prebuild)
 const receipt={pass:true,root,electron:version,napi:10,sourceBuilt:true,args,sha256:crypto.createHash('sha256').update(fs.readFileSync(prebuild)).digest('hex')};fs.writeFileSync(path.join(root,'result.json'),JSON.stringify(receipt,null,2));fs.writeFileSync(path.join(moduleRoot,'.glatttube-source-build.json'),JSON.stringify(receipt,null,2));console.log(JSON.stringify(receipt,null,2))
}
main().catch(error=>{console.error(error);process.exitCode=1})
