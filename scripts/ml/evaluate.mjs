import {readFileSync} from 'node:fs';
import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads';
import {analyzeMatch} from '../../prototype/live-counter/model.mjs';

const workers=5;
if(isMainThread){
  const rows=readFileSync('output/training/snapshots.jsonl','utf8').trim().split('\n').map(line=>JSON.parse(line));
  const results=await Promise.all(Array.from({length:workers},(_,n)=>new Promise((resolve,reject)=>{
    new Worker(new URL(import.meta.url),{workerData:rows.filter((_,i)=>i%workers===n)})
      .once('message',resolve).once('error',reject);
  })));
  const ranks=results.flat();
  for(const [i,name] of ['simulation','combined'].entries()){
    console.log(name,ranks.length,[1,3,5,10].map(k=>ranks.filter(r=>r[i]>0 && r[i]<=k).length));
  }
}else{
  parentPort.postMessage(workerData.map(({chosen,input})=>[false,true].map(prediction=>
    analyzeMatch(input,{prediction}).byBudget[6400].team.findIndex(i=>i.key===chosen)+1)));
}
