import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { summarize } from '../scripts/refresh-purchases.mjs';

const catalog = {heroes:[{id:7,name:'Buyer'}], items:[{id:1,tier:3,name:'Item'}]};
function sample() {
  return {
    filters:{game_mode:'normal',match_mode:'ranked',min_average_badge:91,min_unix_timestamp:1,max_unix_timestamp:100},
    minPurchases:1, collectedAt:'2026-11-09T00:00:00Z',
    heroStats:[{hero_id:7,matches:10,total_kills:20,total_deaths:30,total_assists:90,total_net_worth:500000,
      total_last_hits:1000,total_player_damage:200000,total_player_damage_taken:400000,total_max_health:30000}],
    buyerTotals:[{bucket:7,item_id:1,matches:6,players:4,sold:1,avg_buy_time_s:990}],
    buyerMinutes:{7:[11,12,24].map((bucket,i)=>({bucket,item_id:1,matches:i+1,avg_buy_time_s:bucket*60}))},
  };
}

test('buyer timing uses 12/24 minute boundaries and per-match averages use hero picks', () => {
  const {heroes:{Buyer}} = summarize(sample(),catalog);
  assert.equal(Buyer.perMatch.damageTaken,40000);
  assert.deepEqual(Buyer.items.Item,{count:6,players:4,sold:1,meanMinute:16.5,early:1,mid:2,late:3});
});

test('missing timing is unknown and invalid buyer counts are rejected', () => {
  const source = sample();
  source.buyerMinutes[7][0].avg_buy_time_s = 0;
  assert.equal(summarize(source,catalog).heroes.Buyer.items.Item.early,undefined);
  source.buyerTotals[0].players = 7;
  assert.throws(() => summarize(source,catalog), /Invalid totals/);
  source.buyerTotals[0].players = 4;
  source.buyerTotals.push(source.buyerTotals[0]);
  assert.throws(() => summarize(source,catalog), /Duplicate/);
  source.heroStats = [];
  assert.throws(() => summarize(source,catalog), /hero-stats/);
});

test('committed purchase totals and phase coverage are internally consistent', async () => {
  const {heroes,metadata} = JSON.parse(await readFile(new URL('../data/role-purchases.json',import.meta.url)));
  let picks = 0, rows = 0, phases = 0;
  for (const {matches,perMatch,items} of Object.values(heroes)) {
    picks += matches;
    assert.ok(perMatch.damageTaken > 0 && perMatch.maxHealth > 0);
    for (const {count,players,sold,early,mid,late} of Object.values(items)) {
      rows++;
      assert.ok(count <= matches && players > 0 && players <= count && sold >= 0 && sold <= count);
      if (early != null) {
        phases++;
        assert.equal(early + mid + late,count);
      }
    }
  }
  assert.deepEqual([picks,rows,phases],[metadata.heroPicks,metadata.heroItemRows,metadata.phaseRows]);
});

test('opponent columns preserve all six opposing picks and same-buyer purchase totals', async () => {
  const {heroes,metadata} = JSON.parse(await readFile(new URL('../data/role-purchases.json',import.meta.url)));
  assert.equal(metadata.opponents.length,Object.keys(heroes).length);
  let rows=0;
  for (const [name,hero] of Object.entries(heroes)) {
    assert.equal(hero.opponentMatches[metadata.opponents.indexOf(name)],0);
    for (const item of Object.values(hero.items)) {
      if (!item.against) continue;
      assert.equal(item.against.length,metadata.opponents.length);
      assert.ok(Math.abs(item.against.reduce((s,n)=>s+n,0)-6*item.count)<=Math.max(6,item.count*.06));
      rows++;
    }
  }
  assert.equal(rows,metadata.matchupRows);
});
