import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { analyzeMatch, normalizeSnapshot, scoreScenarios } from './model.mjs';
import { offensiveStats } from './threats.mjs';

const example = name => JSON.parse(readFileSync(new URL(`./examples/${name}.json`, import.meta.url), 'utf8'));
const {heroes:catalogHeroes} = JSON.parse(readFileSync(new URL('../../data/catalog.json', import.meta.url), 'utf8'));
const build = (mode, overrides = {}) => ({
  minute: 21,
  own: {hero: 'Drifter', health: 1000, maxHealth: 1200, souls: 6400, freeSlots: 2},
  enemies: [{slot: 'wraith', hero: 'Wraith'}],
  candidates: ['Bullet Resilience', 'Spirit Resilience'],
  scenarios: [{weight: 1, events: [
    {source: 'wraith', kind: 'attack', time: 3, channel: mode, damage: 580},
  ]}],
  ...overrides,
});

test('scores retain quiet probability, importance and losses on one bounded scale', () => {
  const outcomes = [
    {probability: .6, importance: 1, baseline: 0, candidate: .65},
    {probability: .25, importance: 1, baseline: 0, candidate: .1},
  ];
  assert.equal(Math.round(scoreScenarios(outcomes)), 42);
  assert.equal(Math.round(scoreScenarios([{...outcomes[0], candidate: .15}, outcomes[1]])), 12);
  assert.equal(Math.round(scoreScenarios([...outcomes, {probability: .15, importance: .5, baseline: 1, candidate: 0}])), 34);
  assert.equal(scoreScenarios([{probability: 1, importance: 1, baseline: 1, candidate: 0}]), 0);
});

test('identical picks and different damage channels switch the leading defense', () => {
  const weapon = analyzeMatch(build('bullet'));
  const spirit = analyzeMatch(build('spirit'));
  assert.equal(weapon.team[0].name, 'Bullet Resilience');
  assert.equal(spirit.team[0].name, 'Spirit Resilience');
  assert.ok(weapon.team[0].score > 0 && spirit.team[0].score > 0);
});

test('resistance earns credit for health saved above the hero’s unequipped maximum', () => {
  const result = analyzeMatch({minute:28, own:{hero:'Warden', maxHealth:1000, items:['Fortitude']},
    enemies:[{hero:'Haze',slot:'haze'}], candidates:['Bullet Resilience','Spirit Resilience'],
    scenarios:[{id:'burst',duration:3,events:[{time:1,kind:'attack',source:'haze',channel:'bullet',delivery:'gun',damage:200}]}],
  }, {review:true});
  const {before, after} = result.review.items.find(item => item.key === 'upgrade_improved_bullet_armor').outcomes[0];
  assert.equal(before.health,1175);
  assert.equal(after.health,1245);
  assert.equal(result.byBudget[3200].team[0]?.name,'Bullet Resilience');
  assert.ok(Math.abs(result.team[0].combatScore - 18 * 70 / 1375) < 1e-10);
  assert.equal(result.team.find(item => item.name === 'Spirit Resilience').scoreExact,0);
});

test('a short exchange counts time when Ethereal Shift prevents the buyer from acting', () => {
  const result = analyzeMatch({minute:0, own:{hero:'Warden', maxHealth:1000},
    enemies:[{hero:'Bebop', slot:'bebop'}], candidates:['Ethereal Shift'],
    scenarios:[{id:'one-hit',duration:8,events:[{time:2,kind:'attack',source:'bebop',
      channel:'spirit',damage:100,burst:true,cueLead:1,cueReliability:1}]}],
  }, {review:true});
  const outcome = result.review.items[0].outcomes[0];
  assert.equal(outcome.after.damageTaken, 0);
  assert.equal(outcome.after.actionBlockedSeconds, 4);
  assert.ok(outcome.gain < 0);
  assert.equal(result.team[0].scoreExact, 0);
});

test('Colossus only contributes its permanent damage bonus to baseline pressure', () => {
  const {items} = JSON.parse(readFileSync(new URL('../../data/catalog.json', import.meta.url), 'utf8'));
  const colossus = offensiveStats(items.find(item => item.key === 'upgrade_colossus'));
  assert.equal(colossus.weaponDamage, 15);
  assert.equal(colossus.meleeDamage, 0);
});

test('a real purchase snapshot changes both inferred threats and estimated protection', () => {
  const a = analyzeMatch(example('weapon'));
  const b = analyzeMatch(example('spirit'));
  assert.ok(a.threats[0].distribution.bullet > b.threats[0].distribution.bullet);
  assert.ok(a.threats[0].distribution.spirit < b.threats[0].distribution.spirit);
  const score = (result, item) => result.team.find(entry => entry.name === item).scoreExact;
  assert.ok(score(a, 'Bullet Resilience') > score(b, 'Bullet Resilience'));
  assert.ok(score(a, 'Spirit Resilience') < score(b, 'Spirit Resilience'));
  assert.deepEqual(analyzeMatch(example('weapon')), a);
});

test('visible Spirit spending powers real bomb hits that can trigger Spellbreaker', () => {
  const items = ['Boundless Spirit', 'Mystic Reverb', 'Tankbuster'];
  const run = gear => analyzeMatch({minute:2, scenarioCount:12, own:{hero:'Warden'},
    enemies:['Bebop', 'Lady Geist'].map(hero => ({hero, items:gear, inventory:'partial'})),
    candidates:['Spellbreaker'],
  }, {review:true});
  const geared = run(items);
  assert.ok(geared.threats.every(actor => actor.stats.spiritPower === 30 && actor.stats.spiritInvestment === 66));
  const gearsByHero = [['Bebop', 'Sticky Bomb', 1.5], ['Lady Geist', 'Essence Bomb', 1.3]];
  const empty = run([]);
  for (const [hero, ability, scale] of gearsByHero) {
    const definition = catalogHeroes.find(entry => entry.name === hero).abilities.find(entry => entry.name === ability);
    const base = Number(definition.properties.Damage.value);
    const hits = result => result.review.scenarios.flatMap(scenario => scenario.events.filter(event =>
      event.kind === 'attack' && event.target === 'self' && event.hero === hero && event.ability === ability));
    const blasts = hits(geared);
    assert.ok(blasts.length > 0, ability);
    assert.ok(blasts.every(event => event.damage === base + 96 * scale && event.spiritPowerScaling === scale), ability);
    const baseHits = hits(empty);
    assert.ok(baseHits.length > 0 && baseHits.every(event => event.damage < 175), ability);
    assert.ok(geared.team[0].actions.some(action => action.type === 'damage-reduced' &&
      action.ability === ability && action.hero === hero), ability);
  }
  assert.ok(!empty.team[0].actions.some(action => action.type === 'damage-reduced'));
});

test('visible innate armor changes enemy resistance, while active-only armor stays off', () => {
  const own = {hero:'Mina'};
  const enemy = {hero:'Wraith',items:['Bullet Resilience','Enchanter\'s Emblem','Fury Trance'],inventory:'partial'};
  const run = options => analyzeMatch({own,enemies:[{...enemy,...options}],candidates:['Spirit Resilience']}).threats[0].resistances;
  assert.ok(Math.abs(run().bullet - .35) < 1e-10);
  assert.ok(Math.abs(run().spirit - .18) < 1e-10);
  assert.equal(run({resistances:{bullet:.5}}).bullet,.5);
  assert.ok(Math.abs(run({resistances:{bullet:.5}}).spirit - .18) < 1e-10);
});

test('a late purchase with higher exact benefit survives the rounded-score price tie', () => {
  const result = analyzeMatch({own:{hero:'Wraith'},enemies:[{hero:'Haze'}],minute:24,scenarioCount:12,
    candidates:['Bullet Resilience','Plated Armor']});
  const [first, second] = result.byBudget[6400].team;
  assert.equal(first.score,second.score);
  assert.equal(first.name,'Plated Armor');
  assert.ok(first.scoreExact > second.scoreExact);
  assert.deepEqual(result.byBudget[3200].team.map(item=>item.name),['Bullet Resilience']);
});

test('tracking a mobile opponent adds a small actionable score even below one displayed point', () => {
  const result = analyzeMatch({own:{hero:'Mina',role:'zone'},enemies:[{hero:'Apollo'}],
    candidates:['Slowing Hex','Vortex Web'],minute:25,scenarioCount:12});
  for (const name of ['Slowing Hex','Vortex Web']) {
    const item = result.team.find(row => row.name === name);
    assert.ok(item?.combatScore >= .1 && item.combatScore < 1);
    assert.equal(result.byBudget[6400].team.includes(item), item.scoreExact >= .1);
    assert.ok(item.actions.some(action => action.type === 'threat-stopped' && action.ability === 'Flawless Advance'));
  }
});

test('component credit works in a full inventory, while a standalone item needs a slot', () => {
  const result = analyzeMatch(build('spirit', {
    own: {hero: 'Drifter', health: 1000, maxHealth: 1200, souls: 5500, freeSlots: 0, items: ['Debuff Reducer']},
    candidates: ['Spellbreaker', 'Counterspell'],
  }));
  const upgrade = result.team.find(item => item.name === 'Spellbreaker');
  const standalone = result.team.find(item => item.name === 'Counterspell');
  assert.equal(upgrade.netCost, 4800);
  assert.deepEqual(upgrade.upgradeFrom, ['Debuff Reducer']);
  assert.equal(upgrade.status, 'available');
  assert.equal(standalone.status, 'slot-blocked');
  assert.ok(!result.byBudget[6400].buyNow.some(item => item.key === standalone.key));
});

test('inventory uses stable slots, and unknown items lower the certainty of the snapshot', () => {
  const snapshot = normalizeSnapshot({own: {hero: 'Хейз'}, enemies: [
    {slot: 1, hero: 'Abrams', inventory: 'complete', items: ['UNKNOWN']},
    {slot: 2, hero: 'Abrams', inventory: 'complete', items: ['Fortitude']},
  ]});
  assert.equal(snapshot.own.hero, 'Haze');
  assert.deepEqual(snapshot.enemies.map(enemy => [enemy.slot, enemy.hero, enemy.inventory]),
    [['1', 'Abrams', 'partial'], ['2', 'Abrams', 'complete']]);
  assert.deepEqual(snapshot.enemies[0].unknownItems, ['UNKNOWN']);
  assert.throws(() => normalizeSnapshot({own: {hero: 'Haze'}, enemies: [{slot: 1, hero: 'Abrams'}, {slot: 1, hero: 'Lash'}]}), /уникальный/);
});

test('manual Counterspell scenarios separate readable spells from close reaction deadlines', () => {
  const result = analyzeMatch(example('counterspell'));
  const contribution = hero => result.byHero.find(entry => entry.hero === hero).byBudget[6400]
    .find(item => item.name === 'Counterspell')?.score ?? 0;
  assert.ok(contribution('Infernus') > contribution('Vindicta'));
  assert.ok(result.byHero.every(hero => hero.byBudget[6400].length <= 4));
});

test('empty training returns no choices and the input need not contain enemies', () => {
  const result = analyzeMatch({own: {hero: 'Drifter'}});
  assert.deepEqual(result.team, []);
  assert.deepEqual(result.byHero, []);
  assert.equal(result.scenarioCount, 0);
});

test('a quiet outcome keeps its probability and a linked attack is preserved by hero', () => {
  const input = build('spirit', {candidates: ['Counterspell'], enemies: [{slot: 'bebop', hero: 'Bebop'}, {slot: 'haze', hero: 'Haze'}],
    scenarios: [{id: 'hook', probability: .25, importance: .8, contributors: ['bebop', 'haze'], duration: 5, events: [
      {time: 1, kind: 'attack', source: 'bebop', ability: 'Hook', impactId: 'hook', cueLead: .6,
        cueReliability: 1, parryable: true, damage: 20, channel: 'spirit'},
      {time: 1.4, kind: 'attack', source: 'haze', requiresImpactId: 'hook', damage: 1400, channel: 'bullet'},
    ]}]});
  const result = analyzeMatch(input);
  const individual = result.byHero[0].byBudget[3200][0];
  assert.ok(result.team[0].scoreExact > 0);
  assert.equal(result.byHero[0].encounterProbability, .25);
  assert.equal(result.byHero[1].byBudget[3200][0].score, individual.score);
  assert.equal(result.team[0].scoreExact, individual.scoreExact * .25);
  assert.equal(result.byBudget[3200].team[0].score, result.byBudget[6400].team[0].score);
  assert.throws(() => analyzeMatch({...input, scenarios: [...input.scenarios, {...input.scenarios[0], id: 'bad', probability: .8}]}), /Сумма вероятностей/);
});

test('fresh personal summaries change the threat mix and duplicate episodes are idempotent', () => {
  const input = example('weapon');
  const row = {id: 'fight-1', slot: 'wraith', damage: {spirit: 1000}, ageSeconds: 0};
  const fresh = analyzeMatch({...input, observations: [row]});
  const stale = analyzeMatch({...input, observations: [{...row, ageSeconds: 1800}]});
  assert.ok(fresh.threats[0].distribution.spirit > stale.threats[0].distribution.spirit);
  assert.equal(fresh.threats[0].observationWeight, .25);
  assert.deepEqual(analyzeMatch({...input, observations: [{...row, ageSeconds: 120}, row, row]}), fresh);
});

test('recent lethal damage changes shopping priorities and gradually loses weight', () => {
  const snapshot = {minute:24, scenarioCount:32, own:{hero:'Mina'}, enemies:[{hero:'Infernus', slot:'inferno'}],
    candidates:['Spirit Shielding', 'Weapon Shielding', 'Bullet Resilience', 'Spirit Resilience', 'Metal Skin', 'Dispel Magic']};
  const deaths = Array.from({length:5}, (_, index) => ({
    id:index, ageSeconds:index * 30, total:1000, damage:{spirit:930, weapon:70}, sources:[],
  }));
  const baseline = analyzeMatch(snapshot);
  const one = analyzeMatch({...snapshot, deaths:deaths.slice(0, 1)});
  const fresh = analyzeMatch({...snapshot, deaths});
  const stale = analyzeMatch({...snapshot, deaths:deaths.map(death => ({...death, ageSeconds:death.ageSeconds + 1800}))});
  const score = (result, item) => result.team.find(row => row.name === item).scoreExact;
  assert.ok(fresh.threats[0].distribution.spirit > one.threats[0].distribution.spirit);
  assert.ok(one.threats[0].deathChannelWeight > stale.threats[0].deathChannelWeight);
  assert.ok(score(fresh, 'Spirit Shielding') > score(baseline, 'Spirit Shielding'));
  assert.ok(score(fresh, 'Bullet Resilience') < score(baseline, 'Bullet Resilience'));
  assert.equal(fresh.deathHistory.count, 5);
  assert.equal(fresh.deathHistory.channels.weapon, .07);
  assert.deepEqual(analyzeMatch({...snapshot, deaths:[...deaths, deaths[0]]}).team, fresh.team);
});

test('source-only recaps change exposure without inventing damage types or multiple deaths', () => {
  const snapshot = {minute:24, own:{hero:'Mina'}, candidates:['Spirit Resilience'],
    enemies:[{hero:'Wraith', slot:'gun'}, {hero:'Seven', slot:'spirit'}]};
  const baseline = analyzeMatch(snapshot);
  const report = {id:1, total:1000, partial:true, sources:[{slot:'gun', total:600}, {slot:'spirit', total:400},
    {slot:'gun', total:600}]};
  const result = analyzeMatch({...snapshot, deaths:[report]});
  assert.equal(result.deathHistory.count, 1);
  assert.equal(result.deathHistory.channels, null);
  assert.deepEqual(result.threats.map(threat => threat.distribution), baseline.threats.map(threat => threat.distribution));
  assert.ok(result.threats[0].deathFocus > result.threats[1].deathFocus);
  assert.ok(result.threats.every(threat => threat.deaths === 1 && threat.deathFocus > 0 && threat.deathChannelWeight === 0));
});

test('Spirit Burn is a 6400 option when the buyer can reach the threshold against a healing target', () => {
  const enemy = {hero:'Victor',slot:'victor',health:2100,maxHealth:3400};
  const snapshot = {minute:25,own:{hero:'Seven'},enemies:[enemy],candidates:['Spirit Burn','Healbane']};
  const hit = (time,channel) => ({time,kind:'output',source:'own',targetSource:'victor',channel,damage:280});
  const heals = [2,3,5].map(time=>({time,kind:'heal',source:'victor',target:'enemy',amount:450}));
  const run = channel => analyzeMatch({...snapshot,scenarios:[{id:'healing-under-focus',duration:8,
    events:[hit(0,channel),hit(1,channel),...heals]}]});
  const spirit = run('spirit');
  assert.ok(spirit.byBudget[6400].team.some(item=>item.name==='Spirit Burn' &&
    item.actions.some(action=>action.type==='healing-denied')));
  assert.ok(!spirit.byBudget[3200].team.some(item=>item.name==='Spirit Burn'));
  assert.ok(!run('bullet').byBudget[6400].team.some(item=>item.name==='Spirit Burn'));
});

test('Siphon ranks higher for a gun carry who can stay on a high-health target', () => {
  const snapshot = {minute:23, scenarioCount:28, own:{hero:'Haze'}, enemies:[{hero:'Victor', maxHealth:3000}],
    candidates:['Siphon Bullets']};
  const evaluate = input => analyzeMatch(input).team[0];
  const gun = evaluate(snapshot);
  const spirit = evaluate({...snapshot, own:{hero:'Grey Talon'}});
  const lowHealth = evaluate({...snapshot, enemies:[{hero:'Victor',maxHealth:1400}]});
  assert.ok(gun.score > spirit.score && gun.score > lowHealth.score);
  const contacts = item => item.actions.find(action => action.type === 'health-stolen').expectedCount;
  assert.ok(contacts(gun) > contacts(spirit));
  const result = analyzeMatch(snapshot);
  assert.deepEqual(result.byBudget[3200].team, []);
  assert.equal(result.byBudget[6400].team[0].name,'Siphon Bullets');
});

test('buildup recommendations reflect who keeps the target in sight and hide impossible applications', () => {
  const snapshot = {minute:23, scenarioCount:32, own:{hero:'Haze', items:['Rapid Rounds']},
    enemies:[{hero:'Victor', slot:'target', maxHealth:2400}], candidates:['Toxic Bullets','Inhibitor']};
  const score = (result, item) => result.team.find(row => row.name === item).buildup.activationShare;
  const held = analyzeMatch(snapshot);
  const mobile = analyzeMatch({...snapshot,enemies:[{...snapshot.enemies[0],hero:'Mina'}]});
  const slowGun = analyzeMatch({...snapshot,own:{hero:'Grey Talon'}});
  assert.ok(score(held,'Toxic Bullets') > score(mobile,'Toxic Bullets'));
  assert.ok(score(held,'Toxic Bullets') > score(slowGun,'Toxic Bullets'));
  assert.ok(score(mobile,'Inhibitor') > score(mobile,'Toxic Bullets'));
  assert.ok(held.byBudget[3200].team.some(item => item.name === 'Toxic Bullets'));
  assert.ok(!held.byBudget[3200].team.some(item => item.name === 'Inhibitor'));
  const noContact = analyzeMatch({...snapshot, scenarios:[{id:'target-out-of-sight', duration:4,
    events:[{time:2, kind:'attack',source:'target',channel:'bullet',damage:1000}]}]});
  assert.equal(score(noContact,'Inhibitor'),0);
  assert.equal(noContact.byBudget[6400].team.length,0);
});

test('an explicit sale affects affordability and losing the previous effect is simulated', () => {
  const snapshot = build('bullet', {candidates: ['Spirit Resilience'],
    own: {hero: 'Drifter', health: 1000, maxHealth: 1200, items: ['Bullet Resilience'], replace: 'Bullet Resilience',
      freeSlots: 0, souls: 1800, sellCredit: 1600}});
  const result = analyzeMatch(snapshot).team[0];
  assert.equal(result.status, 'available');
  assert.equal(result.walletCost, 1600);
  assert.equal(result.score, 0);
  assert.ok(result.net < 0);
});

test('selling a damage item reduces generated outgoing pressure in the replacement scenario', () => {
  const own = {hero: 'Wraith', health: 1600, maxHealth: 1800, style: 'gun', items: ['Glass Cannon'], souls: 5000};
  const snapshot = {minute: 22, scenarioCount: 12, own, candidates: ['Spirit Resilience'],
    enemies: [{hero: 'Haze', inventory: 'complete', items: ['Lucky Shot', 'Burst Fire']}]};
  const freeSlot = analyzeMatch({...snapshot, own: {...own, freeSlots: 1}}).team[0];
  const sale = analyzeMatch({...snapshot, own: {...own, freeSlots: 0, replace: 'Glass Cannon'}}).team[0];
  assert.ok(freeSlot.net > sale.net);
  assert.equal(sale.score, 0);
});

test('review contains every evaluated contribution with the same scores as the regular result', () => {
  const input = build('spirit', {scenarios:[
    {id:'hit', probability:.6, importance:.9, events:[{time:1, kind:'attack', source:'wraith', channel:'spirit', damage:1000}]},
    {id:'no-hit', probability:.15, events:[]},
  ]});
  const audited = analyzeMatch(input, {review:true});
  assert.deepEqual(audited.team, analyzeMatch(input).team);
  assert.equal(audited.review.quietProbability, .25);
  assert.equal(audited.review.items.length, 2);
  for (const row of audited.review.items) {
    assert.deepEqual(row.outcomes.map(outcome => outcome.id), ['hit','no-hit']);
    assert.equal(row.outcomes[1].points, 0);
    assert.equal(row.net, row.outcomes.reduce((sum, row) => sum + row.points, 0));
    assert.ok(row.outcomes[0].before.actions && row.outcomes[0].after.actions);
  }
});

test('Cheat Death shop value ignores temporary health, cooldown, and scripted escape timing', () => {
  const snapshot = {minute:24, own:{hero:'Mina', souls:6400, freeSlots:1}, enemies:[{hero:'Haze', slot:'haze'}],
    candidates:['Cheat Death']};
  const evaluate = input => analyzeMatch(input, {review:true});
  const baseline = evaluate(snapshot);
  const changed = evaluate({...snapshot, own:{...snapshot.own, health:1, maxHealth:1100, cooldowns:{'Cheat Death':80},
    escapeRoutes:[{readyAt:6.95}], escape:{ready:false}},
    scenarios:[{id:'lethal-hit', retreatAt:0, events:[{time:.5, kind:'attack', source:'haze', damage:2500, channel:'bullet'}]}]});
  assert.deepEqual(changed.team, baseline.team);
  assert.deepEqual(changed.review.items, baseline.review.items);
  assert.equal(baseline.team[0].matchup.windowSeconds, 4.5);
  assert.equal(baseline.team[0].matchup.escapeAbility, 'Sanguine Retreat');
  assert.ok(baseline.team[0].score > 0);
  assert.equal(baseline.byBudget[3200].team.length, 0);
  assert.equal(baseline.byBudget[6400].buyNow[0].name, 'Cheat Death');
  assert.equal(evaluate({...snapshot, own:{...snapshot.own, items:['Cheat Death']}}).team.length, 0);
});

test('Cheat Death favors escape tools and accounts for opponents who can catch or stop them', () => {
  const snapshot = {minute:24, own:{hero:'Mina'}, enemies:[{hero:'Haze'}], candidates:['Cheat Death']};
  const evaluate = input => analyzeMatch(input);
  const loneHaze = evaluate(snapshot).team[0];
  const slowEscape = evaluate({...snapshot, own:{hero:'Seven'}}).team[0];
  assert.ok(loneHaze.score > slowEscape.score);
  const reinforcement = evaluate({...snapshot, enemies:[...snapshot.enemies, {hero:'Drifter'}, {hero:'Dynamo'}]});
  const row = reinforcement.team[0];
  assert.ok(row.score < loneHaze.score);
  assert.equal(row.matchup.pursuit.hero, 'Drifter');
  assert.equal(row.matchup.lockdown.hero, 'Dynamo');
  assert.equal(reinforcement.byHero[0].byBudget[6400][0].score, loneHaze.score);
  const hex = evaluate({...snapshot, enemies:[{hero:'Haze', items:['Slowing Hex']}]}).team[0];
  assert.ok(hex.score < loneHaze.score);
  assert.equal(hex.matchup.lockdown.ability, 'Slowing Hex');
  const wraith = evaluate({...snapshot, own:{hero:'Wraith'}, enemies:[{hero:'Vindicta'}]}).team[0];
  assert.equal(wraith.matchup.pursuit, null);
});

test('each enemy gets its own primary matchup within the twelve shop scenarios', () => {
  const enemies = ['Haze','Calico','Kelvin','Vyper','Abrams','Dynamo'].map((hero, index) => ({hero, slot:String(index + 1)}));
  const result = analyzeMatch({minute:25, scenarioCount:12, own:{hero:'Wraith'}, enemies,
    candidates:['Bullet Resilience']}, {review:true});
  const scenarios = result.review.scenarios;
  assert.equal(scenarios.length, 12);
  for (const {slot} of enemies) {
    const source = `enemy:${slot}`;
    const focused = scenarios.filter(scenario => scenario.focusSource === source);
    assert.ok(focused.length > 0);
    assert.ok(focused.every(scenario => scenario.events.some(event => event.kind === 'output' && event.targetSource === source)));
    assert.ok(focused.every(scenario => scenario.events.some(event => event.kind === 'attack' && event.source === source && event.target === 'self')));
    assert.ok(Math.abs(result.byHero.find(hero => hero.slot === slot).encounterProbability -
      focused.reduce((sum, scenario) => sum + scenario.probability, 0)) < 1e-10);
  }
});

test('scenario evidence keeps delivery, effect chains and paired damage packets separate', () => {
  const result = analyzeMatch({minute:22, scenarioCount:8, own:{hero:'Mina'}, candidates:['Counterspell'],
    enemies:['Holliday','Deadman Danny','Paradox','Infernus','Rem','Vindicta'].map(hero => ({hero}))}, {review:true});
  const events = result.review.scenarios.flatMap(scenario => scenario.events);
  const crackshot = events.find(event => event.ability === 'Crackshot');
  assert.equal(crackshot.channel, 'bullet');
  assert.equal(crackshot.scalingBasis, 'spirit-power');
  const chimera = result.review.scenarios[0].events.filter(event => event.ability?.startsWith('Chimera Mk1'));
  assert.deepEqual(new Set(chimera.map(event => event.channel)), new Set(['bullet','spirit']));
  assert.equal(new Set(chimera.map(event => event.impactId)).size, 1);
  assert.ok(chimera.every(event => event.parryable));
  const carbine = events.find(event => event.ability === 'Kinetic Carbine');
  assert.equal(carbine.delivery, 'gun');
  assert.equal(carbine.channel, 'spirit');
  assert.ok(events.some(event => event.ability === 'Paradoxical Swap' && event.requiresImpactId === carbine.impactId));
  const burns = events.filter(event => event.ability === 'Afterburn');
  assert.ok(burns.some(event => event.application && event.applicationDelivery === 'gun'));
  assert.ok(burns.some(event => !event.application && event.cleanseable));
  assert.ok(events.some(event => event.ability === 'Naptime wake' && event.effectId));
  assert.ok(events.some(event => event.ability === 'Assassinate' && event.lowHealthThreshold > 0));
});
