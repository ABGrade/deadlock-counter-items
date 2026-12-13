import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeMatch } from './model.mjs';
import { reviewRoleFit, roleReviewPresets } from './role-review.mjs';

const analyze = input => analyzeMatch(input, {review:true, teamLimit:Infinity});
const item = (review, name) => review.items.find(row => row.name === name);

test('role review preserves the original ranks and values lost damage by the buyer role', () => {
  const makeInput = role => ({
    minute:24, own:{hero:'Haze', role, maxHealth:1000},
    enemies:[{hero:'Bebop', slot:'bebop', maxHealth:2000}],
    candidates:['Colossus','Ethereal Shift'],
    scenarios:[{id:'one-engage', probability:1, importance:1, duration:8, events:[
      {time:2, kind:'attack', source:'bebop', channel:'spirit', damage:450, burst:true, cueLead:.7},
      ...[1, 2, 3, 4, 5, 6].map(time => ({time, kind:'output', targetSource:'bebop', channel:'bullet', delivery:'gun', damage:100})),
    ]}],
  });
  const current = analyze(makeInput('carry'));
  const carry = reviewRoleFit(current);
  const zone = reviewRoleFit(analyze(makeInput('zone')));
  assert.equal(carry.items.length, 2);
  const currentRanks = current.byBudget[6400].team.map(ranked => ranked.key);
  for (const row of carry.items) {
    const position = currentRanks.indexOf(row.key);
    assert.equal(row.liveRank, position < 0 ? null : position + 1);
    const legacy = current.team.find(candidate => candidate.key === row.key);
    assert.equal(row.liveScore, Math.round(105 * legacy.scoreExact / (legacy.scoreExact + 5)));
  }
  const shift = item(carry, 'Ethereal Shift');
  assert.equal(shift.evidence.meanDamageDelta, -400);
  assert.equal(shift.evidence.meanActionBlockedDelta, 4);
  assert.ok(shift.components.damageDealt < item(zone, 'Ethereal Shift').components.damageDealt);
  assert.equal(shift.roleScore, 0);
  assert.ok(item(carry, 'Colossus').components.actionUptime === 0);
});

test('equal simulated gains favor the smaller investment and an upgrade using a held slot', () => {
  const before = {alive:true, health:600, maxHealth:1000, damageDealt:400, damageTaken:400, healingDenied:0, allyHealth:1000, actionBlockedSeconds:0};
  const after = {...before, health:800, actions:[]};
  const team = [
    {key:'upgrade', name:'Upgrade', netCost:3200, upgradeFrom:['Component']},
    {key:'new-slot', name:'Standalone', netCost:3200, upgradeFrom:[]},
    {key:'expensive', name:'Expensive', netCost:6400, upgradeFrom:[]},
    {key:'blocked', name:'Blocked', netCost:800, status:'slot-blocked'},
  ].map(row => ({...row, scoreExact:3}));
  const result = {own:{hero:'Haze',role:'carry'}, team, byBudget:{6400:{team:team.slice(0,3)}}, review:{
    scenarios:[{id:'equal', duration:5, allyMaxHealth:1000}],
    items:team.map(({key}) => ({key,outcomes:[{id:'equal',probability:1,importance:1,before,after}]})),
  }};
  const ranked = reviewRoleFit(result);
  assert.deepEqual(ranked.items.map(row => [row.key,row.roleRank,row.slotChange]), [['upgrade',1,0],['new-slot',2,1],['expensive',3,1]]);
  assert.ok(item(ranked,'Standalone').components.purchase < item(ranked,'Upgrade').components.purchase);
  assert.deepEqual(reviewRoleFit(result,{budget:3200}).items.map(row => row.key), ['upgrade','new-slot']);
});

test('a matchup-only score remains visible without inventing combat evidence', () => {
  const result = analyze({own:{hero:'Warden'}, enemies:[{hero:'Haze'}], candidates:['Cheat Death']});
  const review = reviewRoleFit(result);
  assert.equal(review.items.length, 1);
  const row = item(review, 'Cheat Death');
  assert.ok(row.liveScore > 0);
  assert.equal(row.roleScore, null);
  assert.equal(row.roleRank, null);
  assert.equal(row.evidence, null);
});

test('a lifesaving Shift still carries an action lock cost', () => {
  const result = analyze({own:{hero:'Haze', maxHealth:1000}, enemies:[{hero:'Bebop', slot:'bebop'}], candidates:['Ethereal Shift'],
    scenarios:[{id:'one-lethal-hit', probability:1, importance:1, duration:8, events:[
      {time:2, kind:'attack', source:'bebop', channel:'spirit', damage:1100, burst:true, cueLead:.7},
    ]}]});
  const row = item(reviewRoleFit(result), 'Ethereal Shift');
  assert.ok(row.components.survival > 0);
  assert.ok(row.components.actionUptime < 0);
  assert.equal(row.evidence.meanActionBlockedDelta, 4);
});

test('Colossus counts only the part of its active window before death', () => {
  const result = analyze({own:{hero:'Haze', maxHealth:1000, reaction:{median:.05, sigma:.01, anticipation:0}},
    enemies:[{hero:'Bebop', slot:'bebop'}], candidates:['Colossus'],
    scenarios:[{id:'early-death', duration:10, probability:1, events:[
      {time:2, kind:'attack', source:'bebop', channel:'spirit', damage:2000, burst:true, cueLead:.3, cueReliability:1},
    ]}]});
  const {before, after} = result.review.items[0].outcomes[0];
  const active = after.actions.find(action => action.type === 'activate' && action.item === 'upgrade_colossus');
  const {evidence} = item(reviewRoleFit(result), 'Colossus');
  assert.equal(after.alive, false);
  assert.equal(active.until - active.time, 7);
  assert.equal(evidence.meanActiveSeconds, 2 - active.time);
  assert.equal(evidence.meanDamageTakenDelta, after.damageTaken - before.damageTaken);
});

test('a Spirit Shielding barrier counts until it is spent', () => {
  const result = analyze({own:{hero:'Haze', maxHealth:2000}, enemies:[{hero:'Bebop', slot:'bebop'}], candidates:['Spirit Shielding'],
    scenarios:[{id:'spent-barrier', duration:10, probability:1, events:[
      {time:1, kind:'attack', source:'bebop', channel:'spirit', damage:300},
      {time:2, kind:'attack', source:'bebop', channel:'spirit', damage:900},
    ]}]});
  const {after} = result.review.items[0].outcomes[0];
  assert.equal(after.alive, true);
  assert.ok(after.actions.some(action => action.type === 'barrier-absorb'));
  const {evidence} = item(reviewRoleFit(result), 'Spirit Shielding');
  assert.equal(evidence.activationShare, 1);
  assert.equal(evidence.meanActiveSeconds, 1);
});

test('Counterspell measures the parry window until a spell consumes it', () => {
  const result = analyze({own:{hero:'Haze', maxHealth:1000, reaction:{median:.4, sigma:.01, anticipation:0}},
    enemies:[{hero:'Bebop', slot:'bebop'}], candidates:['Counterspell'],
    scenarios:[{id:'one-spell', duration:5, probability:1, events:[
      {time:2, kind:'attack', source:'bebop', channel:'spirit', damage:400, cueLead:.5, cueReliability:1, parryable:true},
    ]}]});
  const {after} = result.review.items[0].outcomes[0];
  const attempt = after.actions.find(action => action.type === 'parry-attempt');
  assert.ok(after.actions.some(action => action.type === 'parry-block'));
  assert.equal(item(reviewRoleFit(result), 'Counterspell').evidence.meanActiveSeconds, 2 - attempt.time);
});

test('unused health above the baseline pool does not create role utility in an idle fight', () => {
  const result = analyze({own:{hero:'Haze', maxHealth:1000}, enemies:[{hero:'Bebop'}], candidates:['Colossus'],
    scenarios:[{id:'idle', probability:1, importance:1, duration:5, events:[]}]});
  const row = item(reviewRoleFit(result), 'Colossus');
  assert.equal(row.evidence.meanHealthDelta, 250);
  assert.equal(row.components.health, 0);
  assert.equal(row.roleScore, 0);
});

test('Victor keeps already activated aura damage while Shift prevents equivalent new actions', () => {
  assert.ok(roleReviewPresets.victorAura && roleReviewPresets.victorControl);
  const aura = item(reviewRoleFit(analyze(roleReviewPresets.victorAura.input)), 'Ethereal Shift');
  const control = item(reviewRoleFit(analyze(roleReviewPresets.victorControl.input)), 'Ethereal Shift');
  assert.equal(aura.evidence.meanDamageDelta, 0);
  assert.ok(control.evidence.meanDamageDelta < 0);
  assert.equal(aura.evidence.meanActionBlockedDelta, control.evidence.meanActionBlockedDelta);
  assert.ok(aura.roleValue > control.roleValue);
});
