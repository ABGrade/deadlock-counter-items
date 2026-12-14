// Replay each engine trace twice through the actual shop loop with a virtual frame clock.
// A requested callback runs on the first frame boundary at/after its due time.
import {readFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {parseReplays} from '../prototype/live-counter/replay.mjs';
import {buildPanoramaData} from './build-panorama-data.mjs';
const read = file=>readFileSync(file,'utf8');
const frames = parseReplays(read(process.argv[2])).filter(m=>!m.training).flatMap(m=>m.frames)
  .filter(f=>f.input.enemies.length && f.mode==='live');
if(!frames.length) throw Error('Expected recorded Full calculations');
const {files}=await buildPanoramaData({live:true,output:'mod/build/replay-benchmark'});
const target={};
for(const file of [files.data,files.engine])new Function('$',read(file))({GetContextPanel:()=>target});
const sources=process.argv.slice(3);
if(!sources.length)sources.push('mod/panorama/scripts/deadlock_counter/shop.js');
const loops=sources.map(file=>new Function('$','Date',read(file)));
function replay(loop,durations,hz){
  let clock=0, cursor=0, slices=0, peak=0, pending, done=false;
  const panel={DeadlockCounterData:{schema:1,live:{}},IsValid:()=>true,BHasClass:key=>key==='gShopOpen',
    DeadlockCounterRoster:{create:()=>({read:()=>({ready:true,own:'Graves',enemies:['Haze'],minute:20,matchEpoch:1})})},
    DeadlockCounterEngine:{beginLive:()=>({next(){
      clock+=durations[cursor++];
      return cursor===durations.length ? {done:true,value:{}} : {done:false};
    }})},
    DeadlockCounterTelemetry:{observe(){},calculated(_s,_r,error){if(error)throw Error(error);done=true;}}};
  loop({GetContextPanel:()=>panel, RegisterEventHandler(){},Schedule(delay,fn){
    if(delay<1)pending={delay,fn};
    return 1;
  }},{now:()=>Math.floor(clock)});
  while(!done){
    if(!pending || slices++>=durations.length)throw Error('Missing callback or scheduler stalled');
    const {delay,fn}=pending;
    pending=null;
    clock=Math.ceil((clock+delay*1000)*hz/1000)*1000/hz;
    const start=clock;
    fn();
    peak=Math.max(peak,clock-start);
  }
  if(cursor!==durations.length)throw Error('Incomplete replay');
  return {elapsed:clock,slices,peak};
}
const rows=[];
for(const {input} of frames){
  const selection={own:input.own.hero,ownLoadout:input.own,minute:input.minute,enemies:input.enemies.map(e=>e.hero),
    enemyLoadouts:input.enemies,allies:input.allies,deaths:input.deaths,recordTelemetry:true};
  const work=target.DeadlockCounterEngine.beginLive(target.DeadlockCounterData,selection);
  const durations=[];
  for(;;){
    const t=performance.now();
    const step=work.next();
    durations.push(performance.now()-t);
    if(step.done)break;
  }
  for(const hz of [60,120])for(const [index,loop] of loops.entries())
    rows.push({file:sources[index],hz,...replay(loop,durations,hz)});
}
for(const file of sources)for(const hz of [60,120]){
  const group=rows.filter(r=>r.file===file&&r.hz===hz);
  const stats=field=>{
    const a=group.map(r=>r[field]).sort((a,b)=>a-b);
    return [.5,.95].map(q=>+a[Math.ceil(a.length*q)-1].toFixed(2));
  };
  console.log(JSON.stringify({file,hz,n:group.length,medianAndP95:{elapsedMs:stats('elapsed'),slices:stats('slices'),maxSliceMs:stats('peak')}}));
}
