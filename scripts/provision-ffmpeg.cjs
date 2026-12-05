// Download only the pinned runtime archive, verify BEFORE extraction/execution.
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process')
const repo=path.resolve(__dirname,'..'),manifest=require('../resources/ffmpeg-runtime.json'),root=fs.mkdtempSync(path.join(repo,'.superpowers/ffmpeg-provision-'))
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex')
async function main(){
 if(process.platform!==manifest.platform||process.arch!==manifest.architecture)throw Error('Manifest is Windows x64 only')
 const localArchive=process.env.FFMPEG_RUNTIME_ARCHIVE;
 let bytes;
 if(localArchive) bytes=fs.readFileSync(path.resolve(localArchive));
 else {
  const response=await fetch(manifest.archive);
  if(!response.ok)throw Error('FFmpeg archive HTTP '+response.status);
  bytes=Buffer.from(await response.arrayBuffer());
 }
 const archiveFile=path.join(root,manifest.archive.endsWith('.7z')?'runtime.7z':'runtime.zip');fs.writeFileSync(archiveFile,bytes)
 if(sha(bytes)!==manifest.sha256)throw Error('FFmpeg runtime checksum mismatch; nothing installed')
 let archive
 if(manifest.archive.endsWith('.7z')){
  const tool=await require('app-builder-lib/out/toolsets/7zip').getPath7za(),out=path.join(root,'extracted'),r=cp.spawnSync(tool,['x',archiveFile,'-o'+out,'-y'],{windowsHide:true,encoding:'utf8',timeout:120000});if(r.error||r.status!==0)throw Error('Verified archive extraction failed')
  const dirs=fs.readdirSync(out);if(dirs.length!==1)throw Error('Unexpected vendor archive layout');const base=path.join(out,dirs[0]);archive={files:[...manifest.binaries,'LICENSE','README.txt'].map(name=>({path:'vendor/'+name,buffer:async()=>fs.readFileSync(path.join(base,name.endsWith('.exe')?'bin':'',name))}))}
 }else archive=await require('unzipper').Open.buffer(bytes)
 const prepared=[]
 for(const name of [...manifest.binaries,'LICENSE','README.txt']){
  const entries=archive.files.filter(entry=>entry.path.endsWith('/'+name));if(entries.length!==1)throw Error('Missing/duplicate vendor asset '+name)
  let content=await entries[0].buffer();if(name.endsWith('.exe')){if(content.toString('ascii',0,2)!=='MZ'||content.readUInt16LE(content.readUInt32LE(0x3c)+4)!==0x8664)throw Error('Not PE x64 '+name)}
  if(name==='README.txt')content=Buffer.from(content.toString('utf8').replace(/[ \t]+$/gm,'').trimEnd()+'\n') // Vendor text only; binaries/license unchanged.
  if(name.endsWith('.exe')&&sha(content)!==manifest.binarySha256[name])throw Error('Pinned binary checksum mismatch '+name)
  prepared.push({name,content,sha256:sha(content)})
 }
 const destination=path.join(repo,manifest.binaryDirectory);fs.mkdirSync(destination,{recursive:true})
 // Preserve previously provisioned bits if replacing an owned runtime.
 for(const file of prepared){const target=path.join(destination,file.name);if(fs.existsSync(target)&&sha(fs.readFileSync(target))!==file.sha256)fs.copyFileSync(target,path.join(root,'previous-'+file.name));fs.writeFileSync(target,file.content)}
 const checks=manifest.binaries.map(name=>{const check=cp.spawnSync(path.join(destination,name),['-version'],{windowsHide:true,encoding:'utf8'});if(check.error||check.status!==0||!check.stdout.startsWith(name.slice(0,-4)+' version '+manifest.version))throw Error('Vendor runtime version mismatch '+name);return{name,version:check.stdout.split(/\r?\n/)[0],sha256:prepared.find(f=>f.name===name).sha256,compiler:check.stdout.split(/\r?\n/).find(line=>line.startsWith('built with ')),configuration:check.stdout.split(/\r?\n/).find(line=>line.startsWith('configuration: '))}})
 fs.writeFileSync(path.join(destination,'provenance.json'),JSON.stringify({...manifest,verifiedArchiveSha256:sha(bytes),checks},null,2)+'\n')
 fs.writeFileSync(path.join(root,'result.json'),JSON.stringify({pass:true,root,destination,checks},null,2));console.log(JSON.stringify({pass:true,root,destination,checks},null,2))
}
main().catch(error=>{console.error(error);process.exitCode=1})
