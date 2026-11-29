import { heroRoles } from './roles.mjs';

export const phaseLabels = {any:'Весь матч', early:'Начало', mid:'Середина', late:'Поздняя игра'};
export const intentLabels = {
  farm:'Фарм и разгон', carry:'Основной урон', pick:'Поиск целей', initiate:'Инициация',
  frontline:'Фронтлайн', support:'Поддержка', zone:'Зонирование',
};

const phases = ['early','mid','late'];

const purposes = {
  'Rebuttal':'protection', 'Counterspell':'protection', 'Dispel Magic':'protection',
  'Debuff Reducer':'protection', 'Reactive Barrier':'protection', 'Indomitable':'protection',
  'Unstoppable':'protection', 'Ethereal Shift':'protection',
  'Slowing Hex':'catch', 'Vortex Web':'catch', 'Capacitor':'catch', 'Knockdown':'catch',
  'Cursed Relic':'catch', 'Silence Wave':'catch',
  'Silencer':'pressure', 'Toxic Bullets':'pressure', 'Spirit Burn':'pressure',
  'Crippling Headshot':'pressure', 'Inhibitor':'pressure', 'Spirit Snatch':'pressure',
  'Siphon Bullets':'sustain', 'Divine Barrier':'ally',
};

const roleWeights = {
  farm:{protection:1.03, pressure:.95},
  pick:{catch:1.13, pressure:1.05, ally:.93},
  carry:{pressure:1.12, catch:.98, protection:1.02, ally:.93},
  frontline:{protection:1.10, sustain:1.10, pressure:.94},
  initiate:{catch:1.06, protection:1.05},
  support:{ally:1.15, catch:1.04, pressure:.95},
  zone:{catch:1.04, pressure:1.04},
};

const costByPhase = {
  early:{3200:.86, 6400:.67}, mid:{6400:.92}, late:{6400:1.02},
};
const channelWeight = {any:.15, early:.06, mid:.20, late:.27};

export function assessBuyer(item, rule, {own, phase, purchases}) {
  const profile = heroRoles[own];
  const intent = profile?.[phase];
  const purpose = purposes[item.name] ?? (rule.selfProtection ? 'protection' : undefined);
  const weightFor = role => roleWeights[role]?.[purpose] ?? 1;
  let roleWeight = profile && phase === 'any' ?
    phases.reduce((sum, stage) => sum + weightFor(profile[stage]), 0) / phases.length : weightFor(intent);
  let reason;
  if (profile?.channel && item.name === 'Unstoppable') {
    roleWeight += channelWeight[phase];
    reason = `Включи Unstoppable перед ${profile.channel}, чтобы защитить окно способности от подходящего контроля.`;
  }
  if (profile?.channel && item.name === 'Slowing Hex' && intent === 'pick') {
    roleWeight += .07;
    reason = `Наложи Slowing Hex на мобильную цель перед ${profile.channel}, чтобы закрыть ей выход через способность перемещения.`;
  }
  if (item.name === 'Silencer' && ['carry','pick'].includes(intent)) {
    reason = 'Стрельба одновременно наносит урон, ослабляет Spirit-урон цели и накапливает немоту.';
  }
  if (purpose === 'protection' && intent === 'frontline') {
    reason ??= 'Защита помогает дольше оставаться в бою на первой линии.';
  }

  const record = purchases?.heroes?.[own];
  const sample = record?.items?.[item.name];
  const hasSample = Number.isFinite(sample?.count) && record.matches > 0;
  const phaseCount = hasSample && Number.isFinite(sample[phase]) ? sample[phase] : undefined;
  const observed = hasSample ? {count:sample.count, matches:record.matches, meanMinute:sample.meanMinute, phaseCount} : undefined;
  // Popularity is a small prior. Phase counts describe purchases of this item, not matches won.
  const usageWeight = hasSample && sample.count >= 25 ? Math.min(.08, .20 * sample.count / record.matches) : 0;
  const timingWeight = hasSample && sample.count >= 25 && phaseCount !== undefined ?
    .08 * (phaseCount / sample.count - 1/3) : 0;
  const factor = roleWeight * (costByPhase[phase]?.[item.cost] ?? 1) * (1 + usageWeight + timingWeight);
  return {factor, reason, observed};
}
