/** Read a full console log and/or archived JSONL, then reconstruct selected matches.
 * node scripts/audit-logs.mjs --log <path> --match 123:Mina --match 456:Graves --out output/my-audit
 * Only explicitly selected public match IDs go to Deadlock API. No player IDs are retained.
 */
import fs from 'node:fs';
import {resolve,dirname} from 'node:path';
import {analyzeMatch} from '../prototype/live-counter/model.mjs';
import {itemEffects} from '../prototype/live-counter/mechanics.mjs';
const catalog=JSON.parse(fs.readFileSync(new URL('../data/catalog.json',import.meta.url)));
const hero=new Map(catalog.heroes.map(h=>[h.id,h.name]));
const items=new Map(catalog.items.filter(i=>i.tier<=4).map(i=>[i.id,i]));
const itemName=new Map([...items.values()].map(i=>[i.key,i.name]));
const args=process.argv.slice(2), opts=k=>args.flatMap((x,i)=>x===k?[args[i+1]]:[]);
const out=resolve(opts('--out')[0]??'output/match-audit');
const matches=opts('--match');
if(!matches.length)throw Error('Use --match ID:Hero, --log file and optionally --out prefix');
const groups=new Map();
for(const file of opts('--log')){
  for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/)){
    const marker='[CounterItemsTelemetry] ';
    const raw=line.includes(marker)?line.slice(line.indexOf(marker)+marker.length):line;
    if(!raw.startsWith('{'))continue;
    let r;
    try{r=JSON.parse(raw)}catch{continue}
    if(r.schema!==1||!r.session||!Number.isInteger(r.seq))continue;
    const k=JSON.stringify([r.variant,r.session,r.match]);
    if(!groups.has(k))groups.set(k,new Map());
    groups.get(k).set(r.seq,r);
  }
}
function findLog(m,own,enemies){
  const found=[];
  for(const g of groups.values()){
    const rs=[...g.values()].sort((a,b)=>a.seq-b.seq);
    const start=rs.find(r=>r.event==='match_start');
    if(start?.training)continue;
    const lineup=rs.find(r=>r.event==='lineup'&&r.own===own&&r.enemies?.length===6&&r.enemies.every(x=>enemies.includes(x)));
    if(!lineup)continue;
    const at=Date.parse(lineup.utc)/1000;
    if(at>=m.start_time-120&&at<=m.start_time+m.duration_s+180)found.push(rs);
  }
  if(found.length>1)throw Error('Multiple matching log groups. Pass a single capture.');
  return found[0]??[];
}
const time=t=>String(Math.floor(t/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0');
const fmt=x=>x.join(', ')||'—';
async function audit(spec){
  const [id,own]=spec.split(':');
  if(!/^\d+$/.test(id)||!own)throw Error('Expected ID:Hero');
  const url='https://api.deadlock-api.com/v1/matches/'+id+'/metadata';
  const response=await fetch(url,{signal:AbortSignal.timeout(25000)});
  if(!response.ok)throw Error('Metadata for '+id+' returned '+response.status);
  const m=(await response.json()).match_info;
  if(String(m.match_id)!==id)throw Error('Match ID mismatch');
  const players=m.players.map(p=>({hero:hero.get(p.hero_id),team:p.team,kda:[p.kills,p.deaths,p.assists],
    events:p.items.filter(i=>items.has(i.item_id)&&i.game_time_s>=0&&i.game_time_s<=m.duration_s)
      .map(i=>({at:i.game_time_s,item:items.get(i.item_id),sold:i.sold_time_s})).sort((a,b)=>a.at-b.at)}));
  if(players.filter(p=>p.hero===own).length!==1)throw Error('Missing or ambiguous selected hero');
  const self=players.find(p=>p.hero===own);
  if(!self||players.some(p=>!p.hero))throw Error('Unrecognized lineup for '+id);
  const enemies=players.filter(p=>p.team!==self.team), allies=players.filter(p=>p!==self&&p.team===self.team);
  const rs=findLog(m,own,enemies.map(p=>p.hero));
  const displays=[];
  for(const r of rs.filter(r=>r.event==='display')){
    let group=displays.at(-1);
    if(!group||group.second!==r.second||group.calculation!==r.calculation||group.budget!==r.budget||group.view!==r.view){
      group={second:r.second,calculation:r.calculation,budget:r.budget,view:r.view,groups:{}};
      displays.push(group);
    }
    group.groups[r.slot]=r.cards.map(([k,score])=>({name:itemName.get(k)??k,score}));
  }
  const decisions=[];
  for(const t of new Set(self.events.map(i=>i.at))){
    const player=p=>({hero:p.hero,items:p.events.filter(e=>e.at<t&&(!e.sold||e.sold>=t)).map(e=>e.item.key),inventory:'complete'});
    const bought=self.events.filter(e=>e.at===t).map(e=>e.item);
    const model=analyzeMatch({own:player(self),enemies:enemies.map(player),allies:allies.map(player),minute:Math.floor(t/60),scenarioCount:12});
    const top=model.byBudget[6400].team.map(r=>r.name);
    const last=displays.filter(d=>d.second<t).at(-1);
    const visible=last&&Object.values(last.groups).flat().map(i=>i.name);
    decisions.push({at:t,top3:top.slice(0,3),lastDisplay:last?.second,
      bought:bought.map(item=>({name:item.name,supported:!!itemEffects(item),rank:top.indexOf(item.name)+1||null,
        shown:visible?.includes(item.name),priority:last?.groups.best?.some(i=>i.name===item.name)}))});
  }
  const meta=rs.find(r=>r.event==='match_start');
  const ownInventories=rs.filter(r=>r.event==='inventory'&&r.slot==='own');
  const confirmed=self.events.map(e=>({name:e.item.name,at:e.at,sold:e.sold,
    seen:ownInventories.find(r=>r.second>=e.at&&r.items?.includes(e.item.key))?.second}));
  const calc=rs.filter(r=>r.event==='calculation');
  return {id,url,own,kda:self.kda,won:self.team===m.winning_team,duration:m.duration_s,
    enemies:enemies.map(p=>p.hero),log:rs.length?{build:meta?.build,variant:meta?.variant,calculations:calc.length,
      fallback:calc.filter(r=>r.mode==='fallback').length,partial:ownInventories.filter(r=>r.visibility==='partial').length,
      inventoryChanges:ownInventories.length,deaths:rs.filter(r=>r.event==='death'&&r.damage).map(({second,damage})=>({second,damage}))}:null,
    displays,decisions,confirmed};
}
const report=[];
for(const m of matches)report.push(await audit(m));
const lines=['# Покупки и подсказки Counter Items','',
'Время отсчитывается от начала матча. Покупки и время выбытия предметов взяты из событий Deadlock API. Выбытие может означать продажу или улучшение.',
'','Фактические показы взяты только из событий display. Смена бюджета и пересчёт при открытой вкладке могут давать несколько выдач подряд. Число выдач не равно числу открытий магазина.',
'','Реконструкция Full использует текущий код, 12 сценариев, бюджет до 6400 и полные закупы обеих команд перед каждой секундой покупок. Одновременные покупки оцениваются вместе. Учитываются компоненты, выбывшие в эту секунду. Нет сводок смертей, точного кошелька и ограничений видимости HUD. Первые три позиции командного рейтинга могут отличаться от карточек на экране. Мод подбирает контрпредметы, поэтому обычные покупки для развития героя не считаются ошибками.',''];
for(const a of report){
  lines.push('## '+a.own+' · ['+a.id+']('+a.url+') · '+time(a.duration)+' · '+(a.won?'победа':'поражение')+' · '+a.kda.join('/'),'','Противники — '+fmt(a.enemies)+'.','');
  if(a.log){
    lines.push(a.log.variant+' '+a.log.build+'. Расчётов — '+a.log.calculations+', резервных — '+a.log.fallback+', показанных выдач — '+a.displays.length+'. Частичных замеров своего закупа — '+a.log.partial+' из '+a.log.inventoryChanges+'.','',
      '| Время | Расчёт | Бюджет | Приоритет и балл | Остальные карточки |','|---|---:|---:|---|---|');
    for(const d of a.displays)lines.push('| '+[time(d.second),d.calculation,d.budget,fmt((d.groups.best??[]).map(i=>i.name+' '+i.score)),fmt(Object.entries(d.groups).filter(([k])=>k!=='best').flatMap(([,v])=>v.map(i=>i.name)))].join(' | ')+' |');
    lines.push('');
    for(const e of a.log.deaths)lines.push('- '+time(e.second)+' — '+Object.entries(e.damage).map(([k,v])=>k+' '+Math.round(v)).join(', ')+'.');
    lines.push('');
  }else lines.push('Журнал соответствующего матча не найден. Фактический показ рекомендаций подтвердить нельзя.','');
  const supported=a.decisions.flatMap(d=>d.bought).filter(i=>i.supported);
  lines.push('Из '+a.confirmed.length+' покупок модель контрпредметов поддерживает '+supported.length+'. Места этих покупок при реконструкции — '+fmt(supported.map(i=>i.name+(i.rank?' №'+i.rank:' вне первой десятки или отфильтрован')))+'.','');
  for(const d of a.decisions){
    const hits=d.bought.filter(i=>i.shown);
    if(!hits.length)continue;
    lines.push('Подтверждённое совпадение — '+fmt(hits.map(i=>i.name))+' в выдаче '+time(d.lastDisplay)+', покупка в '+time(d.at)+'. Связь между подсказкой и решением игрока по записи не устанавливается.','');
  }
  lines.push('| Время | Покупки | Реконструкция Full, топ-3 | Среди карточек последней выдачи |','|---|---|---|---|');
  for(const d of a.decisions)lines.push('| '+[time(d.at),fmt(d.bought.map(i=>i.name)),fmt(d.top3),d.lastDisplay==null?'нет данных':time(d.lastDisplay)+' · '+(d.bought.filter(i=>i.shown).map(i=>i.name).join(', ')||'нет')].join(' | ')+' |');
  lines.push('');
  if(a.log)lines.push('Впервые видны в HUD с задержкой от 30 секунд или отсутствуют в замерах — '+fmt(a.confirmed.filter(i=>i.seen==null||i.seen-i.at>=30).map(i=>i.name+' ('+time(i.at)+' → '+(i.seen==null?'не виден':time(i.seen))+')'))+'.','');
}
fs.mkdirSync(dirname(out),{recursive:true});
fs.writeFileSync(out+'.json',JSON.stringify(report,null,2));
fs.writeFileSync(out+'.md',lines.join('\n')+'\n');
console.log(out+'.md');
