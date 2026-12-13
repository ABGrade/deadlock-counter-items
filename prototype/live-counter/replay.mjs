const marker = '[CounterItemsTelemetry] ';
const events = new Set(['match_start', 'match_end', 'lineup', 'inventory', 'death', 'calculation', 'scores', 'display']);
const damageChannels = ['bullet', 'spirit', 'melee', 'weapon'];
const array = value => Array.isArray(value) ? value : [];
const number = value => Number.isFinite(value) && value >= 0 ? value : null;
const integer = value => Number.isSafeInteger(value) && value >= 0;
const name = value => typeof value === 'string' && value.length ? value : null;
const itemKey = value => typeof value === 'string' && /^upgrade_[a-z0-9_]+$/.test(value);
const slotNumber = value => /^[1-6]$/.test(value);

function readRecords(text) {
  const groups = new Map();
  for (const line of text.split(/\r?\n/)) {
    const raw = line.trim();
    const index = raw.indexOf(marker);
    if (index < 0 && !raw.startsWith('{')) continue;
    let row;
    try {
      row = JSON.parse(raw.startsWith('{') ? raw : raw.slice(index + marker.length));
    } catch {
      continue;
    }
    if (row?.schema !== 1 || !events.has(row.event) || !integer(row.match) ||
        typeof row.session !== 'string' || !/^[a-z0-9-]{1,80}$/i.test(row.session)) continue;
    const key = `${row.session}/${row.match}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

function readDamage(value) {
  if (!value || typeof value !== 'object') return null;
  const entries = damageChannels.flatMap(channel => number(value[channel]) === null ? [] : [[channel, value[channel]]]);
  return entries.length ? Object.fromEntries(entries) : null;
}

function deathSummary(row) {
  const sources = array(row.sources).filter(source => source && (name(source.hero) || slotNumber(source.slot)))
    .map(source => ({
      hero:name(source.hero), slot:slotNumber(source.slot) ? String(source.slot) : null,
      damage:readDamage(source.damage) ?? number(source.damage), total:number(source.total),
      killingBlow:source.killingBlow === true,
    }));
  const finishing = row.finishingHit;
  return {
    id:row.death, second:number(row.second), sample:name(row.sample), total:number(row.total),
    damage:readDamage(row.damage), partial:typeof row.partial === 'boolean' ? row.partial : null, sources,
    finishingHit:finishing ? {
      hero:name(finishing.hero), ability:name(finishing.ability), sourceDamage:number(finishing.sourceDamage),
    } : null,
  };
}

function deathsForFrame(deaths, ids, ages, second, enemies) {
  return ids.flatMap((id, index) => {
    const report = deaths.get(id);
    if (!report || report.sample === 'unavailable') return [];
    const sources = report.sources.flatMap(source => {
      const slots = enemies.filter(enemy => source.slot === null ? enemy.hero === source.hero :
        enemy.slot === source.slot && (source.hero === null || enemy.hero === source.hero));
      if (slots.length !== 1) return [];
      const damage = typeof source.damage === 'number' ? null : source.damage;
      const total = source.total ?? number(source.damage);
      if (!damage && !total) return [];
      return [{slot:slots[0].slot, ...(total === null ? {} : {total}), ...(damage ? {damage} : {})}];
    });
    const age = second === null || report.second === null ? 0 : Math.max(0, second - report.second);
    return [{
      id, ageSeconds:number(ages[index]) ?? Math.floor(age / 30) * 30,
      total:report.total, damage:report.damage, partial:report.partial === true, sources,
    }];
  });
}

function playerLoadout(enemy, observation, ageSeconds) {
  if (observation?.hero !== enemy.hero) return {...enemy, inventory:'unknown'};
  const items = array(observation.items).filter(itemKey);
  const complete = Array.isArray(observation.items) && observation.visibility === 'complete';
  if (!complete && !items.length && observation.visibility !== 'partial') {
    return {...enemy, inventory:'unknown'};
  }
  return {
    ...enemy, items, inventory:complete ? 'complete' : 'partial',
    ageSeconds:number(ageSeconds) ?? number(observation.ageSeconds) ?? 0,
  };
}

function scoreRows(pages = new Map()) {
  return [...pages.entries()].sort(([a], [b]) => a - b).flatMap(([, rows]) => rows);
}

function matchReplay(key, rows) {
  const replay = {key, own:'', training:false, build:null, client:null, lastSecond:0, frames:[], deaths:[]};
  const inventory = new Map();
  const deaths = new Map();
  const recorded = new Map();
  let lineup = null;
  let allies = [];
  if (rows.every(row => integer(row.seq))) rows.sort((a, b) => a.seq - b.seq);
  const sequences = new Set();
  for (const row of rows) {
    if (integer(row.seq)) {
      if (sequences.has(row.seq)) continue;
      sequences.add(row.seq);
    }
    const second = number(row.second);
    replay.lastSecond = Math.max(replay.lastSecond, second ?? 0);
    if (row.event === 'match_start') {
      replay.own = name(row.own) ?? replay.own;
      replay.training = row.training === true;
      replay.build = name(row.build);
      replay.client = number(row.client);
    } else if (row.event === 'lineup') {
      replay.own = name(row.own) ?? replay.own;
      allies = array(row.allies).slice(0, 5);
      lineup = array(row.enemies).slice(0, 6);
      if (!replay.build && row.phase === 'training') replay.training = true;
    } else if (row.event === 'inventory') {
      if (row.slot === 'own' || /^ally:[1-5]$/.test(row.slot) || slotNumber(row.slot)) inventory.set(String(row.slot), row);
    } else if (row.event === 'death' && integer(row.death)) {
      if (!deaths.has(row.death) || row.sample !== 'unavailable') deaths.set(row.death, deathSummary(row));
    } else if (row.event === 'calculation' && integer(row.id)) {
      const hero = name(row.own) ?? name(replay.own) ?? name(inventory.get('own')?.hero);
      if (!hero) continue;
      replay.own ||= hero;
      const own = {hero};
      const personal = inventory.get('own');
      if (personal?.hero === hero && Array.isArray(personal.items)) own.items = personal.items.filter(itemKey);
      if (integer(row.ownSouls)) own.souls = row.ownSouls;
      if (own.items?.includes(row.ownRecentItem)) own.recentItem = row.ownRecentItem;
      if (row.ownFreeSlots === 0 && own.items?.length === 12) {
        own.freeSlots = 0;
        own.autoReplace = true;
      }
      const slots = lineup ? lineup.map((heroName, index) => [String(index + 1), heroName]) :
        [...inventory].filter(([slot]) => slotNumber(slot)).sort(([a], [b]) => Number(a) - Number(b))
          .map(([slot, observation]) => [slot, observation.hero]);
      const enemies = slots.flatMap(([slot, heroName]) => name(heroName) ?
        [playerLoadout({hero:heroName, slot}, inventory.get(slot), row.enemyInventoryAges?.[Number(slot) - 1])] : []);
      const minute = number(row.minute);
      const deathIds = array(row.deathIds).slice(0, 12);
      const input = {
        ...(allies.length ? {allies:allies.flatMap((ally, index) => name(ally) && ally !== hero ?
          [playerLoadout({hero:ally}, inventory.get('ally:' + (index + 1)), row.allyInventoryAges?.[index])] : [])} : {}),
        own, enemies, minute:minute ?? Math.floor((second ?? 0) / 60),
        deaths:deathsForFrame(deaths, deathIds, array(row.deathAges), second, enemies),
        scenarioCount:integer(row.scenarioCount) && row.scenarioCount >= 4 && row.scenarioCount <= 120 ? row.scenarioCount : 12,
      };
      replay.frames.push({
        id:row.id, second, minute, input, recorded:null, deathIds:deathIds.filter(integer),
        damageMix:readDamage(row.damageMix), mode:row.mode === 'lite' ? 'lite' : row.mode === 'fallback' ? 'fallback' : 'live',
      });
    } else if (row.event === 'scores' || row.event === 'display') {
      const id = row.calculation;
      if (!integer(id)) continue;
      if (!recorded.has(id)) recorded.set(id, {scores:new Map(), displays:[]});
      const {scores, displays} = recorded.get(id);
      if (row.event === 'scores') {
        const scope = String(row.scope);
        if (scope !== 'team' && !slotNumber(scope)) continue;
        if (!scores.has(scope)) scores.set(scope, new Map());
        const page = array(row.rows).flatMap(entry => {
          const [key, score, exact, cost, status] = array(entry);
          if (!itemKey(key) || ![score, exact, cost].every(Number.isFinite) || !name(status)) return [];
          return [[key, score, exact, cost, status]];
        });
        scores.get(scope).set(integer(row.offset) ? row.offset : 0, page);
      } else if (['team', 'heroes'].includes(row.view) && integer(row.budget) &&
          (slotNumber(row.slot) || ['best', 'defense', 'hybrid'].includes(row.slot))) {
        const cards = array(row.cards).flatMap(entry => {
          const [key, score] = array(entry);
          return itemKey(key) && (score === null || Number.isFinite(score)) ? [[key, score]] : [];
        });
        displays.push({second, view:row.view, budget:row.budget, slot:String(row.slot), cards});
      }
    }
  }
  for (const frame of replay.frames) {
    const entry = recorded.get(frame.id);
    const enemySlots = frame.input.enemies.map(enemy => Number(enemy.slot));
    const scoreSlots = [...(entry?.scores.keys() ?? [])].filter(slotNumber).map(Number);
    const slotCount = Math.max(0, ...enemySlots, ...scoreSlots);
    frame.recorded = {
      team:scoreRows(entry?.scores.get('team')),
      bySlot:Array.from({length:slotCount}, (_, index) => scoreRows(entry?.scores.get(String(index + 1)))),
      displays:entry?.displays ?? [],
    };
  }
  replay.deaths = [...deaths.values()];
  return replay;
}

export function parseReplays(text) {
  return [...readRecords(text)].map(([key, rows]) => matchReplay(key, rows));
}
