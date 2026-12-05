// Shared read-only gate for ordinary builds and isolated candidate packaging.
const fs=require('fs'),path=require('path'),crypto=require('crypto')
exports.releasePreflight=function(root=path.resolve(__dirname,'..')){
 const read=file=>JSON.parse(fs.readFileSync(path.join(root,file),'utf8'))
 const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex')
 try{
  const manifest=read('resources/ffmpeg-runtime.json')
  for(const name of manifest.binaries)if(sha(path.join(manifest.binaryDirectory,name))!==manifest.binarySha256[name])throw Error('Checksum mismatch: '+name)
  for(const name of ['LICENSE','README.txt','provenance.json'])if(!fs.statSync(path.join(root,manifest.binaryDirectory,name)).isFile())throw Error('Missing provenance')
 }catch(error){throw Error('Media runtime not provisioned or changed; run npm run runtime:ffmpeg. '+error.message)}
 try{
  const pkg=read('package.json'),electron=read('node_modules/electron/package.json'),sqlite=read('node_modules/better-sqlite3/package.json'),receipt=read('node_modules/better-sqlite3/.glatttube-source-build.json')
  if(pkg.devDependencies.electron!==electron.version||pkg.dependencies['better-sqlite3']!==sqlite.version||!receipt.pass||!receipt.sourceBuilt||receipt.electron!==electron.version||receipt.napi!==10||receipt.sha256!==sha('node_modules/better-sqlite3/prebuilds/win32-x64.node'))throw Error('Source-build receipt does not match the selected runtime')
 }catch(error){throw Error('SQLite source rebuild required; run npm run runtime:sqlite. '+error.message)}
 try{const receipt=read('resources/native/media-runner-build.json');if(!receipt.sourceBuilt||receipt.sourceSha256!==sha('resources/native/media-runner.cs')||receipt.sha256!==sha('resources/bin/media-runner.exe'))throw Error('Runner source/binary mismatch')}catch(error){throw Error('Windows media runner required; run npm run runtime:media-runner. '+error.message)}
 return true
}
