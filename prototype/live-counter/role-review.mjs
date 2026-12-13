import {coveredSeconds} from './fight.mjs';

const dimensions = ['survival', 'health', 'damageDealt', 'healingDenied', 'allyHealth', 'actionUptime'];
const protectionWindows = new Set(['activate', 'barrier', 'parry-attempt']);

// Editorial weights for the experimental review. The simulator supplies the deltas.
const weightsByRole = {
  farm:      [.22, .08, .42, .04, .03, .21],
  carry:     [.22, .08, .50, .04, .02, .14],
  pick:      [.28, .09, .38, .04, .05, .16],
  zone:      [.29, .17, .34, .03, .07, .10],
  frontline: [.38, .22, .21, .03, .06, .10],
  initiate:  [.35, .20, .20, .03, .07, .15],
  support:   [.26, .09, .14, .12, .25, .14],
};

const topTierCost = 6400;
const basicItemCost = 800;
const boundedDifference = (difference, scale) => Math.max(-1, Math.min(1, difference / Math.max(1, scale)));
const visibleScore = points => points > 0 ? Math.round(105 * points / (points + 5)) : 0;
const blockedSeconds = state => state.actionBlockedSeconds ?? state.controlSeconds ?? 0;
const remainingHealth = state => state.alive ? state.health : 0;
const uptime = (state, duration) => 1 - Math.min(1, blockedSeconds(state) / duration);

function valueItem(outcomes, scenarios, weights, item, slotChange) {
  const components = Object.fromEntries([...dimensions, 'purchase'].map(name => [name, 0]));
  const evidence = {meanDamageDelta:0, meanLostDamage:0, meanDamageTakenDelta:0, meanHealthDelta:0,
    meanActionBlockedDelta:0, activationShare:0, meanActiveSeconds:0};
  for (const {id, probability, importance, before, after} of outcomes) {
    const scenario = scenarios.get(id);
    const duration = Math.max(.1, scenario.duration ?? scenario.events?.at(-1)?.time ?? 1);
    const damageDelta = after.damageDealt - before.damageDealt;
    const healthDelta = remainingHealth(after) - remainingHealth(before);
    const healthWithinBaseline = Math.min(before.maxHealth, remainingHealth(after)) - remainingHealth(before);
    const differences = [
      Number(after.alive) - Number(before.alive),
      boundedDifference(healthWithinBaseline, before.maxHealth),
      boundedDifference(damageDelta, before.maxHealth),
      boundedDifference(after.healingDenied - before.healingDenied, before.maxHealth),
      boundedDifference(after.allyHealth - before.allyHealth, scenario.allyMaxHealth ?? 1000),
      uptime(after, duration) - uptime(before, duration),
    ];
    const mass = probability * importance * 100;
    for (const [index, name] of dimensions.entries()) components[name] += differences[index] * weights[index] * mass;
    evidence.meanDamageDelta += probability * damageDelta;
    evidence.meanLostDamage += probability * Math.max(0, -damageDelta);
    evidence.meanDamageTakenDelta += probability * (after.damageTaken - before.damageTaken);
    evidence.meanHealthDelta += probability * healthDelta;
    evidence.meanActionBlockedDelta += probability * (blockedSeconds(after) - blockedSeconds(before));
    const end = after.engagementEnd ?? duration;
    const windows = after.actions.filter(action => action.item === item.key && action.target === 'self' &&
      protectionWindows.has(action.type) && Number.isFinite(action.until) && action.time <= end);
    if (windows.length) {
      evidence.activationShare += probability;
      evidence.meanActiveSeconds += probability * coveredSeconds(windows.map(action =>
        [action.time, Math.min(action.endedAt ?? action.until, end)]));
    }
  }
  const combatValue = Object.values(components).reduce((sum, points) => sum + points, 0);
  const investment = item.netCost + basicItemCost * Math.max(0, slotChange);
  // Spending reduces the purchase value of a combat gain. It cannot improve a loss.
  components.purchase = -Math.max(0, combatValue) * investment / (topTierCost + investment);
  const roleValue = combatValue + components.purchase;
  return {roleValue, roleScore:visibleScore(roleValue), components, evidence};
}

export function reviewRoleFit(result, {budget = topTierCost, role = result?.own?.role} = {}) {
  if (!result?.review) throw new TypeError('reviewRoleFit requires an analysis with review enabled');
  if (!(Number.isFinite(budget) && budget > 0)) throw new RangeError('budget must be a positive number');
  const {hero} = result.own;
  if (!Object.hasOwn(weightsByRole, role)) throw new RangeError('Неизвестная роль для эксперимента.');
  const weights = weightsByRole[role];
  const scenarios = new Map(result.review.scenarios.map(scenario => [scenario.id, scenario]));
  const outcomes = new Map(result.review.items.filter(Boolean).map(row => [row.key, row.outcomes]));
  const liveRanks = new Map(result.byBudget[budget]?.team.map((item, index) => [item.key, index + 1]));
  const items = result.team.filter(item => item.netCost <= budget && item.status !== 'slot-blocked').map(item => {
    const slotChange = 1 - (item.upgradeFrom?.length ?? 0) - Number(!!item.replacement);
    const recorded = outcomes.get(item.key);
    const scored = recorded?.length ? valueItem(recorded, scenarios, weights, item, slotChange) :
      {roleValue:null, roleScore:null, components:null, evidence:null};
    return {key:item.key, name:item.name, nameRu:item.nameRu, status:item.status,
      liveScore:visibleScore(item.scoreExact), liveRank:liveRanks.get(item.key) ?? null,
      netCost:item.netCost, walletCost:item.walletCost, slotChange, ...scored};
  }).sort((a, b) => (b.roleValue ?? -Infinity) - (a.roleValue ?? -Infinity) ||
    (a.liveRank ?? Infinity) - (b.liveRank ?? Infinity) || a.netCost - b.netCost);
  return {hero, role, budget, weights:Object.fromEntries(dimensions.map((name, index) => [name, weights[index]])),
    items:items.map((item, index) => ({...item, roleRank:item.roleValue == null ? null : index + 1})),
    assumptions:[
      'Веса отражают задачу роли. Обе оценки используют одни и те же сценарии боя.',
      'Ролевая оценка учитывает итоговый урон, предотвращённое лечение, здоровье, выживание и возможность действовать.',
      'Окно личной защиты усредняется по всем боям и обрезается при смерти, отступлении, расходе барьера или парирования. Если откат не задан, предмет готов к началу каждого боя.',
      'Доплата и каждый новый занятый слот уменьшают положительную ценность покупки. Вес слота равен 800 душам в этой шкале.',
      'Без сопоставимых исходов боя остаётся только текущая оценка.',
    ]};
}

function victorInput(aura) {
  const skill = aura ? {ability:'Aura of Suffering', persistsAfterCaster:true, appliedAt:.25} : {};
  return {
    minute:24,
    own:{hero:'Victor', role:'frontline', maxHealth:1000, reaction:{median:.25, sigma:.05}},
    enemies:[{hero:'Bebop', slot:'bebop', maxHealth:1800}],
    candidates:['Ethereal Shift', 'Colossus', 'Spellbreaker', 'Spirit Resilience'],
    scenarios:[{id:aura ? 'victor-aura' : 'victor-control', duration:8, probability:1, importance:1, events:[
      {time:2, kind:'attack', source:'bebop', target:'self', ability:'Sticky Bomb', channel:'spirit',
        damage:520, cueLead:.8, cueReliability:1, burst:true, distance:5},
      {time:6.5, kind:'attack', source:'bebop', target:'self', channel:'spirit', damage:120, distance:5},
      ...[.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5].map(time => ({time, kind:'output', source:'own', target:'enemy',
        targetSource:'bebop', channel:'spirit', delivery:'spirit', damage:40, distance:5, ...skill})),
    ]}],
  };
}

export const roleReviewPresets = {
  victorAura:{label:'Виктор · активная Aura of Suffering',
    description:'Ручной сценарий с заданными тиками ауры, запущенной до Развоплощения.', input:victorInput(true)},
  victorControl:{label:'Виктор · действия без ауры',
    description:'Контрольный ручной сценарий с тем же потенциальным уроном от отдельных действий.', input:victorInput(false)},
};
