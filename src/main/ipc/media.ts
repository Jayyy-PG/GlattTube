import { app, BrowserWindow } from 'electron'
import { promises as fs } from 'fs'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { buildTrimArgs,buildCompressArgs,calcVideoBitrate,probeAudioTracks,remuxAudio,remuxToMp4,remuxTranscodeToMp4,runFfmpeg,cleanupMediaOutput,mediaOutputIdentity,MediaExecutionError } from '../services/ffmpeg'
import { markMediaEdited } from '../db/queries'
import { prepareCached } from '../db/connection'
import { prepareMpegAudio } from '../services/ffmpeg'
import { isAmbiguousMpeg } from '../../shared/mpeg'
import { runProfileOperation,type ProfileOperation } from '../services/profileSession'
import { getActiveProfileId } from '../services/config'
import { authorizeMediaInput,consumeMediaExport } from '../services/mediaPermissions'
import { linkOwned,removeOwnedFile,type FileIdentity } from '../services/fileTransferIo'
import { handleBound } from './bound'
import { inspectMediaCache,rememberMediaCache,type MediaCacheVersion } from '../services/mediaCache'
type GetWin=()=>BrowserWindow|null
const active=new Map<string,Set<AbortController>>()
const cache=new Map<string,MediaCacheVersion>()
const producing=new Map<string,Promise<string|null>>()
function timeRange(start:number,end:number):void{if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start)throw new Error('Ungültiger Schnittbereich.')}
function audioSelection(audio?:number[]):void{if(audio!==undefined&&(!Array.isArray(audio)||audio.length>64||audio.some(n=>!Number.isSafeInteger(n)||n<0||n>63)))throw new Error('Ungültige Audiospuren.')}
export function registerMediaIpc(getWin:GetWin):void{
 const progress=(profile:string,pct:number)=>{const win=getWin();if(profile===getActiveProfileId()&&win&&!win.isDestroyed())win.webContents.send('media:progress',pct)}
 const operation=<T>(kind:'trim'|'export',work:(op:ProfileOperation,signal:AbortSignal)=>Promise<T>,cancellable=true):Promise<T>=>{
  const profile=getActiveProfileId(),abort=new AbortController();const set=active.get(profile)??new Set<AbortController>();active.set(profile,set);set.add(abort)
  return runProfileOperation(kind,profile,async op=>{const timer=setInterval(()=>{if(op.isStale())abort.abort()},50);try{return await work(op,abort.signal)}finally{clearInterval(timer)}},{cancellable,visible:false,onUserCancel:()=>abort.abort()}).finally(()=>{set.delete(abort);if(!set.size)active.delete(profile)})
 }
 for(const kind of ['trim','compress'] as const)handleBound('media:'+kind,async(_e,opts:{input:string;output:string;start:number;end:number;audio?:number[];targetMB:number;durationSecs:number})=>{
  try{return await operation('export',async(op,signal)=>{
   const input=authorizeMediaInput(opts.input),output=consumeMediaExport(opts.output);if(input.toLowerCase()===output.toLowerCase())throw new Error('Original darf nicht als Exportziel verwendet werden.');audioSelection(opts.audio)
   if(kind==='trim')timeRange(opts.start,opts.end);else if(!Number.isFinite(opts.targetMB)||opts.targetMB<=0||!Number.isFinite(opts.durationSecs)||opts.durationSecs<=0)throw new Error('Ungültige Exportgrösse/Dauer.')
   const duration=kind==='trim'?opts.end-opts.start:opts.durationSecs
   const args=kind==='trim'?buildTrimArgs(input,output,opts.start,opts.end,opts.audio??'all'):buildCompressArgs(input,output,calcVideoBitrate(opts.targetMB,duration,128*Math.max(1,opts.audio?.length??1)),128,opts.audio??'all')
   await runFfmpeg(args,duration,pct=>progress(op.profileId,pct),{signal,compress:kind==='compress'}).promise
   if(op.isStale())return{success:false,partial:true,error:'Profil gewechselt; geschlossene Ausgabe bleibt erhalten.'}
   return{success:true}
  })}catch(e){return{success:false,error:(e as Error).message,partial:(e instanceof MediaExecutionError&&e.result.closed===false)||!!(opts?.output&&mediaOutputIdentity(opts.output))}}
 })
 handleBound('media:cancel',()=>{for(const abort of active.get(getActiveProfileId())??[])abort.abort()})
 handleBound('media:audioTracks',(_e,input:string)=>operation('export',async(_op,signal)=>probeAudioTracks(authorizeMediaInput(input),signal)))
 for(const kind of ['audioSwap','remux','remuxTranscode','mpegAudio'] as const)handleBound('media:'+kind,async(_e,input:string,ordinal?:number)=>operation('export',async(op,signal)=>{
  if (kind === 'mpegAudio' && (!isAmbiguousMpeg(input) ||
      !prepareCached("SELECT 1 FROM media WHERE path = ? COLLATE NOCASE AND type = 'sound'").get(input))) return null
  authorizeMediaInput(input);const st=await fs.stat(input);if(op.isStale())return null
  const key=[op.profileId,input,st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs,kind,ordinal].join('\0'),hit=cache.get(key)
  const existing=producing.get(key);if(existing){const result=await existing;return op.isStale()||signal.aborted?null:result}
  const work=(async()=>{
  if(hit&&await inspectMediaCache(hit.path,hit)){return op.isStale()||signal.aborted?null:hit.path}
  if(op.isStale()||signal.aborted)return null
  if(hit)cache.delete(key) // no cleanup: its current name may belong to somebody else.
  const out=join(app.getPath('temp'),'glatttube-'+kind+'-'+randomUUID()+'.mp4')
  try{
   const ok=kind==='mpegAudio'?await prepareMpegAudio(input,out,signal):kind==='audioSwap'?await remuxAudio(input,out,ordinal!,signal):kind==='remux'?await remuxToMp4(input,out,signal):await remuxTranscodeToMp4(input,out,signal)
   if(!ok||op.isStale()){await cleanupMediaOutput(out);return null}
   const version=await inspectMediaCache(out);if(!version||op.isStale()||signal.aborted)return null
   rememberMediaCache(version);cache.set(key,version);if(cache.size>128)cache.delete(cache.keys().next().value!);return out
  }catch(error){await cleanupMediaOutput(out);throw error}
  })().finally(()=>producing.delete(key))
  producing.set(key,work);return work
 }))
 handleBound('media:trimOverwrite',async(_e,opts:{input:string;start:number;end:number})=>{
  try{return await operation('trim',async(op,signal)=>{
   const input=authorizeMediaInput(opts.input);timeRange(opts.start,opts.end)
   const handle=await fs.open(input,'r'),original=await handle.stat({bigint:true});await handle.close()
   const originalIdentity:FileIdentity={path:input,ino:original.ino,dev:original.dev},temporary=input+'.'+randomUUID()+'.gtttrim.tmp',backup=input+'.gtt-original-'+randomUUID()+'.bak'
   let published=false,retired=false,backedUp=false
   let generatedHandle:Awaited<ReturnType<typeof fs.open>>|undefined
   try{
    await runFfmpeg(buildTrimArgs(input,temporary,opts.start,opts.end,'all','mp4'),opts.end-opts.start,pct=>progress(op.profileId,pct),{signal}).promise
    const generated=mediaOutputIdentity(temporary);if(!generated)throw new Error('Ausgabeidentität fehlt; Original unverändert.')
    generatedHandle=await fs.open(temporary,'r+');const generatedStat=await generatedHandle.stat({bigint:true})
    if(generatedStat.ino!==generated.ino||generatedStat.dev!==generated.dev||generatedStat.size<1024n)throw new Error('Zuschnitt unvollständig oder ersetzt; Original unverändert.')
    op.assertWritable();if(signal.aborted)throw new Error('cancelled')
    // Preserve original bytes FIRST. Every namespace change is identity-bound
    // and exclusive; if any other process fills the original name, fail closed.
    await linkOwned(originalIdentity,backup)
    backedUp=true
    const backupIdentity={...originalIdentity,path:backup}
    if(await removeOwnedFile(originalIdentity,backupIdentity)!=='removed')throw new Error('Originalidentität geändert; Sicherung bleibt erhalten.')
    retired=true;await linkOwned(generated,input);published=true
    try{await generatedHandle.utimes(new Date(Number(original.atimeMs)),new Date(Number(original.mtimeMs)))}catch{/* owned-handle timestamps only */}
    const size=Number(generatedStat.size)
    try{op.assertWritable();markMediaEdited(input,size,opts.end-opts.start)}catch(error){return{success:true,partial:true,size,durationSecs:opts.end-opts.start,error:(error as Error).message,backup}}
    return{success:true,size,durationSecs:opts.end-opts.start,backup}
   }catch(error){return{success:published,partial:retired||published||backedUp||(error instanceof MediaExecutionError&&error.result.closed===false),error:(error as Error).message,backup:backedUp?backup:undefined}}
   finally{await generatedHandle?.close();await cleanupMediaOutput(temporary).catch(()=>{})}
  },false)}catch(error){return{success:false,error:(error as Error).message}}
 },reason=>({success:false,error:reason}))
}
