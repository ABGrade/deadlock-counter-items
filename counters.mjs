import { profiles, spiritFromGun } from './profiles.mjs';
import { assessBuyer, phaseLabels } from './buyer-fit.mjs';

const group = {
  gun:'weapon', bulletBurst:'weapon', melee:'melee', spirit:'spirit', spiritBurst:'spirit', spell:'spell', spellParry:'spell',
  control:'control', cleanse:'cleanse', mobility:'mobility', air:'air', channel:'channel',
  healing:'healing', tank:'tank', maxHealth:'tank',
};

// Coefficients encode mechanical relevance. 1.0 is a direct answer, 0.5 is partial mitigation.
const rules = {
  'Metal Skin': {vs:{gun:.82,bulletBurst:1}, selfProtection:true, text:'На несколько секунд блокирует оружейный урон от пуль, в том числе оружейную часть Bullet Dance. Эффекты попадания и Spirit-урон проходят.'},
  'Bullet Resilience': {vs:{gun:.76,bulletBurst:.62}, selfProtection:true, text:'Постоянное сопротивление пулям, сильнее на низком здоровье.'},
  'Battle Vest': {vs:{gun:.50,bulletBurst:.38}, selfProtection:true, text:'Недорогая защита от пуль с бонусами к собственной стрельбе при высоком здоровье.'},
  'Escalating Resilience': {vs:{gun:.67}, apply:'gun', selfProtection:true, text:'Попадания по героям постепенно накапливают сопротивление пулям.'},
  'Weapon Shielding': {vs:{gun:.46,bulletBurst:.70}, selfProtection:true, text:'Барьер при быстром получении оружейного урона.'},
  'Plated Armor': {vs:{gun:.79,bulletBurst:.58}, selfProtection:true, text:'Шанс отразить пулю или предотвратить её эффекты при попадании.'},
  'Disarming Hex': {vs:{gun:.94}, apply:'target', text:'Временно отключает основную стрельбу. Bullet Dance Haze и Assassinate Vindicta продолжают работать.'},
  'Rusted Barrel': {vs:{gun:.55}, apply:'target', text:'Дешёвое снижение скорострельности и сопротивления цели пулям.'},
  'Suppressor': {vs:{gun:.65}, apply:'spirit', text:'Spirit-урон снижает скорострельность цели.'},
  "Hunter's Aura": {vs:{gun:.70}, apply:'near', text:'Снижает скорострельность и сопротивление пулям у ближайших врагов.'},
  'Rebuttal': {vs:{melee:1}, only:{melee:['Abrams','Billy','Silver']}, text:'Усиливает успешное парирование мили-удара. Лечит и возвращает урон.'},
  'Close Quarters': {vs:{melee:.57}, selfProtection:true, text:'Пассивно даёт 20% сопротивления мили-урону. Подходит, если нужно пережить удары и сохранить слот под оружейный предмет.'},
  'Juggernaut': {vs:{melee:.72,gun:.55}, selfProtection:true, text:'Сопротивление мили-урону. Попадания по тебе также замедляют скорострельность атакующего.'},
  'Counterspell': {vs:{spell:1,spellParry:1}, text:'Парируй непосредственно перед попаданием способности. Базовое окно защиты длится 0,8 с. Уже наложенные эффекты нужно снимать отдельно.'},
  'Spirit Resilience': {vs:{spirit:.88}, selfProtection:true, text:'Постоянное Spirit-сопротивление, сильнее на низком здоровье.'},
  "Enchanter's Emblem": {vs:{spirit:.50}, selfProtection:true, text:'Недорогое Spirit-сопротивление. При высоком здоровье даёт Spirit Power и сокращает перезарядку способностей.'},
  'Spirit Shielding': {vs:{spirit:.62,spiritBurst:.83}, selfProtection:true, text:'Когда вражеские герои наносят 225 Spirit-урона за 3,5 с, срабатывает барьер и временное Spirit-сопротивление. Барьер помогает пережить продолжение комбо.'},
  'Colossus': {vs:{gun:.62,bulletBurst:.61,spirit:.62}, apply:'frontline', selfProtection:true, secondaryCoverage:.78, text:'Даёт базовое здоровье. Активный эффект на 7 с увеличивает модель на 20%, повышает оба сопротивления и усиливает мили-урон. Замедление действует в радиусе 14 м. Полезнее для героя, который регулярно сражается вплотную.'},
  'Spirit Sap': {vs:{spirit:.47}, apply:'target', text:'Снижает Spirit Power цели. Эффект зависит от скейлингов её способностей.'},
  'Spirit Snatch': {vs:{spirit:.61}, apply:'melee', text:'Удар в ближнем бою временно крадёт Spirit Power и Spirit Resist цели. Лёгкий удар даёт ослабленный эффект.'},
  'Spellbreaker': {vs:{spell:.52}, selfProtection:true, text:'Срезает один сильный входящий удар Spirit-урона. Оружейные способности и сам контроль могут пройти.', only:{spell:['Bebop','Grey Talon','Lady Geist','Lash','Pocket','Seven','Yamato']}},
  'Dispel Magic': {vs:{cleanse:1}, secondaryCoverage:.75, text:'Снимает указанные неультимативные дебаффы после наложения. Используй, пока можешь активировать предметы. Оглушение, сон и блокировка предметов мешают активации. Базовая перезарядка 45 с.'},
  'Debuff Reducer': {vs:{control:.56,cleanse:.46}, except:{control:['Dynamo']}, text:'Сокращает время действия подходящих дебаффов. Пассивная защита полезна, когда эффекты накладываются часто.'},
  'Divine Barrier': {vs:{cleanse:.71}, secondaryCoverage:.65, text:'Даёт барьер и снимает подходящие дебаффы без оглушения. Можно спасти союзника или использовать на себе.'},
  'Reactive Barrier': {vs:{control:.59}, except:{control:['Nurse Harrow','Dynamo']}, text:'Даёт барьер после подходящего контроля. Контроль срабатывает.'},
  'Indomitable': {vs:{control:.89}, except:{control:['Dynamo']}, text:'Автоматически снимает первый подходящий контроль и даёт барьер. Важен момент срабатывания.'},
  'Unstoppable': {vs:{control:.81}, text:'Включай заранее, чтобы пройти сквозь контроль. Под оглушением или сном активировать нельзя.'},
  'Ethereal Shift': {vs:{spell:.74,bulletBurst:.48}, text:'Короткая неуязвимость, чтобы переждать предсказуемый взрыв или залп.'},
  'Slowing Hex': {vs:{mobility:.99}, apply:'short', text:'На 25 м блокирует перечисленные способности перемещения. Полезен до их применения.'},
  'Vortex Web': {vs:{mobility:.82}, apply:'target', text:'Стягивает врагов и накладывает Slowing Hex.'},
  'Capacitor': {vs:{mobility:.77}, apply:'target', text:'На цели блокирует способности перемещения и расход выносливости.'},
  'Knockdown': {vs:{air:1,channel:.83}, apply:'reach', text:'Оглушает с задержкой 2 с. Против воздушных целей оглушение дольше. Для сбивания канала нужен запас времени.'},
  'Cursed Relic': {vs:{channel:1,gun:.53,mobility:.55}, apply:'short', text:'На 20 м прерывает канал и запрещает способности, стрельбу и предметы. На время снижает твой урон.'},
  'Silence Wave': {vs:{spell:.60,mobility:.61}, apply:'reach', text:'Запрещает использовать способности до входа в комбо. Уже начатый канал продолжится.'},
  'Silencer': {vs:{spell:.61,mobility:.57,spirit:.43}, apply:'gun', secondaryCoverage:.78, text:'Попадания снижают исходящий Spirit-урон цели на 25% и накапливают немоту. Сам предмет даёт 12% Spirit Resist.'},
  'Healbane': {vs:{healing:.80}, apply:'spirit', text:'Spirit-урон снижает входящее лечение цели на 35% на 8 с. Обновляй эффект на враге, который получает лечение. Смерть отмеченного героя лечит тебя.'},
  'Toxic Bullets': {vs:{healing:.94,tank:.66}, apply:'gun', secondaryCoverage:.85, text:'Стрельба накапливает кровотечение от максимального здоровья и накладывает антихил. Накопление идёт отдельно на каждой цели.'},
  'Spirit Burn': {vs:{healing:.94}, apply:'spiritBurst', text:'Значительный Spirit-урон вызывает взрыв и накладывает антихил.'},
  'Crippling Headshot': {vs:{healing:.78}, apply:'gun', text:'Попадание в голову режет входящее лечение и оба сопротивления.'},
  'Inhibitor': {vs:{healing:.97,gun:.38,spirit:.38}, apply:'gun', secondaryCoverage:.65, text:'Ограничитель. Попадания накапливают снижение исходящего урона цели и антихил. Чтобы снизить урон нескольких врагов, нужно накопить эффект на каждом.'},
  'Siphon Bullets': {vs:{maxHealth:.94}, apply:'gun', secondaryCoverage:.85, text:'Попадания крадут до 2,5% максимального здоровья цели на 17 с. Срабатывает не чаще раза в 1,2 с. Повторное срабатывание по той же цели обновляет срок кражи. Сильнее против целей с большим запасом здоровья, по которым можешь регулярно попадать.'},
  'Decay': {vs:{tank:.60,healing:.91}, apply:'short', text:'На 20 м накладывает нелетальный урон от текущего здоровья и снижает входящее лечение цели. Подходит против живучих врагов, которые могут отхилиться в бою.'},
};

const rangeFit = {
  short: {close:1, mid:.80, long:.33},
  near: {close:1, mid:.65, long:.26},
  frontline: {close:1, mid:.46, long:.28, unknown:.52},
  target: {close:1, mid:.93, long:.76},
  reach: {close:1, mid:1, long:.97},
  melee: {close:1, mid:.79, long:.36},
};

// Typical combat distance affects exposure to incoming damage independently of delivery fit.
const exposureByDistance = {close:1.22, mid:1, long:.82};

export const styleLabels = {
  gun:'Пули',
  spirit:'Spirit',
  melee:'Мили',
  'gun-spirit':'Пули + Spirit',
  'gun-melee':'Пули + мили',
  'spirit-melee':'Spirit + мили',
};

// Estimated reliability of applying an effect with each playstyle.
const triggerFit = {
  gun: {gun:1, spirit:.38, melee:.42, 'gun-spirit':.85, 'gun-melee':.85, 'spirit-melee':.42},
  spirit: {gun:.58, spirit:1, melee:.63, 'gun-spirit':.94, 'gun-melee':.63, 'spirit-melee':.94},
  melee: {gun:.28, spirit:.28, melee:1, 'gun-spirit':.28, 'gun-melee':.91, 'spirit-melee':.91},
};

const special = {
  Haze:['Metal Skin','Bullet Resilience'],
  Billy:['Rebuttal','Siphon Bullets'],
  Abrams:['Rebuttal'],
  Apollo:['Healbane'],
  'Mo & Krill':['Siphon Bullets'],
  Dynamo:['Knockdown','Unstoppable'],
  Bebop:['Dispel Magic','Counterspell'],
};

export function compareRecommendations(a, b) {
  return b.score - a.score || b.hits.length - a.hits.length || a.cost - b.cost;
}

function evaluation(item, rule, heroes, context) {
  const {distance, delivery, shotSpirit, focus} = context;
  const range = rangeFit[rule.apply];
  const trigger = triggerFit[rule.apply === 'spiritBurst' ? 'spirit' : rule.apply];
  const source = rule.apply === 'spirit' ? shotSpirit : undefined;
  const styleFit = trigger?.[delivery] ?? (trigger ? .75 : 1);
  const fit = Math.min(range?.[distance] ?? range?.unknown ?? (range ? .75 : 1), Math.max(styleFit, source?.[0] ?? 0));
  const protectionWeight = rule.selfProtection ? (exposureByDistance[distance] ?? 1) : 1;
  const hits = heroes.flatMap(name => {
    const threats = Object.entries(profiles[name]?.[3] ?? {});
    const interactions = threats.flatMap(([tag,[weight,why,parryAdvice]]) => {
      if (!rule.vs[tag] || rule.except?.[tag]?.includes(name) ||
          (rule.only?.[tag] && !rule.only[tag].includes(name))) return [];
      const power = rule.vs[tag] * weight;
      if (power < 1.2) return [];
      const tip = item.name === 'Counterspell' ? parryAdvice : undefined;
      return [{tag, group:group[tag], power, why, tip}];
    }).sort((a,b) => b.power-a.power);
    if (!interactions.length) return [];
    const [main, ...others] = interactions;
    const different = others.find(x => x.group !== main.group);
    const power = main.power + (different?.power ?? 0) * .22;
    const priority = name === focus ? 1.6 : name === 'Haze' && main.group === 'weapon' ? 1.24 : 1;
    return [{name, interactions, power:power * priority * protectionWeight}];
  }).sort((a,b) => b.power-a.power);
  if (!hits.length) return null;
  const costPenalty = item.cost >= 6400 ? 1.12 : item.cost >= 3200 ? .38 : 0;
  const [mainHit, ...otherHits] = hits;
  const impact = 1.65 * mainHit.power + (rule.secondaryCoverage ?? 1) *
    otherHits.reduce((sum, hit) => sum + hit.power, 0);
  const buyer = assessBuyer(item, rule, context);
  return {...item, ...rule, hits, fit, spiritReason:source?.[1], protectionWeight, costPenalty, buyer,
    score:impact * fit * buyer.factor - costPenalty};
}

function overlap(first, second) {
  let total = 0;
  for (const hit of first.hits) {
    const other = second.hits.find(x => x.name === hit.name);
    if (!other) continue;
    const a = hit.interactions[0];
    const b = other.interactions[0];
    if (a.group === b.group || a.why.includes(b.why) || b.why.includes(a.why)) {
      total += Math.min(hit.power * first.fit, other.power * second.fit);
    }
  }
  return total;
}

export function recommend({items, enemies, own, deliveryOverride, focus, maxCost = Infinity, phase = 'any', purchases}) {
  const heroes = [...new Set(enemies)].filter(name => profiles[name]).slice(0, 6);
  const [distance, defaultDelivery] = profiles[own] ?? [];
  const delivery = deliveryOverride || defaultDelivery;
  const shotSpirit = delivery?.startsWith('gun') ? spiritFromGun[own] : undefined;
  const context = {distance, delivery, shotSpirit, focus, own, phase:Object.hasOwn(phaseLabels, phase) ? phase : 'any', purchases};
  const candidates = items.filter(item => rules[item.name] && item.cost <= maxCost)
    .map(item => evaluation(item, rules[item.name], heroes, context))
    .filter(Boolean).sort(compareRecommendations);
  const usable = candidates.filter(item => item.fit >= .55);
  const strongest = usable[0];
  const complementary = strongest && usable.slice(1).map(item => ({
    item, marginal: item.score - 1.28 * overlap(strongest, item),
  })).sort((a,b) => b.marginal - a.marginal).find(x => x.marginal >= 2.5);
  const featured = [strongest, complementary?.item].filter(Boolean);
  const dedicated = new Set(heroes.flatMap(name => special[name] ?? []));
  if (focus) {
    const focused = usable.filter(item => item.hits.some(hit => hit.name === focus))
      .sort((a,b) => (b.hits.find(h => h.name === focus).power * b.fit - b.costPenalty / 2) -
        (a.hits.find(h => h.name === focus).power * a.fit - a.costPenalty / 2))[0];
    if (focused) dedicated.add(focused.name);
  }
  const precise = usable.filter(item => dedicated.has(item.name) && !featured.includes(item) &&
    item.hits.some(hit => (special[hit.name] ?? []).includes(item.name) || hit.name === focus));
  return {
    featured,
    precise,
    more: usable.filter(item => !featured.includes(item) && !precise.includes(item)),
    team: candidates.filter(item => item.fit < .55),
  };
}

export function recommendForHero(settings, enemy, limit = 6) {
  const {featured, precise, more, team} = recommend({...settings, enemies:[enemy]});
  const ranked = [...featured, ...precise, ...more].sort(compareRecommendations);
  const eligible = ranked.filter(item => item.score >= 2.5);
  const byPrice = new Map();
  for (const item of eligible) {
    if (!byPrice.has(item.cost)) byPrice.set(item.cost, item);
  }
  const selected = new Set([...byPrice.values()].slice(0, limit));
  const dedicated = eligible.filter(item => special[enemy]?.includes(item.name) && item.score >= ranked[0].score * .65);
  for (const item of [...dedicated, ...eligible]) {
    if (selected.size >= limit) break;
    selected.add(item);
  }
  return {shortlist:ranked.filter(item => selected.has(item)), ranked, situational:team};
}

export function teamShortlist({featured, precise, more}, limit = 10) {
  const ranked = [...featured, ...precise, ...more].sort(compareRecommendations);
  const teamThreshold = (ranked[0]?.score ?? 0) * .30;
  // Keep strong single-enemy counters even when a broad answer has a much higher team score.
  const eligible = ranked.filter(item => item.score >= 2.5 &&
    (item.score >= teamThreshold || item.hits[0].power * item.fit >= 2.4));
  const selected = new Set(featured.filter(item => eligible.includes(item)));
  const hazeAnswer = eligible.find(item => item.name === 'Metal Skin' && item.hits.some(hit => hit.name === 'Haze'));
  if (hazeAnswer) selected.add(hazeAnswer);
  for (const price of [800,1600,3200,6400]) {
    const option = eligible.find(item => item.cost === price);
    if (option) selected.add(option);
  }
  for (const item of eligible) {
    if (selected.size >= limit) break;
    selected.add(item);
  }
  return eligible.filter(item => selected.has(item));
}
