import { profiles, russianAliases } from '../../profiles.mjs';
import { purchaseContext, predictPurchase, featureNames, timingFit, defaultBudget, fullAdjustment } from './predict.mjs';
import { inferRole, createBuyerFit } from './buyer.mjs';
import { buildThreats, generateScenariosIncrementally, offensiveStats, investmentBonuses } from './threats.mjs';
import { baseItemEffect, itemEffects, MODEL_COVERAGE, compareKeys } from './mechanics.mjs';
import { simulateFight, prepareTimeline } from './fight.mjs';
import { cheatDeathMatchup } from './matchup.mjs';

const channels = ['bullet', 'spirit', 'melee'];
const recapChannels = [...channels, 'weapon'];
const prices = [1600, 3200, 6400];
const roleNames = new Set(['farm', 'frontline', 'support', 'carry', 'pick', 'initiate', 'zone']);
const styles = new Set(['gun', 'spirit', 'melee', 'gun-spirit', 'gun-melee', 'spirit-melee']);
const rounds = (number, places = 1) => Number(number.toFixed(places));

export const defaults = Object.freeze({
  observationHalfLife: 180,
  priorStrength: 3,
  quietProbability: .15,
});

const clamp01 = value => Math.min(1, Math.max(0, value));
const clampPoints = value => Math.min(100, Math.max(0, value));

export function scoreScenarios(scenarios) {
  return clampPoints(100 * scenarios.reduce((sum, {probability, importance, baseline, candidate}) =>
    sum + probability * importance * (candidate - baseline), 0));
}

export function createCounterModel({catalog, baseHeroes, components, purchases, purchaseModel, fullTiming}) {
  const timeline = fullTiming?.schema === 1 && fullTiming.client === catalog.metadata.clientVersion ? fullTiming : null;
  const compatible = purchaseModel?.client === catalog.metadata.clientVersion &&
    purchaseModel?.stats?.features?.join(',') === featureNames.join(',');
  const buyerFit = createBuyerFit(purchases);
  function indexEntries(entries, aliases = {}) {
    const index = new Map();
    for (const entry of entries) {
      for (const token of [entry.name, entry.nameRu, entry.key, entry.id, ...(aliases[entry.name] ?? [])]) {
        if (token == null || token === '') continue;
        const key = String(token).trim().toLowerCase();
        const previous = index.get(key);
        index.set(key, index.has(key) && previous !== entry ? null : entry);
      }
    }
    return index;
  }

  const items = indexEntries(catalog.items);
  const heroes = indexEntries(catalog.heroes, russianAliases);

  function lookup(index, value) {
    return index.get(String(value ?? '').trim().toLowerCase());
  }

  function requiredHero(value, field) {
    const result = lookup(heroes, value);
    if (!result || !profiles[result.name]) throw new Error(`${field}: неизвестный герой ${JSON.stringify(value)}`);
    return result.name;
  }

  /** @param {{fallback?: number, min?: number, max?: number, integer?: boolean}} [options] */
  function number(value, label, options = {}) {
    const {fallback, min = 0, max = Infinity, integer = false} = options;
    if (value === undefined || value === null) return fallback;
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      throw new Error(`${label}: ожидается число от ${min} до ${max}`);
    }
    return value;
  }

  function readItems(values, label, allowUnknown = false) {
    if (values != null && !Array.isArray(values)) throw new Error(`${label}: нужен список предметов`);
    const resolved = new Map();
    const unknown = [];
    for (const value of values ?? []) {
      const item = lookup(items, value);
      if (item) resolved.set(item.key, item);
      else if (allowUnknown) unknown.push(String(value));
      else throw new Error(`${label}: неизвестный или неоднозначный предмет ${JSON.stringify(value)}`);
    }
    return {resolved: [...resolved.values()], unknown: [...new Set(unknown)]};
  }

  function namedField(value, label) {
    if (value == null) return undefined;
    if ((!Number.isInteger(value) && typeof value !== 'string') || !String(value).trim()) {
      throw new Error(`${label}: нужно имя или номер`);
    }
    return String(value).trim();
  }

  function escapeOptions(values) {
    if (values == null) return undefined;
    if (!Array.isArray(values) || values.length > 8) throw new Error('own.escapeRoutes: нужен список до восьми маршрутов');
    return values.map((route, index) => {
      const label = `own.escapeRoutes[${index}]`;
      const kind = route?.kind ?? 'ability';
      if (!route || !['movement','ability'].includes(kind)) throw new Error(`${label}.kind: укажи способ отхода`);
      return {
        kind,
        name:namedField(route.name, `${label}.name`),
        readyAt:number(route.readyAt, `${label}.readyAt`, {max:600}),
        castTime:number(route.castTime, `${label}.castTime`, {max:600}),
        travelTime:number(route.travelTime, `${label}.travelTime`, {max:600}),
        availableUntil:number(route.availableUntil, `${label}.availableUntil`, {max:600}),
        success:number(route.success, `${label}.success`, {max:1}),
        untargetableInTravel:route.untargetableInTravel === true,
      };
    });
  }

  function normalizeOwn(input, phase, minute) {
    const hero = requiredHero(input?.hero, 'own.hero');
    const [typicalDistance, typicalStyle] = profiles[hero];
    const selected = readItems(input.items, 'own.items');
    const role = inferRole(hero, phase, selected.resolved.map(item => item.name), input.role);
    const style = input.style ?? typicalStyle;
    const distance = input.distance ?? typicalDistance;
    if (!roleNames.has(role)) throw new Error(`own.role: неизвестная роль ${role}`);
    if (!styles.has(style)) throw new Error(`own.style: неизвестный стиль ${style}`);
    if (!['close', 'mid', 'long'].includes(distance)) throw new Error('own.distance: нужны close, mid или long');
    const profile = baseHeroes[hero];
    const boons = number(input.boons, 'own.boons', {fallback: Math.min(26, Math.floor(minute / 1.6)), max: 60, integer: true});
    const estimatedHealth = (profile?.baseStats?.max_health ?? 800) +
      (profile?.perBoon?.MODIFIER_VALUE_BASE_HEALTH_FROM_LEVEL ?? 30) * boons;
    const hpDefault = Math.max(estimatedHealth, input.health ?? 0);
    const maxHealth = number(input.maxHealth, 'own.maxHealth', {fallback: hpDefault, min: 1});
    const baseHealth = number(input.baseHealth, 'own.baseHealth', {
      fallback: input.maxHealth == null ? estimatedHealth : maxHealth, min: 1, max: maxHealth,
    });
    const health = number(input.health, 'own.health', {fallback: maxHealth, max: maxHealth, min: 1});
    const weapon = profile?.weapon;
    const start = Number(weapon?.damage_falloff_start_range) * .0254;
    const end = Number(weapon?.damage_falloff_end_range) * .0254;
    const weaponFalloff = start >= 0 && end > start ? {
      start, end, minimum:clamp01(Number(weapon.damage_falloff_end_scale ?? .1)),
    } : undefined;
    const baseCycle = Number(weapon?.cycle_time);
    const spinCycle = Number(weapon?.max_spin_cycle_time);
    const weaponCadence = {
      shotsPerSecond:Number(weapon?.shots_per_second) || 6,
      maxShotsPerSecond:baseCycle > spinCycle && spinCycle > 0 ? 1 / spinCycle : Number(weapon?.shots_per_second) || 6,
      clipSize:Number(weapon?.clip_size) || 24,
      reloadSeconds:(Number(weapon?.reload_duration) || 2) * (weapon?.reload_single_bullets ? Number(weapon?.clip_size) || 1 : 1) +
        (weapon?.reload_single_bullets ? Number(weapon?.reload_single_bullets_initial_delay) || 0 : 0),
    };
    let replacement = input.replace == null ? null : readItems([input.replace], 'own.replace').resolved[0];
    if (replacement && !selected.resolved.some(item => item.key === replacement.key)) {
      throw new Error('own.replace: можно заменить только предмет из своего закупа');
    }
    if (!replacement && input.autoReplace === true && input.freeSlots === 0 && selected.resolved.length === 12) {
      // Prefer low investment and high observed turnover. No assumed sale proceeds.
      const keep = item => {
        const sample = purchases?.heroes?.[hero]?.items?.[item.name];
        return item.cost * (1 - .45 * (sample?.sold ?? 0) / ((sample?.count ?? 0) + 35));
      };
      replacement = selected.resolved.filter(item => item.cost <= 1600)
        .sort((a,b) => keep(a)-keep(b) || compareKeys(a.key,b.key))[0];
    }
    const resistances = Object.fromEntries(channels.map(channel => [channel,
      number(input.resistances?.[channel], `own.resistances.${channel}`, {fallback: 0, min: -.95, max: .95}),
    ]));
    const reaction = {
      median: number(input.reaction?.median, 'own.reaction.median', {fallback: .27, min: .04, max: 2}),
      sigma: number(input.reaction?.sigma, 'own.reaction.sigma', {fallback: .085, min: .005, max: 1}),
      anticipation: number(input.reaction?.anticipation, 'own.reaction.anticipation', {fallback: .18, max: .75}),
    };
    const allyMaxHealth = number(input.allyMaxHealth, 'own.allyMaxHealth', {fallback: 1000, min: 1, max: 20000});
    const cooldowns = Object.fromEntries(Object.entries(input.cooldowns ?? {}).map(([key, value]) => {
      const item = readItems([key], 'own.cooldowns').resolved[0];
      return [item.key, number(value, `own.cooldowns.${key}`, {fallback: 0, max: 600})];
    }));
    return {
      hero, role, style, styleOverride: input.style, distance, health, maxHealth, baseHealth, resistances, reaction, weaponFalloff, weaponCadence,
      headshotRate: number(input.headshotRate, 'own.headshotRate', {fallback: .15, max: 1}),
      healthEstimated: input.health == null || input.maxHealth == null,
      healingMultiplier: number(input.healingMultiplier, 'own.healingMultiplier', {fallback: 1, max: 5}),
      itemCooldownReduction: number(input.itemCooldownReduction, 'own.itemCooldownReduction', {fallback: 0, max: .9}),
      parryWindow:number(input.parryWindow, 'own.parryWindow', {min:.05, max:5}),
      parryCooldown:number(input.parryCooldown, 'own.parryCooldown', {min:.1, max:120}),
      regen:number(input.regen, 'own.regen', {max:1000}),
      escapeRoutes:escapeOptions(input.escapeRoutes),
      cooldowns,
      souls: number(input.souls, 'own.souls', {integer: true}),
      freeSlots: number(input.freeSlots, 'own.freeSlots', {integer: true, max: 30}),
      reserve: number(input.reserve, 'own.reserve', {fallback: 0, integer: true}),
      sellCredit: number(input.sellCredit, 'own.sellCredit', {fallback: 0, integer: true}),
      allyMaxHealth, allyHealth: number(input.allyHealth, 'own.allyHealth', {fallback: allyMaxHealth, max: allyMaxHealth}),
      lane: namedField(input.lane, 'own.lane'),
      items: selected.resolved.map(item => item.name),
      itemEntries: selected.resolved, replacement, suggestedSale:!!replacement && input.replace == null,
      recentItem: selected.resolved.find(i => i === lookup(items,input.recentItem))?.key,
    };
  }

  function normalizeAllies(values = []) {
    if (!Array.isArray(values) || values.length > 5) throw Error('Expected up to five allies');
    const seen = new Set();
    const result = [];
    for (const ally of values) {
      const hero = lookup(heroes,ally?.hero)?.name;
      if (!hero || seen.has(hero) || ally.inventory === 'unknown') continue;
      const age = number(ally.ageSeconds,'ally.ageSeconds',{fallback:0});
      if (age >= 180) continue;
      seen.add(hero);
      result.push({hero, freshness:Math.min(1,(180-age)/120), itemEntries:readItems(ally.items,'ally.items',true).resolved});
    }
    return result;
  }

  function responseKind(item) {
    const offense = modelEffects.get(item.key)?.offense;
    if (['interrupt','curse'].includes(offense?.kind)) return 'interrupt';
    if (['antiheal-on-spirit','targeted-antiheal','headshot-vulnerability','spirit-burn'].includes(offense?.kind)
        || (offense?.kind === 'contact-buildup' && offense.reduction > 0)) return 'antiheal';
  }

  function coverageFor(allies, responses) {
    const result = {};
    for (const kind of ['antiheal','interrupt']) {
      if (responses.some(r => r.kind === kind)) continue;
      const covering = allies.filter(a => a.itemEntries.some(i => responseKind(i) === kind));
      if (!covering.length) continue;
      const weight = covering.reduce((s,a) => s+a.freshness,0);
      result[kind] = {kind,count:covering.length,factor:Math.max(.60,1-weight*(kind === 'antiheal' ? .13 : .07))};
    }
    return result;
  }

  function normalizeEnemies(input) {
    if (!Array.isArray(input) || input.length > 6) throw new Error('enemies: нужен список от нуля до шести противников');
    const slots = new Set();
    return input.map((enemy, index) => {
      if (!enemy || typeof enemy !== 'object') throw new Error(`enemies[${index}]: нужен объект`);
      const slot = String(enemy.slot ?? index + 1).trim();
      if (!slot || /[\r\n:]/.test(slot) || ['own', 'ally'].includes(slot) || slots.has(slot)) {
        throw new Error(`enemies[${index}].slot: нужен уникальный слот`);
      }
      slots.add(slot);
      const selected = readItems(enemy.items, `enemies[${index}].items`, true);
      const inventory = enemy.inventory ?? (selected.resolved.length ? 'partial' : 'unknown');
      if (!['complete', 'partial', 'unknown'].includes(inventory)) throw new Error(`enemies[${index}].inventory: неизвестный статус`);
      if (inventory === 'unknown' && selected.resolved.length) throw new Error(`enemies[${index}]: известные предметы требуют статуса partial или complete`);
      const maxHealth = number(enemy.maxHealth, `enemies[${index}].maxHealth`, {min: 1, max: 20000});
      const distance = number(enemy.distance, `enemies[${index}].distance`, {max: 500});
      const role = enemy.role === 'auto' ? undefined : enemy.role ?? undefined;
      const style = enemy.style === 'auto' ? undefined : enemy.style ?? undefined;
      if (role !== undefined && !roleNames.has(role)) throw new Error(`enemies[${index}].role: неизвестная роль`);
      if (style !== undefined && !styles.has(style)) throw new Error(`enemies[${index}].style: неизвестный стиль`);
      return {
        slot, hero: requiredHero(enemy.hero, `enemies[${index}].hero`),
        role, style,
        items: selected.resolved.map(item => item.name),
        unknownItems: selected.unknown,
        inventory: selected.unknown.length && inventory === 'complete' ? 'partial' : inventory,
        ageSeconds: number(enemy.ageSeconds, `enemies[${index}].ageSeconds`, {fallback: 0}),
        souls: number(enemy.souls, `enemies[${index}].souls`, {integer: true}),
        focus: number(enemy.focus, `enemies[${index}].focus`, {fallback: 1, min: .25, max: 2}),
        lane: namedField(enemy.lane, `enemies[${index}].lane`), maxHealth, distance,
        resistances: Object.fromEntries(channels.map(channel => [channel,
          number(enemy.resistances?.[channel], `enemies[${index}].resistances.${channel}`, {min: -.95, max: .95})])),
        health: number(enemy.health, `enemies[${index}].health`, {max: maxHealth ?? 20000}),
      };
    });
  }

  function normalizeScenarios(values, enemies) {
    if (values == null) return undefined;
    if (!Array.isArray(values) || !values.length || values.length > 256) throw new Error('scenarios: нужен список из 1–256 сценариев');
    const slots = new Map(enemies.flatMap(enemy => [[enemy.slot, enemy], [`enemy:${enemy.slot}`, enemy]]));
    const ids = new Set();
    return values.map((scenario, index) => {
      const label = `scenarios[${index}]`;
      if (!scenario || !Array.isArray(scenario.events) || scenario.events.length > 2048) throw new Error(`${label}.events: нужен список до 2048 событий`);
      const id = String(scenario.id ?? index + 1);
      if (ids.has(id)) throw new Error(`${label}.id: значение повторяется`);
      ids.add(id);
      const events = scenario.events.map((event, eventIndex) => {
        const context = `${label}.events[${eventIndex}]`;
        if (!event || !['attack', 'heal', 'output'].includes(event.kind)) throw new Error(`${context}.kind: нужен attack, heal или output`);
        if (event.channel !== undefined && !channels.includes(event.channel)) throw new Error(`${context}.channel: неизвестный тип урона`);
        if (event.target !== undefined && !['self', 'ally', 'enemy'].includes(event.target)) throw new Error(`${context}.target: неизвестная цель`);
        const source = String(event.source ?? (event.kind === 'output' ? 'own' : ''));
        const enemy = slots.get(source);
        if (!enemy && !['own', 'ally'].includes(source)) throw new Error(`${context}.source: укажи слот противника либо own/ally`);
        const recipient = event.targetSource == null ? undefined : slots.get(String(event.targetSource));
        if (event.targetSource != null && !recipient) throw new Error(`${context}.targetSource: неизвестный слот цели`);
        const patched = {...event, source: enemy ? `enemy:${enemy.slot}` : source,
          hero: enemy?.hero ?? event.hero, targetSource: recipient ? `enemy:${recipient.slot}` : undefined};
        for (const field of ['time', 'control', 'distance', 'cueLead', 'cueExpectedLead', 'damage', 'amount', 'appliedAt', 'debuffDuration']) {
          patched[field] = number(event[field], `${context}.${field}`, {fallback: field === 'time' ? 0 : undefined});
        }
        for (const field of ['cueReliability', 'cueRoll', 'roll', 'allyRoll']) patched[field] = number(event[field], `${context}.${field}`, {max: 1});
        return patched;
      }).sort((a, b) => a.time - b.time);
      const contributors = scenario.contributors?.map(value => {
        const enemy = slots.get(String(value));
        if (!enemy) throw new Error(`${label}.contributors: неизвестный слот`);
        return `enemy:${enemy.slot}`;
      });
      const allyMaxHealth = number(scenario.allyMaxHealth, `${label}.allyMaxHealth`, {min: 1, max: 20000});
      return {id, type: String(scenario.type ?? 'manual'), duration: number(scenario.duration, `${label}.duration`, {min: .1, max: 600}),
        allyMaxHealth, allyHealth: number(scenario.allyHealth, `${label}.allyHealth`, {max: allyMaxHealth ?? 20000}),
        probability: number(scenario.probability, `${label}.probability`, {max: 1}),
        importance: number(scenario.importance, `${label}.importance`, {max: 1}),
        allyRoll: number(scenario.allyRoll, `${label}.allyRoll`, {max: 1}),
        retreatAt:number(scenario.retreatAt, `${label}.retreatAt`, {max:600}),
        escapeRoll:number(scenario.escapeRoll, `${label}.escapeRoll`, {max:1}),
        contributors,
        weight: number(scenario.weight, `${label}.weight`,
        {fallback: 1, min: Number.EPSILON, max: 1e6}), events};
    });
  }

  function settings(requested = {}) {
    return {
      observationHalfLife: number(requested.observationHalfLife, 'calibration.observationHalfLife', {fallback: defaults.observationHalfLife, min: 1}),
      priorStrength: number(requested.priorStrength, 'calibration.priorStrength', {fallback: defaults.priorStrength, min: .01}),
      quietProbability: number(requested.quietProbability, 'calibration.quietProbability', {fallback: defaults.quietProbability, max: 1}),
    };
  }

  function resolveSource(value, enemies, label) {
    const key = String(value ?? '');
    const enemy = enemies.find(entry => entry.slot === key || `enemy:${entry.slot}` === key);
    if (!enemy) throw new Error(`${label}: неизвестный слот`);
    return `enemy:${enemy.slot}`;
  }

  function encounterContext(input, enemies) {
    if (input == null) input = {};
    if (input.allyResponses != null && !Array.isArray(input.allyResponses)) throw new Error('encounter.allyResponses: нужен список');
    return {
      importance: number(input.importance, 'encounter.importance', {fallback: 1, max: 1}),
      allyResponses: (input.allyResponses ?? []).map((response, index) => {
        const label = `encounter.allyResponses[${index}]`;
        if (!response || !['interrupt', 'antiheal'].includes(response.kind)) throw new Error(`${label}.kind: неизвестный ответ`);
        return {kind: response.kind, source: resolveSource(response.slot, enemies, label),
          availability: number(response.availability, `${label}.availability`, {fallback: 0, max: 1}),
          duration: number(response.duration, `${label}.duration`, {fallback: response.kind === 'interrupt' ? .5 : 6}),
          distance: number(response.distance, `${label}.distance`, {fallback: Infinity}),
          range: number(response.range, `${label}.range`, {fallback: Infinity}),
          delay: number(response.delay, `${label}.delay`, {fallback: 0}),
          reduction: number(response.reduction, `${label}.reduction`, {fallback: 0, max: 1}),
          alreadyReflected: response.alreadyReflected === true};
      }),
    };
  }

  function observations(values, enemies) {
    if (values != null && (!Array.isArray(values) || values.length > 120)) throw new Error('observations: нужен список до 120 эпизодов');
    const unique = new Map();
    for (const [index, row] of (values ?? []).entries()) {
      if (!row || typeof row !== 'object') throw new Error(`observations[${index}]: нужен эпизод`);
      const source = resolveSource(row.slot, enemies, `observations[${index}].slot`);
      const episode = String(row.id ?? index);
      const age = number(row.ageSeconds, 'observations.ageSeconds', {fallback: 0});
      const key = JSON.stringify([episode, source]);
      const old = unique.get(key);
      if (old && old.ageSeconds <= age) continue;
      const damage = Object.fromEntries(channels.map(channel => [channel,
        number(row.damage?.[channel], `observations.damage.${channel}`, {fallback: 0, max: 100000})]));
      unique.set(key, {id: episode, source, damage, ageSeconds: age});
    }
    return [...unique.values()];
  }

  function recentDeaths(values, enemies) {
    if (values != null && (!Array.isArray(values) || values.length > 12)) throw new Error('deaths: нужен список до 12 смертей');
    const unique = new Map();
    for (const row of values ?? []) {
      if (!row || !Array.isArray(row.sources) || row.sources.length > 6) throw new Error('deaths.sources: нужен список до шести источников');
      const id = namedField(row.id, 'deaths.id');
      if (id == null) throw new Error('deaths.id: нужен ID эпизода');
      const ageSeconds = number(row.ageSeconds, 'deaths.ageSeconds', {fallback:0});
      if (unique.has(id) && unique.get(id).ageSeconds <= ageSeconds) continue;
      const sources = new Map();
      const damageFields = (damage, label) => Object.fromEntries(recapChannels.map(channel => [
        channel, number(damage?.[channel], `${label}.${channel}`, {fallback:0, max:100000}),
      ]));
      for (const entry of row.sources) {
        const source = resolveSource(entry?.slot, enemies, 'deaths.sources.slot');
        const damage = damageFields(entry.damage, 'deaths.sources.damage');
        const typed = recapChannels.reduce((sum, channel) => sum + damage[channel], 0);
        const total = number(entry.total, 'deaths.sources.total', {fallback:typed, min:typed, max:300000});
        if (!total) continue;
        const old = sources.get(source);
        if (!old || old.total < total || old.total === total && old.typed < typed) sources.set(source, {source, damage, total, typed});
      }
      const attributed = [...sources.values()].reduce((sum, entry) => sum + entry.total, 0);
      const damage = damageFields(row.damage, 'deaths.damage');
      // Recap totals are inclusive of per-source damage. Only the residual
      // should be allowed to affect channels for unattributed damage.
      const residual = Object.fromEntries(recapChannels.map(channel => [
        channel, Math.max(0, damage[channel] - [...sources.values()].reduce((sum, entry) => sum + entry.damage[channel], 0)),
      ]));
      const residualTyped = recapChannels.reduce((sum, channel) => sum + residual[channel], 0);
      const typedSources = [...sources.values()].reduce((sum, entry) => sum + entry.typed, 0);
      const total = Math.max(attributed, residualTyped + typedSources, number(row.total, 'deaths.total', {fallback:0, max:2000000}));
      unique.set(id, {id, ageSeconds, total, partial:row.partial === true, residual, residualTyped, sources:[...sources.values()]});
    }
    return [...unique.values()].filter(row => row.sources.length > 0 || row.residualTyped > 0);
  }

  function normalizeSnapshot(input) {
    if (!input || typeof input !== 'object') throw new Error('Нужен JSON-объект со снимком матча');
    const minute = number(input.minute, 'minute', {fallback: 18, max: 90});
    const phase = minute < 10 ? 'early' : minute < 20 ? 'mid' : 'late';
    const enemies = normalizeEnemies(input.enemies ?? []);
    const focusSlot = namedField(input.focusSlot, 'focusSlot');
    if (focusSlot && !enemies.some(enemy => enemy.slot === focusSlot)) throw new Error('focusSlot: неизвестный слот');
    return {
      minute, phase, allies:normalizeAllies(input.allies), own: normalizeOwn(input.own, phase, minute), enemies, focusSlot,
      scenarios: normalizeScenarios(input.scenarios, enemies),
      scenarioCount: number(input.scenarioCount, 'scenarioCount', {fallback: 32, min: 4, max: 120, integer: true}),
      seed: number(input.seed, 'seed', {fallback: 6864, max: 4294967295, integer: true}),
      budgets: prices,
      calibration: settings(input.calibration), encounter: encounterContext(input.encounter, enemies),
      observations: observations(input.observations, enemies),
      deaths: recentDeaths(input.deaths, enemies),
      candidates: input.candidates == null ? null : readItems(input.candidates, 'candidates').resolved,
    };
  }

  function scenarioProbabilities(scenarios, snapshot, manual) {
    const explicit = scenarios.reduce((sum, scenario) => sum + (scenario.probability ?? 0), 0);
    if (explicit > 1 + 1e-9) throw new Error('Сумма вероятностей сценариев должна быть не больше 1');
    const weighted = scenarios.reduce((sum, scenario) => sum + (scenario.probability == null ? scenario.weight : 0), 0);
    const remaining = manual ? Math.max(0, 1 - explicit) : 1 - snapshot.calibration.quietProbability;
    return scenarios.map(scenario => ({...scenario,
      importance: scenario.importance ?? snapshot.encounter.importance,
      probability: scenario.probability ?? scenario.weight / weighted * remaining,
    }));
  }

  // Survival, HP left, pressure, allied HP, time able to act.
  const outcomeWeights = {
    carry:[.27,.08,.45,.03,.17], farm:[.32,.10,.39,.03,.16],
    pick:[.31,.10,.36,.05,.18], zone:[.33,.14,.30,.09,.14],
    frontline:[.44,.18,.16,.09,.13], initiate:[.37,.16,.17,.10,.20],
    support:[.29,.09,.12,.34,.16],
  };

  function fightOutcome(result, own, scenario, healthReference) {
    const weights = outcomeWeights[own.role];
    const allyMax = scenario.allyMaxHealth ?? own.allyMaxHealth;
    const duration = Math.max(.1, scenario.duration ?? scenario.events[scenario.events.length - 1]?.time ?? 1);
    const actions = Number(result.alive) * (1 - clamp01(result.actionBlockedSeconds / duration));
    // Both runs use the starting HP pool with the current loadout for the health term.
    const room = Math.max(1, own.maxHealth);
    const values = [Number(result.alive), result.alive ? clamp01(result.health / Math.max(1, healthReference)) : 0,
      clamp01((result.damageDealt + result.healingDenied) / room), clamp01(result.allyHealth / allyMax), actions];
    return values.reduce((sum, value, index) => sum + value * weights[index], 0);
  }

  const modelEffects = new Map(catalog.items.map(item => [item.key, itemEffects(item)]));
  const supported = catalog.items.filter(item => item.tier <= 4 && modelEffects.get(item.key));

  function ownedComponents(item, owned) {
    const byKey = new Map(owned.map(component => [component.key, component]));
    const found = new Map();
    const visited = new Set();
    function visit(key) {
      if (visited.has(key)) return;
      visited.add(key);
      if (byKey.has(key)) {
        found.set(key, byKey.get(key));
        return;
      }
      for (const child of components[key] ?? []) visit(child);
    }
    for (const component of components[item.key] ?? []) visit(component);
    return [...found.values()];
  }

  function purchase(item, own) {
    const consumed = ownedComponents(item, own.itemEntries);
    const netCost = Math.max(0, item.cost - consumed.reduce((sum, component) => sum + component.cost, 0));
    const usesSlot = consumed.length === 0;
    const replacement = usesSlot && own.freeSlots === 0 ? own.replacement : null;
    const drop = new Set([...consumed, ...(replacement ? [replacement] : [])].map(entry => entry.key));
    const walletCost = Math.max(0, netCost - (replacement && !own.suggestedSale ? own.sellCredit : 0));
    const status = usesSlot && own.freeSlots === 0 && !replacement ? 'slot-blocked' :
      own.souls != null && own.souls < walletCost ? 'saving' :
        (replacement && own.suggestedSale) || own.souls == null || (usesSlot && own.freeSlots == null) ? 'unknown' : 'available';
    return {status, netCost, walletCost, consumed: consumed.map(entry => entry.name), replacement: replacement?.name,
      usesReserve: own.souls != null && walletCost > Math.max(0, own.souls - own.reserve),
      entries: [...own.itemEntries.filter(entry => !drop.has(entry.key)), item]};
  }

  function* simulateSet(prepared, own, entries) {
    const effects = entries.map(item => modelEffects.get(item.key) ?? baseItemEffect(item));
    const results = [];
    for (const {scenario,timeline} of prepared) {
      results.push(simulateFight(scenario, own, effects, timeline));
      yield;
    }
    return results;
  }

  function totalOffense(entries) {
    const stats = offensiveStats(null);
    const bonus = investmentBonuses(entries, catalog.metadata.investment);
    stats.weaponInvestment = bonus.weapon;
    stats.spiritInvestment = bonus.spirit;
    stats.vitality = bonus.vitality;
    for (const item of entries) {
      for (const [stat, value] of Object.entries(offensiveStats(item))) stats[stat] += value;
    }
    stats.fireRate = Math.min(200, stats.fireRate);
    return stats;
  }

  function outputAdjustment(entries, current, minute) {
    const changed = totalOffense(entries);
    // Measure counter utility over an equal category investment. The bonus
    // common to all alternatives is held fixed. Selling across a threshold
    // still removes the bonus from the replacement loadout.
    const delta = stat => Math.min(0,changed[stat]-current[stat]);
    const ratio = (base, stat, factor = 1, bonus = 0) => (base + (changed[stat]+bonus)*factor) / (base + current[stat]*factor);
    return {vitality:Math.min(current.vitality,changed.vitality),
      spiritDelta:changed.spiritPower-current.spiritPower+delta('spiritInvestment'),
      bullet: ratio(100 + current.weaponInvestment, 'weaponDamage', 1, delta('weaponInvestment')) * ratio(100, 'fireRate'),
      spirit: ratio(25 + minute * .6 + current.spiritInvestment * 1.25, 'spiritPower', 1.25, delta('spiritInvestment')), melee: ratio(100, 'meleeDamage')};
  }

  function sourcesIn(scenario) {
    return scenario.contributors ?? [...new Set(scenario.events.flatMap(event =>
      [event.source, event.targetSource].filter(source => source?.startsWith('enemy:'))))];
  }

  function outcomeTrace(result) {
    const {health, maxHealth, alive, escaped, engagementEnd, survivalStatus, protection, damageDealt, damageTaken,
      controlSeconds, actionBlockedSeconds, healing, healingDenied, allyHealth, actions, buildup} = result;
    return {health, maxHealth, alive, escaped, engagementEnd, survivalStatus, protection, damageDealt, damageTaken,
      controlSeconds, actionBlockedSeconds, healing, healingDenied, allyHealth, actions, buildup};
  }

  function purchaseRow(item, mode, confidence, combatScore, survivalGain=0) {
    const prediction = fullAdjustment(mode.prediction,survivalGain);
    const buyer = mode.buyer;
    const scoreExact = clampPoints(combatScore * buyer.factor * (prediction?.factor ?? 1) * (mode.allyCoverage?.factor ?? 1)
      * (mode.history?.timing ?? 1) * (mode.history?.sequence ?? 1));
    return {
      key:item.key, name:item.name, nameRu:item.nameRu, cost:item.cost, netCost:mode.netCost,
      history:mode.history, prediction, allyCoverage:mode.allyCoverage,
      score:Math.round(scoreExact), scoreExact, combatScore, buyer, walletCost:mode.walletCost, usesReserve:mode.usesReserve,
      status:mode.status, upgradeFrom:mode.consumed, replacement:mode.replacement, confidence,
    };
  }

  function summarizeRuns(runs, baseline, scenarios, own, item, mode, eventSources, confidence, review, focusSource) {
    const successfulActions = new Map();
    let survivalGain = 0, positiveProbability = 0;
    const watchesBuildup = modelEffects.get(item.key)?.offense?.kind === 'contact-buildup';
    let activationMass = 0, eligibleMass = 0, timingSum = 0;
    const helpedHeroes = new Set();
    const outcomes = runs.map((result, index) => {
      const scenario = scenarios[index];
      const {probability, importance} = scenario;
      const candidate = fightOutcome(result, own, scenario, baseline[index].healthReference);
      const base = baseline[index].outcome;
      const gain = candidate - base;
      survivalGain += probability * (Number(result.alive) - Number(baseline[index].alive));
      if (gain > 1e-8) positiveProbability += probability;
      if (watchesBuildup) {
        eligibleMass += probability;
        const proc = result.actions.find(action => action.item === item.key && action.type === 'buildup-applied' &&
          (!focusSource || action.source === focusSource));
        if (proc) {
          activationMass += probability;
          timingSum += probability * proc.seconds;
        }
      }
      for (const action of result.actions ?? []) {
        if (action.item !== item.key || action.type === 'parry-attempt' || action.success === false) continue;
        const key = `${action.type}:${action.source ?? ''}`;
        const entry = successfulActions.get(key) ?? {type: action.type, source: action.source, ability: action.ability, weight: 0};
        entry.weight += probability;
        successfulActions.set(key, entry);
      }
      const sources = scenario.summarySources;
      if (gain > 1e-8 && importance > 0 && probability > 0) {
        for (const source of scenario.focusSource ? [scenario.focusSource] : sources) {
          helpedHeroes.add(eventSources.get(source) ?? source);
        }
      }
      const abilities = scenario.summaryAbilities;
      const outcome = {id: scenario.id, probability, importance, candidate, baseline: base, gain,
        points: 100 * gain * probability * importance, sources: sources.map(source => eventSources.get(source) ?? source), abilities};
      if (review) review.push({...outcome, before:baseline[index].trace, after:outcomeTrace(result)});
      return outcome;
    });
    const scoreExact = scoreScenarios(outcomes);
    const net = outcomes.reduce((sum, outcome) => sum + outcome.points, 0);
    const actions = [...successfulActions.values()].sort((a, b) => b.weight - a.weight).slice(0, 4)
      .map(({type, source, weight, ability}) => ({type, source, ability, hero: eventSources.get(source), expectedCount: rounds(weight, 3)}));
    return {
      ...purchaseRow(item, mode, confidence, scoreExact, rounds(survivalGain * 100)),
      net, survivalGain: rounds(survivalGain * 100), positiveProbability, actions,
      helpedHeroes: [...helpedHeroes],
      ...(watchesBuildup ? {buildup:{
        required:!modelEffects.get(item.key).offense.spiritPenalty,
        activationShare:eligibleMass ? activationMass / eligibleMass : 0,
        seconds:activationMass ? rounds(timingSum / activationMass, 2) : null,
      }} : {}),
      scenarioImpacts: outcomes.filter(outcome => Math.abs(outcome.points) > 1e-8)
        .sort((a, b) => Math.abs(b.points) - Math.abs(a.points)).slice(0, 4),
      limitations: modelEffects.get(item.key)?.limitations ?? [],
    };
  }

  function compareItems(a, b) {
    return b.scoreExact - a.scoreExact || a.netCost - b.netCost ||
      (b.positiveProbability ?? 0) - (a.positiveProbability ?? 0) || compareKeys(a.key, b.key);
  }

  function* rankViews(scenarios, own, candidates, threatModel, confidence, allyResponses, review, context, coverage) {
    const threats = threatModel.enemies;
    const views = [{scenarios, rows: [], enemies:threats, focusSource:undefined},
      ...threats.map(enemy => ({...forHero(scenarios, enemy.source), rows: [], enemies:[enemy], focusSource:enemy.source}))];
    if (!scenarios.length) return views;
    const enemyHealth = Object.fromEntries(threats.map(enemy => [enemy.source,
      {health: enemy.health, maxHealth: enemy.maxHealth, resistances: enemy.resistances}]));
    for (const view of views) {
      for (const scenario of view.scenarios) {
        scenario.summarySources = sourcesIn(scenario);
        scenario.summaryAbilities = [...new Set(scenario.events.filter(event => event.kind === 'attack' && event.ability && !event.approximateKit)
          .map(event => event.ability))].slice(0, 4);
      }
    }
    const prepared = scenarios.map(scenario => ({
      scenario:{...scenario, allyHealth:scenario.allyHealth ?? own.allyHealth, enemyHealth, allyResponses},
      timeline:prepareTimeline(scenario),
    }));
    const currentOffense = totalOffense(own.itemEntries);
    const baselineBuyer = confidence === 'synthetic' ? {...own,investmentHealth:own.baseHealth * currentOffense.vitality / 100} : own;
    const initial = yield* simulateSet(prepared, baselineBuyer, own.itemEntries);
    const baseline = initial.map((result, index) => ({
      outcome:fightOutcome(result, own, scenarios[index], result.startingMaxHealth), healthReference:result.startingMaxHealth,
      alive:result.alive, trace:review ? outcomeTrace(result) : undefined,
    }));
    yield;
    for (const view of views) view.baseline = view.indexes?.map(index => baseline[index]) ?? baseline;
    const eventSources = new Map(threats.map(enemy => [enemy.source, enemy.hero]));
    for (const item of candidates.filter(item => !own.itemEntries.some(entry => entry.key === item.key))) {
      const mode = purchase(item, own);
      if (timeline && (confidence === 'synthetic' || modelEffects.get(item.key)?.defense?.kind === 'death-immunity')) mode.history = timingFit(timeline,own,threatModel.minute,item);
      if (context) mode.prediction = predictPurchase(purchaseModel,context,item,mode);
      mode.allyCoverage = coverage[responseKind(item)];
      const effect = modelEffects.get(item.key);
      const fitFor = view => buyerFit(item, effect, threatModel.own, threatModel.minute, mode,
        confidence === 'synthetic' || effect.defense?.kind === 'death-immunity' ? view.enemies : []);
      const defense = effect.defense;
      if (defense?.kind === 'death-immunity') {
        for (const view of views) {
          mode.buyer = fitFor(view);
          const matchup = cheatDeathMatchup(own, view.enemies, defense.duration);
          const row = {...purchaseRow(item, mode, 'kit-matchup', matchup.score), matchup, actions:[], scenarioImpacts:[]};
          view.rows.push(row);
          if (review && !view.indexes) review.push({key:row.key, score:row.score, scoreExact:row.scoreExact, matchup, outcomes:[]});
        }
        yield;
        continue;
      }
      const adjusted = {...own, outputAdjustment: outputAdjustment(mode.entries, currentOffense, threatModel.minute)};
      if (confidence === 'synthetic') adjusted.investmentHealth = own.baseHealth * adjusted.outputAdjustment.vitality / 100;
      const runs = yield* simulateSet(prepared, adjusted, mode.entries);
      for (const view of views) {
        if (!view.scenarios.length) continue;
        const outcomes = review && !view.indexes ? [] : undefined;
        mode.buyer = fitFor(view);
        const row = summarizeRuns(view.indexes?.map(index => runs[index]) ?? runs,
          view.baseline, view.scenarios, own, item, mode, eventSources, confidence, outcomes, view.focusSource);
        view.rows.push(row);
        if (outcomes) review.push({key:row.key, score:row.score, scoreExact:row.scoreExact, net:row.net, outcomes});
      }
      yield;
    }
    for (const view of views) view.rows.sort(compareItems);
    return views;
  }

  function usable(items, budget, count, currentOnly) {
    // Keep an unusual answer when it prevents a meaningful share of deaths,
    // or when it actually interrupts a named ability in these scenarios.
    const justified = item => !item.buyer.rare || item.survivalGain >= 15 ||
      item.actions.some(action => ['threat-stopped','escape-stopped'].includes(action.type) && action.ability);
    return items.filter(item => justified(item) && item.netCost <= budget && item.scoreExact >= .1 && item.status !== 'slot-blocked' &&
      (!item.buildup?.required || item.buildup.activationShare > 0) && (!currentOnly || item.status === 'available')).slice(0, count);
  }

  function forHero(scenarios, source) {
    const indexes = scenarios.flatMap((scenario, index) =>
      (scenario.focusSource ? scenario.focusSource === source : sourcesIn(scenario).includes(source)) ? [index] : []);
    const included = indexes.map(index => scenarios[index]);
    const mass = included.reduce((sum, scenario) => sum + scenario.probability, 0);
    return {mass, indexes, scenarios: mass > 0 ? included.map(scenario => ({...scenario, probability: scenario.probability / mass})) : []};
  }

  function* analyzeIncrementally(input, {review: includeReview = false, telemetry: includeTelemetry = false,
    teamLimit = 10, prediction = true} = {}) {
    const snapshot = normalizeSnapshot(input);
    const {own, calibration, enemies} = snapshot;
    const availableCandidates = snapshot.candidates ?? supported;
    const heroKey = lookup(heroes, own.hero).key;
    const candidates = availableCandidates.filter(item => modelEffects.get(item.key) && !item.disabledOnHeroes?.includes(heroKey));
    const unsupported = availableCandidates.filter(item => !modelEffects.get(item.key)).map(item => item.name);
    const unknownOwn = own.itemEntries.filter(item => !modelEffects.get(item.key)).map(item => item.name);
    const threats = buildThreats(snapshot, catalog, baseHeroes);
    const generated = [];
    if (enemies.length && !snapshot.scenarios) {
      yield;
      for (const scenario of generateScenariosIncrementally(snapshot, threats)) {
        generated.push(scenario);
        yield;
      }
    }
    const scenarios = scenarioProbabilities(!enemies.length ? [] : snapshot.scenarios ?? generated, snapshot, !!snapshot.scenarios);
    const confidence = snapshot.scenarios ? 'requested-scenarios' : 'synthetic';
    const responses = snapshot.encounter.allyResponses;
    const reviewRows = includeReview ? [] : undefined;
    const context = compatible && prediction && confidence === 'synthetic' && own.itemEntries.length &&
      snapshot.minute >= 1 && snapshot.minute <= 50 ?
      purchaseContext(own,enemies.map(e => ({hero:e.hero,itemEntries:e.ageSeconds >= 180 ? [] :
        e.items.map(name => lookup(items,name))})),snapshot.allies,snapshot.minute) : undefined;
    const coverage = coverageFor(snapshot.allies,responses);
    const [teamView, ...heroViews] = yield* rankViews(scenarios, own, candidates, threats, confidence, responses, reviewRows, context, coverage);
    const team = teamView.rows;
    const byBudget = Object.fromEntries(snapshot.budgets.map(budget => [budget, {
      team: usable(team, budget, teamLimit, false), buyNow: usable(team, budget, 10, true),
    }]));
    const planned = defaultBudget(own,snapshot.minute);
    const autoBudget = snapshot.budgets.find(b => b >= planned && byBudget[b].team.length) ?? 6400;
    const byHero = enemies.map((enemy, index) => {
      const conditioned = heroViews[index];
      // Generated fights use their primary opponent. Manual combos retain each
      // explicit participant and still contribute just once to the team view.
      return {slot: enemy.slot, hero: enemy.hero, encounterProbability: conditioned.mass,
        byBudget: Object.fromEntries(snapshot.budgets.map(budget =>
        [budget, usable(conditioned.rows, budget, 4, false)]))};
    });
    const result = {
      version: 2, clientCatalog: catalog.metadata.clientVersion, phase: snapshot.phase, minute: snapshot.minute,
      own: {hero: own.hero, role: own.role, style: threats.own.style, distance: own.distance, healthEstimated: own.healthEstimated},
      inputs: confidence, calibration, scenarioCount: scenarios.length, threats: threats.enemies,
      encounterProbability: scenarios.reduce((sum, scenario) => sum + scenario.probability, 0),
      threatSummary: threats.team, deathHistory:threats.deathHistory, assumptions: threats.assumptions,
      coverage: {items: supported.map(item => item.name), rules: MODEL_COVERAGE},
      missing: {unsupported, unknownOwn, enemyItems: enemies.filter(enemy => enemy.unknownItems.length)
        .map(enemy => ({slot: enemy.slot, items: enemy.unknownItems}))},
      team, byBudget, byHero, autoBudget,
    };
    if (includeTelemetry) {
      const scoreRows = rows => rows.map(row => [
        row.key, row.score, Math.round(row.scoreExact * 1000) / 1000, row.netCost, row.status,
      ]);
      result.telemetry = {team:scoreRows(team), bySlot:heroViews.map(view => scoreRows(view.rows))};
    }
    if (reviewRows) {
      const reviews = new Map(reviewRows.map(row => [row.key, row]));
      result.review = {scenarios, items:team.map(row => reviews.get(row.key)),
        quietProbability:clamp01(1 - result.encounterProbability)};
    }
    return result;
  }

  function analyzeMatch(input, options) {
    const work = analyzeIncrementally(input, options);
    let step = work.next();
    while (!step.done) step = work.next();
    return step.value;
  }

  return {analyzeMatch, analyzeIncrementally, normalizeSnapshot};
}
