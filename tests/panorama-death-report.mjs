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
  visible, breakdownVisible, ownerArtwork, rows = [], rowsClasses = [], columns = []} = {}) {
  return panel({id:'CitadelHudDamageReport', classes, visible, children:[panel({id:'ReportContents', children:[
    panel({id:'ViewingHeroImage', src:ownerArtwork}),
    panel({classes:['DamageValue'], text:'9999'}),
    panel({classes:['DamageBreakdown'], visible:breakdownVisible, children:[
      panel({classes:['weaponDmg'], text:weapon}), panel({classes:['spiritDmg'], text:spirit}),
    ]}),
    panel({classes:['DamageTotal'], children:[panel({classes:['DamageValue'], text:total})]}),
    panel({id:'DamageByHero', classes:['DamageByHero'], children:columns}),
    panel({id:'DamageByAbility', classes:rowsClasses, children:[panel({id:'Data', children:rows})]}),
  ]})]});
}

const hazeArtwork = 's2r://panorama/images/heroes/haze_mm_psd.vtex';
const sevenArtwork = 'file://{images}/heroes/seven_sm_psd.vtex';

function summary({kills = true, active = true, damage = '800', ratio = [], portraits = [hazeArtwork, sevenArtwork]} = {}) {
  const group = (src, value, lastHit = false) => panel({classes:['hero_damage_summary'], children:[
    panel({id:'hero_image', src}), panel({id:'damages', children:[
      panel({classes:['damage_snippet', ...(lastHit ? ['isKillingBlow'] : [])], children:[
        panel({id:'ability_damage', text:value}), panel({id:'ability_absorbed', text:'400'}),
        panel({id:'ability_name', text:lastHit ? 'Bullet Dance' : 'Basic attack'}),
      ]}),
    ]}),
  ]});
  return panel({id:'hud_damage_summary', classes:['hud_damage_summary', ...(active ? ['active'] : [])], children:[
    panel({classes:['BulletRatioLabel'], text:ratio[0]}), panel({classes:['TechRatioLabel'], text:ratio[1]}),
    panel({id:'heroes', children:[group(portraits[0], damage, kills), group(portraits[1], '100'),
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
  ], finishingHit:{artwork:hazeArtwork, ability:'Bullet Dance', sourceDamage:800}});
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
  assert.equal(inconsistent.finishingHit, undefined);
});

test('rejects a report for another hero when its stock portrait resolves', () => {
  const heroFromArtwork = new Map([[hazeArtwork, 'Haze'], [sevenArtwork, 'Seven']]);
  const resolve = source => heroFromArtwork.get(source);
  assert.equal(read(report({ownerArtwork:sevenArtwork}), summary(), 'Haze', resolve), null);
  assert.equal(read(report({ownerArtwork:hazeArtwork}), summary(), 'Haze', resolve).total, 1250);
  assert.equal(read(report({ownerArtwork:'unresolved'}), null, 'Haze', resolve).total, 1250);
});

test('uses visible unit portraits in native damage rows when the short recap is unavailable', () => {
  const heroFromArtwork = new Map([[hazeArtwork, 'Haze'], [sevenArtwork, 'Seven']]);
  const resolve = source => heroFromArtwork.get(source);
  const makeRow = (src, damage, options = {}) => {
    const artwork = panel({id:'RowImage', src, visible:options.imageVisible});
    if (options.other) artwork.GetAttributeString = () => options.other;
    return panel({classes:['AbilityDamageContainer'], visible:options.rowVisible, children:[
      artwork, panel({classes:['DamageValue'], text:damage}),
    ]});
  };
  const first = makeRow(hazeArtwork, '350');
  const second = makeRow(undefined, '200', {other:hazeArtwork});
  const rows = [first, first, second, makeRow(sevenArtwork, '250'),
    makeRow(hazeArtwork, '100', {other:sevenArtwork}), makeRow(hazeArtwork, '500', {imageVisible:false}),
    makeRow(sevenArtwork, '500', {rowVisible:false}), makeRow('s2r://panorama/images/npcs/trooper_psd.vtex', '100'),
    makeRow(sevenArtwork, '{i:damage}')];
  const observed = read(report({rows}), null, null, resolve);
  assert.deepEqual(observed, {total:1250, damage:{weapon:750, spirit:250}, sources:[
    {artwork:hazeArtwork, total:550, killingBlow:false}, {artwork:sevenArtwork, total:250, killingBlow:false},
  ]});
  assert.deepEqual(read(report({rows, rowsClasses:['HideUnitImage']}), null, null, resolve).sources, []);
  assert.deepEqual(read(report({rows:[...rows, makeRow(sevenArtwork, '500')]}), null, null, resolve).sources, []);
  const preferred = read(report({rows}), summary(), null, resolve);
  assert.equal(preferred.sources[0].total, 800);
  assert.equal(preferred.sources[0].killingBlow, true);
});

test('reads the marked finishing ability when the native row portrait is unavailable', () => {
  const row = panel({classes:['AbilityDamageContainer', 'isKillingBlow'], children:[
    panel({id:'RowImage'}),
    panel({classes:['AbilityDamageBarContainer'], children:[
      panel({classes:['DamageValueContainer'], children:[panel({classes:['DamageValue'], text:'507'})]}),
      panel({classes:['DamageBarInner'], children:[panel({classes:['AbilityName'], text:'Bullet Dance'}),
        panel({classes:['ExtraInfoContainer'], children:[panel({classes:['killing_blow']})]})]}),
    ]}),
  ]});
  const noPortrait = read(report({rows:[row], rowsClasses:['HideUnitImage']}), null, 'Warden', () => undefined);
  assert.deepEqual(noPortrait, {total:1250, damage:{weapon:750, spirit:250}, sources:[],
    finishingHit:{artwork:null, ability:'Bullet Dance', sourceDamage:507}});
  assert.equal(read(report({rows:[row], total:'500'})).finishingHit, undefined);
});

test('keeps the active short recap finishing ability when the full recap supplies the total', () => {
  const noPortraits = summary({portraits:[]});
  assert.equal(read(null, noPortraits), null);
  assert.deepEqual(read(report(), noPortraits), {total:1250, damage:{weapon:750, spirit:250}, sources:[],
    finishingHit:{artwork:null, ability:'Bullet Dance', sourceDamage:800}});
  assert.equal(read(report(), summary({portraits:[], damage:'1300'})).finishingHit, undefined);
});

const chartHeroes = new Map([['hero_ghost', 'Lady Geist'], ['hero_haze', 'Haze'], ['hero_warden', 'Warden']]);
const resolveChartHero = key => chartHeroes.get(key);

function nativeColumn(key, uppervalue, {visible, max = 300, neutral = false, missing = false} = {}) {
  const bar = Object.assign(panel({id:'DamageRatioProgressBar'}), {min:0, max, uppervalue});
  return panel({id:`DamageBy_${key}`, classes:['HeroDamageColumn', ...(neutral ? ['Neutrals'] : [])], visible,
    children:[panel({id:'HeroImage'}), ...(missing ? [] : [bar])]});
}

function markedRow(damage, ability = 'Урон от пуль') {
  return panel({id:'AbilityDamage_citadel_weapon_ghost_set', classes:['AbilityDamageContainer', 'isKillingBlow'], children:[
    panel({id:'RowImage'}), panel({classes:['DamageValue'], text:damage}), panel({classes:['AbilityName'], text:ability}),
  ]});
}

test('reads the proved compact recap with a single stock hero column and marked row', () => {
  const maximum = 91.20000457763672;
  const recap = report({classes:['ShowingLastLife','Compact'], total:'86', weapon:'100%', spirit:'0%', rows:[markedRow('86')],
    columns:[nativeColumn('hero_warden', 0, {visible:false, max:maximum}), nativeColumn('Neutrals', 0, {neutral:true, max:maximum}),
      nativeColumn('hero_ghost', maximum, {max:maximum})]});
  assert.deepEqual(read(recap, null, 'Warden', resolveChartHero), {total:86, damage:{weapon:86, spirit:0},
    sources:[{artwork:'hero_ghost', total:86, killingBlow:true}],
    finishingHit:{artwork:'hero_ghost', ability:'Урон от пуль', sourceDamage:86}, sourceMethod:'hero_chart'});
});

test('uses all visible contributions in the chart denominator and leaves a multiple-source finishing hero unknown', () => {
  const columns = [nativeColumn('hero_ghost', 100), nativeColumn('hero_haze', 50), nativeColumn('Neutrals', 25, {neutral:true}),
    nativeColumn('hero_unknown', 25), nativeColumn('hero_warden', 1000, {visible:false, max:1000})];
  const recap = report({total:'400', rows:[markedRow('86')], columns});
  assert.deepEqual(read(recap, null, 'Warden', resolveChartHero), {total:400, damage:{weapon:240, spirit:80},
    sources:[{artwork:'hero_ghost', total:200, killingBlow:false}, {artwork:'hero_haze', total:100, killingBlow:false}],
    finishingHit:{artwork:null, ability:'Урон от пуль', sourceDamage:86}, sourceMethod:'hero_chart'});
});

test('preserves verified per-row source amounts when the stock chart is also available', () => {
  const recap = report({columns:[nativeColumn('hero_haze', 250)]});
  const resolve = value => value === hazeArtwork ? 'Haze' : resolveChartHero(value);
  const result = read(recap, summary({portraits:[hazeArtwork]}), 'Warden', resolve);
  assert.deepEqual(result.sources,[{artwork:hazeArtwork,total:800,killingBlow:true}]);
  assert.equal(result.sourceMethod,undefined);
});

test('declines attribution when a visible stock column is invalid or the recap total is unpopulated', () => {
  for (const invalid of [nativeColumn('Neutrals', NaN), nativeColumn('Neutrals', 0, {missing:true}),
    nativeColumn('Neutrals', '10'), nativeColumn('Neutrals', 301), nativeColumn('hero_ghost', 20)]) {
    const recap = report({rows:[markedRow('86')], columns:[nativeColumn('hero_ghost', 100), invalid]});
    assert.deepEqual(read(recap, null, 'Warden', resolveChartHero).sources, []);
    assert.equal(read(recap, null, 'Warden', resolveChartHero).finishingHit.artwork, null);
  }
  assert.equal(read(report({total:'{d:total_damage}', columns:[nativeColumn('hero_ghost', 100)]}),
    null, 'Warden', resolveChartHero), null);
});
