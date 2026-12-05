import { extname } from 'path'
import { requireLocalPath } from './windowSecurity'

export function mediaPath(value: unknown): string {
 const file=requireLocalPath(value)
 if (/[<>"|?*]/.test(file)||file.split(/[\\/]/).some(p=>/^(?:conin\$|conout\$|clock\$)(?:\.|$)/i.test(p))) throw new Error('Ungültige oder Geräte-Medienpfade sind nicht erlaubt.')
 return file
}
const values=new Set(['-ss','-t','-map','-frames:v','-analyzeduration','-probesize','-vf','-q:v','-c','-c:v','-b:v','-c:a','-b:a','-movflags','-preset','-crf','-avoid_negative_ts','-f'])
export const LOCAL_DEMUXERS='mov,matroska,webm,mpeg,mpegvideo,mpegts,avi,flv,asf,aac,mp3,wav,aiff,ogg,flac,image2pipe,png_pipe,jpeg_pipe,gif,bmp_pipe,webp_pipe'
const imageSuffixes=new Set(['.jpg','.jpeg','.png','.gif','.bmp','.webp'])
const formats:Record<string,string>={'.mp4':'mp4','.m4v':'mp4','.mov':'mov','.mkv':'matroska','.webm':'webm','.jpg':'image2','.jpeg':'image2','.png':'image2','.mp3':'mp3','.wav':'wav','.flac':'flac','.ogg':'ogg','.opus':'opus','.m4a':'ipod','.aac':'adts','.ts':'mpegts','.mpg':'mpeg','.mpeg':'mpeg'}
/** Only our finite command vocabulary; every input and the single output is explicit. */
export function secureMediaArgs(args: string[]): {args:string[];output?:string} {
 const secured:string[]=[];let output:string|undefined,format:string|undefined,inputs=0
 for(let i=0;i<args.length;i++){
  const arg=args[i]
  if(typeof arg!=='string'||/[\x00\r\n]/.test(arg))throw new Error('Ungültiges FFmpeg-Argument.')
  if(arg==='-i'){const input=mediaPath(args[++i]),image=imageSuffixes.has(extname(input).toLowerCase());if(image)secured.push('-f','image2','-pattern_type','none');secured.push('-format_whitelist',image?'image2,'+LOCAL_DEMUXERS:LOCAL_DEMUXERS,'-protocol_whitelist','file,crypto,data','-i','file:'+input);inputs++;continue}
  if(values.has(arg)){const value=args[++i];if(typeof value!=='string'||value.startsWith('-')&&arg!=='-vf'||/[\x00\r\n]/.test(value))throw new Error('Ungültige FFmpeg-Option.');if(arg==='-f'){if(!new Set(Object.values(formats)).has(value))throw new Error('Nicht unterstütztes Ausgabeformat.');format=value}secured.push(arg,value);continue}
  if(['-hide_banner','-an','-y','-n'].includes(arg)){if(arg!=='-y'&&arg!=='-n')secured.push(arg);continue}
  if(arg.startsWith('-')||output||i!==args.length-1)throw new Error('Nicht unterstützte FFmpeg-Ausgabe/Option.')
  output=mediaPath(arg)
 }
 if(!inputs)throw new Error('Lokale FFmpeg-Eingabe fehlt.')
 if(output){const suffix=extname(output).toLowerCase(),container=format??formats[suffix];if(!container||container==='image2'&&!['.jpg','.jpeg','.png'].includes(suffix))throw new Error('Nicht unterstützte Dateiendung.');secured.push('-f',container);if(container==='image2')secured.push('-update','1','-frames:v','1');secured.push('-protocol_whitelist','file','-y','file:'+output)}
 return{args:secured,output}
}
