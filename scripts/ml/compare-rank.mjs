import fs from 'node:fs';
import {performance} from 'node:perf_hooks';
import {buildPanoramaData} from '../build-panorama-data.mjs';
import {testFactor} from './rank-features.mjs';
import {purchaseContext,fullAdjustment,timingFit,defaultBudget,predictMargin} from '../../prototype/live-counter/predict.mjs';
import {gunzipSync} from 'node:zlib';
const root='output/rank/';
const load=f=>JSON.parse(fs.readFileSync(f));
const ids=dir=>new Set(load(dir+'/index.json').files.flatMap(f=>JSON.parse(gunzipSync(fs.readFileSync(dir+'/'+f))).map(r=>r[0])));
const priorIDs=ids('output/elite');
const freshIDs=ids(process.argv[2]??'output/fresh');
if(process.argv[2]&&process.argv[2]!=='output/fresh')for(const i of ids('output/fresh'))priorIDs.add(i);
if([...freshIDs].some(id=>priorIDs.has(id)))throw Error('Audit overlap');
const dir=process.argv[2]??'output/fresh';
const samples=load(dir+'/full-sample.json');
const catalog=load('data/catalog.json');
const timeline=load('data/full-timing.json');
const items=new Map(catalog.items.map(i=>[i.key,i]));
const {files}=await buildPanoramaData({live:true,output:root+'engine'});
const target={};
new Function('$',fs.readFileSync(files.engine,'utf8'))({GetContextPanel:()=>target});
const {teamSections}=target.DeadlockCounterEngine;
const player=p=>({...p,itemEntries:p.items.map(k=>items.get(k))});
const variants=['previous','binary','ranking'];
const models=Object.fromEntries(variants.map(v=>[v,load(root+v+'.json')]));
for(const m of Object.values(models))for(const [x,y] of m.parity)if(Math.abs(predictMargin(m,x)-y)>1e-7)throw Error('Parity');
const totals={},times={},paired=[];
for(const x of samples){
  if(!freshIDs.has(x.id)||x.date.slice(0,10)<=timeline.through)throw Error('Invalid date');
  const minute=Math.floor(x.t/60);
  const own=player(x.own);
  const ctx=purchaseContext(own,x.enemies.map(player),x.allies.map(player),minute);
  const allowed=own.items.length&&minute>=1&&minute<=50;
  const limit=defaultBudget(own,minute);
  const row={id:x.id};
  for(const name of variants){
    const model=models[name];
    const start=performance.now();
    const factors=x.candidates.map(i=>allowed?testFactor(model,ctx,items.get(i.key),i):1);
    (times[name]??=[]).push(performance.now()-start);
    for(const strong of [false,true]){
    const version=name+(strong?'Calibrated':'');
    const ranked=x.candidates.map((i,j)=>{
      const h=timingFit(timeline,own,minute,i);
      if(name==='previous'&&Math.abs(i.ml-factors[j])>1e-6)throw Error('Baseline drift '+i.key);
      return {...i,score:Math.min(100,i.base*(strong?fullAdjustment({factor:factors[j]},i.survival).factor:factors[j])*h.timing*h.sequence)};
    }).filter(i=>i.score>=.1).sort((a,b)=>b.score-a.score||a.netCost-b.netCost||b.prob-a.prob||(a.key<b.key?-1:1));
    const cap=[1600,3200,6400].find(b=>b>=limit&&ranked.some(i=>i.netCost<=b))??6400;
    const page=teamSections(ranked.filter(i=>i.netCost<=cap));
    const hit=rs=>+rs.some(i=>i.name===x.chosen);
    row[version]=[hit(page.best),hit(Object.values(page).flat())];
    for(const phase of ['all',x.phase]){
      const group=totals[phase]??={};
      const r=group[version]??={n:0,best:0,page:0};
      r.n++;r.best+=row[version][0];r.page+=row[version][1];
    }
  }
  }
  paired.push(row);
}
const speed={};
for(const name of variants){
  const t=times[name].slice(30).sort((a,b)=>a-b);
  speed[name]=[.5,.95].map(q=>+t[Math.floor(q*t.length)].toFixed(3));
}
const out={matches:new Set(samples.map(x=>x.id)).size,totals,speed};
console.log(JSON.stringify(out));
fs.writeFileSync(dir+'/comparison.json',JSON.stringify(out,null,2));
fs.writeFileSync(dir+'/paired.json',JSON.stringify(paired));
