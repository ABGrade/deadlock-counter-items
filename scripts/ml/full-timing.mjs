import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {join} from 'node:path';
import {itemEffects} from '../../prototype/live-counter/mechanics.mjs';
const root=process.argv[2]??'output/elite';
const through=process.argv[3]??'2026-12-12';
const catalog=JSON.parse(fs.readFileSync('data/catalog.json'));
const items=new Map(catalog.items.filter(i=>i.tier<=4).map(i=>[i.id,i]));
const heroes=new Map(catalog.heroes.map(h=>[h.id,h.name]));
const options=new Set([...items.values()].filter(i=>itemEffects(i)));
const meta=JSON.parse(fs.readFileSync(join(root,'index.json')));
const seen=new Set(), totals={}, pairs={}, previous={}, bins=10;
const blank=()=>Array(bins).fill(0);
let n=0;
for(const file of meta.files)for(const [id,date,players] of JSON.parse(gunzipSync(fs.readFileSync(join(root,file))))){
  if(date.slice(0,10)>through||seen.has(id))continue;
  seen.add(id);
  for(const [,key,rank,events] of players){
    if(rank<meta.threshold||!heroes.has(key))continue;
    const buys=events.filter(e=>items.has(e[1]));
    for(const [t,i,sold] of buys){
      if(t===sold||!options.has(items.get(i))||buys.filter(e=>e[0]===t).length!==1)continue;
      const held=buys.filter(([a,,s])=>a<t&&(!s||s>=t));
      if(held.length>12||held.some(e=>e[1]===i))continue;
      const k=Math.min(bins-1,Math.floor(t/240));
      for(const group of ['*',heroes.get(key)]){
        const h=totals[group]??={all:blank(),items:{}};
        h.all[k]++;
        (h.items[i]??=blank())[k]++;
      }
      n++;
      const last=held.at(-1);
      if(!last||last[0]===held.at(-2)?.[0])continue;
      const a=last[1];
      previous[a]=(previous[a]??0)+1;
      const p=pairs[i]??={};
      p[a]=(p[a]??0)+1;
    }
  }
}
if(n<5000)throw Error('Insufficient sample');
const global=totals['*'];
const sum=x=>x.reduce((s,v)=>s+v,0);
const smooth=(x,k)=>x[k]+.5*((x[k-1]??0)+(x[k+1]??0));
const rates={};
for(const [hero,h] of Object.entries(totals)){
  const group=rates[hero]={};
  for(const [id,g] of Object.entries(global.items)){
    const a=h.items[id]??blank();
    if(hero!=='*'&&sum(a)<6)continue;
    const w=Array.from({length:bins},(_,k)=>{
      const prior=(smooth(g,k)+12*smooth(global.all,k)/n)/(sum(g)+12);
      const share=(smooth(a,k)+22*prior)/(sum(a)+22);
      const base=(smooth(h.all,k)+100*smooth(global.all,k)/n)/(sum(h.all)+100);
      return Math.round(100*Math.max(.45,Math.min(1.55,(share/base)**.48)));
    });
    group[items.get(+id).key]=w;
  }
}
const transitions={};
for(const [id,p] of Object.entries(pairs)){
  for(const [prev,count] of Object.entries(p)){
    if(count<6)continue;
    const lift=(count+8)/(previous[prev]*sum(global.items[id])/n+8);
    if(lift<1.25)continue;
    (transitions[items.get(+prev).key]??={})[items.get(+id).key]=Math.round(100*Math.min(1.35,lift**.29));
  }
}
const data={schema:1,client:catalog.metadata.clientVersion,from:meta.day,through,threshold:meta.threshold,
  games:seen.size,events:n,rates,transitions};
fs.writeFileSync('data/full-timing.json',JSON.stringify(data));
console.log(seen.size,n,Object.keys(rates).length,Object.keys(transitions).length);
