import { afterAll, expect, it } from 'vitest'
import { createServer } from 'http'
import { spawnSync } from 'child_process'
import { mkdtempSync, readFileSync, writeFileSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { buildTrimArgs, generateThumb, probeAudioTracks, probeDuration, remuxAudio, resolveFfmpegPath, resolveFfprobePath, runFfmpeg } from './ffmpeg'
import { runMediaProcess, stopMediaProcesses } from './mediaProcess'
import { createLocalResourceHandlers } from './localResources'
import { APP_ORIGIN, mediaResourceUrl } from '../../shared/mediaUrl'

const root=mkdtempSync(join(tmpdir(),'gt-release-media-')),ffmpeg=resolveFfmpegPath()!,probe=resolveFfprobePath()!
const fixture=(name:string,extra:string[])=>{const file=join(root,name),r=spawnSync(ffmpeg,['-hide_banner','-loglevel','error','-y','-f','lavfi','-i','testsrc2=size=160x100:rate=25','-f','lavfi','-i','sine=frequency=400:sample_rate=48000','-t','1.2','-threads','1',...extra,file],{windowsHide:true,encoding:'utf8'});expect(r.status,r.stderr).toBe(0);return file}
const metadata=(file:string)=>{const r=spawnSync(probe,['-v','error','-show_entries','format=duration:stream=codec_type,codec_name','-of','json',file],{windowsHide:true,encoding:'utf8'});expect(r.status,r.stderr).toBe(0);return JSON.parse(r.stdout)}
let video:string
afterAll(async()=>{await stopMediaProcesses()}) // Own disposable evidence retained.

it('refuses network demuxing in the local FFmpeg worker before any request reaches loopback',async()=>{
 let requests=0
 const server=createServer((_req,res)=>{requests++;res.end('must not be reached')})
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
 try{
  const url='http://127.0.0.1:'+(server.address() as {port:number}).port+'/source.mp4'
  await expect(probeDuration(url)).rejects.toThrow();expect(requests).toBe(0)
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()))}
})

it('loads matching maintained FFmpeg and FFprobe, and processes every supported video container',async()=>{
 const codecs:Record<string,string[]>={mp4:['libx264','aac'],mkv:['libx264','aac'],avi:['mpeg4','libmp3lame'],mov:['libx264','aac'],webm:['libvpx-vp9','libopus'],m4v:['libx264','aac'],flv:['flv','libmp3lame'],wmv:['wmv2','wmav2'],ts:['libx264','aac'],mpg:['mpeg2video','mp2'],mpeg:['mpeg2video','mp2']}
 for(const [ext,[v,a]] of Object.entries(codecs)){
  const file=fixture('video.'+ext,['-c:v',v,'-c:a',a]);if(ext==='mp4')video=file
  const meta=metadata(file);expect(meta.streams.map((s:{codec_type:string})=>s.codec_type)).toEqual(expect.arrayContaining(['video','audio']))
  expect(Number(meta.format.duration)).toBeGreaterThan(0)
  expect(await probeDuration(file)).toBeGreaterThan(0)
  let thumbnail=await generateThumb(file,join(root,ext+'.jpg'),0)
  if(!thumbnail.ok)thumbnail=await generateThumb(file,join(root,ext+'.jpg'),0,true)
  expect(thumbnail.ok,ext+' thumbnail including production seek fallback').toBe(true)
  // Real container bytes through the SAME read-only production protocol used
  // by cards and player. This does not pretend to emulate Chromium decoding.
  const bytes=readFileSync(file),start=Math.floor(bytes.length/2)
  const request=Object.assign(new Request(mediaResourceUrl(file)+'?v=fixture',{headers:{Range:`bytes=${start}-${Math.min(start+1023,bytes.length-1)}`}}),{initiatorOrigin:APP_ORIGIN})
  const response=await createLocalResourceHandlers(root).media(request)
  expect(response.status,ext+' midpoint range').toBe(206)
  expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes.subarray(start,Math.min(start+1024,bytes.length)))
  expect(readFileSync(file)).toEqual(bytes)
 }
},30000)
it('preserves image thumbnails, audio tracks, remux and trim/export quality paths',async()=>{
 const image=join(root,'image.png'),r=spawnSync(ffmpeg,['-hide_banner','-loglevel','error','-y','-f','lavfi','-i','color=c=red:size=80x60','-frames:v','1','-threads','1',image],{windowsHide:true});expect(r.status).toBe(0)
 expect((await generateThumb(image,join(root,'image.jpg'),0)).ok).toBe(true)
 expect(await probeAudioTracks(video)).toHaveLength(1)
 const remuxed=join(root,'audio.mp4');expect(await remuxAudio(video,remuxed,0)).toBe(true);expect(metadata(remuxed).streams.some((s:{codec_type:string})=>s.codec_type==='audio')).toBe(true)
 const out=join(root,'trim.mp4');await runFfmpeg(buildTrimArgs(video,out,0,0.6,'all'),0.6,()=>{}).promise;expect(statSync(out).size).toBeGreaterThan(0);expect(Number(metadata(out).format.duration)).toBeGreaterThan(0)
})
it.each(['mp3','wav','ogg','flac','aac','m4a','wma','opus'])('probes standalone %s audio without changing the source',async ext=>{
 const codec:Record<string,string>={mp3:'libmp3lame',wav:'pcm_s16le',ogg:'libvorbis',flac:'flac',aac:'aac',m4a:'aac',wma:'wmav2',opus:'libopus'}
 const file=join(root,'audio.'+ext),result=spawnSync(ffmpeg,['-hide_banner','-loglevel','error','-y','-i',video,'-vn','-c:a',codec[ext],file],{windowsHide:true,encoding:'utf8'});expect(result.status,result.stderr).toBe(0)
 const before=readFileSync(file);expect(metadata(file).streams.every((stream:{codec_type:string})=>stream.codec_type==='audio')).toBe(true);expect(await probeAudioTracks(file)).toHaveLength(1);expect(await probeDuration(file)).toBeGreaterThan(0);expect(readFileSync(file)).toEqual(before)
})
it('reports invalid media/process failure and waits for timeout/cancellation close without touching sources',async()=>{
 const invalid=join(root,'invalid.mp4');writeFileSync(invalid,'disposable invalid media');const before=readFileSync(invalid)
 expect((await generateThumb(invalid,join(root,'invalid.jpg'),0)).ok).toBe(false)
 expect((await runMediaProcess(ffmpeg,['-definitely-invalid-release-option'],2000)).code).not.toBe(0)
 const args=['-hide_banner','-loglevel','error','-re','-f','lavfi','-i','testsrc2=size=80x60:rate=1','-f','null','-']
 const timed=await runMediaProcess(ffmpeg,args,150);expect(timed.closed).toBe(true);expect(timed.code).not.toBe(0)
 const abort=new AbortController(),pending=runMediaProcess(ffmpeg,args,3000,abort.signal);setTimeout(()=>abort.abort(),100);const stopped=await pending;expect(stopped.closed).toBe(true);expect(stopped.cancelled).toBe(true)
 expect(readFileSync(invalid)).toEqual(before)
})
