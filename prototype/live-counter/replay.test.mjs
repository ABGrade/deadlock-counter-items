import assert from 'node:assert/strict';
import test from 'node:test';
import {parseReplays} from './replay.mjs';

function log(rows, prefix = '', session = 'test-session') {
  return rows.map(({match = 2, second = 0, ...row}, index) =>
    prefix + JSON.stringify({schema:1, session, match, seq:index + 1, second, ...row})).join('\n');
}

test('reads mixed JSONL and console records and joins score pages and later displays by calculation', () => {
  const start = log([
    {event:'match_start', own:'Warden', training:false, client:6895, build:'0.5.2-test'},
    {event:'lineup', own:'Warden', enemies:['Bebop', 'Lady Geist']},
    {event:'calculation', id:1, mode:'live', minute:null, ownSouls:0, damageMix:{spirit:.75}},
    {event:'scores', calculation:1, scope:'team', offset:1, rows:[['upgrade_colossus',4,4.064,6400,'saving']]},
    {event:'scores', calculation:1, scope:'1', offset:0, rows:[['upgrade_counterspell',3,2.52,3200,'saving']]},
    {event:'scores', calculation:1, scope:'team', offset:0, rows:[['upgrade_self_bubble',18,18.182,6400,'saving']]},
  ]);
  const later = log([
    {seq:7, event:'calculation', id:2, second:126, minute:2, mode:'fallback', error:'private console payload'},
    {seq:8, event:'display', calculation:1, second:127, view:'team', budget:6400, slot:'best',
      cards:[['upgrade_self_bubble',82]]},
    {seq:9, event:'display', calculation:1, second:127, view:'heroes', budget:3200, slot:'1',
      cards:[['upgrade_counterspell',35]]},
    {seq:10, event:'match_end', second:130},
  ], '12/02 22:20:01 [PanoramaScript] [CounterItemsTelemetry] ');
  const [replay] = parseReplays('\uFEFFstartup noise\n{bad json\n' + start + '\n' + later);
  assert.equal(replay.key, 'test-session/2');
  assert.equal(replay.own, 'Warden');
  assert.equal(replay.client, 6895);
  assert.equal(replay.build, '0.5.2-test');
  assert.equal(replay.lastSecond, 130);
  const [countdown, laterFrame] = replay.frames;
  assert.equal(countdown.minute, null);
  assert.equal(countdown.second, 0);
  assert.equal(countdown.input.minute, 0);
  assert.equal(countdown.input.own.souls, 0);
  assert.equal(countdown.input.scenarioCount, 12);
  assert.deepEqual(countdown.damageMix, {spirit:.75});
  assert.deepEqual(countdown.recorded.team, [
    ['upgrade_self_bubble',18,18.182,6400,'saving'],
    ['upgrade_colossus',4,4.064,6400,'saving'],
  ]);
  assert.deepEqual(countdown.recorded.bySlot, [[['upgrade_counterspell',3,2.52,3200,'saving']], []]);
  assert.deepEqual(countdown.recorded.displays, [
    {second:127, view:'team', budget:6400, slot:'best', cards:[['upgrade_self_bubble',82]]},
    {second:127, view:'heroes', budget:3200, slot:'1', cards:[['upgrade_counterspell',35]]},
  ]);
  assert.equal(laterFrame.mode, 'fallback');
  assert.deepEqual(laterFrame.recorded.displays, []);
  assert.doesNotMatch(JSON.stringify(replay), /private console payload/);
});

test('replays the roster slots and inventory ages captured by each calculation', () => {
  const [{frames:[first, second]}] = parseReplays(log([
    {event:'lineup', own:'Graves', enemies:['Bebop', 'Lady Geist']},
    {event:'inventory', slot:'own', hero:'Graves', items:['upgrade_medic_bullets'], visibility:'partial'},
    {event:'inventory', slot:'1', hero:'Bebop', items:['upgrade_magic_burst'], visibility:'partial'},
    {event:'inventory', slot:'2', hero:'Lady Geist', items:[], visibility:'complete'},
    {event:'calculation', id:1, second:90, ownSouls:800, enemyInventoryAges:[30,0]},
    {event:'lineup', own:'Graves', enemies:['Lady Geist', 'Bebop']},
    {event:'inventory', slot:'2', hero:'Bebop', items:[], visibility:'complete', ageSeconds:4},
    {event:'calculation', id:2, second:null, minute:2, enemyInventoryAges:[null,21]},
  ]));
  assert.deepEqual(first.input.own, {hero:'Graves', items:['upgrade_medic_bullets'], souls:800});
  assert.equal(first.input.minute, 1);
  assert.deepEqual(first.input.enemies, [
    {hero:'Bebop', slot:'1', items:['upgrade_magic_burst'], inventory:'partial', ageSeconds:30},
    {hero:'Lady Geist', slot:'2', items:[], inventory:'complete', ageSeconds:0},
  ]);
  assert.equal(second.second, null);
  assert.equal(second.input.minute, 2);
  assert.deepEqual(second.input.enemies, [
    {hero:'Lady Geist', slot:'1', inventory:'unknown'},
    {hero:'Bebop', slot:'2', items:[], inventory:'complete', ageSeconds:21},
  ]);
});

test('replays only the death revisions available at calculation time and maps unambiguous sources', () => {
  const [replay] = parseReplays(log([
    {event:'lineup', own:'Warden', enemies:['Bebop', 'Lady Geist', 'Bebop']},
    {event:'death', death:1, second:25, sample:'captured', total:300, damage:{spirit:200},
      partial:true, sources:[{hero:'Lady Geist', damage:100}, {hero:'Bebop', damage:200}],
      finishingHit:{hero:'Bebop', ability:'Sticky Bomb', sourceDamage:200, playerName:'private alias'}},
    {event:'death', death:2, second:32, sample:'unavailable', total:null, damage:null, sources:[]},
    {event:'calculation', id:1, second:90, deathIds:[1], deathAges:[60]},
    {event:'death', death:1, second:91, sample:'updated', total:405, damage:{spirit:350},
      sources:[{hero:'Lady Geist', damage:{spirit:100}, total:120}]},
    {event:'calculation', id:2, second:120, deathIds:[1], deathAges:[90]},
  ]));
  assert.deepEqual(replay.frames[0].input.deaths, [
    {id:1, ageSeconds:60, total:300, damage:{spirit:200}, partial:true, sources:[{slot:'2', total:100}]},
  ]);
  assert.deepEqual(replay.frames[1].input.deaths, [
    {id:1, ageSeconds:90, total:405, damage:{spirit:350}, partial:false,
      sources:[{slot:'2', total:120, damage:{spirit:100}}]},
  ]);
  assert.deepEqual(replay.frames[1].deathIds, [1]);
  assert.deepEqual(replay.deaths.map(({id,sample})=>[id,sample]), [[1,'updated'],[2,'unavailable']]);
  assert.doesNotMatch(JSON.stringify(replay), /private alias/);
});

test('separates repeated match and calculation IDs across sessions and accepts incomplete captures', () => {
  const capture = log([
    {event:'inventory', slot:'2', hero:'Bebop', visibility:'unknown'},
    {event:'inventory', slot:'1', hero:'Lady Geist', visibility:'unknown'},
    {event:'calculation', id:1, own:'Warden', second:84, minute:1},
    {event:'calculation', id:1, own:'Warden', second:1, minute:0, match:3},
  ]);
  const other = log([
    {event:'match_start', own:'Haze', training:true},
    {event:'calculation', id:1, second:7, minute:0},
    {event:'display', calculation:1, view:'team', budget:6400, slot:'best', cards:[['upgrade_rupture',60]]},
  ], '', 'second-session');
  const [first, next, isolated] = parseReplays(capture + '\n' + other);
  assert.equal(first.key, 'test-session/2');
  assert.deepEqual(first.frames[0].input.enemies.map(enemy=>enemy.hero), ['Lady Geist','Bebop']);
  assert.equal(next.key, 'test-session/3');
  assert.equal(next.frames[0].second, 1);
  assert.equal(isolated.key, 'second-session/2');
  assert.equal(isolated.training, true);
  assert.equal(isolated.own, 'Haze');
  assert.equal(isolated.frames[0].recorded.displays.length, 1);
  assert.equal(first.frames[0].recorded.displays.length, 0);
});
