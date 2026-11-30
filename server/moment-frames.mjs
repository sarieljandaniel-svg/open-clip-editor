// Contact sheets for the AI judge: three small frames per candidate moment (setup, peak, end) side by side in one JPEG,
// so a model that can see judges what happens on screen, not only what is said. Long streams use their light 360p
// copy here, which is plenty for judging and quick to seek.
import fs from 'node:fs';import path from 'node:path';import {run} from './process.mjs';

export const FRAME_HEIGHT=240;

/** Source seconds of the three frames: early in the setup, the peak, and near the end (never before the peak). */
export function frameTimes(c){
 const len=c.end-c.start,peak=c.start+(Number.isFinite(c.peakAt)?c.peakAt:len*.6);
 return [c.start+Math.min(2,len*.1),peak,Math.max(peak,c.end-1)].map(t=>+Math.max(0,t).toFixed(2));
}

/**
 * One base64 JPEG per candidate, in order; null where FFmpeg could not read a frame (that candidate is judged on its
 * words alone). Files are written to work/<job>/vision and removed right away.
 */
export async function momentSheets(source,folder,candidates,{signal,runCmd=run}={}){
 const dir=path.join(folder,'vision');fs.mkdirSync(dir,{recursive:true});const out=[];
 for(const [k,c] of candidates.entries()){
  const file=path.join(dir,`${k}.jpg`),times=frameTimes(c),args=['-v','error','-y'];
  for(const t of times)args.push('-ss',String(t),'-i',source);
  const scaled=times.map((_,i)=>`[${i}:v]scale=-2:${FRAME_HEIGHT},setsar=1[f${i}]`).join(';');
  args.push('-filter_complex',`${scaled};${times.map((_,i)=>`[f${i}]`).join('')}hstack=inputs=${times.length}[sheet]`,'-map','[sheet]','-frames:v','1','-q:v','5',file);
  try{await runCmd('ffmpeg',args,{signal,timeout:60000});out.push(fs.readFileSync(file).toString('base64'));}
  catch(error){if(signal?.aborted)throw error;out.push(null);}
  finally{fs.rmSync(file,{force:true});}
 }
 return out;
}
