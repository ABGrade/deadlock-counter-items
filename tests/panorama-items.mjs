import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source = readFileSync(new URL('../mod/panorama/scripts/deadlock_counter/items.js', import.meta.url), 'utf8');
const counterspell = {id:1414025773, key:'upgrade_counterspell', category:'vitality', tier:3};
const dispel = {id:3731635960, key:'upgrade_reduce_debuff_duration', category:'vitality', tier:3};

function panel({parent = null, type = 'Panel', classes = [], text, id = ''} = {}) {
  return {
    id, text, paneltype:type, classes:new Set(classes), children:[], events:{}, style:{},
    alive:true, enabled:true, focused:false,
    IsValid() { return this.alive; },
    GetParent() { return parent; },
    Children() { return this.children.slice(); },
    SetParent(next) {
      parent.children.splice(parent.children.indexOf(this), 1);
      parent = next;
      parent.children.push(this);
    },
    SetPositionInPixels(x, y, z) { this.style.position = `${x}px ${y}px ${z}px`; },
    ClearPropertyFromCode(name) { delete this.style[name]; },
    MoveChildBefore(child, before) {
      this.children.splice(this.children.indexOf(child), 1);
      this.children.splice(this.children.indexOf(before), 0, child);
    },
    DeleteAsync() {
      parent.children.splice(parent.children.indexOf(this), 1);
      this.alive = false;
    },
    BHasClass(name) { return this.classes.has(name); },
    SetPanelEvent(name, callback) { this.events[name] = callback; },
    SetFocus() { this.focused = true; return true; },
    FindChildTraverse(name) {
      return this.children.find(child => child.id === name) ?? null;
    },
    FindChildrenWithClassTraverse(name) {
      return this.children.flatMap(child => [
        ...(child.BHasClass(name) ? [child] : []),
        ...child.FindChildrenWithClassTraverse(name),
      ]);
    },
  };
}

const names = {
  '#upgrade_counterspell':'Контрчары',
  '#upgrade_reduce_debuff_duration':'Рассеивающая магия',
};
const root = panel({classes:['gShopOpen', 'DCOpen']});
const filtered = panel({parent:root, id:'ShopModsFiltered'});
root.children.push(filtered);
root.DeadlockCounterData = {schema:1, metadata:{clientVersion:6860}, items:[counterspell,dispel]};
root.DeadlockCounterStockClasses = {upgrade_counterspell:'parryRebuttal', upgrade_reduce_debuff_duration:'purge'};
const events = [];
const timers = [];
const $ = {
  GetContextPanel:() => root,
  Localize:token => names[token] ?? token,
  DispatchEvent(...args) { events.push(args); },
  Schedule(seconds, callback) { timers.push({seconds, callback}); },
};
runInNewContext(source, {$});
const items = root.DeadlockCounterItems;
assert.deepEqual(events, []);
assert.deepEqual(timers, []);
assert.equal(items.prepareCatalog(), 'requested');
assert.deepEqual(events.splice(0), [['CitadelSelectShopTab', 'EShopTab_AllItems']]);

function stockCard(item, classes = ['isArmor','ModTier3','canAffordMod'], text = names['#' + item.key]) {
  const card = panel({parent:filtered, type:'CitadelShopMod', classes});
  const background = panel({parent:card, classes:[root.DeadlockCounterStockClasses[item.key]]});
  const name = panel({parent:background, type:'Label', classes:['modName'], text});
  filtered.children.push(card);
  card.children.push(background);
  background.children.push(name);
  return card;
}

// An id/key mismatch and missing or ambiguous stock cards can never buy.
assert.equal(items.activate({...dispel, id:counterspell.id}), 'failed');
assert.equal(items.activate(dispel), 'missing');
const wrongCategory = stockCard(dispel, ['isWeapon','ModTier3','canAffordMod']);
assert.equal(items.activate(dispel), 'missing');
const wrongTier = stockCard(dispel, ['isArmor','ModTier4','canAffordMod']);
assert.equal(items.activate(dispel), 'missing');
const selected = stockCard(dispel);
const duplicate = stockCard(dispel);
assert.equal(items.activate(dispel), 'failed');
duplicate.alive = false;
assert.deepEqual(events, []);
assert.equal(items.activate(dispel), 'sent');
assert.deepEqual(events.splice(0), [['CitadelPurchaseModItem', selected, dispel.id | 0]]);
assert.equal(wrongCategory.focused, false);
assert.equal(wrongTier.focused, false);

// Retain the native UI's availability and avoid clicking an owned card.
for (const className of ['owned','usedAsComponent','itemDisabled','disabledFromPurchasing']) {
  selected.classes.add(className);
  assert.equal(items.activate(dispel), 'unavailable');
  selected.classes.delete(className);
}
for (const className of ['shopClosed','purchasingDisabled','gEditingBuilds','spec_mode']) {
  root.classes.add(className);
  assert.equal(items.activate(dispel), 'unavailable');
  root.classes.delete(className);
}
selected.classes.delete('canAffordMod');
assert.equal(items.activate(dispel), 'unavailable');
selected.classes.add('canAffordMod');
filtered.classes.add('RestrictedItems');
assert.equal(items.activate(dispel), 'unavailable');
filtered.classes.delete('RestrictedItems');
filtered.classes.add('FiltersActive');
filtered.classes.add('CategoryFilteredOut');
assert.equal(items.activate(dispel), 'sent');
assert.deepEqual(events.splice(0), [['CitadelPurchaseModItem', selected, dispel.id | 0]]);
filtered.classes.delete('FiltersActive');
filtered.classes.delete('CategoryFilteredOut');
selected.enabled = false;
assert.equal(items.activate(dispel), 'unavailable');
selected.enabled = true;
root.classes.delete('gShopOpen');
assert.equal(items.activate(dispel), 'unavailable');
root.classes.add('gShopOpen');
assert.deepEqual(events, []);

// A single hovered card owns its native tooltip and a render/close can clear it.
const anchor = panel({parent:root, type:'Button'});
const second = panel({parent:root, type:'Button'});
assert.equal(items.bindTooltip(anchor, dispel), true);
assert.equal(items.bindTooltip(second, counterspell), true);
anchor.events.onmouseover();
anchor.events.onmouseover();
second.events.onmouseover();
anchor.events.onmouseout();
items.hideTooltip();
items.hideTooltip();
assert.deepEqual(events.splice(0), [
  ['CitadelShowModTooltip', anchor, dispel.id | 0, -1],
  ['CitadelHideModTooltip', anchor, dispel.id | 0, -1],
  ['CitadelShowModTooltip', second, counterspell.id, -1],
  ['CitadelHideModTooltip', second, counterspell.id, -1],
]);
root.classes.delete('DCOpen');
anchor.events.onmouseover();
assert.deepEqual(events, []);

// Explicit catalog fallback only navigates and focuses, including lazy population.
let focused;
assert.equal(items.openInCatalog(counterspell, value => { focused = value; }), true);
assert.deepEqual(events.splice(0), [['CitadelSelectShopTab', 'EShopTab_AllItems']]);
assert.equal(timers.length, 1);
root.classes.add('showingAllItems');
const late = stockCard(counterspell, ['isArmor','ModTier3','canAffordMod'], '{s:mod_name}');
timers.shift().callback();
assert.equal(focused, late);
assert.equal(late.focused, true);
assert.deepEqual(events, []);
assert.equal(items.activate(counterspell), 'sent');
assert.deepEqual(events.splice(0), [['CitadelPurchaseModItem', late, counterspell.id]]);
stockCard(counterspell, ['isArmor','ModTier3','canAffordMod'], '{s:mod_name}');
assert.equal(items.openInCatalog(counterspell, value => { focused = value; }), true);
timers.shift().callback();
assert.equal(focused, null);
assert.deepEqual(events, []);

root.DeadlockCounterStockClasses.upgrade_other = 'parryRebuttal';
runInNewContext(source, {$});
const shared = root.DeadlockCounterItems;
assert.equal(shared.activate(counterspell), 'missing');
const explicit = stockCard(counterspell);
assert.equal(shared.activate(counterspell), 'sent');
assert.deepEqual(events.splice(0), [['CitadelPurchaseModItem', explicit, counterspell.id]]);

// The recommendation borrows real controls with their native handlers intact.
const firstSlot = panel({parent:root});
const secondSlot = panel({parent:root});
filtered.children = filtered.children.filter(child => child.IsValid());
const original = filtered.Children();
const purchaseHandler = () => {};
selected.events.onactivate = purchaseHandler;
selected.style.position = '83px 120px 0px';
const face = panel({parent:selected, id:'ModCard'});
const icon = panel({parent:face, id:'ModIconImage'});
selected.children.push(face);
face.children.push(icon);
face.style.width = '80px';
icon.style.height = '70px';
icon.style.margin = '1px';
const findChild = selected.FindChildTraverse;
selected.FindChildTraverse = function (id) {
  return id === 'ModIconImage' ? icon : findChild.call(this, id);
};
assert.equal(shared.mount(firstSlot, dispel), true);
assert.deepEqual(firstSlot.Children(), [selected]);
assert.equal(selected.style.position, '0px 0px 0px');
assert.equal(selected.events.onactivate, purchaseHandler);
assert.equal(face.style.width, '100%');
assert.deepEqual(icon.style, {width:'94px', height:'84px', margin:'0px'});
assert.equal(shared.mount(secondSlot, dispel), false);
assert.equal(shared.diagnostic().mount, 'shared');
assert.equal(shared.activate(dispel), 'sent');
assert.deepEqual(events.splice(0), [['CitadelPurchaseModItem', selected, dispel.id | 0]]);
selected.classes.add('owned');
assert.equal(shared.activate(dispel), 'unavailable');
selected.classes.delete('owned');
filtered.classes.add('RestrictedItems');
assert.equal(shared.activate(dispel), 'unavailable');
filtered.classes.delete('RestrictedItems');
assert.deepEqual(events, []);
assert.equal(shared.mount(secondSlot, counterspell), true);
assert.deepEqual(secondSlot.Children(), [explicit]);
assert.equal(explicit.style.position, '0px 0px 0px');
assert.deepEqual(Array.from(shared.restoreCards(), ({key,result}) => [key,result]), [
  [counterspell.key,'restored'], [dispel.key,'restored'],
]);
assert.deepEqual(filtered.Children(), original);
assert.equal(selected.style.position, '83px 120px 0px');
assert.deepEqual(face.style, {width:'80px'});
assert.deepEqual(icon.style, {height:'70px', margin:'1px'});
assert.equal(explicit.style.position, undefined);
assert.deepEqual(firstSlot.Children(), []);
assert.deepEqual(secondSlot.Children(), []);
events.splice(0);
shared.restoreCards();
assert.deepEqual(events, []);

// A replacement created by the shop stays in the catalogue as the only copy.
assert.equal(shared.mount(firstSlot, dispel), true);
const replacement = stockCard(dispel);
assert.equal(shared.restoreCards()[0].result, 'catalog-repopulated');
assert.equal(selected.IsValid(), false);
assert.deepEqual(firstSlot.Children(), []);
assert.equal(shared.activate(dispel), 'sent');
assert.equal(events.at(-1)[1], replacement);

// Match 1, 563–565 s: Cultist Sacrifice consumes the owned Monster Rounds.
const monsterRounds = {key:'upgrade_non_player_bonus', name:'Monster Rounds'};
const cultistSacrifice = {key:'upgrade_non_player_bonus_sacrifice', name:'Cultist Sacrifice'};
root.DeadlockCounterData.live = {catalog:{items:[monsterRounds, cultistSacrifice, dispel]}};
const baseCard = stockCard(monsterRounds, ['isWeapon','ModTier1','owned'], monsterRounds.name);
const upgradeCard = stockCard(cultistSacrifice, ['isWeapon','ModTier3'], cultistSacrifice.name);
const ambiguousCard = stockCard(monsterRounds, ['isWeapon','ModTier1','usedAsComponent','purge'], monsterRounds.name);
function inventoryReading() {
  const {items:owned, consumed} = shared.ownedLoadout();
  return {owned:Array.from(owned), consumed:Array.from(consumed ?? [])};
}
assert.deepEqual(inventoryReading(), {owned:[monsterRounds.key], consumed:[]});
baseCard.classes.delete('owned');
upgradeCard.classes.add('owned');
assert.deepEqual(inventoryReading(), {owned:[cultistSacrifice.key], consumed:[]});
baseCard.classes.add('usedAsComponent');
assert.deepEqual(inventoryReading(), {owned:[cultistSacrifice.key], consumed:[monsterRounds.key]});
ambiguousCard.classes.delete('purge');
ambiguousCard.classes.add('owned');
assert.deepEqual(inventoryReading(), {owned:[monsterRounds.key, cultistSacrifice.key], consumed:[]});

console.log('Panorama items: stock identity, inventory, one activation, native guardrails, tooltips, and explicit catalog fallback passed.');
