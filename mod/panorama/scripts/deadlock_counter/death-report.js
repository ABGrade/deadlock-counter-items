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

  function artwork(panel) {
    return panel && (panel.src || (typeof panel.GetImageSource === 'function' && panel.GetImageSource()));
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

  function shortReport(panel) {
    if (!visible(panel)) return null;
    const summary = panel.BHasClass('hud_damage_summary') ? panel : withClass(panel, 'hud_damage_summary')[0];
    if (!visible(summary) || !summary.BHasClass('active')) return null;
    const heroes = find(summary, 'heroes');
    const sources = [];
    let killingBlowSeen = false;
    for (const hero of withClass(heroes, 'hero_damage_summary')) {
      if (!visible(hero)) continue;
      const rows = withClass(find(hero, 'damages'), 'damage_snippet').filter(visible);
      const killingBlow = rows.some(row => row.BHasClass('isKillingBlow'));
      killingBlowSeen = killingBlowSeen || killingBlow;
      const source = artwork(find(hero, 'hero_image'));
      if (typeof source !== 'string' || !/(?:\/images\/|\{images\}\/|^images\/)heroes\//i.test(source)) continue;
      const total = rows.reduce((sum, row) => sum + (integer(find(row, 'ability_damage')) ?? 0), 0);
      if (total && Number.isSafeInteger(total)) sources.push({artwork:source, total, killingBlow});
    }
    if (!killingBlowSeen || !sources.length) return null;
    const total = sources.reduce((sum, source) => sum + source.total, 0);
    // The summary limits rows and may include damage from units outside the
    // recognised hero list. Its ratio uses an unverified denominator.
    return Number.isSafeInteger(total) ? {total, damage:{}, sources, partial:true} : null;
  }

  function read(report, summary, localHero, heroFromArtwork) {
    const full = fullReport(report);
    if (full && localHero && typeof heroFromArtwork === 'function') {
      const source = artwork(find(report, 'ViewingHeroImage'));
      const owner = source && heroFromArtwork(source);
      // The native panel can follow a different hero while spectating.
      if (owner && owner !== localHero) return null;
    }
    const short = shortReport(summary);
    if (!full) return short;
    if (short && short.total <= full.total) full.sources = short.sources;
    return full;
  }

  $.GetContextPanel().DeadlockCounterDeathReport = {read};
})();
