(function () {
  'use strict';

  function visible(panel) {
    return !!(panel && (typeof panel.IsValid !== 'function' || panel.IsValid()) && panel.visible !== false);
  }

  function find(panel, id) {
    return panel && panel.FindChildTraverse(id);
  }

  function withClass(panel, name) {
    return panel ? panel.FindChildrenWithClassTraverse(name) || [] : [];
  }

  function text(panel) {
    return panel && typeof panel.text === 'string' ? panel.text.trim() : '';
  }

  function artworks(panel) {
    if (!visible(panel)) return [];
    const sources = new Set();
    for (const get of [() => panel.src, () => panel.GetAttributeString?.('src', ''),
      () => panel.GetImageSource?.(), () => panel.style?.backgroundImage]) {
      try {
        const value = get();
        if (typeof value !== 'string' || !value.trim()) continue;
        const source = value.trim().replace(/^url\(\s*['"]?([^'")]+)['"]?\s*\)$/, '$1');
        if (/(?:\/images\/|\{images\}\/|^images\/)heroes\//i.test(source)) sources.add(source);
      } catch (_) {
        // The native panel only exposes some of these image accessors.
      }
    }
    return [...sources];
  }

  function resolveArtwork(panel, heroFromArtwork) {
    const heroes = new Map(artworks(panel).map(source => [heroFromArtwork(source), source]));
    heroes.delete(undefined);
    heroes.delete(null);
    heroes.delete('');
    return heroes.size === 1 ? heroes.entries().next().value : null;
  }

  function integer(label) {
    const value = text(label);
    if (!/^(?:\d+|\d{1,3}(?:[ ,.'\u00a0\u202f]\d{3})+)$/.test(value)) return null;
    const number = Number(value.replace(/\D/g, ''));
    return Number.isSafeInteger(number) ? number : null;
  }

  function percent(label) {
    const value = text(label);
    const match = value.match(/^(\d{1,3})\s*%$/);
    const number = match ? Number(match[1]) : 101;
    return number <= 100 ? number : null;
  }

  function damageByType(total, weapon, spirit) {
    if (weapon == null || spirit == null || weapon + spirit > 101) return null;
    const base = Math.max(100, weapon + spirit);
    return {weapon:total * weapon / base, spirit:total * spirit / base};
  }

  function finishingHit(artwork, label, sourceDamage) {
    const ability = text(label);
    return {artwork, ability:ability && !/^[#{]/.test(ability) ? ability.slice(0,120) : null, sourceDamage};
  }

  function fullReport(panel) {
    if (!visible(panel) || !panel.BHasClass('ShowingLastLife') ||
        ['Outgoing','Hidden','Tab','gShopOpen'].some(name => panel.BHasClass(name))) {
      return null;
    }
    const contents = find(panel, 'ReportContents');
    const breakdown = withClass(contents, 'DamageBreakdown')[0];
    const totalArea = withClass(contents, 'DamageTotal')[0];
    if (!breakdown || !visible(contents) || !visible(totalArea)) return null;
    const total = integer(withClass(totalArea, 'DamageValue')[0]);
    if (!total) return null;
    const damage = damageByType(total, percent(withClass(breakdown, 'weaponDmg')[0]), percent(withClass(breakdown, 'spiritDmg')[0]));
    return damage ? {total, damage, sources:[]} : null;
  }

  function rowsByHero(report, total, heroFromArtwork) {
    const rows = find(report, 'DamageByAbility');
    if (!visible(rows) || rows.BHasClass('HideUnitImage') || typeof heroFromArtwork !== 'function') return {sources:[]};
    const byHero = new Map();
    const finishingHits = [];
    for (const row of new Set(withClass(find(rows, 'Data'), 'AbilityDamageContainer'))) {
      if (!visible(row)) continue;
      const source = resolveArtwork(find(row, 'RowImage'), heroFromArtwork);
      const values = withClass(row, 'DamageValue').filter(visible);
      const damage = values.length === 1 ? integer(values[0]) : null;
      if (!source || !damage) continue;
      const [hero, artwork] = source;
      const entry = byHero.get(hero) ?? {artwork, total:0, killingBlow:false};
      entry.total += damage;
      if (row.BHasClass('isKillingBlow')) {
        entry.killingBlow = true;
        finishingHits.push(finishingHit(artwork, withClass(row, 'AbilityName').filter(visible)[0], damage));
      }
      byHero.set(hero, entry);
    }
    const sources = [...byHero.values()];
    if (sources.reduce((sum, source) => sum + source.total, 0) > total) return {sources:[]};
    return {sources, ...(finishingHits.length === 1 ? {finishingHit:finishingHits[0]} : {})};
  }

  function shortReport(panel) {
    if (!visible(panel)) return null;
    const summary = panel.BHasClass('hud_damage_summary') ? panel : withClass(panel, 'hud_damage_summary')[0];
    if (!visible(summary) || !summary.BHasClass('active')) return null;
    const heroes = find(summary, 'heroes');
    const sources = [];
    const finishingHits = [];
    let killingBlowSeen = false;
    for (const hero of withClass(heroes, 'hero_damage_summary')) {
      if (!visible(hero)) continue;
      const rows = withClass(find(hero, 'damages'), 'damage_snippet').filter(visible);
      const marked = rows.filter(row => row.BHasClass('isKillingBlow'));
      const killingBlow = marked.length > 0;
      killingBlowSeen = killingBlowSeen || killingBlow;
      const [source] = artworks(find(hero, 'hero_image'));
      for (const row of marked) {
        finishingHits.push(finishingHit(source ?? null, find(row, 'ability_name'), integer(find(row, 'ability_damage'))));
      }
      if (!source) continue;
      const total = rows.reduce((sum, row) => sum + (integer(find(row, 'ability_damage')) ?? 0), 0);
      if (total && Number.isSafeInteger(total)) sources.push({artwork:source, total, killingBlow});
    }
    if (!killingBlowSeen || !sources.length) return null;
    const total = sources.reduce((sum, source) => sum + source.total, 0);
    // The summary limits rows and may include damage from units outside the
    // recognised hero list. Its ratio uses an unverified denominator.
    return Number.isSafeInteger(total) ? {total, damage:{}, sources, partial:true,
      ...(finishingHits.length === 1 ? {finishingHit:finishingHits[0]} : {})} : null;
  }

  function read(report, summary, localHero, heroFromArtwork) {
    const full = fullReport(report);
    if (full && localHero && typeof heroFromArtwork === 'function') {
      const [owner] = resolveArtwork(find(report, 'ViewingHeroImage'), heroFromArtwork) ?? [];
      // The native panel can follow a different hero while spectating.
      if (owner && owner !== localHero) return null;
    }
    const short = shortReport(summary);
    if (!full) return short;
    if (short && short.total <= full.total) {
      full.sources = short.sources;
      if (short.finishingHit) full.finishingHit = short.finishingHit;
    } else Object.assign(full, rowsByHero(report, full.total, heroFromArtwork));
    return full;
  }

  $.GetContextPanel().DeadlockCounterDeathReport = {read};
})();
