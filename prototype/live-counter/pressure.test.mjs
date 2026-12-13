import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildThreats} from './threats.mjs';
import {normalizeSnapshot} from './model.mjs';
import {createBuyerFit, inferRole} from './buyer.mjs';

const catalog = JSON.parse(readFileSync(new URL('../../data/catalog.json', import.meta.url), 'utf8'));
const own = {hero:'Ivy'};
const model = (enemies, deaths = []) => buildThreats(normalizeSnapshot({minute:25, own, enemies, deaths}), catalog);

test('role transitions require a pair, and stale items cannot change the enemy role', () => {
  for (const [items, role] of [
    [['Majestic Leap','Unstoppable'],'initiate'],
    [['Shadow Weave','Veil Walker'],'pick'],
    [['Greater Expansion','Alchemical Fire'],'zone'],
  ]) {
    assert.equal(inferRole('Ivy','late',items),role);
    assert.equal(inferRole('Ivy','late',items.slice(1)),'support');
  }
  const enemy = {hero:'Wraith', items:['Crushing Fists','Lifestrike']};
  const fresh = model([enemy]).enemies[0];
  const stale = model([{...enemy, ageSeconds:360}]).enemies[0];
  assert.equal(fresh.buildStyle,'melee');
  assert.equal(fresh.role,'frontline');
  assert.equal(stale.buildStyle,null);
  assert.equal(stale.role,'carry');
  assert.equal(model([{hero:'Haze',items:['Spirit Burn','Boundless Spirit']}]).enemies[0].buildStyle,'spirit');
});

test('separate attacker and channel totals only affect participants when the recap is fully attributed', () => {
  const enemies = [{hero:'Haze',slot:'a'},{hero:'Wraith',slot:'b'}];
  const result = model(enemies, [{id:'first',ageSeconds:120,sources:[{slot:'a',total:1000}],damage:{spirit:1000}},
    {id:'old',ageSeconds:600,sources:[{slot:'a',total:200}]}]);
  const [a,b] = result.enemies;
  assert.equal(result.deathHistory.recentCount,1);
  assert.equal(a.latestDeathAgeSeconds,120);
  assert.ok(a.deathChannelWeight > 0);
  assert.equal(b.latestDeathAgeSeconds,null);
  assert.equal(b.deathChannelWeight,0);
  assert.deepEqual(b.distribution,model(enemies).enemies[1].distribution);
});

test('relative spending ignores unspent money and incomplete or old observations', () => {
  const enemies = ['Haze','Wraith','Abrams','Rem','Kelvin'].map((hero,i) => ({
    hero, items:[i === 0 ? 'Lucky Shot' : 'Metal Skin'], inventory:i === 3 ? 'partial' : 'complete',
    souls:40000, ageSeconds:i === 4 ? 90 : 0,
  }));
  const result = model(enemies).enemies;
  assert.deepEqual(result.map(e => e.economyRatio),[2,1,1,null,null]);
  const baseline = model(enemies.slice(0,2)).enemies[0];
  assert.equal(baseline.economyRatio,null);
  assert.ok(result[0].pressure > baseline.pressure);
  assert.equal(result[0].imputedCost,0);
});

test('only an extra manual activation adds execution cost', () => {
  const buyer = buildThreats({own:{...own, items:['Guardian Ward','Healing Nova','Counterspell']}},catalog).own;
  assert.deepEqual(buyer.activeItems,['Guardian Ward','Healing Nova']);
  const fit = createBuyerFit();
  const check = (name, replacement) => fit(catalog.items.find(i => i.name === name),{},buyer,24,
    {netCost:3200,consumed:[],replacement}).execution;
  assert.ok(check('Metal Skin') < 1);
  assert.equal(check('Metal Skin','Healing Nova'),1);
  assert.equal(check('Bullet Resilience'),1);
});
