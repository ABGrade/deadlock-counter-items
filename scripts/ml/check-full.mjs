import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {buildPanoramaData} from '../build-panorama-data.mjs';
import {timingFit,defaultBudget} from '../../prototype/live-counter/predict.mjs';
const root=process.argv[2]??'output/elite';
const data=JSON.parse(readFileSync('data/full-timing.json'));
const rows=JSON.parse(readFileSync(join(root,'full-sample.json')));
const {files}=await buildPanoramaData({live:true,output:join(root,'bench-full')});
const target={};
new Function('$',readFileSync(files.engine,'utf8'))({GetContextPanel:()=>target});
const {teamSections}=target.DeadlockCounterEngine;
const catalog=JSON.parse(readFileSync('data/catalog.json'));
const items=new Map(catalog.items.map(i=>[i.key,i]));
const results={};
for(const x of rows){
  if(x.date.slice(0,10)<=data.through)throw Error('Training/evaluation overlap');
  const minute=Math.floor(x.t/60);
  const own={...x.own,itemEntries:x.own.items.map(k=>items.get(k))};
  const budget=defaultBudget(own,minute);
  for(const i of x.candidates)i.fit=timingFit(data,own,minute,i);
  for(const name of ['oldNoML','old','noML','noTiming','noSequence','current','auto','autoNoML']){
    const cap=name.startsWith('auto')?budget:6400;
    const score=i=>Math.min(100,i.base*(name==='oldNoML'||name==='noML'||name==='autoNoML'?1:name.startsWith('old')?i.ml:(i.applied??i.ml))
      *(name.startsWith('old')||name==='noTiming'?1:i.fit.timing)
      *(name.startsWith('old')||name==='noSequence'?1:i.fit.sequence));
    const limit=[1600,3200,6400].find(b=>b>=cap && x.candidates.some(i=>i.netCost<=b&&score(i)>=.1))??6400;
    const ranked=x.candidates.filter(i=>i.netCost<=limit&&score(i)>=.1).sort((a,b)=>score(b)-score(a)||
      a.netCost-b.netCost||b.prob-a.prob||(a.key<b.key?-1:1));
    if(name==='current'&&JSON.stringify(ranked.map(i=>i.key))!==JSON.stringify(x.actual))throw Error('Scoring drift '+x.id);
    const page=teamSections(ranked);
    for(const phase of ['all',x.phase]){
      const group=results[phase]??={};
      const r=group[name]??={n:0,best:0,page:0,empty:0};
      r.n++;
      if(!page.best.length)r.empty++;
      if(page.best.some(i=>i.name===x.chosen))r.best++;
      if(Object.values(page).flat().some(i=>i.name===x.chosen))r.page++;
    }
  }
}
console.log(results);
writeFileSync(join(root,'full-check.json'),JSON.stringify(results,null,2));
