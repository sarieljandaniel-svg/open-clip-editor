// Learn what the owner's channel rewards. Each uploaded clip keeps its traits (category and the picker's signals:
// laughs, hype words, "clip that", loud reaction, on-screen action, chat spike, viewers' clips, AI pick).
// View counts come from the YouTube Data API (videos.list statistics, read-only scope the channel already granted).
// Watch time (average % of each video watched) comes from the YouTube Analytics API when the channel granted it. For Shorts
// it says more than views: it is what decides whether YouTube keeps showing a Short, and a moment that holds viewers holds them
// whatever the channel's size.
// Each trait's lesson is how much better or worse its Shorts did than the channel's typical Short, shrunk toward zero
// when there are few uploads, so a handful of lucky videos cannot steer the picker.
import fs from 'node:fs';import path from 'node:path';import {writeJsonAtomic} from './atomic.mjs';

export const TRAITS={laugh:/\blaugh/,hype:/hype word/,clipCue:/"clip that"/,loud:/loud reaction/,action:/busy on-screen action/,chat:/chat went wild/,crowd:/Viewers clipped this/};
export const TRAIT_LABELS={laugh:'laughing moments',hype:'hype moments',clipCue:'"clip that" moments',loud:'loud reactions',action:'on-screen action',chat:'chat spikes',crowd:'moments viewers clipped','category:funny':'funny moments','category:highlight':'highlights','category:clippable':'talking moments'};
/** A clip's traits from its category and the reasons the picker wrote. */
export function clipTraits(clip){if(!clip)return [];const text=(clip.reasons||[]).join(' · '),out=Object.entries(TRAITS).filter(([,re])=>re.test(text)).map(([k])=>k);if(clip.category)out.push(`category:${clip.category}`);return out;}

/** Minimum age before a Short's views count (Shorts get most of their views in the first days). */
export const MIN_AGE_DAYS=3,SHRINK=4;
/** Bonus points per unit of lift. Views: +0.3 (twice the views) ≈ +2.4 points. Watch time: +0.1 (watched about 26% longer) ≈ +2 points. */
export const VIEW_WEIGHT=8,KEEP_WEIGHT=20;
const median=list=>{const sorted=[...list].sort((a,b)=>a-b),mid=sorted.length>>1;return sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;};
/**
 * Lessons from logged uploads with statistics: {traits:{[trait]:{n, lift}}, videos, median}. `lift` is the shrunk mean of
 * log10(views+1) minus the channel median, in orders of magnitude (+0.3 ≈ twice the views).
 */
export function channelLessons(entries,{now=Date.now()}={}){
 const usable=entries.filter(e=>e.stats&&Number.isFinite(e.stats.views)&&Array.isArray(e.traits)&&e.privacy!=='private'&&now-Date.parse(e.uploadedAt||0)>=MIN_AGE_DAYS*864e5);
 if(usable.length<4)return {videos:usable.length,median:null,traits:{}};
 const score=e=>Math.log10(1+e.stats.views),viewMedian=median(usable.map(score)),traits={};
 for(const e of usable)for(const t of new Set(e.traits)){const r=traits[t]||={n:0,sum:0};r.n++;r.sum+=score(e)-viewMedian;}
 for(const [t,r] of Object.entries(traits))traits[t]={n:r.n,lift:+(r.sum/(r.n+SHRINK)).toFixed(3)};
 // Watch time, in the same shrunk log units: log10 of the average % watched, against the channel's median.
 const timed=usable.filter(e=>Number.isFinite(e.retention?.percent)&&e.retention.percent>0),keep=e=>Math.log10(e.retention.percent);
 let keepMedian=null;if(timed.length>=4){keepMedian=median(timed.map(keep));const sums={};
  for(const e of timed)for(const t of new Set(e.traits)){const r=sums[t]||={n:0,sum:0};r.n++;r.sum+=keep(e)-keepMedian;}
  for(const [t,r] of Object.entries(sums))if(traits[t])Object.assign(traits[t],{kn:r.n,keep:+(r.sum/(r.n+SHRINK)).toFixed(3)});}
 return {videos:usable.length,median:+viewMedian.toFixed(3),timedVideos:timed.length,watchedMedian:keepMedian===null?null:+(10**keepMedian).toFixed(1),traits};
}
/** Picker bonus for a candidate's traits: about ±6 points at most, and the strongest reason to show. */
export function lessonBonus(lessons,traits){if(!lessons?.traits)return {bonus:0,note:null};let bonus=0,best=null;
 const consider=(t,kind,lift)=>{const pct=Math.round((10**lift-1)*100);if(!best||Math.abs(pct)>Math.abs(best.pct))best={t,kind,pct};};
 for(const t of traits){const l=lessons.traits[t];if(!l)continue;
  if(l.n>=2){bonus+=VIEW_WEIGHT*l.lift;consider(t,'views',l.lift);}
  if(l.kn>=2&&Number.isFinite(l.keep)){bonus+=KEEP_WEIGHT*l.keep;consider(t,'watch',l.keep);}}
 bonus=Math.max(-6,Math.min(6,bonus));const label=best&&(TRAIT_LABELS[best.t]||best.t);
 const note=!best||Math.abs(best.pct)<15?null:best.kind==='views'?`Your channel: ${label} get ${best.pct>0?`${best.pct}% more`:`${-best.pct}% fewer`} views`:`Your channel: ${label} are watched ${best.pct>0?`${best.pct}% longer`:`${-best.pct}% shorter`}`;
 return {bonus,note};}

export const lessonsFile=root=>path.join(root,'posting','lessons.json');
export function loadLessons(root){try{return JSON.parse(fs.readFileSync(lessonsFile(root),'utf8'));}catch{return null;}}
/**
 * Fetch view counts for logged uploads (50 per request, 1 quota unit each) and save the lessons.
 * Uploads logged before traits were stored get them from their project when it still exists.
 */
export async function refreshLessons({youtube,log,store,root,now=Date.now()}){
 const list=log.list();let changed=0;
 for(const e of list)if(!Array.isArray(e.traits)&&e.source?.jobId&&e.source.clipId){try{const clip=store.get(e.source.jobId).clips?.find(c=>c.id===e.source.clipId);if(clip){log.record({videoId:e.videoId,traits:clipTraits(clip)});changed++;}}catch{/* project deleted */}}
 const ids=log.list().map(e=>e.videoId).filter(id=>/^[A-Za-z0-9_-]{11}$/.test(id||''));
 for(let i=0;i<ids.length;i+=50){const stats=await youtube.videoStats(ids.slice(i,i+50));for(const [videoId,s] of Object.entries(stats)){log.record({videoId,stats:{...s,at:new Date(now).toISOString()}});changed++;}}
 const watch=await refreshWatchTime({youtube,log,ids,now});changed+=watch.changed||0;
 const lessons={...channelLessons(log.list(),{now}),watchTime:watch.status,...(watch.error?{watchTimeError:watch.error}:{}),updatedAt:new Date(now).toISOString()};writeJsonAtomic(lessonsFile(root),lessons);return {...lessons,changed};
}

/**
 * Average % watched for logged uploads (YouTube Analytics, 50 videos a request). Status: 'ok', 'reconnect' (the sign-in
 * predates the analytics permission), 'off' (client cannot read analytics) or 'error'. Analytics lag 2-3 days, which the
 * 3-day minimum age already covers.
 */
export async function refreshWatchTime({youtube,log,ids,now=Date.now()}){
 if(typeof youtube.videoRetention!=='function')return {status:'off'};
 if(typeof youtube.hasScope==='function'&&!youtube.hasScope('yt-analytics.readonly'))return {status:'reconnect'};
 const day=t=>new Date(t).toISOString().slice(0,10),byId=new Map(log.list().map(e=>[e.videoId,e]));
 const first=Math.min(...ids.map(id=>Date.parse(byId.get(id)?.uploadedAt||'')).filter(Number.isFinite),now);
 let changed=0;
 try{for(let i=0;i<ids.length;i+=50){const got=await youtube.videoRetention(ids.slice(i,i+50),{startDate:day(first),endDate:day(now)});
   for(const [videoId,r] of Object.entries(got)){log.record({videoId,retention:{percent:+r.percent.toFixed(2),seconds:+(r.seconds||0).toFixed(1),at:new Date(now).toISOString()}});changed++;}}}
 catch(error){if(error.code==='NO_SCOPE')return {status:'reconnect',changed};return {status:'error',error:String(error.message||error).slice(0,200),changed};}
 return {status:'ok',changed};
}
