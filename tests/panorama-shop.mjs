import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { patchShop, stockInventory } from '../scripts/build-panorama-mod.mjs';

const code = readFileSync(new URL('../mod/panorama/scripts/deadlock_counter/shop.js', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../mod/panorama/styles/deadlock_counter/shop.css', import.meta.url), 'utf8');

class Panel {
  constructor(parent = null) {
    this.parent = parent;
    this.children = [];
    this.classes = new Set();
    this.events = {};
    this.hittest = true;
    this.hittestchildren = true;
    if (parent) parent.children.push(this);
  }
  AddClass(name) { this.classes.add(name); }
  BHasClass(name) { return this.classes.has(name); }
  RemoveClass(name) { this.classes.delete(name); }
  SetHasClass(name, active) { if (active) this.AddClass(name); else this.RemoveClass(name); }
  SetPanelEvent(name, callback) { this.events[name] = callback; }
  RemoveAndDeleteChildren() { this.children = []; }
  FindChildrenWithClassTraverse(name) {
    return this.children.flatMap(child => [
      ...(child.BHasClass(name) ? [child] : []), ...child.FindChildrenWithClassTraverse(name),
    ]);
  }
  GetParent() { return this.parent; }
  IsValid() { return true; }
  Children() { return this.children.slice(); }
  SetImage(path) { this.image = path; }
}

function setNativeShopOpen(shop, open) {
  shop.SetHasClass('gShopOpen', open);
  shop.events.StyleClassesChanged();
}

function runScheduled(scheduled) {
  const [id, callback] = [...scheduled][0];
  scheduled.delete(id);
  callback();
}

function fixture(snapshot, items = [], itemAdapter, withLayout = false, live = false, recap, initiallyOpen = !live, telemetry, lite = false) {
  const shop = new Panel();
  shop.AddClass('showingFavorites');
  shop.SetHasClass('gShopOpen', initiallyOpen);
  const root = new Panel(shop);
  shop.FindChildTraverse = id => id === 'DeadlockCounterPanel' ? root : null;
  const names = ['Haze', 'Mina', 'Abrams', 'Lash', 'Bebop', 'Ivy', 'Wraith'];
  shop.DeadlockCounterData = {schema:1, heroes:names.map(name => ({name, minimap:'minimap/' + name}))};
  shop.DeadlockCounterItems = itemAdapter;
  const empty = {best:[], defense:[], hybrid:[]};
  const phase = {sections:{1600:empty,3200:empty,6400:{
    best:items.slice(0, 2), defense:items.slice(2, 6), hybrid:items.slice(6),
  }}, byHero:Object.fromEntries([1600, 3200, 6400].map(budget => [budget,
    Object.fromEntries(names.map(name => [name, items.filter(item => item.cost <= budget)])),
  ]))};
  const batch = {phases:{any:phase}};
  let calls = 0;
  let rosterReads = 0;
  let input;
  shop.DeadlockCounterEngine = {calculate(_data, _snapshot, phases) {
    assert.deepEqual(Array.from(phases), ['any']);
    calls += 1;
    return batch;
  }};
  if (live) {
    shop.DeadlockCounterData.live = {schema:1};
    shop.DeadlockCounterTelemetry = telemetry;
    shop.DeadlockCounterEngine.beginLive = function* (_data, snapshot) {
      calls += 1;
      input = snapshot;
      for (let step = 0; step < (snapshot.modelYieldsFixture ?? 1); step += 1) yield;
      if (snapshot.failedModelFixture) throw new RangeError('Fixture runtime failure');
      return {...batch, autoBudget:snapshot.autoBudget, diagnostic:{scenarioCount:12,
        partialInventories:(snapshot.enemyLoadouts ?? []).filter(entry => entry?.items.length).length,
        deathHistory:{count:snapshot.deaths?.length ?? 0}}};
    };
  }
  if (lite) {
    shop.DeadlockCounterData.lite = {ownOnly:true};
    shop.DeadlockCounterEngine.liteView = () => { calls++; return phase; };
  }
  shop.DeadlockCounterDeathReport = recap && {read:() => recap.reading};
  shop.DeadlockCounterRoster = {create:() => ({read:() => { rosterReads += 1; return {...snapshot}; },
    readDeaths:recap && (() => ({...recap.status})), heroFromArtwork:recap && (artwork => artwork ? 'Wraith' : undefined)})};
  const scheduled = new Map();
  const background = new Map();
  const messages = [];
  let timer = 0;
  let backgroundDelay;
  const $ = {
    GetContextPanel:() => shop,
    CreatePanel:(_, parent) => {
      const child = new Panel(parent);
      if (withLayout) {
        child.actuallayoutwidth = 1101;
        child.actuallayoutheight = 963;
        child.actualxoffset = 36.44;
        child.actualyoffset = 611.75;
        child.actualuiscale_x = 1.25;
        child.actualuiscale_y = 1.25;
        child.SetPositionInPixels = (...position) => { child.position = position; };
      }
      return child;
    },
    Schedule:(delay, callback) => {
      if (delay >= 1) backgroundDelay = delay;
      (delay >= 1 ? background : scheduled).set(++timer, callback);
      return timer;
    },
    CancelScheduled:id => { scheduled.delete(id); background.delete(id); },
    RegisterEventHandler:(name, target, callback) => { target.events[name] = callback; },
    Msg:message => messages.push(message),
  };
  runInNewContext(code, {$});
  if (initiallyOpen) runScheduled(scheduled);
  return {shop, root, scheduled, background, messages, calls:() => calls, reads:() => rosterReads, input:() => input,
    backgroundDelay:() => backgroundDelay};
}

test('a warm HUD uses coarse time in combat and refreshes the exact minute on opening', () => {
  const snapshot = {ready:true, training:false, own:'Haze', enemies:['Mina'], key:'match', matchEpoch:1, minute:0,
    diagnostic:{phase:'countdown'}, enemyLoadouts:[{items:['upgrade_metal_skin'], inventory:'partial', ageSeconds:0}]};
  let stockReads = 0;
  const adapter = {ownedLoadout:() => { stockReads += 1; return {items:[], souls:600}; }, hideTooltip() {}, bindTooltip() {}};
  const {shop, root, background, scheduled, calls, reads} = fixture(snapshot,
    [{name:'Ready', cost:1600, hits:[]}], adapter, false, true);
  const cards = () => root.FindChildrenWithClassTraverse('DCItemName').map(card => card.text);
  assert.equal(background.size, 1);
  runScheduled(background);
  while (scheduled.size) runScheduled(scheduled);
  assert.equal(calls(), 1);
  assert.equal(stockReads, 0);
  assert.equal(root.children.length, 0);
  snapshot.minute = 4;
  snapshot.enemyLoadouts[0].ageSeconds = 30;
  runScheduled(background);
  assert.equal(scheduled.size, 0);
  assert.equal(calls(), 1);
  setNativeShopOpen(shop,true);
  shop.DeadlockCounterApp.open();
  assert.deepEqual(cards(), ['Ready']);
  assert.equal(reads(), 3);
  assert.equal(stockReads, 1);
  assert.equal(background.size, 1);
  assert.equal(scheduled.size, 1);
  while (scheduled.size) runScheduled(scheduled);
  assert.equal(calls(), 2);
  snapshot.minute = 5;
  runScheduled(background);
  assert.deepEqual(cards(), ['Ready']);
  assert.equal(root.FindChildrenWithClassTraverse('DCEvidence').length, 0);
  while (scheduled.size) runScheduled(scheduled);
  assert.equal(calls(), 3);
});

test('a late HUD gets a bounded early retry before the ordinary background interval', () => {
  const snapshot = {ready:false, own:null, enemies:[], reason:'hud', matchEpoch:1, diagnostic:{phase:'hud'}};
  const {shop, root, background, scheduled, calls, backgroundDelay} = fixture(snapshot,
    [{name:'Ready', cost:1600, hits:[]}], undefined, false, true);
  for (let retry = 0; retry < 4; retry++) {
    runScheduled(background);
    assert.equal(backgroundDelay(), 2);
    assert.equal(scheduled.size, 0);
  }
  runScheduled(background);
  assert.equal(backgroundDelay(), 15);
  Object.assign(snapshot, {ready:true, training:true, own:'Haze', enemies:['Mina'], reason:''});
  runScheduled(background);
  while (scheduled.size) runScheduled(scheduled);
  assert.equal(calls(), 1);
  setNativeShopOpen(shop,true);
  shop.DeadlockCounterApp.open();
  assert.equal(root.FindChildrenWithClassTraverse('DCItemName')[0].text, 'Ready');
  assert.equal(scheduled.size, 0);
});

test('pending work drops on identity changes and never renders another match or hero', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], key:'match', matchEpoch:1, minute:13,
    modelYieldsFixture:60};
  const {shop, root, background, scheduled, calls, input} = fixture(snapshot,
    [{name:'Prior', cost:1600, hits:[]}], undefined, false, true);
  assert.equal(background.size, 1);
  runScheduled(background);
  while (scheduled.size) runScheduled(scheduled);
  const cards = () => root.FindChildrenWithClassTraverse('DCItemName').map(card => card.text);
  setNativeShopOpen(shop,true);
  shop.DeadlockCounterApp.open();
  assert.deepEqual(cards(), ['Prior']);
  setNativeShopOpen(shop,false);
  snapshot.enemyLoadouts = [{items:['upgrade_metal_skin'], inventory:'partial', ageSeconds:0}];
  runScheduled(background);
  runScheduled(scheduled);
  assert.equal(calls(), 2);
  assert.equal(scheduled.size, 1);
  Object.assign(snapshot, {own:'Wraith', matchEpoch:2});
  setNativeShopOpen(shop,true);
  shop.DeadlockCounterApp.open();
  assert.deepEqual(cards(), []);
  assert.equal(scheduled.size, 1);
  while (scheduled.size) runScheduled(scheduled);
  assert.equal(calls(), 3);
  assert.equal(input().own, 'Wraith');
  assert.equal(input().matchEpoch, 2);
  assert.deepEqual(cards(), ['Prior']);
});

test('confirmed full bags allow replacement and only an unambiguous addition establishes purchase order', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], matchEpoch:1,
    ownHudItems:Array.from({length:11}, (_, i) => 'upgrade_' + i), ownHudInventory:'known'};
  const {background, scheduled, calls, input} = fixture(snapshot, [], undefined, false, true);
  function refresh() {
    runScheduled(background);
    while (scheduled.size) runScheduled(scheduled);
    return input().ownLoadout;
  }
  assert.equal(refresh().recentItem,undefined);
  snapshot.ownHudItems.push('upgrade_11');
  const full = refresh();
  assert.equal(full.freeSlots,0);
  assert.equal(full.autoReplace,true);
  assert.equal(full.recentItem,'upgrade_11');
  snapshot.allies = [{hero:'Bebop',items:['upgrade_decay'],inventory:'partial',ageSeconds:0}];
  assert.equal(refresh().recentItem,'upgrade_11');
  assert.equal(calls(),3);
  snapshot.ownHudInventory = 'partial';
  assert.equal(refresh().autoReplace,undefined);
  snapshot.ownHudInventory = 'known';
  snapshot.ownHudItems.splice(0,2,'upgrade_a','upgrade_b');
  assert.equal(refresh().recentItem,undefined);
});

test('warm recommendations distinguish hidden own inventory from selling the last item', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], matchEpoch:1,
    ownHudItems:['upgrade_metal_skin'], ownHudInventory:'known'};
  let observed;
  const telemetry = {observe:entry => { observed = entry.ownLoadout; }, calculated() {}};
  const {background, scheduled, calls, input} = fixture(snapshot, [], undefined, false, true, undefined, false, telemetry);
  runScheduled(background);
  while (scheduled.size) runScheduled(scheduled);
  assert.deepEqual(Array.from(input().ownLoadout.items), ['upgrade_metal_skin']);
  assert.equal(observed.inventory, 'known');
  snapshot.ownHudItems = undefined;
  snapshot.ownHudInventory = undefined;
  runScheduled(background);
  assert.equal(scheduled.size, 0);
  assert.deepEqual(Array.from(observed.items), ['upgrade_metal_skin']);
  assert.equal(observed.inventory, 'partial');
  snapshot.ownHudItems = [];
  snapshot.ownHudInventory = 'known';
  runScheduled(background);
  while (scheduled.size) runScheduled(scheduled);
  assert.equal(calls(), 2);
  assert.deepEqual(Array.from(input().ownLoadout.items), []);
  assert.equal(observed.inventory, 'known');
});

test('a partial HUD read preserves stock purchases until a complete read replaces them', () => {
  const snapshot = {ready:true, training:false, own:'Warden', enemies:['Mina'], matchEpoch:1};
  const adapter = {ownedLoadout:() => ({items:['upgrade_metal_skin','upgrade_counterspell'], souls:600})};
  let observed;
  const telemetry = {observe:entry => { observed = entry.ownLoadout; }, calculated() {}};
  const {shop, background, scheduled, calls, input} = fixture(snapshot, [], adapter, false, true, undefined, false, telemetry);
  setNativeShopOpen(shop, true);
  while (scheduled.size) runScheduled(scheduled);
  assert.deepEqual(Array.from(observed.items), ['upgrade_counterspell','upgrade_metal_skin']);
  setNativeShopOpen(shop, false);

  snapshot.ownHudItems = [];
  runScheduled(background);
  assert.equal(scheduled.size, 0);
  assert.deepEqual(Array.from(observed.items), ['upgrade_counterspell','upgrade_metal_skin']);

  snapshot.ownHudItems = ['upgrade_metal_skin'];
  snapshot.ownHudInventory = 'partial';
  runScheduled(background);
  assert.equal(scheduled.size, 0);
  assert.deepEqual(Array.from(observed.items), ['upgrade_counterspell','upgrade_metal_skin']);
  assert.equal(observed.inventory, 'partial');

  snapshot.ownHudItems = ['upgrade_counterspell','upgrade_metal_skin'];
  snapshot.ownHudInventory = 'known';
  runScheduled(background);
  assert.equal(scheduled.size, 0);
  assert.equal(observed.inventory, 'known');

  snapshot.ownHudItems = ['upgrade_metal_skin'];
  runScheduled(background);
  while (scheduled.size) runScheduled(scheduled);
  assert.equal(calls(), 2);
  assert.deepEqual(Array.from(input().ownLoadout.items), ['upgrade_metal_skin']);
  assert.equal(observed.inventory, 'known');
});

test('unread own inventory does not become an empty loadout or carry over to another mode', () => {
  const snapshot = {ready:true, training:false, own:'Haze', enemies:['Mina'], matchEpoch:1,
    ownHudItems:['upgrade_metal_skin'], ownHudInventory:'known'};
  const adapter = {ownedLoadout:() => ({items:[], souls:600})};
  const {shop, background, scheduled, input} = fixture(snapshot, [], adapter, false, true);
  runScheduled(background);
  while (scheduled.size) runScheduled(scheduled);
  assert.deepEqual(Array.from(input().ownLoadout.items), ['upgrade_metal_skin']);
  Object.assign(snapshot, {training:true, ownHudItems:undefined, ownHudInventory:undefined});
  setNativeShopOpen(shop, true);
  while (scheduled.size) runScheduled(scheduled);
  assert.equal(input().ownLoadout.items, undefined);
  assert.equal(input().ownLoadout.inventory, 'unknown');
  assert.equal(input().ownLoadout.souls, 600);
});

test('a stock upgrade removes a proven consumed component and keeps unseen purchases', () => {
  const snapshot = {ready:true, training:false, own:'Warden', enemies:['Mina'], matchEpoch:1, matchSecond:563};
  let stockOwn = {items:['upgrade_health','upgrade_non_player_bonus','upgrade_pristine_emblem','upgrade_rapid_rounds'],
    consumed:[], souls:600};
  const adapter = {ownedLoadout:() => stockOwn};
  const {shop, background, scheduled, calls, input} = fixture(snapshot, [], adapter, false, true);
  setNativeShopOpen(shop, true);
  while (scheduled.size) runScheduled(scheduled);
  assert.deepEqual(Array.from(input().ownLoadout.items), [
    'upgrade_health','upgrade_non_player_bonus','upgrade_pristine_emblem','upgrade_rapid_rounds',
  ]);
  setNativeShopOpen(shop, false);

  snapshot.matchSecond = 565;
  stockOwn = {items:['upgrade_non_player_bonus_sacrifice','upgrade_rapid_rounds'],
    consumed:['upgrade_non_player_bonus'], souls:600};
  setNativeShopOpen(shop, true);
  while (scheduled.size) runScheduled(scheduled);
  assert.deepEqual(Array.from(input().ownLoadout.items), [
    'upgrade_health','upgrade_non_player_bonus_sacrifice','upgrade_pristine_emblem','upgrade_rapid_rounds',
  ]);
  setNativeShopOpen(shop, false);
  runScheduled(background);
  assert.equal(scheduled.size, 0);
  assert.equal(calls(), 2);
});

test('a transient roster read keeps the same hero inventory and a new match clears it', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], matchEpoch:1,
    ownHudItems:['upgrade_metal_skin'], ownHudInventory:'known'};
  const {background, scheduled, input} = fixture(snapshot, [], undefined, false, true);
  const readBackground = () => {
    runScheduled(background);
    while (scheduled.size) runScheduled(scheduled);
  };
  readBackground();
  assert.deepEqual(Array.from(input().ownLoadout.items), ['upgrade_metal_skin']);
  Object.assign(snapshot, {ready:false, own:null, enemies:[], reason:'hud',
    training:false, ownHudItems:undefined, ownHudInventory:undefined});
  readBackground();
  Object.assign(snapshot, {ready:true, own:'Haze', training:true, enemies:['Mina'], reason:''});
  readBackground();
  assert.deepEqual(Array.from(input().ownLoadout.items ?? []), ['upgrade_metal_skin']);
  snapshot.matchEpoch = 2;
  readBackground();
  assert.equal(input().ownLoadout.items, undefined);
});

test('reordered or added training opponents keep inventory for the current hero only', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], matchEpoch:1,
    ownHudItems:['upgrade_metal_skin'], ownHudInventory:'known'};
  const {background, scheduled, input} = fixture(snapshot, [], undefined, false, true);
  const readBackground = () => {
    runScheduled(background);
    while (scheduled.size) runScheduled(scheduled);
  };
  readBackground();
  Object.assign(snapshot, {enemies:['Mina','Lash'], ownHudItems:undefined, ownHudInventory:undefined});
  readBackground();
  assert.deepEqual(Array.from(input().ownLoadout.items ?? []), ['upgrade_metal_skin']);
  snapshot.enemies = ['Lash','Mina'];
  readBackground();
  assert.deepEqual(Array.from(input().ownLoadout.items), ['upgrade_metal_skin']);
  snapshot.own = 'Bebop';
  readBackground();
  assert.equal(input().ownLoadout.items, undefined);
});

test('current stock upgrade evidence supersedes a component still shown by the HUD', () => {
  const snapshot = {ready:true, training:false, own:'Warden', enemies:['Mina'], matchEpoch:1,
    ownHudItems:['upgrade_health','upgrade_non_player_bonus'], ownHudInventory:'known'};
  const adapter = {ownedLoadout:() => ({items:['upgrade_non_player_bonus_sacrifice'],
    consumed:['upgrade_non_player_bonus'], souls:600})};
  const {shop, scheduled, input} = fixture(snapshot, [], adapter, false, true);
  setNativeShopOpen(shop, true);
  while (scheduled.size) runScheduled(scheduled);
  assert.deepEqual(Array.from(input().ownLoadout.items), ['upgrade_health','upgrade_non_player_bonus_sacrifice']);
  assert.equal(input().ownLoadout.inventory, 'partial');
});

test('stock death is captured while shop is closed, included once, and cleared for the next match', () => {
  const hud = new Panel();
  hud.FindChildTraverse = id => ({id});
  const snapshot = {ready:true, training:false, own:'Mina', enemies:['Wraith'], key:'match', matchEpoch:1, minute:15, matchSecond:930};
  const recap = {status:{hud, matchEpoch:1, deathCount:0, localDead:false, localHero:'Mina', matchSecond:900},
    reading:{total:1000, damage:{weapon:820, spirit:180}, sources:[{artwork:'hero', total:1000}]}};
  const {shop, scheduled, calls, input, messages} = fixture(snapshot, [], undefined, false, true, recap);
  const tick = () => {
    const [id, callback] = [...scheduled][0];
    scheduled.delete(id);
    callback();
  };
  recap.status.localDead = true;
  hud.events.StyleClassesChanged();
  tick();
  assert.equal(calls(), 0);
  recap.status.deathCount = 1;
  tick();
  assert.equal(calls(), 0);
  hud.events.StyleClassesChanged();
  assert.equal(scheduled.size, 0);
  recap.status.localDead = false;
  hud.events.StyleClassesChanged();
  setNativeShopOpen(shop, true);
  shop.DeadlockCounterApp.open();
  while (scheduled.size) tick();
  assert.equal(input().deaths.length, 1);
  assert.equal(input().deaths[0].sources[0].slot, '1');
  assert.equal(input().deaths[0].ageSeconds, 30);
  assert.ok(messages.some(message => message.includes('"sample":"captured"')));
  setNativeShopOpen(shop, false);
  snapshot.matchEpoch = 2;
  recap.status.matchEpoch = 2;
  recap.status.deathCount = 0;
  hud.events.StyleClassesChanged();
  setNativeShopOpen(shop, true);
  shop.DeadlockCounterApp.open();
  while (scheduled.size) tick();
  assert.equal(input().deaths, undefined);
});

test('late stock recap gets only one extra capture window when it becomes visible', () => {
  const hud = new Panel();
  const report = new Panel(hud);
  hud.FindChildTraverse = id => id === 'CitadelHudDamageReport' ? report : null;
  const snapshot = {ready:true, training:false, own:'Mina', enemies:['Wraith'], key:'match', matchEpoch:1, minute:15};
  const recap = {status:{hud, matchEpoch:1, deathCount:1, localDead:true, localHero:'Mina'}};
  const {shop, scheduled, input} = fixture(snapshot, [], undefined, false, true, recap);
  const flush = () => {
    while (scheduled.size) {
      const [id, callback] = [...scheduled][0];
      scheduled.delete(id);
      callback();
    }
  };
  flush();
  report.events.StyleClassesChanged();
  assert.equal(scheduled.size, 0);
  report.AddClass('ShowingLastLife');
  report.events.StyleClassesChanged();
  assert.equal(scheduled.size, 1);
  recap.reading = {total:1000, damage:{weapon:820, spirit:180}, sources:[]};
  flush();
  setNativeShopOpen(shop, true);
  shop.DeadlockCounterApp.open();
  flush();
  assert.equal(input().deaths.length, 1);
  setNativeShopOpen(shop, false);

  recap.status.localDead = false;
  hud.events.StyleClassesChanged();
  recap.status.localDead = true;
  recap.status.deathCount = 2;
  recap.reading = null;
  hud.events.StyleClassesChanged();
  flush();
  report.events.StyleClassesChanged();
  assert.equal(scheduled.size, 1);
  flush();
  report.events.StyleClassesChanged();
  assert.equal(scheduled.size, 0);
});

test('waits for later death counts and keeps repeated native damage at reduced confidence', () => {
  const hud = new Panel();
  hud.FindChildTraverse = () => null;
  const snapshot = {ready:true, training:false, own:'Mina', enemies:['Wraith'], key:'match', matchEpoch:1, minute:15};
  const recap = {status:{hud, matchEpoch:1, deathCount:0, localDead:false, localHero:'Mina'}};
  const {shop, scheduled, input} = fixture(snapshot, [], undefined, false, true, recap);
  const tick = () => {
    const [id, callback] = [...scheduled][0];
    scheduled.delete(id);
    callback();
  };
  for (const count of [1, 2, 3]) {
    recap.status.localDead = true;
    hud.events.StyleClassesChanged();
    assert.equal(scheduled.size, 1);
    recap.status.deathCount = count;
    recap.reading = {total:1000, damage:count === 2 ? {spirit:180, weapon:820} : {weapon:820, spirit:180},
      sources:[{artwork:'hero', total:1000, killingBlow:true}]};
    while (scheduled.size) tick();
    recap.status.localDead = false;
    hud.events.StyleClassesChanged();
  }
  setNativeShopOpen(shop, true);
  shop.DeadlockCounterApp.open();
  while (scheduled.size) tick();
  assert.deepEqual(Array.from(input().deaths, entry => [entry.id, entry.partial]), [[1, false], [2, true], [3, true]]);
});

test('a later native recap refreshes the same death in the background', () => {
  const hud = new Panel();
  const report = new Panel(hud);
  report.AddClass('ShowingLastLife');
  hud.FindChildTraverse = id => id === 'CitadelHudDamageReport' ? report : null;
  const snapshot = {ready:true, training:false, own:'Mina', enemies:['Wraith'], key:'match', matchEpoch:1, minute:15};
  const recap = {status:{hud,matchEpoch:1,deathCount:1,localDead:true,localHero:'Mina'},
    reading:{total:1000, damage:{weapon:250,spirit:750}, sources:[]}};
  const {shop, scheduled, background, input, messages} = fixture(snapshot, [], undefined, false, true, recap);
  function flush() {
    while (scheduled.size) {
      const [id, callback] = [...scheduled][0];
      scheduled.delete(id);
      callback();
    }
  }
  flush();
  setNativeShopOpen(shop, true);
  shop.DeadlockCounterApp.open();
  flush();
  assert.equal(input().deaths[0].sources.length, 0);
  recap.reading = {...recap.reading, sources:[{artwork:'wraith',total:900}]};
  report.events.StyleClassesChanged();
  flush();
  assert.equal(input().deaths.length, 1);
  assert.equal(input().deaths[0].sources.length, 0);
  setNativeShopOpen(shop, false);
  runScheduled(background);
  flush();
  assert.equal(input().deaths[0].sources[0].slot, '1');
  assert.ok(messages.some(message => message.includes('"sample":"updated"')));
  report.events.StyleClassesChanged();
  assert.equal(scheduled.size, 0);
});

test('a finishing ability without a portrait leaves time to capture the attacker', () => {
  const hud = new Panel();
  hud.FindChildTraverse = () => null;
  const snapshot = {ready:true, training:false, own:'Mina', enemies:['Wraith'], key:'match', matchEpoch:1, minute:15};
  const recap = {status:{hud,matchEpoch:1,deathCount:1,localDead:true,localHero:'Mina'},
    reading:{total:1000, damage:{weapon:750,spirit:250}, sources:[],
      finishingHit:{artwork:null, ability:'Card Trick', sourceDamage:450}}};
  const hits = [];
  const telemetry = {death:(_status, _sample, reading) => hits.push(reading.finishingHit)};
  const {scheduled} = fixture(snapshot, [], undefined, false, true, recap, false, telemetry);
  runScheduled(scheduled);
  assert.deepEqual(hits, []);
  recap.reading = {...recap.reading, finishingHit:{...recap.reading.finishingHit, artwork:'wraith'}};
  runScheduled(scheduled);
  assert.deepEqual(hits, [{artwork:'wraith', ability:'Card Trick', sourceDamage:450}]);
});

test('the model yields between frames and finishes the same calculation after the shop closes', () => {
  const snapshot = {ready:true, training:false, own:'Haze', enemies:['Mina'], key:'match', matchEpoch:1, minute:13,
    modelYieldsFixture:60};
  const item = {name:'Test', cost:3200, hits:[], liveScore:27};
  const {shop, root, calls, scheduled, messages} = fixture(snapshot, [item], undefined, false, true);
  const app = shop.DeadlockCounterApp;
  setNativeShopOpen(shop, true);
  app.open();
  assert.equal(calls(), 0);
  runScheduled(scheduled);
  assert.equal(calls(), 1);
  assert.equal(root.FindChildrenWithClassTraverse('DCScore').length, 0);
  setNativeShopOpen(shop, false);
  assert.equal(scheduled.size, 1);
  while (scheduled.size) runScheduled(scheduled);
  assert.ok(messages.some(message => message.includes('"mode":"next-fight"')));
  setNativeShopOpen(shop, true);
  app.open();
  assert.equal(root.FindChildrenWithClassTraverse('DCScore')[0].text,'27/100');
  root.FindChildrenWithClassTraverse('DCWhyButton')[0].events.onactivate();
  assert.ok(root.FindChildrenWithClassTraverse('DCDescription').some(description => description.text.includes('27/100')));
  app.close();
  app.open();
  assert.equal(calls(), 1);
  assert.equal(scheduled.size, 0);
});

test('model adapter passes allied items and surfaces only substantial purchase and coverage adjustments', () => {
  const script = readFileSync(new URL('../mod/panorama/scripts/deadlock_counter/live-adapter.js', import.meta.url), 'utf8');
  const engine = {budgets:[6400], teamSections:() => ({})};
  const item = {key:'upgrade_decay',name:'Decay',cost:3200};
  const row = {...item, buyer:{reason:'Подходит.'},score:30,scoreExact:2,helpedHeroes:[],actions:[],
    allyCoverage:{count:2,kind:'antiheal',factor:.82},prediction:{factor:1.16},walletCost:3200,replacement:'Grit'};
  const selection = {own:'Mina', enemies:['Haze'], allies:[{hero:'Bebop',items:['upgrade_test'],inventory:'partial',ageSeconds:30}]};
  const modelModule = {createCounterModel:() => ({*analyzeIncrementally(input) {
    assert.deepEqual(input.allies,selection.allies);
    return {own:input.own,byBudget:{6400:{team:[row]}},byHero:[],team:[row],threats:[{items:[]}],
      threatSummary:{distribution:{}},deathHistory:{count:0}};
  }})};
  runInNewContext(script,{modelModule,$:{GetContextPanel:() => ({DeadlockCounterEngine:engine})}});
  const data = {heroes:[],items:[item],live:{schema:2}};
  function recommendation() {
    const iterator = engine.beginLive(data,selection);
    let step = iterator.next();
    while (!step.done) step = iterator.next();
    return step.value.phases.any.team[6400][0];
  }
  const first = recommendation();
  assert.match(first.buyer.reason,/антихил.*2.*\+16%/);
  assert.equal(first.replacement,'Grit');
  assert.equal(first.walletCost,3200);
  row.allyCoverage = {count:1,kind:'interrupt',factor:.8};
  row.prediction.factor = .97;
  assert.match(recommendation().buyer.reason,/прерывание/);
  assert.doesNotMatch(recommendation().buyer.reason,/Модель покупок/);
});

test('a small wallet does not hide a high-tier recommendation or start an extra timer', () => {
  const snapshot = {ready:true, training:false, own:'Haze', enemies:['Mina'], key:'match', matchEpoch:1, minute:13};
  const pricey = {name:'Pricey', cost:6400, netCost:6400, walletCost:6400, replacement:'Grit', hits:[]};
  const upgrade = {name:'Upgrade', cost:6400, netCost:2400, walletCost:2400, upgradeFrom:['Grit'], hits:[]};
  const affordable = {name:'Affordable', cost:1600, netCost:1600, walletCost:1600, hits:[]};
  const adapter = {ownedLoadout:() => ({souls:1600}), readSouls:() => 1600,
    restoreCards:() => [], hideTooltip:() => {}, bindTooltip:() => {}};
  const {shop, root, calls, scheduled} = fixture(snapshot, [pricey, upgrade, affordable], adapter, false, true);
  function cards() {
    return root.FindChildrenWithClassTraverse('DCItemName').map(card => card.text);
  }
  setNativeShopOpen(shop, true);
  shop.DeadlockCounterApp.open();
  while (scheduled.size) runScheduled(scheduled);
  assert.equal(root.FindChildrenWithClassTraverse('DCWalletFilter').length, 0);
  assert.deepEqual(cards(), ['Pricey','Upgrade','Affordable']);
  assert.equal(root.FindChildrenWithClassTraverse('DCItemPrice')[1].text, '2 400 душ');
  shop.DeadlockCounterData.live.catalog = {items:[{name:'Grit',nameRu:'Стойкость'}]};
  root.FindChildrenWithClassTraverse('DCWhyButton')[0].events.onactivate();
  const notes = root.FindChildrenWithClassTraverse('DCDescription').map(note => note.text);
  assert.ok(notes.some(text => /Кандидат на замену.*Стойкость.*без учёта продажи.*6 400/.test(text)));
  assert.ok(notes.some(text => /не хватает 4 800/.test(text)));
  root.FindChildrenWithClassTraverse('DCWhyButton')[1].events.onactivate();
  assert.ok(root.FindChildrenWithClassTraverse('DCDescription').some(note => /6 400.*Grit/.test(note.text)));
  root.FindChildrenWithClassTraverse('DCControlRow')[0].children[1].events.onactivate();
  assert.deepEqual(cards(), ['Pricey','Upgrade','Affordable']);
  assert.equal(calls(), 1);
  assert.equal(scheduled.size, 0);
});

test('fallback makes missing live calculation explicit and leaves the score unreported', () => {
  const snapshot = {ready:true, training:false, own:'Haze', enemies:['Mina'], key:'match', matchEpoch:1,
    minute:13, failedModelFixture:true};
  const {shop, root, scheduled, messages, background} = fixture(snapshot, [{name:'Test',cost:3200,hits:[]}], undefined, false, true);
  setNativeShopOpen(shop, true);
  shop.DeadlockCounterApp.open();
  while (scheduled.size) {
    const [id, callback] = [...scheduled][0];
    scheduled.delete(id);
    callback();
  }
  assert.ok(messages.some(message=>message.includes('"mode":"fallback"')));
  const [status] = root.FindChildrenWithClassTraverse('DCStatus');
  assert.match(status.text, /только состав/);
  assert.equal(status.BHasClass('DCHidden'), false);
  assert.equal(root.FindChildrenWithClassTraverse('DCScore').length,0);
  snapshot.failedModelFixture = false;
  runScheduled(background);
  while (scheduled.size) runScheduled(scheduled);
  assert.ok(messages.some(message=>message.includes('"mode":"next-fight"')));
  assert.equal(status.BHasClass('DCHidden'), true);
});

test('ordinary shop opening merges local purchases and reuses an unchanged result', () => {
  const snapshot = {ready:true, training:false, own:'Haze', enemies:['Mina'], key:'match', matchEpoch:1, minute:13,
    ownHudItems:['upgrade_metal_skin'], enemyLoadouts:[{items:['upgrade_metal_skin'], inventory:'partial', ageSeconds:0}]};
  const itemAdapter = {ownedLoadout:() => ({items:['upgrade_metal_skin', 'upgrade_counterspell'], souls:3200})};
  const {shop, root, calls, scheduled, input} = fixture(snapshot, [], itemAdapter, false, true);
  const setShopOpen = open => {
    shop.SetHasClass('gShopOpen', open);
    shop.events.StyleClassesChanged();
  };
  const drain = () => {
    while (scheduled.size) {
      const [id, callback] = [...scheduled][0];
      scheduled.delete(id);
      callback();
    }
  };
  assert.equal(scheduled.size, 0);
  setShopOpen(true);
  assert.equal(scheduled.size, 1);
  shop.events.StyleClassesChanged();
  assert.equal(scheduled.size, 1);
  drain();
  assert.equal(root.children.length, 0);
  assert.equal(calls(), 1);
  assert.deepEqual(Array.from(input().ownLoadout.items), ['upgrade_counterspell','upgrade_metal_skin']);
  assert.equal(input().ownLoadout.souls, 3200);
  setShopOpen(false);
  setShopOpen(true);
  drain();
  assert.equal(calls(), 1);
  setShopOpen(false);
  snapshot.enemyLoadouts = [{items:['upgrade_counterspell'], inventory:'partial', ageSeconds:0}];
  setShopOpen(true);
  drain();
  assert.equal(calls(), 2);
  assert.deepEqual(input().enemyLoadouts[0].items, ['upgrade_counterspell']);
  setShopOpen(false);
  setShopOpen(true);
  setShopOpen(false);
  assert.equal(scheduled.size, 0);
});

test('only a new native shop opening reads the enemy and starts the next calculation', () => {
  const snapshot = {ready:true, training:false, own:'Haze', enemies:['Mina'], key:'match', matchEpoch:1,
    minute:13, enemyLoadouts:[null]};
  let purchases = 0;
  const adapter = {hideTooltip() {}, bindTooltip() {}, diagnostic() {}, restoreCards:() => [],
    activate:() => { purchases += 1; return 'sent'; }};
  const {shop, root, scheduled, calls, reads, input} = fixture(snapshot,
    [{name:'Test item',cost:1600,hits:[]}], adapter, false, true);
  const nativeOpen = (open) => {
    shop.SetHasClass('gShopOpen', open);
    shop.events.StyleClassesChanged();
  };
  function flush() {
    while (scheduled.size) {
      const [id, callback] = [...scheduled][0];
      scheduled.delete(id);
      callback();
    }
  }
  assert.equal(reads(), 0);
  nativeOpen(true);
  flush();
  assert.equal(calls(), 1);
  assert.equal(reads(), 1);
  shop.DeadlockCounterApp.open();
  root.FindChildrenWithClassTraverse('DCCard')[0].events.onactivate();
  assert.equal(purchases, 1);
  snapshot.enemyLoadouts = [{items:['upgrade_metal_skin'],inventory:'partial',ageSeconds:0}];
  const [views,budgets] = root.FindChildrenWithClassTraverse('DCControlRow');
  views.children[1].events.onactivate();
  budgets.children[0].events.onactivate();
  shop.AddClass('gEditingBuilds');
  shop.events.StyleClassesChanged();
  shop.RemoveClass('gEditingBuilds');
  shop.events.StyleClassesChanged();
  shop.DeadlockCounterApp.close();
  shop.DeadlockCounterApp.open();
  flush();
  assert.equal(calls(), 1);
  assert.equal(reads(), 1);
  assert.deepEqual(input().enemyLoadouts,[null]);
  nativeOpen(false);
  nativeOpen(true);
  flush();
  assert.equal(calls(), 2);
  assert.equal(reads(), 2);
  assert.deepEqual(input().enemyLoadouts,snapshot.enemyLoadouts);
});

test('the shop reuses results across views and budgets within the same opening', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], key:'first'};
  const {shop, root, calls, scheduled} = fixture(snapshot);
  const app = shop.DeadlockCounterApp;
  app.open();
  assert.equal(calls(),1);
  const selectors = root.children[1];
  selectors.children[0].children[1].events.onactivate();
  selectors.children[1].children[2].events.onactivate();
  app.close();
  app.open();
  assert.equal(calls(),1);
  assert.equal(scheduled.size,0);
  snapshot.key = 'changed';
  app.open();
  assert.equal(calls(),1);
  shop.RemoveClass('showingFavorites');
  shop.AddClass('showingArmor');
  shop.events.StyleClassesChanged();
  assert.ok(!shop.BHasClass('DCOpen'));
  app.open();
  assert.equal(calls(),1);
  setNativeShopOpen(shop,false);
  setNativeShopOpen(shop,true);
  runScheduled(scheduled);
  assert.equal(calls(),2);
});

test('switching views shows its own brochure artwork and preserves the budget', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], key:'modes'};
  const items = [{name:'Cheap', cost:1600, hits:[]}, {name:'Expensive', cost:6400, hits:[]}];
  const {shop, root} = fixture(snapshot, items);
  shop.DeadlockCounterApp.open();
  const [background, toolbar, body] = root.children;
  const artwork = background.FindChildrenWithClassTraverse('DCCatalogueImage');
  assert.equal(artwork.length, 2);
  const [flyer, caseFiles] = artwork;
  const [views, budgets] = toolbar.FindChildrenWithClassTraverse('DCControlRow');
  assert.equal(views.children.length, 2);
  assert.equal(budgets.children.length, 3);
  assert.equal(background.GetParent(), root);
  assert.equal(flyer.image, 's2r://panorama/images/deadlock_counter/sales-flyer.vtex');
  assert.ok(!flyer.BHasClass('DCHidden'));
  assert.equal(caseFiles.image, 's2r://panorama/images/deadlock_counter/case-files.vtex');
  assert.ok(caseFiles.BHasClass('DCHidden'));
  views.children[1].events.onactivate();
  assert.ok(flyer.BHasClass('DCHidden'));
  assert.ok(!caseFiles.BHasClass('DCHidden'));
  assert.ok(!budgets.BHasClass('DCHidden'));
  assert.equal(body.FindChildrenWithClassTraverse('DCItemSlot').length, 2);
  budgets.children[0].events.onactivate();
  assert.equal(body.FindChildrenWithClassTraverse('DCItemSlot').length, 1);
  views.children[0].events.onactivate();
  assert.ok(!flyer.BHasClass('DCHidden'));
  assert.ok(caseFiles.BHasClass('DCHidden'));
  assert.ok(budgets.children[0].BHasClass('DCSelected'));
});

test('the hero view shows new bots on the next native shop opening', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Abrams'], key:'one'};
  const items = [{name:'First', cost:3200, hits:[]}, {name:'Second', cost:1600, hits:[]}];
  const {shop, root, calls, scheduled} = fixture(snapshot, items);
  shop.DeadlockCounterApp.open();
  const [views, budgets] = root.FindChildrenWithClassTraverse('DCControlRow');
  views.children[1].events.onactivate();
  assert.equal(root.FindChildrenWithClassTraverse('DCHeroColumn').length, 1);
  const team = ['Abrams','Mina','Lash','Bebop','Ivy','Wraith'];
  Object.assign(snapshot, {enemies:team, key:'six'});
  budgets.children[2].events.onactivate();
  assert.equal(calls(), 1);
  assert.equal(root.FindChildrenWithClassTraverse('DCHeroColumn').length, 1);
  setNativeShopOpen(shop,false);
  setNativeShopOpen(shop,true);
  runScheduled(scheduled);
  shop.DeadlockCounterApp.open();
  assert.equal(calls(), 2);
  assert.deepEqual(root.FindChildrenWithClassTraverse('DCHeroName').map(heading => heading.text), team);
  const columns = root.FindChildrenWithClassTraverse('DCHeroColumn');
  assert.equal(columns.length, 6);
  for (const column of columns) {
    assert.deepEqual(column.FindChildrenWithClassTraverse('DCItemName').map(item => item.text), ['First','Second']);
  }
  budgets.children[0].events.onactivate();
  assert.equal(calls(), 2);
  for (const column of root.FindChildrenWithClassTraverse('DCHeroColumn')) {
    assert.deepEqual(column.FindChildrenWithClassTraverse('DCItemName').map(item => item.text), ['Second']);
  }
});

test('transparent paper edges absorb pointer activation and the stock catalog regains input on exit', () => {
  const [, backing] = styles.match(/\.DCBackground\s*\{([^}]+)\}/);
  assert.doesNotMatch(backing, /\bbackground(?:-[\w-]+)?\s*:/);
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], key:'input'};
  const {shop, root} = fixture(snapshot);
  const stock = new Panel(root.GetParent());
  stock.id = 'ShopModsFiltered';
  stock.hittest = false;
  const app = shop.DeadlockCounterApp;
  app.open();
  const [background, toolbar] = root.children;
  assert.equal(background.hittest, true);
  assert.equal(background.hittestchildren, false);
  assert.equal(background.events.onmouseactivate(), true);
  assert.equal(stock.hittest, false);
  assert.equal(stock.hittestchildren, false);
  assert.ok(stock.BHasClass('DCSuppressedStock'));
  assert.equal(root.hittestchildren, true);
  toolbar.FindChildrenWithClassTraverse('DCControlRow')[0].children[1].events.onactivate();
  app.open();
  shop.RemoveClass('showingFavorites');
  shop.AddClass('showingArmor');
  shop.events.StyleClassesChanged();
  assert.equal(stock.hittest, false);
  assert.equal(stock.hittestchildren, true);
  assert.ok(!stock.BHasClass('DCSuppressedStock'));
});

test('stock tab activation and cancel remain native events', () => {
  const ids = ['FavoritesNav','RecommendedNav','FilteredNav','WeaponNav','TechNav','ArmorNav'];
  const activate = "onmouseactivate=\"CitadelSelectShopTab( EShopTab_Build ); PlaySoundEffect( 'UI.Shop.Mod.Starred.Click' );\"";
  const cancel = 'oncancel="CitadelExitUpgradeShop();"';
  const nav = ids.map(id => `<Panel id="${id}" ${activate} />`).join('\n');
  const layout = `<root><styles></styles><CitadelHudHeroShop ${cancel}><Panel id="ShopNavigation">\n${nav}\n</Panel>\n<Panel id="ShopModListsContainer"><CitadelShopFilters id="ShopFilters" /></Panel></CitadelHudHeroShop></root>`;
  const result = patchShop(layout);
  assert.ok(result.includes(nav));
  assert.ok(result.includes(cancel));
});

test('team cards do not show inventory diagnostics or enemy coverage counters', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina','Mina','Lash'], key:'duplicates'};
  const item = {name:'Slowing Hex', category:'spirit', cost:1600, hits:[{name:'Mina'}], liveScore:58};
  const {shop, root, scheduled} = fixture(snapshot, [item], undefined, false, true);
  setNativeShopOpen(shop, true);
  while (scheduled.size) runScheduled(scheduled);
  shop.DeadlockCounterApp.open();
  assert.equal(root.FindChildrenWithClassTraverse('DCEvidence').length, 0);
  assert.equal(root.FindChildrenWithClassTraverse('DCCoverage').length, 0);
  assert.equal(root.FindChildrenWithClassTraverse('DCScore')[0].text, '58/100');
});

test('team cards snap populated brochure sections to physical pixels after layout', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], key:'layout'};
  const items = Array.from({length:7}, (_, index) => ({name:'Item ' + index, cost:1600, hits:[]}));
  const {shop, root, scheduled} = fixture(snapshot, items, undefined, true);
  shop.DeadlockCounterApp.open();
  assert.equal(scheduled.size, 1);
  runScheduled(scheduled);
  const rows = root.FindChildrenWithClassTraverse('DCTeamGroup');
  assert.equal(rows.length, 3);
  for (const row of rows) assert.deepEqual(row.position, [36 / 1.25, 612 / 1.25, 0]);
});

test('hero portraits follow each illustrated frame in enemy slot order', () => {
  const enemies = ['Mina', 'Abrams', 'Lash', 'Bebop', 'Ivy', 'Wraith'];
  const snapshot = {ready:true, training:false, own:'Haze', enemies, key:'hero-frames'};
  const {shop, root} = fixture(snapshot);
  shop.DeadlockCounterApp.open();
  root.FindChildrenWithClassTraverse('DCControlRow')[0].children[1].events.onactivate();
  const headings = root.FindChildrenWithClassTraverse('DCHeroHeading');
  assert.deepEqual(headings.map((heading, index) => heading.BHasClass('DCHeroHeadingSlot' + (index + 1))),
    [true, true, true, true, true, true]);
  assert.deepEqual(root.FindChildrenWithClassTraverse('DCHeroIcon').map(icon => icon.image),
    enemies.map(hero => 'minimap/' + hero));
});

test('team groups show the priority, defense and offensive recommendations in order', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], key:'rows'};
  const items = Array.from({length:7}, (_, index) => ({
    name:'Item ' + index, category:'spirit', cost:1600, hits:[{name:'Mina', interactions:[{tip:'Interrupts escape'}]}],
  }));
  const {shop, root} = fixture(snapshot, items);
  shop.DeadlockCounterApp.open();
  const [results, note] = root.children[2].children;
  const groups = results.FindChildrenWithClassTraverse('DCTeamGroup');
  const [paper] = results.FindChildrenWithClassTraverse('DCCatalogue');
  assert.ok(groups.every(group => group.GetParent() === paper));
  assert.ok(groups.every((group, index) => group.BHasClass('DCTeamGroup_' + ['best','defense','hybrid'][index])));
  assert.equal(paper.FindChildrenWithClassTraverse('DCTeamTitle').length, 0);
  assert.equal(paper.FindChildrenWithClassTraverse('DCTeamDescription').length, 0);
  assert.deepEqual(groups.map(group => group.FindChildrenWithClassTraverse('DCItemName').map(card => card.text)),
    [['Item 0','Item 1'], ['Item 2','Item 3','Item 4','Item 5'], ['Item 6']]);
  const [why] = groups[0].FindChildrenWithClassTraverse('DCWhyButton');
  why.events.onactivate();
  assert.ok(!note.BHasClass('DCHidden'));
  assert.ok(note.children.some(child => child.text === 'Interrupts escape'));
});

test('unfilled team groups explain the empty budget without scheduling a layout job', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], key:'budget'};
  const {shop, root, scheduled} = fixture(snapshot, [{name:'Item', cost:6400, hits:[]}], undefined, true);
  const app = shop.DeadlockCounterApp;
  app.open();
  assert.equal(root.FindChildrenWithClassTraverse('DCTeamEmpty').length, 2);
  assert.equal(root.FindChildrenWithClassTraverse('DCItemSlot').length, 1);
  const [, budgets] = root.FindChildrenWithClassTraverse('DCControlRow');
  budgets.children[0].events.onactivate();
  assert.equal(root.FindChildrenWithClassTraverse('DCItemSlot').length, 0);
  const [notice] = root.FindChildrenWithClassTraverse('DCCatalogueMessage');
  assert.match(notice.text, /бюджет/i);
  assert.match(notice.text, /лимит/i);
  assert.equal(scheduled.size, 0);
});

test('team telemetry emits the same three groups shown on screen', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], key:'team-trace', matchEpoch:1};
  const items = Array.from({length:7}, (_, index) => ({key:'item-' + index, name:'Item ' + index, cost:1600, hits:[]}));
  const shown = [];
  const telemetry = {observe() {}, calculated:() => 5, displayed(_snapshot, id, view, budget, groups) {
    shown.push({id, view, budget, groups:Array.from(groups, ([key, rows]) => [key, Array.from(rows, item => item.key)])});
  }};
  const {shop, scheduled} = fixture(snapshot, items, undefined, false, true, undefined, false, telemetry);
  setNativeShopOpen(shop,true);
  shop.DeadlockCounterApp.open();
  while (scheduled.size) runScheduled(scheduled);
  assert.deepEqual(shown, [{id:5, view:'team', budget:6400, groups:[
    ['best',['item-0','item-1']], ['defense',['item-2','item-3','item-4','item-5']], ['hybrid',['item-6']],
  ]}]);
});

test('only item activation reaches the shop and only an unmatched item opens the catalog', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], key:'shop'};
  const item = {key:'upgrade_healbane', name:'Healbane', category:'vitality', cost:1600, hits:[]};
  const calls = [];
  let outcome = 'sent';
  const adapter = {
    bindTooltip(_button, selected) { calls.push(['tooltip',selected.key]); },
    hideTooltip() {},
    diagnostic() {},
    activate(selected) { calls.push(['activate',selected.key]); return outcome; },
    openInCatalog(selected) { calls.push(['catalog',selected.key]); return true; },
  };
  const {shop, root} = fixture(snapshot, [item], adapter);
  shop.DeadlockCounterApp.open();
  const results = root.children[2].children[0];
  const slot = results.FindChildrenWithClassTraverse('DCItemSlot')[0];
  slot.children.find(child => child.BHasClass('DCWhyButton')).events.onactivate();
  assert.deepEqual(calls, [['tooltip',item.key]]);
  const button = slot.FindChildrenWithClassTraverse('DCCard')[0];
  button.events.onactivate();
  outcome = 'unavailable';
  button.events.onactivate();
  outcome = 'missing';
  button.events.onactivate();
  assert.deepEqual(calls, [
    ['tooltip',item.key], ['activate',item.key], ['activate',item.key], ['activate',item.key], ['catalog',item.key],
  ]);
});

test('the first shop visit loads the stock catalog before anchoring the counter tab', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], key:'prepare'};
  let preparations = 0;
  const adapter = {
    bindTooltip() {}, hideTooltip() {},
    prepareCatalog() { preparations += 1; return 'requested'; },
    catalogReady() { return true; },
  };
  const {shop, scheduled, calls, messages} = fixture(snapshot, [], adapter, false, false, undefined, false);
  setNativeShopOpen(shop,true);
  const app = shop.DeadlockCounterApp;
  app.open();
  assert.ok(!shop.BHasClass('DCOpen'));
  assert.equal(calls(), 0);
  shop.RemoveClass('showingFavorites');
  shop.AddClass('showingAllItems');
  shop.events.StyleClassesChanged();
  while (scheduled.size) runScheduled(scheduled);
  assert.ok(shop.BHasClass('DCAnchor_showingAllItems'));
  assert.ok(shop.BHasClass('DCOpen'));
  assert.equal(calls(), 1);
  assert.ok(messages.some(message => message.includes('"catalog":"loaded"')));
  app.close();
  app.open();
  assert.equal(preparations, 1);
  assert.equal(calls(), 1);
});

test('empty training works without a calculation and normal mode waits for six', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:[], key:'empty'};
  const {shop, calls, scheduled} = fixture(snapshot);
  const app = shop.DeadlockCounterApp;
  app.open();
  assert.equal(calls(),0);
  assert.equal(scheduled.size,0);
  Object.assign(snapshot, {ready:false, training:false, enemies:['Mina'], key:'pending'});
  setNativeShopOpen(shop,false);
  setNativeShopOpen(shop,true);
  app.open();
  assert.equal(calls(),0);
  runScheduled(scheduled);
  assert.equal(scheduled.size,0);
  Object.assign(snapshot, {ready:true, enemies:['Mina','Lash','Bebop','Haze','Victor','Wraith'], key:'full'});
  setNativeShopOpen(shop,false);
  setNativeShopOpen(shop,true);
  runScheduled(scheduled);
  app.open();
  assert.equal(calls(),1);
  assert.equal(scheduled.size,0);
});

test('diagnostic messages record changes without logging repeated identical opens', () => {
  const snapshot = {ready:false, training:false, own:null, enemies:[], key:'', reason:'hud',
    diagnostic:{hasTopBar:false}};
  const {shop, messages, scheduled} = fixture(snapshot);
  const app = shop.DeadlockCounterApp;
  app.open();
  setNativeShopOpen(shop,false);
  setNativeShopOpen(shop,true);
  runScheduled(scheduled);
  app.open();
  assert.equal(messages.length, 1);
  assert.match(messages[0], /\[CounterItems 0\.3\] roster .*"hasTopBar":false/);
  Object.assign(snapshot, {reason:'own', diagnostic:{hasTopBar:true}});
  setNativeShopOpen(shop,false);
  setNativeShopOpen(shop,true);
  runScheduled(scheduled);
  app.open();
  assert.equal(messages.length, 2);
  assert.match(messages[1], /"reason":"own"/);
});

test('only view and budget controls are shown and native navigation logs card restoration', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], key:'sample'};
  const item = {name:'Slowing Hex', key:'upgrade_slow', hits:[]};
  let mounted = false;
  const adapter = {
    hideTooltip() {},
    mount(host) { assert.ok(host.BHasClass('DCItemHost')); mounted = true; return true; },
    restoreCards() {
      if (!mounted) return [];
      mounted = false;
      return [{key:item.key, result:'restored'}];
    },
  };
  const {shop, root, messages} = fixture(snapshot, [item], adapter);
  shop.DeadlockCounterApp.open();
  const [toolbar] = root.FindChildrenWithClassTraverse('DCSelectors');
  assert.deepEqual(toolbar.FindChildrenWithClassTraverse('DCControlText').map(label => label.text),
    ['По составу', 'По героям', 'До 1 600', 'До 3 200', 'До 6 400']);
  setNativeShopOpen(shop, false);
  assert.ok(messages.some(message => message.includes(' restore ') && message.includes('"result":"restored"')));
  assert.equal(mounted, false);
});

test('stock inventory resolves active icons despite shared disabled upgrades and string flags', () => {
  const item = {m_strShopIconLarge:'shield.psd', m_iItemTier:'EModTier_3', m_eItemSlotType:'EItemSlotType_Armor'};
  const abilities = {
    upgrade_legacy:{...item, m_bDisabled:true},
    upgrade_legacy2:{...item, m_bDisabled:'true'},
    upgrade_shield:{...item, m_bDisabled:'false', m_strCSSClass:'shield'},
    upgrade_without_css:{...item, m_strShopIconLarge:'other.psd'},
  };
  const entry = {key:'upgrade_shield', tier:3, category:'vitality'};
  const stock = stockInventory(abilities, [entry]);
  assert.deepEqual(stock.stockClasses, {upgrade_shield:'shield'});
  assert.deepEqual(stock.stockIcons, {upgrade_shield:['shield.psd'], upgrade_without_css:['other.psd']});
  assert.deepEqual(stock.stockSlotTypes.upgrade_without_css, [3, 'isArmor']);
  for (const diff of [{key:'upgrade_missing'}, {key:'upgrade_legacy'}, {tier:2}, {category:'spirit'}]) {
    assert.throws(() => stockInventory(abilities, [{...entry, ...diff}]), /Catalog item/);
  }
});

test('partial HUD upgrades cannot duplicate consumed items or accumulate more than the real slot count', () => {
  const snapshot = {ready:true, training:false, own:'Shiv', enemies:['Mina'], matchEpoch:8,
    ownHudItems:['upgrade_cold_front','upgrade_extra_charge','upgrade_magic_tempo','upgrade_healbane'],
    ownHudInventory:'partial'};
  const {shop, background, scheduled, input} = fixture(snapshot, [], undefined, false, true);
  shop.DeadlockCounterData.live.components = {
    upgrade_arctic_blast:['upgrade_cold_front'], upgrade_rapid_recharge:['upgrade_extra_charge'],
    upgrade_transcendent_cooldown:['upgrade_cooldown_reduction'], upgrade_cooldown_reduction:['upgrade_magic_tempo'],
  };
  function update() {
    runScheduled(background);
    while (scheduled.size) runScheduled(scheduled);
    return Array.from(input().ownLoadout.items);
  }
  assert.equal(update().length,4);
  snapshot.ownHudItems = ['upgrade_arctic_blast','upgrade_rapid_recharge','upgrade_transcendent_cooldown'];
  assert.deepEqual(update(), [...snapshot.ownHudItems,'upgrade_healbane'].sort());
  snapshot.ownHudItems.push('upgrade_cold_front');
  assert.ok(update().includes('upgrade_cold_front'));
  snapshot.ownHudItems = Array.from({length:11}, (_,i) => 'upgrade_fixture_' + i);
  const merged = update();
  assert.equal(merged.length,12);
  assert.ok(snapshot.ownHudItems.every(key=>merged.includes(key)));
  snapshot.ownHudItems = ['upgrade_new'];
  snapshot.ownHudMaxItems = 2;
  assert.deepEqual(update(),['upgrade_fixture_0','upgrade_new']);
});

test('purchase phase boundaries and stale enemy information invalidate the same progression bucket', () => {
  const snapshot = {ready:true, training:false, own:'Haze', enemies:['Mina'], matchEpoch:1, minute:11,
    enemyLoadouts:[{items:['upgrade_metal_skin'], inventory:'partial', ageSeconds:0}]};
  const {background, scheduled, calls} = fixture(snapshot, [], undefined, false, true);
  const refresh = (minute,age) => {
    snapshot.minute = minute;
    snapshot.enemyLoadouts[0].ageSeconds = age;
    runScheduled(background);
    while (scheduled.size) runScheduled(scheduled);
    return calls();
  };
  assert.equal(refresh(11,0),1);
  assert.equal(refresh(12,0),2);
  assert.equal(refresh(12,30),2);
  assert.equal(refresh(13,60),3);
  assert.equal(refresh(13,0),4);
  assert.equal(refresh(23,0),5);
  assert.equal(refresh(24,0),6);
});

test('Lite stays idle through ordinary shop use and caches only requested pages', () => {
  const snapshot = {ready:true,own:'Haze',enemies:['Mina'],minute:14,ownHudItems:[]};
  const {shop,background,scheduled,reads,calls} = fixture(snapshot,[],null,false,false,null,false,null,true);
  for (let i=0;i<5;i++) {
    setNativeShopOpen(shop,true);
    setNativeShopOpen(shop,false);
  }
  setNativeShopOpen(shop,true);
  assert.equal(background.size+scheduled.size+reads()+calls(),0);
  shop.DeadlockCounterApp.open();
  assert.equal(calls(),1);
  shop.DeadlockCounterApp.close();
  shop.DeadlockCounterApp.open();
  assert.equal(reads(),2);
  assert.equal(calls(),1);
  shop.DeadlockCounterApp.close();
  snapshot.ownHudItems=['upgrade_metal_skin'];
  shop.DeadlockCounterApp.open();
  assert.equal(calls(),2);
  assert.equal(background.size,0);
});

test('Full retains a manual budget during refresh, restores automatic limits on reopening, and ignores small wallet changes', () => {
  const snapshot = {own:'Mina', enemies:['Haze'], ready:true, matchEpoch:1, minute:7, autoBudget:1600};
  let souls = 900;
  const adapter = {ownedLoadout:()=>({items:[], souls}), hideTooltip() {}, restoreCards:()=>[]};
  const {shop, root, calls, scheduled, background} = fixture(snapshot,[],adapter,false,true);
  function open() {
    setNativeShopOpen(shop,true);
    shop.DeadlockCounterApp.open();
    while (scheduled.size) runScheduled(scheduled);
  }
  open();
  const buttons = root.FindChildrenWithClassTraverse('DCControlRow')[1].children;
  assert.ok(buttons[0].BHasClass('DCSelected'));
  buttons[2].events.onactivate();
  souls = 1600;
  runScheduled(background);
  assert.equal(scheduled.size,0);
  souls = 1601;
  snapshot.autoBudget = 3200;
  runScheduled(background);
  while (scheduled.size) runScheduled(scheduled);
  assert.equal(calls(),2);
  assert.ok(buttons[2].BHasClass('DCSelected'));
  setNativeShopOpen(shop,false);
  open();
  assert.equal(calls(),2);
  assert.ok(buttons[1].BHasClass('DCSelected'));
  setNativeShopOpen(shop,false);
  souls = 3400;
  snapshot.autoBudget = 6400;
  open();
  assert.equal(calls(),3);
  assert.ok(buttons[2].BHasClass('DCSelected'));
});

test('Full merges native purchases including build-only cards just after closing without periodic polling', () => {
  const snapshot = {own:'Graves', enemies:['Haze'], ready:true, matchEpoch:3, minute:22, ownHudItems:[]};
  const adapter = {};
  const {shop, scheduled, background, calls, input} = fixture(snapshot,[],adapter,false,true);
  const cardList = new Panel(shop);
  const rootFind = shop.FindChildTraverse;
  shop.FindChildTraverse = id=>id==='ShopModsSelectedBuild' ? cardList : rootFind(id);
  const gear=[{name:'Extra Spirit',key:'upgrade_improved_spirit'},{name:'Leech',key:'upgrade_damage_recycler'}];
  shop.DeadlockCounterData.live.catalog={items:gear};
  const cards = gear.map(item=>{
    const card = new Panel(cardList);
    card.paneltype='CitadelShopMod';
    const name = new Panel(card);
    name.AddClass('modName');
    name.text=item.name;
    return card;
  });
  const source = readFileSync(new URL('../mod/panorama/scripts/deadlock_counter/items.js',import.meta.url),'utf8');
  let subscriptions=0;
  runInNewContext(source,{$:{GetContextPanel:()=>shop,RegisterEventHandler:(key,card,cb)=>{
    subscriptions++;
    card.events[key]=cb;
  }}});
  Object.assign(adapter,shop.DeadlockCounterItems);
  const flush=()=>{while(scheduled.size)runScheduled(scheduled);};
  setNativeShopOpen(shop,true);
  flush();
  cards[0].AddClass('canAffordMod');
  cards[0].events.StyleClassesChanged();
  assert.equal(scheduled.size,0);
  cards[0].AddClass('owned');
  cards[0].events.StyleClassesChanged();
  cards[1].AddClass('owned');
  cards[1].events.StyleClassesChanged();
  setNativeShopOpen(shop,false);
  assert.equal(scheduled.size,1);
  flush();
  assert.equal(calls(),2);
  assert.deepEqual(Array.from(input().ownLoadout.items),gear.map(i=>i.key).sort());
  setNativeShopOpen(shop,true);
  flush();
  assert.equal(subscriptions,2);
  assert.equal(calls(),2);
  setNativeShopOpen(shop,false);
  flush();
  assert.equal(background.size,1);
  assert.equal(calls(),2);
});

test('Full reads a late build on tab entry and reschedules the final sample after closing', () => {
  const snapshot = {own:'Mina', enemies:['Haze'], ready:true, matchEpoch:1, minute:17};
  let owned = [], watches = 0, notify;
  const adapter = {ownedLoadout:()=>({items:owned}), hideTooltip() {}, restoreCards:()=>[],
    watchOwnership(callback) { watches++; notify=callback; }};
  const {shop, scheduled, input, calls} = fixture(snapshot,[],adapter,false,true);
  const flush=()=>{while(scheduled.size)runScheduled(scheduled);};
  setNativeShopOpen(shop,true);
  flush();
  owned=['upgrade_decay'];
  shop.DeadlockCounterApp.open();
  flush();
  assert.equal(watches,2);
  assert.deepEqual(Array.from(input().ownLoadout.items),owned);
  notify();
  const first=[...scheduled.keys()][0];
  setNativeShopOpen(shop,false);
  assert.equal(scheduled.has(first),false);
  assert.equal(scheduled.size,1);
  owned.push('upgrade_metal_skin');
  flush();
  assert.deepEqual(Array.from(input().ownLoadout.items),owned);
  assert.equal(calls(),3);
});

test('Full measures completed work separately from the gaps between slices', () => {
  const snapshot={own:'Mina',enemies:['Haze'],ready:true,matchEpoch:1,minute:12,modelYieldsFixture:100};
  let metrics;
  const telemetry={observe(){},calculated(_snapshot,_result,_failure,timing){metrics=timing;}};
  const {shop,scheduled}=fixture(snapshot,[],null,false,true,null,false,telemetry);
  setNativeShopOpen(shop,true);
  while(scheduled.size)runScheduled(scheduled);
  assert.equal(metrics.origin,'shop');
  assert.equal(metrics.steps,101);
  assert.ok(metrics.slices>=3);
  assert.ok(metrics.maxSliceMs<=metrics.workMs);
  assert.equal(metrics.elapsedMs,metrics.workMs+metrics.waitMs);
  assert.equal(metrics.startedOpen,true);
  assert.equal(metrics.endedOpen,true);
});

test('tab latency excludes stale cards, distinguishes cancellation and reports warm cache hits', () => {
  const snapshot={own:'Mina',enemies:['Haze'],ready:true,matchEpoch:1,minute:12};
  let id=0;
  const tabs=[];
  const telemetry={observe(){},calculated(){return ++id;},displayed(){},
    tab(_snapshot,outcome,ms,calc){assert.ok(ms>=0);tabs.push([outcome,calc]);}};
  const {shop,scheduled}=fixture(snapshot,[],null,false,true,null,false,telemetry);
  const app=shop.DeadlockCounterApp;
  setNativeShopOpen(shop,true);
  app.open();
  app.close();
  assert.deepEqual(tabs,[['closed',null]]);
  while(scheduled.size)runScheduled(scheduled);
  app.open();
  assert.deepEqual(tabs.at(-1),['ready',1]);
  setNativeShopOpen(shop,false);
  snapshot.minute++;
  setNativeShopOpen(shop,true);
  app.open();
  assert.equal(tabs.length,2);
  while(scheduled.size)runScheduled(scheduled);
  assert.deepEqual(tabs.at(-1),['ready',2]);
});

test('a tab read ahead of the ownership timer timestamps the first new item once', () => {
  const snapshot={own:'Mina',enemies:['Haze'],ready:true,matchEpoch:1,minute:12};
  let notify;
  const samples=[],items=[];
  const adapter={watchOwnership(cb){notify=cb;},ownedLoadout:()=>({items}),restoreCards:()=>[],hideTooltip(){}};
  const telemetry={observe(s){samples.push(s.ownershipReadMs);},calculated(){},displayed(){}};
  const {shop,scheduled}=fixture(snapshot,[],adapter,false,true,null,false,telemetry);
  setNativeShopOpen(shop,true);
  while(scheduled.size)runScheduled(scheduled);
  notify();
  items.push('upgrade_decay');
  shop.DeadlockCounterApp.open();
  while(scheduled.size)runScheduled(scheduled);
  assert.equal(samples.filter(Number.isFinite).length,1);
  assert.ok(samples[1]>=0);
});
