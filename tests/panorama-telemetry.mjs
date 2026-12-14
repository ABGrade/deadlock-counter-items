import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { parseReplays } from '../prototype/live-counter/replay.mjs';

const script = readFileSync(new URL('../mod/panorama/scripts/deadlock_counter/telemetry.js', import.meta.url), 'utf8');
const marker = '[CounterItemsTelemetry] ';

function exercise(lite=false) {
  const scheduled = [], lines = [];
  const shop = {IsValid:() => true, DeadlockCounterClientVersion:6890,
    DeadlockCounterData:{lite,metadata:{dataVersion:'fixture'}}};
  runInNewContext(script, {$:{GetContextPanel:() => shop, Msg:line => lines.push(line),
    Schedule:(delay, callback) => scheduled.push([delay,callback])}});
  const tick = delay => {
    const index = scheduled.findIndex(([when]) => when === delay);
    if (index >= 0) scheduled.splice(index,1)[0][1]();
    return index >= 0;
  };
  const trace = shop.DeadlockCounterTelemetry;
  const snapshot = {own:'Mina', allies:['Haze'], training:false, matchEpoch:1, matchSecond:100, ready:true,
    enemies:['Wraith'], enemyLoadouts:[null], ownLoadout:{items:undefined,inventory:'unknown',souls:250},
    diagnostic:{phase:'live'}};
  assert.equal(scheduled.length,0);
  trace.observe(snapshot,'shop');
  snapshot.matchSecond = 131;
  snapshot.enemyLoadouts = [{items:['upgrade_test'],inventory:'partial',ageSeconds:0}];
  snapshot.ownLoadout = {items:[],inventory:'known',souls:300};
  if (!lite) snapshot.ownershipReadMs=126;
  trace.observe(snapshot,'shop');
  const result = {telemetry:{team:[['upgrade_test',45,44.678,1600,'available'],['upgrade_zero',0,0,3200,'available']],
    bySlot:[[['upgrade_test',49,49,1600,'available']]]}};
  const id = trace.calculated(snapshot,result,null,lite ? undefined : {elapsedMs:240,startedOpen:true,endedOpen:true});
  trace.tab(snapshot,'ready',250,id);
  const cards = [['best',[{key:'upgrade_test',liveScore:45}]]];
  trace.displayed(snapshot,id,'team',6400,cards);
  trace.displayed(snapshot,id,'team',6400,cards);
  const death = {localHero:'Mina',deathCount:1,matchEpoch:1,matchSecond:145};
  const recap = {total:950,damage:{weapon:665,spirit:285},sources:[{artwork:'w',total:665,killingBlow:true}],
    finishingHit:{artwork:'w',ability:'Card Trick',sourceDamage:400}};
  trace.death(death,'captured',recap,() => 'Wraith');
  trace.death(death,'captured',recap,() => 'Wraith');
  trace.observe({...snapshot, ready:false, diagnostic:{phase:'respawn'}},'hud');
  trace.observe({...snapshot, ready:false, matchEpoch:2, diagnostic:{phase:'postgame'}},'hud');
  trace.observe({...snapshot, matchEpoch:2, training:true, matchSecond:null, enemies:[]},'hud');
  while (tick(.05)) { /* drain console batches */ }
  const records = lines.map(line => JSON.parse(line.slice(marker.length)));
  return {records,lines};
}

test('records observed inventories, all scores and chosen cards without repeating unchanged events', () => {
  const {records} = exercise();
  assert.deepEqual(records.map(row => row.seq),records.map((_,index) => index + 1));
  assert.deepEqual(records.filter(row => row.event === 'match_start').map(row => row.match),[1,2]);
  assert.equal(records.find(row => row.event === 'match_end').second,145);
  assert.equal(records.find(row=>row.event==='tab').elapsedMs,250);
  assert.equal(records.find(row=>row.event==='calculation').timing.elapsedMs,240);
  assert.deepEqual(records.find(row => row.event === 'lineup').allies,['Haze']);
  const inventories = records.filter(row => row.event === 'inventory' && row.slot === '1');
  assert.deepEqual(inventories.map(row => row.items),[null,['upgrade_test']]);
  assert.equal(inventories[1].second,131);
  const personal = records.filter(row => row.event === 'inventory' && row.slot === 'own' && row.match === 1);
  assert.deepEqual(personal.map(row => [row.items,row.visibility]),[[null,'unknown'],[[],'known']]);
  assert.equal(records.find(row => row.event === 'scores' && row.scope === 'team').rows[1][1],0);
  assert.deepEqual(records.filter(row => row.event === 'display').map(row => row.cards),[[['upgrade_test',45]]]);
  assert.deepEqual(records.filter(row => row.event === 'death').map(row => row.finishingHit),
    [{hero:'Wraith',ability:'Card Trick',sourceDamage:400}]);
});

test('a same-match replay preserves calculation IDs and records the model input ages', () => {
  const pending = [], lines = [];
  const shop = {DeadlockCounterClientVersion:6894};
  runInNewContext(script, {$:{GetContextPanel:() => shop, Msg:line => lines.push(line),
    Schedule:(_, callback) => pending.push(callback)}});
  const trace = shop.DeadlockCounterTelemetry;
  const snapshot = {own:'Mina', enemies:['Wraith','Haze'], training:false,
    ready:true, matchEpoch:1, matchSecond:100, minute:1.75, diagnostic:{phase:'live'},
    ownLoadout:{items:Array.from({length:12},(_,i) => 'upgrade_' + i),inventory:'known',recentItem:'upgrade_9',freeSlots:0,autoReplace:true},
    allies:[{hero:'Bebop',items:['upgrade_decay'],inventory:'partial',ageSeconds:30}],
    enemyLoadouts:[{items:['upgrade_test'],inventory:'partial',ageSeconds:21}, null],
    deaths:[{id:1,ageSeconds:60},{id:2,ageSeconds:30}]};
  trace.observe(snapshot,'hud');
  assert.equal(trace.calculated(snapshot,{}),1);
  trace.observe({...snapshot, ready:false, diagnostic:{phase:'spectator'}},'hud');
  snapshot.allies[0].ageSeconds = 90;
  trace.observe(snapshot,'shop');
  assert.equal(trace.calculated(snapshot,{}),2);
  while (pending.length) pending.shift()();
  const records = lines.map(line => JSON.parse(line.slice(marker.length)));
  assert.deepEqual(records.filter(row => row.event === 'match_start').map(row => row.build),['0.8.2-test']);
  assert.equal(records.some(row => row.event === 'match_end'),false);
  const calculation = records.find(row => row.event === 'calculation');
  assert.equal(calculation.minute,1.75);
  assert.deepEqual(calculation.enemyInventoryAges,[21,null]);
  assert.deepEqual(calculation.deathAges,[60,30]);
  assert.equal(records.filter(row => row.event === 'lineup').length,1);
  assert.equal(records.filter(row => row.slot === 'ally:1').length,1);
  const [first, second] = parseReplays(lines.join('\n'))[0].frames;
  assert.equal(first.input.allies[0].ageSeconds,30);
  assert.deepEqual(second.input.allies,snapshot.allies);
  assert.equal(second.input.own.autoReplace,true);
  assert.equal(second.input.own.freeSlots,0);
  assert.equal(second.input.own.recentItem,'upgrade_9');
});

test('the Windows recorder writes Panorama events into one JSONL per match', {skip:process.platform !== 'win32'}, () => {
  const {records,lines} = exercise();
  const folder = mkdtempSync(join(tmpdir(),'counter-telemetry-'));
  try {
    const log = join(folder,'console.log');
    const output = join(folder,'Counter-Items-Matches','Full');
    const liteRows = records.map(row=>({...row,variant:'Lite'}));
    lines.push(...liteRows.map(row=>marker+JSON.stringify(row)));
    writeFileSync(log, lines.map(line => '12/01 19:25:00 [PanoramaScript] ' + line + '\r\n').join(''));
    const recorder = join(folder,'collect-counter-items.ps1');
    copyFileSync(fileURLToPath(new URL('../scripts/collect-counter-items.ps1',import.meta.url)),recorder);
    execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',recorder,'-Log',log,'-Once']);
    const measure = join(folder,'Measure-Counter-Items.ps1');
    copyFileSync(fileURLToPath(new URL('../scripts/Measure-Counter-Items.ps1',import.meta.url)),measure);
    const summary=execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',measure],{encoding:'utf8'});
    assert.match(summary,/n=1.*250.*p95 250/);
    assert.match(summary,/n=1.*126.*p95 126/);
    assert.match(summary,/n=1.*240.*p95 240/);
    const files = readdirSync(output).sort();
    assert.equal(files.length,2);
    files.forEach((file,index) => {
      const read = readFileSync(join(output,file),'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
      assert.deepEqual(read,records.filter(row => row.match === index + 1));
      const other = readFileSync(join(output,'..','Lite',file),'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
      assert.deepEqual(other,liteRows.filter(row=>row.match===index+1));
    });
  } finally {
    rmSync(folder,{recursive:true});
  }
});

test('Lite labels every event, including display events after a late collector start',()=>{
  const {records}=exercise(true);
  assert.ok(records.every(row=>row.variant==='Lite'));
  assert.ok(records.some(row=>row.event==='display'));
  assert.ok(!records.some(row=>row.event==='tab'));
  assert.equal(records.find(row=>row.event==='calculation').mode,'lite');
  assert.equal(records[0].build,'Lite-6913');
});
