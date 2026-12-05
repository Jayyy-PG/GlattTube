import { afterEach, expect, it, vi } from 'vitest'
const fixture = vi.hoisted(() => ({ spawn: vi.fn(), media:vi.fn() }))
vi.mock('child_process', () => ({ spawn: fixture.spawn }))
vi.mock('./mediaProcess',()=>({runMediaProcess:fixture.media}))
vi.mock('fs', () => ({ existsSync: () => true }))
vi.mock('./mediaBinaries', () => ({ resolveMediaBinary: () => 'G:/disposable/ffmpeg.exe' }))
import { runFfmpeg, probeAudioTracks, remuxAudio } from './ffmpeg'
afterEach(() => { vi.clearAllMocks() })
it('keeps FFmpeg export/probe/remux console processes hidden on Windows', async () => {
  fixture.media.mockResolvedValue({code:0,closed:true,cancelled:false,stderr:'',stdout:''})
  await runFfmpeg(['-i','G:/disposable/test.mp4','G:/disposable/export.mp4'], 1, () => {}).promise
  await probeAudioTracks('G:/disposable/test.mp4')
  await remuxAudio('G:/disposable/test.mp4', 'G:/disposable/out.mp4', 0)
  expect(fixture.media).toHaveBeenCalledTimes(3);expect(fixture.spawn).not.toHaveBeenCalled()
  for (const call of fixture.media.mock.calls) expect(call[2]).toBeGreaterThan(0)
})
it('limits every FFmpeg input to local protocols, including secondary inputs', async()=>{
  fixture.media.mockResolvedValue({code:0,closed:true,cancelled:false,stderr:''})
  await runFfmpeg(['-i','G:/fixture/a.mp4','-i','G:/fixture/b.mp4','-f','mp4','G:/fixture/out.mp4'],1,()=>{}).promise
  const args=fixture.media.mock.calls[0][1] as string[]
  expect(args.filter(arg=>arg==='-protocol_whitelist')).toHaveLength(3)
  for(let i=0;i<args.length;i++)if(args[i]==='-i')expect(args.slice(i-2,i)).toEqual(['-protocol_whitelist','file,crypto,data'])
})
