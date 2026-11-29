import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { patchShop } from '../scripts/build-panorama-mod.mjs';

const code = readFileSync(new URL('../mod/panorama/scripts/deadlock_counter/shop.js', import.meta.url), 'utf8');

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

function fixture(snapshot, items = [], itemAdapter, withLayout = false, live = false, recap) {
  const shop = new Panel();
  shop.AddClass('showingFavorites');
  const root = new Panel(shop);
  shop.FindChildTraverse = id => id === 'DeadlockCounterPanel' ? root : null;
  const names = ['Haze', 'Mina', 'Abrams', 'Lash', 'Bebop', 'Ivy', 'Wraith'];
  shop.DeadlockCounterData = {schema:1, heroes:names.map(name => ({name, minimap:'minimap/' + name}))};
  shop.DeadlockCounterItems = itemAdapter;
  const empty = {best:[], next:[], specialist:[]};
  const phase = {sections:{1600:empty,3200:empty,6400:{
    best:items.slice(0, 2), next:items.slice(2, 6), specialist:items.slice(6),
  }}, byHero:Object.fromEntries([1600, 3200, 6400].map(budget => [budget,
    Object.fromEntries(names.map(name => [name, items.filter(item => item.cost <= budget)])),
  ]))};
  const batch = {phases:{any:phase}};
  let calls = 0;
  let input;
  shop.DeadlockCounterEngine = {calculate(_data, _snapshot, phases) {
    assert.deepEqual(Array.from(phases), ['any']);
    calls += 1;
    return batch;
  }};
  if (live) {
    shop.DeadlockCounterData.live = {schema:1};
    shop.DeadlockCounterEngine.beginLive = function* (_data, snapshot) {
      calls += 1;
      input = snapshot;
      yield;
      return {...batch, diagnostic:{scenarioCount:12}};
    };
  }
  shop.DeadlockCounterDeathReport = recap && {read:() => recap.reading};
  shop.DeadlockCounterRoster = {create:() => ({read:() => ({...snapshot}),
    readDeaths:recap && (() => ({...recap.status})), heroFromArtwork:recap && (() => 'Wraith')})};
  const scheduled = new Map();
  const messages = [];
  let timer = 0;
  const $ = {
    GetContextPanel:() => shop,
    CreatePanel:(_, parent) => {
      const child = new Panel(parent);
      if (withLayout) {
        child.SetPositionInPixels = (...position) => { child.position = position; };
      }
      return child;
    },
    Schedule:(_, callback) => { scheduled.set(++timer, callback); return timer; },
    CancelScheduled:id => scheduled.delete(id),
    RegisterEventHandler:(name, target, callback) => { target.events[name] = callback; },
    Msg:message => messages.push(message),
  };
  runInNewContext(code, {$});
  return {shop, root, scheduled, messages, calls:() => calls, input:() => input};
}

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
  shop.DeadlockCounterApp.open();
  while (scheduled.size) tick();
  assert.equal(input().deaths.length, 1);
  assert.equal(input().deaths[0].sources[0].slot, '1');
  assert.equal(input().deaths[0].ageSeconds, 30);
  assert.ok(messages.some(message => message.includes('"sample":"captured"')));
  shop.DeadlockCounterApp.close();
  snapshot.matchEpoch = 2;
  recap.status.matchEpoch = 2;
  recap.status.deathCount = 0;
  hud.events.StyleClassesChanged();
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
  shop.DeadlockCounterApp.open();
  flush();
  assert.equal(input().deaths.length, 1);
  shop.DeadlockCounterApp.close();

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
  shop.DeadlockCounterApp.open();
  while (scheduled.size) tick();
  assert.deepEqual(Array.from(input().deaths, entry => [entry.id, entry.partial]), [[1, false], [2, true], [3, true]]);
});

test('new model yields between frames, caches both views, and cancels work on close', () => {
  const snapshot = {ready:true, training:false, own:'Haze', enemies:['Mina'], key:'match', matchEpoch:1, minute:13};
  const item = {name:'Test', cost:3200, hits:[], liveScore:27};
  const {shop, root, calls, scheduled, messages} = fixture(snapshot, [item], undefined, false, true);
  const app = shop.DeadlockCounterApp;
  const tick = () => {
    const [id, callback] = [...scheduled][0];
    scheduled.delete(id);
    callback();
  };
  app.open();
  assert.equal(calls(), 0);
  tick();
  assert.equal(calls(), 1);
  app.close();
  assert.equal(scheduled.size, 0);
  app.open();
  tick();
  tick();
  assert.ok(messages.some(message => message.includes('"mode":"next-fight"')));
  root.FindChildrenWithClassTraverse('DCWhyButton')[0].events.onactivate();
  assert.ok(root.FindChildrenWithClassTraverse('DCDescription').some(description => description.text.includes('27/100')));
  app.close();
  app.open();
  assert.equal(calls(), 2);
  assert.equal(scheduled.size, 0);
});

test('ordinary shop opening samples and calculates before the counter tab, then notices changed inventories', () => {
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

test('the shop reuses whole-match results across views, budgets and reopening', () => {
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
  snapshot.ready = false;
  app.open();
  assert.equal(scheduled.size,1);
  app.close();
  assert.equal(scheduled.size,0);
  snapshot.ready = true;
  app.open();
  assert.equal(calls(),1);
  snapshot.key = 'changed';
  app.open();
  assert.equal(calls(),2);
  shop.RemoveClass('showingFavorites');
  shop.AddClass('showingArmor');
  shop.events.StyleClassesChanged();
  assert.ok(!shop.BHasClass('DCOpen'));
  app.open();
  assert.equal(calls(),2);
});

test('both views expose the budget and switch between the circular and Case Files', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], key:'modes'};
  const items = [{name:'Cheap', cost:1600, hits:[]}, {name:'Expensive', cost:6400, hits:[]}];
  const {shop, root} = fixture(snapshot, items);
  shop.DeadlockCounterApp.open();
  const [background, toolbar, body] = root.children;
  const [art, caseFiles] = background.FindChildrenWithClassTraverse('DCCatalogueImage');
  const [views, budgets] = toolbar.FindChildrenWithClassTraverse('DCControlRow');
  assert.equal(views.children.length, 2);
  assert.equal(budgets.children.length, 3);
  assert.equal(background.GetParent(), root);
  assert.equal(caseFiles.image, 's2r://panorama/images/deadlock_counter/case-files.vtex');
  assert.ok(!art.BHasClass('DCHidden'));
  assert.ok(caseFiles.BHasClass('DCHidden'));
  views.children[1].events.onactivate();
  assert.ok(art.BHasClass('DCHidden'));
  assert.ok(!caseFiles.BHasClass('DCHidden'));
  assert.ok(!budgets.BHasClass('DCHidden'));
  assert.equal(body.FindChildrenWithClassTraverse('DCItemSlot').length, 2);
  budgets.children[0].events.onactivate();
  assert.equal(body.FindChildrenWithClassTraverse('DCItemSlot').length, 1);
  views.children[0].events.onactivate();
  assert.ok(!art.BHasClass('DCHidden'));
  assert.ok(caseFiles.BHasClass('DCHidden'));
  assert.ok(budgets.children[0].BHasClass('DCSelected'));
});

test('the hero view shows up to six ranked item columns and refreshes after new bots', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Abrams'], key:'one'};
  const items = [{name:'First', cost:3200, hits:[]}, {name:'Second', cost:1600, hits:[]}];
  const {shop, root, calls} = fixture(snapshot, items);
  shop.DeadlockCounterApp.open();
  const [views, budgets] = root.FindChildrenWithClassTraverse('DCControlRow');
  views.children[1].events.onactivate();
  assert.equal(root.FindChildrenWithClassTraverse('DCHeroColumn').length, 1);
  const team = ['Abrams','Mina','Lash','Bebop','Ivy','Wraith'];
  Object.assign(snapshot, {enemies:team, key:'six'});
  budgets.children[2].events.onactivate();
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

test('blank paper absorbs pointer activation and the stock catalog regains input on exit', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], key:'input'};
  const {shop, root, messages} = fixture(snapshot);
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
  root.FindChildrenWithClassTraverse('DCDebug')[0].events.onactivate();
  assert.ok(messages.some(message => message.includes('"stockPointer":[["ShopModsFiltered",false,false]]')));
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

test('coverage counts multiple training slots occupied by the same hero', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina','Mina','Lash'], key:'duplicates'};
  const item = {name:'Slowing Hex', category:'spirit', cost:1600, hits:[{name:'Mina'}]};
  const {shop, root} = fixture(snapshot, [item]);
  shop.DeadlockCounterApp.open();
  const results = root.children[2].children[0];
  const card = results.FindChildrenWithClassTraverse('DCCatalogue_best')[0].children[0];
  assert.equal(card.children.find(child => child.BHasClass('DCCoverage')).text,'2/3');
});

test('team items use horizontal rows and expose a separate recommendation note', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], key:'rows'};
  const items = Array.from({length:7}, (_, index) => ({
    name:'Item ' + index, category:'spirit', cost:1600, hits:[{name:'Mina', interactions:[{tip:'Interrupts escape'}]}],
  }));
  const {shop, root} = fixture(snapshot, items);
  shop.DeadlockCounterApp.open();
  const [results, note] = root.children[2].children;
  const [firstRow, secondRow, specialist] = results.FindChildrenWithClassTraverse('DCTierRow');
  const [art] = root.FindChildrenWithClassTraverse('DCCatalogueImage');
  assert.equal(art.image, 's2r://panorama/images/deadlock_counter/catalogue.vtex');
  assert.equal(art.hittest, false);
  assert.equal(firstRow.children.length, 2);
  assert.equal(secondRow.children.length, 4);
  assert.equal(specialist.children.length, 1);
  const why = firstRow.children[0].children.find(child => child.BHasClass('DCWhyButton'));
  why.events.onactivate();
  assert.ok(!note.BHasClass('DCHidden'));
  assert.ok(note.children.some(child => child.text === 'Interrupts escape'));
});

test('team rows snap their coordinates after layout and cancel a pending snap on close', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], key:'pixels'};
  const {shop, root, scheduled} = fixture(snapshot, [{name:'Item', cost:1600, hits:[]}], undefined, true);
  const app = shop.DeadlockCounterApp;
  app.open();
  const [paper] = root.FindChildrenWithClassTraverse('DCCatalogue');
  const [row] = paper.FindChildrenWithClassTraverse('DCTierRow');
  Object.assign(paper, {actuallayoutwidth:1086, actuallayoutheight:858});
  Object.assign(row, {actualxoffset:32.58, actualyoffset:180.18, actualuiscale_x:1, actualuiscale_y:1});
  const [[timer, callback]] = scheduled;
  scheduled.delete(timer);
  callback();
  assert.deepEqual(row.position, [33, 180, 0]);
  app.open();
  assert.equal(scheduled.size, 1);
  app.close();
  assert.equal(scheduled.size, 0);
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
  const slot = results.FindChildrenWithClassTraverse('DCCatalogue_best')[0].children[0];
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
  const {shop, scheduled, calls, messages} = fixture(snapshot, [], adapter);
  shop.AddClass('gShopOpen');
  const app = shop.DeadlockCounterApp;
  app.open();
  assert.ok(!shop.BHasClass('DCOpen'));
  assert.equal(calls(), 0);
  shop.RemoveClass('showingFavorites');
  shop.AddClass('showingAllItems');
  shop.events.StyleClassesChanged();
  const [timer, callback] = scheduled.entries().next().value;
  scheduled.delete(timer);
  callback();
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
  app.open();
  assert.equal(calls(),0);
  assert.equal(scheduled.size,1);
  app.close();
  Object.assign(snapshot, {ready:true, enemies:['Mina','Lash','Bebop','Haze','Victor','Wraith'], key:'full'});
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
  scheduled.values().next().value();
  app.close();
  app.open();
  assert.equal(messages.length, 1);
  assert.match(messages[0], /\[CounterItems 0\.3\] roster .*"hasTopBar":false/);
  Object.assign(snapshot, {reason:'own', diagnostic:{hasTopBar:true}});
  app.close();
  app.open();
  assert.equal(messages.length, 2);
  assert.match(messages[1], /"reason":"own"/);
});

test('manual diagnostics record native card state and closing records restoration', () => {
  const snapshot = {ready:true, training:true, own:'Haze', enemies:['Mina'], key:'sample'};
  const item = {name:'Slowing Hex', key:'upgrade_slow', hits:[]};
  let mounted = false;
  const adapter = {
    hideTooltip() {},
    mount(host) { assert.ok(host.BHasClass('DCItemHost')); mounted = true; return true; },
    stockSnapshot() { return [{key:item.key, inSlot:mounted, purchased:true}]; },
    restoreCards() {
      if (!mounted) return [];
      mounted = false;
      return [{before:{key:item.key}, result:'restored'}];
    },
  };
  const {shop, root, messages} = fixture(snapshot, [item], adapter);
  shop.DeadlockCounterApp.open();
  root.FindChildrenWithClassTraverse('DCDebug')[0].events.onactivate();
  shop.DeadlockCounterApp.close();
  assert.ok(messages.some(message => message.includes(' sample ') && message.includes('"purchased":true')));
  assert.ok(messages.some(message => message.includes(' restore ') && message.includes('"result":"restored"')));
  assert.equal(mounted, false);
});
