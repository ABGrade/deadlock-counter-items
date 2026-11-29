import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { analyzeMatch } from './model.mjs';

function load(path) {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
}

const example = name => new URL(`./examples/${name}.json`, import.meta.url);
const status = {available: 'можно купить', saving: 'копить', unknown: 'нужно сверить', 'slot-blocked': 'нет слота'};

function show(result) {
  console.log(`${result.own.hero} · ${result.minute} мин. · сценариев ${result.scenarioCount}`);
  console.log(result.inputs === 'synthetic' ? 'Сценарии оценочные, коэффициенты экспериментальные.' :
    'Сценарии заданы во входном файле, коэффициенты экспериментальные.');
  console.table(result.team.map(item => ({
    'Предмет': item.name, 'Балл': item.score, 'Доплата': item.netCost,
    'Δ выживаемости, п. п.': item.survivalGain, 'Покупка': status[item.status],
  })));
  for (const {hero, slot, encounterProbability, byBudget} of result.byHero) {
    const top = byBudget[6400].map(item => `${item.name} ${item.score}`).join(', ');
    console.log(`${hero} [${slot}] · встреча ${Math.round(encounterProbability * 100)}% · ${top || 'положительных вариантов по модели нет'}`);
  }
  const excluded = [...result.missing.unknownOwn, ...result.missing.unsupported];
  if (excluded.length) console.log('Предметы с неполной моделью:', [...new Set(excluded)].join(', '));
  for (const enemy of result.threats) {
    const {bullet, spirit, melee} = enemy.distribution;
    const types = [bullet, spirit, melee].map(value => `${Math.round(value * 100)}%`).join(' / ');
    console.log(`${enemy.hero} [${enemy.slot}] · пули / Spirit / мили: ${types}`);
  }
}

try {
  const {values, positionals} = parseArgs({allowPositionals: true, options: {
    demo: {type: 'boolean'}, json: {type: 'boolean'}, help: {type: 'boolean'},
  }});
  if (values.help) {
    console.log('node prototype/live-counter/cli.mjs [снимок.json] [--json]\nnode prototype/live-counter/cli.mjs --demo');
  } else {
    if (positionals.length > 1 || (values.demo && positionals.length)) throw new Error('Укажи один файл снимка или --demo');
    const demo = values.demo ? ['weapon', 'spirit', 'counterspell'] : [];
    const results = demo.length ? demo.map(name => analyzeMatch(load(example(name)))) :
      [analyzeMatch(load(positionals[0] ?? example('weapon')))];
    if (values.json) console.log(JSON.stringify(demo.length ? results : results[0], null, 2));
    else for (const [index, result] of results.entries()) {
      if (demo.length) console.log(`\n${['Пулевой закуп', 'Spirit-закуп', 'Окна Counterspell'][index]}\n`);
      show(result);
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
