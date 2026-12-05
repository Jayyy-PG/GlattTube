import { afterAll,expect,it } from 'vitest'
import { spawnSync } from 'child_process'
import { copyFileSync,existsSync,mkdtempSync,mkdirSync,readFileSync,writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { buildTrimArgs,generateThumb,probeDuration,resolveFfmpegPath,runFfmpeg } from './ffmpeg'
import { stopMediaProcesses } from './mediaProcess'
const root=mkdtempSync(join(tmpdir(),'gt-literal-media-')),source=join(root,'source.mp4'),image=join(root,'source.png')
for(const [file,extra] of [[source,['-t','1','-c:v','libx264']],[image,['-frames:v','1']]] as [string,string[]][]){const r=spawnSync(resolveFfmpegPath()!,['-v','error','-f','lavfi','-i','color=c=red:size=96x64:rate=5','-threads','1',...extra,file],{windowsHide:true,timeout:10000});expect(r.status).toBe(0)}
afterAll(async()=>stopMediaProcesses())
it.each(['100% ready','clip%20literal','Grüße %d [x] & +','frame%03d'])('processes literal MP4 input/output and image names: %s',async name=>{
 const input=join(root,name+'.mp4'),out=join(root,name+'-export.mp4'),png=join(root,name+'.png'),jpg=join(root,name+'.jpg')
 copyFileSync(source,input);copyFileSync(image,png);const before=readFileSync(input)
 expect(await probeDuration(input)).toBeGreaterThan(0);await runFfmpeg(buildTrimArgs(input,out,0,.5),.5,()=>{}).promise
 expect(await probeDuration(out)).toBeGreaterThan(0);expect((await generateThumb(png,jpg,0)).ok).toBe(true)
 expect(readFileSync(jpg).subarray(0,2)).toEqual(Buffer.from([255,216]));expect(readFileSync(input)).toEqual(before)
})
it('writes pattern-like image names literally and never touches their expanded siblings',async()=>{
 for(const [name,sibling] of [['literal%d.jpg','literal1.jpg'],['literal%03d.jpg','literal001.jpg'],['literal%%.jpg','literal%.jpg']]){
  const out=join(root,name),foreign=join(root,sibling);writeFileSync(foreign,'FOREIGN')
  expect((await generateThumb(source,out,0)).ok).toBe(true);expect(existsSync(out)).toBe(true);expect(readFileSync(foreign,'utf8')).toBe('FOREIGN')
 }
})
it('never URI-decodes percent-looking directory separators, traversal or stream syntax',async()=>{
 const folder=join(root,'%2e%2e');mkdirSync(folder);const input=join(folder,'clip%3a%2f.mp4'),out=join(folder,'%2fout.mp4');copyFileSync(source,input)
 expect(await probeDuration(input)).toBeGreaterThan(0);await runFfmpeg(buildTrimArgs(input,out,0,.5),.5,()=>{}).promise
 expect(existsSync(out)).toBe(true);expect(await probeDuration(out)).toBeGreaterThan(0)
})
it('fails closed instead of auto-expanding an unsupported image2 input suffix',async()=>{
 const literal=join(root,'unsupported%03d.tiff'),sibling=join(root,'unsupported001.tiff'),out=join(root,'unsupported.jpg')
 for(const [file,color] of [[literal,'red'],[sibling,'blue']]){const made=spawnSync(resolveFfmpegPath()!,['-v','error','-f','lavfi','-i','color=c='+color+':size=96x64','-frames:v','1','-threads','1','-update','1',file],{windowsHide:true,timeout:10000});expect(made.status).toBe(0)}
 const result=await generateThumb(literal,out,0)
 if(result.ok){const pixel=spawnSync(resolveFfmpegPath()!,['-v','error','-i',out,'-vf','scale=1:1','-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','-'],{windowsHide:true,timeout:10000});writeFileSync(join(root,'unsupported-expansion.json'),JSON.stringify({pixel:[...pixel.stdout],blueSiblingRead:pixel.stdout[2]>pixel.stdout[0]}))}
 expect(result.ok).toBe(false)
})
