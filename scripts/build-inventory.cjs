const fs=require('fs'),path=require('path')
// Negative release guard: old binaries/plugins must never ride along with a new package.
exports.assertRetiredResourcesAbsent=function(resources,archiveFiles=[]){
 const retired=/(?:^|[/\\])(?:yt-dlp(?:\.exe|-plugins)|yt_dlp_plugins)(?:[/\\]|$)/i
 if(archiveFiles.some(file=>retired.test(file))||['bin/yt-dlp.exe','yt-dlp-plugins'].some(file=>fs.existsSync(path.join(resources,file))))throw Error('Retired feature resource packaged')
}
exports.inventoryPlugin=()=>({name:'current-build-inventory',enforce:'post',generateBundle(_options,bundle){this.emitFile({type:'asset',fileName:'build-inventory.json',source:JSON.stringify(Object.keys(bundle).sort(),null,2)})}})
exports.productionFileSets=function(output){
 return ['main','preload','renderer'].map(kind=>{
  const root=path.resolve(output,kind),names=JSON.parse(fs.readFileSync(path.join(root,'build-inventory.json'),'utf8')),required=kind==='renderer'?'index.html':'index.js'
  if(!Array.isArray(names)||!names.includes(required)||new Set(names).size!==names.length)throw Error('Incomplete build inventory '+kind)
  for(const name of names){
   if(typeof name!=='string'||!name||path.isAbsolute(name)||name.split(/[\\/]/).some(part=>part==='..'||part==='')||/[?*\[\]{}!]/.test(name))throw Error('Invalid build asset '+name)
   const actual=fs.realpathSync(path.resolve(root,name));if(!actual.startsWith(fs.realpathSync(root)+path.sep)||!fs.statSync(actual).isFile())throw Error('Asset escaped output root')
  }
  return{from:root,to:'out/'+kind,filter:names}
 })
}
exports.releaseConfig=function(output,base){
 require('./release-preflight.cjs').releasePreflight()
 return{...base,npmRebuild:false,files:[...exports.productionFileSets(output),'package.json','logo.ico','LICENSE','!node_modules/better-sqlite3/build/**','!node_modules/better-sqlite3/prebuilds/darwin-*','!node_modules/better-sqlite3/prebuilds/linux*','!node_modules/better-sqlite3/prebuilds/win32-arm64.node'],asarUnpack:['**/node_modules/better-sqlite3/prebuilds/win32-x64.node']}
}
