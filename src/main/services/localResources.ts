import { promises as fs } from 'fs'
import { resolve, relative, isAbsolute, extname } from 'path'
import { requireLocalPath, productionCsp } from './windowSecurity'
import { APP_ORIGIN } from '../../shared/mediaUrl'
import { captureMediaCacheRead,verifyMediaCacheRead } from './mediaCache'
import { currentActionGeneration,isSwitching } from './profileSession'
import { getActiveProfileId } from './config'
import { getCurrentDbFile, prepareCached } from '../db/connection'
import { isAmbiguousMpeg } from '../../shared/mpeg'

type ResourceRequest = Request & { initiatorOrigin?: string }
const mediaTypes:Record<string,string>={mp4:'video/mp4',m4v:'video/mp4',mkv:'video/x-matroska',avi:'video/x-msvideo',mov:'video/quicktime',webm:'video/webm',flv:'video/x-flv',wmv:'video/x-ms-wmv',ts:'video/mp2t',mpg:'video/mpeg',mpeg:'video/mpeg',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp',bmp:'image/bmp',mp3:'audio/mpeg',wav:'audio/wav',ogg:'audio/ogg',flac:'audio/flac',aac:'audio/aac',m4a:'audio/mp4',wma:'audio/x-ms-wma',opus:'audio/ogg'}
const bundleTypes:Record<string,string>={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff':'font/woff','.woff2':'font/woff2','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.jpg':'image/jpeg'}
const empty=(status:number,headers:Record<string,string>={})=>new Response(null,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}})
const inside=(root:string,file:string)=>{const rel=relative(root,file);return !!rel&&!rel.startsWith('..')&&!isAbsolute(rel)}
export const MEDIA_READ_BLOCK_BYTES=64*1024

/** Read-only handlers. No network forwarding, arbitrary script types or CSP bypass. */
export function createLocalResourceHandlers(bundleRoot:string,trustedOrigin:string=APP_ORIGIN){
 return {
  async app(request:ResourceRequest):Promise<Response>{
   if(!['GET','HEAD'].includes(request.method))return empty(405)
   try{
    const url=new URL(request.url)
    if(url.protocol!=='glatt-app:'||url.host!=='bundle'||url.username||url.password||/%2f|%5c|\\/i.test(url.pathname))return empty(404)
    if(request.initiatorOrigin&&request.initiatorOrigin!==APP_ORIGIN)return empty(403)
    const pathname=decodeURIComponent(url.pathname),file=resolve(bundleRoot,'.'+pathname),type=bundleTypes[extname(file)]
    if(!inside(resolve(bundleRoot),file)||!type||!(pathname==='/index.html'||pathname.startsWith('/assets/')))return empty(404)
    const [realRoot,realFile]=await Promise.all([fs.realpath(bundleRoot),fs.realpath(file)]);if(!inside(realRoot,realFile))return empty(404)
    const bytes=await fs.readFile(realFile)
    return new Response(request.method==='HEAD'?null:new Uint8Array(bytes),{headers:{'Content-Type':type,'Content-Length':String(bytes.length),'Content-Security-Policy':productionCsp+"; frame-ancestors 'none'",'X-Content-Type-Options':'nosniff','Cross-Origin-Opener-Policy':'same-origin'}})
   }catch{return empty(404)}
  },
  async media(request:ResourceRequest):Promise<Response>{
   if(request.initiatorOrigin!==trustedOrigin)return empty(403)
   if(!['GET','HEAD'].includes(request.method))return empty(405)
   if(request.signal.aborted||isSwitching())return empty(404)
   const generation=currentActionGeneration(),profile=getActiveProfileId(),stale=()=>request.signal.aborted||isSwitching()||generation!==currentActionGeneration()||profile!==getActiveProfileId()
   let handle:Awaited<ReturnType<typeof fs.open>>|undefined
   try{
    const url=new URL(request.url);if(url.protocol!=='glatt-media:'||url.host!=='local'||url.username||url.password||!/^\/[^/]+$/.test(url.pathname))return empty(404)
    const file=requireLocalPath(decodeURIComponent(url.pathname.slice(1)));let type=mediaTypes[extname(file).slice(1).toLowerCase()];if(!type)return empty(415)
    handle=await fs.open(file,'r');const version=await captureMediaCacheRead(file,handle)
    if(!version||stale()||!Number.isSafeInteger(Number(version.size)))return empty(404)
    if (isAmbiguousMpeg(file) && getCurrentDbFile() && prepareCached(`SELECT 1 FROM media m JOIN scan_file_state s ON s.media_id=m.id
      WHERE m.path=? COLLATE NOCASE AND m.type='sound' AND s.version=? AND s.identity GLOB ?`)
      .get(file, String(version.ctimeNs), `${version.dev}:${version.ino}:*`)) type = 'audio/mpeg'
    const size=Number(version.size),range=request.headers.get('range');let start=0,end=size-1,status=200
    if(range){
     const parts=/^bytes=(\d*)-(\d*)$/.exec(range)
     if(!parts||(!parts[1]&&!parts[2])||size===0)return empty(416,{'Content-Range':'bytes */'+size})
     start=parts[1]?Number(parts[1]):Math.max(0,size-Number(parts[2]));end=parts[1]?(parts[2]?Math.min(size-1,Number(parts[2])):size-1):size-1
     if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start)return empty(416,{'Content-Range':'bytes */'+size})
     status=206
    }
    const headers:Record<string,string>={'Content-Type':type,'Content-Length':String(Math.max(0,end-start+1)),'Accept-Ranges':'bytes','Access-Control-Allow-Origin':trustedOrigin,'Vary':'Origin','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"}
    if(status===206)headers['Content-Range']=`bytes ${start}-${end}/${size}`
    // Read before publishing success. This SAME descriptor is verified again
    // after the bytes exist; never discard and reread this checked prefix.
    const wanted=request.method==='HEAD'?0:Math.min(MEDIA_READ_BLOCK_BYTES,Math.max(0,end-start+1))
    let prefix:Buffer|undefined=wanted?Buffer.allocUnsafe(wanted):undefined,filled=0
    while(filled<wanted&&!stale()){
     const {bytesRead}=await handle.read(prefix!,filled,wanted-filled,start+filled)
     if(!bytesRead)break
     filled+=bytesRead
    }
    if(stale()||filled!==wanted||!await verifyMediaCacheRead(handle,version)||stale())return empty(404)
    if(request.method==='HEAD'||size===0)return new Response(null,{status,headers})
    const owned=handle;let position=start+filled,stopped=false,closing:Promise<void>|undefined,controller:ReadableStreamDefaultController<Uint8Array>
    const finish=()=>{if(!closing){stopped=true;request.signal.removeEventListener('abort',abort);closing=owned.close()}return closing}
    const abort=()=>{if(!stopped){controller.error(new Error('Media request aborted'));void finish().catch(()=>{})}}
    const stream=new ReadableStream<Uint8Array>({
     start(value){controller=value},
     async pull(value){
      if(stopped)return
      try{
       if(stale())throw new Error('Stale media request')
       if(prefix){value.enqueue(prefix);prefix=undefined}
       else{
        const block=Buffer.allocUnsafe(Math.min(MEDIA_READ_BLOCK_BYTES,end-position+1)),{bytesRead}=await owned.read(block,0,block.length,position)
        if(stopped)return
        if(stale()||!bytesRead)throw new Error('Media changed or request aborted during streaming')
        position+=bytesRead;value.enqueue(block.subarray(0,bytesRead))
       }
       if(position>end){value.close();await finish()}
      }catch(error){value.error(error);await finish().catch(()=>{})}
     },
     cancel:()=>finish()
    },{highWaterMark:0}) // No unchecked remainder read until the consumer asks.
    request.signal.addEventListener('abort',abort,{once:true})
    try{
     const response=new Response(stream,{status,headers});handle=undefined
     if(request.signal.aborted)abort()
     return response
    }catch(error){handle=undefined;await finish();throw error}
   }catch{return empty(404)}finally{await handle?.close()}
  }
 }
}
