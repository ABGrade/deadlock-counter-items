import {buildPanoramaData} from './build-panorama-data.mjs';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {performance} from 'node:perf_hooks';

const selection={own:'Drifter',enemies:['Haze','Mina','Lash','Bebop','Vindicta','Abrams'],minute:21,
  ownLoadout:{items:['Extra Health','Extra Spirit','Extra Stamina','Melee Lifesteal','Rapid Rounds','Headshot Booster']}};
const catalog=JSON.parse(readFileSync('data/catalog.json','utf8'));
selection.ownHudItems=selection.ownLoadout.items.map(name=>catalog.items.find(i=>i.name===name).key);
for(const live of process.argv.includes('--lite')?[false]:[false,true]){
  const {files}=await buildPanoramaData({live,lite:!live,output:'mod/build/bench-'+live});
  const source=[files.data,files.engine].map(f=>readFileSync(f,'utf8')).join('\n');
  console.log('JS bytes',Buffer.byteLength(source));
  const panel={};
  runInNewContext(source,{$:{GetContextPanel:()=>panel}});
  const {DeadlockCounterEngine:engine,DeadlockCounterData:data}=panel;
  function bench(name,run,n=50){
    const times=[];
    for(let i=0;i<n+5;i++){
      const start=performance.now();
      run();
      const elapsed=performance.now()-start;
      if(i>=5)times.push(elapsed);
    }
    times.sort((a,b)=>a-b);
    console.log(name,n,'median/p95 ms',...[.5,.95].map(q=>times[Math.floor(q*n)].toFixed(3)));
  }
  if(live){
    const noBoost={...data,live:{...data.live,purchaseModel:undefined}};
    for(const d of [data,noBoost])bench(d===data?'full':'no trees',()=>{
      const work=engine.beginLive(d,selection);
      while(!work.next().done){}
    },20);
  }else{
    bench('all budgets',()=>engine.calculate(data,selection,['any']));
    for(const view of ['team','heroes'])bench(view,()=>engine.liteView(data,selection,view,6400),150);
  }
}
