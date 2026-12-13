import {heroRoles} from '../../roles.mjs';
import {profiles, spiritFromGun} from '../../profiles.mjs';

// A single defensive purchase is weak evidence of a role switch. Require a
// coherent pair and a lead over the other plans, even with partial HUD data.
const plans = {
  support:['Healing Nova','Guardian Ward','Rescue Beam','Divine Barrier','Healing Tempo','Heroic Aura'],
  carry:['Glass Cannon','Lucky Shot','Ricochet','Titanic Magazine','Vampiric Burst','Frenzy','Burst Fire','Intensifying Magazine','Swift Striker','Sharpshooter'],
  frontline:['Colossus','Torment Pulse','Lifestrike','Melee Charge','Crushing Fists','Fortitude','Berserker'],
  initiate:['Majestic Leap','Phantom Strike','Vortex Web','Unstoppable'],
  pick:['Shadow Weave','Veil Walker','Stalker','Cursed Relic'],
  zone:['Greater Expansion','Alchemical Fire','Scourge'],
};
export function inferRole(hero, phase, items, override) {
  if (override && override !== 'auto') return override;
  const fallback = heroRoles[hero]?.[phase] ?? 'carry';
  if (!items?.length) return fallback;
  const observed = new Set(items);
  const votes = Object.entries(plans).map(([role, names]) =>
    [role, names.filter(name => observed.has(name)).length]).sort((a,b) => b[1] - a[1]);
  return votes[0][1] >= 2 && votes[0][1] > votes[1][1] ? votes[0][0] : fallback;
}

const gunEffects = new Set(['headshot-vulnerability','max-health-steal','contact-buildup','bullet-resistance-stacks','armor-piercer']);
const spiritEffects = new Set(['antiheal-on-spirit','spirit-burn','fire-slow-on-spirit']);
const roleNames = {support:'Поддержка', carry:'Керри', frontline:'Фронтлайн', initiate:'Инициация',
  pick:'Поиск целей', zone:'Зонирование', farm:'Фарм'};
const clamp = (x,lo,hi) => Math.min(hi,Math.max(lo,x));
const styleNames = {gun:'оружие',spirit:'дух',melee:'ближний бой'};

function deliveryFit(effect, buyer) {
  const {distribution, hero, distance, role} = buyer;
  const kind = effect.offense?.kind;
  const gun = distribution.bullet + (spiritFromGun[hero] ? .4 * distribution.spirit : 0);
  if (gunEffects.has(kind)) return clamp(.13 + 1.35 * gun, .18, 1.12);
  if (spiritEffects.has(kind)) return clamp(.3 + 1.65 * distribution.spirit, .35, 1.1);
  if (kind === 'melee-spirit-steal') return distance <= 8 ? 1 : .15;
  if (effect.defense?.meleeBonus) return (role === 'frontline' || role === 'initiate' ? 1 : .6)
    * (distance <= 8 ? 1 : .6);
  if (effect.defense?.allyRefund || effect.defense?.kind === 'divine-barrier') return role === 'support' ? 1.25 : .72;
  return 1;
}

// Pool by the buyer's job in this phase. The group is only a prior, never a
// claim that two purchases occurred together or that a popular item wins.
export function createBuyerFit(purchases) {
  const groups = new Map();
  const columns = new Map((purchases?.metadata?.opponents ?? []).map((name,i)=>[name,i]));
  const observed = new Set();
  for (const record of Object.values(purchases?.heroes ?? {})) {
    for (const name of Object.keys(record.items)) observed.add(name);
  }
  function cohort(phase, role) {
    const key = phase + '/' + role;
    if (groups.has(key)) return groups.get(key);
    const group = {matches:0, counts:new Map()};
    for (const [hero, record] of Object.entries(purchases?.heroes ?? {})) {
      if (heroRoles[hero]?.[phase] !== role || !(record.matches > 0)) continue;
      group.matches += record.matches;
      for (const [name, sample] of Object.entries(record.items)) {
        group.counts.set(name, (group.counts.get(name) ?? 0) + sample.count);
      }
    }
    groups.set(key, group);
    return group;
  }
  return function buyerFit(item, effect, buyer, minute, mode, opponents = []) {
    const {role, hero, phase} = buyer;
    const record = purchases?.heroes?.[hero];
    const sample = record?.items?.[item.name];
    const matches = observed.has(item.name) ? record?.matches ?? 0 : 0;
    const count = sample?.count ?? 0;
    const group = cohort(phase, role);
    const peerRate = (group.counts.get(item.name) ?? 0) / Math.max(1,group.matches);
    const style = buyer.buildStyle ?? buyer.style;
    const changed = role !== heroRoles[hero]?.[phase] ||
      (styleNames[style] && !profiles[hero]?.[1]?.includes(style));
    const prior = changed ? Math.max(matches * 2, 200) : 180;
    const rate = (count + prior * peerRate) / (matches + prior);
    // Saturation limits the advantage of ubiquitous items. Missing rows in a
    // complete one-purchase export are censored observations, never a hard ban.
    const players = sample?.players ?? count;
    const trust = matches / (matches + 160) * (count && players < 10 ? .75 + .025 * players : 1);
    const usage = 1 + trust * (1.14 * rate / (rate + .017) - .88);
    const [early,late] = purchases?.metadata?.phaseCutoffsMinutes ?? [12,24];
    const bucket = minute < early ? 'early' : minute < late ? 'mid' : 'late';
    const timing = Number.isFinite(sample?.[bucket]) && count > 0 ?
      1 + .42 * (sample[bucket] / count - 1/3) * count / (count + 35) : 1;
    const cost = mode.netCost + (mode.consumed.length || mode.replacement ? 0 : 800);
    const investment = 1 / (1 + cost / (phase === 'early' ? 3200 : phase === 'mid' ? 9500 : 22000));
    const delivery = deliveryFit(effect, buyer);
    const retention = minute >= late && sample?.sold > 0 ? 1 - .55 * sample.sold / (count + 35) : 1;
    const runway = minute < 10 && mode.netCost > 3200 ? .35 + .065 * minute : 1;
    // Compare the same buyer against a particular enemy to their normal rate.
    // Eight pseudo-purchases damp rare observations. Use a single positive
    // signal per lineup since six opponents share the same purchase.
    let matchup;
    if (sample?.against && count >= 20 && matches > 0) {
      for (const enemy of opponents) {
        const col = columns.get(enemy.hero);
        const games = record.opponentMatches?.[col];
        const buys = sample.against[col];
        if (!(games >= 100) || !Number.isFinite(buys) || buys > games) continue;
        const lift = (buys + 8) / (games * count / matches + 8);
        if (!matchup || lift > matchup.lift) matchup = {enemy:enemy.hero, games, buys, lift};
      }
    }
    const counter = matchup ? clamp(Math.pow(matchup.lift,changed ? .22 : .44), opponents.length > 1 ? 1 : .82,1.42) : 1;
    // Discount only an additional manual cast. Upgrading or replacing an
    // existing active does not add another button to manage.
    const active = Object.values(item.properties ?? {}).some(p => p?.tooltip_section === 'active');
    const slots = buyer.activeItems ?? [];
    const addsCast = active && !slots.some(name => mode.consumed.includes(name) || mode.replacement === name);
    const execution = addsCast ? clamp(1 - .10 * (slots.length - 1), .65, 1) : 1;
    const factor = usage * timing * investment * delivery * retention * runway * counter * execution;
    const rare = !changed && matches >= 800 && count / matches < .005 && rate < .008;
    const build = buyer.buildStyle ? ' · ' + buyer.buildStyle.split('-').map(key => styleNames[key]).join('/') : '';
    const reason = roleNames[role] + build + (matches ? ' · покупок за героя ' + count + ' на ' + matches + ' игр.' : '.') +
      (execution < 1 ? ' Активных предметов уже ' + slots.length + '.' : '') +
      (delivery < .55 ? ' Текущая сборка плохо реализует эффект.' : '');
    return {factor, matchup, counter, rare, delivery, execution, usage, timing, investment, retention, runway, count, matches, reason};
  };
}
