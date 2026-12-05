import { afterEach, expect, it, vi } from 'vitest'
vi.hoisted(()=>vi.stubGlobal('localStorage',{getItem:()=>null,setItem:()=>{}}))
import { fileUrl, fileUrlBust } from './url'
import { cloudThumb } from './cloudThumb'
import { useMediaPrefs } from '../stores/mediaPrefs'
afterEach(()=>vi.unstubAllGlobals())
it('preserves Unicode, UNC, percent and filename delimiters in protocol URLs',()=>{
 for(const path of ['G:\\media\\Grüezi # %.mp4','\\\\192.0.2.1\\fixture\\clip.mp4'])expect(decodeURIComponent(new URL(fileUrl(path)).pathname.slice(1))).toBe(path)
 expect(fileUrlBust('G:/clip.mp4','a&b')).toContain('?v=a%26b')
})
it('uses anonymous CORS before loading images for origin-clean canvas thumbnails',async()=>{
 const loaded:{url:string;crossOrigin:string}[]=[]
 vi.stubGlobal('Image',class{crossOrigin='';onload?:()=>void;naturalWidth=20;naturalHeight=20;set src(url:string){loaded.push({url,crossOrigin:this.crossOrigin});queueMicrotask(()=>this.onload?.())}})
 vi.stubGlobal('document',{createElement:()=>({getContext:()=>({drawImage(){}}),toDataURL:()=> 'data:image/jpeg;base64,fixture'})})
 expect((await cloudThumb('G:/disposable-release-image.png','image')).thumb).toContain('data:image/jpeg')
 expect(loaded[0]).toMatchObject({crossOrigin:'anonymous',url:'glatt-media://local/G%3A%2Fdisposable-release-image.png'})
})
it('starts a new secure origin with audible default volume when storage has no value',()=>{
 expect(useMediaPrefs.getState().volume).toBe(1)
})
