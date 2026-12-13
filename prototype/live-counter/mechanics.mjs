// Offline mechanics adapters for the checked catalog snapshot. No game APIs.
// A supported item can still have unmodeled secondary stats; these are explicit.
export const MODEL_COVERAGE = {
  version: 2,
  units: 'seconds, meters, health points; resistance and healing reduction are ratios',
  baseline: 'own health/resistances must exclude every item supplied in effects; own.baseHealth can specify the base health pool for percentage bonuses',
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

// Panorama's embedded V8 can lack a working ICU collator.
export function compareKeys(a, b) {
  return a === b ? 0 : a < b ? -1 : 1;
}

export function propertyNumber(item, name, fallback = undefined) {
  const raw = item?.properties?.[name]?.value;
  if (typeof raw !== 'number' && typeof raw !== 'string') return fallback;
  const value = typeof raw === 'number' ? raw : Number.parseFloat(raw);
  return Number.isFinite(value) ? value : fallback;
}

export function baseItemEffect(item) {
  const intrinsic = (key) => item.properties?.[key]?.tooltip_section === 'innate' ? propertyNumber(item, key, 0) : 0;
  const resistances = Object.fromEntries([['bullet','BulletResist'],['spirit','TechResist'],['melee','MeleeResistPercent']]
    .map(([channel, key]) => [channel, intrinsic(key) / 100]));
  const health = item.properties?.BonusHealth?.tooltip_section === 'active' ? 0 : propertyNumber(item, 'BonusHealth', 0);
  return {key:item.key, name:item.name, passive:{health, resistances,
    statusResistance:intrinsic('StatusResistancePercent') / 100, regen:intrinsic('BonusHealthRegen')}};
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
  upgrade_spirit_burn: 'Spirit Burn',
  upgrade_deflecting_armor: 'Plated Armor', upgrade_withering_whip: 'Rusted Barrel',
  upgrade_suppressor: 'Suppressor', upgrade_bullet_armor_reduction_aura: "Hunter's Aura",
  upgrade_magic_shield: "Enchanter's Emblem", upgrade_targeted_silence: 'Silence Wave',
  upgrade_glitch: 'Cursed Relic', upgrade_proc_silence: 'Silencer',
  upgrade_reinforcing_casings: 'Escalating Resilience',
  upgrade_aprounds: 'Armor Piercer', upgrade_grit: 'Grit', upgrade_guardian_ward: 'Guardian Ward',
  upgrade_colossus: 'Colossus', upgrade_warp_stone: 'Warp Stone', upgrade_aoe_root: 'Vortex Web',
  upgrade_return_fire: 'Return Fire', upgrade_health_nova: 'Healing Nova',
  upgrade_spirit_sap: 'Spirit Sap', upgrade_spirit_snatch: 'Spirit Snatch',
});

// VData m_mapProjectileInfos speed in Source units/sec, verified on 6860 and 6890.
const projectileSpeed = {silenceWave:2200 * .0254, cursedRelic:1600 * .0254, vortexWeb:2400 * .0254};

export const supportedItemNames = Object.freeze(Object.values(catalogRules));

export function itemEffects(item) {
  if (!item || item.disabled === true || item.buyable === false) return null;
  const rule = item.counterRule ?? catalogRules[item.key];
  if (!supportedItemNames.includes(rule)) return null;
  const required = {
    'Battle Vest': ['BulletResist','LifeThreshold','BaseAttackDamagePercent','BonusFireRate'], 'Bullet Resilience': ['BulletResist', 'BulletResistBelowThreshold'],
    'Spirit Resilience': ['TechResist', 'TechResistBelowThreshold'], 'Close Quarters': ['MeleeResistPercent','CloseRangeBonusWeaponPower','CloseRangeBonusDamageRange'],
    'Juggernaut': ['MeleeResistPercent','FireRateSlow','FireRateSlowDuration'], 'Rebuttal': ['MeleeResistPercent', 'ParrySuccessHealPercentage'],
    'Counterspell': ['AbilityCooldown', 'SpellParryDuration', 'HealOnSuccess'],
    'Metal Skin': ['AbilityCooldown', 'AbilityDuration', 'BulletResist'],
    'Return Fire': ['AbilityCooldown','AbilityDuration','BulletResist','BulletDamageReflectedPct','SpiritDamageReflectedPct'],
    'Healing Nova': ['AbilityCooldown','TotalHealthRegen','RegenDuration','AuraRadius','SpiritPower'],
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
    'Disarming Hex': ['AbilityCooldown', 'AbilityCastRange', 'AbilityDuration','BulletArmorReduction'],
    'Crippling Headshot': ['DebuffDuration', 'HealAmpReceivePenaltyPercent', 'BulletResistReduction', 'MagicResistReduction'],
    'Siphon Bullets': ['BulletResist', 'HealthStealPctHero', 'ProcCooldown', 'StealDuration'],
    'Toxic Bullets': ['BuildUpPerShot', 'BuildUpDuration', 'DotHealthPercent', 'DotDuration', 'HealAmpReceivePenaltyPercent'],
    'Inhibitor': ['BuildUpPerShot', 'BuildUpDuration', 'DebuffDuration', 'OutgoingDamagePenaltyPercent', 'HealAmpReceivePenaltyPercent'],
    'Spirit Burn': ['DamageThreshold', 'ExplosionDamage', 'DPS', 'DebuffDuration', 'HealAmpReceivePenaltyPercent', 'ImmunityDuration'],
    'Plated Armor': ['DeflectionPercent','BulletProcDeflectionPercent'],
    'Rusted Barrel': ['AbilityCooldown','AbilityDuration','AbilityCastRange','FireRateSlow','BulletArmorReduction'],
    'Suppressor': ['AbilityDuration','FireRateSlow','BulletResist'],
    "Hunter's Aura": ['Radius','FireRateSlow','BulletArmorReduction'],
    "Enchanter's Emblem": ['TechResist','LifeThreshold','TechPower'],
    'Silence Wave': ['AbilityCooldown','AbilityDuration','AbilityCastRange','Damage'],
    'Cursed Relic': ['AbilityCooldown','AbilityDuration','AbilityCastRange','OutgoingDamagePenaltyPercent'],
    'Silencer': ['TechResist','TechDamageReduction','SilenceDuration','DebuffDuration','ImmunityDuration','BuildUpPerShot','BuildUpDuration'],
    'Escalating Resilience': ['MaxArmorStacks','BulletResistPerStack','BulletResistDuration'],
    'Armor Piercer': ['ProcChance'], 'Grit': ['AbilityCooldown','CombatBarrier','BarrierDuration'],
    'Guardian Ward': ['AbilityCooldown','AbilityCastRange','GuardianWardCombatBarrier','BuffDuration','CooldownReductionPctOnOthers'],
    'Colossus': ['AbilityCooldown','AbilityDuration','BuffBulletResist','BuffTechResist','BonusBaseHealth','BonusMeleeDamagePercent'],
    'Warp Stone': ['AbilityCooldown','CasterBuffDuration','BulletResist'],
    'Vortex Web': ['AbilityCooldown','AbilityDuration','AbilityCastRange','TetherDuration'],
    'Spirit Sap': ['AbilityCooldown','AbilityDuration','AbilityCastRange','MagicResistReduction','TechPowerReduction'],
    'Spirit Snatch': ['AbilityCooldown','AbilityDuration','SpiritDamage','TechArmorDamageReduction','TechArmorGain','TechPowerReduction','TechPowerGain'],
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
      effect.passive.highHealth = {above:ratio('LifeThreshold'),
        weaponMultiplier:(1 + ratio('BaseAttackDamagePercent')) * (1 + ratio('BonusFireRate'))};
      effect.limitations.push('Fire rate is approximated by equivalent sustained damage. Out-of-combat regeneration omitted.');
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
      effect.passive.closeWeapon = {range:n('CloseRangeBonusDamageRange'), bonus:ratio('CloseRangeBonusWeaponPower')};
      effect.limitations.push('Weapon power approximated as a multiplier on ordinary shots in range.');
      break;
    case 'Juggernaut':
      resist('melee', 'MeleeResistPercent');
      effect.passive.regen = n('BonusHealthRegen', 0);
      effect.passive.retaliation = {fireSlow:ratio('FireRateSlow'), duration:n('FireRateSlowDuration')};
      effect.limitations.push('Subsequent ordinary shots are attenuated per attacker. Movement speed and slow resistance omitted.');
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
    case 'Return Fire':
      effect.defense = {...active('return-fire'), bullet:ratio('BulletDamageReflectedPct'), spirit:ratio('SpiritDamageReflectedPct')};
      effect.limitations.push('Returned shots use health damage after mitigation and target bullet resist. Travel time and evasions are omitted.');
      break;
    case 'Healing Nova':
      if (n('RegenDuration') <= 0) return null;
      effect.passive.spiritPower = n('SpiritPower');
      effect.defense = {...active('healing-nova', n('RegenDuration')), heal:n('TotalHealthRegen'), range:n('AuraRadius')};
      effect.limitations.push('Base healing only, spread across the duration. Covers one ally if observed in range at cast time.');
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
      effect.limitations.push('Uses the full Shift duration. Slow movement while shifted and early cancellation are omitted.');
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
      if (rule === 'Disarming Hex') effect.offense.bullet = Math.abs(ratio('BulletArmorReduction'));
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
    case 'Spirit Burn':
      effect.offense = {kind:'spirit-burn', threshold:n('DamageThreshold'), window:n('DamageThresholdDuration', 5),
        duration:n('DebuffDuration'), immunity:n('ImmunityDuration'), tickInterval:n('TickRate', .5),
        explosion:n('ExplosionDamage'), damagePerSecond:n('DPS'), reduction:Math.abs(ratio('HealAmpReceivePenaltyPercent'))};
      effect.limitations.push('Uses effective Spirit damage per target. The explosion is credited only to the struck target. Enemy dispels and nearby splash are omitted.');
      break;
    case 'Plated Armor':
      effect.defense = {kind:'bullet-deflection', bullet:ratio('DeflectionPercent'), proc:ratio('BulletProcDeflectionPercent')};
      effect.limitations.push('Uses expected protection for aggregated shots; individual contact rolls only for explicit packets. Unidentified on-hit effects are omitted.');
      break;
    case 'Rusted Barrel':
    case 'Suppressor':
      if (rule === 'Suppressor') resist('bullet', 'BulletResist');
      effect.offense = rule === 'Suppressor' ? {kind:'fire-slow-on-spirit', duration:n('AbilityDuration'), fireSlow:ratio('FireRateSlow')} :
        {...active('fire-slow'), fireSlow:ratio('FireRateSlow'), bullet:Math.abs(ratio('BulletArmorReduction'))};
      effect.limitations.push('Models fewer ordinary shots as reduced weapon packets in the contact window. Reload and shot timing are approximated.');
      break;
    case "Hunter's Aura":
      effect.offense = {kind:'fire-slow-aura', range:n('Radius'), fireSlow:ratio('FireRateSlow'),
        bullet:Math.abs(ratio('BulletArmorReduction')), singleTarget:n('SingleTargetPlayerMultiplier', 1)};
      effect.limitations.push('Evaluates the aura by per-opponent estimated distance, not tracked positions or exact geometry.');
      break;
    case "Enchanter's Emblem":
      resist('spirit', 'TechResist');
      effect.passive.highHealth = {above:ratio('LifeThreshold'), spiritPower:n('TechPower')};
      effect.limitations.push('Out-of-combat regen and ability cooldown are omitted.');
      break;
    case 'Silence Wave':
      effect.offense = {...active('silence'), damage:n('Damage'), speed:projectileSpeed.silenceWave};
      effect.limitations.push('One target and estimated travel distance. Already-started channels are not interrupted.');
      break;
    case 'Cursed Relic':
      effect.offense = {...active('curse'), damagePenalty:Math.abs(ratio('OutgoingDamagePenaltyPercent')), speed:projectileSpeed.cursedRelic};
      effect.limitations.push('Models interruption, silence, disarm and the caster penalty. Enemy active items and buff removal need explicit combat evidence.');
      break;
    case 'Silencer':
      resist('spirit', 'TechResist');
      effect.offense = {kind:'contact-buildup', fillSeconds:n('BuildUpPerShot'), decaySeconds:n('BuildUpDuration'), decayDelay:2,
        duration:n('SilenceDuration'), immunity:n('ImmunityDuration'), spiritDuration:n('DebuffDuration'),
        spiritPenalty:Math.abs(ratio('TechDamageReduction'))};
      effect.limitations.push('Separates per-hit Spirit reduction from per-target silence buildup and its immunity.');
      break;
    case 'Escalating Resilience':
      effect.offense = {kind:'bullet-resistance-stacks', duration:n('BulletResistDuration'),
        maximum:n('MaxArmorStacks'), perStack:ratio('BulletResistPerStack')};
      effect.limitations.push('Stacks follow estimated bullet contacts and refresh together.');
      break;
    case 'Armor Piercer':
      effect.offense = {kind:'armor-piercer', chance:ratio('ProcChance')};
      effect.limitations.push('Proc bypasses positive Bullet Resist. Aggregate packets use expected chance, and piercing extra targets is omitted.');
      break;
    case 'Grit':
    case 'Guardian Ward': {
      const ward = rule === 'Guardian Ward';
      effect.defense = {...active('ward', n(ward ? 'BuffDuration' : 'BarrierDuration')),
        shield:n(ward ? 'GuardianWardCombatBarrier' : 'CombatBarrier'),
        allyRefund:ward ? ratio('CooldownReductionPctOnOthers') : 0};
      effect.limitations.push('Barrier reacts to a cue or an observed first hit. Movement bonuses are omitted.');
      break;
    }
    case 'Colossus':
    case 'Warp Stone': {
      const colossus = rule === 'Colossus';
      effect.passive.baseHealthRatio = colossus ? ratio('BonusBaseHealth') : 0;
      effect.defense = {...active('resistance-boost', n(colossus ? 'AbilityDuration' : 'CasterBuffDuration')),
        bullet:ratio(colossus ? 'BuffBulletResist' : 'BulletResist'),
        spirit:colossus ? ratio('BuffTechResist') : 0, meleeBonus:colossus ? ratio('BonusMeleeDamagePercent') : 0};
      effect.limitations.push(colossus ? 'The active slowing and dash reduction aura is omitted.' : 'Teleport and positioning are omitted.');
      break;
    }
    case 'Vortex Web':
      effect.offense = {...active('mobility-lock'), speed:projectileSpeed.vortexWeb};
      effect.limitations.push('Uses the targeted alt-cast to lock movement abilities. Group displacement and slow are omitted.');
      break;
    case 'Spirit Sap':
      effect.offense = {...active('spirit-sap'), spirit:Math.abs(ratio('MagicResistReduction')),
        powerLoss:Math.abs(n('TechPowerReduction'))};
      effect.limitations.push('Applies power loss only to attacks with known or explicitly estimated Spirit Power scaling.');
      break;
    case 'Spirit Snatch':
      effect.offense = {...active('melee-spirit-steal'), supportsMelee:1, damage:n('SpiritDamage'),
        spirit:Math.abs(ratio('TechArmorDamageReduction')), spiritGain:ratio('TechArmorGain'),
        powerLoss:Math.abs(n('TechPowerReduction')), spiritPower:n('TechPowerGain'), lightMultiplier:1-ratio('LightMeleeReduction',30)};
      effect.limitations.push('Requires melee contact, with reduced light effects. The cooldown is shared across targets.');
      break;
  }
  // A missing critical property must not silently become a guessed numeric effect.
  const numeric = value => value === undefined || typeof value === 'number' && !Number.isFinite(value) ||
    value && typeof value === 'object' && Object.values(value).some(numeric);
  if (numeric(effect.passive) || effect.defense && numeric(effect.defense) || effect.offense && numeric(effect.offense)) return null;
  return effect;
}
