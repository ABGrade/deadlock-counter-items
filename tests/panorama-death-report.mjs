import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const context = {};
const script = readFileSync(new URL('../mod/panorama/scripts/deadlock_counter/death-report.js', import.meta.url), 'utf8');
runInNewContext(script, {$:{GetContextPanel:() => context}});
const read = (...panels) => JSON.parse(JSON.stringify(context.DeadlockCounterDeathReport.read(...panels)));

function panel({id, classes = [], text, src, visible = true, children = []} = {}) {
  const descendants = children.flatMap(child => [child, ...child.descendants]);
  return {id, text, src, visible, descendants, BHasClass:name => classes.includes(name),
    FindChildTraverse:name => descendants.find(child => child.id === name),
    FindChildrenWithClassTraverse:name => descendants.filter(child => child.BHasClass(name))};
}

function report({classes = ['ShowingLastLife', 'Full'], total = '1 250', weapon = '60%', spirit = '20%',
  visible, breakdownVisible, ownerArtwork} = {}) {
  return panel({id:'CitadelHudDamageReport', classes, visible, children:[panel({id:'ReportContents', children:[
    panel({id:'ViewingHeroImage', src:ownerArtwork}),
    panel({classes:['DamageValue'], text:'9999'}),
    panel({classes:['DamageBreakdown'], visible:breakdownVisible, children:[
      panel({classes:['weaponDmg'], text:weapon}), panel({classes:['spiritDmg'], text:spirit}),
    ]}),
    panel({classes:['DamageTotal'], children:[panel({classes:['DamageValue'], text:total})]}),
  ]})]});
}

const hazeArtwork = 's2r://panorama/images/heroes/haze_mm_psd.vtex';
const sevenArtwork = 'file://{images}/heroes/seven_sm_psd.vtex';

function summary({kills = true, active = true, damage = '800', ratio = []} = {}) {
  const group = (src, value, lastHit = false) => panel({classes:['hero_damage_summary'], children:[
    panel({id:'hero_image', src}), panel({id:'damages', children:[
      panel({classes:['damage_snippet', ...(lastHit ? ['isKillingBlow'] : [])], children:[
        panel({id:'ability_damage', text:value}), panel({id:'ability_absorbed', text:'400'}),
      ]}),
    ]}),
  ]});
  return panel({id:'hud_damage_summary', classes:['hud_damage_summary', ...(active ? ['active'] : [])], children:[
    panel({classes:['BulletRatioLabel'], text:ratio[0]}), panel({classes:['TechRatioLabel'], text:ratio[1]}),
    panel({id:'heroes', children:[group(hazeArtwork, damage, kills), group(sevenArtwork, '100'),
      group('s2r://panorama/images/npcs/trooper_psd.vtex', '200')]}),
  ]});
}

test('reads the total and percentages only from the visible incoming last death report', () => {
  assert.deepEqual(read(report()), {total:1250, damage:{weapon:750, spirit:250}, sources:[]});
  for (const classes of [['Full'], ['ShowingLastLife','Outgoing'], ['ShowingLastLife','Hidden'], ['ShowingLastLife','Tab'],
    ['ShowingLastLife','gShopOpen']]) {
    assert.equal(read(report({classes})), null);
  }
  assert.equal(read(report({visible:false})), null);
  assert.equal(read(report({classes:['ShowingLastLife','Compact'], breakdownVisible:false})).damage.weapon, 750);
  assert.equal(read(report({weapon:'{i:weapon_damage_percent}%'})), null);
  assert.equal(read(report({total:'11:30'})), null);
  assert.equal(read(report({weapon:'90%', spirit:'20%'})), null);
  const rounded = read(report({total:'1,200', weapon:'51%', spirit:'50%'}));
  assert.ok(Math.abs(rounded.damage.weapon + rounded.damage.spirit - rounded.total) < 1e-8);
});

test('uses the active stock death summary as partial evidence without guessing channels', () => {
  assert.deepEqual(read(null, summary()), {total:900, damage:{}, partial:true, sources:[
    {artwork:hazeArtwork, total:800, killingBlow:true}, {artwork:sevenArtwork, total:100, killingBlow:false},
  ]});
  assert.equal(read(null, summary({kills:false})), null);
  assert.equal(read(null, summary({active:false})), null);
  assert.deepEqual(read(null, summary({ratio:['80%','15%']})).damage, {});
});

test('uses full report damage buckets and drops conflicting partial source totals', () => {
  const matching = read(report(), summary({ratio:['80%','15%']}));
  assert.deepEqual(matching.damage, {weapon:750, spirit:250});
  assert.equal(matching.sources.length, 2);
  const inconsistent = read(report(), summary({damage:'1300'}));
  assert.deepEqual(inconsistent.sources, []);
});

test('rejects a report for another hero when its stock portrait resolves', () => {
  const heroFromArtwork = new Map([[hazeArtwork, 'Haze'], [sevenArtwork, 'Seven']]);
  const resolve = source => heroFromArtwork.get(source);
  assert.equal(read(report({ownerArtwork:sevenArtwork}), summary(), 'Haze', resolve), null);
  assert.equal(read(report({ownerArtwork:hazeArtwork}), summary(), 'Haze', resolve).total, 1250);
  assert.equal(read(report({ownerArtwork:'unresolved'}), null, 'Haze', resolve).total, 1250);
});
