import { expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync } from 'fs'
import { join } from 'path'
import { createHash } from 'crypto'
const { releasePreflight }=require('../../../scripts/release-preflight.cjs')
it('gates every release config on pinned media binaries and a matching source-built SQLite receipt',()=>{
 const root=mkdtempSync(join(process.cwd(),'.superpowers/release-preflight-test-'))
 const put=(file:string,value:string)=>{mkdirSync(join(root,file,'..'),{recursive:true});writeFileSync(join(root,file),value)}
 const sha=(value:string)=>createHash('sha256').update(value).digest('hex')
 put('package.json',JSON.stringify({devDependencies:{electron:'45.2.1'},dependencies:{'better-sqlite3':'13.0.3'}}))
 put('node_modules/electron/package.json',JSON.stringify({version:'45.2.1'}))
 put('node_modules/better-sqlite3/package.json',JSON.stringify({version:'13.0.3'}))
 put('resources/ffmpeg-runtime.json',JSON.stringify({binaryDirectory:'resources/bin/ffmpeg',binaries:['ffmpeg.exe','ffprobe.exe'],binarySha256:{'ffmpeg.exe':sha('ffmpeg'),'ffprobe.exe':sha('ffprobe')}}))
 put('resources/bin/ffmpeg/ffmpeg.exe','ffmpeg');put('resources/bin/ffmpeg/ffprobe.exe','ffprobe')
 for(const file of ['LICENSE','README.txt','provenance.json'])put('resources/bin/ffmpeg/'+file,'fixture')
 put('resources/native/media-runner.cs','source');put('resources/bin/media-runner.exe','compiled runner');put('resources/native/media-runner-build.json',JSON.stringify({sourceBuilt:true,sourceSha256:sha('source'),sha256:sha('compiled runner')}))
 expect(()=>releasePreflight(root)).toThrow(/runtime:sqlite/)
 put('node_modules/better-sqlite3/prebuilds/win32-x64.node','compiled')
 const receipt={pass:true,sourceBuilt:true,electron:'45.2.1',napi:10,sha256:sha('compiled')}
 put('node_modules/better-sqlite3/.glatttube-source-build.json',JSON.stringify(receipt))
 expect(()=>releasePreflight(root)).not.toThrow()
 put('resources/bin/ffmpeg/ffprobe.exe','changed');expect(()=>releasePreflight(root)).toThrow(/runtime:ffmpeg/)
 put('resources/bin/ffmpeg/ffprobe.exe','ffprobe');put('node_modules/better-sqlite3/prebuilds/win32-x64.node','vendor')
 expect(()=>releasePreflight(root)).toThrow(/runtime:sqlite/)
 put('node_modules/better-sqlite3/prebuilds/win32-x64.node','compiled')
 put('node_modules/better-sqlite3/.glatttube-source-build.json',JSON.stringify({...receipt,electron:'28.3.3'}));expect(()=>releasePreflight(root)).toThrow(/runtime:sqlite/)
 // The ordinary electron-builder config delegates to this same gate.
 mkdirSync(join(root,'scripts'));copyFileSync(join(process.cwd(),'scripts/build-inventory.cjs'),join(root,'scripts/build-inventory.cjs'))
 copyFileSync(join(process.cwd(),'scripts/release-preflight.cjs'),join(root,'scripts/release-preflight.cjs'))
 expect(()=>require(join(root,'scripts/build-inventory.cjs')).releaseConfig(join(root,'absent-output'),{})).toThrow(/runtime:sqlite/)
})
