import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {join} from 'node:path';
import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads';
import {buildPanoramaData} from '../../scripts/build-panorama-data.mjs';
import {itemEffects} from '../../prototype/live-counter/mechanics.mjs';
const catalog=JSON.parse(fs.readFileSync('data/catalog.json'));
const items=new Map(catalog.items.filter(i=>i.tier<=4).map(i=>[i.id,i]));
const heroes=new Map(catalog.heroes.map(h=>[h.id,h.name]));
const fullKeys=new Set([...items.values()].filter(i=>itemEffects(i)).map(i=>i.key));
const stage=t=>t<600?'early':t<1200?'mid':'late';
const before=(p,t)=>p.events.filter(e=>e.t<t && (!e.sold||e.sold>=t));
const inc=(o,k)=>o[k]=(o[k]??0)+1;
const root=process.argv[2]||'output/elite';
const sample=Number(process.argv[3]??600);
function buildInput({players,p,t}){
  const gear=before(p,t),keys=gear.map(e=>e.i.key);
  const recent=gear.length && gear.at(-1).t!==gear.at(-2)?.t ? keys.at(-1):undefined;
  const load=q=>({items:before(q,t).map(e=>e.i.key),inventory:'complete',ageSeconds:0});
  const enemies=players.filter(q=>q.team!==p.team);
  return {own:p.hero,minute:Math.floor(t/60),ownHudItems:keys,ownLoadout:{items:keys,recentItem:recent,
    ...(keys.length===12?{freeSlots:0,autoReplace:true}:{})},enemies:enemies.map(q=>q.hero),
    enemyLoadouts:enemies.map(load),allies:players.filter(q=>q!==p&&q.team===p.team).map(q=>({hero:q.hero,...load(q)}))};
}
function loadEngine(files){
  const target={};
  for(const path of [files.data,files.engine])new Function('$',fs.readFileSync(path,'utf8'))({GetContextPanel:()=>target});
  return [target.DeadlockCounterEngine,target.DeadlockCounterData];
}
if(!isMainThread){
  const [full,fd]=loadEngine(workerData.full);
  const [lite,ld]=loadEngine(workerData.lite);
  parentPort.postMessage(workerData.rows.map(({input,...row})=>{
    const job=full.beginLive(fd,input);
    let r; do{r=job.next()}while(!r.done);
    const a=r.value.phases.any.sections[6400],b=lite.liteView(ld,input,'team',6400).sections[6400];
    const page=s=>Object.fromEntries(Object.entries(s).map(([k,v])=>[k,v.map(i=>i.name)]));
    return {...row,held:input.ownHudItems,enemies:input.enemies,Full:page(a),Lite:page(b),
      budgets:[1600,3200].map(limit=>({limit,Full:page(r.value.phases.any.sections[limit]),
        Lite:page(lite.liteView(ld,input,'team',limit).sections[limit])}))};
  }));
}else{
  const meta=JSON.parse(fs.readFileSync(join(root,'index.json')));
  const lite=await buildPanoramaData({lite:true,output:join(root,'lite')});
  const full=await buildPanoramaData({live:true,output:join(root,'full')});
  const both=new Set(lite.data.items.map(i=>i.key).filter(k=>fullKeys.has(k)));
  if(!Number.isInteger(sample)||sample<1)throw Error('Use a positive sample size');
  const seen=new Set(),counts={},byHero={},pool=[];
  let seed=823;
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  for(const file of meta.files)for(const [id,date,entries] of JSON.parse(gunzipSync(fs.readFileSync(join(root,file))))){
    if(seen.has(id))continue;
    seen.add(id);
    const players=entries.map(([team,key,rank,events])=>({team,rank,hero:heroes.get(key),
      events:events.filter(e=>items.has(e[1])).map(([t,id,sold])=>({t,i:items.get(id),sold}))}));
    if(players.some(p=>!p.hero||!p.events.length||players.filter(q=>q.team===p.team).length!==6))continue;
    inc(counts,'games');
    for(const p of players){
      if(p.rank<meta.threshold)continue;
      inc(counts,'appearances');
      const acquired=new Set();
      const h=byHero[p.hero]??={games:0,items:{},phases:{}};
      h.games++;
      for(const {t,i,sold} of p.events){
        if(t===sold && t>0){inc(counts,'instant');continue}
        inc(counts,'purchases');
        const phase=stage(t);
        const row=h.items[i.name]??={times:[],laterRemoved:0,appearances:0};
        if(!acquired.has(i.key)) row.appearances++;
        acquired.add(i.key);
        row.times.push(t);
        if(sold>t){row.laterRemoved++;inc(counts,'removed')}
        if(!fullKeys.has(i.key))continue;
        inc(counts,'counter');
        inc(h.phases[phase]??={},i.name);
        if(!both.has(i.key))continue;
        inc(counts,'shared');
        if(p.events.filter(e=>e.t===t).length!==1)continue;
        const gear=before(p,t);
        if(gear.some(e=>e.i.key===i.key)||gear.length>12||players.some(q=>{
          const a=before(q,t);return a.length>12||new Set(a.map(e=>e.i.key)).size!==a.length
        }))continue;
        const n=inc(counts,'eligible');
        const pos=n<=sample?n-1:Math.floor(random()*n);
        if(pos<sample)pool[pos]={id,date,hero:p.hero,rank:p.rank,t,phase,chosen:i.name,input:buildInput({players,p,t})};
      }
    }
  }
  for(const h of Object.values(byHero))for(const r of Object.values(h.items)){
    r.times.sort((a,b)=>a-b);r.n=r.times.length;r.medianSec=Math.round((r.times[Math.floor((r.n-1)/2)]+r.times[Math.floor(r.n/2)])/2);delete r.times;
  }
  const save=(file,v)=>fs.writeFileSync(join(root,file),JSON.stringify(v,null,2));
  save('summary.json',{meta,counts,common:both.size,byHero});
  console.log(counts,both.size,pool.length);
  const groups=await Promise.all(Array.from({length:4},(_,j)=>new Promise((resolve,reject)=>{
    new Worker(new URL(import.meta.url),{workerData:{full:full.files,lite:lite.files,rows:pool.filter((_,i)=>i%4===j)}})
      .once('message',resolve).once('error',reject);
  })));
  const rows=groups.flat();
  save('decisions.json',rows);
  const result={};
  for(const phase of ['all','early','mid','late']){
    const xs=rows.filter(x=>phase==='all'||x.phase===phase);
    const stats=result[phase]={n:xs.length,matches:new Set(xs.map(x=>x.id)).size};
    for(const variant of ['Full','Lite']){
      const shown=x=>Object.values(x[variant]).flat();
      stats[variant]={best:xs.filter(x=>x[variant].best.includes(x.chosen)).length,
        page:xs.filter(x=>shown(x).includes(x.chosen)).length,cards:xs.reduce((s,x)=>s+shown(x).length,0)};
    }
  }
  console.log(result);save('comparison.json',result);
}
