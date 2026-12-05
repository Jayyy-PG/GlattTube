import { afterAll, expect, it,vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'fs'
import { join } from 'path'
import { createLocalResourceHandlers } from './localResources'
import { mediaResourceUrl } from '../../shared/mediaUrl'
vi.mock('./config',()=>({getActiveProfileId:()=> 'unit-profile'})) // Pure HTTP tests never access user configuration.
const root=mkdtempSync(join(process.cwd(),'.superpowers/local-resource-test-')),bundle=join(root,'bundle'),media=join(root,'Grüezi # %.mp4')
mkdirSync(bundle);mkdirSync(join(bundle,'assets'));writeFileSync(join(bundle,'index.html'),'<html>fixture</html>');writeFileSync(join(bundle,'assets','app.js'),'// fixture');writeFileSync(media,'0123456789')
const handlers=createLocalResourceHandlers(bundle,'glatt-app://bundle'),request=(url:string,method='GET',headers:Record<string,string>={},origin:string|undefined='glatt-app://bundle')=>Object.assign(new Request(url,{method,headers}),{initiatorOrigin:origin})
it('serves bounded range and suffix reads, HEAD and CORS only to the trusted app origin',async()=>{
 const url=mediaResourceUrl(media),response=await handlers.media(request(url,'GET',{Range:'bytes=2-5'}))
 expect(response.status).toBe(206);expect(response.headers.get('content-range')).toBe('bytes 2-5/10');expect(await response.text()).toBe('2345')
 expect(response.headers.get('access-control-allow-origin')).toBe('glatt-app://bundle');expect(response.headers.get('content-type')).toBe('video/mp4');expect(response.headers.get('x-content-type-options')).toBe('nosniff')
 const suffix=await handlers.media(request(url,'GET',{Range:'bytes=-3'}));expect(await suffix.text()).toBe('789')
 const head=await handlers.media(request(url,'HEAD'));expect(head.headers.get('content-length')).toBe('10');expect(await head.text()).toBe('')
 expect((await handlers.media(request(url,'GET',{Range:'bytes=50-60'}))).status).toBe(416)
 expect(readFileSync(media,'utf8')).toBe('0123456789')
})
it.each(['https://untrusted.invalid','file://',undefined])('refuses foreign/absent initiators even when referrer and Origin are forged: %s',async origin=>{
 const forged=Object.assign(request(mediaResourceUrl(media),'GET',{Origin:'glatt-app://bundle',Referer:'glatt-app://bundle/index.html'}),{initiatorOrigin:origin})
 expect((await handlers.media(forged)).status).toBe(403)
})
it('refuses write methods, HTML, raw path traversal and invalid range combinations',async()=>{
 for(const method of ['POST','PUT','DELETE'])expect((await handlers.media(request(mediaResourceUrl(media),method))).status).toBe(405)
 for(const path of [join(root,'secret.html'),join(root,'..','secret.mp4')])expect((await handlers.media(request(mediaResourceUrl(path)))).status).toBeGreaterThanOrEqual(400)
 expect((await handlers.media(request(mediaResourceUrl(media),'GET',{Range:'bytes=0-1,3-4'}))).status).toBe(416)
})
it('serves only fixed bundle host/assets with CSP, without exposing adjacent files or source maps',async()=>{
 const good=await handlers.app(request('glatt-app://bundle/index.html'));expect(good.status).toBe(200);expect(good.headers.get('content-security-policy')).toContain("script-src 'self'");expect(await good.text()).toContain('fixture')
 for(const url of ['glatt-app://other/index.html','glatt-app://bundle/%2e%2e%2fsecret.mp4','glatt-app://bundle/assets/app.js.map','glatt-app://bundle/C:%5Cprivate'])expect((await handlers.app(request(url))).status).toBeGreaterThanOrEqual(400)
})
afterAll(()=>{}) // Disposable evidence retained; no user files touched.
