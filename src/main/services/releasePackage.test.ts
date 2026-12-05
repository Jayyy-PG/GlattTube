import { expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, unlinkSync, rmdirSync } from 'fs'
import { join } from 'path'
const { productionFileSets }=require('../../../scripts/build-inventory.cjs')
const base=require('../../../package.json').build
it('ships only the retained media runtime resources, even with old resources on disk',()=>{
 expect(base.extraResources).toEqual([{
  from:'resources/bin',to:'bin',filter:[
   'ffmpeg/ffmpeg.exe','ffmpeg/ffprobe.exe','ffmpeg/LICENSE','ffmpeg/README.txt','ffmpeg/provenance.json','media-runner.exe'
  ]
 }])
})
it('includes only currently emitted assets while preserving stale files on disk',()=>{
 const root=mkdtempSync(join(process.cwd(),'.superpowers/release-package-test-'))
 for(const [dir,entry] of [['main','index.js'],['preload','index.js'],['renderer','index.html']]){
  const out=join(root,dir);mkdirSync(out);writeFileSync(join(out,entry),'fixture');writeFileSync(join(out,'stale.js'),'stale must not ship');writeFileSync(join(out,'build-inventory.json'),JSON.stringify([entry]))
 }
 const files=productionFileSets(root);expect(files).toHaveLength(3);expect(files.flatMap((set:{filter:string[]})=>set.filter)).toEqual(['index.js','index.js','index.html'])
 writeFileSync(join(root,'main/build-inventory.json'),JSON.stringify(['../escape.js']))
 expect(()=>productionFileSets(root)).toThrow()
})

it('rejects retired executables/plugins in the packaged resources or archive',()=>{
 const { assertRetiredResourcesAbsent }=require('../../../scripts/build-inventory.cjs')
 const resources=mkdtempSync(join(process.cwd(),'.superpowers/release-resource-test-'))
 mkdirSync(join(resources,'bin'))
 expect(()=>assertRetiredResourcesAbsent(resources,[])).not.toThrow()
 const executable=join(resources,'bin/yt-dlp.exe');writeFileSync(executable,'stale executable')
 expect(()=>assertRetiredResourcesAbsent(resources,[])).toThrow(/Retired/)
 unlinkSync(executable);mkdirSync(join(resources,'yt-dlp-plugins'))
 expect(()=>assertRetiredResourcesAbsent(resources,[])).toThrow(/Retired/)
 rmdirSync(join(resources,'yt-dlp-plugins'))
 expect(()=>assertRetiredResourcesAbsent(resources,['/resources/bin/yt-dlp.exe'])).toThrow(/Retired/)
 expect(()=>assertRetiredResourcesAbsent(resources,['/resources/yt-dlp-plugins/glatt/plugin.py'])).toThrow(/Retired/)
})
