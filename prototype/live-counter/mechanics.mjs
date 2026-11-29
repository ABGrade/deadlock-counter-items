// Offline mechanics adapters for the checked catalog snapshot. No game APIs.
// A supported item can still have unmodeled secondary stats; these are explicit.
export const MODEL_COVERAGE = {
  version: 2,
  units: 'seconds, meters, health points; resistance and healing reduction are ratios',
  baseline: 'own health/resistances must exclude every item supplied in effects',
  resistance: 'independent resistances combine multiplicatively; the conditional bonus adds to the same item resistance',
  uncertainty: [
    'Not a full game simulation or a win-probability model.',
    'Counterspell charge is conservatively consumed on a spell-parry attempt; exact failure/recharge semantics need a client test.',
    'Ordinary melee parry defaults to a 0.5 second window and 6 second cooldown; own.parryWindow/parryCooldown can override them.',
    'Shield procs happen after the triggering damage and never retroactively save a lethal hit.',
    'Only explicitly cleanseable effects are removed; effectId identifies one application across its ticks.',
    'Anti-heal uses the strongest active reduction on the actual recipient, not additive stacking.',
    'Only observed output events apply offensive procs. There is no invented shooting or targeting.',
    'cueExpectedLead is the actor-observed impact estimate. Without it, parry starts immediately after reaction latency; actual cueLead never supplies perfect waiting.',
    'Optional scenario.enemyHealth caps outgoing damage and enemy healing/overheal by recipient; without it, enemy heal events must describe effective heal opportunities.',
    'The supplied enemy timeline changes only at explicit cancellations, counters, retreat and finish branches.',
    'Low-health conditional damage is re-evaluated at impact. Sleep wake timing beyond a blocked application remains the generator approximation.',
    'The action policy is deterministic and causal, not a search for the best action with knowledge of later events.',
  ],
};

export function propertyNumber(item, name, fallback = undefined) {
  const raw = item?.properties?.[name]?.value;
  if (typeof raw !== 'number' && typeof raw !== 'string') return fallback;
  const value = typeof raw === 'number' ? raw : Number.parseFloat(raw);
  return Number.isFinite(value) ? value : fallback;
}

export function baseItemEffect(item) {
  return {key: item.key, name: item.name, passive: {health: propertyNumber(item, 'BonusHealth', 0), resistances: {}}};
}

/**
 * @typedef {{kind: string, [key: string]: string | number}} ItemAction
 */

// Audited associations for catalog 6860. Future catalogs may supply counterRule
// explicitly after validating the new item's trigger, even when its ID changes.
const catalogRules = Object.freeze({
  upgrade_regenerating_bullet_shield: 'Battle Vest', upgrade_improved_bullet_armor: 'Bullet Resilience',
  upgrade_tech_purge: 'Spirit Resilience', upgrade_close_range: 'Close Quarters',
  upgrade_juggernaut: 'Juggernaut', upgrade_melee_rebuttal: 'Rebuttal', upgrade_counterspell: 'Counterspell',
  upgrade_metal_skin: 'Metal Skin', upgrade_debuff_reducer: 'Debuff Reducer', upgrade_reduce_debuff_duration: 'Dispel Magic',
  upgrade_healbane: 'Healbane', upgrade_rupture: 'Decay', upgrade_vex_barrier: 'Reactive Barrier',
  upgrade_weapon_shielding: 'Weapon Shielding', upgrade_spirit_bubble: 'Spirit Shielding',
  upgrade_divine_barrier: 'Divine Barrier', upgrade_auto_cleanse: 'Indomitable', upgrade_unstoppable: 'Unstoppable',
  upgrade_self_bubble: 'Ethereal Shift', upgrade_spellbreaker: 'Spellbreaker', upgrade_cheat_death: 'Cheat Death',
  upgrade_target_stun: 'Knockdown', upgrade_containment: 'Slowing Hex',
  upgrade_greater_withering_whip: 'Disarming Hex', upgrade_banshee_slugs: 'Crippling Headshot',
  upgrade_siphon_bullets: 'Siphon Bullets',
  upgrade_toxic_bullets: 'Toxic Bullets', upgrade_inhibitor: 'Inhibitor',
});

export const supportedItemNames = Object.freeze(Object.values(catalogRules));

export function itemEffects(item) {
  if (!item || item.disabled === true || item.buyable === false) return null;
  const rule = item.counterRule ?? catalogRules[item.key];
  if (!supportedItemNames.includes(rule)) return null;
  const required = {
    'Battle Vest': ['BulletResist'], 'Bullet Resilience': ['BulletResist', 'BulletResistBelowThreshold'],
    'Spirit Resilience': ['TechResist', 'TechResistBelowThreshold'], 'Close Quarters': ['MeleeResistPercent'],
    'Juggernaut': ['MeleeResistPercent'], 'Rebuttal': ['MeleeResistPercent', 'ParrySuccessHealPercentage'],
    'Counterspell': ['AbilityCooldown', 'SpellParryDuration', 'HealOnSuccess'],
    'Metal Skin': ['AbilityCooldown', 'AbilityDuration', 'BulletResist'],
    'Debuff Reducer': ['StatusResistancePercent'], 'Dispel Magic': ['AbilityCooldown', 'HealOnActivate', 'TechResist'],
    'Healbane': ['AbilityDuration', 'HealAmpReceivePenaltyPercent'],
    'Decay': ['AbilityCooldown', 'AbilityDuration', 'AbilityCastRange', 'HealAmpReceivePenaltyPercent', 'DotHealthPercent'],
    'Reactive Barrier': ['AbilityCooldown', 'AbilityDuration', 'VexBarrierCombatBarrier'],
    'Weapon Shielding': ['AbilityCooldown', 'BarrierDuration', 'CombatBarrier', 'DamageThreshold', 'DamageWindow'],
    'Spirit Shielding': ['AbilityCooldown', 'BarrierDuration', 'CombatBarrier', 'DamageThreshold', 'DamageWindow'],
    'Divine Barrier': ['AbilityCooldown', 'BuffDuration', 'CombatBarrier'],
    'Indomitable': ['AbilityCooldown', 'AbilityDuration', 'VexBarrierCombatBarrier'],
    'Unstoppable': ['AbilityCooldown', 'AbilityDuration'], 'Ethereal Shift': ['AbilityCooldown', 'AbilityDuration'],
    'Spellbreaker': ['TechResist', 'StatusResistancePercent', 'DamageThreshold', 'SpiritDamageReductionProc', 'AbilityCooldown'],
    'Cheat Death': ['BonusHealth', 'BulletResist', 'AbilityCooldown', 'DeathImmunityDuration', 'DeathImmunityDamageReduction', 'HealAmpReceivePenaltyPercent'],
    'Knockdown': ['AbilityCooldown', 'AbilityCastRange', 'StunDelay', 'StunDuration'],
    'Slowing Hex': ['AbilityCooldown', 'AbilityCastRange', 'AbilityDuration'],
    'Disarming Hex': ['AbilityCooldown', 'AbilityCastRange', 'AbilityDuration'],
    'Crippling Headshot': ['DebuffDuration', 'HealAmpReceivePenaltyPercent', 'BulletResistReduction', 'MagicResistReduction'],
    'Siphon Bullets': ['BulletResist', 'HealthStealPctHero', 'ProcCooldown', 'StealDuration'],
    'Toxic Bullets': ['BuildUpPerShot', 'BuildUpDuration', 'DotHealthPercent', 'DotDuration', 'HealAmpReceivePenaltyPercent'],
    'Inhibitor': ['BuildUpPerShot', 'BuildUpDuration', 'DebuffDuration', 'OutgoingDamagePenaltyPercent', 'HealAmpReceivePenaltyPercent'],
  };
  if (required[rule].some(key => propertyNumber(item, key) === undefined)) return null;
  const n = (key, fallback) => propertyNumber(item, key, fallback);
  const ratio = (key, fallback = 0) => n(key, fallback) / 100;
  /** @type {ReturnType<typeof baseItemEffect> & {limitations: string[], defense?: ItemAction, offense?: ItemAction}} */
  const effect = {...baseItemEffect(item), limitations: []};
  const resist = (channel, key) => { effect.passive.resistances[channel] = ratio(key); };
  const active = (kind, duration = n('AbilityDuration', 0)) => ({
    kind, cooldown: n('AbilityCooldown'), duration,
    castDelay: n('AbilityCastDelay', 0), range: n('AbilityCastRange', 0),
  });
  switch (rule) {
    case 'Battle Vest':
      resist('bullet', 'BulletResist');
      effect.limitations.push('Conditional weapon/fire-rate buffs and out-of-combat regeneration omitted.');
      break;
    case 'Bullet Resilience':
    case 'Spirit Resilience': {
      const channel = rule === 'Bullet Resilience' ? 'bullet' : 'spirit';
      resist(channel, channel === 'bullet' ? 'BulletResist' : 'TechResist');
      effect.passive.lowHealth = {channel, below: .5,
        resistance: ratio(channel === 'bullet' ? 'BulletResistBelowThreshold' : 'TechResistBelowThreshold')};
      effect.limitations.push('Out-of-combat regeneration omitted.');
      break;
    }
    case 'Close Quarters':
      resist('melee', 'MeleeResistPercent');
      effect.limitations.push('Close-range weapon-power bonus omitted without the base weapon damage/power decomposition.');
      break;
    case 'Juggernaut':
      resist('melee', 'MeleeResistPercent');
      effect.passive.regen = n('BonusHealthRegen', 0);
      effect.limitations.push('Enemy fire-rate slow, slow resistance and movement speed omitted.');
      break;
    case 'Rebuttal':
      resist('melee', 'MeleeResistPercent');
      effect.passive.rebuttal = {healRatio: ratio('ParrySuccessHealPercentage'),
        parryCooldownReduction: n('ParryCooldownReduction', 0),
        damageBonus: ratio('BonusDamagePercent'), duration: n('BuffDuration')};
      effect.limitations.push('Parry healing/reflection uses mitigated would-be damage; ordinary parry exists without this item.');
      break;
    case 'Counterspell':
      effect.passive.spiritPower = n('SpiritPowerInnate', 0);
      effect.defense = {...active('counterspell', n('SpellParryDuration')),
        heal: n('HealOnSuccess'), spiritPower: n('SpiritPower', 0), buffDuration: n('BuffDuration', 0)};
      effect.limitations.push('Spell-parry window is fixed; move-speed buff omitted. Cooldown lifecycle is an explicit conservative approximation.');
      break;
    case 'Metal Skin':
      resist('bullet', 'BulletResist');
      effect.defense = active('bullet-immunity');
      effect.limitations.push('Bullet immunity does not remove on-hit debuffs or associated Spirit damage; mobility penalty omitted.');
      break;
    case 'Debuff Reducer':
      effect.passive.statusResistance = ratio('StatusResistancePercent');
      effect.limitations.push('Debuff resistance currently shortens control; DoT duration requires an explicit debuffDuration.');
      break;
    case 'Spellbreaker':
      resist('spirit', 'TechResist');
      effect.passive.statusResistance = ratio('StatusResistancePercent');
      effect.defense = {...active('damage-reducer'), channel: 'spirit',
        threshold: n('DamageThreshold'), reduction: ratio('SpiritDamageReductionProc')};
      effect.limitations.push('65% is a percentage reduction, not 65 flat damage. Threshold checks pre-resistance packet damage; exact engine ordering needs validation. Control passes.');
      break;
    case 'Dispel Magic':
      resist('spirit', 'TechResist');
      effect.defense = {...active('cleanse'), heal: n('HealOnActivate')};
      effect.limitations.push('Only explicitly marked non-ultimate effects are cleansed; movement buff omitted.');
      break;
    case 'Healbane':
      effect.passive.spiritPower = n('TechPower', 0);
      effect.offense = {kind: 'antiheal-on-spirit', reduction: Math.abs(ratio('HealAmpReceivePenaltyPercent')),
        duration: n('AbilityDuration'), onDeathHeal:n('HealOnKill', 0)};
      break;
    case 'Decay':
      effect.passive.spiritPower = n('TechPower', 0);
      effect.offense = {...active('targeted-antiheal'),
        reduction: Math.abs(ratio('HealAmpReceivePenaltyPercent')), healthDamage:ratio('DotHealthPercent'),
        tickInterval:Math.max(.1, n('TickRate', 1))};
      effect.limitations.push('Uses current target HP for non-lethal Spirit ticks. Enemy dispels and inferred Spirit scaling are omitted.');
      break;
    case 'Reactive Barrier':
      effect.defense = {...active('reactive-barrier'), shield: n('VexBarrierCombatBarrier')};
      effect.limitations.push('Triggers only on an explicit eligible controlType, after the triggering hit; control still applies.');
      break;
    case 'Weapon Shielding':
    case 'Spirit Shielding': {
      const channel = rule === 'Weapon Shielding' ? 'bullet' : 'spirit';
      effect.defense = {...active('threshold-barrier', n('BarrierDuration')), channel,
        shield: n('CombatBarrier'), threshold: n('DamageThreshold'), window: n('DamageWindow'),
        resistance: ratio(channel === 'bullet' ? 'BulletResist' : 'TechResist')};
      effect.limitations.push('Threshold uses health damage after mitigation and shields; resistance applies after the proc only.');
      break;
    }
    case 'Divine Barrier':
      effect.defense = {...active('divine-barrier', n('BuffDuration')), shield: n('CombatBarrier')};
      effect.limitations.push('Requires explicit eligible non-stun debuff or an observable attack cue; movement and range buffs omitted.');
      break;
    case 'Indomitable':
      resist('bullet', 'BulletResist'); resist('spirit', 'TechResist');
      effect.defense = {...active('automatic-cleanse'), shield: n('VexBarrierCombatBarrier')};
      effect.limitations.push('Automatic cleanse excludes suppression/unknown control; ability-cooldown refund omitted.');
      break;
    case 'Unstoppable':
      effect.passive.statusResistance = ratio('StatusResistancePercent');
      effect.defense = active('control-immunity');
      effect.limitations.push('Suppresses modeled control, not damage over time; exact exceptional controls need explicit eligibility.');
      break;
    case 'Ethereal Shift':
      effect.defense = {...active('invulnerability'), afterDuration: n('BuffDuration'),
        afterResistance: ratio('TechResist'), afterSpirit: n('BonusSpirit', 0)};
      effect.limitations.push('No output while shifted; duration uses full catalog duration, movement bonuses omitted.');
      break;
    case 'Cheat Death':
      resist('bullet', 'BulletResist');
      effect.defense = {...active('death-immunity', n('DeathImmunityDuration')),
        damagePenalty: Math.abs(ratio('DeathImmunityDamageReduction')),
        healingPenalty: Math.abs(ratio('HealAmpReceivePenaltyPercent'))};
      effect.limitations.push('Purchase ranking uses typical disengage and enemy pursuit or lockdown. The fight simulator models the proc for an already owned item.');
      break;
    case 'Knockdown':
      effect.offense = {...active('interrupt', n('StunDuration')), delay: n('StunDelay')};
      effect.limitations.push('Interrupts only marked channels and flight. The target may finish the threat before the delayed stun.');
      break;
    case 'Slowing Hex':
    case 'Disarming Hex':
      effect.offense = active(rule === 'Slowing Hex' ? 'mobility-lock' : 'disarm');
      effect.limitations.push('Only compatible mobility or weapon delivery is blocked. Existing debuffs and their ticks continue.');
      break;
    case 'Crippling Headshot':
      effect.offense = {kind: 'headshot-vulnerability', duration: n('DebuffDuration'),
        reduction: Math.abs(ratio('HealAmpReceivePenaltyPercent')),
        bullet: Math.abs(ratio('BulletResistReduction')), spirit: Math.abs(ratio('MagicResistReduction'))};
      effect.limitations.push('Requires a marked headshot. Resistance reduction uses known target resistances or assumes zero.');
      break;
    case 'Siphon Bullets':
      resist('bullet', 'BulletResist');
      effect.offense = {kind:'max-health-steal', share:ratio('HealthStealPctHero'),
        cooldown:n('ProcCooldown'), duration:n('StealDuration')};
      effect.limitations.push('Uses ordinary bullet contact, an estimated distance falloff and temporary health transfer. Summons, enhancement and debuff removal are omitted.');
      break;
    case 'Toxic Bullets':
    case 'Inhibitor': {
      const toxic = rule === 'Toxic Bullets';
      effect.offense = {
        kind:'contact-buildup', fillSeconds:n('BuildUpPerShot'), decaySeconds:n('BuildUpDuration'), decayDelay:2,
        duration:n(toxic ? 'DotDuration' : 'DebuffDuration'), reduction:Math.abs(ratio('HealAmpReceivePenaltyPercent')),
        healthDamage:toxic ? ratio('DotHealthPercent') : 0, tickInterval:toxic ? n('TickRate', .5) : 0,
        outgoingPenalty:toxic ? 0 : Math.abs(ratio('OutgoingDamagePenaltyPercent')), supportsMelee:Number(!toxic),
      };
      effect.limitations.push('Buildup uses the weapon cadence, reloads and estimated effective hits during each contact window. Enemy dispels and enhanced rounds are omitted.');
      break;
    }
  }
  // A missing critical property must not silently become a guessed numeric effect.
  const numeric = value => value === undefined || typeof value === 'number' && !Number.isFinite(value) ||
    value && typeof value === 'object' && Object.values(value).some(numeric);
  if (numeric(effect.passive) || effect.defense && numeric(effect.defense) || effect.offense && numeric(effect.offense)) return null;
  return effect;
}
