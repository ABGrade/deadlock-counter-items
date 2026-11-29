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

function runBundle(engine, data) {
  const panel = {};
  const context = createContext({$:{GetContextPanel:() => panel}});
  runInContext('delete Object.hasOwn;', context);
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
        const {best, next, specialist} = views.sections[maxCost];
        assert.equal(comparable(best), comparable(ranking.featured.filter(item => expected.includes(item))));
        assert.deepEqual(Array.from([...best, ...next, ...specialist], item => item.name).sort(),
          expected.map(item => item.name).sort());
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
