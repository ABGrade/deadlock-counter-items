import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {itemEffects} from '../../prototype/live-counter/mechanics.mjs';
import {rankFeatures as featureNames,purchaseFeatures} from './rank-features.mjs';
import {purchaseContext} from '../../prototype/live-counter/predict.mjs';
const inputDir='output/training/';
const store='output/rank/';
fs.mkdirSync(store,{recursive:true});
if(!fs.existsSync(store+'previous.json'))fs.copyFileSync('data/purchase-model.json',store+'previous.json');
const load=name=>JSON.parse(fs.readFileSync('data/'+name+'.json'));
const catalog=load('catalog');
const heroes=new Map(catalog.heroes.map(h=>[h.id,h]));
const items=new Map(catalog.items.map(i=>[i.id,i]));
const options=catalog.items.filter(i=>i.tier<=4 && itemEffects(i));
const parts=new Map(load('raw-items').map(i=>[i.class_name,i.component_items??[]]));
const matches=new Map();
for(const file of fs.readdirSync(inputDir).filter(f=>f.endsWith('.json.gz')).sort()){
  for(const [id,date,players] of JSON.parse(gunzipSync(fs.readFileSync(inputDir+file)))){
    if(players.some(([,hero])=>!heroes.has(hero)))continue;
    matches.set(id,{date,players:players.map(([team,hero,events])=>({team,hero:heroes.get(hero).name,key:heroes.get(hero).key,
      events:events.map(([time,id,sold])=>({time,item:items.get(id),sold}))}))});
  }
}
function held(player,time){
  // Sales recorded at the same second as a purchase include consumed components.
  return player.events.filter(e=>e.time<time && (!e.sold || e.sold>=time)).map(e=>e.item);
}
function credit(item,gear){
  function visit(key){return gear.find(i=>i.key===key)?.cost ?? (parts.get(key)??[]).reduce((s,k)=>s+visit(k),0)}
  return Math.max(0,item.cost-visit(item.key));
}
let rng=117;
const random=()=>((rng=(Math.imul(rng,1664525)+1013904223)>>>0)/4294967296);
function* samples(game){
  for(const p of game.players){
    for(const {time,item,sold} of p.events){
      if(!options.includes(item)||time<60||time>3000||sold===time)continue;
      if(p.events.filter(e=>e.time===time).length!==1)continue;
      const gear=held(p,time);
      if(gear.length>12 || gear.includes(item) || !gear.length)continue;
      const opponents=game.players.filter(x=>x.team!==p.team);
      const allies=game.players.filter(x=>x.team===p.team && x!==p);
      if(opponents.length!==6 || allies.length!==5)continue;
      const previous=p.events.filter(e=>e.time<time&&(!e.sold||e.sold>=time));
      const last=previous.at(-1)?.time!==previous.at(-2)?.time?previous.at(-1)?.item.key:undefined;
      yield {p,gear,opponents,allies,time,item,last};
    }
  }
}
const count=(map,k,n=1)=>map[k]=(map[k]??0)+n;
const extra=()=>({byTime:Array(13).fill(0),bySpend:Array(13).fill(0),after:{}});
const base={...extra(),n:0,hero:{},against:{},with:{}};
const prior=Object.fromEntries(options.map(i=>[i.key,{...extra(),n:0,minutes:0,rates:{},times:{},against:{},with:{}}]));
const split=game=>game.date.slice(0,10)<'2026-12-07'?'prior':game.date.slice(0,10)<'2026-12-12'?'train':'test';
const sizes={prior:0,train:0,test:0};
for(const game of matches.values()){
  sizes[split(game)]++;
  if(split(game)!=='prior')continue;
  for(const {p,gear,opponents,time,item,last} of samples(game)){
    const row=prior[item.key];
    for(const obj of [row,base]){
      count(obj.byTime,Math.min(12,Math.floor(time/240)));
      count(obj.bySpend,Math.min(12,Math.floor(gear.reduce((a,i)=>a+i.cost,0)/3200)));
      if(last)count(obj.after,last);
    }
    base.n++;row.n++;row.minutes+=time/60;
    count(base.hero,p.hero);count(row.rates,p.hero);count(row.times,p.hero,time/60);
    for(const e of opponents){count(base.against,e.hero);count(row.against,e.hero)}
    for(const i of gear){count(base.with,i.key);count(row.with,i.key)}
  }
}
if(!sizes.test||!sizes.train||!sizes.prior)throw Error('Missing chronological split');
const round=x=>Math.round(x*1e5)/1e5;
for(const r of Object.values(prior)){
  r.rate=round(r.n/base.n);
  r.time=round(r.minutes/Math.max(1,r.n));
  for(const [hero,n] of Object.entries(base.hero)){
    const k=r.rates[hero]??0;
    r.rates[hero]=round((k+25*r.rate)/(n+25));
    r.times[hero]=round(((r.times[hero]??0)+10*r.time)/(k+10));
  }
  for(const field of ['byTime','bySpend']){
    r[field]=r[field].map((n,k)=>round((n+4)/(base[field][k]*r.rate+4)));
  }
  for(const [key,n] of Object.entries(base.after)){
    const value=((r.after[key]??0)+6)/(n*r.rate+6);
    if(Math.abs(value-1)>.12)r.after[key]=round(value);
    else delete r.after[key];
  }
  for(const category of ['with','against'])for(const [key,n] of Object.entries(base[category])){
    r[category][key]=round(((r[category][key]??0)+15)/(n*r.rate+15));
  }
}
fs.writeFileSync(store+'prior.json',JSON.stringify(prior));
const widths=featureNames.length+2;
const stats={sizes,features:featureNames,client:catalog.metadata.clientVersion};
const testFile=fs.openSync(store+'snapshots.jsonl','w');
for(const part of ['train','test']){
  const file=fs.openSync(store+part+'.f32','w');
  const buffer=new Float32Array(4096*widths);
  let rows=0,groups=0,offset=0;
  function flush(){fs.writeSync(file,buffer.subarray(0,offset));offset=0}
  for(const [id,game] of matches){
    if(split(game)!==part)continue;
    for(const {p,gear,opponents,allies,time,item,last} of samples(game)){
      const observed=other=>({hero:other.hero,itemEntries:random()<.22?[]:held(other,time).filter(()=>random()<.82)});
      const enemies=opponents.map(observed), friends=allies.map(observed);
      const own={hero:p.hero,itemEntries:gear,recentItem:random()<.6?last:undefined};
      const minute=Math.floor(time/60);
      const ctx=purchaseContext(own,enemies,friends,minute);
      const alternatives=options.filter(i=>i!==item&&!gear.includes(i)&&!i.disabledOnHeroes?.includes(p.key));
      if(part==='train'){
        for(let i=0;i<7;i++){
          const j=i+Math.floor(random()*(alternatives.length-i));
          [alternatives[i],alternatives[j]]=[alternatives[j],alternatives[i]];
        }
        alternatives.length=7;
      }
      // Never use the positive's position as a tie-breaker.
      alternatives.splice(Math.floor(random()*(alternatives.length+1)),0,item);
      for(const i of alternatives){
        const x=purchaseFeatures(ctx,i,credit(i,gear),prior);
        if(x.length!==widths-2||!x.every(Number.isFinite))throw Error('Bad features');
        buffer[offset++]=groups;buffer[offset++]=Number(item===i);
        buffer.set(x,offset);offset+=x.length;rows++;
        if(offset===buffer.length)flush();
      }
      if(part==='test' && groups%64===0){
        const player=({hero,itemEntries,recentItem})=>({hero,items:itemEntries.map(i=>i.key),recentItem});
        fs.writeSync(testFile,JSON.stringify({id,chosen:item.key,input:{minute,scenarioCount:12,own:player(own),
          enemies:enemies.map(player),allies:friends.map(player)}})+'\n');
      }
      groups++;
    }
  }
  flush();fs.closeSync(file);stats[part]={groups,rows};
}
fs.closeSync(testFile);
fs.writeFileSync(store+'stats.json',JSON.stringify(stats,null,2));
console.log(stats);
