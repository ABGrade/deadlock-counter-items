import { readFile, rename, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const api = 'https://api.deadlock-api.com/v1/analytics';
const day = 86400;
const cohort = {game_mode:'normal', match_mode:'ranked', min_average_badge:91};
const iso = sec => new Date(sec * 1000).toISOString().replace('.000Z', 'Z');
const metrics = {
  kills:'total_kills', deaths:'total_deaths', assists:'total_assists',
  netWorth:'total_net_worth', lastHits:'total_last_hits', damage:'total_player_damage',
  damageTaken:'total_player_damage_taken', maxHealth:'total_max_health',
};

function check(ok, message) {
  if (!ok) throw new Error(message);
}

async function query(endpoint, filters) {
  const url = api + '/' + endpoint + '?' + new URLSearchParams(filters);
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {signal:AbortSignal.timeout(60000)});
    if (attempt < 2 && [429,502,503,504].includes(response.status)) {
      await response.body?.cancel();
      await wait(Math.max(4, Number(response.headers.get('retry-after')) || 0) * 1000);
      continue;
    }
    check(response.ok, endpoint + ' HTTP ' + response.status);
    const rows = await response.json();
    check(Array.isArray(rows) && rows.length, 'Empty ' + endpoint);
    return rows;
  }
}

async function collect(catalog, start, end) {
  const filters = {...cohort, min_unix_timestamp:start, max_unix_timestamp:end};
  const itemFilters = {...filters, min_matches:1};
  const heroStats = await query('hero-stats', {...filters, bucket:'no_bucket'});
  const buyerTotals = await query('item-stats', {...itemFilters, bucket:'hero'});
  const buyerMinutes = {};
  for (const {id} of catalog.heroes) {
    buyerMinutes[id] = await query('item-stats', {...itemFilters, bucket:'game_time_min', hero_ids:id});
  }
  const pairs = await query('hero-counter-stats', {...filters,min_matches:1,same_lane_filter:false});
  const against = {};
  for (const {id} of catalog.heroes) {
    const rows = await query('item-stats', {...itemFilters,bucket:'enemy_hero',hero_ids:id});
    against[id] = rows.map(({item_id,bucket,matches}) => [item_id,bucket,matches]);
  }
  return {pairs,against,filters, minPurchases:1, collectedAt:new Date().toISOString(), heroStats, buyerTotals, buyerMinutes};
}

// Preserve the previous importer's round-half-even at exact binary ties.
function round(value) {
  const rounded = Number(value.toFixed(2));
  return Number.isInteger(value * 8) && !Number.isInteger(value * 4) && Math.round(rounded * 100) % 2 === 1
    ? Math.round((rounded - .01) * 100) / 100 : rounded;
}

export function summarize(source, catalog) {
  const {filters, heroStats, buyerTotals, buyerMinutes, collectedAt, minPurchases} = source;
  check(minPurchases === 1 && Object.keys(cohort).every(k => filters[k] === cohort[k]), 'Unexpected cohort');
  check(filters.min_unix_timestamp < filters.max_unix_timestamp && Number.isFinite(Date.parse(collectedAt)), 'Invalid dates');
  const items = new Map(catalog.items.filter(i => [1,2,3,4].includes(i.tier)).map(i => [i.id, i.name]));
  const heroes = {};
  let heroPicks = 0, heroItemRows = 0, phaseRows = 0;
  for (const {id, name} of catalog.heroes) {
    const stats = heroStats.filter(r => r.hero_id === id);
    check(stats.length === 1, 'Expected one hero-stats row for ' + name);
    const [row] = stats;
    const {matches} = row;
    check(Number.isSafeInteger(matches) && matches > 0, 'Invalid pick count for ' + name);
    const perMatch = {};
    for (const [field, key] of Object.entries(metrics)) {
      check(Number.isFinite(row[key]) && row[key] >= 0, 'Invalid ' + key + ' for ' + name);
      perMatch[field] = round(row[key] / matches);
    }
    heroPicks += matches;
    const record = heroes[name] = {matches, perMatch, items:{}};
    const phases = new Map();
    for (const {item_id, bucket, avg_buy_time_s, matches:count} of buyerMinutes[id] ?? []) {
      if (!(bucket >= 0 && Number.isFinite(avg_buy_time_s) && Math.floor(avg_buy_time_s / 60) === bucket)) continue;
      check(Number.isSafeInteger(count) && count > 0, 'Invalid phase count');
      const bins = phases.get(item_id) ?? [0,0,0];
      bins[bucket < 12 ? 0 : bucket < 24 ? 1 : 2] += count;
      phases.set(item_id, bins);
    }
    const totals = buyerTotals.filter(r => r.bucket === id && items.has(r.item_id))
      .sort((a,b) => b.matches - a.matches || a.item_id - b.item_id);
    for (const {item_id, matches:count, players, sold, avg_buy_time_s} of totals) {
      const item = items.get(item_id);
      check(!Object.hasOwn(record.items, item), 'Duplicate item for ' + name + ': ' + item);
      check(Number.isSafeInteger(count) && count > 0 && count <= matches &&
        Number.isSafeInteger(players) && players > 0 && players <= count &&
        Number.isSafeInteger(sold) && sold >= 0 && sold <= count, 'Invalid totals for ' + name + ': ' + item);
      const meanMinute = Number.isFinite(avg_buy_time_s) ? round(avg_buy_time_s / 60) : null;
      const purchase = record.items[item] = {count, meanMinute, players, sold};
      heroItemRows++;
      const [early,mid,late] = phases.get(item_id) ?? [];
      if (early + mid + late === count) {
        Object.assign(purchase, {early,mid,late});
        phaseRows++;
      }
    }
    check(totals.length, 'Missing items for ' + name);
  }
  const metadata = {
    source:'Deadlock API', date:collectedAt.slice(0,10), from:iso(filters.min_unix_timestamp),
    through:iso(filters.max_unix_timestamp), mode:'Ranked', rank:'Phantom I+ (средний ранг матча)',
    minPurchases, sourceUrl:api + '/item-stats', heroSourceUrl:api + '/hero-stats', collectedAt,
    filters, heroPicks, heroItemRows, phaseRows, phaseCutoffsMinutes:[12,24],
    phaseDenominator:'Historical observations of this item for this buyer hero (count).',
    limitations:[
      'Counts are observations in the selected sample, not estimates of causal counter-item strength.',
      'The denominator for hero item frequency is the number of picks of that hero from hero-stats.',
      'Phase fields are retained only when game_time_min counts sum to the same buyer-item total.',
      'A missing item is unobserved at the dataset\'s reporting threshold, and missing phases are unknown.',
      'Per-match averages describe all builds of a hero together. They are not role labels.',
    ],
  };
  const result = {metadata,heroes};
  if (source.pairs || source.against) addMatchups(result,catalog,source.pairs,source.against);
  return result;
}

// One row per buyer and item, columns follow metadata.opponents. A purchase
// contributes to six opponent buckets. Endpoints may ingest late games between
// requests, so tolerate a small mismatch and omit inconsistent item rows.
export function addMatchups(result,catalog,pairs,against) {
  const {metadata,heroes} = result;
  const opponents = catalog.heroes.map(h => h.name);
  const columns = new Map(catalog.heroes.map((h,i) => [h.id,i]));
  const names = new Map(catalog.items.map(item => [item.id,item.name]));
  let covered = 0, pairCount = 0;
  for (const {name,id} of catalog.heroes) {
    const buyer = heroes[name];
    const totals = opponents.map(()=>0);
    for (const pair of pairs.filter(p=>p.hero_id===id)) {
      const col = columns.get(pair.enemy_hero_id);
      if (col === undefined || pair.enemy_hero_id === id) continue;
      check(!totals[col] && Number.isSafeInteger(pair.matches_played) && pair.matches_played > 0,'Invalid matchup for '+name);
      totals[col] = pair.matches_played;
      pairCount++;
    }
    const sum = row => row.reduce((total,x)=>total+x,0);
    check(Math.abs(sum(totals)-6*buyer.matches) <= Math.max(12,.06*buyer.matches),'Incomplete opponents for '+name);
    buyer.opponentMatches = totals;
    const rows = new Map();
    for (const [itemId,enemyId,count] of against[id]) {
      const col = columns.get(enemyId);
      const item = buyer.items[names.get(itemId)];
      if (col === undefined || !item || id===enemyId) continue;
      const row = rows.get(item) ?? opponents.map(()=>0);
      check(!row[col] && Number.isSafeInteger(count) && count>0 && count<=totals[col]+3,'Invalid opponent purchase for '+name);
      row[col]=count;
      rows.set(item,row);
    }
    let coverage = 0;
    for (const [item,row] of rows) {
      if (Math.abs(sum(row)-6*item.count)>Math.max(6,.06*item.count)) continue;
      item.against=row;
      coverage++;
    }
    check(coverage >= Object.keys(buyer.items).length*.9,'Incomplete matchup purchases for '+name);
    covered+=coverage;
  }
  Object.assign(metadata,{opponents,pairCount,matchupRows:covered,matchupSourceUrl:api+'/hero-counter-stats'});
}

export function serialize(result) {
  return JSON.stringify(result,null,2).replace(/\[\s*\d+(?:,\s*\d+)*\s*\]/g, row=>row.replace(/\s/g,'')).replaceAll('\n','\r\n')+'\r\n';
}

async function main() {
  const {values} = parseArgs({options:{archive:{type:'string'}, from:{type:'string'}, through:{type:'string'}}});
  const data = resolve(import.meta.dirname, '..', 'data');
  const catalog = JSON.parse(await readFile(resolve(data, 'catalog.json'), 'utf8'));
  const today = Math.floor(Date.now() / 1000 / day) * day;
  const end = values.through ? Date.parse(values.through) / 1000 : today;
  const start = values.from ? Date.parse(values.from) / 1000 : end - 7 * day;
  check(start < end && end <= today && Number.isInteger(start) && Number.isInteger(end), 'Use complete days, e.g. --from 2026-11-06 --through 2026-11-09');
  check(!values.archive || !(values.from || values.through), 'Archive includes its own date range');
  const source = values.archive ? JSON.parse(gunzipSync(await readFile(values.archive))) : await collect(catalog, start, end);
  const result = summarize(source, catalog);
  const {heroPicks,heroItemRows,phaseRows,from,through} = result.metadata;
  // A truncated or sparse API response must not silently replace the working snapshot.
  for (const [name, hero] of Object.entries(result.heroes)) {
    const rows = Object.values(hero.items);
    check(hero.matches >= 100 && rows.length >= 50 && rows.filter(r => r.early != null).length >= .9 * rows.length,
      'Insufficient pick, item or timing coverage for ' + name);
  }
  const file = resolve(data, 'role-purchases.json');
  const tmp = file + '.' + process.pid + '.tmp';
  await writeFile(tmp, serialize(result), {flag:'wx'});
  await rename(tmp, file);
  console.log({from,through,heroPicks,heroItemRows,phaseRows});
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.cause?.message ?? error.message);
    process.exitCode = 1;
  });
}
