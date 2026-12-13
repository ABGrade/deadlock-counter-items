import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzeMatch} from './model.mjs';
import {createBuyerFit, inferRole} from './buyer.mjs';
import {prepareTimeline,simulateFight} from './fight.mjs';

const lineup = ['Bebop','Vindicta','Abrams','Wraith','Infernus','Kelvin','Shiv'];
function run(hero,minute=25,items=[]) {
  const enemies = lineup.filter(name => name !== hero).slice(0,6).map(hero => ({hero}));
  return analyzeMatch({minute,own:{hero,items},enemies,scenarioCount:12});
}

test('build evidence overrides a phase role only for a clear plan', () => {
  assert.equal(inferRole('Ivy','late',['Lucky Shot','Lucky Shot']), 'support');
  assert.equal(inferRole('Ivy','late',['Lucky Shot','Glass Cannon']), 'carry');
  assert.equal(inferRole('Ivy','late',['Lucky Shot','Glass Cannon','Rescue Beam','Healing Nova']), 'support');
  assert.equal(inferRole('Ivy','late',['Lucky Shot','Glass Cannon'],'zone'), 'zone');
  assert.equal(inferRole('Wraith','late',['Lifestrike','Torment Pulse']), 'frontline');
  const r = analyzeMatch({minute:25,own:{hero:'Ivy',items:['Lucky Shot','Glass Cannon']},
    enemies:[{hero:'Rem',items:['Lucky Shot','Glass Cannon']}],candidates:['Spirit Shielding']});
  assert.equal(r.own.role,'carry');
  assert.equal(r.threats[0].role,'carry');
});

test('same lineup produces different purchases for carry, support and frontline', () => {
  const [carry, support, front] = ['Haze','Rem','Abrams'].map(hero=>run(hero));
  const top = result => result.byBudget[6400].team.slice(0,3).map(i=>i.name);
  assert.ok(!top(carry).includes('Colossus') && !top(support).includes('Colossus'));
  assert.ok(top(front).includes('Colossus'));
  assert.ok(top(support).some(name=>['Divine Barrier','Guardian Ward'].includes(name)));
  const bullet = r => r.team.find(i=>i.name==='Siphon Bullets');
  assert.ok(bullet(carry).buyer.delivery > bullet(support).buyer.delivery);
  assert.ok(carry.team.every(i=>i.combatScore > 0 || i.scoreExact===0));
  assert.ok(run('Haze',6).byBudget[6400].team[0].netCost <= 3200);
});

test('forbidden headshot items never enter either view even when explicitly requested', () => {
  for (const hero of ['Graves','Deadman Danny']) {
    const r = analyzeMatch({minute:25,own:{hero},enemies:[{hero:'Haze'}],candidates:['Crippling Headshot']});
    assert.deepEqual(r.team,[]);
    assert.deepEqual(r.byHero[0].byBudget[6400],[]);
  }
});

test('unknown items keep a neutral prior while rare purchases and late sales affect ranking', () => {
  const fit = createBuyerFit({heroes:{Haze:{matches:2000,items:{A:{count:100,players:90,sold:90,early:100,mid:0,late:0}}},
    Wraith:{matches:2000,items:{B:{count:10}}}}});
  const get = (name,minute) => fit({name},{},{hero:'Haze',role:'carry',phase:'late',distribution:{bullet:.9,spirit:.1}},minute,{netCost:1600,consumed:[]});
  assert.equal(get('unknown',25).usage,1);
  assert.equal(get('B',25).rare,true);
  assert.ok(get('A',25).usage > get('B',25).usage);
  assert.ok(get('A',25).retention < 1 && get('A',11).timing > get('A',12).timing);
});

test('reusing a combat timeline leaves events and ordering intact', () => {
  const scenario = {duration:3,events:[{kind:'attack',time:2,damage:100,channel:'spirit',cueLead:.6},
    {kind:'attack',time:1,damage:40,channel:'bullet'},{kind:'heal',time:1,amount:10}]};
  const own = {maxHealth:500,escapeRoutes:[{readyAt:1}],health:450};
  const timeline = prepareTimeline(scenario);
  const expected = simulateFight(scenario,own);
  for (let i=0;i<3;i++) assert.deepEqual(simulateFight(scenario,own,[],timeline),expected);
  assert.equal(timeline.queue.length,4);
});

test('HUD order cannot change the team ranking and every opponent has two encounters', () => {
  const match = list => analyzeMatch({minute:25,scenarioCount:12,own:{hero:'Drifter'},
    enemies:list.map(hero=>({hero})),candidates:['Metal Skin','Slowing Hex','Counterspell','Spirit Resilience']},{review:true});
  const names = lineup.slice(0,6);
  const a = match(names), b = match(names.reverse());
  assert.deepEqual(a.team.map(i=>[i.key,i.scoreExact]),b.team.map(i=>[i.key,i.scoreExact]));
  for (const enemy of a.threats) {
    const focused = a.review.scenarios.filter(s=>s.focusSource===enemy.source);
    assert.equal(focused.length,2);
    assert.ok(focused.some(s=>['engage','sustained'].includes(s.type)));
    assert.ok(focused.some(s=>['poke','split-pressure'].includes(s.type)));
  }
});

test('mobility lock keeps contact with Project Mind only at usable range', () => {
  const attempt = (hero,distance='close',cooldown=0) => analyzeMatch({
    minute:20,scenarioCount:12,own:{hero:'Drifter',distance,cooldowns:{'Slowing Hex':cooldown}},
    enemies:[{hero}],candidates:['Slowing Hex'],
  }).team[0];
  const held=attempt('Wraith');
  assert.ok(held.combatScore > 0);
  assert.ok(held.actions.some(a=>a.type==='escape-stopped' && a.ability==='Project Mind'));
  for (const row of [attempt('Bebop'),attempt('Wraith','close',30)]) {
    assert.ok(!row.actions.some(a=>a.type==='escape-stopped'));
  }
  assert.ok(held.combatScore >= attempt('Wraith','long').combatScore);
});

test('same-buyer matchup adjustment is bounded and ignores small samples', () => {
  const fit=createBuyerFit({metadata:{opponents:['Haze','Abrams','Rem']},heroes:{
    Drifter:{matches:5000,opponentMatches:[500,500,40],items:{X:{count:100,against:[90,1,25]}}},
  }});
  const run = (...heroes)=>fit({name:'X'},{},{hero:'Drifter',role:'pick',phase:'late',distribution:{bullet:.8}},25,
    {netCost:3200,consumed:[]},heroes.map(hero=>({hero})));
  assert.equal(run('Haze').counter,1.42);
  assert.equal(run('Rem').counter,1);
  assert.ok(run('Abrams').counter < 1);
  assert.equal(run('Haze','Abrams').counter,run('Haze').counter);
  assert.equal(run('Haze').matchup.buys,90);
});
