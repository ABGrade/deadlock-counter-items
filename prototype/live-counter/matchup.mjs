import { profiles } from '../../profiles.mjs';
import { compareKeys } from './mechanics.mjs';

// Editorial grades for reliable ways of breaking contact. Enemy pursuit is
// separate because a repositioning tool need not follow a fleeing target.
const disengage = {
  Abrams: ['Shoulder Charge', .55],
  Apollo: ['Disengaging Sigil', .85],
  Baba: ['Granny Long Legs', .66],
  Billy: ['Rising Ram', .51],
  Calico: ['Return to Shadows', .90],
  Celeste: ['Dazzling Trick', .64],
  'Deadman Danny': ['Chimera Mk1', .64],
  Dynamo: ['Quantum Entanglement', .75],
  Haze: ['Smoke Bomb', .57],
  Holliday: ['Bounce Pad', .63],
  Infernus: ['Flame Dash', .82],
  Ivy: ['Air Drop', .63],
  Kelvin: ['Ice Path', .68],
  Lash: ['Grapple', .77],
  Mina: ['Sanguine Retreat', .90],
  Mirage: ['Dust Devil', .67],
  'Mo & Krill': ['Burrow', .65],
  Pocket: ['Flying Cloak', .84],
  Rem: ['Tag Along', .56],
  Shiv: ['Slice and Dice', .61],
  Silver: ['Boot Kick / Mauling Leap', .66],
  Sinclair: ['Spectral Assistant', .66],
  Solomon: ['Kingside Knight', .67],
  'The Doorman': ['Doorway', .69],
  Violet: ['Flow State', .63],
  Viscous: ['Goo Ball', .77],
  Vyper: ['Slither', .69],
  Wraith: ['Project Mind', .87],
};

export function escapeAbility(actor) {
  const name = disengage[actor.hero]?.[0];
  return actor.abilityData?.find(skill => skill.movement && name?.split(' / ').includes(skill.name))?.name;
}

export function escapeRating(hero) {
  return disengage[hero]?.[1] ?? .22;
}

const pursuit = {
  Abrams: ['Shoulder Charge / Seismic Impact', .64],
  Apollo: ['Flawless Advance', .81],
  Baba: ['Granny Long Legs', .62],
  Billy: ['Rising Ram', .62],
  Calico: ['Leaping Slash', .66],
  'Deadman Danny': ['Chimera Mk1', .68],
  Drifter: ['Stalker’s Mark', .94],
  Haze: ['Smoke Bomb', .51],
  Infernus: ['Flame Dash', .81],
  Kelvin: ['Ice Path', .65],
  Lash: ['Grapple', .93],
  Mirage: ['Dust Devil', .66],
  'Mo & Krill': ['Burrow', .65],
  Pocket: ['Flying Cloak', .67],
  Shiv: ['Slice and Dice / Killing Blow', .79],
  Silver: ['Mauling Leap', .76],
  Viscous: ['Goo Ball', .71],
  Vyper: ['Slither', .63],
  Wraith: ['Project Mind', .73],
  Yamato: ['Flying Slash', .88],
};

const lockdown = {
  Bebop: ['Grapple Arm', .84],
  Dynamo: ['Singularity', .96],
  Holliday: ['Spirit Lasso', .93],
  Kelvin: ['Arctic Beam / Frozen Shelter', .74],
  'Mo & Krill': ['Combo', .96],
  Silver: ['Entangling Bola', .81],
  Warden: ['Binding Word', .70],
};

const chaseItems = {'Warp Stone': .69, 'Majestic Leap': .65};
const lockItems = {'Slowing Hex': .76, 'Knockdown': .72, 'Vortex Web': .81, 'Cursed Relic': .88};
const silenceItems = {'Silencer': .66, 'Silence Wave': .66};

function strongest(entries) {
  return entries.filter(entry => entry && entry.level > 0)
    .sort((a, b) => b.level - a.level || compareKeys(a.hero, b.hero) || compareKeys(a.ability, b.ability))[0] ?? null;
}

function source(hero, effect) {
  return effect ? {hero, ability:effect[0], level:effect[1]} : null;
}

export function cheatDeathMatchup(own, enemies, windowSeconds) {
  const kit = disengage[own.hero];
  const warpStone = own.items.includes('Warp Stone') && (!kit || kit[1] < .78);
  const escapeAbility = warpStone ? 'Warp Stone' : kit?.[0] ?? null;
  const exit = Math.min(1, (warpStone ? .78 : kit?.[1] ?? .32) * windowSeconds / 4.5);
  const chase = strongest(enemies.flatMap(({hero, items}) => [
    source(hero, pursuit[hero]), ...items.map(item => source(hero, [item, chaseItems[item] ?? 0])),
  ]));
  const lock = strongest(enemies.flatMap(({hero, items}) => {
    const control = profiles[hero][3].control;
    return [
      source(hero, lockdown[hero] ?? (control && [control[1], control[0] * .18])),
      ...items.map(item => source(hero, [item, lockItems[item] ?? (escapeAbility && !warpStone ? silenceItems[item] : 0) ?? 0])),
    ];
  }));
  const danger = enemies.map(({hero, deathFocus = 0}) => {
    const tags = profiles[hero][3];
    const burst = Math.max(tags.bulletBurst?.[0] ?? 0, tags.spiritBurst?.[0] ?? 0, (tags.gun?.[0] ?? 0) * .61,
      (tags.spirit?.[0] ?? 0) * .6, (tags.melee?.[0] ?? 0) * .7);
    const base = .36 + .15 * Math.min(4, burst);
    return {hero, level:base + (1 - base) * deathFocus};
  }).sort((a, b) => b.level - a.level || compareKeys(a.hero, b.hero));
  const [pressure, second] = danger;
  const exposure = {close:1, mid:.94, long:.83}[own.distance];
  const focus = pressure ? exposure * (pressure.level + .4 * (second?.level ?? 0) * (1 - pressure.level)) : 0;
  const escape = exit * (1 - .43 * (chase?.level ?? 0)) * (1 - .53 * (lock?.level ?? 0));
  // The safety net is contingent on taking lethal damage. Use a conservative
  // ceiling so the fallback does not outrank prevention by default.
  const score = 30 * focus * escape;
  return {score, windowSeconds, escapeAbility, exit, escape, focus, pursuit:chase, lockdown:lock, pressure:pressure ?? null};
}
