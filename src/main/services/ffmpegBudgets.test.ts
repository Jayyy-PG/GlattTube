import { afterEach,expect,it,vi } from 'vitest'
const state=vi.hoisted(()=>({run:vi.fn()}))
vi.mock('./mediaProcess',()=>({runMediaProcess:state.run}))
vi.mock('./mediaBinaries',()=>({resolveMediaBinary:()=> 'G:/managed/ffmpeg.exe'}))
import { probeAudioTracks,probeDuration,remuxAudio,remuxToMp4,remuxTranscodeToMp4,runFfmpeg,buildTrimArgs,buildCompressArgs } from './ffmpeg'
afterEach(()=>state.run.mockReset())
const input='G:/fixture/input.mp4',output='G:/fixture/output.mp4',done={code:0,closed:true,cancelled:false,stderr:'',dispatchMs:0,elapsedMs:0}
it('gives both read-only probes an eight-second budget and the original cancellation signal',async()=>{
 state.run.mockResolvedValue(done);const abort=new AbortController();await probeAudioTracks(input,abort.signal);await probeDuration(input,abort.signal)
 for(const call of state.run.mock.calls){expect(call[2]).toBe(8000);expect(call[3]).toBe(abort.signal)}
})
it('gives both stream-copy remuxes 45 seconds and transcode three minutes',async()=>{
 state.run.mockResolvedValue(done);await remuxAudio(input,output,0);await remuxToMp4(input,output);await remuxTranscodeToMp4(input,output)
 expect(state.run.mock.calls.map(c=>c[2])).toEqual([45000,45000,180000])
})
it('bounds duration-scaled trim and compression deadlines and passes an owned output reservation',async()=>{
 state.run.mockResolvedValue(done);await runFfmpeg(buildTrimArgs(input,output,0,100000),100000,()=>{}).promise;await runFfmpeg(buildCompressArgs(input,output,1000,128),100000,()=>{},{compress:true}).promise
 expect(state.run.mock.calls.map(c=>c[2])).toEqual([600000,3600000]);for(const call of state.run.mock.calls)expect(call[4].output).toBe(output)
})
it('never reports completion after an unconfirmed native close',async()=>{
 state.run.mockResolvedValue({...done,closed:false,code:null});const progress=vi.fn()
 await expect(runFfmpeg(buildTrimArgs(input,output,0,1),1,progress).promise).rejects.toThrow(/ungewiss/);expect(progress).not.toHaveBeenCalledWith(100)
})
