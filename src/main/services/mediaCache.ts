import { promises as fs } from 'fs'
import type { FileHandle } from 'fs/promises'
import { basename,dirname,resolve } from 'path'
import { app } from 'electron'
import { mediaOutputIdentity } from './ffmpeg'
import { getActiveProfileId } from './config'

export interface MediaCacheVersion {path:string;ino:bigint;dev:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint}
export interface MediaCacheReadVersion extends MediaCacheVersion {profileId?:string}
const versions=new Map<string,MediaCacheReadVersion>()
const key=(path:string)=>resolve(path).toLowerCase()
const matches=(a:MediaCacheVersion,b:Omit<MediaCacheVersion,'path'>)=>a.ino===b.ino&&a.dev===b.dev&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs
/** Validate the opened object and its current name; never delete a stale entry. */
export async function inspectMediaCache(path:string,expected?:MediaCacheVersion):Promise<MediaCacheVersion|null>{
 let handle:FileHandle|undefined
 try{
  handle=await fs.open(path,'r');const stat=await handle.stat({bigint:true}),named=await fs.lstat(path,{bigint:true}),owner=mediaOutputIdentity(path)
  if(!owner||!stat.isFile()||!named.isFile()||stat.ino===0n||stat.ino!==owner.ino||stat.dev!==owner.dev||!matches({...stat,path},named)||expected&&!matches(expected,stat))return null
  return{path,ino:stat.ino,dev:stat.dev,size:stat.size,mtimeNs:stat.mtimeNs,ctimeNs:stat.ctimeNs}
 }catch{return null}finally{await handle?.close()}
}
export function rememberMediaCache(version:MediaCacheVersion):void{versions.set(key(version.path),{...version,profileId:getActiveProfileId()});if(versions.size>256)versions.delete(versions.keys().next().value!)}
/** Capture once. Later validation must compare the same descriptor to this
 * immutable version, rather than accepting a newer cache-map entry.
 */
export async function captureMediaCacheRead(path:string,handle:FileHandle):Promise<MediaCacheReadVersion|null>{
 const managed=/^glatttube-(?:audioSwap|remux|remuxTranscode|mpegAudio)-[0-9a-f-]+\.mp4$/i.test(basename(path))&&key(dirname(path))===key(app.getPath('temp')),version=versions.get(key(path))
 if(!version&&managed||version?.profileId!==undefined&&version.profileId!==getActiveProfileId())return null
 const stat=await handle.stat({bigint:true});if(!stat.isFile()||version&&!matches(version,stat))return null
 return{path,ino:stat.ino,dev:stat.dev,size:stat.size,mtimeNs:stat.mtimeNs,ctimeNs:stat.ctimeNs,profileId:version?.profileId}
}
export async function verifyMediaCacheRead(handle:FileHandle,version:MediaCacheReadVersion):Promise<boolean>{
 if(version.profileId!==undefined&&version.profileId!==getActiveProfileId())return false
 const stat=await handle.stat({bigint:true});return stat.isFile()&&matches(version,stat)
}
