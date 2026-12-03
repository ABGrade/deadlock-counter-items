import assert from 'node:assert/strict';
import test from 'node:test';
import { emptySnapshot, scenarioFile, readScenario, prepareSnapshot, referencesToEnemy } from './build/lab-situation.mjs';
import { analyzeMatch } from './model.mjs';

test('a situation file round-trips editable timelines, two alternatives at one minute, and advanced event fields', () => {
  const first = emptySnapshot('Victor');
  first.minute = 12.5;
  first.enemies.push({hero:'Bebop', slot:'b', inventory:'complete', items:[]});
  first.scenarios = [{id:'aura', duration:8, events:[{time:3, kind:'output', source:'own', target:'enemy',
    targetSource:'b', channel:'spirit', damage:42, appliedAt:.5, persistsAfterCaster:true}]}];
  const second = structuredClone(first);
  second.scenarios[0].events[0].damage = 15;
  const encoded = scenarioFile('Два варианта', [first, second]);
  const decoded = readScenario(encoded);
  assert.equal(decoded.title,'Два варианта');
  assert.deepEqual(decoded.snapshots,[first,second]);
});

test('single-model JSON is supported and assigns missing slots without overwriting explicit ones', () => {
  const {snapshots:[value]} = readScenario(JSON.stringify({own:{hero:'Haze'},
    enemies:[{hero:'Seven'}, {slot:'1',hero:'Bebop'}]}));
  assert.equal(value.minute,18);
  assert.deepEqual(value.enemies.map(enemy=>enemy.slot),['2','1']);
  assert.throws(() => prepareSnapshot({own:{hero:'Haze'},enemies:[{slot:'ally',hero:'Bebop'}]}), /слот/);
});

test('deleting a slot with links can be prevented across events, observations, and ally responses', () => {
  const draft = {focusSlot:'b',
    scenarios:[{events:[{source:'enemy:b',targetSource:'d'}]}],
    observations:[{slot:'b'}], deaths:[{sources:[{slot:'b'}]}],
    encounter:{allyResponses:[{slot:'b'}]}};
  assert.deepEqual(referencesToEnemy(draft,'b'),['цель расчёта','события боя','прошлый урон','сводки смерти','действия союзников']);
  assert.deepEqual(referencesToEnemy(draft,'unrelated'),[]);
});

test('enemy style overrides and a timed retreat reach the battle simulation', () => {
  const input = {
    minute:14,
    own:{hero:'Haze', parryCooldown:7, escapeRoutes:[{name:'В укрытие', kind:'movement', travelTime:.3, success:1}]},
    enemies:[{hero:'Bebop', slot:'b', style:'spirit', role:'support'}],
    candidates:['Spellbreaker'],
    scenarios:[{id:'leave', duration:5, retreatAt:1, escapeRoll:0, events:[
      {time:3, kind:'attack', source:'b', channel:'spirit', damage:500},
    ]}],
  };
  const result = analyzeMatch(input, {review:true});
  assert.equal(result.threats[0].role,'support');
  assert.ok(result.threats[0].distribution.spirit > .7);
  const before = result.review.items[0].outcomes[0].before;
  assert.equal(before.escaped,true);
  assert.equal(before.damageTaken,0);
});
