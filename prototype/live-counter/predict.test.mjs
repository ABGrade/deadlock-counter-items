import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {predictMargin,featureNames,fullAdjustment} from './predict.mjs';
import {normalizeSnapshot,analyzeMatch} from './model.mjs';

const model=JSON.parse(readFileSync(new URL('../../data/purchase-model.json',import.meta.url)));
const input={minute:20,scenarioCount:6,own:{hero:'Abrams',items:['Extra Health']},
  enemies:[{hero:'Mina'}],candidates:['Healbane','Knockdown','Colossus','Metal Skin']};

test('compact tree export reproduces native CatBoost raw scores',()=>{
  assert.deepEqual(model.stats.features,featureNames);
  assert.ok(model.parity.length>=10);
  for(const [x,expected] of model.parity) assert.ok(Math.abs(predictMargin(model,x)-expected)<1e-7);
});

test('purchase adjustment needs observed equipment, preserves combat utility and stays bounded',()=>{
  const rows=analyzeMatch(input).team;
  const baseline=analyzeMatch(input,{prediction:false}).team;
  for(const row of rows){
    const original=baseline.find(i=>i.key===row.key);
    assert.equal(original.combatScore,row.combatScore);
    assert.equal(original.prediction,undefined);
    assert.ok(row.prediction.rawFactor>=.68 && row.prediction.rawFactor<=1.33);
    assert.ok(row.prediction.factor>=.55 && row.prediction.factor<=1.65);
    if(!row.combatScore)assert.equal(row.scoreExact,0);
  }
  for(const change of [{minute:51},{own:{hero:'Abrams'}}]){
    assert.ok(analyzeMatch({...input,...change}).team.every(row=>!row.prediction));
  }
});

test('count allies once per effect, ignore stale gear and avoid double correction',()=>{
  const allies=[{hero:'Haze',items:['Healbane','Decay']},{hero:'Bebop',items:['Knockdown'],ageSeconds:180},
    {hero:'Mina',items:['Toxic Bullets'],ageSeconds:120}];
  const rows=analyzeMatch({...input,allies}).team;
  const coverage=rows.find(i=>i.name==='Healbane').allyCoverage;
  assert.equal(coverage.count,2);
  assert.ok(coverage.factor>.74 && coverage.factor<.87);
  assert.equal(rows.find(i=>i.name==='Knockdown').allyCoverage,undefined);
  const known=analyzeMatch({...input,allies,encounter:{allyResponses:[{kind:'antiheal',slot:'1'}]}});
  assert.equal(known.team.find(i=>i.name==='Healbane').allyCoverage,undefined);
});

test('only confirmed full inventories suggest a cheap sale, upgrades do not require one',()=>{
  const items=['Extra Health','Extra Spirit','Extra Stamina','Melee Lifesteal','Rapid Rounds','Headshot Booster',
    'Extended Magazine','Extra Charge','Close Quarters','Grit','Extra Regen','Mystic Burst'];
  const own={hero:'Abrams',items,freeSlots:0,autoReplace:true,souls:10000,sellCredit:500,recentItem:'Knockdown'};
  assert.equal(normalizeSnapshot({...input,own}).own.recentItem,undefined);
  const rows=analyzeMatch({...input,own}).team;
  const sale=rows.find(i=>i.name==='Metal Skin');
  assert.ok(items.includes(sale.replacement));
  assert.equal(sale.walletCost,sale.netCost);
  assert.notEqual(sale.status,'available');
  assert.equal(rows.find(i=>i.name==='Colossus').replacement,undefined);
  const partial=analyzeMatch({...input,own:{...own,items:items.slice(1)}});
  assert.equal(partial.team.find(i=>i.name==='Metal Skin').status,'slot-blocked');
});

test('Full adjusts the learned factor once and limits extra penalties for lifesaving counters',()=>{
  assert.equal(fullAdjustment(undefined,0),undefined);
  assert.equal(fullAdjustment({factor:.68},14.9).factor,.55);
  assert.equal(fullAdjustment({factor:.68},15).factor,.68);
  assert.equal(fullAdjustment({factor:1},0).factor,1);
  assert.equal(fullAdjustment({factor:1.33},0).factor,1.65);
});
