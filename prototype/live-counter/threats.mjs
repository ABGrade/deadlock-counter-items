import { profiles, spiritFromGun } from '../../profiles.mjs';
import { inferRole } from './buyer.mjs';
import { escapeRating, escapeAbility } from './matchup.mjs';
import { baseItemEffect } from './mechanics.mjs';

// Offline stress cases, not a combat simulator or a fitted win-probability model.
// Historical purchase marginals cannot establish which items coexist in a build.
// Only the items in one observed slot are treated as joint build evidence here.
const CHANNELS = ['bullet', 'spirit', 'melee'];
const RECAP_CHANNELS = [...CHANNELS, 'weapon'];
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const number = (v, fallback = 0) => {
  const n = typeof v === 'number' ? v : Number.parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : fallback;
};
const round = (n, places = 4) => Number(n.toFixed(places));
const emptyRecap = () => ({bullet:0, spirit:0, melee:0, weapon:0});
const prop = (entry, key, fallback = 0) => number(entry?.properties?.[key]?.value ?? entry?.properties?.[key], fallback);
const sumProps = (entry, keys) => keys.reduce((s, k) => s + prop(entry, k), 0);
const normalized = value => {
  const clean = Object.fromEntries(CHANNELS.map(k => [k, Math.max(0, number(value[k]))]));
  const total = CHANNELS.reduce((s, k) => s + clean[k], 0) || 1;
  return Object.fromEntries(CHANNELS.map(k => [k, clean[k] / total]));
};
const styleChannels = {
  gun: { bullet: .84, spirit: .12, melee: .04 },
  bullet: { bullet: .84, spirit: .12, melee: .04 },
  spirit: { bullet: .15, spirit: .81, melee: .04 },
  melee: { bullet: .14, spirit: .17, melee: .69 },
  'gun-spirit': { bullet: .47, spirit: .50, melee: .03 },
  'bullet-spirit': { bullet: .47, spirit: .50, melee: .03 },
  'gun-melee': { bullet: .49, spirit: .08, melee: .43 },
  'bullet-melee': { bullet: .49, spirit: .08, melee: .43 },
  'spirit-melee': { bullet: .10, spirit: .47, melee: .43 },
};
const distanceMeters = value => {
  if (Number.isFinite(Number(value)) && value !== '') return clamp(Number(value), 1, 70);
  return ({ close: 5, mid: 16, long: 30 })[value] ?? 16;
};
const phaseAt = minute => minute < 10 ? 'early' : minute < 20 ? 'mid' : 'late';
const styleOf = distribution => {
  const ranked = CHANNELS.slice().sort((a, b) => distribution[b] - distribution[a]);
  const names = { bullet: 'gun', spirit: 'spirit', melee: 'melee' };
  if (distribution[ranked[1]] >= .24) {
    return CHANNELS.filter(k => ranked.slice(0, 2).includes(k)).map(k => names[k]).join('-');
  }
  return names[ranked[0]];
};

function indexCatalogue(catalog) {
  const itemList = Array.isArray(catalog?.items) ? catalog.items : Object.values(catalog?.items ?? {});
  const heroList = Array.isArray(catalog?.heroes) ? catalog.heroes : Object.values(catalog?.heroes ?? {});
  const items = new Map(), heroes = new Map();
  for (const item of itemList) for (const k of [item.name, item.key, item.id]) if (k != null) items.set(String(k).toLowerCase(), item);
  for (const hero of heroList) for (const k of [hero.name, hero.key, hero.id]) if (k != null) heroes.set(String(k).toLowerCase(), hero);
  return { items, heroes, tiers:catalog?.metadata?.investment };
}

export function offensiveStats(item) {
  // These bonuses are conditional on current health during the fight.
  const conditional = prop(item,'LifeThreshold') > 0;
  const meleeModifiers = ['BonusMeleeDamagePercent', 'MeleeDamagePercent']
    .filter(key => item?.properties?.[key]?.tooltip_section !== 'active');
  return {
    weaponDamage: conditional ? 0 : Math.max(0, sumProps(item, ['BaseAttackDamagePercent', 'WeaponPower', 'BonusWeaponDamagePercent'])),
    fireRate: conditional ? 0 : Math.max(0, sumProps(item, ['BonusFireRate', 'FireRateBonus'])),
    spiritPower: conditional ? 0 : Math.max(0, sumProps(item, ['TechPower', 'SpiritPower', 'SpiritPowerInnate'])),
    meleeDamage: Math.max(0, sumProps(item, meleeModifiers)),
  };
}

// Each category grants its highest reached threshold, not the sum of tiers.
export function investmentBonuses(items, tiers) {
  const sums = {weapon:0,vitality:0,spirit:0};
  for (const item of items) if (item.category in sums) sums[item.category] += number(item.cost);
  const bonus = {weapon:0,vitality:0,spirit:0};
  for (const category of Object.keys(bonus)) {
    for (const [threshold,value] of tiers?.[category] ?? []) {
      if (sums[category] < threshold) break;
      bonus[category] = value;
    }
  }
  return bonus;
}

function inventoryEvidence(inputItems, index) {
  const items = [], missingItems = [], seen = new Set();
  for (const value of inputItems ?? []) {
    const name = typeof value === 'object' ? value.name ?? value.id ?? value.key : value;
    const found = index.items.get(String(name).toLowerCase());
    if (!found) { missingItems.push(String(name)); continue; }
    if (seen.has(found.id ?? found.name)) continue;
    seen.add(found.id ?? found.name);
    items.push(found);
  }
  const investment = investmentBonuses(items,index.tiers);
  const stats = { weaponDamage: investment.weapon, fireRate: 0, spiritPower: 0,
    weaponInvestment:investment.weapon, vitalityInvestment:investment.vitality, spiritInvestment:investment.spirit, meleeDamage: 0, bonusHealth: 0, bulletLifesteal: 0, spiritLifesteal: 0, healing: 0, cooldown: 0, clipBonus:0 };
  const damageTaken = {bullet:1, spirit:1, melee:1};
  const score = { bullet: 0, spirit: 0, melee: 0 };
  const evidence = [];
  for (const item of items) {
    const passive = baseItemEffect(item).passive;
    for (const channel of CHANNELS) damageTaken[channel] *= 1 - (passive.resistances[channel] ?? 0);
    const {weaponDamage: weapon, fireRate: fire, spiritPower: spirit, meleeDamage: melee} = offensiveStats(item);
    const bulletLife = Math.max(0, sumProps(item, ['BulletLifestealPercent']));
    const spiritLife = Math.max(0, sumProps(item, ['TechLifestealPercent', 'SpiritLifestealPercent']));
    const cd = Math.abs(sumProps(item, ['CooldownReduction', 'TechCooldown', 'CooldownReductionPercent']));
    const name = item.name ?? '';
    // Property names are preferable to the shop category: Spirit Snatch is a
    // melee proc in the Spirit category; armor is not offensive Spirit evidence.
    const meleeProc = /Melee|Lifestrike|Spirit Snatch|Spirit Strike|Crushing Fists/i.test(name);
    const bulletProc = /Ricochet|Tesla Bullets|Lucky Shot|Siphon Bullets|Explosive Bullets|Headhunter|Headshot Booster|Escalating Resilience/i.test(name);
    const spiritProc = /Mystic Burst|Improved Burst|Mystic Reverb|Escalating Exposure|Surge of Power|Spiritual Overflow|Spirit Burn|Boundless Spirit/i.test(name);
    const itemScore = {
      bullet: weapon / 34 + fire / 27 + (bulletProc ? .72 : 0) + (bulletLife ? .12 : 0),
      spirit: spirit / 24 + (spiritProc ? .8 : 0) + (spiritLife ? .12 : 0) + Math.min(.28, cd / 80),
      melee: melee / 18 + (meleeProc ? .65 : 0),
    };
    stats.weaponDamage += weapon;
    stats.fireRate += fire;
    stats.clipBonus += prop(item, 'BonusClipSizePercent');
    stats.spiritPower += spirit;
    stats.meleeDamage += melee;
    stats.bonusHealth += passive.health;
    stats.bulletLifesteal += bulletLife;
    stats.spiritLifesteal += spiritLife;
    stats.cooldown += cd;
    if (item.key === 'upgrade_aprounds') stats.armorPierceChance = clamp(prop(item, 'ProcChance') / 100, 0, 1);
    stats.healing += Math.max(0, sumProps(item, ['HealthRegen', 'BonusHealthRegen', 'OutOfCombatHealthRegen'])) * .25;
    for (const channel of CHANNELS) score[channel] += itemScore[channel];
    evidence.push({ item: name, cost: number(item.cost), offense: Object.fromEntries(CHANNELS.map(k => [k, round(itemScore[k])])), reason: meleeProc ? 'melee-stat-or-proc' : bulletProc ? 'weapon-proc' : spiritProc ? 'spirit-proc' : 'catalogue-properties' });
  }
  return {items:items.map(i => i.name), inventoryCost:items.reduce((s, i) => s + number(i.cost), 0),
    activeItems:items.filter(i => Object.values(i.properties ?? {}).some(p => p?.tooltip_section === 'active')).map(i => i.name),
    stats, score, evidence, missingItems, damageTaken};
}

function deathEvidence(deaths) {
  const sources = new Map();
  const totals = emptyRecap();
  const unmatched = emptyRecap();
  for (const death of deaths) {
    const freshness = 2 ** (-death.ageSeconds / 360) * (death.partial ? .55 : 1);
    const attributed = death.sources.reduce((sum, entry) => sum + entry.total, 0);
    const anonymous = Math.max(0, death.total - attributed);
    const untyped = anonymous + death.sources.reduce((sum, entry) => sum + entry.total - entry.typed, 0);
    for (const channel of RECAP_CHANNELS) {
      const share = freshness * death.residual[channel] / death.total;
      unmatched[channel] += untyped ? share * anonymous / untyped : 0;
      totals[channel] += share;
    }
    for (const entry of death.sources) {
      // Each death has at most one vote across all attackers. Large overkill
      // and additional heroes in one recap cannot act as several deaths.
      const evidence = sources.get(entry.source) ?? {damage:emptyRecap(), indirect:emptyRecap(), focus:0, episodes:0, latest:Infinity};
      evidence.latest = Math.min(evidence.latest, death.ageSeconds);
      evidence.focus += freshness * entry.total / death.total;
      evidence.episodes += 1;
      for (const channel of RECAP_CHANNELS) {
        const share = freshness * entry.damage[channel] / death.total;
        evidence.damage[channel] += share;
        // The HUD may show two separate totals (per attacker and per type).
        // Treat their overlap as weak evidence only for participating attackers.
        if (untyped) evidence.indirect[channel] += freshness * death.residual[channel] / death.total *
          (entry.total - entry.typed) / untyped;
        totals[channel] += share;
      }
      sources.set(entry.source, evidence);
    }
  }
  const typed = RECAP_CHANNELS.reduce((sum, channel) => sum + totals[channel], 0);
  return {
    sources, unmatched, summary:{
      count:deaths.length,
      recentCount:deaths.filter(death => death.ageSeconds <= 180).length,
      typedCount:deaths.filter(death => death.residualTyped || death.sources.some(entry => entry.typed > 0)).length,
      channels:typed ? Object.fromEntries(RECAP_CHANNELS.map(channel => [channel, round(totals[channel] / typed)])) : null,
    },
  };
}

function blendRecap(distribution, damage, cap, priorWeight) {
  if (!damage) return {distribution, weight:0};
  const mass = RECAP_CHANNELS.reduce((sum, channel) => sum + damage[channel], 0);
  if (!mass) return {distribution, weight:0};
  const weaponShare = distribution.bullet / Math.max(.001, distribution.bullet + distribution.melee);
  const mix = normalized({
    bullet:damage.bullet + damage.weapon * weaponShare, spirit:damage.spirit,
    melee:damage.melee + damage.weapon * (1 - weaponShare),
  });
  const weight = Math.min(cap, mass / (mass + priorWeight));
  return {weight, distribution:normalized(Object.fromEntries(CHANNELS.map(channel => [
    channel, distribution[channel] * (1 - weight) + mix[channel] * weight,
  ])))};
}

/** @param {{isOwn?: boolean, recent?: Array<{source:string, damage:Record<string,number>, ageSeconds:number}>,
 * calibration?: {observationHalfLife?:number, priorStrength?:number}, history?: ReturnType<typeof deathEvidence>,
 * baseHero?: {baseStats?: {max_health?:number}, perBoon?: {MODIFIER_VALUE_BASE_HEALTH_FROM_LEVEL?:number}}}} [options] */
function inferSlot(input, index, minute, own, slot, source, options = {}) {
  const {isOwn = false, recent = [], calibration = {}, history, baseHero} = options;
  const heroData = index.heroes.get(String(input.hero ?? '').toLowerCase());
  const hero = heroData?.name ?? input.hero ?? 'Unknown';
  const profile = profiles[hero] ?? ['mid', 'gun-spirit', '', {}];
  const tags = profile[3];
  const phase = phaseAt(minute);
  const inventory = ['complete', 'partial', 'unknown'].includes(input.inventory) ? input.inventory : isOwn ? 'complete' : (input.items?.length ? 'partial' : 'unknown');
  const ageSeconds = Math.max(0, number(input.ageSeconds));
  const inv = inventoryEvidence(input.items, index);
  const role = inferRole(hero, phase, inventory === 'unknown' || ageSeconds > 240 ? [] : inv.items, input.role);
  let prior = { ...(styleChannels[profile[1]] ?? styleChannels['gun-spirit']) };
  // Kit damage remains present even in an observed one-channel shopping plan.
  if (spiritFromGun[hero]) prior = normalized({ ...prior, spirit: prior.spirit + .14 });
  if (role === 'frontline' && profile[0] === 'close') prior.melee += .035;
  prior = normalized(prior);
  const offense = CHANNELS.reduce((s, k) => s + inv.score[k], 0);
  const freshness = Math.exp(-ageSeconds / 240);
  const dataConfidence = (inventory === 'complete' ? .98 : inventory === 'partial' ? clamp(.36 + inv.items.length * .055, .36, .80) : 0) * freshness;
  const inventoryBlend = dataConfidence * clamp(offense / 2, 0, 1);
  const observed = normalized(Object.fromEntries(CHANNELS.map(k => [k, inv.score[k] + prior[k] * .6])));
  let distribution = normalized(Object.fromEntries(CHANNELS.map(k => [k, prior[k] * (1 - inventoryBlend) + observed[k] * inventoryBlend])));
  const requestedStyle = input.style && input.style !== 'auto' ? styleChannels[input.style] : null;
  const committed = inv.evidence.filter(row => CHANNELS.some(channel => row.offense[channel] >= .30)).length;
  const buildStyle = requestedStyle ? styleOf(requestedStyle) :
    committed >= 2 && offense >= 1.2 && dataConfidence >= .35 ? styleOf(normalized(inv.score)) : null;
  if (requestedStyle) distribution = normalized(Object.fromEntries(CHANNELS.map(k => [k, distribution[k] * .15 + requestedStyle[k] * .85])));
  if (spiritFromGun[hero]) {
    // Gun is delivery, not damage type. More firing also procs innate Spirit.
    const floor = hero === 'Infernus' ? .26 : hero === 'Vindicta' ? .19 : .16;
    if (distribution.spirit < floor) distribution = normalized({ ...distribution, spirit: floor * (1 - distribution.spirit) / (1 - floor) });
  }
  const recentDamage = {bullet: 0, spirit: 0, melee: 0};
  let effectiveContacts = 0, freshest = Infinity;
  for (const row of recent.filter(row => row.source === source)) {
    const sum = CHANNELS.reduce((total, channel) => total + row.damage[channel], 0);
    if (!sum) continue;
    const weight = 2 ** (-row.ageSeconds / (calibration.observationHalfLife ?? 180));
    for (const channel of CHANNELS) recentDamage[channel] += weight * row.damage[channel] / sum;
    freshest = Math.min(freshest, row.ageSeconds);
    effectiveContacts += weight;
  }
  const observationWeight = effectiveContacts ? effectiveContacts / (effectiveContacts + (calibration.priorStrength ?? 3)) : 0;
  const expectedCost = 800 + minute * (520 + 170 * clamp((minute - 5) / 10, 0, 1));
  const souls = input.souls != null && Number.isFinite(Number(input.souls)) ? Math.max(0, Number(input.souls)) : null;
  // Souls may include unspent currency: never fabricate purchases from it.
  const economyProxy = souls ?? expectedCost;
  const unseenBudget = inventory === 'complete' ? 0 : Math.max(0, economyProxy - inv.inventoryCost);
  const imputedCost = unseenBudget * (1 - dataConfidence);
  const effectiveCost = inv.inventoryCost + imputedCost;
  const stats = { ...inv.stats };
  const imputedPower = Math.sqrt(imputedCost / 1600);
  stats.weaponDamage += imputedPower * 13 * distribution.bullet;
  stats.fireRate += imputedPower * 8 * distribution.bullet;
  stats.spiritPower += imputedPower * 15 * distribution.spirit;
  stats.meleeDamage += imputedPower * 14 * distribution.melee;
  stats.fireRate = clamp(stats.fireRate, 0, 200);
  const tank = number(tags.tank?.[0]) / 4;
  const boonLevel = Math.min(26, Math.floor(minute / 1.6));
  const kitHealth = number(baseHero?.baseStats?.max_health);
  const expectedBase = kitHealth > 0 ? kitHealth + boonLevel * number(baseHero?.perBoon?.MODIFIER_VALUE_BASE_HEALTH_FROM_LEVEL, 30) :
    650 + minute * 31 + tank * 200;
  const estimatedHealth = expectedBase * (1 + inv.stats.vitalityInvestment / 100) + inv.stats.bonusHealth + Math.sqrt(imputedCost / 1000) * 27;
  const maxHealth = Math.max(1, number(input.maxHealth, estimatedHealth));
  const health = clamp(number(input.health, maxHealth), 0, maxHealth);
  const power = clamp(.55 + Math.sqrt(effectiveCost / 13000) * .66, .55, 2.6);
  const sameLane = input.lane != null && own?.lane != null ? String(input.lane) === String(own.lane) : null;
  const laneWeight = phase === 'early' ? sameLane === true ? 1.45 : sameLane === false ? .45 : 1 : 1;
  const focus = input.focus === true ? 1.35 : clamp(number(input.focus, 1), .25, 2);
  const roleWeight = ({ carry: phase === 'early' ? .90 : 1.16, pick: 1.12, initiate: 1.10, frontline: 1.04, zone: 1.02, support: .82, farm: .82 })[role] ?? 1;
  const burstWeight = 1 + Math.max(number(tags.bulletBurst?.[0]), number(tags.spiritBurst?.[0])) * .035;
  const dps = {
    bullet: (34 + minute * .9) * (1 + stats.weaponDamage / 100) * (1 + stats.fireRate / 100),
    spirit: (25 + minute * .6 + (stats.spiritPower + stats.spiritInvestment) * 1.25),
    melee: (41 + minute * .9) * (1 + stats.meleeDamage / 100),
  };
  const observedDamage = CHANNELS.reduce((s, k) => s + dps[k] * distribution[k], 0);
  // Recaps describe fractions of damage, not fractions of time spent firing.
  // Blend after item scaling and preserve total pressure when only the mix changes.
  if (!isOwn) {
    distribution = normalized(Object.fromEntries(CHANNELS.map(k=>[k,dps[k]*distribution[k]])));
  }
  if (observationWeight) {
    const contactMix = normalized(recentDamage);
    distribution = normalized(Object.fromEntries(CHANNELS.map(channel => [channel,
      distribution[channel] * (1 - observationWeight) + contactMix[channel] * observationWeight])));
  }
  const deaths = history?.sources.get(source);
  const indirect = deaths ? Object.fromEntries(RECAP_CHANNELS.map(channel =>
    [channel, history.unmatched[channel] + deaths.indirect[channel]])) : history?.unmatched;
  const globalRecap = blendRecap(distribution, indirect, .40, 5);
  const actorRecap = blendRecap(globalRecap.distribution, deaths?.damage, .55, 3);
  distribution = actorRecap.distribution;
  const deathChannelWeight = 1 - (1 - globalRecap.weight) * (1 - actorRecap.weight);
  const deathFocus = deaths ? Math.min(.65, deaths.focus / (deaths.focus + 3)) : 0;
  const bulletPressure = isOwn ? dps.bullet : observedDamage;
  const spiritPressure = isOwn ? dps.spirit : observedDamage;
  const offensiveWeight = clamp(.7 + observedDamage / (48 + minute * 1.2) * .3, .8, 1.6);
  const pressure = power * roleWeight * laneWeight * focus * burstWeight * offensiveWeight *
    (1 + observationWeight * .5) * (1 + deathFocus);
  const healingTag = number(tags.healing?.[0]);
  // Venator's profile describes typical item sustain, not an innate team heal.
  const innateHealing = hero === 'Venator' ? 0 : healingTag / 4 * (9 + minute * .4);
  const healing = innateHealing + inv.stats.healing + stats.bulletLifesteal / 100 * bulletPressure * distribution.bullet + stats.spiritLifesteal / 100 * spiritPressure * distribution.spirit;
  return {
    slot, source, hero, role, lane: input.lane ?? null, phase, inventory, ageSeconds,
    confidence: round(dataConfidence), style: styleOf(distribution), buildStyle, distribution,
    activeItems:inv.activeItems, latestDeathAgeSeconds:deaths?.latest ?? null,
    prior, power: round(power), pressure: round(pressure), threatValue: round(pressure),
    distance: input.distance != null ? distanceMeters(input.distance) : distribution.melee >= .34 ? Math.min(7, distanceMeters(profile[0])) : distanceMeters(profile[0]), sameLane,
    health: round(health), maxHealth: round(maxHealth), souls,
    resistances:Object.fromEntries(CHANNELS.map(channel => [channel,
      input.resistances?.[channel] ?? clamp(1 - inv.damageTaken[channel], -.95, .95)])),
    observedContacts: round(effectiveContacts), observationWeight: round(observationWeight),
    latestContactAgeSeconds: Number.isFinite(freshest) ? freshest : null,
    deaths:deaths?.episodes ?? 0, deathChannelWeight:round(deathChannelWeight), deathFocus:round(deathFocus),
    items: inv.items, inventoryCost: inv.inventoryCost, imputedCost: round(imputedCost), stats,
    dps, observedDamage, healing: round(healing), control: number(tags.control?.[0]),
    cleanse: number(tags.cleanse?.[0]), tags, evidence: inv.evidence,
    jointEvidence: { method: 'visible-slot-cooccurrence-only', channels: CHANNELS.filter(k => inv.score[k] >= .45), items: inv.evidence.filter(i => CHANNELS.some(k => i.offense[k] >= .3)).map(i => i.item), fittedJointProbability: null },
    missingItems: inv.missingItems, abilityData: heroData?.abilities ?? [],
    synthetic: true, estimatedFields: ['distribution', 'dps', 'pressure', 'healing', ...(input.maxHealth == null ? ['maxHealth'] : []), ...(imputedCost ? ['unseen-progression'] : [])],
  };
}

export function buildThreats(snapshot = {}, catalog = {}, baseHeroes = {}) {
  const minute = clamp(number(snapshot.minute, 15), 0, 90);
  const index = indexCatalogue(catalog);
  const own = inferSlot({...snapshot.own, style: snapshot.own?.styleOverride}, index, minute, snapshot.own, 'own', 'own', {isOwn:true});
  const history = deathEvidence(snapshot.deaths ?? []);
  const seenSlots = new Set();
  const enemies = (snapshot.enemies ?? []).map((enemy, i) => {
    const requested = String(enemy.slot ?? i + 1);
    let slot = requested;
    if (seenSlots.has(slot)) slot = `${requested}:${i + 1}`;
    seenSlots.add(slot);
    const source = `enemy:${slot}`;
    return inferSlot(enemy, index, minute, snapshot.own, slot, source, {
      recent:snapshot.observations, calibration:snapshot.calibration, history, baseHero:baseHeroes[enemy.hero],
    });
  });
  // Compare only fresh, fully resolved inventories. A partial read is a
  // lower bound, and an empty slot list may simply mean an unopened HUD.
  const comparable = enemies.filter(e => e.inventory === 'complete' && e.ageSeconds <= 60 &&
    e.inventoryCost > 0 && !e.missingItems.length);
  const costs = comparable.map(e => e.inventoryCost).sort((a,b) => a-b);
  const mid = Math.floor(costs.length / 2);
  const median = costs.length >= 3 ? (costs[mid] + costs[Math.floor((costs.length - 1) / 2)]) / 2 : null;
  for (const enemy of enemies) {
    enemy.economyRatio = median && comparable.includes(enemy) ? round(enemy.inventoryCost / median) : null;
    if (enemy.economyRatio != null) {
      // Absolute item stats already contribute to power. Bound the extra
      // targeting weight from the relative lead to avoid counting it twice.
      enemy.pressure = enemy.threatValue = round(enemy.pressure * clamp(1 + .18 * (enemy.economyRatio - 1), .92, 1.12));
    }
  }
  const totalPressure = enemies.reduce((s, e) => s + e.pressure, 0);
  const distribution = normalized(Object.fromEntries(CHANNELS.map(k => [k, enemies.reduce((s, e) => s + e.distribution[k] * e.pressure, 0)])));
  const largestThreats = enemies.slice().sort((a, b) => b.pressure - a.pressure).map(e => ({ slot: e.slot, source: e.source, hero: e.hero, pressure: e.pressure, share: totalPressure ? e.pressure / totalPressure : 0 }));
  return {
    synthetic: true, method: 'kit-and-visible-inventory-heuristic', minute, own, enemies, deathHistory:history.summary,
    team: { distribution, pressure: round(totalPressure), healing: round(enemies.reduce((s, e) => s + e.healing, 0)), largestThreats },
    assumptions: [
      'Synthetic fight cases, not observed damage, calibrated probabilities or predicted win rate.',
      'Joint evidence is the co-occurring visible inventory in one slot. Historical purchase marginals are not joint builds.',
      'Incomplete and old inventories blend toward a phase/role/kit prior; unobserved inventory and health growth are estimates.',
      'Recent personal damage summaries adjust channel mix and the relative chance of contact. They do not reconstruct hits or double-apply known ally coverage.',
      'A death recap gently adjusts enemy focus and the typed damage mix. Unclassified damage influences focus only.',
      'A delivery method (gun or melee) is distinct from the resulting damage channel (including innate Spirit procs).',
      'Ability base values and timing use catalogue properties; unavailable upgrades, boon levels, aim, and hit counts are scenario assumptions.',
    ],
  };
}

function hash(value) {
  let h = 2166136261;
  for (const c of value) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6D2B79F5;
    let t = Math.imul(state ^ state >>> 15, state | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
const ability = (actor, name) => actor.abilityData.find(a => a.name === name);
const value = (actor, name, key, fallback) => prop(ability(actor, name), key, fallback);

// Verified in local raw-items.json, catalogue client 6860. The compact catalogue
// discards scale_function, so preserve only these audited numeric coefficients.
// They are not inferred from historical item purchase rates. Unknown ability
// upgrades/boons remain deliberately unmodelled, and scenarios stay synthetic.
const AUDITED_SCALING = {
  'Bebop:Sticky Bomb:Damage': 1.5,
  'Lady Geist:Essence Bomb:Damage': 1.3,
  'Infernus:Afterburn:DPS': .66,
  'Infernus:Napalm:Damage': .6,
  'Infernus:Concussive Combustion:Damage': .974938,
  'Vindicta:Flight:MagicDamagePerBullet': .18,
  'Vindicta:Assassinate:Damage': .93,
  'Vindicta:Assassinate:LowHealthEnemyDamageBonus': 2.3,
  'Rem:Pillow Toss:Damage': 1.6,
  'Rem:Naptime:AwakeDamage': 1.6,
  'Paradox:Paradoxical Swap:SwapDamage': 1.1,
  'Seven:Power Surge:DamagePerChain': .14,
  'Seven:Storm Cloud:LightningStrikeDamage': .5,
  'Deadman Danny:Chimera Mk1:ExplosionDamage': 1.5,
  'Holliday:Crackshot:Damage': 1.116,
  'Wraith:Full Auto:MagicDamagePerBullet': .045,
};
function spiritCoefficient(actor, name, key) {
  const entry = ability(actor, name)?.properties?.[key];
  return number(entry?.scale_function?.stat_scale, AUDITED_SCALING[`${actor.hero}:${name}:${key}`] ?? 0);
}
function scaled(actor, name, key, fallback) {
  // Apply known shop bonuses to the cast formula. The synthetic pressure
  // estimate has its own calibration and is not an individual cast.
  const power = actor.stats.spiritPower + actor.stats.spiritInvestment;
  return value(actor, name, key, fallback) + spiritCoefficient(actor, name, key) * power;
}

// Representative connected casts. Periodic damage uses seconds on the same
// target, rather than counting a full channel against every opponent.
/** @type {Record<string, Array<[number,string,string,number]>>} */
const spiritCasts = {
  Mina: [[.45,'Rake','Damage',1], [2.4,'Love Bites','BonusDamage',1]],
  Seven: [[.6,'Lightning Ball','DPS',1.6], [3.8,'Static Charge','Damage',1],
    [1.8,'Storm Cloud','DPS',.6], [2.4,'Storm Cloud','DPS',.6], [3,'Storm Cloud','DPS',.6],
    [3.6,'Storm Cloud','DPS',.6], [4.2,'Storm Cloud','DPS',.6], [4.8,'Storm Cloud','DPS',.6]],
  Pocket: [[.45,'Barrage','DamagePerProjectile',2], [1.35,'Flying Cloak','Damage',1], [2.2,"Enchanter's Satchel",'Damage',1]],
  Solomon: [[.7,'Setup Bishop','ImpactDamage',1], [1.7,'Rook Battery','Damage',1], [2.7,'Develop Queen','Damage',1]],
  Calico: [[.5,'Gloom Bombs','Damage',2], [2.2,'Return to Shadows','Damage',1]],
  'Lady Geist': [[.45,'Essence Bomb','Damage',1], [2,'Malice','HealthToDamage',1]],
  Yamato: [[.8,'Power Slash','FullChargeDamage',1], [1.9,'Crimson Slash','Damage',1]],
  Wraith: [[.85,'Card Trick','Damage',1], [2.3,'Telekinesis','Damage',1]],
};

function ownSpiritCasts(events, actor, target, type, start, rng) {
  const sequence = spiritCasts[actor.hero];
  if (!sequence || actor.distribution.spirit < .20) return;
  for (const [offset, name, key, units] of sequence) {
    if (type === 'poke' && offset > 1 || name === 'Storm Cloud' && type !== 'sustained') continue;
    if (name === 'Love Bites' && actor.distribution.bullet < .22) continue;
    const landed = units * (.68 + rng() * .28);
    const damage = scaled(actor, name, key, 0) * landed;
    if (damage > 0) events.push({time:start + offset, kind:'output', source:'own', target:'enemy',
      targetSource:target, ability:name, channel:'spirit', delivery:'spirit', damage, distance:actor.distance,
      castScaling:true, spiritScaling:spiritCoefficient(actor,name,key)*landed});
  }
}

function addAttack(events, actor, time, channel, damage, extra = {}) {
  if (damage < 0 || !Number.isFinite(damage)) return;
  events.push({time, kind:'attack', source:actor.source, hero:actor.hero, channel, damage, target:'self', distance:actor.distance,
    enemyHasMobility:!!mobilityAttacks[actor.hero] || actor.hero === 'Deadman Danny',
    delivery:channel === 'bullet' ? 'gun' : channel, cueExpectedLead:0, ...extra});
}

function dot(events, actor, name, start, seconds, dps, extra = {}) {
  const effectId = `${actor.source}:${name}:${start.toFixed(3)}`;
  const count = Math.max(1, Math.ceil(seconds / .75));
  const step = seconds / count;
  for (let tick = 0; tick < count; tick++) {
    addAttack(events, actor, start + tick * step, 'spirit', dps * step, {
      ability: name, effectId, application: tick === 0, appliedAt: start,
      debuffDuration: Math.max(.001, seconds - tick * step),
      cleanseable: true, parryable: false, cueLead: 0, cueReliability: 0,
      ...extra,
    });
  }
}

function innateGunProc(events, actor, time, damage, shotCount, extra) {
  extra = {...extra, weaponProc:true};
  if (actor.hero === 'Vindicta') {
    addAttack(events, actor, time + .001, 'spirit', shotCount * scaled(actor, 'Flight', 'MagicDamagePerBullet', 10), { ...extra, ability: 'Flight', delivery: 'gun', parryable: false, airborne: true });
  } else if (actor.hero === 'Seven') {
    addAttack(events, actor, time + .001, 'spirit', shotCount * scaled(actor, 'Power Surge', 'DamagePerChain', 10), { ...extra, ability: 'Power Surge', delivery: 'gun', parryable: false });
  } else if (actor.hero === 'Wraith') {
    addAttack(events, actor, time + .001, 'spirit', shotCount * scaled(actor, 'Full Auto', 'MagicDamagePerBullet', 2), { ...extra, ability: 'Full Auto', delivery: 'gun', parryable: false });
  } else if (actor.hero === 'Mirage' && time > 2) {
    addAttack(events, actor, time + .12, 'spirit', damage * (.20 + actor.stats.spiritPower / 300), { ...extra, ability: 'Djinn’s Mark', delivery: 'gun', cleanseable: true, effectId: `${actor.source}:mark:${Math.floor(time / 3)}`, application: true, appliedAt: time });
  }
}

const mobilityAttacks = {
  Apollo:['Flawless Advance','BaseDamage'], Calico:['Leaping Slash','ImpactDamage'],
  Drifter:["Stalker's Mark",'TeleportDamage'], Yamato:['Flying Slash','Damage'],
};

function kitSequence(events, actor, start, intensity, target, rng, own, duration) {
  const common = { target, roll: rng() };
  const movement = mobilityAttacks[actor.hero];
  if (movement) {
    const [name, property] = movement;
    const damage = scaled(actor, name, property, 0) * intensity;
    if (damage > 0) addAttack(events, actor, start + 1.4, 'spirit', damage, {
      ...common, ability:name, delivery:'ability', mobilityDependent:true, cueLead:.65, cueReliability:.62,
      spiritPowerScaling:spiritCoefficient(actor, name, property) * intensity,
    });
  }
  if (actor.hero === 'Infernus') {
    const hitRate = (3.7 * (1 + actor.stats.fireRate / 100));
    const hitsToBurn = 100 / value(actor, 'Afterburn', 'BuildUpBulletPercentPerHit', 8.1);
    const buildupSeconds = hitsToBurn / hitRate;
    const burnDuration = value(actor, 'Afterburn', 'BurnDuration', 3);
    // Distinct application episodes allow a later burn to return after cleanse.
    // An existing burn continues during disarm: only application requires gun.
    for (let burnStart = start + buildupSeconds; burnStart < duration; burnStart += Math.max(burnDuration, buildupSeconds)) {
      dot(events, actor, 'Afterburn', burnStart, Math.min(burnDuration, duration - burnStart), scaled(actor, 'Afterburn', 'DPS', 14) * intensity, { ...common, delivery: 'spirit', applicationDelivery: 'gun', requiredHits: Math.ceil(hitsToBurn), buildupSeconds, condition: 'repeated-gun-hits-build-Afterburn', cueReliability: .88 });
    }
    const lead = value(actor, 'Concussive Combustion', 'ExplodeDelay', 3.25);
    if (start + lead < duration) addAttack(events, actor, start + lead, 'spirit', scaled(actor, 'Concussive Combustion', 'Damage', 125) * intensity, { ...common, ability: 'Concussive Combustion', control: value(actor, 'Concussive Combustion', 'StunDuration', 1.25), controlType: 'stun', debuffDuration: value(actor, 'Concussive Combustion', 'StunDuration', 1.25), parryable: true, cleanseable: true, cueLead: lead, cueExpectedLead: lead, cueReliability: .94, distance: 4, burst: true });
    return;
  }
  if (actor.hero === 'Rem') {
    addAttack(events, actor, start + .5, 'spirit', scaled(actor, 'Pillow Toss', 'Damage', 75) * intensity, { ...common, ability: 'Pillow Toss', parryable: true, cueLead: .28, cueReliability: .65 });
    const lead = value(actor, 'Naptime', 'AbilityChannelTime', 1.9);
    const sleepAt = start + 1 + lead;
    const effectId = `${actor.source}:Naptime:${start.toFixed(3)}`;
    addAttack(events, actor, sleepAt, 'spirit', 0, { ...common, ability: 'Naptime', control: value(actor, 'Naptime', 'SleepDuration', 4), controlType: 'sleep', debuffDuration: value(actor, 'Naptime', 'SleepDuration', 4), parryable: true, cleanseable: true, effectId, application: true, appliedAt: sleepAt, cueLead: lead, cueExpectedLead: lead, cueReliability: .95, distance: 10, sleep: true, minSleepTime: value(actor, 'Naptime', 'MinSleepTime', .5), sleepDamageThreshold: value(actor, 'Naptime', 'SleepDamageThreshold', 100), thresholdBoonsUnknown: true });
    // Teammate damage can wake the sleeper. Resolve wake timing against the
    // joint timeline below; the four-second nominal sleep is not guaranteed CC.
    events.push({ time: sleepAt + value(actor, 'Naptime', 'SleepDuration', 4), naturalWakeAt: sleepAt + value(actor, 'Naptime', 'SleepDuration', 4), kind: 'attack', source: actor.source, hero: actor.hero, ability: 'Naptime wake', channel: 'spirit', damage: scaled(actor, 'Naptime', 'AwakeDamage', 120) * intensity, ...common, distance: 10, effectId, appliedAt: sleepAt, application: false, cleanseable: true, debuffDuration: 0, parryable: false, cueLead: 0, cueReliability: 0, conditional: 'wake-or-sleep-expiry' });
    return;
  }
  if (actor.hero === 'Vindicta') {
    addAttack(events, actor, start + .45, 'spirit', value(actor, 'Stake', 'Damage', 40) * intensity, { ...common, ability: 'Stake', control: value(actor, 'Stake', 'ChainDuration', 1.75), controlType: 'root', debuffDuration: value(actor, 'Stake', 'ChainDuration', 1.75), cleanseable: true, parryable: true, cueLead: .32, cueReliability: .60 });
    const at = start + 5;
    const damage = scaled(actor, 'Assassinate', 'Damage', 90) * intensity;
    const bonus = scaled(actor, 'Assassinate', 'LowHealthEnemyDamageBonus', 90) * intensity;
    // Evaluate the threshold against all earlier sources in a second pass.
    addAttack(events, actor, at, 'spirit', damage, { ...common, ability: 'Assassinate', burst: true, parryable: true, cueLead: .12, cueReliability: .24, lowHealthThreshold: value(actor, 'Assassinate', 'LowHealthEnemyThresholdPct', 50) / 100, conditionalBonus: bonus, condition: 'bonus-only-below-half-health', chargeDuration: value(actor, 'Assassinate', 'TimeToFullCharge', 1) });
    return;
  }
  if (actor.hero === 'Paradox') {
    const carbineAt = start + 1.1;
    // Carbine is Spirit damage whose unique scaler is Weapon Power. The raw
    // function is nonlinear/hero-specific; this packet is an explicit bounded
    // weapon-scaled approximation, never SP-scaled just because it is Spirit.
    const carbine = (65 + 1.25 * actor.stats.weaponDamage) * intensity;
    const impactId = `${actor.source}:carbine`;
    addAttack(events, actor, carbineAt, 'spirit', carbine, { ...common, impactId, ability: 'Kinetic Carbine', delivery: 'gun', control: value(actor, 'Kinetic Carbine', 'MaxSlowDuration', .4), controlType: 'unknown', cleanseable: false, parryable: true, cueLead: .10, cueReliability: .25, burst: true, scalingBasis: 'weapon-power', approximateScaling: true });
    addAttack(events, actor, carbineAt + .4, 'spirit', scaled(actor, 'Paradoxical Swap', 'SwapDamage', 150) * intensity, { ...common, requiresImpactId: impactId, ability: 'Paradoxical Swap', control: .55, controlType: 'unknown', parryable: true, cleanseable: false, cueLead: .20, cueReliability: .64, burst: true, condition: 'swap-after-carbine-hit', distance: Math.min(25, actor.distance) });
    return;
  }
  if (actor.hero === 'Holliday') {
    addAttack(events, actor, start + 1, 'bullet', scaled(actor, 'Crackshot', 'Damage', 55) * intensity,
      {...common, ability: 'Crackshot', delivery: 'gun', abilityDamage: true, scalingBasis: 'spirit-power', parryable: false});
    return;
  }
  if (actor.hero === 'Deadman Danny') {
    const lead = value(actor, 'Chimera Mk1', 'AbilityCastDelay', .7);
    const impactId = `${actor.source}:chimera-overheat`;
    const impact = {...common, impactId, ability: 'Chimera Mk1 — 100% fuel', delivery: 'ability', mobilityDependent: true,
      parryable: true, cueLead: lead, cueExpectedLead: lead, cueReliability: .74, burst: true};
    addAttack(events, actor, start + 1 + lead, 'spirit', scaled(actor, 'Chimera Mk1', 'ExplosionDamage', 70) * intensity,
      {...impact, control: value(actor, 'Chimera Mk1', 'TossDuration', .9), controlType: 'stun'});
    addAttack(events, actor, start + 1 + lead, 'bullet', value(actor, 'Chimera Mk1', 'ExplosionBulletDamage', 70) *
      (1 + actor.stats.weaponDamage / 100) * intensity, {...impact, abilityDamage: true, cueLead: undefined});
    return;
  }
  if (actor.hero === 'Bebop') {
    // Exposure changes the chance to connect, while a landed blast keeps its
    // full damage so thresholds are tested against a hit, not a time average.
    if (rng() >= intensity) return;
    const appliedAt = start + .8;
    const delay = value(actor, 'Sticky Bomb', 'FuseTime', 3.5);
    addAttack(events, actor, appliedAt, 'spirit', 0, { ...common, ability: 'Sticky Bomb application', cleanseable: true, debuffDuration: delay, application: true, appliedAt, effectId: `${actor.source}:bomb`, parryable: true, cueLead: .3, cueReliability: .7 });
    addAttack(events, actor, appliedAt + delay, 'spirit', scaled(actor, 'Sticky Bomb', 'Damage', 85), {
      ...common, ability: 'Sticky Bomb', cleanseable: true, application: false, appliedAt, effectId: `${actor.source}:bomb`,
      parryable: true, cueLead: delay, cueExpectedLead: delay, cueReliability: .97, burst: true,
      spiritPowerScaling: spiritCoefficient(actor, 'Sticky Bomb', 'Damage'),
    });
    return;
  }
  if (actor.hero === 'Lady Geist' && rng() < intensity) {
    const lead = value(actor, 'Essence Bomb', 'ArmingDuration', .8);
    addAttack(events, actor, start + .45 + lead, 'spirit', scaled(actor, 'Essence Bomb', 'Damage', 85), {
      ...common, ability: 'Essence Bomb', parryable: true, cueLead: lead, cueExpectedLead: lead, cueReliability: .8,
      burst: true, spiritPowerScaling: spiritCoefficient(actor, 'Essence Bomb', 'Damage'),
    });
  }
  if (actor.hero === 'Seven') {
    const appliedAt = start + .6;
    const delay = value(actor, 'Static Charge', 'ShockDelay', 3.5);
    addAttack(events, actor, appliedAt, 'spirit', 0, { ...common, ability: 'Static Charge application', cleanseable: true, debuffDuration: delay, application: true, appliedAt, effectId: `${actor.source}:static`, parryable: false, cueLead: 0, cueReliability: .9 });
    addAttack(events, actor, appliedAt + delay, 'spirit', value(actor, 'Static Charge', 'Damage', 35) * intensity, { ...common, ability: 'Static Charge', control: value(actor, 'Static Charge', 'StunDuration', .9), controlType: 'stun', debuffDuration: value(actor, 'Static Charge', 'StunDuration', .9), cleanseable: true, application: false, appliedAt, effectId: `${actor.source}:static`, parryable: true, cueLead: delay, cueExpectedLead: delay, cueReliability: .97 });
    const begin = start + 1.8;
    for (let tick = 0; tick < 7; tick++) addAttack(events, actor, begin + tick * .6, 'spirit',
      scaled(actor, 'Storm Cloud', 'LightningStrikeDamage', 75) * intensity,
      {...common, ability: 'Storm Cloud', delivery: 'ability', channeling: true, airborne: true,
        sequenceId: `${actor.source}:storm`, sequenceStart: begin, cueLead: 0, cueReliability: 1});
    return;
  }
  if (actor.hero === 'Haze') {
    addAttack(events, actor, start + .45, 'spirit', value(actor, 'Sleep Dagger', 'Damage', 65) * intensity, { ...common, ability: 'Sleep Dagger', control: Math.min(1.4, value(actor, 'Sleep Dagger', 'SleepDuration', 2.75)), controlType: 'sleep', debuffDuration: value(actor, 'Sleep Dagger', 'SleepDuration', 2.75), cleanseable: true, parryable: true, cueLead: .18, cueReliability: .4 });
    const begin = start + 2;
    for (let tick = 0; tick < 6; tick++) addAttack(events, actor, begin + tick * .5, 'bullet', actor.dps.bullet * .55 * intensity, {
      ...common, ability:'Bullet Dance', delivery:'gun', disarmImmune:true, abilityCast:true,
      channeling:true, sequenceId:`${actor.source}:dance`, sequenceStart:begin,
      burst:true, parryable:false, cueLead:tick ? 0 : .4, cueReliability:tick ? 0 : .9, distance:10,
    });
    return;
  }
  if (actor.hero === 'Pocket') {
    // Affliction is explicitly not dispellable. Do not infer this from the
    // profile's cleanse tag: that tag describes Barrage's separate slow.
    dot(events, actor, 'Affliction', start + 2, Math.min(8, duration - start - 2), (16 + actor.stats.spiritPower * .25) * intensity, { ...common, cleanseable: false, condition: 'initial-affliction-hit', parryable: false });
    return;
  }
  const controlName = tagsAbility(actor, 'control');
  if (actor.control >= 2) addAttack(events, actor, start + 1.2, 'spirit', (18 + actor.stats.spiritPower * .2) * intensity, { ...common, ability: controlName, control: .25 + actor.control * .22, controlType: ['Dynamo', 'Mo & Krill'].includes(actor.hero) ? 'suppression' : 'unknown', cleanseable: !['Dynamo', 'Mo & Krill'].includes(actor.hero) && actor.cleanse > 0, debuffDuration: .25 + actor.control * .22, parryable: number(actor.tags.spell?.[0] ?? actor.tags.spellParry?.[0]) >= 2, cueLead: actor.control >= 4 ? .38 : .22, cueReliability: .55, burst: true, approximateKit: true });
  if (actor.cleanse >= 2.5) dot(events, actor, tagsAbility(actor, 'cleanse'), start + 1.8, 3, (8 + actor.stats.spiritPower * .12) * intensity, common);
}

function tagsAbility(actor, tag) {
  // Named source text is retained, rather than presenting a guessed exact spell.
  return actor.tags[tag]?.[1] ?? `${actor.hero} kit (${tag})`;
}

function resolveConditionalTimeline(events, own) {
  events.sort((a, b) => a.time - b.time);
  // Rem has a minimum sleep and a cumulative damage threshold. Boon-scaled
  // threshold growth is unknown, so retain that explicit uncertainty on event.
  for (const sleep of events.filter(e => e.sleep)) {
    const wake = events.find(e => e.conditional === 'wake-or-sleep-expiry' && e.effectId === sleep.effectId);
    if (!wake) continue;
    let accumulatedDamage = 0;
    const breaker = events.find(e => {
      if (e.kind !== 'attack' || e.damage <= 0 || e.target !== sleep.target || e.time <= sleep.time || e.time >= wake.time || e.effectId === sleep.effectId) return false;
      accumulatedDamage += e.damage;
      return e.time >= sleep.time + sleep.minSleepTime && accumulatedDamage >= sleep.sleepDamageThreshold;
    });
    if (breaker) {
      sleep.control = breaker.time - sleep.time;
      sleep.debuffDuration = sleep.control;
      sleep.condition = 'cumulative-damage-threshold-wakes-after-minimum-sleep';
      wake.time = breaker.time + .001;
    }
  }
  events.sort((a, b) => a.time - b.time);
  let remainingHealth = own.health;
  for (const event of events) {
    if (event.kind === 'heal' && event.target === 'self') remainingHealth = Math.min(own.maxHealth, remainingHealth + event.amount);
    if (event.kind !== 'attack' || event.target !== 'self') continue;
    if (event.conditionalBonus != null) {
      event.baseDamage = event.damage;
      event.conditionMet = remainingHealth / own.maxHealth <= event.lowHealthThreshold;
      if (event.conditionMet) event.damage += event.conditionalBonus;
    }
    remainingHealth = Math.max(0, remainingHealth - event.damage);
  }
  return events;
}

export function generateScenarios(snapshot = {}, threats) {
  return Array.from(generateScenariosIncrementally(snapshot, threats));
}

export function* generateScenariosIncrementally(snapshot = {}, threats) {
  if (!threats?.own || !Array.isArray(threats.enemies)) throw new TypeError('generateScenarios requires the result of buildThreats(snapshot, catalog)');
  if (!threats.enemies.length) return;
  const count = clamp(Math.floor(number(snapshot.scenarioCount, 24)), 1, 128);
  // Purchases, assumed styles, weights and health must not reshuffle the dice
  // when comparing two observations of the same picks.
  // HUD position is not evidence. Keep public slot order, canonicalize only
  // the simulation and use hero names for random streams in multi-hero fights.
  const roster = threats.enemies.slice().sort((a,b) => a.hero < b.hero ? -1 : a.hero > b.hero ? 1 : 0);
  const multi = roster.length > 1;
  const seed = hash(JSON.stringify({ own: threats.own.hero, enemies: roster.map(e => multi ? e.hero : [e.slot,e.hero]), seed: snapshot.seed ?? 0 }));
  const types = ['poke', 'engage', 'sustained', 'split-pressure'];
  const chosenFocus = roster.find(enemy => enemy.slot === String(snapshot.focusSlot));
  const targets = chosenFocus ? [chosenFocus] : roster;
  const visits = targets.map((_,j) => Math.floor((count + targets.length - 1 - j) / targets.length));
  const meanPressure = targets.reduce((sum,e)=>sum+e.pressure,0) / targets.length || 1;
  const contactRules = new Set(['Toxic Bullets','Inhibitor','Silencer','Escalating Resilience','Spirit Snatch']);
  const usesContacts = item => contactRules.has(item.counterRule ?? item.name);
  const projectsContacts = !snapshot.candidates || snapshot.candidates.some(usesContacts) ||
    snapshot.own?.itemEntries?.some(usesContacts);
  for (let i = 0; i < count; i++) {
    const scenarioSeed = (seed + i * 15485863) >>> 0;
    const rng = random(scenarioSeed);
    const position = i % targets.length;
    const pass = Math.floor(i / targets.length);
    // Each pair of visits includes one duel and one multi-attacker fight.
    const type = types[(pass + 2 * (position % 2)) % types.length];
    const targetHero = targets[position];
    const weight = (.2 + .8 * targetHero.pressure / meanPressure) / visits[position];
    const duration = type === 'poke' ? 7 : type === 'sustained' ? 15 : 11;
    const teamStart = .5 + rng() * .7;
    const events = [];
    const own = threats.own;
    const focus = targetHero.source;
    const selfLimit = ({ poke: 1, engage: 3, sustained: 2, 'split-pressure': 1 })[type];
    const others = roster.filter(enemy => enemy.source !== focus);
    const selfAttackers = new Set([focus]);

    for (let offset = 0; selfAttackers.size < selfLimit && offset < others.length; offset++) {
      selfAttackers.add(others[(position + pass + offset) % others.length].source);
    }
    const ownExposure = (own.role === 'support' ? .85 : ['frontline', 'initiate'].includes(own.role) ? 1.08 : 1) * (own.distance >= 25 ? .85 : 1);
    const fightUptime = ({ poke: .55, engage: .85, sustained: .65, 'split-pressure': .65 })[type];
    for (const actor of roster) {
      const rng = random(hash(`${scenarioSeed}:${multi ? actor.hero : actor.source}`));
      const laneFactor = actor.phase === 'early' && actor.sameLane === false ? .45 : 1;
      const engaged = type !== 'split-pressure' || selfAttackers.has(actor.source) || rng() > .45;
      const start = teamStart + (type === 'engage' ? rng() * .5 : rng() * 1.7);
      const target = selfAttackers.has(actor.source) ? 'self' : 'ally';
      const intensity = (.82 + rng() * .36) * laneFactor * (target === 'self' ? fightUptime * ownExposure : .22) * (engaged ? 1 : .35);
      const interval = type === 'poke' ? 1.5 : .75;
      const limit = type === 'poke' ? 4 : duration - 1;
      for (let time = start; time < limit; time += interval) {
        for (const channel of CHANNELS) {
          // Consume the same draws even when this observed build suppresses a
          // channel, so other packets and reactions remain paired.
          const jitter = .78 + rng() * .44;
          const packetRoll = rng();
          // Packet aggregation preserves simultaneous channel damage and permits
          // disarm to stop Spirit carried by gun hits without blocking spells.
          const share = actor.distribution[channel];
          if (share < .035 || (channel === 'melee' && actor.distance > 12)) continue;
          const burst = channel === 'melee' || (type === 'engage' && time < start + 2);
          // The separate on-hit packets replace more of the Spirit estimate
          // in a gun build. A spell-heavy build keeps its residual spell damage.
          const remainingSpellShare = channel === 'spirit' && spiritFromGun[actor.hero] ?
            1 - .65 * clamp(actor.distribution.bullet / Math.max(.01, share), 0, 1) : 1;
          const damage = actor.observedDamage * share * interval * intensity * jitter * remainingSpellShare;
          const extra = {target, roll:packetRoll, burst, aggregateGun:channel === 'bullet', parryable:channel === 'melee', cleanseable:false, cueLead:channel === 'melee' ? .45 : 0, cueExpectedLead:channel === 'melee' ? .45 : 0, cueReliability:channel === 'melee' ? .78 : 0, distance:channel === 'melee' ? 3 : actor.distance, ...(channel === 'spirit' ? {ability:'residual-spirit-pressure (synthetic aggregate)', approximateKit:true} : {})};
          if (channel === 'bullet' && actor.stats.armorPierceChance) extra.armorPierceChance = actor.stats.armorPierceChance;
          if (channel === 'spirit') {
            extra.spiritPowerScaling = 1.25 * share * interval * intensity * jitter * remainingSpellShare;
            // This aggregates miscellaneous pressure and is not one impact.
            extra.spellbreakerEligible = false;
          }
          addAttack(events, actor, time, channel, damage, extra);
          if (channel === 'bullet') innateGunProc(events, actor, time, damage, (1.8 + actor.stats.fireRate / 90) * interval * intensity * clamp(share / .5, .3, 1.5), extra);
        }
      }
      kitSequence(events, actor, start, intensity, target, rng, own, duration);
      // Sustain is attached to the actual recipient: antiheal on an unrelated
      // support must not reduce the heal received by the focused enemy carry.
      const teamHealer = actor.role === 'support' || ['Dynamo', 'Kelvin', 'Nurse Harrow', 'Rem', 'Ivy', 'McGinnis'].includes(actor.hero);
      if (actor.healing > 0) {
        const recipient = teamHealer ? focus : actor.source;
        for (let at = start + 2; at < duration - .3; at += 1.5) events.push({ time: at, kind: 'heal', source: actor.source, hero: actor.hero, ability: teamHealer ? tagsAbility(actor, 'healing') : 'self-sustain', target: 'enemy', targetSource: recipient, amount: actor.healing * 1.5 * (teamHealer ? 1.4 : 1), distance: teamHealer ? 12 : 0, synthetic: true });
      }
    }
    // Own contribution creates real tension between a personal save, protecting
    // an ally and retaining output; candidate-item simulation can compare them.
    const ownStart = type === 'engage' ? 1.2 : .5;
    ownSpiritCasts(events, own, focus, type, ownStart, random(hash(`${scenarioSeed}:own-spirit`)));
    const contactTarget = threats.enemies.find(enemy => enemy.source === focus);
    // A mobile opponent can break contact in longer exchanges. The time
    // window is an estimate, the movement tag comes from the client.
    const escape = escapeAbility(contactTarget);
    const chase = escape && ['pick','carry'].includes(own.role) && ['engage','sustained'].includes(type);
    if (chase) events.push({time:ownStart + 2, kind:'break-contact', source:focus,
      ability:escape, duration:1 + 1.6 * escapeRating(contactTarget.hero)});
    const buildupContacts = projectsContacts ? estimateContacts(snapshot.own, own, contactTarget, type, ownStart, duration,
      random(hash(`${scenarioSeed}:contacts`))) : [];
    const outputDps = CHANNELS.reduce((s, k) => s + own.dps[k] * own.distribution[k], 0);
    const gunContact = clamp(own.distribution.bullet * 1.16 + own.stats.fireRate * .002, .1, .96);
    for (let at = ownStart; at < duration - .3; at += .8) {
      for (const channel of CHANNELS) {
        const packetRoll = rng();
        if (own.distribution[channel] > .05) events.push({
          time:at, kind:'output', source:'own', hero:own.hero, channel, delivery:channel === 'bullet' ? 'gun' : channel,
          damage:outputDps * own.distribution[channel] * .8, spiritScaling:channel === 'spirit' ? .4 * own.distribution[channel] : 0,
          target:'enemy', targetSource:focus, distance:own.distance, roll:packetRoll, chase:!!chase,
          headshot:channel === 'bullet' && packetRoll < (snapshot.own.headshotRate ?? .15),
          ...(channel === 'bullet' ? {bulletContact:packetRoll < gunContact} : {}),
        });
      }
      if (own.role === 'support' && own.healing > 0) events.push({ time: at + .2, kind: 'heal', source: 'own', hero: own.hero, ability: tagsAbility(own, 'healing'), amount: own.healing * .8, target: 'ally', targetSource: 'ally:priority', distance: 10 });
    }
    resolveConditionalTimeline(events, own);
    const chronological = events.filter(e => e.time >= 0 && e.time <= duration).map(event => {
      const out = { ...event, time: round(event.time, 4), synthetic: true };
      for (const k of ['damage', 'amount', 'distance', 'control', 'cueLead', 'cueExpectedLead', 'cueReliability', 'roll', 'appliedAt']) if (out[k] != null) out[k] = round(number(out[k]));
      return out;
    });
    const contributors = [...new Set([...selfAttackers, focus, ...(buildupContacts.length ? [contactTarget.source] : []), ...chronological.filter(event =>
      event.kind === 'heal' && event.targetSource === focus).map(event => event.source)])].filter(Boolean);
    yield { id: `synthetic-${i + 1}-${(seed + i).toString(16)}`, weight, type, duration, contributors,
      focusSource: chosenFocus ? undefined : focus, ...(buildupContacts.length ? {buildupContacts} : {}),
      allyMaxHealth: number(snapshot.own?.allyMaxHealth, own.maxHealth), allyHealth: number(snapshot.own?.allyHealth, number(snapshot.own?.allyMaxHealth, own.maxHealth)), synthetic: true, method: 'deterministic-conditional-stress-case', seed: scenarioSeed, events: chronological, assumptions: ['Scenario frequency and packet hit counts are heuristic; weights are coverage weights, not observed probabilities.', 'Ability timing/base stats come from catalogue where available. Unavailable upgrade/boon state and output statistics are synthetic.', 'Threshold and wake timing use the unmitigated baseline; candidate simulation should reevaluate recorded conditions after mitigation.', 'Primary encounters rotate across the roster and are weighted by estimated pressure. Group fights can include other attackers.'] };
  }
}

function estimateContacts(input, own, target, type, start, horizon, rng) {
  if (!target) return [];
  const shootFromRange = type === 'poke' || type === 'split-pressure';
  const distance = shootFromRange ? Math.max(own.distance, Math.min(target.distance, own.distance + 8)) : own.distance;
  const flee = escapeRating(target.hero);
  const persistence = ['frontline','initiate'].includes(target.role) ? 1.10 : 1;
  const control = Math.min(1.18, 1 + own.control * .045);
  const window = ({poke:1.85, engage:4.7, sustained:7.5, 'split-pressure':2.9})[type] *
    (1 - .52 * flee) * (.82 + rng() * .40) * persistence * control;
  const firstEnd = Math.min(horizon, start + window);
  const windows = [[start, firstEnd]];
  if (type === 'sustained') {
    const again = firstEnd + 1.25 + rng() * 2;
    if (again < horizon) windows.push([again, Math.min(horizon, again + window * .62)]);
  }
  const cadence = input?.weaponCadence ?? {shotsPerSecond:6, maxShotsPerSecond:6, clipSize:24, reloadSeconds:2};
  const gunShare = clamp(own.distribution.bullet + (spiritFromGun[own.hero] ? own.distribution.spirit * .37 : 0), 0, 1);
  const firingUptime = clamp(.15 + gunShare * 1.05, .21, 1);
  const rateBonus = 1 + own.stats.fireRate / 100;
  const accuracy = clamp(.84 - distance * .006 + (rng() - .5) * .16, .36, .85);
  const contacts = [];
  const clipSize = Math.max(1, Math.floor(cadence.clipSize * (1 + clamp(own.stats.clipBonus, 0, 300) / 100)));
  let next = start, rounds = clipSize, shotCount = 0;
  for (const [open, close] of windows) {
    if (open - next > 1.25) shotCount = 0;
    next = Math.max(open, next);
    while (next <= close && contacts.length < 400) {
      const rate = shotCount < 4 ? cadence.shotsPerSecond : cadence.maxShotsPerSecond;
      const interval = 1 / (clamp(rate, .3, 30) * rateBonus * firingUptime);
      if (rng() < accuracy) contacts.push({time:round(next), targetSource:target.source, distance, delivery:'gun'});
      next += interval;
      shotCount += 1;
      rounds -= 1;
      if (rounds <= 0) {
        next += cadence.reloadSeconds;
        rounds = clipSize;
        shotCount = 0;
      }
    }
    if (distance <= 8 && own.distribution.melee >= .25) {
      for (let time = open + .55; time <= close; time += 1.35) {
        contacts.push({time:round(time), targetSource:target.source, distance:3, delivery:'melee'});
      }
    }
  }
  return contacts;
}
