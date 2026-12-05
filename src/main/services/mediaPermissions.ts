import { relative, isAbsolute, resolve } from 'path'
import { getMediaByPaths } from '../db/queries'
import { getActiveProfileId, getProfileSettings, loadConfig } from './config'
import { admitWriter,currentActionGeneration } from './profileSession'
import { mediaPath } from './ffmpegPolicy'
const exportGrants=new Map<string,{profile:string;generation:number;expires:number}>()
export function authorizeMediaInput(value:string):string{
 const file=mediaPath(value),profile=getActiveProfileId(),config=loadConfig()
 const roots=[...getProfileSettings(profile).folders,...(config.cloudFolders??[]),...(config.cloudFolder?[config.cloudFolder]:[])]
 if(!getMediaByPaths([file]).length&&!roots.some(root=>{try{mediaPath(root);const rel=relative(resolve(root),resolve(file));return rel!==''&&!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..\\')&&!rel.startsWith('../')}catch{return false}}))throw new Error('Medienpfad ist für dieses Profil nicht freigegeben.')
 return file
}
export function grantMediaExport(file:string):void{
 mediaPath(file);exportGrants.set(file,{profile:getActiveProfileId(),generation:currentActionGeneration(),expires:Date.now()+600000})
 if(exportGrants.size>128)exportGrants.delete(exportGrants.keys().next().value!)
}
export function consumeMediaExport(file:string):string{
 mediaPath(file);const grant=exportGrants.get(file);exportGrants.delete(file)
 if(!grant||grant.profile!==getActiveProfileId()||grant.generation!==currentActionGeneration()||grant.expires<Date.now())throw new Error('Ausgabe muss im aktuellen Profil ausdrücklich ausgewählt werden.')
 return file
}
export const captureMediaDialog=()=>admitWriter()
