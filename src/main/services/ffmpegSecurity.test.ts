import { afterEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'events'
const state=vi.hoisted(()=>({launches:0,args:[] as string[][]}))
vi.mock('./mediaBinaries',()=>({resolveMediaBinary:()=> 'G:/managed/ffmpeg.exe'}))
vi.mock('child_process',()=>({spawn:(_bin:string,args:string[])=>{state.launches++;state.args.push(args);const child=Object.assign(new EventEmitter(),{stderr:new EventEmitter(),kill:vi.fn()});queueMicrotask(()=>child.emit('close',0));return child}}))
vi.mock('./mediaProcess',()=>({runMediaProcess:async(_bin:string,args:string[])=>{state.launches++;state.args.push(args);return{code:0,stderr:'',closed:true,cancelled:false}}}))
import { buildTrimArgs, runFfmpeg, probeAudioTracks, remuxAudio, remuxToMp4, remuxTranscodeToMp4, probeDuration, generateThumb } from './ffmpeg'
afterEach(()=>{state.launches=0;state.args=[]})
it.each(['sftp://127.0.0.1:1/out.mp4','https://127.0.0.1:1/out.mp4','file:///G:/out.mp4','G:out.mp4','\\\\?\\G:\\out.mp4','G:%2fout.mp4'])('rejects the exact production trim output before any child/network activity: %s',async output=>{
 await expect(runFfmpeg(buildTrimArgs('G:/fixture/in.mp4',output,0,1),1,()=>{}).promise).rejects.toThrow()
 await expect(remuxAudio('G:/fixture/in.mp4',output,0)).rejects.toThrow()
 await expect(remuxToMp4('G:/fixture/in.mp4',output)).rejects.toThrow()
 await expect(remuxTranscodeToMp4('G:/fixture/in.mp4',output)).rejects.toThrow()
 await expect(generateThumb('G:/fixture/in.mp4',output,0)).rejects.toThrow()
 expect(state.launches).toBe(0)
})
it.each(['sftp://127.0.0.1:1/in.mp4','G:relative.mp4','G:%2fclip.mp4'])('rejects every decoder entrypoint before launch: %s',async input=>{
 await expect(probeAudioTracks(input)).rejects.toThrow()
 await expect(remuxAudio(input,'G:/out.mp4',0)).rejects.toThrow()
 await expect(remuxToMp4(input,'G:/out.mp4')).rejects.toThrow()
 await expect(remuxTranscodeToMp4(input,'G:/out.mp4')).rejects.toThrow()
 await expect(probeDuration(input)).rejects.toThrow()
 await expect(generateThumb(input,'G:/out.jpg',0)).rejects.toThrow()
 expect(state.launches).toBe(0)
})
