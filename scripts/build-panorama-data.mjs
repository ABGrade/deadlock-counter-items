import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { liveModelData, liveModelSource } from './panorama-live-model.mjs';
import { itemEffects } from '../prototype/live-counter/mechanics.mjs';

const root = resolve(import.meta.dirname, '..');
const scriptDirectory = 'panorama/scripts/deadlock_counter';
const modelData = {
  'roles.mjs':['heroRoles'],
  'profiles.mjs':['profiles','spiritFromGun','russianAliases'],
  'buyer-fit.mjs':['purposes','roleWeights','costByPhase','channelWeight'],
  'counters.mjs':['group','rules','rangeFit','exposureByDistance','triggerFit','special'],
};
const interfaceData = ['styleLabels','phaseLabels','intentLabels'];

// Detach the known top-level data declarations. A new declaration shape must be handled explicitly.
function splitModule(source, filename, declarations) {
  let code = source.replaceAll('\r\n', '\n').replace(/^import \{[^\n]+\} from '[^'\n]+';\n/gm, '');
  for (const name of [...modelData[filename], ...interfaceData]) {
    const pattern = new RegExp(`^(?:export )?const ${name} = (?:[^\\n]+;|[^\\n]*\\n[\\s\\S]*?^\\};)$`, 'm');
    const match = code.match(pattern);
    if (!match) {
      if (modelData[filename].includes(name) || new RegExp(`^export const ${name}\\b`, 'm').test(code)) {
        throw new Error(`Cannot detach ${name} from ${filename}`);
      }
      continue;
    }
    if (declarations.has(name)) throw new Error(`Duplicate model declaration ${name}`);
    declarations.set(name, match[0].replace(/^export /, ''));
    code = code.replace(match[0], '');
  }
  code = code.replace(/^export (?=function )/gm, '');
  if (/^(?:import|export)\b/m.test(code)) throw new Error(`Unsupported module syntax in ${filename}`);
  return code.trim();
}

function stockImage(url, assets) {
  const match = url && new URL(url).pathname.match(/\/images\/((?:heroes|items|upgrades)\/.+)\.(?:webp|png)$/);
  if (!match) return '';
  const path = `panorama/images/${match[1]}`;
  const choices = [`${path}_psd.vtex`, `${path}_png.vtex`, `${path}.vtex`, `${path}.vsvg`];
  const matchPath = assets ? choices.find(candidate => assets.has(`${candidate}_c`)) : choices[0];
  return matchPath ? `s2r://${matchPath}` : '';
}

const jsonLiteral = value => JSON.stringify(value).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');

function engineSource(functions, declarations) {
  const modelNames = Object.values(modelData).flat();
  const labels = interfaceData.map(name => declarations.get(name)).join('\n');
  return `// Generated from the fallback model by scripts/build-panorama-data.mjs.
(function () {
  'use strict';
  ${labels}
  const budgets = [1600, 3200, 6400];

  // Offensive counters help apply pressure through damage, anti-heal or on-hit debuffs.
  // Armor and dedicated interruption such as Disarming Hex and Cursed Relic are defensive.
  const offensiveCounters = new Set([
    'upgrade_banshee_slugs', 'upgrade_inhibitor', 'upgrade_proc_silence',
    'upgrade_healbane', 'upgrade_rupture', 'upgrade_toxic_bullets', 'upgrade_spirit_burn',
    'upgrade_siphon_bullets', 'upgrade_spirit_snatch', 'upgrade_aprounds', 'upgrade_spirit_sap',
    'upgrade_withering_whip', 'upgrade_bullet_armor_reduction_aura',
  ]);

  function teamSections(ranked) {
    const sections = {best:[], defense:[], hybrid:[]};
    const seen = new Set();
    for (const item of ranked) {
      if (seen.has(item.key)) continue;
      seen.add(item.key);
      if (sections.best.length < 2) {
        sections.best.push(item);
      } else {
        const category = offensiveCounters.has(item.key) ? sections.hybrid : sections.defense;
        if (category.length < 4) category.push(item);
      }
      if (sections.defense.length === 4 && sections.hybrid.length === 4) break;
    }
    return sections;
  }

  function createModel(data) {
    const {${modelNames.join(', ')}} = data;
    ${functions.replaceAll('Object.hasOwn(', 'Object.prototype.hasOwnProperty.call(')}
    return {recommend, recommendForHero, teamShortlist};
  }

  function calculate(data, selection, requestedPhases = Object.keys(phaseLabels)) {
    if (!data || data.schema !== 1) throw new Error('Incompatible Deadlock Counter data');
    const {recommend, recommendForHero, teamShortlist} = createModel(data);
    const known = new Set(data.heroes.map(hero => hero.name));
    const own = known.has(selection.own) ? selection.own : undefined;
    const enemies = Array.from(new Set(selection.enemies || [])).filter(name => known.has(name)).slice(0, 6);
    const ownKey = data.heroes.find(hero => hero.name === own)?.key;
    const available = data.items.filter(item => !item.disabledOnHeroes?.includes(ownKey));
    const phases = {};
    for (const phase of requestedPhases) {
      const team = {};
      const sections = {};
      const byHero = {};
      const settings = {
        items:available, enemies, own, phase, purchases:data.purchases,
        deliveryOverride:selection.deliveryOverride, focus:selection.focus,
      };
      for (const maxCost of budgets) {
        const ranking = recommend({...settings, maxCost});
        team[maxCost] = teamShortlist(ranking);
        sections[maxCost] = teamSections(teamShortlist(ranking, Infinity));
        byHero[maxCost] = {};
        for (const enemy of enemies) byHero[maxCost][enemy] = recommendForHero({...settings, maxCost}, enemy, 4).shortlist;
      }
      phases[phase] = {team, sections, byHero};
    }
    return {own, enemies, phases};
  }

  // Only rank the selected page. No other budgets or views are built here.
  function liteView(data, selection, view, budget) {
    const {recommend, recommendForHero, teamShortlist} = createModel(data);
    const {own,enemies,minute} = selection;
    const phase = !Number.isFinite(minute) ? 'any' : minute < 10 ? 'early' : minute < 20 ? 'mid' : 'late';
    const ownKey = data.heroes.find(hero => hero.name === own)?.key;
    const held = new Set(selection.ownHudItems ?? []);
    const record = data.purchases.heroes[own];
    const items = data.items.filter(item => {
      if (held.has(item.key) || item.cost > budget || item.disabledOnHeroes?.includes(ownKey)) return false;
      const sample = record?.items[item.name];
      return !sample || record.matches < 800 || sample.count / record.matches >= .005;
    });
    const settings = {items,enemies,own,phase,purchases:data.purchases,maxCost:budget};
    if (view === 'team') return {sections:{[budget]:teamSections(teamShortlist(recommend(settings),Infinity))}};
    const byHero = {};
    for (const enemy of enemies) byHero[enemy] = recommendForHero(settings, enemy, 4).shortlist;
    return {byHero:{[budget]:byHero}};
  }

  $.GetContextPanel().DeadlockCounterEngine = {liteView, phaseLabels, intentLabels, styleLabels, budgets, calculate, teamSections};
})();
`;
}

export async function buildPanoramaData({source = root, dataDir = join(source, 'data'), output = join(root, 'mod', 'build'),
  assetList, live = false, lite = false} = {}) {
  if (live && lite) throw Error('Choose either --live or --lite');
  const load = async file => JSON.parse(await readFile(join(dataDir, file), 'utf8'));
  const [catalog, purchaseSource, rawItems, assetText, modules] = await Promise.all([
    load('catalog.json'), load('role-purchases.json'), load('raw-items.json'),
    assetList ? readFile(assetList, 'utf8') : null,
    Promise.all(Object.keys(modelData).map(async filename => [filename, await readFile(join(source, filename), 'utf8')])),
  ]);
  const assets = assetText && new Set(assetText.split(/\r?\n/).map(line => line.trim().replace(/^\d+\s+/, '')));
  const declarations = new Map();
  const functions = modules.map(([filename, code]) => splitModule(code, filename, declarations)).join('\n\n');
  const modelNames = Object.values(modelData).flat();
  const config = runInNewContext(`${modelNames.map(name => declarations.get(name)).join('\n')}\n({${modelNames.join(',')}})`,
    {}, {filename:'Panorama model data', timeout:1000});

  const rawImages = new Map(rawItems.map(item => [item.id, item.image]));
  const items = catalog.items.filter(item => (Object.hasOwn(config.rules, item.name) || live && itemEffects(item)) && item.tier <= 4)
    .map(({id,key,name,nameRu,category,cost,tier,image,disabledOnHeroes}) => ({id,key,name,nameRu,category,cost,tier,disabledOnHeroes,
      image:stockImage(image, assets) || stockImage(rawImages.get(id), assets)}));
  const missingItems = Object.keys(config.rules).filter(name => !items.some(item => item.name === name));
  if (missingItems.length) throw new Error(`Counter items absent from the current catalog: ${missingItems.join(', ')}`);
  const heroes = catalog.heroes.map(({id,key,name,nameRu,portrait,minimap}) => ({id,key,name,nameRu,
    portrait:stockImage(portrait, assets), minimap:stockImage(minimap, assets)}));
  const purchases = {metadata:{phaseCutoffsMinutes:purchaseSource.metadata.phaseCutoffsMinutes,opponents:purchaseSource.metadata.opponents}, heroes:Object.fromEntries(heroes.flatMap(({name}) => {
    const record = purchaseSource.heroes[name];
    if (!record) return [];
    const itemRows = items.filter(item => Object.hasOwn(record.items, item.name))
      .map(item => [item.name, record.items[item.name]]);
    if (live) {
      // Sale suggestions also need turnover for inexpensive non-counter gear.
      for (const item of catalog.items) {
        const sample = record.items[item.name];
        if (sample && item.cost <= 1600 && !itemRows.some(([key]) => key === item.name)) {
          itemRows.push([item.name,{count:sample.count,sold:sample.sold}]);
        }
      }
    }
    return [[name, {matches:record.matches, opponentMatches:record.opponentMatches, items:Object.fromEntries(itemRows)}]];
  }))};
  const light = lite ? {ownOnly:true, catalog:{items:catalog.items.map(({key,tier,category,disabledOnHeroes}) =>
    ({key,tier,category,disabledOnHeroes}))}} : undefined;
  if (lite) {
    delete purchases.metadata.opponents;
    for (const record of Object.values(purchases.heroes)) {
      delete record.opponentMatches;
      for (const [name,{count,early,mid,late,meanMinute}] of Object.entries(record.items)) {
        record.items[name] = {count,early,mid,late,meanMinute};
      }
    }
  }
  const {date,clientVersion} = catalog.metadata;
  const {from, through, rank} = purchaseSource.metadata;
  const dynamic = live ? liveModelData(catalog, await load('hero-dossiers.json'), rawItems) : undefined;
  if (dynamic) {
    try {
      const timeline = await load('full-timing.json');
      if (timeline.client === catalog.metadata.clientVersion) dynamic.fullTiming = timeline;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    try {
      const {parity, ...model} = await load('purchase-model.json');
      if (model.client === catalog.metadata.clientVersion) dynamic.purchaseModel = model;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (!dynamic.purchaseModel) console.warn('No purchase model for this catalog, using simulation and purchase counts.');
  }
  const metadata = {date, clientVersion, purchases:{from, through, rank},
    dataVersion:createHash('sha256').update(JSON.stringify({date,clientVersion,from,through,rank,config,heroes,items,purchases,dynamic,light}))
      .digest('hex').slice(0, 12)};
  const data = {schema:1, metadata, heroes, items, purchases, live:dynamic, lite:light, ...config};
  const files = {
    engine:join(output, 'engine', scriptDirectory, 'engine.js'),
    data:join(output, 'data', scriptDirectory, 'data.js'),
  };
  const dataSource = `// Generated local data. Update this VPK independently of the engine.\n` +
    `$.GetContextPanel().DeadlockCounterData = ${jsonLiteral(data)};\n`;
  await Promise.all(Object.values(files).map(file => mkdir(dirname(file), {recursive:true})));
  const dynamicSource = live ? await liveModelSource(source) : '';
  await Promise.all([writeFile(files.engine, engineSource(functions, declarations) + dynamicSource), writeFile(files.data, dataSource)]);
  return {files, data};
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--asset-list')) {
    throw new Error('Usage: node scripts/build-panorama-data.mjs [--asset-list path]');
  }
  const {data, files} = await buildPanoramaData({assetList:args[1]});
  console.log(`Built Panorama engine and data ${data.metadata.dataVersion} (${data.heroes.length} heroes, ${data.items.length} items).`);
  console.log(files.engine);
  console.log(files.data);
  if (args.length) {
    const missing = [...data.heroes.filter(hero => !hero.portrait).map(hero => hero.name),
      ...data.items.filter(item => !item.image).map(item => item.name)];
    if (missing.length) console.log(`Missing stock artwork: ${missing.join(', ')}`);
  }
}
