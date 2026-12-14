import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {join} from 'node:path';
import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads';
import {analyzeMatch} from '../../prototype/live-counter/model.mjs';
import {itemEffects} from '../../prototype/live-counter/mechanics.mjs';
const catalog=JSON.parse(fs.readFileSync('data/catalog.json'));
const items=new Map(catalog.items.filter(i=>i.tier<=4).map(i=>[i.id,i]));
const heroes=new Map(catalog.heroes.map(h=>[h.id,h.name]));
const fullKeys=new Set([...items.values()].filter(i=>itemEffects(i)).map(i=>i.key));
const stage=t=>t<600?'early':t<1200?'mid':'late';
const before=(p,t)=>p.events.filter(e=>e.t<t && (!e.sold||e.sold>=t));
const inc=(o,k)=>o[k]=(o[k]??0)+1;
const root=process.argv[2]||'output/elite';
const sample=Number(process.argv[3]??800);
function buildInput({players,p,t}){
  const gear=before(p,t),keys=gear.map(e=>e.i.key);
  const recent=gear.length && gear.at(-1).t!==gear.at(-2)?.t ? keys.at(-1):undefined;
  const load=q=>({items:before(q,t).map(e=>e.i.key),inventory:'complete',ageSeconds:0});
  const enemies=players.filter(q=>q.team!==p.team);
  return {own:p.hero,minute:Math.floor(t/60),ownHudItems:keys,ownLoadout:{items:keys,recentItem:recent,
    ...(keys.length===12?{freeSlots:0,autoReplace:true}:{})},enemies:enemies.map(q=>q.hero),
    enemyLoadouts:enemies.map(load),allies:players.filter(q=>q!==p&&q.team===p.team).map(q=>({hero:q.hero,...load(q)}))};
}

if(!isMainThread){
  const rows=workerData.map(({input,...row})=>{
    const own={hero:input.own,...input.ownLoadout};
    const enemies=input.enemies.map((hero,k)=>({hero,...input.enemyLoadouts[k]}));
    const r=analyzeMatch({own,enemies,allies:input.allies,minute:input.minute,scenarioCount:12},{teamLimit:Infinity});
    const candidates=r.team.filter(i=>i.status!=='slot-blocked' && (!i.buildup?.required||i.buildup.activationShare>0)
      && (!i.buyer.rare||i.survivalGain>=15||i.actions.some(a=>['threat-stopped','escape-stopped'].includes(a.type)&&a.ability)))
      .map(i=>({key:i.key,name:i.name,netCost:i.netCost,base:i.combatScore*i.buyer.factor*(i.allyCoverage?.factor??1),
        ml:i.prediction?.rawFactor??i.prediction?.factor??1,applied:i.prediction?.factor??1,survival:i.survivalGain??0,prob:i.positiveProbability??0}));
    return {...row,own,enemies,allies:input.allies,candidates,actual:r.byBudget[6400].team.map(i=>i.key)};
  });
  parentPort.postMessage(rows);
}else{
  const meta=JSON.parse(fs.readFileSync(join(root,'index.json')));
  const day=process.argv[4]??'2026-12-13';
  const seen=new Set(),counts={},byHero={},pool=[];
  let seed=823;
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  for(const file of meta.files)for(const [id,date,entries] of JSON.parse(gunzipSync(fs.readFileSync(join(root,file))))){
    if(date.slice(0,10)!==day||seen.has(id))continue;
    seen.add(id);
    const players=entries.map(([team,key,rank,events])=>({team,rank,hero:heroes.get(key),
      events:events.filter(e=>items.has(e[1])).map(([t,id,sold])=>({t,i:items.get(id),sold}))}));
    if(players.some(p=>!p.hero||!p.events.length||players.filter(q=>q.team===p.team).length!==6))continue;
    inc(counts,'games');
    for(const p of players){
      if(p.rank<meta.threshold)continue;
      inc(counts,'appearances');
      for(const {t,i,sold} of p.events){
        if(t===sold||!fullKeys.has(i.key))continue;
        const phase=stage(t);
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

  console.log(counts);
  if(!pool.length)throw Error('Missing evaluation data');
  const chunks=await Promise.all(Array.from({length:4},(_,j)=>new Promise((resolve,reject)=>{
    new Worker(new URL(import.meta.url),{workerData:pool.filter((_,i)=>i%4===j)})
      .once('message',resolve).once('error',reject);
  })));
  fs.writeFileSync(join(root,'full-sample.json'),JSON.stringify(chunks.flat()));
}
