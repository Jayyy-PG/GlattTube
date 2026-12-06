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
// node-gyp's streaming tar API was removed in tar 8. Verify the official
// headers before handing them to node-gyp's file API. It still verifies node.lib.
async function verifiedHeaders(root, version, distUrl) {
 const fs=require('fs'),crypto=require('crypto')
 const name='node-v'+version+'-headers.tar.gz',base=distUrl+'/v'+version+'/'
 const options={signal:AbortSignal.timeout(90_000)}
 const sums=await fetch(base+'SHASUMS256.txt',options)
 if(!sums.ok)throw Error('Electron header checksums: HTTP '+sums.status)
 const matches = (await sums.text()).trim().split(/\r?\n/)
   .map(line => line.trim().split(/\s+/))
   .filter(parts => parts.length === 2 && (parts[1] === name || parts[1] === './' + name))
 if(matches.length!==1 || !/^[a-f0-9]{64}$/.test(matches[0][0]))throw Error('Missing SHA256 for '+name)
 const archive=await fetch(base+name,options)
 if(!archive.ok)throw Error('Electron headers: HTTP '+archive.status)
 const bytes=Buffer.from(await archive.arrayBuffer())
 const hash=crypto.createHash('sha256').update(bytes).digest('hex')
 if(hash!==matches[0][0])throw Error('Electron headers SHA256 mismatch')
 const file=path.join(root,name)
 fs.writeFileSync(file,bytes,{flag:'wx'})
 return {file,sha256:hash}
}
async function main(){
 const fs=require('fs'),crypto=require('crypto'),repo=path.resolve(__dirname,'..'),root=fs.mkdtempSync(path.join(repo,'.superpowers/sqlite-rebuild-')),moduleRoot=path.dirname(require.resolve('better-sqlite3/package.json')),version=require('../node_modules/electron/package.json').version
 const prebuild=path.join(moduleRoot,'prebuilds/win32-x64.node');if(fs.existsSync(prebuild))fs.copyFileSync(prebuild,path.join(root,'vendor-prebuild.node'))
 const distUrl='https://www.electronjs.org/headers'
 const headers=await verifiedHeaders(root,version,distUrl)
 const gyp=require.resolve('node-gyp/bin/node-gyp.js'),args=['rebuild','--target='+version,'--arch=x64','--dist-url='+distUrl,'--tarball='+headers.file,'--devdir='+path.join(root,'headers'),'--force_build=1','--release','--jobs=2']
 // better-sqlite3 v13 is N-API10 and gypfile:false. The generic rebuilder
 // intentionally skips it; force the real source target, then replace only
 // the platform prebuild slot which its binding loader actually prefers.
 const bootstrap=path.join(root,'compiler.cjs')
 fs.writeFileSync(bootstrap,`const cp=require('child_process');for(const key of ['spawn','spawnSync','execFile','execFileSync']){const old=cp[key];cp[key]=function(file,args,options,callback){if(typeof options==='function'){callback=options;options={}}return old.call(this,file,args,{...options,windowsHide:true},callback)}}process.argv=${JSON.stringify([process.execPath,gyp,...args])};require(${JSON.stringify(gyp)})`)
 const result=cp.spawnSync(process.execPath,[bootstrap],{cwd:moduleRoot,windowsHide:true,encoding:'utf8',maxBuffer:16*1024*1024});fs.writeFileSync(path.join(root,'build.log'),(result.stdout||'')+(result.stderr||''));if(result.error||result.status!==0)throw Error('Native build failed; evidence '+root+': '+(result.error||result.stderr))
 const compiled=path.join(moduleRoot,'build/Release/better_sqlite3.node');if(!fs.existsSync(compiled))throw Error('Compiler produced no native addon')
 fs.copyFileSync(compiled,prebuild)
 const receipt={pass:true,root,electron:version,napi:10,sourceBuilt:true,args,headersSha256:headers.sha256,sha256:crypto.createHash('sha256').update(fs.readFileSync(prebuild)).digest('hex')};fs.writeFileSync(path.join(root,'result.json'),JSON.stringify(receipt,null,2));fs.writeFileSync(path.join(moduleRoot,'.glatttube-source-build.json'),JSON.stringify(receipt,null,2));console.log(JSON.stringify(receipt,null,2))
}
main().catch(error=>{console.error(error);process.exitCode=1})
