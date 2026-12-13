// Deterministic, cue-driven offline counterfactual simulator. No game/control APIs.
// Inputs are replay-like opportunity events, not an omniscient action policy.
import {MODEL_COVERAGE, compareKeys} from './mechanics.mjs';

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(x) ? x : lo));
const finite = (x, fallback = 0) => Number.isFinite(x) ? x : fallback;
const EPS = 1e-8;
const blocking = new Set(['stun', 'sleep', 'fear', 'suppression', 'unknown', 'item-lock']);
const reactive = new Set(['stun', 'chain', 'root', 'immobilize', 'sleep', 'silence']);
const automatic = new Set([...reactive, 'fear']);
const unstoppable = new Set([...automatic, 'disarm']);
const retreatControls = new Set(['stun', 'sleep', 'fear', 'suppression', 'unknown', 'chain', 'root', 'immobilize']);
const retreatAction = {key:'base-retreat', name:'Retreat'};
const usesGun = event => !event.disarmImmune && (event.delivery === 'gun' || event.applicationDelivery === 'gun') &&
  (!event.abilityDamage || event.requiresWeapon === true);
const ordinaryShot = event => usesGun(event) && event.channel === 'bullet' && !event.weaponProc;
const newAbility = event => event.delivery === 'ability' || event.abilityCast === true ||
  event.delivery === 'spirit' && !!event.ability && !event.approximateKit && !event.applicationDelivery;
const castTime = event => event.castTime ?? (event.channeling ? event.sequenceStart : undefined) ??
  Math.max(0, event.time - finite(event.cueLead));

export function coveredSeconds(intervals) {
  intervals.sort((a, b) => a[0] - b[0]);
  let seconds = 0, end = -Infinity;
  for (const [start, stop] of intervals) {
    seconds += Math.max(0, stop - Math.max(start, end));
    end = Math.max(end, stop);
  }
  return seconds;
}

/** @typedef {{item: {key:string, name:string}, definition: {damagePenalty:number, healingPenalty:number},
 * source:string, started:number, until:number, checkedAfterExpiry?:boolean}} DeathProtection */

// Acklam inverse-normal approximation. event.roll is a common-random-number
// reaction quantile shared across baseline and candidate runs, never Math.random.
function normalQuantile(p) {
  p = clamp(p, 1e-6, 1 - 1e-6);
  const a = [-39.6968302866538, 220.946098424521, -275.928510446969, 138.357751867269, -30.6647980661472, 2.50662827745924];
  const b = [-54.4760987982241, 161.585836858041, -155.698979859887, 66.8013118877197, -13.2806815528857];
  const c = [-.00778489400243029, -.322396458041136, -2.40075827716184, -2.54973253934373, 4.37466414146497, 2.93816398269878];
  const d = [.00778469570904146, .32246712907004, 2.445134137143, 3.75440866190742];
  const poly = (v, x) => v.reduce((s, coefficient) => s * x + coefficient, 0);
  if (p < .02425) { const q = Math.sqrt(-2 * Math.log(p)); return poly(c, q) / (poly(d, q) * q + 1); }
  if (p > .97575) { const q = Math.sqrt(-2 * Math.log(1 - p)); return -poly(c, q) / (poly(d, q) * q + 1); }
  const q = p - .5, r = q * q;
  return poly(a, r) * q / (poly(b, r) * r + 1);
}

export function reactionDelay(own, event = {}) {
  const reaction = own.reaction || {};
  const median = Math.max(0, finite(reaction.median, .25));
  const sigma = Math.max(0, finite(reaction.sigma, .25));
  // Anticipation means preparedness after a visible cue; it cannot create a cue
  // or act before it. This intentionally does not model guessed instant grabs.
  return median * Math.exp(sigma * normalQuantile(finite(event.roll, .5))) *
    (1 - clamp(finite(reaction.anticipation), 0, .75));
}

function cueDetected(event) {
  const reliability = clamp(finite(event.cueReliability, 1), 0, 1);
  const roll = clamp(finite(event.cueRoll, (finite(event.roll, .5) + .38196601125) % 1), 0, 1);
  return reliability >= 1 || reliability > 0 && roll < reliability;
}

const priority = {expiry:0, cue:1, action:2, event:3, 'decay-tick':3, 'periodic-damage':3, 'nova-tick':3, contact:4, escape:5, 'escape-opportunity':5};
const nextFirst = (a, b) => a.time - b.time || priority[a.type] - priority[b.type] || a.sequence - b.sequence;

// Each loadout consumes a private copy. Timed attacks and cues stay identical.
export function prepareTimeline(scenario) {
  const sorted = scenario.events.map((event, index) => ({event, time:event?.time, index}))
    .sort((a, b) => a.time - b.time || a.index - b.index);
  const escapeRoll = finite(scenario.escapeRoll,
    finite(sorted.find(({event}) => Number.isFinite(event?.escapeRoll))?.event.escapeRoll, .5));
  const horizon = Number.isFinite(scenario.duration) ? Math.max(0, scenario.duration) :
    sorted.reduce((latest, {time}) => Math.max(latest, finite(time)), 0);
  const queue = [];
  function push(time, type, data, index) {
    queue.push({time, type, data, index, sequence:queue.length});
  }
  for (const {event, time, index} of sorted) {
    if (!Number.isFinite(time) || time < 0 || time > horizon) continue;
    if (event.kind === 'attack' && Number.isFinite(event.cueLead) && event.cueLead >= 0) push(Math.max(0, time - event.cueLead), 'cue', event);
    push(time, 'event', event, index);
  }
  queue.sort((a, b) => nextFirst(b, a));
  return {queue, escapeRoll, horizon};
}

export function simulateFight(scenario, own, effects = [], prepared) {
  if (!scenario || !Array.isArray(scenario.events)) throw new TypeError('scenario.events must be an array');
  if (!(own?.maxHealth > 0)) throw new TypeError('own.maxHealth must be positive');
  const reasons = new Set(MODEL_COVERAGE.uncertainty);
  const unique = new Map();
  for (const descriptor of effects.filter(Boolean)) {
    if (!descriptor.key || unique.has(descriptor.key)) continue;
    unique.set(descriptor.key, descriptor);
    for (const reason of descriptor.limitations || []) reasons.add(`${descriptor.name}: ${reason}`);
  }
  const items = [...unique.values()].sort((a, b) => compareKeys(a.key, b.key))
    .map(effect => ({...effect, ready: finite(own.cooldowns?.[effect.key]), pending: false, history: []}));
  const passive = items.map(item => item.passive || {});
  const baseHealth = clamp(finite(own.baseHealth, own.maxHealth), 0, own.maxHealth);
  const bonusHealth = passive.reduce((sum, p) => sum + finite(p.health) + baseHealth * finite(p.baseHealthRatio), finite(own.investmentHealth));
  const regen = passive.reduce((sum, p) => sum + finite(p.regen), finite(own.regen));
  const startingMaxHealth = own.maxHealth + bonusHealth;
  let maxHealth = startingMaxHealth;
  const initialHealth = clamp(finite(own.health, own.maxHealth), 0, own.maxHealth);
  let health = initialHealth > 0 ? clamp(initialHealth + bonusHealth, 0, maxHealth) : 0;
  const allyMax = Math.max(1, finite(scenario.allyMaxHealth, own.allyMaxHealth || own.maxHealth));
  let allyHealth = clamp(finite(scenario.allyHealth, allyMax), 0, allyMax);
  let now = 0, damageTaken = 0, damageDealt = 0, healing = 0, healingDenied = 0, allyHealing = 0, deathAt = Infinity;
  let parryReady = 0, parry = null, sequence = 0;
  /** @type {DeathProtection | undefined} */
  let deathProtection;
  let escaped = false, escapeAt = Infinity, retreat = null;
  const routes = own.escapeRoutes ?? (own.escape?.ready || Number.isFinite(own.escape?.readyAt) ? [own.escape] : []);
  const usedRoutes = new Set();
  const neutralized = new Map(), stolenHealth = new Map();
  const outgoingPenalties = new Map(), ongoingDamage = new Map(), spiritWindows = new Map();
  const contactItems = items.filter(item => ['contact-buildup','bullet-resistance-stacks','melee-spirit-steal'].includes(item.offense?.kind));
  for (const item of contactItems) {
    item.buildup = new Map();
    item.immunity = new Map();
    item.peakBuildup = 0;
  }
  const outOfReach = new Map();
  const enemyStops = new Map(), enemyModifiers = new Map(), attemptedAllyResponses = new Set();
  const controls = [], debuffs = new Map(), removed = new Set(), blockedImpacts = new Set(), shields = [], buffs = [], antiheal = new Map();
  const enemyHealth = new Map(Object.entries(scenario.enemyHealth || {}).map(([key, value]) => {
    const max = Math.max(0, typeof value === 'number' ? value : finite(value?.maxHealth, value?.health || 0));
    return [key, {maxHealth: max, health: clamp(typeof value === 'number' ? value : finite(value?.health, max), 0, max),
      resistances: value?.resistances ?? {}}];
  }));
  const actions = [];
  const initialAllyHealth = allyHealth;
  // Keep the original index for ordering ties and distinguishing unnamed controls.
  const {escapeRoll, horizon, queue:initialQueue} = prepared ?? prepareTimeline(scenario);
  const queue = initialQueue.slice();
  sequence = queue.length;
  function push(time, type, data, index) {
    const entry = {time: Math.max(0, time), type, data, index, sequence: sequence++};
    let start = 0, end = queue.length;
    while (start < end) {
      const mid = (start + end) >>> 1;
      if (nextFirst(queue[mid], entry) > 0) start = mid + 1;
      else end = mid;
    }
    queue.splice(start, 0, entry);
  }
  const act = (item, type, target, source, extra = {}) => {
    const action = {time: now, item: item?.key || 'base-parry',
      name: item?.name || 'Ordinary melee parry', type, target, source: source || '', ...extra};
    actions.push(action);
    return action;
  };
  const activeControls = target => controls.filter(control => control.target === target && control.end > now + EPS);
  const canAct = () => health > 0 && !activeControls('self').some(control => blocking.has(control.kind)) &&
    !buffs.some(buff => buff.kind === 'invulnerability' && buff.until > now);
  const ready = item => item && !item.pending && item.ready <= now + EPS;
  const cooldown = definition => Math.max(0, definition.cooldown * (1 - clamp(finite(own.itemCooldownReduction), 0, 1)));
  const effectKey = event => event.effectId || (event.ability ? `${event.source || event.hero}:${event.ability}` : null);
  const recipient = event => event.targetSource || event.affectedSource ||
    (event.target === 'enemy' && event.kind === 'heal' ? event.source : null) || 'enemy';
  const distance = event => Number.isFinite(event.distance) ? event.distance :
    ({close: 12, mid: 25, long: 40}[own.distance] || (Number.isFinite(own.distance) ? own.distance : Infinity));
  const auras = items.filter(item => item.offense?.kind === 'fire-slow-aura');
  const deflector = items.find(item => item.defense?.kind === 'bullet-deflection');
  const retaliator = items.find(item => item.passive?.retaliation);
  const nova = items.find(item => item.defense?.kind === 'healing-nova');
  const returnFire = items.find(item => item.defense?.kind === 'return-fire');
  let allyDistance = Infinity;
  const piercer = items.find(item => item.offense?.kind === 'armor-piercer');
  function setEnemyModifier(target, item, definition) {
    const active = enemyModifiers.get(target) ?? new Map();
    active.set(item.key, {...definition, item, until:now + definition.duration});
    enemyModifiers.set(target, active);
  }
  function modifiers(target, range) {
    const active = [...(enemyModifiers.get(target)?.values() ?? [])].filter(value => value.until > now);
    for (const item of auras) {
      const aura = item.offense;
      if (range > aura.range) continue;
      const multiplier = enemyHealth.size === 1 ? aura.singleTarget : 1;
      active.push({item, fireSlow:aura.fireSlow * multiplier, bullet:aura.bullet * multiplier});
    }
    return active;
  }
  function weaponEffectiveness(event) {
    const {start, end, minimum} = own.weaponFalloff ?? {start:20, end:50, minimum:.1};
    return 1 - (1 - minimum) * clamp((distance(event) - start) / (end - start), 0, 1);
  }
  function endedSource(event) {
    const death = neutralized.get(event.source);
    return death !== undefined && !((event.persistsAfterCaster || event.application === false) &&
      finite(event.appliedAt, event.time) <= death);
  }
  const controlKind = event => event.controlType || 'unknown';
  const qualifiesCleanse = effect => effect.cleanseable === true && !effect.ultimate && effect.end > now;
  const protectedFromDeath = () => deathProtection?.until > now + EPS;
  const hasCleanse = (target, nonStun = false) => [...debuffs.values()].some(effect => effect.target === target && qualifiesCleanse(effect) &&
    (!nonStun || !blocking.has(effect.kind)));

  function advance(time) {
    const elapsed = Math.max(0, time - now);
    if (health > 0 && regen > 0) {
      const protectedTime = deathProtection ? Math.max(0, Math.min(time, deathProtection.until) - now) : 0;
      const gained = Math.min(maxHealth - health, (elapsed - protectedTime * (deathProtection?.definition.healingPenalty ?? 0)) * regen);
      health += gained; healing += gained;
    }
    now = time;
  }

  function resistance(channel) {
    let multiplier = 1 - clamp(finite(own.resistances?.[channel]), -1, 1);
    for (const p of passive) {
      const lowHealthBonus = p.lowHealth?.channel === channel && health / maxHealth < p.lowHealth.below ? p.lowHealth.resistance : 0;
      multiplier *= 1 - clamp(finite(p.resistances?.[channel]) + lowHealthBonus, 0, 1);
    }
    if (channel === 'bullet') for (const item of contactItems) {
      if (item.armor?.until > now) multiplier *= 1 - item.armor.resistance;
    }
    for (const buff of buffs) if (buff.until > now && (!buff.start || buff.start <= now) && buff.channel === channel && buff.resistance) multiplier *= 1 - buff.resistance;
    return multiplier;
  }

  function heal(target, amount, item, source) {
    if (target === 'self') {
      if (health <= 0) return 0;
      const penalty = protectedFromDeath() ? deathProtection.definition.healingPenalty : 0;
      const actual = Math.min(maxHealth - health, Math.max(0, amount) * Math.max(0, finite(own.healingMultiplier, 1)) * (1 - penalty));
      health += actual; healing += actual;
      if (item && actual) act(item, 'heal', target, source, {amount: actual});
      return actual;
    }
    if (target === 'ally' && allyHealth > 0) {
      const actual = Math.min(allyMax - allyHealth, Math.max(0, amount));
      if (item && actual) act(item, 'heal-ally', target, source, {amount:actual});
      allyHealth += actual; allyHealing += actual; return actual;
    }
    return 0;
  }

  function damageEnemy(target, amount, channel, nonlethal = false, range = Infinity, bypass = 0) {
    const enemy = enemyHealth.get(target);
    if (channel) {
      const vulnerability = modifiers(target, range).reduce((max, value) => Math.max(max, finite(value[channel])), 0);
      const resistance = clamp(finite(enemy?.resistances[channel]) - vulnerability, -.95, .95);
      if (bypass && resistance > 0) act(piercer, 'armor-pierced', 'enemy', target, {amount:amount * resistance * bypass});
      amount *= 1 - resistance + Math.max(0, resistance) * bypass;
    }
    const available = enemy ? Math.max(0, enemy.health - Number(nonlethal)) : Infinity;
    const actual = Math.min(available, Math.max(0, amount));
    if (enemy) enemy.health -= actual;
    if (enemy && enemy.health <= 0 && actual > 0) {
      neutralized.set(target, now);
      for (const effect of antiheal.get(target) ?? []) {
        if (effect.onDeathHeal > 0 && effect.until > now) heal('self', effect.onDeathHeal, effect.item, target);
      }
      if (protectedFromDeath()) act(deathProtection.item, 'finish-during-protection', 'enemy', target);
    }
    damageDealt += actual;
    return actual;
  }

  function siphon(item, event, target) {
    const enemy = enemyHealth.get(target);
    if (!enemy || enemy.health <= 0 || !ready(item) || event.abilityDamage ||
        event.delivery !== 'gun' || event.channel !== 'bullet' || event.bulletContact === false) return;
    const {offense} = item;
    const amount = Math.min(enemy.maxHealth - 1, enemy.maxHealth * offense.share * weaponEffectiveness(event));
    if (!(amount > 0)) return;
    item.ready = now + cooldown(offense);
    damageEnemy(target, amount);
    enemy.maxHealth -= amount;
    maxHealth += amount;
    health = Math.min(maxHealth, health + amount);
    const transfer = {amount:(stolenHealth.get(target)?.amount ?? 0) + amount, until:now + offense.duration};
    stolenHealth.set(target, transfer);
    push(transfer.until, 'expiry', {target, transfer});
    act(item, 'health-stolen', 'enemy', target, {amount, until:transfer.until});
  }

  function expireSiphon({target, transfer}) {
    if (stolenHealth.get(target) !== transfer) return;
    stolenHealth.delete(target);
    const enemy = enemyHealth.get(target);
    enemy.maxHealth += transfer.amount;
    if (enemy.health > 0) enemy.health = Math.min(enemy.maxHealth, enemy.health + transfer.amount);
    maxHealth -= transfer.amount;
    health = Math.min(maxHealth, health);
  }

  function applyBuildup(item, target, definition, effectiveness) {
    if (definition.immunity != null) {
      const until = now + definition.duration;
      item.immunity.set(target, until + definition.immunity);
      enemyStops.set(target, [...(enemyStops.get(target) ?? []), {item, kind:'silence', start:now, until}]);
      return;
    }
    if (definition.outgoingPenalty) {
      const prior = outgoingPenalties.get(target);
      const duration = Math.max(definition.duration * effectiveness, (prior?.until ?? now) - now);
      outgoingPenalties.set(target, {item, until:now + duration, reduction:definition.outgoingPenalty});
      applyAntiheal(item, target, {...definition, duration}, false);
      return;
    }
    applyAntiheal(item, target, definition, false);
    keepPeriodicDamage(item, target, definition);
  }

  function keepPeriodicDamage(item, target, definition) {
    const key = `${item.key}/${target}`;
    const prior = ongoingDamage.get(key);
    if (prior?.until > now) {
      prior.until = now + definition.duration;
      return;
    }
    const timer = {item, definition, until:now + definition.duration};
    ongoingDamage.set(key, timer);
    push(now + definition.tickInterval, 'periodic-damage', {key, target, timer});
  }

  function spiritBurn(item, target, damage) {
    const targetHealth = enemyHealth.get(target);
    if (!targetHealth || targetHealth.health <= 0) return;
    const rule = item.offense;
    const key = `${item.key}/${target}`;
    const history = spiritWindows.get(key) ?? {ready:0, hits:[]};
    spiritWindows.set(key, history);
    if (history.ready > now) return;
    history.hits = history.hits.filter(hit => hit.time >= now - rule.window);
    history.hits.push({time:now, damage});
    if (history.hits.reduce((sum, hit) => sum + hit.damage, 0) < rule.threshold) return;
    history.ready = now + rule.immunity;
    history.hits = [];
    applyAntiheal(item, target, rule, false);
    const amount = damageEnemy(target, rule.explosion, 'spirit');
    act(item, 'spirit-burn', 'enemy', target, {amount, until:now + rule.duration});
    keepPeriodicDamage(item, target, rule);
  }

  function contact(event) {
    if (outOfReach.get(recipient(event)) > now) return;
    if (!contactItems.length || escaped || retreat || !canAct() || event.abilityDamage) return;
    const bullet = event.delivery === 'gun' && event.bulletContact !== false;
    const melee = event.delivery === 'melee';
    if ((!bullet && !melee) || bullet && activeControls('self').some(control => control.kind === 'disarm')) return;
    const target = recipient(event);
    const enemy = enemyHealth.get(target);
    if ((enemy && enemy.health <= 0) || !event.targetSource) return;
    const effectiveness = clamp(finite(event.contactEffectiveness, 1), 0, 1) * (bullet ? weaponEffectiveness(event) : 1);
    if (effectiveness <= 0) return;
    const cadence = Math.max(.3, finite(own.weaponCadence?.maxShotsPerSecond, 6));
    for (const item of contactItems) {
      const definition = item.offense;
      if (melee && !definition.supportsMelee) continue;
      if (definition.kind === 'bullet-resistance-stacks') {
        const stacks = Math.min(definition.maximum, 1 + (item.armor?.until > now ? item.armor.stacks : 0));
        item.armor = {stacks, until:now + definition.duration, resistance:Math.min(.95, stacks * definition.perStack)};
        continue;
      }
      if (definition.kind === 'melee-spirit-steal') {
        if (!melee || !ready(item)) continue;
        item.ready = now + cooldown(definition);
        const strength = event.heavyMelee === true ? 1 : definition.lightMultiplier;
        const amount = damageEnemy(target, definition.damage * strength, 'spirit');
        setEnemyModifier(target, item, {duration:definition.duration, spirit:definition.spirit * strength,
          powerLoss:definition.powerLoss * strength});
        buffs.push({kind:'spirit-steal', until:now + definition.duration, channel:'spirit', resistance:definition.spiritGain * strength,
          spiritPower:definition.spiritPower * strength});
        act(item, 'spirit-stolen', 'enemy', target, {amount});
        continue;
      }
      if (definition.spiritPenalty) {
        setEnemyModifier(target, item, {spiritPenalty:definition.spiritPenalty, duration:definition.spiritDuration});
        if (item.immunity.get(target) > now) continue;
      }
      const current = outgoingPenalties.get(target);
      if (current?.item === item && current.until > now) {
        applyBuildup(item, target, definition, effectiveness);
        continue;
      }
      const before = item.buildup.get(target);
      const decay = before ? Math.max(0, now - before.time - definition.decayDelay) / Math.max(.1, definition.decaySeconds) : 0;
      // The catalogue describes fill duration. Normalize an effective full
      // trigger by base cadence, then apply falloff and partial hit strength.
      const gain = effectiveness / (Math.max(.1, definition.fillSeconds) * (cadence + 1));
      const remaining = Math.max(0, (before?.progress ?? 0) - decay);
      const firstHit = remaining > EPS ? before.firstHit : now;
      const progress = Math.min(1, remaining + gain);
      item.peakBuildup = Math.max(item.peakBuildup, progress);
      if (progress < 1 - EPS) {
        item.buildup.set(target, {progress, time:now, firstHit});
        continue;
      }
      item.buildup.delete(target);
      applyBuildup(item, target, definition, effectiveness);
      act(item, 'buildup-applied', 'enemy', target, {seconds:now - firstHit});
    }
  }

  function observeContact(event) {
    if ((event.target || 'self') !== 'self' || health <= 0) return;
    // The visible impact is separate evidence from an absent/unreliable advance
    // cue. It can provoke an active after latency even for cueReliability: 0.
    observeCue(event, true);
  }

  function addShield(item, target, definition) {
    const until = now + definition.duration;
    const window = act(item, 'barrier', target, '', {amount: definition.shield, until});
    shields.push({item, target, remaining: definition.shield, until, window});
  }

  function cleanse(target, nonStun = false, fromDeath = false) {
    let count = 0;
    for (const effect of debuffs.values()) {
      const allowed = fromDeath ? effect.cleanseable && effect.end > now && !['stun', 'suppression'].includes(effect.kind) :
        qualifiesCleanse(effect) && !(nonStun && blocking.has(effect.kind));
      if (effect.target !== target || !allowed) continue;
      effect.end = now; if (effect.id) removed.add(effect.id);
      for (const control of controls) if (control.effect === effect && control.end > now) control.end = now;
      count++;
    }
    return count;
  }

  function schedule(item, time, kind, event, target = 'self') {
    if (!ready(item)) return false;
    item.pending = true;
    push(time, 'action', {item, kind, event, target}); return true;
  }

  function stopsRetreat(control, route, castEnd) {
    return retreatControls.has(control.kind) || route.kind !== 'movement' &&
      (control.kind === 'mobility-lock' || control.kind === 'silence' && control.start <= castEnd + EPS);
  }

  function attemptEscape() {
    const planned = Number.isFinite(scenario.retreatAt) && now >= scenario.retreatAt - EPS;
    if ((!planned && !protectedFromDeath()) || retreat || escaped || health <= 0 ||
        buffs.some(buff => buff.kind === 'invulnerability' && buff.until > now)) return;
    const personalControls = activeControls('self');
    const options = routes.filter(route => !usedRoutes.has(route) && !personalControls.some(control => stopsRetreat(control, route, now)))
      .map(route => {
        const start = Math.max(now, finite(route.readyAt));
        const castEnd = start + finite(route.castTime);
        return {route, start, castEnd, finish:castEnd + finite(route.travelTime)};
      }).filter(({route, start, castEnd, finish}) => finish <= horizon + EPS && castEnd < (route.availableUntil ?? Infinity) &&
        (planned || start < deathProtection.until - EPS));
    options.sort((a, b) => a.finish - b.finish || finite(b.route.success, .5) - finite(a.route.success, .5));
    const option = options[0];
    if (!option || option.start > now + EPS) return;
    usedRoutes.add(option.route);
    retreat = {...option, protection:protectedFromDeath() ? deathProtection : null};
    act(retreat.protection?.item ?? retreatAction, 'retreat-started', 'self', retreat.protection?.source,
      {route:option.route.name ?? 'Escape', until:option.finish});
    push(option.finish, 'escape', retreat);
  }

  function finishEscape(attempt) {
    if (retreat !== attempt) return;
    const route = attempt.route;
    const blocked = controls.some(control => control.target === 'self' && control.start > attempt.start - EPS &&
      control.start <= now + EPS && control.end > control.start && stopsRetreat(control, route, attempt.castEnd));
    if (health <= 0) return failRetreat('died');
    if (blocked) return failRetreat('control');
    if (escapeRoll >= finite(route.success, .5)) return failRetreat('route-failed');
    retreat = null;
    escaped = true;
    escapeAt = now;
    act(attempt.protection?.item ?? retreatAction, attempt.protection ? 'escape-during-protection' : 'escape', 'self',
      attempt.protection?.source, {route:route.name ?? 'Escape', success:true, reason:'cover'});
  }

  function failRetreat(reason) {
    const attempt = retreat;
    retreat = null;
    if (reason === 'control' && attempt.route.kind === 'movement') usedRoutes.delete(attempt.route);
    act(attempt.protection?.item ?? retreatAction, 'retreat-failed', 'self', attempt.protection?.source,
      {route:attempt.route.name ?? 'Escape', success:false, reason});
  }

  function applyAllyResponses(event, kind, source = event.source) {
    for (const response of scenario.allyResponses ?? []) {
      if (response.kind !== kind || response.source !== source || attemptedAllyResponses.has(response) ||
          response.distance > response.range || response.alreadyReflected) continue;
      attemptedAllyResponses.add(response);
      if (finite(event.allyRoll, finite(scenario.allyRoll, (finite(event.roll, .5) + .217) % 1)) >= response.availability) continue;
      if (kind === 'interrupt') {
        const start = now + response.delay;
        enemyStops.set(source, [...(enemyStops.get(source) ?? []), {kind, start, until: start + response.duration,
          sequence: event.sequenceId, sequenceStart: event.sequenceStart ?? event.time}]);
      } else {
        const values = antiheal.get(source) ?? [];
        const start = now + response.delay;
        antiheal.set(source, [...values, {start, until: start + response.duration, reduction: response.reduction}]);
      }
    }
  }

  function observeCue(event, afterImpact = false) {
    if (endedSource(event) || blockedImpacts.has(event.requiresImpactId)) return;
    if ((event.channeling || event.airborne) && !event.controlImmune) applyAllyResponses(event, 'interrupt');
    if (event.target === 'enemy' || !health || (!afterImpact && !cueDetected(event))) return;
    const id = effectKey(event);
    if (id && removed.has(id) && !event.application) return;
    const target = event.target || 'self';
    const delay = reactionDelay(own, event);
    if (canAct()) for (const candidate of items) {
      const effect = candidate.offense;
      if (!effect || distance(event) > effect.range || event.controlImmune || event.existingDebuff === true) continue;
      const compatible = effect.kind === 'interrupt' && (event.channeling || event.airborne) ||
        effect.kind === 'mobility-lock' && (event.mobilityDependent || event.enemyHasMobility) ||
        (effect.kind === 'disarm' || effect.kind === 'fire-slow') && usesGun(event) ||
        effect.kind === 'silence' && (usesGun(event) || newAbility(event)) ||
        effect.kind === 'spirit-sap' && (event.channel === 'spirit' || newAbility(event)) ||
        effect.kind === 'curse' && (usesGun(event) || newAbility(event) || event.channeling);
      if (compatible) {
        const travel = effect.speed ? distance(event) / effect.speed : 0;
        schedule(candidate, now + delay + effect.castDelay + travel, effect.kind, event, 'enemy');
      }
    }
    if (!afterImpact && target === 'self' && event.parryable === true && canAct()) {
      const spell = event.channel !== 'melee';
      const item = spell ? items.find(candidate => candidate.defense?.kind === 'counterspell' && ready(candidate)) : null;
      if (!spell || item) {
        const window = spell ? item.defense.duration : finite(own.parryWindow, .5);
        const estimatedLead = Math.max(0, finite(event.cueExpectedLead));
        const activation = Math.max(now + delay, now + estimatedLead - window / 2);
        if (parryReady <= activation + EPS) {
          if (item) schedule(item, activation, 'counterspell', event);
          else push(activation, 'action', {kind: 'base-parry', event, target});
          return;
        }
      }
    }
    const item = items.find(candidate => ready(candidate) && (
      target === 'ally' ? ['divine-barrier','ward'].includes(candidate.defense?.kind) && distance(event) <= candidate.defense.range :
        candidate.defense?.kind === 'bullet-immunity' && event.channel === 'bullet' ||
        candidate.defense?.kind === 'return-fire' && candidate.defense[event.channel] > 0 && event.damage > 0 ||
        candidate.defense?.kind === 'control-immunity' && event.control > 0 && unstoppable.has(controlKind(event)) ||
        candidate.defense?.kind === 'invulnerability' && event.burst === true ||
        candidate.defense?.kind === 'ward' && event.damage > 0 ||
        candidate.defense?.kind === 'resistance-boost' && candidate.defense[event.channel] > 0 ||
        candidate.defense?.kind === 'divine-barrier' && event.control > 0));
    if (item) schedule(item, now + delay + item.defense.castDelay, item.defense.kind, event, target);
  }

  function execute({item, kind, event, target}) {
    if (item) item.pending = false;
    if (escaped || kind !== 'healing-nova' && endedSource(event) || !canAct() || item && item.ready > now + EPS || target === 'ally' && allyHealth <= 0) return;
    if (kind === 'base-parry' || kind === 'counterspell') {
      if (parryReady > now + EPS) return;
      const duration = item?.defense.duration ?? finite(own.parryWindow, .5);
      // The action does not inspect actual impact time. Success is checked only
      // when an impact really arrives inside [activation, activation + window).
      const until = now + duration;
      const window = act(item, 'parry-attempt', target, event.source, {until, success: null});
      parry = {until, spell: kind === 'counterspell', item, rewarded: false, window};
      const reduction = passive.reduce((sum, p) => sum + finite(p.rebuttal?.parryCooldownReduction), 0);
      parryReady = now + Math.max(.1, finite(own.parryCooldown, 6) - reduction);
      if (item) item.ready = now + cooldown(item.defense);
      return;
    }
    const definition = target === 'enemy' ? item.offense : item.defense;
    if (kind === 'healing-nova') {
      const coverAlly = allyDistance <= definition.range && allyHealth > 0;
      if (health >= maxHealth && (!coverAlly || allyHealth >= allyMax)) return;
      const ticks = Math.max(1, Math.ceil(definition.duration * 4));
      for (let i = 1; i <= ticks; i++) {
        const time = now + definition.duration * i / ticks;
        if (time > horizon) break;
        push(time, 'nova-tick', {item, source:event.source, coverAlly, amount:definition.heal / ticks});
      }
      item.ready = now + cooldown(definition);
      act(item, 'cast', target, event.source, {until:now + definition.duration});
      return;
    }
    if (kind === 'fire-slow' || kind === 'spirit-sap') {
      item.ready = now + cooldown(definition);
      setEnemyModifier(event.source, item, definition);
      return;
    }
    if (['interrupt', 'disarm', 'mobility-lock', 'silence', 'curse'].includes(kind)) {
      item.ready = now + cooldown(definition);
      const starts = now + finite(definition.delay);
      const response = {item, kind, start: starts, until: starts + definition.duration,
        sequence:(kind === 'interrupt' || kind === 'curse') && (event.sequenceStart ?? event.time) <= starts ? event.sequenceId : null,
        sequenceStart:event.sequenceStart ?? event.time};
      enemyStops.set(event.source, [...(enemyStops.get(event.source) ?? []), response]);
      if (kind === 'disarm' && definition.bullet) setEnemyModifier(event.source, item, definition);
      if (definition.damagePenalty) buffs.push({kind:'curse-penalty', until:response.until, damageBonus:-definition.damagePenalty});
      if (definition.damage) damageEnemy(event.source, definition.damage, 'spirit');
      act(item, 'apply-counter', 'enemy', event.source, {kind, starts, until: response.until});
      return;
    }
    if (kind === 'cleanse') {
      const count = cleanse(target);
      if (!count) return;
      item.ready = now + cooldown(definition);
      act(item, 'cleanse', target, event.source, {count});
      heal('self', definition.heal, item, event.source); return;
    }
    if (kind === 'targeted-antiheal') {
      const enemy = recipient(event);
      if (distance(event) > definition.range || neutralized.has(enemy)) return;
      applyAntiheal(item, enemy, definition);
      for (let offset = definition.tickInterval; offset <= definition.duration + EPS; offset += definition.tickInterval) {
        if (now + offset > horizon) break;
        push(now + offset, 'decay-tick', {item, enemy});
      }
      item.ready = now + cooldown(definition); return;
    }
    if (kind === 'divine-barrier') {
      if (target === 'ally' && distance(event) > definition.range) return;
      const count = cleanse(target, true);
      addShield(item, target, definition);
      item.ready = now + cooldown(definition) * (target === 'ally' ? .5 : 1);
      act(item, 'cast', target, event.source, {count}); return;
    }
    if (kind === 'ward') {
      addShield(item, target, definition);
      item.ready = now + cooldown(definition) * (target === 'ally' ? 1 - definition.allyRefund : 1);
      return;
    }
    if (kind === 'resistance-boost') {
      const until = now + definition.duration;
      for (const channel of ['bullet','spirit']) if (definition[channel]) {
        buffs.push({kind, until, channel, resistance:definition[channel]});
      }
      if (definition.meleeBonus) buffs.push({kind, until, meleeBonus:definition.meleeBonus});
      item.ready = now + cooldown(definition);
      act(item, 'activate', target, event.source, {until});
      return;
    }
    if (kind === 'control-immunity') {
      for (const control of activeControls('self')) if (unstoppable.has(control.kind)) {
        control.end = now;
        act(item, 'control-resisted', 'self', event.source, {kind:control.kind, ability:event.ability});
      }
    }
    const until = now + definition.duration;
    buffs.push({kind, start:now, until, item});
    item.ready = now + cooldown(definition);
    if (kind === 'invulnerability') {
      buffs.push({kind: 'after-shift', start:until,
        until:until + definition.afterDuration,
        channel: 'spirit', resistance: definition.afterResistance, spiritPower: definition.afterSpirit});
      if (routes.length && until < horizon) push(until, 'escape-opportunity');
    }
    act(item, 'activate', target, event.source, {until});
  }

  function applyAntiheal(item, target, definition, log = true) {
    const values = antiheal.get(target) || [];
    const existing = values.find(value => value.item === item);
    if (existing) existing.until = now + definition.duration;
    else values.push({item, until: now + definition.duration, reduction: definition.reduction, onDeathHeal:definition.onDeathHeal});
    antiheal.set(target, values);
    if (log) act(item, 'antiheal-applied', 'enemy', target, {until: now + definition.duration, reduction: definition.reduction});
  }

  function afterDebuff(event, effect, target) {
    if (target !== 'self' || !health) return;
    const type = controlKind(event);
    const automaticItem = items.find(item => item.defense?.kind === 'automatic-cleanse' && ready(item) && automatic.has(type));
    if (automaticItem && effect.control) {
      effect.end = now;
      for (const control of controls) if (control.effect === effect) control.end = now;
      automaticItem.ready = now + cooldown(automaticItem.defense);
      addShield(automaticItem, target, automaticItem.defense);
      act(automaticItem, 'automatic-cleanse', target, event.source); return;
    }
    const barrier = items.find(item => item.defense?.kind === 'reactive-barrier' && ready(item) && effect.control && reactive.has(type));
    if (barrier) { barrier.ready = now + cooldown(barrier.defense); addShield(barrier, target, barrier.defense); }
    if (!canAct()) return;
    const item = items.find(candidate => ready(candidate) &&
      (candidate.defense?.kind === 'cleanse' && hasCleanse('self') ||
       candidate.defense?.kind === 'divine-barrier' && hasCleanse('self', true)));
    if (item) schedule(item, now + reactionDelay(own, event) + (item.defense.castDelay || 0), item.defense.kind, event);
  }

  function incoming(event, index) {
    const target = event.target || 'self';
    if (!['self', 'ally'].includes(target) || target === 'self' && health <= 0 || target === 'ally' && allyHealth <= 0) return;
    if ((target === 'self' && escaped) || endedSource(event)) return;
    if (blockedImpacts.has(event.impactId) || blockedImpacts.has(event.requiresImpactId)) return;
    if (target === 'self' && event.requiresTargetable === true && retreat?.route.untargetableInTravel &&
        now >= retreat.castEnd && now < retreat.finish) {
      if (event.impactId) blockedImpacts.add(event.impactId);
      act(retreat.protection?.item ?? retreatAction, 'untargetable-avoid', 'self', event.source,
        {route:retreat.route.name, ability:event.ability, amount:event.damage});
      return;
    }
    if ((event.channeling || event.airborne) && !event.controlImmune) applyAllyResponses(event, 'interrupt');
    if (!event.controlImmune) for (const stop of enemyStops.get(event.source) ?? []) {
      if (now < stop.start || event.existingDebuff === true || event.application === false) continue;
      const ongoing = now < stop.until;
      const cast = castTime(event);
      const castInWindow = cast >= stop.start && cast < stop.until;
      if ((stop.kind === 'interrupt' || stop.kind === 'curse') && (event.channeling || event.airborne) &&
          (ongoing || stop.sequence && stop.sequence === event.sequenceId && stop.sequenceStart <= stop.start) ||
          stop.kind === 'mobility-lock' && castInWindow && event.mobilityDependent ||
          (stop.kind === 'disarm' || stop.kind === 'curse') && ongoing && usesGun(event) ||
          (stop.kind === 'silence' || stop.kind === 'curse') && newAbility(event) && castInWindow) {
        act(stop.item, 'threat-stopped', target, event.source, {ability: event.ability, amount: event.damage});
        if (event.impactId) blockedImpacts.add(event.impactId);
        if (event.application === true && effectKey(event)) removed.add(effectKey(event));
        return;
      }
    }
    const id = effectKey(event);
    if (event.application === true && id) removed.delete(id);
    if (id && removed.has(id) && event.application !== true) return;
    const isShifted = target === 'self' && buffs.some(buff => buff.kind === 'invulnerability' && buff.until > now);
    const parried = target === 'self' && parry && parry.until > now && event.parryable === true &&
      (event.channel === 'melee' || parry.spell);
    let rawDamage = Math.max(0, finite(event.damage, event.amount || 0));
    if (Number.isFinite(event.conditionalBonus) && Number.isFinite(event.lowHealthThreshold)) {
      const currentFraction = target === 'self' ? health / maxHealth : allyHealth / allyMax;
      // The generator can retain a baseline-expanded damage value. Re-evaluate
      // against this counterfactual HP, starting from its recorded baseDamage.
      rawDamage = Math.max(0, finite(event.baseDamage, event.damage || 0)) +
        (currentFraction <= event.lowHealthThreshold ? event.conditionalBonus : 0);
    }
    if (deflector && target === 'self' && (ordinaryShot(event) || event.weaponProc === true)) {
      const chance = event.weaponProc ? deflector.defense.proc : deflector.defense.bullet;
      if (event.aggregateGun) {
        act(deflector, 'bullet-deflected', target, event.source, {amount:rawDamage * chance});
        rawDamage *= 1 - chance;
      } else if (finite(event.deflectRoll, finite(event.roll, .5)) < chance) {
        act(deflector, 'bullet-deflected', target, event.source, {amount:rawDamage});
        if (event.impactId) blockedImpacts.add(event.impactId);
        if (event.application === true && id) removed.add(id);
        return;
      }
    }
    const penalty = outgoingPenalties.get(event.source);
    if (penalty?.until > now && rawDamage > 0) {
      const amount = rawDamage * penalty.reduction;
      rawDamage -= amount;
      act(penalty.item, 'outgoing-reduced', target, event.source, {amount, ability:event.ability});
    }
    const reductionKey = ordinaryShot(event) ? 'fireSlow' : event.channel === 'spirit' ? 'spiritPenalty' : null;
    if (rawDamage > 0 && (reductionKey || event.spiritPowerScaling)) {
      const active = modifiers(event.source, distance(event));
      const scaling = Math.max(0, finite(event.spiritPowerScaling));
      const loss = active.reduce((best, value) => finite(value.powerLoss) > finite(best?.powerLoss) ? value : best, null);
      if (scaling && loss) {
        const amount = Math.min(rawDamage, scaling * loss.powerLoss);
        rawDamage -= amount;
        act(loss.item, 'spirit-power-reduced', target, event.source, {amount, ability:event.ability});
      }
      const reduction = reductionKey && active.reduce((best, value) =>
        finite(value[reductionKey]) > finite(best?.[reductionKey]) ? value : best, null);
      if (reduction) {
        const amount = rawDamage * reduction[reductionKey];
        rawDamage -= amount;
        act(reduction.item, reductionKey === 'fireSlow' ? 'fire-rate-slowed' : 'outgoing-reduced', target, event.source, {amount, ability:event.ability});
      }
    }
    let mitigation = target === 'self' ? resistance(event.channel) : 1;
    if (ordinaryShot(event) && event.armorPierceChance) mitigation += Math.max(0, 1 - mitigation) * event.armorPierceChance;
    let mitigated = rawDamage * mitigation;
    if (parried) {
      if (event.impactId) blockedImpacts.add(event.impactId);
      if (id && event.application === true) removed.add(id);
      act(parry.item, 'parry-block', target, event.source, {ability: event.ability, amount: mitigated, success: true});
      if (parry.spell && !parry.rewarded && event.channel !== 'melee') {
        parry.rewarded = true; heal('self', parry.item.defense.heal, parry.item, event.source);
        buffs.push({kind: 'counterspell-reward', until: now + parry.item.defense.buffDuration, spiritPower: parry.item.defense.spiritPower});
        parry.window.endedAt = now;
        parry = null;
      }
      if (event.channel === 'melee') for (const item of items.filter(item => item.passive?.rebuttal)) {
        heal('self', mitigated * item.passive.rebuttal.healRatio, item, event.source);
        damageEnemy(event.source, mitigated);
        buffs.push({kind: 'rebuttal-reward', until: now + item.passive.rebuttal.duration, damageBonus: item.passive.rebuttal.damageBonus});
        act(item, 'parry-reflect', 'enemy', event.source, {amount: mitigated});
      }
      return;
    }
    if (isShifted) {
      if (event.impactId) blockedImpacts.add(event.impactId);
      if (id && event.application === true) removed.add(id);
      return;
    }
    if (target === 'self' && event.spellbreakerEligible !== false) {
      const item = items.find(candidate => candidate.defense?.kind === 'damage-reducer' && ready(candidate) &&
        candidate.defense.channel === event.channel && rawDamage >= candidate.defense.threshold);
      if (item) {
        const reduction = mitigated * item.defense.reduction;
        mitigated -= reduction; item.ready = now + cooldown(item.defense);
        act(item, 'damage-reduced', target, event.source, {amount: reduction, ability: event.ability});
      }
    }
    let damage = mitigated;
    if (target === 'self' && event.channel === 'bullet' && event.abilityDamage !== true &&
        buffs.some(buff => buff.kind === 'bullet-immunity' && buff.until > now)) damage = 0;
    for (const shield of shields) if (shield.target === target && shield.until > now && shield.remaining > 0) {
      const absorbed = Math.min(shield.remaining, damage);
      shield.remaining -= absorbed; damage -= absorbed;
      if (shield.remaining === 0) shield.window.endedAt = now;
      if (absorbed) act(shield.item, 'barrier-absorb', target, event.source, {amount: absorbed});
    }
    if (target === 'self' && event.dispelBuffs && protectedFromDeath()) {
      deathProtection.until = now;
      act(deathProtection.item, 'protection-dispelled', target, event.source);
    }
    let triggeredProtection = false;
    if (target === 'self' && damage >= health && !protectedFromDeath()) {
      const item = items.find(candidate => candidate.defense?.kind === 'death-immunity' && ready(candidate));
      if (item) {
        const definition = item.defense;
        item.ready = now + cooldown(definition);
        deathProtection = {item, definition, started:now, until:now + definition.duration, source:event.source};
        cleanse('self', true, true);
        act(item, 'death-immunity', 'self', event.source, {until: deathProtection.until});
        triggeredProtection = true;
      }
    }
    const actual = Math.min(target === 'self' ? Math.max(0, health - Number(protectedFromDeath())) : allyHealth, damage);
    if (target === 'self') {
      health -= actual;
      damageTaken += actual;
      if (health <= 0) {
        deathAt = now;
        if (retreat) failRetreat('died');
      }
      if (deathProtection && !protectedFromDeath() && actual > 0) deathProtection.checkedAfterExpiry = true;
    }
    else allyHealth -= actual;
    if (nova && actual > 0) {
      if (target === 'ally') allyDistance = distance(event);
      if (ready(nova) && canAct() && (target === 'self' || allyHealth > 0 && allyDistance <= nova.defense.range)) {
        schedule(nova, now + reactionDelay(own,event) + nova.defense.castDelay, 'healing-nova', event);
      }
    }
    if (returnFire && target === 'self' && actual > 0 && returnFire.defense[event.channel] > 0 &&
        buffs.some(buff => buff.item === returnFire && buff.until > now)) {
      const amount = damageEnemy(event.source, actual * returnFire.defense[event.channel], 'bullet', false, distance(event));
      if (amount) act(returnFire, 'return-fire', 'enemy', event.source, {amount,ability:event.ability});
    }
    if (target === 'self' && health > 0) for (const item of items) {
      const def = item.defense;
      if (def?.kind !== 'threshold-barrier' || def.channel !== event.channel || actual <= 0) continue;
      item.history.push({time: now, damage: actual});
      item.history = item.history.filter(hit => hit.time >= now - def.window);
      if (ready(item) && item.history.reduce((sum, hit) => sum + hit.damage, 0) >= def.threshold) {
        item.ready = now + cooldown(def); item.history = []; addShield(item, target, def);
        buffs.push({kind: 'threshold-resistance', channel: def.channel, resistance: def.resistance, until: now + def.duration});
      }
    }
    const type = controlKind(event);
    if (triggeredProtection && event.cleanseable && !['stun', 'suppression'].includes(type)) {
      if (id) removed.add(id);
      return;
    }
    if (retaliator && target === 'self' && ordinaryShot(event) && actual > 0) {
      setEnemyModifier(event.source, retaliator, retaliator.passive.retaliation);
    }
    const immune = target === 'self' && event.control > 0 && unstoppable.has(type) &&
      buffs.find(buff => buff.kind === 'control-immunity' && buff.until > now);
    let duration = Math.max(0, finite(event.control));
    if (target === 'self' && type !== 'suppression') for (const p of passive) duration *= 1 - finite(p.statusResistance);
    if (immune) {
      act(immune.item, 'control-resisted', target, event.source, {kind:type, ability:event.ability});
      duration = 0;
    }
    if (!(duration > 0 || event.cleanseable === true && id)) {
      // An untelegraphed impact is itself observable evidence. An active can
      // protect later hits after reaction latency, never this already dealt hit.
      if (actual > 0) observeContact(event);
      return;
    }
    // effectId is one application. A fresh application re-enables a cleansed DoT;
    // later ticks never recreate the removed effect accidentally.
    let effect = id && debuffs.get(id);
    if (!effect || event.application === true || effect.end <= now) {
      const debuffDuration = finite(event.debuffDuration, id && event.cleanseable ? Infinity : duration);
      effect = {id, target, kind: type, cleanseable: event.cleanseable === true, ultimate: event.ultimate === true,
        end: now + Math.max(duration, debuffDuration, .001), control: duration > 0};
      if (id) debuffs.set(id, effect); else debuffs.set(`control:${index}`, effect);
      if (duration) {
        controls.push({start: now, end: now + duration, target, kind: type, effect});
        if (routes.length && target === 'self' && (retreatControls.has(type) || ['silence','mobility-lock'].includes(type))) {
          push(now + duration, 'escape-opportunity');
        }
      }
    }
    afterDebuff(event, effect, target);
    if (target === 'self' && retreat && activeControls('self').some(control => stopsRetreat(control, retreat.route, retreat.castEnd))) {
      failRetreat('control');
    }
    if (actual > 0 || duration > 0) observeContact(event);
  }

  function output(event) {
    if (event.target && event.target !== 'enemy') return;
    if (health <= 0 || escaped || retreat) return;
    const shift = buffs.find(buff => buff.kind === 'invulnerability' && buff.until > now);
    // A tick from an already running ability requires no new action or contact.
    const began = finite(event.appliedAt, event.time);
    const ongoing = event.persistsAfterCaster === true && began < (shift?.start ?? now);
    const hardDisabled = activeControls('self').some(control => control.kind !== 'item-lock' && blocking.has(control.kind));
    if (!ongoing && outOfReach.get(recipient(event)) > now) return;
    if (!ongoing && (hardDisabled || shift || activeControls('self').some(control =>
      control.kind === 'disarm' && event.delivery === 'gun' || control.kind === 'silence' && event.delivery === 'spirit'))) return;
    if (event.chase && !ongoing && canAct()) {
      // Use the first available catch on contact, never all three together.
      const source = recipient(event);
      const locked = enemyStops.get(source)?.some(stop=>stop.until>now &&
        ['mobility-lock','silence','curse'].includes(stop.kind));
      if (!locked && !items.some(item=>item.pending && ['mobility-lock','silence','curse'].includes(item.offense?.kind))) {
        const tool = items.find(item=>ready(item) && ['mobility-lock','silence','curse'].includes(item.offense?.kind) &&
          distance(event)<=item.offense.range);
        if (tool) {
          const rule = tool.offense;
          const travel = rule.speed ? distance(event)/rule.speed : 0;
          schedule(tool,now+reactionDelay(own,event)+rule.castDelay+travel,rule.kind,{...event,source},'enemy');
        }
      }
    }
    if (!event.synthetic && !ongoing) contact(event);
    let damage = Math.max(0, finite(event.damage, event.amount || 0)) *
      (event.synthetic && !event.castScaling ? finite(own.outputAdjustment?.[event.channel], 1) : 1);
    let spirit = (event.synthetic ? 0 : passive.reduce((sum, p) => sum + finite(p.spiritPower), 0)) +
      buffs.filter(buff => buff.until > now && (!buff.start || buff.start <= now)).reduce((sum, buff) => sum + finite(buff.spiritPower), 0);
    for (const p of passive) {
      if (p.highHealth && health / maxHealth > p.highHealth.above) {
        if (p.highHealth.weaponMultiplier && ordinaryShot(event)) damage *= p.highHealth.weaponMultiplier;
        spirit += finite(p.highHealth.spiritPower);
      }
      if (p.closeWeapon && ordinaryShot(event) && distance(event) <= p.closeWeapon.range) damage *= 1 + p.closeWeapon.bonus;
    }
    if (event.synthetic && event.castScaling) spirit += finite(own.outputAdjustment?.spiritDelta);
    damage = Math.max(0,damage + spirit * Math.max(0, finite(event.spiritScaling)));
    for (const buff of buffs) if (buff.until > now) {
      if (buff.damageBonus) damage *= 1 + buff.damageBonus;
      if (buff.meleeBonus && event.channel === 'melee') damage *= 1 + buff.meleeBonus;
    }
    if (protectedFromDeath()) damage *= 1 - deathProtection.definition.damagePenalty;
    const bypass = piercer && ordinaryShot(event) && event.bulletContact !== false ?
      (event.synthetic ? piercer.offense.chance : Number(finite(event.procRoll, finite(event.roll, .5)) < piercer.offense.chance)) : 0;
    damage = damageEnemy(recipient(event), damage, event.channel, false, distance(event), bypass);
    if (damage <= 0 || ongoing) return;
    applyAllyResponses(event, 'antiheal', recipient(event));
    for (const item of items) {
      if (item.offense?.kind === 'antiheal-on-spirit' && event.channel === 'spirit') applyAntiheal(item, recipient(event), item.offense);
      if (item.offense?.kind === 'targeted-antiheal' && ready(item) && distance(event) <= item.offense.range) {
        schedule(item, now + reactionDelay(own, event) + item.offense.castDelay, 'targeted-antiheal', event, 'enemy');
      }
      if (item.offense?.kind === 'headshot-vulnerability' && event.headshot === true && event.delivery === 'gun') {
        applyAntiheal(item, recipient(event), item.offense);
        setEnemyModifier(recipient(event), item, item.offense);
      }
      if (item.offense?.kind === 'fire-slow-on-spirit' && event.channel === 'spirit') setEnemyModifier(recipient(event), item, item.offense);
      if (item.offense?.kind === 'max-health-steal') siphon(item, event, recipient(event));
      if (item.offense?.kind === 'spirit-burn' && event.channel === 'spirit') spiritBurn(item, recipient(event), damage);
    }
  }

  if (contactItems.length) for (const event of scenario.buildupContacts ?? []) push(event.time, 'contact', event);
  if (routes.length && Number.isFinite(scenario.retreatAt)) push(scenario.retreatAt, 'escape-opportunity');
  for (const time of new Set(routes.map(route => route.readyAt).filter(time => Number.isFinite(time) && time > 0))) {
    if (time <= horizon) push(time, 'escape-opportunity');
  }
  while (queue.length) {
    const entry = queue.pop();
    if (entry.time > horizon) break;
    advance(entry.time);
    if (entry.type === 'cue') observeCue(entry.data);
    else if (entry.type === 'action') execute(entry.data);
    else if (entry.type === 'escape') finishEscape(entry.data);
    else if (entry.type === 'expiry') expireSiphon(entry.data);
    else if (entry.type === 'contact') contact(entry.data);
    else if (entry.type === 'nova-tick') {
      const {amount,item,source,coverAlly} = entry.data;
      heal('self',amount,item,source);
      if (coverAlly) heal('ally',amount,item,source);
    }
    else if (entry.type === 'periodic-damage') {
      const {key, target, timer} = entry.data;
      const enemy = enemyHealth.get(target);
      if (ongoingDamage.get(key) === timer && timer.until + EPS >= now && enemy?.health > 0) {
        const {definition, item} = timer;
        const rate = definition.damagePerSecond ?? enemy.maxHealth * definition.healthDamage;
        const amount = damageEnemy(target, rate * definition.tickInterval, 'spirit');
        if (amount) act(item, definition.kind === 'spirit-burn' ? 'spirit-burn-tick' : 'bleed-damage', 'enemy', target, {amount});
        push(now + definition.tickInterval, 'periodic-damage', {key, target, timer});
      }
    }
    else if (entry.type === 'decay-tick') {
      const {item, enemy} = entry.data;
      const target = enemyHealth.get(enemy);
      if (target && target.health > 1) {
        const amount = damageEnemy(enemy, target.health * item.offense.healthDamage * item.offense.tickInterval, 'spirit', true);
        if (amount) act(item, 'decay-damage', 'enemy', enemy, {amount});
      }
    }
    else if (entry.type === 'escape-opportunity') {
      // Advancing to this instant expires the control and may enable escape.
    } else if (entry.data.kind === 'attack') incoming(entry.data, entry.index);
    else if (entry.data.kind === 'break-contact') {
      const event = entry.data;
      if (endedSource(event) || escaped || health <= 0) continue;
      const stop = enemyStops.get(event.source)?.find(s => s.start <= now && now < s.until &&
        ['mobility-lock','silence','curse'].includes(s.kind));
      if (stop) act(stop.item,'escape-stopped','enemy',event.source,{ability:event.ability});
      else outOfReach.set(event.source,now+event.duration);
    }
    else if (entry.data.kind === 'output') output(entry.data);
    else if (entry.data.kind === 'heal') {
      const event = entry.data;
      if (event.source === 'own' && !event.persistsAfterCaster && (!canAct() || escaped || retreat)) continue;
      if (endedSource(event)) continue;
      if (event.target === 'enemy') {
        // A fresh healing cast can be silenced. Do not cancel sustain, regeneration
        // or ticks of an effect that the healer applied before being disabled.
        const freshCast = !event.controlImmune && !event.existingDebuff && event.application !== false &&
          !event.persistsAfterCaster && (newAbility(event) || event.synthetic && event.ability && event.ability !== 'self-sustain');
        const blocked = freshCast && enemyStops.get(event.source)?.find(stop =>
          (stop.kind === 'curse' || stop.kind === 'silence') && castTime(event) >= stop.start && castTime(event) < stop.until);
        if (!blocked) applyAllyResponses(event, 'antiheal', recipient(event));
        const reductions = (antiheal.get(recipient(event)) || []).filter(effect => (effect.start ?? 0) <= now && effect.until > now);
        const reduction = Math.max(0, ...reductions.map(effect => effect.reduction));
        const requested = Math.max(0, finite(event.amount, event.damage || 0));
        const enemy = enemyHealth.get(recipient(event));
        const missing = enemy && enemy.health > 0 ? enemy.maxHealth - enemy.health : enemy ? 0 : Infinity;
        const potential = Math.min(missing, requested);
        const received = blocked ? 0 : Math.min(missing, requested * (1 - reduction));
        if (enemy) enemy.health += received;
        const denied = potential - received;
        healingDenied += denied;
        const leading = reductions.find(effect => effect.reduction === reduction);
        if (blocked && denied) act(blocked.item, 'threat-stopped', 'enemy', event.source, {ability:event.ability, amount:denied});
        else if (denied && leading?.item) act(leading.item, 'healing-denied', 'enemy', recipient(event), {amount: denied});
      } else heal(event.target || 'self', Math.max(0, finite(event.amount)), null, event.source);
    }
    attemptEscape();
  }
  advance(horizon);
  const activeUntil = Math.min(horizon, deathAt);
  const controlIntervals = controls.filter(control => control.target === 'self')
    .map(control => [control.start, Math.min(control.end, activeUntil)]);
  const shiftIntervals = buffs.filter(buff => buff.kind === 'invulnerability')
    .map(buff => [buff.start, Math.min(buff.until, activeUntil)]);
  const controlSeconds = coveredSeconds(controlIntervals);
  const actionBlockedSeconds = shiftIntervals.length ? coveredSeconds([...controlIntervals, ...shiftIntervals]) : controlSeconds;
  const role = own.role || 'carry';
  const pressureWeight = role === 'support' ? .2 : role === 'frontline' ? .25 : .35;
  const allyWeight = role === 'support' ? .6 : .2;
  const stableAfterProtection = deathProtection?.checkedAfterExpiry || health >= .1 * own.maxHealth;
  const alive = health > 0 && (!deathProtection || stableAfterProtection || escaped || neutralized.has(deathProtection.source));
  const survivalStatus = escaped ? 'exited' : alive ? 'survived' : health <= 0 ? 'eliminated' : 'unresolved';
  const protection = deathProtection && {start:deathProtection.started, end:deathProtection.until,
    seconds:Math.max(0, Math.min(horizon, deathProtection.until, deathAt) - deathProtection.started)};
  const utility = health + (alive ? own.maxHealth * .5 : 0) + pressureWeight * (damageDealt + healingDenied) +
    allyWeight * allyHealth - own.maxHealth * .02 * actionBlockedSeconds;
  const engagementEnd = Math.min(activeUntil, escapeAt);
  return {utility, health, maxHealth, startingMaxHealth, alive, escaped, engagementEnd, survivalStatus, protection, damageTaken, damageDealt, healing, allyHealth,
    allyHealing, initialAllyHealth, healingDenied, controlSeconds, actionBlockedSeconds, enemyHealth: Object.fromEntries(enemyHealth), actions, reasons: [...reasons],
    buildup:Object.fromEntries(contactItems.filter(item => item.offense.kind === 'contact-buildup').map(item => [item.key, item.peakBuildup])),
    model: {version: 1, units: 'HP-equivalent surrogate; not win probability', pressureWeight, allyWeight, survivalBonus: own.maxHealth * .5}};
}
