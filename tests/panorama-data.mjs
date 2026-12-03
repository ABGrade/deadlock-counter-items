import assert from 'node:assert/strict';
import { copyFile, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { performance } from 'node:perf_hooks';
import { buildPanoramaData } from '../scripts/build-panorama-data.mjs';
import { recommend, recommendForHero, teamShortlist } from '../counters.mjs';

const root = resolve(import.meta.dirname, '..');
const buildRoot = join(root, 'mod', 'build');
await mkdir(buildRoot, {recursive:true});
const temporary = await mkdtemp(join(buildRoot, 'test-data-'));
const load = async file => JSON.parse(await readFile(join(root, 'data', file), 'utf8'));

function runBundle(engine, data, withoutIcu = false) {
  const panel = {};
  const context = createContext({$:{GetContextPanel:() => panel}});
  runInContext('delete Object.hasOwn;', context);
  if (withoutIcu) runInContext("delete globalThis.Intl; String.prototype.localeCompare = () => { throw new RangeError('Internal error. Icu error.'); };",context);
  runInContext(data, context, {filename:'data.js'});
  runInContext(engine, context, {filename:'engine.js'});
  return panel;
}

function comparable(items) {
  return JSON.stringify(Array.from(items, ({id,name,score,hits,text,buyer}) => ({id,name,score,hits,text,buyer})));
}

try {
  const catalog = await load('catalog.json');
  const purchases = await load('role-purchases.json');
  const {files} = await buildPanoramaData({output:join(temporary, 'base')});
  const [engineText, dataText] = await Promise.all(Object.values(files).map(file => readFile(file, 'utf8')));
  const {DeadlockCounterEngine:engine, DeadlockCounterData:data} = runBundle(engineText, dataText);
  assert.equal(data.heroes.length, catalog.heroes.length);
  assert.equal(data.items.length, Object.keys(data.rules).length);
  assert.ok(data.items.every(item => item.image.startsWith('s2r://')));
  assert.ok(data.heroes.every(hero => hero.portrait.startsWith('s2r://')));

  const defenseNames = ['Metal Skin', 'Bullet Resilience', 'Disarming Hex', 'Cursed Relic',
    'Spirit Resilience', 'Plated Armor', 'Reactive Barrier', 'Divine Barrier', 'Dispel Magic', 'Unstoppable'];
  const hybridNames = ['Crippling Headshot', 'Inhibitor', 'Silencer', 'Toxic Bullets', 'Armor Piercer'];
  const rankedItems = [...defenseNames, ...hybridNames].map((name, index) => {
    const item = catalog.items.find(item => item.name === name);
    assert.ok(item, `${name} must exist in the shop catalog`);
    return {...item, score:95 - index};
  });
  const sectionNames = rows => Array.from(rows, item => item.name);
  const categories = engine.teamSections(rankedItems);
  assert.deepEqual(sectionNames(categories.best), defenseNames.slice(0, 2));
  assert.deepEqual(sectionNames(categories.defense), defenseNames.slice(2, 6));
  assert.deepEqual(sectionNames(categories.hybrid), hybridNames.slice(0, 4));
  const hybridFirst = engine.teamSections([rankedItems[10], ...rankedItems]);
  assert.deepEqual(sectionNames(hybridFirst.best), ['Crippling Headshot', 'Metal Skin']);
  assert.deepEqual(sectionNames(hybridFirst.hybrid), hybridNames.slice(1));
  assert.ok(Object.values(engine.teamSections([])).every(rows => rows.length === 0));

  const cases = [
    {own:'Haze', enemies:[]},
    {own:'Haze', enemies:['Mina']},
    {own:'Drifter', enemies:['Deadman Danny','Warden','Infernus']},
    {own:'Wraith', enemies:['Apollo','Mirage','Calico','Dynamo','Victor','Venator']},
    {own:'Victor', enemies:['Mina','Lash','Warden','Wraith','Calico','Infernus']},
    {own:'Vindicta', enemies:['Haze','Billy','Lash'], deliveryOverride:'spirit'},
  ];
  let maximum = 0;
  for (const selection of cases) {
    const start = performance.now();
    const result = engine.calculate(data, selection);
    maximum = Math.max(maximum, performance.now() - start);
    for (const [phase, views] of Object.entries(result.phases)) {
      const settings = {items:catalog.items, purchases, phase, ...selection};
      for (const maxCost of engine.budgets) {
        const ranking = recommend({...settings, maxCost});
        const expected = teamShortlist(ranking);
        assert.equal(comparable(views.team[maxCost]), comparable(expected), `${selection.own} ${phase} ${maxCost}`);
        const {best, defense, hybrid} = views.sections[maxCost];
        const eligible = teamShortlist(ranking, Infinity);
        assert.equal(comparable(best), comparable(eligible.slice(0, 2)));
        const grouped = engine.teamSections(eligible);
        assert.equal(comparable(defense), comparable(grouped.defense));
        assert.equal(comparable(hybrid), comparable(grouped.hybrid));
        const shown = [...best, ...defense, ...hybrid];
        assert.equal(new Set(shown.map(item => item.key)).size, shown.length);
        assert.ok(shown.every(item => item.cost <= maxCost && item.score >= 2.5));
        for (const enemy of selection.enemies) {
          const expected = recommendForHero({...settings, maxCost}, enemy, 4).shortlist;
          const actual = views.byHero[maxCost][enemy];
          assert.ok(actual.length <= 4);
          assert.equal(comparable(actual), comparable(expected), `${selection.own} vs ${enemy} ${phase} ${maxCost}`);
        }
      }
    }
  }
  const sanitized = engine.calculate(data, {own:'unknown', enemies:['Mina','Mina','unknown']});
  assert.equal(sanitized.own, undefined);
  assert.deepEqual(Array.from(sanitized.enemies), ['Mina']);
  assert.deepEqual(Object.keys(engine.calculate(data, cases[1], ['any']).phases), ['any']);
  assert.throws(() => engine.calculate({schema:2}, cases[1]), /Incompatible Deadlock Counter data/);

  const {files:liveFiles} = await buildPanoramaData({live:true,output:join(temporary,'live')});
  const [liveEngine, liveData] = await Promise.all(Object.values(liveFiles).map(file=>readFile(file,'utf8')));
  const live = runBundle(liveEngine,liveData,true);
  const evaluate = (enemyLoadouts,deaths) => {
    const job=live.DeadlockCounterEngine.beginLive(live.DeadlockCounterData,{
      own:'Mina', enemies:['Wraith'], minute:25, enemyLoadouts, deaths, recordTelemetry:true,
    });
    let step=job.next(), pauses=0;
    while(!step.done) {
      pauses += 1;
      step=job.next();
    }
    const result = step.value;
    assert.ok(pauses >= result.diagnostic.scenarioCount * result.diagnostic.rated,
      'the game can pause between individual simulated fights');
    return result;
  };
  const gun = evaluate([{items:['Glass Cannon','Lucky Shot'],inventory:'partial'}]);
  const spirit = evaluate([{items:['Boundless Spirit','Mystic Reverb'],inventory:'partial'}]);
  const recaps = evaluate([{items:['Glass Cannon','Lucky Shot'],inventory:'partial'}],
    [1,2,3].map(id=>({id,ageSeconds:id*20,total:1000,damage:{spirit:940,weapon:60},sources:[]})));
  assert.equal(gun.diagnostic.partialInventories,1);
  assert.ok(spirit.diagnostic.damageMix.spirit > gun.diagnostic.damageMix.spirit);
  assert.notEqual(comparable(gun.phases.any.team[6400]),comparable(spirit.phases.any.team[6400]));
  assert.equal(recaps.diagnostic.deathHistory.count,3);
  assert.ok(recaps.diagnostic.damageMix.spirit > gun.diagnostic.damageMix.spirit);
  const evaluated = (result, key) => result.telemetry.team.find(([item]) => item === key)[2];
  for (const observed of [spirit,recaps]) {
    assert.ok(evaluated(observed,'upgrade_improved_bullet_armor') < evaluated(gun,'upgrade_improved_bullet_armor'));
    assert.ok(evaluated(observed,'upgrade_tech_purge') > evaluated(gun,'upgrade_tech_purge'));
  }
  assert.ok(gun.phases.any.team[6400].some(item=>Number.isFinite(item.liveScore)));
  assert.ok(gun.phases.any.sections[6400].hybrid.some(item => item.name === 'Crippling Headshot'));
  assert.ok(!gun.phases.any.team[6400].some(item => item.name === 'Crippling Headshot'));
  for (const budget of live.DeadlockCounterEngine.budgets) {
    const {best, defense, hybrid} = gun.phases.any.sections[budget];
    assert.equal(comparable(best), comparable(gun.phases.any.team[budget].slice(0, 2)));
    const shown = [...best, ...defense, ...hybrid];
    assert.equal(new Set(shown.map(item => item.key)).size, shown.length);
    assert.ok(shown.every(item => item.netCost <= budget && item.liveScore > 0));
    for (const rows of [best, defense, hybrid]) {
      assert.ok(rows.every((item, index) => index === 0 || item.liveScore <= rows[index - 1].liveScore));
    }
  }
  assert.equal(gun.telemetry.team.length,gun.diagnostic.rated);
  assert.equal(gun.telemetry.bySlot.length,1);
  assert.ok(gun.telemetry.team.some(([,score]) => score === 0));
  assert.notEqual(JSON.stringify(gun.telemetry.team),JSON.stringify(spirit.telemetry.team));
  assert.notEqual(JSON.stringify(gun.telemetry.team),JSON.stringify(recaps.telemetry.team));
  for (const item of gun.phases.any.team[6400]) {
    const raw = evaluated(gun,item.key);
    assert.ok(item.liveScore > raw && item.liveScore <= 100 && item.liveScore >= 2);
  }
  const cheaper = gun.phases.any.team[3200].find(item => gun.phases.any.team[6400].some(row => row.key === item.key));
  assert.ok(cheaper);
  assert.equal(cheaper.liveScore,gun.phases.any.team[6400].find(row=>row.key===cheaper.key).liveScore);
  assert.ok(gun.phases.any.team[6400].every(item => evaluated(gun,item.key) > 0));
  const lead = gun.phases.any.team[6400][0];
  assert.ok(lead.liveScore > 60 && lead.liveScore < 80);
  const shop = live.DeadlockCounterEngine.beginLive(live.DeadlockCounterData, {
    own:'Wraith', enemies:['Haze'], minute:25, ownLoadout:{items:['Extra Health'], souls:3200},
  });
  let shopStep = shop.next();
  while (!shopStep.done) shopStep = shop.next();
  const phase = shopStep.value.phases.any;
  const upgrade = phase.team[6400].find(item => item.name === 'Colossus');
  assert.equal(upgrade?.netCost, 5600);
  assert.equal(upgrade.cost, 6400);
  assert.deepEqual(Array.from(upgrade.upgradeFrom), ['Extra Health']);
  assert.ok(phase.bySlot[3200][0].some(item => item.netCost <= 3200));

  // Changing a threat or balance coefficient swaps the data package while keeping the engine identical.
  const source = join(temporary, 'updated-sources');
  await mkdir(join(source, 'data'), {recursive:true});
  const copies = ['profiles.mjs','roles.mjs','buyer-fit.mjs','data/catalog.json','data/role-purchases.json','data/raw-items.json'];
  await Promise.all(copies.map(file => copyFile(join(root, file), join(source, file))));
  const original = await readFile(join(root, 'counters.mjs'), 'utf8');
  const edited = original.replace(/('Slowing Hex': \{vs:\{mobility:)([\d.]+)/,
    (_, prefix, weight) => `${prefix}${Number(weight) * .72}`);
  assert.notEqual(original, edited);
  await writeFile(join(source, 'counters.mjs'), edited);
  const {files:updated} = await buildPanoramaData({source, output:join(temporary, 'updated')});
  assert.equal(await readFile(updated.engine, 'utf8'), engineText);
  const updatedData = runBundle(engineText, await readFile(updated.data, 'utf8')).DeadlockCounterData;
  assert.notEqual(updatedData.metadata.dataVersion, data.metadata.dataVersion);
  assert.notEqual(comparable(engine.calculate(updatedData, cases[1]).phases.mid.team[1600]),
    comparable(engine.calculate(data, cases[1]).phases.mid.team[1600]));
  console.log(`Panorama parity passed for empty, partial and full picks, all phases and budgets (max ${maximum.toFixed(1)} ms in Node).`);
  console.log('A balance-data update leaves the engine byte-identical and changes the recommendation.');
} finally {
  const target = resolve(temporary);
  assert.equal(dirname(target), resolve(buildRoot));
  assert.match(basename(target), /^test-data-/);
  assert.ok((await lstat(target)).isDirectory());
  await rm(target, {recursive:true, force:true});
}
