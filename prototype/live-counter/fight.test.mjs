import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { simulateFight } from './fight.mjs';
import { itemEffects } from './mechanics.mjs';

const {items} = JSON.parse(readFileSync(new URL('../../data/catalog.json', import.meta.url), 'utf8'));
const effect = name => itemEffects(items.find(item => item.name === name));
const own = {health: 1000, maxHealth: 1350, role: 'carry', reaction: {median: .25, sigma: .05, anticipation: 0}};

function attack(time, fields) {
  return {time, kind: 'attack', source: 'enemy:1', target: 'self', channel: 'spirit', damage: 100, ...fields};
}

function shot(time, fields) {
  return {time, kind:'output', source:'own', targetSource:'enemy:1', channel:'bullet', delivery:'gun', damage:10, distance:15, ...fields};
}

test('Plated Armor deflects ordinary bullets and separately blocks their effects', () => {
  const plated = effect('Plated Armor');
  assert.ok(plated);
  const events = [attack(1,{channel:'bullet',delivery:'gun',roll:.1}),
    attack(2,{channel:'bullet',delivery:'gun',roll:.9}),
    attack(3,{channel:'bullet',delivery:'ability',abilityDamage:true,roll:.1}),
    attack(4,{delivery:'gun',weaponProc:true,roll:.1}),
    attack(5,{delivery:'gun',weaponProc:true,roll:.9}),
    attack(6,{roll:.1})];
  const result = simulateFight({events,duration:7},own,[plated]);
  assert.equal(result.damageTaken,400);
  assert.deepEqual(result.actions.filter(action => action.type === 'bullet-deflected').map(action => action.time),[1,4]);
});

test('Suppressor applies to the enemy hit by Spirit, then only slows their ordinary shots', () => {
  const suppressor = effect('Suppressor');
  assert.ok(suppressor);
  const allyAttack = {channel:'bullet',delivery:'gun',target:'ally'};
  const events = [attack(0,allyAttack),shot(.25,{channel:'spirit',delivery:'spirit'}),
    attack(1,allyAttack),attack(2,{...allyAttack,source:'enemy:2'}),
    attack(3,{...allyAttack,abilityDamage:true}),attack(5,allyAttack)];
  const result = simulateFight({events,duration:6},own,[suppressor]);
  assert.deepEqual(result.actions.filter(action => action.type === 'fire-rate-slowed').map(action => [action.time,Math.round(action.amount)]),[[1,28]]);
});

test('Silencer weakens only its target’s Spirit packets and builds silence per target', () => {
  const silencer = effect('Silencer');
  const events = [shot(0), attack(.1), attack(.2,{source:'enemy:2'}), attack(.3,{channel:'bullet',delivery:'gun'}),
    ...Array.from({length:7},(_,i) => shot(.4+i*.2)), attack(2,{ability:'New cast',delivery:'ability'}),
    attack(2.2,{ability:'Ongoing damage',delivery:'ability',application:false})];
  const result = simulateFight({events,duration:3},own,[silencer]);
  assert.deepEqual(result.actions.filter(action => action.type === 'outgoing-reduced').map(action => [action.time,action.amount]),[[.1,25],[2.2,25]]);
  assert.deepEqual(result.actions.filter(action => action.type === 'threat-stopped').map(action => action.time),[2]);
});

test('Armor Piercer has value from bypassing positive bullet resistance', () => {
  const armorPiercer = effect('Armor Piercer');
  assert.ok(armorPiercer);
  const events = [shot(1,{damage:100,roll:.2}), shot(2,{damage:100,roll:.9}),
    shot(3,{damage:100,channel:'spirit',delivery:'spirit',roll:.1})];
  const run = (resist, effects) => simulateFight({events,enemyHealth:{'enemy:1':{health:1200,resistances:{bullet:resist}}}},own,effects);
  assert.equal(run(.35,[]).damageDealt,230);
  assert.equal(run(.35,[armorPiercer]).damageDealt,265);
  assert.equal(run(0,[armorPiercer]).damageDealt,300);
});

test('Silence Wave stops a new cast while Cursed Relic interrupts an ongoing channel', () => {
  const wave = effect('Silence Wave');
  const curse = effect('Cursed Relic');
  assert.ok(wave && curse);
  const events = [attack(.5,{ability:'Channel',delivery:'ability',channeling:true,sequenceId:'channel',sequenceStart:.5,distance:15,cueLead:0}),
    attack(1.25,{ability:'Channel',delivery:'ability',channeling:true,sequenceId:'channel',sequenceStart:.5,distance:15,cueLead:0}),
    attack(1.5,{ability:'New cast',delivery:'ability',distance:15,cueLead:.2}),
    attack(2,{channel:'bullet',delivery:'gun',distance:15}),
    attack(2.5,{ability:'Earlier cast',delivery:'ability',castTime:.4,distance:15}),
    attack(5,{ability:'Channel',delivery:'ability',channeling:true,sequenceId:'channel',sequenceStart:.5,distance:15,cueLead:0})];
  const run = item => simulateFight({duration:6,events},own,[item]);
  assert.deepEqual(run(wave).actions.filter(action => action.type === 'threat-stopped').map(action => action.time),[1.5]);
  assert.deepEqual(run(curse).actions.filter(action => action.type === 'threat-stopped').map(action => action.time),[1.25,1.5,2,5]);
});

test('Disarming Hex stops the gun but leaves Bullet Dance and already applied damage active', () => {
  const events = [attack(.5,{channel:'bullet',delivery:'gun',distance:15,cueLead:0}),
    attack(1,{channel:'bullet',delivery:'gun',distance:15}),
    attack(1.5,{channel:'bullet',delivery:'gun',ability:'Bullet Dance',disarmImmune:true,distance:15}),
    attack(2,{channel:'spirit',ability:'Afterburn',application:false,delivery:'gun',distance:15})];
  const result = simulateFight({duration:3,events},own,[effect('Disarming Hex')]);
  assert.deepEqual(result.actions.filter(action => action.type === 'threat-stopped').map(action => action.time),[1]);
});

test('a mobility lock blocks an attempted dash but leaves an earlier dash in progress', () => {
  const events = [attack(.5,{channel:'bullet',delivery:'gun',enemyHasMobility:true,distance:10}),
    attack(1.7,{delivery:'ability',mobilityDependent:true,castTime:.4,distance:10}),
    attack(2,{delivery:'ability',mobilityDependent:true,castTime:1.6,distance:10})];
  for (const name of ['Slowing Hex','Vortex Web']) {
    const result = simulateFight({duration:3,events},own,[effect(name)]);
    assert.deepEqual(result.actions.filter(action => action.type === 'threat-stopped').map(action => action.time),[2]);
  }
});

test('Spirit Burn requires a short burst on one target, denies healing and respects per-target immunity', () => {
  const cast = (time, targetSource='enemy:1', channel='spirit') =>
    shot(time,{targetSource, channel, delivery:channel, damage:270});
  const heal = {time:3,kind:'heal',target:'enemy',source:'enemy:1',amount:400};
  const enemies = {'enemy:1':{health:2100,maxHealth:3000}, 'enemy:2':3000};
  const run = events => simulateFight({duration:12,events,enemyHealth:enemies},own,[effect('Spirit Burn')]);
  const triggers = result => result.actions.filter(action => action.type === 'spirit-burn');
  for (const events of [[cast(0),cast(6)], [cast(0),cast(1,'enemy:2')], [cast(0),cast(1,'enemy:1','bullet')]]) {
    assert.equal(triggers(run(events)).length,0);
  }
  const applied = run([cast(0),cast(1),heal,cast(7),cast(8),cast(7,'enemy:2'),cast(8,'enemy:2')]);
  assert.deepEqual(triggers(applied).map(action=>[action.time,action.source]),[[1,'enemy:1'],[8,'enemy:2']]);
  assert.equal(applied.healingDenied,280);
  assert.ok(applied.actions.some(action=>action.type==='spirit-burn-tick'));
});

test('a short burst can finish Inhibitor buildup before Toxic Bullets', () => {
  const effects = ['Toxic Bullets','Inhibitor'].map(effect);
  const haze = {...own, weaponCadence:{maxShotsPerSecond:1 / .105}};
  const series = Array.from({length:14}, (_, index) => shot(index * .105, {damage:1}));
  const enemyHealth = {'enemy:1':{health:1700,maxHealth:2200}};
  const followUp = [
    attack(1.5, {channel:'bullet'}), attack(1.6, {channel:'melee'}), attack(1.7, {channel:'spirit'}),
    {time:2, kind:'heal', target:'enemy',source:'enemy:1',amount:300}, attack(7),
  ];
  const run = count => simulateFight({duration:8,events:[...series.slice(0,count),...followUp],enemyHealth},haze,effects);
  const procs = result => result.actions.filter(action => action.type === 'buildup-applied').map(action => action.name);
  assert.deepEqual(procs(run(8)), []);
  const short = run(9);
  assert.deepEqual(procs(short), ['Inhibitor']);
  assert.equal(short.actions.filter(action => action.type === 'outgoing-reduced').length, 3);
  assert.equal(short.healingDenied, 120);
  const full = run(14);
  assert.deepEqual(procs(full), ['Inhibitor','Toxic Bullets']);
  const ticks = full.actions.filter(action => action.type === 'bleed-damage');
  assert.equal(ticks.length, 8);
  assert.ok(Math.abs(ticks[0].amount - 2200 * .019 * .5) < 1e-8);
  assert.equal(full.healingDenied, 120);
});

test('buildup is target-specific, decays through lost contact, and is reduced by falloff', () => {
  const effects = [effect('Toxic Bullets')];
  const haze = {...own, weaponCadence:{maxShotsPerSecond:1 / .105}};
  const series = Array.from({length:14}, (_, index) => shot(index * .105, {damage:1}));
  const run = events => simulateFight({duration:14, events, enemyHealth:{'enemy:1':2200,'enemy:2':2200}},haze,effects);
  for (const sequence of [
    series.map((event,index) => ({...event, targetSource:index % 2 ? 'enemy:2' : 'enemy:1'})),
    series.map((event,index) => ({...event, time:event.time + (index >= 7 ? 7 : 0)})),
    series.map(event => ({...event, distance:50})),
    series.map(event => ({...event, bulletContact:false})),
  ]) assert.ok(!run(sequence).actions.some(action => action.type === 'buildup-applied'));
  assert.ok(run(series).actions.some(action => action.type === 'buildup-applied'));
});

test('ordinary melee can build Inhibitor but never Toxic Bullets', () => {
  const events = Array.from({length:4}, (_, index) => shot(index, {channel:'melee', delivery:'melee'}));
  const result = simulateFight({duration:4, events, enemyHealth:{'enemy:1':1800}},
    {...own, weaponCadence:{maxShotsPerSecond:1.6}}, ['Toxic Bullets','Inhibitor'].map(effect));
  assert.deepEqual(result.actions.filter(action => action.type === 'buildup-applied').map(action => action.name), ['Inhibitor']);
});

test('Siphon requires a bullet hit, transfers more from a tank and expires on both sides', () => {
  const options = [effect('Siphon Bullets')];
  const events = [shot(0), shot(.4), shot(1.3, {bulletContact:false}),
    shot(1.4, {abilityDamage:true}), shot(1.5, {channel:'spirit'}), shot(2)];
  const compare = (hp, duration, distance) => simulateFight({
    duration, events:events.map(event => ({...event, distance})), enemyHealth:{'enemy:1':{health:hp,maxHealth:hp}},
  }, own, options);
  const small = compare(1000, 4, 15);
  const tank = compare(3000, 4, 15);
  const far = compare(3000, 4, 50);
  const steals = run => run.actions.filter(action => action.type === 'health-stolen');
  assert.deepEqual(steals(tank).map(action => action.time), [0, 2]);
  assert.equal(steals(tank)[0].amount, 75);
  assert.equal(steals(small)[0].amount, 25);
  assert.ok(steals(far)[0].amount < steals(tank)[0].amount);
  assert.ok(tank.maxHealth > small.maxHealth && tank.enemyHealth['enemy:1'].maxHealth < 3000);
  assert.equal(compare(3000, 18, 15).maxHealth, tank.maxHealth);
  const expired = compare(3000, 20, 15);
  assert.equal(expired.maxHealth, own.maxHealth);
  assert.equal(expired.enemyHealth['enemy:1'].health, 2940);
});

test('Decay ticks against current health and cannot finish a target', () => {
  const events = [shot(0, {damage:.01})];
  const run = health => simulateFight({duration:4, events,
    enemyHealth:{'enemy:1':{health,maxHealth:1000}}}, own, [effect('Decay')]);
  const ticks = run(1000).actions.filter(action => action.type === 'decay-damage');
  assert.ok(ticks.length >= 3 && ticks[0].amount > ticks[1].amount);
  assert.equal(run(1.02).enemyHealth['enemy:1'].health, 1);
});

test('Healbane heals from a marked enemy death and already-applied effects can outlast their caster', () => {
  const enemyHealth = {'enemy:1':{health:400,maxHealth:500}};
  const events = [
    shot(1, {channel:'spirit', delivery:'spirit'}),
    shot(2, {damage:500}),
    attack(3, {damage:1000}),
    attack(4, {damage:60, application:false, appliedAt:1.5}),
  ];
  const run = events => simulateFight({duration:12, events, enemyHealth}, own, [effect('Healbane')]);
  const marked = run(events);
  assert.equal(marked.health, own.health + 170 - 60);
  assert.equal(marked.damageTaken, 60);
  assert.equal(run(events.slice(1)).healing, 0);
  assert.equal(run([events[0], {...events[1], time:10}]).healing, 0);
});

test('Counterspell shares cooldown across enemies and acts only inside a cue window', () => {
  const cue = {parryable: true, cueLead: 1.3, cueExpectedLead: 1.3, cueReliability: 1, roll: .5};
  const scenario = {duration: 30, events: [
    attack(2, cue),
    attack(6, {...cue, source: 'enemy:2'}),
    attack(24, {...cue, cueLead: .05, cueExpectedLead: 0, source: 'enemy:3'}),
    attack(27, {...cue, source: 'enemy:4'}),
  ]};
  const result = simulateFight(scenario, own, [effect('Counterspell')]);
  assert.deepEqual(result.actions.filter(action => action.type === 'parry-block').map(action => action.source),
    ['enemy:1', 'enemy:4']);
  assert.equal(result.damageTaken, 200);
});

test('Metal Skin reacts after the first contact without absorbing that hit', () => {
  const incoming = {channel: 'bullet', cueLead: 0, cueReliability: 0, roll: .5};
  const result = simulateFight({duration: 3, events: [attack(1, incoming), attack(2, incoming)]}, own,
    [effect('Metal Skin')]);
  assert.ok(result.damageTaken > 0 && result.damageTaken <= 100);
  assert.ok(result.actions.some(action => action.name === 'Metal Skin' && action.type === 'activate' && action.time > 1 && action.time < 2));
});

test('the blocked application prevents the associated wake hit', () => {
  const scenario = {duration: 7, events: [
    attack(2, {damage: 0, effectId: 'sleep', application: true, controlType: 'sleep', control: 1.6,
      parryable: true, cueLead: 1, cueExpectedLead: 1, cueReliability: 1}),
    attack(3.6, {damage: 170, effectId: 'sleep', application: false, parryable: false}),
  ]};
  assert.equal(simulateFight(scenario, own).damageTaken, 170);
  const blocked = simulateFight(scenario, own, [effect('Counterspell')]);
  assert.equal(blocked.damageTaken, 0);
  assert.equal(blocked.controlSeconds, 0);
});

test('Healbane changes effective healing on its recipient, with overheal capped', () => {
  const events = [
    {time: .2, kind: 'output', target: 'enemy', targetSource: 'enemy:1', channel: 'spirit', damage: 10},
    {time: 1, kind: 'heal', target: 'enemy', targetSource: 'enemy:2', amount: 100},
    {time: 2, kind: 'heal', target: 'enemy', targetSource: 'enemy:1', amount: 1000},
  ];
  const enemyHealth = {'enemy:1':{health:900,maxHealth:1000}, 'enemy:2':{health:400,maxHealth:1000}};
  const fullyRestored = simulateFight({duration: 4, events, enemyHealth}, own, [effect('Healbane')]);
  assert.equal(fullyRestored.healingDenied, 0);
  const partiallyRestored = simulateFight({duration: 4, enemyHealth, events: [events[0], events[1], {...events[2], amount: 100}]},
    own, [effect('Healbane')]);
  assert.ok(partiallyRestored.healingDenied > 0 && partiallyRestored.healingDenied < 100);
});

test('Counterspell blocks one whole ability including both damage packets, then closes', () => {
  const cue = {parryable: true, cueLead: .5, cueReliability: 1};
  const result = simulateFight({duration: 3, events: [
    attack(1, {...cue, impactId: 'chimera'}),
    attack(1, {channel: 'bullet', impactId: 'chimera', abilityDamage: true}),
    attack(1.2, {...cue, source: 'enemy:2', cueLead: 0}),
  ]}, own, [effect('Counterspell')]);
  assert.equal(result.damageTaken, 100);
  assert.equal(result.actions.filter(action => action.type === 'parry-block').length, 1);
});

test('Spirit Resilience adds the low-health stat to its own base resistance', () => {
  const events = [attack(1, {damage: 100})];
  const result = simulateFight({events}, {...own, health: 200}, [effect('Spirit Resilience')]);
  assert.ok(Math.abs(result.damageTaken - 55) < 1e-8);
});

test('Colossus applies its base health bonus throughout the fight and protects only during its active window', () => {
  const melee = {channel:'melee', delivery:'melee', damage:100};
  const events = [shot(.9, melee), attack(2, {cueLead:1, cueReliability:1}), shot(2, melee),
    attack(7.99, {channel:'bullet'}), attack(8), shot(8, melee)];
  const result = simulateFight({events, duration:9}, {...own, baseHealth:900, reaction:{median:0}}, [effect('Colossus')]);
  assert.equal(result.startingMaxHealth, 1575);
  assert.equal(result.maxHealth, 1575);
  assert.equal(result.damageTaken, 230);
  assert.equal(result.damageDealt, 330);
  assert.deepEqual(result.actions.filter(action => action.type === 'activate').map(action => [action.time, action.until]), [[1, 8]]);
});

test('Ethereal Shift blocks output and counts its action lock without double-counting overlapping control', () => {
  const events = [attack(.5, {damage:0, controlType:'root', control:2, cueReliability:0}),
    shot(.9, {damage:100}), attack(2, {burst:true, cueLead:1, cueReliability:1}),
    shot(1.25, {damage:100}), shot(4.99, {channel:'spirit', delivery:'spirit', damage:100}),
    attack(5), shot(5, {damage:100})];
  const run = duration => simulateFight({events, duration}, {...own, reaction:{median:0}}, [effect('Ethereal Shift')]);
  const result = run(6);
  assert.equal(result.damageDealt, 200);
  assert.equal(result.damageTaken, 70);
  assert.equal(result.controlSeconds, 2);
  assert.equal(result.actionBlockedSeconds, 4.5);
  assert.equal(run(3).actionBlockedSeconds, 2.5);
});

test('a retreat ability becomes usable again as soon as Ethereal Shift ends', () => {
  const events = [attack(2, {burst:true, cueLead:1, cueReliability:1})];
  const escapeRoutes = [{name:'Dash', kind:'ability', travelTime:.5, success:1}];
  const result = simulateFight({events,duration:7,retreatAt:2}, {...own, escapeRoutes, reaction:{median:0}}, [effect('Ethereal Shift')]);
  assert.equal(result.escaped, true);
  assert.deepEqual(result.actions.filter(action => action.type === 'retreat-started').map(action => action.time), [5]);
});

test('Cheat Death rewards a real escape and cannot erase a longer stun or bypass cooldown', () => {
  const events = [attack(1, {damage: 1400}), attack(6, {damage: 600})];
  const mobile = {...own, escape: {ready: true, castTime: .3, success: 1}};
  const options = [effect('Cheat Death')];
  const escaped = simulateFight({events}, mobile, options);
  assert.equal(escaped.escaped, true);
  assert.equal(escaped.alive, true);
  for (const blocked of [
    simulateFight({events}, own, options),
    simulateFight({events: [{...events[0], control: 4.8, controlType: 'stun'}, events[1]]}, mobile, options),
    simulateFight({events}, {...mobile, cooldowns: {[options[0].key]: 20}}, options),
    simulateFight({events: [events[0], attack(1.1, {damage: 10, dispelBuffs: true}), events[1]]}, mobile, options),
  ]) assert.equal(blocked.alive, false);
  const lateEscape = simulateFight({events:[{...events[0], control:4.4, controlType:'stun'}, events[1]]}, mobile, options);
  assert.equal(lateEscape.escaped, true);
});

test('Cheat Death counts a finish only if penalized damage can take out the threat', () => {
  const events = [attack(1, {damage: 1400}),
    {kind: 'output', time: 2, targetSource: 'enemy:1', channel: 'bullet', damage: 300},
    attack(6, {damage: 100})];
  const compare = health => simulateFight({events, enemyHealth: {'enemy:1': {health, maxHealth: 1000}}}, own, [effect('Cheat Death')]);
  assert.equal(compare(120).alive, true);
  assert.equal(compare(121).alive, false);
});

test('Cheat Death buys time for a later retreat and gains no survival when retreat already works', () => {
  const events = [attack(2, {damage:1800}), attack(5, {damage:300}), attack(6.7, {damage:200, requiresTargetable:true})];
  const scenario = {duration:8, retreatAt:1.1, events};
  const retreat = {name:'Sanguine Retreat', kind:'ability', travelTime:.65, success:1, untargetableInTravel:true};
  const withRoute = readyAt => ({...own, escapeRoutes:[{...retreat, readyAt}]});
  const protection = [effect('Cheat Death')];
  assert.equal(simulateFight(scenario, withRoute(0)).survivalStatus, 'exited');
  assert.equal(simulateFight(scenario, withRoute(3)).survivalStatus, 'eliminated');
  const after = simulateFight(scenario, withRoute(3), protection);
  assert.equal(after.survivalStatus, 'exited');
  assert.ok(after.actions.some(action => action.type === 'escape-during-protection' && action.time === 3.65));
  const split = simulateFight(scenario, withRoute(6.35), protection);
  assert.equal(split.survivalStatus, 'exited');
  assert.ok(split.actions.some(action => action.type === 'untargetable-avoid' && action.time === 6.7));
  assert.equal(simulateFight(scenario, withRoute(7), protection).survivalStatus, 'eliminated');
});

test('an expired recast or a stun can close its window, while an unresolved episode is separate from death', () => {
  const events = [attack(2, {damage:1800}), attack(4, {damage:10, control:2.1, controlType:'stun'}),
    attack(6.7, {damage:200})];
  const protection = [effect('Cheat Death')];
  const route = {readyAt:4.1, availableUntil:5, travelTime:.65, success:1};
  const full = simulateFight({duration:8, retreatAt:1.1, events}, {...own, escapeRoutes:[route]}, protection);
  assert.equal(full.survivalStatus, 'eliminated');
  const short = simulateFight({duration:6, events:events.slice(0, 2)}, own, protection);
  assert.equal(short.health, 1);
  assert.equal(short.survivalStatus, 'unresolved');
});

test('both counterfactuals use the same retreat roll regardless of the lethal hit roll', () => {
  const escape = {readyAt:3, travelTime:.65, success:.4};
  const setup = {duration:7, retreatAt:1, events:[attack(2, {damage:1800, roll:.01})]};
  const after = simulateFight(setup, {...own, escapeRoutes:[escape]}, [effect('Cheat Death')]);
  assert.equal(after.escaped, false);
  assert.ok(after.actions.some(action => action.type === 'retreat-failed' && action.reason === 'route-failed'));
});

test('control before the cast finishes prevents untargetability in travel', () => {
  const scenario = {duration:2, retreatAt:.1, events:[
    attack(.2, {damage:0, control:1, controlType:'stun'}),
    attack(.8, {damage:2000, requiresTargetable:true}),
  ]};
  const ready = {readyAt:0, castTime:.6, travelTime:.65, untargetableInTravel:true, success:1};
  const result = simulateFight(scenario, {...own, escapeRoutes:[ready]});
  assert.equal(result.survivalStatus, 'eliminated');
  assert.ok(result.actions.some(action => action.type === 'retreat-failed' && action.time === .2));
  assert.ok(!result.actions.some(action => action.type === 'untargetable-avoid'));
});

test('silence blocks the ability route but can leave a path on foot', () => {
  const scenario = {duration:6, retreatAt:1, events:[
    attack(.8, {damage:0, control:3, controlType:'silence'}), attack(2, {damage:2000}),
  ]};
  const escapeRoutes = [{name:'Dash', kind:'ability', readyAt:0, travelTime:.65, success:1}];
  assert.equal(simulateFight(scenario, {...own, escapeRoutes}).survivalStatus, 'eliminated');
  escapeRoutes.push({name:'Cover', kind:'movement', readyAt:0, travelTime:.8, success:1});
  assert.equal(simulateFight(scenario, {...own, escapeRoutes}).survivalStatus, 'exited');
});

test('Knockdown uses range and delay, and independent ally coverage reduces its marginal value', () => {
  const events = Array.from({length: 7}, (_, n) => attack(1 + n * .6, {distance: 20, damage: 200,
    channeling: true, sequenceId: 'storm', sequenceStart: 1, cueLead: n === 0 ? .5 : undefined}));
  const candidate = effect('Knockdown');
  assert.ok(simulateFight({events}, own, [candidate]).alive);
  assert.equal(simulateFight({events: events.map(row => ({...row, distance: 55}))}, own, [candidate]).alive, false);
  const allyResponses = [{source: 'enemy:1', kind: 'interrupt', range: 40, distance: 20, availability: 1, delay: 1, duration: .5}];
  const base = simulateFight({events, allyResponses}, own);
  assert.equal(simulateFight({events, allyResponses}, own, [candidate]).damageTaken, base.damageTaken);
  assert.ok(base.alive);
});

test('a newly mapped item can reuse an effect and a disabled or unknown one cannot', () => {
  const catalogItem = items.find(item => item.name === 'Disarming Hex');
  const renamed = {...catalogItem, key: 'upgrade_new_disarm', name: 'New Disarm'};
  assert.equal(itemEffects(renamed), null);
  assert.equal(itemEffects({...renamed, counterRule: 'Disarming Hex'}).offense.kind, 'disarm');
  assert.equal(itemEffects({...catalogItem, disabled: true}), null);
});

test('a threshold shield needs a nonlethal triggering hit and must change the next impact', () => {
  const shield = effect('Spirit Shielding');
  const result = (damage, next) => simulateFight({events: [attack(1, {damage}), attack(2, {damage: next})]},
    {...own, health: 450}, [shield]);
  assert.equal(result(500, 0).alive, false);
  assert.equal(result(250, 300).alive, true);
  assert.equal(result(250, 950).alive, false);
});

test('already-applied ally antiheal leaves only the marginal healing reduction', () => {
  const events = [
    {kind: 'output', time: 1, targetSource: 'enemy:1', channel: 'spirit', damage: 20},
    {kind: 'heal', time: 2, target: 'enemy', targetSource: 'enemy:1', amount: 100},
  ];
  const enemyHealth = {'enemy:1': {health: 500, maxHealth: 1000}};
  const allyResponses = [{source: 'enemy:1', kind: 'antiheal', availability: 1, delay: 0,
    range: 30, distance: 15, duration: 5, reduction: .8}];
  const base = simulateFight({events, enemyHealth, allyResponses}, own);
  assert.ok(base.healingDenied > 0);
  assert.equal(simulateFight({events, enemyHealth, allyResponses}, own, [effect('Healbane')]).healingDenied, base.healingDenied);
  assert.equal(simulateFight({events: [events[1]], enemyHealth, allyResponses}, own).healingDenied, base.healingDenied);
});

test('Close Quarters and high-health bonuses depend on the buyer at the time of each hit', () => {
  const events = [shot(0,{damage:100}), shot(.1,{damage:100,distance:16}),
    shot(.2,{damage:100,channel:'spirit',delivery:'spirit',spiritScaling:1}),
    attack(.5,{damage:300}), shot(1,{damage:100}),
    shot(1.1,{damage:100,channel:'spirit',delivery:'spirit',spiritScaling:1})];
  const run = name => simulateFight({events},own,[effect(name)]).damageDealt;
  assert.equal(run('Close Quarters'),540);
  assert.equal(run("Enchanter's Emblem"),515);
  assert.ok(Math.abs(run('Battle Vest') - (200 * 1.22 * 1.07 + 300)) < 1e-8);
});

test('Juggernaut slows only subsequent shots from attackers who hit the buyer', () => {
  const bullet = {channel:'bullet',delivery:'gun'};
  const events = [attack(0,bullet),attack(1,{...bullet,source:'enemy:2',target:'ally'}),
    attack(2,{...bullet,target:'ally'}),attack(3,{...bullet,abilityDamage:true}),attack(5,bullet)];
  const result = simulateFight({events},own,[effect('Juggernaut')]);
  assert.deepEqual(result.actions.filter(a=>a.type==='fire-rate-slowed').map(a=>[a.time,a.amount]),[[2,40]]);
});

test('Disarming Hex also lowers the affected enemy’s bullet resistance for its duration', () => {
  const events = [attack(.1,{distance:10,channel:'bullet',delivery:'gun'}),shot(1,{damage:100}),
    shot(2,{damage:100,targetSource:'enemy:2'}),shot(6,{damage:100})];
  const result = simulateFight({events},own,[effect('Disarming Hex')]);
  assert.ok(Math.abs(result.damageDealt - 313)<1e-8);
});

test('Unstoppable prevents disarm but does not grant blanket immunity to damage or suppression', () => {
  const events = [attack(1,{control:2,controlType:'disarm',cueLead:.6}),shot(1.5),
    attack(2,{control:1,controlType:'suppression'}),shot(2.5)];
  const result = simulateFight({events,duration:4},own,[effect('Unstoppable')]);
  assert.equal(result.damageTaken,200);
  assert.equal(result.damageDealt,10);
  assert.equal(result.controlSeconds,1);
});

test('a missed advance cue still allows reacting to a disarm that caused no damage', () => {
  const events = [attack(1,{damage:0,control:2,controlType:'disarm',cueLead:.6,cueReliability:0}),shot(1.6)];
  const result = simulateFight({events,duration:4},own,[effect('Unstoppable')]);
  assert.equal(result.damageDealt,10);
  assert.equal(result.controlSeconds,.25);
});

test('disabling an enemy stops active casts but does not erase healing already applied', () => {
  const heal = {source:'enemy:1',kind:'heal',target:'enemy',amount:200,delivery:'ability'};
  const events = [attack(.1,{ability:'Cast',delivery:'ability',distance:5,cueLead:0}),
    {...heal,time:1},{...heal,time:2,application:false,appliedAt:0},{...heal,time:6}];
  const result = simulateFight({events,enemyHealth:{'enemy:1':{health:200,maxHealth:1200}}},own,[effect('Cursed Relic')]);
  assert.equal(result.enemyHealth['enemy:1'].health,600);
  assert.equal(result.healingDenied,200);
});

test('Return Fire responds only to personal damage after activation and accounts for the attacker’s resistance', () => {
  const events = [attack(.1,{channel:'bullet',delivery:'gun'}), attack(1,{channel:'bullet',delivery:'gun'}),
    attack(2,{channel:'spirit',delivery:'ability'}), attack(3,{channel:'melee'}),
    attack(4,{channel:'bullet',delivery:'gun',target:'ally'}),attack(8,{channel:'bullet',delivery:'gun'})];
  const result = simulateFight({events,enemyHealth:{'enemy:1':{health:1200,resistances:{bullet:.2}}}},own,[effect('Return Fire')]);
  const returns = result.actions.filter(a=>a.type==='return-fire');
  assert.deepEqual(returns.map(a=>a.time),[1,2]);
  assert.ok(Math.abs(result.damageDealt - (90*.65 + 100*.25)*.8)<1e-8);
  assert.equal(result.damageTaken,470);
});

test('Healing Nova heals gradually, respects ally range and cannot undo lethal damage', () => {
  const events = [attack(.1,{target:'ally',distance:12,damage:500}),attack(.2,{damage:100})];
  const run = (events,duration=4) => simulateFight({events,duration,allyMaxHealth:1000},own,[effect('Healing Nova')]);
  assert.equal(run(events).allyHealing,325);
  assert.equal(run(events).healing,325);
  assert.equal(run(events,.59).healing,0);
  assert.ok(run(events,1.6).allyHealing > 0 && run(events,1.6).allyHealing < 325);
  assert.equal(run([{...events[0],distance:24},events[1]]).allyHealing,0);
  assert.equal(run([...events,attack(.5,{damage:2000})]).alive,false);
  assert.equal(run([...events,attack(.5,{damage:2000})]).healing,0);
});
