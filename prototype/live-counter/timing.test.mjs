import {test} from 'node:test';
import assert from 'node:assert/strict';
import {defaultBudget,timingFit} from './predict.mjs';
import {analyzeMatch} from './model.mjs';
import {readFileSync} from 'node:fs';

test('auto budget uses progression, investment and wallet without treating a cap as cash',()=>{
  const own={itemEntries:[]};
  assert.deepEqual([0,7,8,15,16,45].map(m=>defaultBudget(own,m)),[1600,1600,3200,3200,6400,6400]);
  assert.deepEqual([0,1600,1601,3200,3201].map(souls=>defaultBudget({...own,souls},4)),[1600,1600,3200,3200,6400]);
  assert.equal(defaultBudget({itemEntries:[{cost:6400}]},6),3200);
  const x=analyzeMatch({own:{hero:'Wraith',souls:0},minute:5,enemies:[{hero:'Haze'}],candidates:['Plated Armor']});
  assert.equal(x.autoBudget,6400);
  assert.equal(x.byBudget[6400].buyNow.length,0);
});

test('timing interpolates, backs off on sparse heroes and only credits observed transitions',()=>{
  const data={rates:{'*':{a:[60,80]},Mina:{a:[100,140]}},transitions:{b:{a:120}}};
  assert.deepEqual(timingFit(data,{hero:'Mina',recentItem:'b'},4,{key:'a'}),{timing:1.2,sequence:1.2});
  assert.deepEqual(timingFit(data,{hero:'Abrams'},4,{key:'a'}),{timing:.7,sequence:1});
  assert.deepEqual(timingFit(data,{hero:'Mina'},80,{key:'unknown'}),{timing:1,sequence:1});
});

test('shipped Full timeline is bounded and predates evaluation',()=>{
  const d=JSON.parse(readFileSync(new URL('../../data/full-timing.json',import.meta.url)));
  assert.ok(d.through<'2026-12-13' && d.events>=5000);
  for(const hero of Object.values(d.rates))for(const curve of Object.values(hero)){
    assert.equal(curve.length,10);
    assert.ok(curve.every(n=>n>=45&&n<=155));
  }
  for(const p of Object.values(d.transitions))assert.ok(Object.values(p).every(n=>n>100&&n<=135));
});
