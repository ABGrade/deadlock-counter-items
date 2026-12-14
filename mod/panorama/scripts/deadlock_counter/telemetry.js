(function () {
  'use strict';

  const shop = $.GetContextPanel();
  if (typeof $.Msg !== 'function') return;

  const variant = shop.DeadlockCounterData?.lite ? 'Lite' : 'Full';
  const session = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  const client = shop.DeadlockCounterClientVersion;
  const dataset = shop.DeadlockCounterData?.metadata?.dataVersion;
  let seq = 0, match = null;
  const inventories = new Map(), shown = new Map(), deathEvents = new Set();
  const pending = [];
  let lineup = '', calculation = 0;
  let writing = false;

  function flush() {
    for (const fields of pending.splice(0,6)) $.Msg('[CounterItemsTelemetry] ' + JSON.stringify(fields));
    writing = pending.length > 0;
    if (writing) $.Schedule(.05,flush);
  }

  function record(event, second, fields = {}) {
    pending.push({
      schema:1, variant, session, match:match.epoch, seq:++seq, event,
      second:Number.isFinite(second) ? second : null, utc:new Date().toISOString(), ...fields,
    });
    if (!writing) {
      writing = true;
      $.Schedule(.05,flush);
    }
  }

  function begin(epoch, second, own, training) {
    if (match?.epoch === epoch) return;
    if (match) end('match changed');
    match = {epoch, second};
    lineup = '';
    calculation = 0;
    inventories.clear();
    shown.clear();
    deathEvents.clear();
    record('match_start', second, {client, dataset, build:variant === 'Lite' ? 'Lite-6913' : '0.8.2-test', own, training:training ?? null});
  }

  function end(reason) {
    record('match_end', match.second, {reason});
    match = null;
  }

  function inventory(slot, hero, entry, second, origin, ownershipReadMs) {
    const items = entry?.items ?? null;
    const visibility = entry?.inventory ?? 'unknown';
    const signature = JSON.stringify([hero, items, visibility]);
    if (inventories.get(slot) === signature) return;
    inventories.set(slot, signature);
    record('inventory',second,{slot,hero,items,visibility,origin,ownershipReadMs,ageSeconds:entry?.ageSeconds ?? null});
  }

  function observe(snapshot, origin) {
    const {own, training, matchEpoch, matchSecond, enemies, enemyLoadouts, ownLoadout, ownHudItems, diagnostic} = snapshot;
    const phase = diagnostic?.phase;
    if (match && (Number.isSafeInteger(matchEpoch) && match.epoch !== matchEpoch ||
        phase === 'postgame' || phase === 'draft')) end('left match');
    // A death replay shares the current match epoch.
    if (phase === 'spectator' || !snapshot.ready || !own || !Number.isSafeInteger(matchEpoch)) return;
    begin(matchEpoch, matchSecond, own, training);
    const allies = (snapshot.allies ?? []).map(ally => ally.hero ?? ally);
    const signature = JSON.stringify([own, allies, enemies]);
    if (signature !== lineup) {
      lineup = signature;
      record('lineup',matchSecond,{own,allies,enemies,phase,origin});
    }
    if (Number.isFinite(matchSecond)) match.second = matchSecond;
    const personal = ownLoadout ?? (Array.isArray(ownHudItems) ? {
      items:ownHudItems, inventory:snapshot.ownHudInventory ?? 'partial',
    } : null);
    if (personal || !inventories.has('own')) inventory('own',own,personal,matchSecond,origin,snapshot.ownershipReadMs);
    snapshot.allies?.forEach((ally,index) => {
      if (ally.hero) inventory('ally:' + (index + 1),ally.hero,ally,matchSecond,origin);
    });
    if (variant === 'Lite') return;
    enemies.forEach((hero,index) => inventory(String(index + 1),hero,enemyLoadouts?.[index],matchSecond,origin));
  }

  function death(status, sample, recap, heroFromArtwork) {
    const {localHero, deathCount, matchEpoch, matchSecond} = status;
    if (!localHero || !Number.isSafeInteger(matchEpoch) || !(deathCount > 0)) return;
    begin(matchEpoch, matchSecond, localHero, status.training);
    if (Number.isFinite(matchSecond)) match.second = matchSecond;
    const key = deathCount + '/' + sample;
    if (deathEvents.has(key)) return;
    deathEvents.add(key);
    const sources = recap?.sources.flatMap(source => {
      const hero = heroFromArtwork?.(source.artwork);
      return hero ? [{hero, damage:source.total, killingBlow:!!source.killingBlow}] : [];
    }) ?? [];
    const finishing = recap?.finishingHit;
    const finishingHit = finishing && {hero:heroFromArtwork?.(finishing.artwork) ?? null,
      ability:finishing.ability ?? null, sourceDamage:finishing.sourceDamage ?? null};
    const damage = recap?.damage;
    record('death',matchSecond,{death:deathCount,own:localHero,sample,total:recap?.total ?? null,
      damage:damage && Object.keys(damage).length ? damage : null,
      partial:recap ? !!recap.partial : null,sources,sourceMethod:recap?.sourceMethod,finishingHit:finishingHit ?? null});
  }

  function calculated(snapshot, result, failure, timing) {
    if (!match || match.epoch !== snapshot.matchEpoch) return null;
    const id = ++calculation;
    const details = result?.diagnostic;
    const trace = result?.telemetry;
    const deaths = snapshot.deaths ?? [];
    record('calculation',snapshot.matchSecond,{id,mode:variant === 'Lite' ? 'lite' : failure ? 'fallback' : 'live',error:failure ?? null, timing,
      own:snapshot.own, ownSouls:snapshot.ownLoadout?.souls ?? null, scenarioCount:details?.scenarioCount,
      minute:Number.isFinite(snapshot.minute) ? snapshot.minute : null,
      rated:details?.rated, damageMix:details?.damageMix,
      deathIds:deaths.map(death => death.id), deathAges:deaths.map(death => death.ageSeconds ?? null),
      ownRecentItem:snapshot.ownLoadout?.recentItem ?? null,
      ownFreeSlots:snapshot.ownLoadout?.freeSlots ?? null,
      allyInventoryAges:snapshot.allies?.map(ally => ally.ageSeconds ?? null),
      enemyInventoryAges:snapshot.enemies.map((_, index) => snapshot.enemyLoadouts?.[index]?.ageSeconds ?? null),
      enemiesWithItems:details?.partialInventories, inventoryRead:snapshot.diagnostic?.inventory});
    const scores = (scope, rows) => {
      for (let start = 0; start < rows.length; start += 8) {
        record('scores',snapshot.matchSecond,{calculation:id,scope,offset:start,rows:rows.slice(start,start + 8)});
      }
    };
    if (trace) {
      scores('team',trace.team);
      trace.bySlot.forEach((rows,index) => scores(String(index + 1),rows));
    }
    return id;
  }

  function displayed(snapshot, id, view, budget, groups) {
    if (!match || match.epoch !== snapshot.matchEpoch || !id) return;
    for (const [slot, rows] of groups) {
      const cards = rows.map(item=>[item.key,item.liveScore ?? (Number.isFinite(item.score) ? Math.round(item.score*1000)/1000 : null)]);
      const key = slot + '/' + view;
      const signature = JSON.stringify([id,budget,cards]);
      if (shown.get(key) === signature) continue;
      shown.set(key,signature);
      record('display',snapshot.matchSecond,{calculation:id,view,budget,slot,cards});
    }
  }

  function tab(snapshot, outcome, elapsedMs, calculation) {
    if (variant !== 'Full' || !match || match.epoch !== snapshot?.matchEpoch) return;
    record('tab',snapshot.matchSecond,{outcome,elapsedMs,calculation:outcome === 'closed' ? null : calculation});
  }

  shop.DeadlockCounterTelemetry = {observe,death,calculated,displayed,tab};
})();
