import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../mod/panorama/scripts/deadlock_counter/roster.js', import.meta.url), 'utf8');
const heroes = JSON.parse(readFileSync(new URL('../data/catalog.json', import.meta.url))).heroes;
const picks = ['Mina','Lash','Calico','Yamato','Billy','Vindicta'];

function panel(parent, id = '', classes = []) {
  const children = [];
  function descendants() {
    return children.flatMap(child => [child, ...child.descendants()]);
  }
  const value = {
    id, classes, children, descendants,
    Children: () => children,
    GetParent: () => parent,
    IsValid: () => true,
    BHasClass: name => classes.includes(name),
    FindChildTraverse: name => descendants().find(child => child.id === name),
    FindChildrenWithClassTraverse: name => descendants().filter(child => child.BHasClass(name)),
  };
  if (parent) parent.children.push(value);
  return value;
}

function player(team, text, classes = []) {
  const card = panel(team, '', classes);
  card.paneltype = 'CitadelHudTopBarPlayer';
  const portrait = panel(card, 'HeroImageArea');
  const image = panel(panel(portrait, 'HeroBadge'), 'HeroImage');
  const detail = panel(card, 'PlayerNameNWContainer');
  const info = panel(detail, '', ['PlayerInfoContainer']);
  const name = panel(info, '', ['HeroName']);
  name.text = text;
  return {card, name, portrait, image};
}

function fixture({training = false, time = '0:10', own = 'Haze', localSide = 0, live = null} = {}) {
  const hud = panel(null, 'Hud', training ? ['connectedToHeroTesting'] : []);
  hud.paneltype = 'CitadelHud';
  const shop = panel(hud, 'CitadelHudHeroShop');
  const topBar = panel(hud, 'TopBar');
  const clock = panel(topBar, 'GameTime');
  clock.text = time;
  const teams = panel(topBar, 'TeamsContainer');
  const sides = ['TeamFriendly', 'TeamEnemy'].map((id, index) =>
    panel(panel(teams, id, [index === localSide ? 'friend' : 'enemy']), 'PlayersContainer'));
  const friendly = sides[localSide];
  const enemy = sides[1 - localSide];
  if (own) player(friendly, own, ['LocalPlayer']);
  player(friendly, 'Bebop');
  runInNewContext(source, {$:{GetContextPanel:()=>shop, Localize:key=>key === '#test_hero' ? 'Mina' : key}});
  if (live) {
    shop.DeadlockCounterStockIcons = live.icons;
    shop.DeadlockCounterStockClasses = live.classes;
    shop.DeadlockCounterStockSlotTypes = live.slotTypes;
  }
  const adapter = shop.DeadlockCounterRoster.create(shop, heroes, live);
  return {hud, shop, topBar, clock, teams, friendly, enemy, read:()=>JSON.parse(JSON.stringify(adapter.read())),
    readDeaths:adapter.readDeaths, heroFromArtwork:adapter.heroFromArtwork};
}

test('local death count shares a match scope between lightweight and full reads', () => {
  const state = fixture({time:'8:03', live:{catalog:{items:[]}}});
  state.hud.classes.push('joined_team', 'alive');
  for (const name of picks) player(state.enemy, name);
  const local = state.friendly.children[0];
  const count = panel(panel(local.FindChildTraverse('PlayerNameNWContainer'), 'KDAContainer'), '', ['deaths', 'PlayerStat']);
  count.text = '0';
  const alive = state.readDeaths();
  assert.equal(alive.hud, state.hud);
  assert.equal(alive.deathCount, 0);
  assert.equal(alive.localHero, 'Haze');
  assert.equal(alive.localDead, false);
  assert.equal(alive.matchSecond, 483);

  count.text = '1';
  state.hud.classes.splice(1, 1, 'dead');
  const dead = state.read();
  assert.equal(dead.ready, true);
  assert.equal(dead.deathCount, 1);
  assert.equal(dead.localDead, true);
  assert.equal(dead.matchEpoch, alive.matchEpoch);

  // A hidden or rebuilt scoreboard cannot roll the count back or erase a
  // confirmed death during the respawn camera.
  count.text = '{i:deaths}';
  state.topBar.children.splice(state.topBar.children.indexOf(state.teams), 1);
  assert.equal(state.readDeaths().deathCount, 1);
  const cached = state.read();
  assert.equal(cached.ready, true);
  assert.equal(cached.deathCount, 1);
  assert.equal(cached.matchEpoch, alive.matchEpoch);
  state.topBar.children.push(state.teams);
  state.hud.classes.splice(1, 1, 'alive');
  assert.equal(state.readDeaths().localDead, false);
  count.text = '3';
  assert.equal(state.readDeaths().deathCount, 3);
  count.text = '2';
  assert.equal(state.read().deathCount, 3);

  // The same native root can be reused for the next match.
  state.hud.classes.splice(1, 1, 'GameStatePostGame');
  const postGame = state.readDeaths();
  assert.equal(postGame.deathCount, undefined);
  assert.ok(postGame.matchEpoch > alive.matchEpoch);
  assert.equal(state.read().matchEpoch, postGame.matchEpoch);
  state.hud.classes.splice(1, 1, 'alive');
  state.clock.text = '0:15';
  count.text = '0';
  assert.equal(state.read().deathCount, 0);
});

test('death replay and short HUD clock corrections leave the local death epoch unchanged', () => {
  const state = fixture({time:'12:05', live:{catalog:{items:[]}}});
  const local = state.friendly.children[0];
  local.classes.push('Dead');
  const count = panel(panel(local.FindChildTraverse('PlayerNameNWContainer'), 'KDAContainer'), '', ['deaths', 'PlayerStat']);
  count.text = '3';
  const original = state.readDeaths();
  assert.equal(original.localDead, true);
  state.hud.classes.push('deathReplayActive');
  state.clock.text = '11:35';
  assert.equal(state.readDeaths().matchEpoch, original.matchEpoch);
  assert.equal(state.readDeaths().localDead, false);
  state.hud.classes.pop();
  state.clock.text = '12:03';
  assert.equal(state.readDeaths().matchEpoch, original.matchEpoch);
  state.clock.text = '0:02';
  count.text = '0';
  const nextMatch = state.readDeaths();
  assert.ok(nextMatch.matchEpoch > original.matchEpoch);
  assert.equal(nextMatch.deathCount, 0);
});

test('switching the controlled hero in training starts a fresh death count', () => {
  const state = fixture({training:true, time:'8:13', live:{catalog:{items:[]}}});
  const local = state.friendly.children[0];
  const info = local.FindChildTraverse('PlayerNameNWContainer');
  const count = panel(panel(info, 'KDAContainer'), '', ['deaths', 'PlayerStat']);
  count.text = '4';
  const before = state.readDeaths();
  info.FindChildrenWithClassTraverse('HeroName')[0].text = 'Mina';
  count.text = '0';
  const after = state.readDeaths();
  assert.equal(after.localHero, 'Mina');
  assert.equal(after.deathCount, 0);
  assert.ok(after.matchEpoch > before.matchEpoch);
  assert.equal(state.read().matchEpoch, after.matchEpoch);
});

test('own HUD separates concealed or unresolved slots from a confirmed empty inventory', () => {
  const key = 'upgrade_metal_skin';
  const state = fixture({training:true, live:{catalog:{items:[{key}]}, classes:{[key]:'metalSkin'}}});
  player(state.enemy, 'Wraith');
  const detail = state.friendly.children[0].FindChildTraverse('PlayerNameNWContainer');
  const mods = panel(detail, 'PlayerModsContainer');
  const row = panel(panel(mods, 'mod_universal'), 'ModIconsContainer');
  const flex = panel(mods, 'mod_universal_locked');
  panel(flex, 'ModIconsContainer');
  const first = panel(row, '', ['hasAbility']);
  const second = panel(row, '', ['isHidden']);
  first.paneltype = second.paneltype = 'CitadelModIcon';
  const fillers = Array.from({length:10}, () => {
    const empty = panel(row);
    empty.paneltype = 'CitadelModIcon';
    return empty;
  });

  assert.equal(state.read().ownHudItems, undefined);
  first.classes.push('metalSkin');
  assert.equal(state.read().ownHudInventory, 'partial');
  assert.equal(state.read().ownHudMaxItems, 2);
  assert.deepEqual(state.read().ownHudItems, [key]);
  second.classes.length = 0;
  assert.equal(state.read().ownHudInventory, 'known');
  first.classes.length = 0;
  const empty = state.read();
  assert.equal(empty.ownHudInventory, 'known');
  assert.deepEqual(empty.ownHudItems, []);
  row.children.pop();
  assert.equal(state.read().ownHudItems, undefined);
  row.children.push(fillers.at(-1));
  mods.children.splice(mods.children.indexOf(flex),1);
  assert.equal(state.read().ownHudItems, undefined);
});

test('stock inventories update without scoreboard layout, exclude hidden slots and clear on match change', () => {
  const keys = ['upgrade_metal_skin', 'upgrade_counterspell', 'upgrade_spirit_bubble'];
  const state = fixture({training:true, time:'12:25', live:{catalog:{items:keys.map(key => ({key}))},
    icons:{[keys[0]]:['file://{images}/upgrades/mods_armor/metal_skin.psd'],
      [keys[1]]:['file://{images}/upgrades/mods_armor/counterspell.psd']},
    classes:{[keys[2]]:'spiritBarrier', upgrade_other:'spiritBarrier'}}});
  const {card} = player(state.enemy, 'Wraith');
  const detail = card.FindChildTraverse('PlayerNameNWContainer');
  detail.actuallayoutwidth = 0;
  const mods = panel(detail, 'PlayerModsContainer');
  const row = panel(panel(mods, 'mod_universal'), 'ModIconsContainer');
  const visible = panel(row, '', ['hasAbility']);
  visible.paneltype = 'CitadelModIcon';
  panel(visible, 'ModIconImage').src = 's2r://panorama/images/upgrades/mods_armor/metal_skin_psd.vtex';
  const hidden = panel(row, '', ['hasAbility', 'isHidden']);
  hidden.paneltype = 'CitadelModIcon';
  Object.defineProperty(panel(hidden, 'ModIconImage'), 'src', {get:() => {throw new Error('hidden icon read');}});
  const ambiguous = panel(row, '', ['hasAbility', 'spiritBarrier']);
  ambiguous.paneltype = 'CitadelModIcon';
  panel(ambiguous, 'ModIconImage');
  const flex = panel(panel(panel(mods, 'mod_universal_locked'), 'ModIconsContainer'), '', ['hasAbility']);
  flex.paneltype = 'CitadelModIcon';
  panel(flex, 'ModIconImage').src = 's2r://panorama/images/upgrades/mods_armor/counterspell_psd.vtex';
  const observed = state.read();
  assert.equal(observed.minute, 12);
  assert.deepEqual(observed.enemyLoadouts, [{items:[keys[1], keys[0]], inventory:'partial', ageSeconds:0}]);
  assert.equal(observed.diagnostic.inventory.nonempty, 1);
  visible.classes.pop();
  assert.deepEqual(state.read().enemyLoadouts, [{items:[keys[1]], inventory:'partial', ageSeconds:0}]);
  const position = detail.children.indexOf(mods);
  detail.children.splice(position, 1);
  assert.deepEqual(state.read().enemyLoadouts, [{items:[keys[1]], inventory:'partial', ageSeconds:0}]);
  state.clock.text = '0:10';
  assert.deepEqual(state.read().enemyLoadouts, [null]);
});

test('native inventory image sources and validated classes confirm an off-scoreboard purchase', () => {
  const keys = ['upgrade_metal_skin', 'upgrade_counterspell', 'upgrade_healbane'];
  const publicArt = ['metal_skin', 'counterspell', 'healbane'].map(name =>
    `file://{images}/items/vitality/${name}.psd`);
  const state = fixture({training:true, time:'15:43', live:{
    catalog:{items:keys.map(key => ({key}))},
    icons:Object.fromEntries(keys.map((key, index) => [key, [publicArt[index]]])),
    classes:{[keys[0]]:'metalSkin', upgrade_fake:'duplicate', upgrade_also_fake:'duplicate'},
  }});
  const {card} = player(state.enemy, 'Wraith');
  const mods = panel(card.FindChildTraverse('PlayerNameNWContainer'), 'PlayerModsContainer');
  const row = panel(panel(mods, 'mod_universal'), 'ModIconsContainer');
  function slot(classes = []) {
    const item = panel(row, '', classes);
    item.paneltype = 'CitadelModIcon';
    return item;
  }
  const classOnly = slot(['hasAbility', 'metalSkin']);
  const attrOnly = slot(['hasAbility']);
  const image = panel(attrOnly, 'ModIconImage');
  Object.defineProperty(image, 'src', {get:() => {throw new Error('Panorama does not expose a src property');}});
  image.GetAttributeString = key => key === 'src' ? publicArt[1] : '';
  const backgroundOnly = slot(['hasAbility']);
  panel(backgroundOnly, 'mod_icon').style = {
    backgroundImage:'url("s2r://panorama/images/items/vitality/healbane_psd_1234abcd.vtex")',
  };
  const clash = panel(slot(['hasAbility']), 'ModIconImage');
  clash.src = publicArt[1];
  clash.GetImageSource = () => publicArt[2];
  const hidden = panel(slot(['hasAbility', 'isHidden']), 'ModIconImage');
  Object.defineProperty(hidden, 'src', {get:() => {throw new Error('concealed native values must not be read');}});
  panel(slot([]), 'ModIconImage').src = publicArt[2];

  const visible = state.read();
  assert.deepEqual(visible.enemyLoadouts, [{items:keys.slice().sort(), inventory:'partial', ageSeconds:0}]);
  assert.equal(visible.diagnostic.inventory.slots, 6);
  assert.equal(visible.diagnostic.inventory.matched, 3);
  assert.equal(visible.diagnostic.inventory.ambiguous, 1);
  assert.equal(visible.diagnostic.inventory.concealed, 1);
  assert.equal(visible.diagnostic.inventory.placeholder, 1);
  assert.equal(visible.diagnostic.inventory.errors, 0);

  classOnly.classes.length = attrOnly.classes.length = backgroundOnly.classes.length = 0;
  const unresolved = state.read();
  assert.deepEqual(unresolved.enemyLoadouts, visible.enemyLoadouts);
  assert.equal(unresolved.diagnostic.inventory.nonempty, 0);
  assert.equal(unresolved.diagnostic.inventory.cached, 1);
});

test('reads inner scoreboard icon classes and disambiguates shared classes by native tier and category', () => {
  const keys = ['upgrade_cardio_calibrator','upgrade_resonant_healing','upgrade_boundless_spirit',
    'upgrade_blitz_bullets','upgrade_quick_silver','upgrade_spirit_burn','upgrade_escalating_exposure'];
  const [boots,radiant,boundless,blitz,quicksilver,burn,exposure] = keys;
  const state = fixture({training:true, live:{
    catalog:{items:keys.map(key => ({key}))},
    classes:{[boots]:'cardioCalibrator',[radiant]:'megaSpirit',[boundless]:'megaSpirit',
      [blitz]:'fireRatePlus',[quicksilver]:'fireRatePlus',[burn]:'escalatingExposure',[exposure]:'escalatingExposure',
      upgrade_legacy:'cardioCalibrator'},
    slotTypes:{[boots]:[2,'isArmor'],[radiant]:[3,'isTech'],[boundless]:[4,'isTech'],
      [blitz]:[2,'isWeapon'],[quicksilver]:[2,'isTech'],[burn]:[4,'isTech'],[exposure]:[4,'isTech']},
  }});
  const {card} = player(state.enemy,'Wraith');
  const mods = panel(card.FindChildTraverse('PlayerNameNWContainer'),'PlayerModsContainer');
  const slots = panel(panel(mods,'mod_universal'),'ModIconsContainer');
  function nativeSlot(classes, itemClass) {
    const node = panel(slots,'', ['hasAbility', ...classes]);
    node.paneltype = 'CitadelModIcon';
    return panel(node,'modIconContainer',[itemClass]);
  }
  nativeSlot(['isTier2','isArmor'],'cardioCalibrator');
  nativeSlot(['isTier3','isTech'],'megaSpirit');
  nativeSlot(['isTier2','isTech'],'fireRatePlus');
  nativeSlot(['isTier4','isTech'],'escalatingExposure');
  const hidden = nativeSlot(['isHidden','isTier4','isTech'],'megaSpirit');
  const hasClass = hidden.BHasClass;
  hidden.BHasClass = name => {
    if (name === 'megaSpirit') throw new Error('concealed slot read');
    return hasClass(name);
  };

  const result = state.read();
  assert.deepEqual(result.enemyLoadouts,[{items:[boots,quicksilver,radiant].sort(),inventory:'partial',ageSeconds:0}]);
  assert.equal(result.diagnostic.inventory.matched,3);
  assert.equal(result.diagnostic.inventory.ambiguous,1);
  assert.equal(result.diagnostic.inventory.concealed,1);
  assert.equal(result.diagnostic.inventory.errors,0);
});

test('picks the local and enemy roster from stock cards in a live match', () => {
  const state = fixture({own:heroes.find(hero => hero.name === 'Haze').nameRu});
  player(state.enemy, '#test_hero');
  for (const name of picks.slice(1)) player(state.enemy, name);
  const {diagnostic, ...snapshot} = state.read();
  assert.deepEqual(snapshot, {
    own:'Haze', enemies:picks, ready:true, training:false,
    key:JSON.stringify([false,'Haze',picks.slice().sort()]), reason:'',
  });
  assert.equal(diagnostic.phase, 'live');
  assert.equal(diagnostic.evidence, 'clock');
  assert.equal(diagnostic.localSlot, 0);
  assert.equal(diagnostic.teams[1].cards, 6);
  assert.equal(diagnostic.teams[1].badges, 6);
});

test('finds the opposing side when local plays team 3 and the clock exposes its template', () => {
  const state = fixture({localSide:1, time:'{s:game_clock}', own:'#|f|#Haze'});
  state.hud.classes.push('joined_team', 'viewing_as_player');
  for (const name of picks) player(state.enemy, name);
  const result = state.read();
  assert.equal(result.ready, true);
  assert.equal(result.own, 'Haze');
  assert.deepEqual(result.enemies, picks);
  assert.equal(result.diagnostic.clock, 'unresolved');
  assert.equal(result.diagnostic.evidence, 'player-hud');
  assert.equal(result.diagnostic.localSlot, 1);
});

test('the native local dead-player card confirms live play during respawn', () => {
  const state = fixture({time:'{s:game_clock}'});
  state.hud.classes.push('joined_team', 'spec_mode', 'viewing_as_player');
  state.friendly.children[0].classes.push('Dead');
  state.friendly.children[0].visible = false;
  for (const name of picks) player(state.enemy, name);
  assert.equal(state.read().ready, true);
  assert.equal(state.read().diagnostic.evidence, 'respawn-hud');
});

test('retains the known lineup during the death camera and keeps the same cache key on respawn', () => {
  const state = fixture({localSide:1});
  state.hud.classes.push('joined_team', 'alive', 'viewing_as_player');
  for (const name of picks) player(state.enemy, name);
  const live = state.read();
  assert.equal(live.ready, true);
  state.hud.classes.splice(0, 3, 'spec_mode', 'joined_team', 'viewing_as_player');
  state.topBar.children.splice(state.topBar.children.indexOf(state.clock), 1);
  const local = state.friendly.children.shift();
  const hiddenEnemy = state.enemy.children.pop();
  panel(state.shop, '', ['HeroFavoritesHeaderLabel']).text = 'Bebop’s Recommended Mods';
  const dead = state.read();
  assert.equal(dead.own, 'Haze');
  assert.deepEqual(dead.enemies, picks);
  assert.equal(dead.key, live.key);
  assert.equal(dead.diagnostic.phase, 'respawn');
  assert.equal(dead.diagnostic.clock, 'missing');
  assert.equal(dead.diagnostic.evidence, 'respawn-cache');
  state.hud.classes.splice(0, 3, 'joined_team', 'alive', 'viewing_as_player');
  state.topBar.children.push(state.clock);
  state.friendly.children.unshift(local);
  state.enemy.children.push(hiddenEnemy);
  assert.equal(state.read().key, live.key);
});

test('the respawn snapshot stays bound to its own HUD and is discarded when spectating a replay', () => {
  const state = fixture();
  state.hud.classes.push('joined_team', 'alive', 'viewing_as_player');
  for (const name of picks) player(state.enemy, name);
  assert.equal(state.read().ready, true);
  state.hud.classes.splice(0, 3, 'joined_team', 'spec_mode', 'viewing_as_player', 'deathReplayActive');
  assert.equal(state.read().reason, 'spectator');
  state.hud.classes.pop();
  state.friendly.children.shift();
  assert.equal(state.read().ready, false);
  state.hud.classes.splice(0, 3, 'joined_team', 'alive', 'viewing_as_player');
  player(state.friendly, 'Haze', ['LocalPlayer']);
  assert.equal(state.read().ready, true);
  state.hud.classes.splice(0, 3, 'joined_team', 'spec_mode', 'viewing_as_player');
  state.topBar.children.splice(state.topBar.children.indexOf(state.teams), 1);
  panel(state.topBar, 'TeamsContainer');
  assert.equal(state.read().ready, false);
  assert.deepEqual(state.read().enemies, []);
});

test('map countdown uses the revealed roster before zero and preserves the key after zero', () => {
  for (const time of ['−0:04', '{s:game_clock}']) {
    const state = fixture({time, live:{catalog:{items:[]}}});
    state.hud.classes.push('joined_team');
    if (time === '{s:game_clock}') state.hud.classes.push('GameStatePreGameWait');
    for (const name of picks) player(state.enemy, name);
    const countdown = state.read();
    assert.equal(countdown.ready, true);
    assert.deepEqual(countdown.enemies, picks);
    assert.equal(countdown.diagnostic.evidence, 'countdown-hud');
    assert.equal(countdown.minute, 0);
    state.hud.classes.splice(0, state.hud.classes.length, 'joined_team', 'alive');
    state.clock.text = '0:01';
    assert.equal(state.read().key, countdown.key);
  }
});

test('loading, unrevealed pregame, draft, replay and spectating never read hero identities', () => {
  for (const mode of ['PreGameHeroDraft','GameStatePreGameHeroDraft','GameStatePreGame','WaitingForHudUpdate',
    'GameStatePostGame','spec_mode','TeamSpectator','replay_playback','deathReplayActive',
    'connectedToHideout','countdown-without-team','countdown-without-local','unconfirmed']) {
    const state = fixture({time:mode.startsWith('countdown') ? '−0:04' : mode === 'unconfirmed' ? '{s:game_clock}' : '0:20',
      own:mode === 'countdown-without-local' ? null : 'Haze'});
    if (!['unconfirmed','countdown-without-team'].includes(mode)) state.hud.classes.push('joined_team', 'alive');
    if (!mode.startsWith('countdown') && mode !== 'unconfirmed') state.hud.classes.push(mode);
    const enemy = player(state.enemy, 'Mina');
    let reads = 0;
    Object.defineProperty(enemy.name, 'text', {get:()=>{reads += 1; return 'Mina';}});
    Object.defineProperty(enemy.image, 'src', {get:()=>{reads += 1; return 's2r://panorama/images/heroes/mina_sm_psd.vtex';}});
    const result = state.read();
    assert.equal(result.ready, false, mode);
    assert.equal(reads, 0, mode);
    assert.deepEqual(result.enemies, [], mode);
    assert.equal(result.diagnostic.own, undefined, mode);
    assert.equal(result.diagnostic.enemies, undefined, mode);
  }
});

test('a clock without evidence of local participation does not expose the roster', () => {
  const state = fixture({own:null});
  const enemy = player(state.enemy, 'Mina');
  Object.defineProperty(enemy.name, 'text', {get:()=>assert.fail('read enemy identity without a local player')});
  assert.equal(state.read().reason, 'own');
  assert.deepEqual(state.read().enemies, []);
});

test('resolves native uncompiled minimap paths for hero identity', () => {
  const state = fixture({training:true});
  const {image} = player(state.enemy,'{s:hero_name}');
  image.src = 'file://{images}/heroes/bull_mm.psd';
  assert.deepEqual(state.read().enemies,['Abrams']);
});

test('resolves exact catalog hero keys exposed by native death columns', () => {
  const {heroFromArtwork} = fixture();
  assert.equal(heroFromArtwork('hero_ghost'),'Lady Geist');
  assert.equal(heroFromArtwork('hero_unknown'),undefined);
  assert.equal(heroFromArtwork('damage_hero_ghost'),undefined);
});

test('resolves artwork fallback and reports only catalog keys for a partial roster', () => {
  const state = fixture();
  const lane = panel(state.enemy, 'LaneWrapper');
  const minion = player(lane, 'Lash');
  player(state.enemy, 'Untrusted value: player-name#119833').card.id = 'NameOrOtherSensitiveValue';
  player(state.enemy, 'Mina').portrait.visible = false;
  const {image} = player(state.enemy, '{s:hero_name}');
  image.src = 's2r://panorama/images/heroes/haze_sm_psd_5de7ffe8.vtex';
  player(state.enemy, 'Haze');
  const result = state.read();
  assert.equal(result.ready, false);
  assert.equal(result.reason, 'partial');
  assert.equal(result.own, 'Haze');
  assert.deepEqual(result.enemies, ['Haze','Lash']);
  assert.ok(result.diagnostic.enemies.every(key => heroes.some(hero => hero.key === key)));
  assert.doesNotMatch(JSON.stringify(result.diagnostic), /untrusted|119833|NameOrOtherSensitive|\{s:/i);
  minion.card.visible = false;
  assert.deepEqual(state.read().enemies, ['Haze']);
});

test('training accepts zero through six slots including duplicates, using shop hero when needed', () => {
  const state = fixture({training:true, time:'', own:null});
  state.hud.classes.push('connectedToHideout');
  panel(state.shop, '', ['HeroFavoritesHeaderLabel']).text = 'Haze’s Recommended Mods';
  panel(state.enemy, '', ['HeroName']).text = 'Bebop'; // Detached label is not a player card.
  player(state.enemy, 'Paige').card.visible = false;
  player(state.enemy, 'Unknown hero');
  const trainingPicks = ['Mina','Mina','Calico','Yamato','Billy','Vindicta'];
  for (let count = 0; count <= trainingPicks.length; count += 1) {
    const result = state.read();
    assert.equal(result.ready, true, String(count));
    assert.equal(result.training, true);
    assert.equal(result.own, 'Haze');
    assert.deepEqual(result.enemies, trainingPicks.slice(0, count));
    if (count < trainingPicks.length) player(state.enemy, trainingPicks[count]);
  }
  player(state.enemy, 'Mirage');
  assert.equal(state.read().enemies.length, 6);
});

test('a layout reorder preserves the cache key, while a changed training roster changes it', () => {
  const state = fixture({training:true});
  player(state.enemy, 'Mina');
  player(state.enemy, 'Lash');
  const original = state.read();
  state.enemy.children.reverse();
  assert.equal(state.read().key, original.key);
  state.enemy.children.pop();
  assert.notEqual(state.read().key, original.key);
});

test('training can show an empty roster when the top bar is absent', () => {
  const state = fixture({training:true, own:null});
  state.hud.children.splice(state.hud.children.indexOf(state.topBar), 1);
  panel(state.shop, '', ['HeroFavoritesHeaderLabel']).text = "Haze's Recommended Mods";
  const {diagnostic, ...snapshot} = state.read();
  assert.deepEqual(snapshot, {own:'Haze', enemies:[], ready:true, training:true, key:'[true,"Haze",[]]', reason:''});
  assert.equal(diagnostic.phase, 'training');
});

test('ally items are isolated from local and enemy slots, age when hidden and clear on sale', () => {
  const key = 'upgrade_metal_skin';
  const state = fixture({training:true,time:'11:15',live:{catalog:{items:[{key}]}, classes:{[key]:'metalSkin'}}});
  player(state.enemy,'Bebop');
  const card = state.friendly.children[1];
  const mods = panel(card.FindChildTraverse('PlayerNameNWContainer'),'PlayerModsContainer');
  const row = panel(panel(mods, 'mod_universal'), 'ModIconsContainer');
  panel(panel(mods, 'mod_universal_locked'), 'ModIconsContainer');
  const first = panel(row,'',['hasAbility','metalSkin']);
  first.paneltype = 'CitadelModIcon';
  for (let i=0;i<11;i++) panel(row).paneltype = 'CitadelModIcon';
  const observed = state.read();
  assert.deepEqual(observed.allies,[{hero:'Bebop',items:[key],inventory:'complete',ageSeconds:0}]);
  assert.deepEqual(observed.enemyLoadouts,[null]);
  first.classes.push('isHidden');
  state.clock.text = '12:42';
  assert.deepEqual(state.read().allies,[{hero:'Bebop',items:[key],inventory:'partial',ageSeconds:60}]);
  first.classes.length = 0;
  assert.deepEqual(state.read().allies,[{hero:'Bebop',items:[],inventory:'complete',ageSeconds:0}]);
});

test('enemy cache ages on the match clock and clears after a confirmed sale of the last item', () => {
  const key = 'upgrade_metal_skin';
  const state = fixture({training:true,time:'11:15',live:{catalog:{items:[{key}]}, classes:{[key]:'metalSkin'}}});
  const {card} = player(state.enemy,'Wraith');
  const mods = panel(card.FindChildTraverse('PlayerNameNWContainer'),'PlayerModsContainer');
  const row = panel(panel(mods, 'mod_universal'), 'ModIconsContainer');
  panel(panel(mods, 'mod_universal_locked'), 'ModIconsContainer');
  const first = panel(row,'',['hasAbility','metalSkin']);
  first.paneltype = 'CitadelModIcon';
  for (let i=0;i<11;i++) panel(row).paneltype = 'CitadelModIcon';
  assert.deepEqual(state.read().enemyLoadouts[0],{items:[key], inventory:'complete', ageSeconds:0});
  first.classes.push('isHidden');
  state.clock.text = '12:42';
  assert.equal(state.read().enemyLoadouts[0].ageSeconds,60);
  assert.equal(state.read().enemyLoadouts[0].inventory,'partial');
  first.classes.length = 0;
  assert.deepEqual(state.read().enemyLoadouts,[null]);
});
