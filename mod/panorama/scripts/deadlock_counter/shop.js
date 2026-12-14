(function () {
  'use strict';

  var shop = $.GetContextPanel();
  var data = shop.DeadlockCounterData;
  var engine = shop.DeadlockCounterEngine;
  var items = shop.DeadlockCounterItems;
  var rosterApi = shop.DeadlockCounterRoster;
  var roster = data && rosterApi && rosterApi.create(shop, data.heroes, data.live ?? data.lite);
  var deathReport = shop.DeadlockCounterDeathReport;
  var telemetry = data?.live || data?.lite ? shop.DeadlockCounterTelemetry : null;
  var deathHistory = new Map();
  var deathEpoch;
  var deathHud;
  var deathRecaps = [];
  var deathCaptureTimer = null;
  var deathSeen = false;
  var deathRetried = false;
  var deathWasActive = false;
  var watchedDeathCount;
  var state = {budget:6400, view:'team', snapshot:null, traceCalculation:null,
    contextKey:null, resultKey:null, result:null, fallback:false, ownInventory:null};
  var litePages = new Map();
  var liteKey;
  function litePage(snapshot) {
    var key = JSON.stringify([snapshot.own, snapshot.enemies, snapshot.minute, snapshot.ownHudItems]);
    if (key !== liteKey) {
      liteKey = key;
      litePages.clear();
    }
    var page = state.view + state.budget;
    if (!litePages.has(page)) litePages.set(page, engine.liteView(data, snapshot, state.view, state.budget));
    return litePages.get(page);
  }

  var calculation = null;
  var openingRefresh = null;
  var purchaseRefresh = null;
  var manualBudget = false;
  function applyBudget(result) {
    if (!manualBudget && [1600,3200,6400].includes(result?.autoBudget)) state.budget = result.autoBudget;
  }

  var ownershipSignal = null;
  function ownershipChanged() {
    if (ownershipSignal === null) ownershipSignal = Date.now();
    refreshPurchase();
  }

  function refreshPurchase(finalSample) {
    if (!data?.live || !engine?.beginLive || !roster) return;
    if (purchaseRefresh !== null) {
      if (!finalSample) return;
      $.CancelScheduled(purchaseRefresh);
    }
    // Components and the resulting upgrade often change in the same frame.
    // Read once after the stock panels settle, even if the shop just closed.
    purchaseRefresh = $.Schedule(.12, function () {
      purchaseRefresh = null;
      var signal = ownershipSignal;
      ownershipSignal = null;
      if (shop.IsValid() && !shop.BHasClass('gEditingBuilds')) readRecommendations('purchase', signal);
    });
  }
  var backgroundRefresh = null;
  var backgroundDelay;
  var retryEpoch;
  var earlyRetries = 0;
  var nativeShopWasOpen = false;
  var pendingSnap = null;
  var diagnostics = new Set();
  var mountResults = [];
  var panels;
  var shopOpen = false;
  var pendingOpen = null;
  var tabRequested = null;
  function finishTab(outcome) {
    if (tabRequested === null) return;
    var elapsed = Date.now() - tabRequested;
    tabRequested = null;
    telemetry?.tab?.(state.snapshot, outcome, elapsed, state.traceCalculation);
  }
  var preparedCatalog = false;
  var stockPointerState = null;
  var anchor;
  var nativeSelections = ['showingFavorites','showingRecommendations','showingAllItems','showingWeapon','showingTech','showingArmor','showingFilters'];
  var views = {team:'По составу', heroes:'По героям'};
  var teamGroups = {
    best:'В этом бюджете пока нет приоритетной покупки.',
    defense:'В этом бюджете нет подходящей защиты или контроля.',
    hybrid:'В этом бюджете нет подходящих атакующих контрмер.',
  };

  function panel(type, parent, className, id) {
    var child = $.CreatePanel(type, parent, id || '');
    if (className) child.AddClass(className);
    return child;
  }

  function label(parent, className, value) {
    var child = panel('Label', parent, className);
    child.text = value;
    return child;
  }

  function controls(parent, entries, callback) {
    var controlsByKey = {};
    var bar = panel('Panel', parent, 'DCControlRow');
    Object.keys(entries).forEach(function (key) {
      var button = panel('Button', bar, 'DCControl');
      label(button, 'DCControlText', entries[key]);
      button.SetPanelEvent('onactivate', function () { callback(key); });
      controlsByKey[key] = button;
    });
    return controlsByKey;
  }

  function select(buttons, selected) {
    Object.keys(buttons).forEach(function (key) {
      buttons[key].SetHasClass('DCSelected', key === String(selected));
    });
  }

  function createView(root) {
    var background = panel('Panel', root, 'DCBackground');
    background.hittest = true;
    background.hittestchildren = false;
    background.SetPanelEvent('onmouseactivate', function () { return true; });
    var art = {team:catalogueImage(background, 'sales-flyer'), heroes:catalogueImage(background, 'case-files')};
    var accent = panel('Panel', background, 'DCAccent');
    accent.hittest = false;
    panel('Panel', accent, 'DCAccentInk').hittest = false;
    panel('Panel', accent, 'DCAccentGrain').hittest = false;
    var selectors = panel('Panel', root, 'DCSelectors');
    var view = controls(selectors, views, function (key) { state.view = key; render(); });
    var budget = controls(selectors, {1600:'До 1 600', 3200:'До 3 200', 6400:'До 6 400'}, function (key) {
      if (data?.live) manualBudget = true;
      state.budget = Number(key);
      render();
    });
    var body = panel('Panel', root, 'DCBody');
    var results = panel('Panel', body, 'DCResults');
    var details = panel('Panel', body, 'DCDetails');
    details.AddClass('DCHidden');
    var status = label(root, 'DCStatus', '');
    status.AddClass('DCHidden');
    return {root:root, art:art, status:status, view:view, budget:budget, results:results, details:details};
  }

  function heroName(name) {
    var hero = data.heroes.find(function (entry) { return entry.name === name; });
    return hero ? hero.nameRu || hero.name : name;
  }

  function money(value) {
    return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' душ';
  }

  function scoreLabel(item) {
    return item.liveScore + '/100';
  }

  function details(item, hero) {
    var box = panels.details;
    box.RemoveAndDeleteChildren();
    box.RemoveClass('DCHidden');
    var head = panel('Panel', box, 'DCDetailHeader');
    label(head, 'DCDetailTitle', item.nameRu || item.name);
    var closeButton = panel('Button', head, 'DCDetailClose');
    label(closeButton, 'DCControlText', '×');
    closeButton.SetPanelEvent('onactivate', function () { box.AddClass('DCHidden'); });
    label(box, 'DCDetailTarget', hero && Number.isFinite(item.liveScore)
      ? 'В боях с участием ' + heroName(hero) : 'Почему рекомендовано');
    if (Number.isFinite(item.liveScore)) label(box, 'DCDescription', 'Индекс пользы · ' + scoreLabel(item));
    if (item.upgradeFrom?.length) {
      label(box, 'DCDescription', 'Доплата ' + money(item.netCost) + ' · полная цена ' + money(item.cost) +
        ' · компоненты ' + item.upgradeFrom.join(', '));
    }
    if (item.replacement) {
      var candidate = data.live?.catalog?.items?.find(entry => entry.name === item.replacement);
      label(box, 'DCDescription', 'Слоты заняты. Кандидат на замену · ' + (candidate?.nameRu || item.replacement) +
        (Number.isFinite(item.walletCost) ? '. Доплата без учёта продажи · ' + money(item.walletCost) : ''));
    }
    var souls = items?.readSouls?.() ?? state.snapshot?.ownLoadout?.souls;
    if (Number.isFinite(souls) && Number.isFinite(item.walletCost)) {
      var missing = item.walletCost - souls;
      label(box, 'DCDescription', missing > 0 ? 'До покупки не хватает ' + money(missing) :
        'Душ хватает. Доступность покупки проверяет магазин.');
    }
    item.hits.forEach(function (hit) {
      label(box, 'DCDetailTarget', heroName(hit.name));
      var reasons = hit.interactions.map(function (effect) { return effect.tip || effect.why; });
      label(box, 'DCDescription', reasons.join(' · '));
    });
    if (item.buyer && item.buyer.reason) label(box, 'DCDescription', item.buyer.reason);
  }

  function icon(parent, className, path) {
    var image = panel('Image', parent, className);
    if (path) image.SetImage(path);
    image.hittest = false;
    return image;
  }

  function selectItem(item) {
    if (!items || !shopOpen) return;
    var outcome = items.activate(item);
    logDiagnostic('item', {key:item.key, activation:outcome, detail:items.diagnostic()});
    panels.status.AddClass('DCHidden');
    if (outcome === 'sent') {
      if (items.ownedLoadout) refreshPurchase();
      return;
    }
    var failure = 'Не удалось выбрать предмет. Открой его в обычном каталоге.';
    if (outcome === 'missing' && items.openInCatalog(item, function (card) {
      logDiagnostic('item', {key:item.key, fallback:card ? 'focused' : 'missing'});
      if (card) close();
      else if (shopOpen) {
        panels.status.text = failure;
        panels.status.RemoveClass('DCHidden');
      }
    })) return;
    panels.status.text = outcome === 'unavailable'
      ? 'Предмет сейчас недоступен для покупки.'
      : failure;
    panels.status.RemoveClass('DCHidden');
  }

  function card(parent, item, hero) {
    var slot = panel('Panel', parent, 'DCItemSlot');
    var host = panel('Panel', slot, 'DCItemHost');
    var mounted = items && items.mount && items.mount(host, item);
    var result = {key:item.key, native:!!mounted};
    if (hero) result.hero = hero;
    if (!mounted && items && items.mount) {
      var info = items.diagnostic();
      if (info.mount === 'shared') result.shared = true;
      else result.detail = info;
    }
    mountResults.push(result);
    if (!mounted) {
      var button = panel('Button', host, 'DCCard');
      icon(button, 'DCItemImage', item.image);
      label(button, 'DCItemName', item.nameRu || item.name).hittest = false;
      label(button, 'DCItemPrice', money(item.netCost ?? item.cost)).hittest = false;
      if (items) {
        items.bindTooltip(button, item);
        button.SetPanelEvent('onactivate', function () { selectItem(item); });
      }
    } else if (item.netCost < item.cost) {
      label(slot, 'DCUpgradePrice', 'Допл. ' + money(item.netCost).replace(' душ', '')).hittest = false;
    }
    if (Number.isFinite(item.liveScore)) label(slot, 'DCScore', scoreLabel(item)).hittest = false;
    var why = panel('Button', slot, 'DCWhyButton');
    label(why, 'DCWhyLabel', '?');
    why.SetPanelEvent('onactivate', function () { details(item, hero); });
  }

  function catalogueImage(parent, name) {
    var art = icon(parent, 'DCCatalogueImage');
    if (typeof $.RegisterEventHandler === 'function') {
      try {
        $.RegisterEventHandler('ImageLoaded', art, function () {
          logDiagnostic('item', {artwork:name, state:'loaded'});
          return false;
        });
        $.RegisterEventHandler('ImageFailed', art, function () {
          logDiagnostic('item', {artwork:name, state:'failed'});
          return false;
        });
      } catch (_) {}
    }
    art.SetImage('s2r://panorama/images/deadlock_counter/' + name + '.vtex');
    return art;
  }

  function catalogue(parent, groups) {
    var paper = panel('Panel', parent, 'DCCatalogue');
    if (!groups.some(function (group) { return group[1].length; })) {
      label(paper, 'DCCatalogueMessage', state.budget < 6400
        ? 'В этом бюджете нет подходящих покупок. Попробуй повысить лимит.'
        : 'В этом бюджете нет покупок с заметной пользой по текущим данным.');
      return;
    }
    var populated = [];
    groups.forEach(function ([key, rows]) {
      var section = panel('Panel', paper, 'DCTeamGroup');
      section.AddClass('DCTeamGroup_' + key);
      if (rows.length) {
        var cards = panel('Panel', section, 'DCTeamCards');
        rows.forEach(function (item) { card(cards, item); });
        populated.push(section);
      } else {
        label(section, 'DCTeamEmpty', teamGroups[key]).hittest = false;
      }
    });
    snapAfterLayout(paper, populated);
  }

  function heroView(parent, result, names, bySlot) {
    var sheet = panel('Panel', parent, 'DCHeroSheet');
    var heroes = panel('Panel', sheet, 'DCHeroHeaderBar');
    heroes.hittest = false;
    heroes.hittestchildren = false;
    var scroll = panel('Panel', sheet, 'DCHeroScroll');
    var columns = panel('Panel', scroll, 'DCHeroColumns');
    names.slice(0, 6).forEach(function (name, index) {
      var hero = data.heroes.find(function (entry) { return entry.name === name; });
      var heading = panel('Panel', heroes, 'DCHeroHeading');
      heading.AddClass('DCHeroHeadingSlot' + (index + 1));
      heading.hittest = false;
      if (hero) icon(heading, 'DCHeroIcon', hero.minimap || hero.portrait);
      label(heading, 'DCHeroName', heroName(name)).hittest = false;
      var column = panel('Panel', columns, 'DCHeroColumn');
      var list = bySlot ? bySlot[index] || [] : result[name] || [];
      if (!list.length) label(column, 'DCHeroEmpty', 'Нет подходящих предметов').hittest = false;
      list.forEach(function (item) { card(column, item, name); });
    });
  }

  function cancelSnap() {
    if (pendingSnap !== null) $.CancelScheduled(pendingSnap);
    pendingSnap = null;
  }

  function snapAfterLayout(paper, sections) {
    if (!sections.length || typeof sections[0].SetPositionInPixels !== 'function') return;
    pendingSnap = $.Schedule(.03, function () {
      pendingSnap = null;
      if (!shopOpen || !paper.IsValid() || !paper.actuallayoutwidth || !paper.actuallayoutheight) return;
      sections.forEach(function (section) {
        var x = section.actualxoffset;
        var y = section.actualyoffset;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        // The native cards inherit the section offset even when the cards themselves use whole pixels.
        section.SetPositionInPixels(
          Math.round(x) / (section.actualuiscale_x || 1), Math.round(y) / (section.actualuiscale_y || 1), 0);
      });
    });
  }

  function render() {
    if (!panels) return;
    cancelSnap();
    if (items) items.hideTooltip();
    restoreStock('render');
    mountResults = [];
    var target = panels.results;
    target.RemoveAndDeleteChildren();
    target.SetHasClass('DCHeroResults', state.view === 'heroes');
    panels.details.AddClass('DCHidden');
    panels.status.AddClass('DCHidden');
    select(panels.view, state.view);
    select(panels.budget, state.budget);
    Object.keys(panels.art).forEach(function (key) {
      panels.art[key].SetHasClass('DCHidden', state.view !== key);
    });
    var snapshot = state.snapshot;
    if (!data || !engine || !roster || data.schema !== 1) {
      label(target, 'DCMessage', 'Включи совместимый Counter Items.vpk в Deadlock Mod Manager.');
    } else if (openingRefresh !== null) {
      label(target, 'DCMessage', 'Считываем состояние матча…');
    } else if (!snapshot || !snapshot.ready) {
      var waiting = snapshot && {
        own:'Не удалось определить твоего героя из HUD.',
        roster:'Ждём, пока игра покажет соперников.',
        partial:'Ждём, пока игра покажет всех соперников.',
        hud:'Состав пока недоступен в игровом интерфейсе.',
        error:'Ошибка чтения состава. Подробности в журнале Deadlock.',
        spectator:'Рекомендации доступны для участника матча.',
      }[snapshot.reason];
      label(target, 'DCMessage', waiting || 'Открой магазин после раскрытия состава.');
    } else if (!snapshot.enemies.length) {
      label(target, 'DCMessage', 'Добавь противника, чтобы получить рекомендации.');
    } else if (data.lite || state.result) {
      var match = data.lite ? litePage(snapshot) : state.result.phases.any;
      if (state.fallback) {
        panels.status.text = 'Динамический расчёт недоступен · только состав';
        panels.status.RemoveClass('DCHidden');
      }
      if (state.view === 'team') {
        var sections = match.sections[state.budget];
        var groups = Object.keys(teamGroups).map(function (key) { return [key, sections[key]]; });
        catalogue(target, groups);
        telemetry?.displayed(snapshot, state.traceCalculation, state.view, state.budget, groups);
      } else {
        var byHero = match.byHero[state.budget];
        var bySlot = match.bySlot?.[state.budget];
        heroView(target, byHero, snapshot.enemies, bySlot);
        telemetry?.displayed(snapshot, state.traceCalculation, state.view, state.budget, snapshot.enemies.map(
          (hero, index) => [String(index + 1),bySlot?.[index] ?? byHero[hero] ?? []]));
      }
      if (!calculation) finishTab(state.fallback ? 'fallback' : 'ready');
      for (var start = 0; start < mountResults.length; start += 8) {
        logDiagnostic('cards', {view:state.view, budget:state.budget, offset:start, cards:mountResults.slice(start, start + 8)});
      }
    } else if (calculation) label(target, 'DCMessage', 'Оцениваем контрпредметы…');
  }

  function cancelCalculation() {
    if (calculation && calculation.timer !== null) $.CancelScheduled(calculation.timer);
    calculation = null;
  }

  function resetRecommendations() {
    cancelCalculation();
    state.contextKey = null;
    state.walletBand = 0;
    state.cacheMinute = null;
    state.resultKey = null;
    state.result = null;
    state.traceCalculation = null;
    state.fallback = false;
  }

  function nativeShopOpen() {
    return shop.BHasClass('gShopOpen');
  }

  function beginCalculation(snapshot, key, origin, readStart) {
    cancelCalculation();
    var job = {key:key, work:engine.beginLive(data, snapshot), timer:null, started:Date.now(), startedOpen:nativeShopOpen(), maxSlice:0, steps:0, slices:0, workMs:0};
    calculation = job;
    function scheduleSlice() {
      job.timer = $.Schedule(nativeShopOpen() ? .001 : .02, slice);
    }
    function slice() {
      if (calculation !== job || !shop.IsValid()) return;
      job.timer = null;
      var start = Date.now();
      var opened = nativeShopOpen();
      var budget = opened ? 3 : 2;
      var limit = opened ? 48 : 12;
      var failure = null;
      try {
        var step;
        var count = 0;
        do {
          step = job.work.next();
          count += 1;
        } while (!step.done && count < limit && Date.now() - start < budget);
        var duration = Date.now() - start;
        job.maxSlice = Math.max(job.maxSlice, duration);
        job.workMs += duration;
        job.slices++;
        job.steps += count;
        if (!step.done) {
          scheduleSlice();
          return;
        }
        state.result = step.value;
        applyBudget(step.value);
        state.fallback = false;
        var elapsed = Date.now() - job.started;
        var timing = {origin, startedOpen:job.startedOpen, endedOpen:nativeShopOpen(),
          readMs:job.started - readStart, ownershipReadMs:snapshot.ownershipReadMs,
          elapsedMs:elapsed, workMs:job.workMs, waitMs:elapsed - job.workMs,
          slices:job.slices, maxSliceMs:job.maxSlice, steps:job.steps};
        logDiagnostic('model', {mode:'next-fight', ...timing, finishedBeforeShop:!timing.endedOpen,
          stockInventory:snapshot.diagnostic && snapshot.diagnostic.inventory, ...step.value.diagnostic});
      } catch (error) {
        failure = String(error);
        state.fallback = true;
        logDiagnostic('model', {mode:'fallback', error:failure, client:shop.DeadlockCounterClientVersion});
        state.result = engine.calculate(data, snapshot, ['any']);
      }
      state.resultKey = key;
      state.traceCalculation = telemetry?.calculated(snapshot, state.result, failure, timing);
      calculation = null;
      if (shopOpen) render();
    }
    scheduleSlice();
  }

  function logDiagnostic(kind, fields) {
    if (data?.lite) return;
    if (typeof $.Msg !== 'function' || (kind !== 'model' && diagnostics.size >= 64)) return;
    var entry = JSON.stringify(fields);
    var key = kind + ' ' + entry;
    if (kind !== 'model') {
      if (diagnostics.has(key)) return;
      diagnostics.add(key);
    }
    $.Msg((data && data.live ? '[CounterItems 0.8.2] ' : '[CounterItems 0.3] ') + key);
  }

  function restoreStock(reason) {
    if (!items || !items.restoreCards) return;
    var restored = items.restoreCards();
    for (var start = 0; start < restored.length; start += 12) {
      logDiagnostic('restore', {reason:reason, offset:start, cards:restored.slice(start, start + 12)});
    }
  }

  function cancelDeathCapture() {
    if (deathCaptureTimer !== null) $.CancelScheduled(deathCaptureTimer);
    deathCaptureTimer = null;
  }

  function checkDeathPhase() {
    if (!data.live || !deathReport || !roster?.readDeaths) return null;
    var status = roster.readDeaths();
    if (deathEpoch !== status.matchEpoch) {
      deathHistory.clear();
      deathEpoch = status.matchEpoch;
      cancelDeathCapture();
      deathSeen = false;
      deathRetried = false;
      deathWasActive = false;
      watchedDeathCount = undefined;
    }
    if (state.contextKey !== null && state.snapshot.matchEpoch !== status.matchEpoch) {
      resetRecommendations();
      state.snapshot = null;
      scheduleBackground(2);
      if (shopOpen) render();
    }
    if (status.hud && status.hud !== deathHud) {
      deathHud = status.hud;
      deathRecaps = [];
      if (typeof $.RegisterEventHandler === 'function') {
        var watched = deathHud;
        $.RegisterEventHandler('StyleClassesChanged', watched, function () {
          if (deathHud === watched) observeDeath();
          return false;
        });
      }
    }
    if (status.hud && typeof $.RegisterEventHandler === 'function') {
      ['CitadelHudDamageReport', 'hud_damage_summary'].forEach(function (id, index) {
        var existing = deathRecaps[index];
        if (existing && (typeof existing.IsValid !== 'function' || existing.IsValid())) return;
        var recap = status.hud.FindChildTraverse(id);
        if (!recap || typeof recap.BHasClass !== 'function' || (typeof recap.IsValid === 'function' && !recap.IsValid())) return;
        if (index === 1 && !recap.BHasClass('hud_damage_summary')) {
          recap = recap.FindChildrenWithClassTraverse('hud_damage_summary')[0];
          if (!recap) return;
        }
        deathRecaps[index] = recap;
        var owner = status.hud;
        $.RegisterEventHandler('StyleClassesChanged', recap, function () {
          if (deathHud !== owner || deathRecaps[index] !== recap ||
              (typeof recap.IsValid === 'function' && !recap.IsValid())) return false;
          var eligible = index === 0
            ? recap.BHasClass('ShowingLastLife') && !['Outgoing', 'Hidden', 'Tab', 'gShopOpen'].some(name => recap.BHasClass(name))
            : recap.BHasClass('active');
          if (eligible) observeDeath(true);
          return false;
        });
      });
    }
    return status;
  }

  function recapSignature(reading) {
    var damage = Object.entries(reading.damage || {}).sort();
    if (damage.length) return JSON.stringify([reading.total, damage]);
    return JSON.stringify(reading.sources.map(function (source) {
      return JSON.stringify([roster.heroFromArtwork(source.artwork) || source.artwork, source.total]);
    }).sort());
  }

  function finishingHero(reading) {
    var artwork = reading.finishingHit?.artwork;
    return artwork && roster.heroFromArtwork(artwork);
  }

  function richerRecap(reading, previous) {
    if (!previous) return true;
    if (!!reading.partial !== !!previous.partial) return !reading.partial;
    var coverage = function (recap) {
      return recap.sources.reduce(function (total, source) {
        return total + (roster.heroFromArtwork(source.artwork) ? source.total : 0);
      }, 0);
    };
    var difference = coverage(reading) - coverage(previous);
    return difference > 0 || difference === 0 && !!reading.finishingHit &&
      (!previous.finishingHit || !!finishingHero(reading) && !finishingHero(previous));
  }

  function observeDeath(allowRetry) {
    var status = checkDeathPhase();
    if (!status) return;
    var enteredDeath = status.localDead && !deathWasActive;
    deathWasActive = status.localDead;
    if (!status.localDead) {
      cancelDeathCapture();
      return;
    }
    var alreadyCaptured = deathHistory.has(status.deathCount);
    var upgrading = alreadyCaptured && !enteredDeath;
    if (deathCaptureTimer !== null || (upgrading && !allowRetry)) return;
    var sameDeath = deathSeen && status.deathCount === watchedDeathCount && !enteredDeath;
    if (sameDeath && (deathRetried || (!allowRetry && !enteredDeath))) return;
    deathRetried = sameDeath;
    deathSeen = true;
    watchedDeathCount = status.deathCount;
    var best = null;
    var prior = Array.from(deathHistory.values()).pop();
    function capture(remaining) {
      deathCaptureTimer = null;
      var current = checkDeathPhase();
      if (!current || !current.localDead || current.matchEpoch !== status.matchEpoch) return;
      watchedDeathCount = current.deathCount;
      var hud = current.hud;
      var saved = deathHistory.get(current.deathCount);
      if (hud && current.localHero && current.deathCount > 0 && (!saved || upgrading)) {
        try {
          var reading = deathReport.read(hud.FindChildTraverse('CitadelHudDamageReport'), hud.FindChildTraverse('hud_damage_summary'),
            current.localHero, roster.heroFromArtwork);
          if (reading && (saved || recapSignature(reading) !== prior?.signature) &&
              richerRecap(reading, saved?.reading) && richerRecap(reading, best)) best = reading;
          if (!best && !saved && reading && remaining === 0 && reading.sources.some(source => source.killingBlow)) {
            // Identical summaries can be genuine. Keep reduced weight if the
            // new death count and a visible killing-blow row are both present.
            best = {...reading, partial:true};
          }
          if (best && ((!best.partial && (!telemetry || finishingHero(best))) || remaining === 0)) {
            if (!saved && deathHistory.size === 12) deathHistory.delete(deathHistory.keys().next().value);
            deathHistory.set(current.deathCount, {
              id:current.deathCount, hero:current.localHero, matchSecond:saved?.matchSecond ?? current.matchSecond,
              time:saved?.time ?? Date.now(),
              reading:best, signature:recapSignature(best),
            });
            var sample = saved ? 'updated' : 'captured';
            logDiagnostic('death', {id:current.deathCount, sample:sample,
              typed:Object.values(best.damage || {}).some(value => value > 0), sources:best.sources.length});
            telemetry?.death(current,sample,best,roster.heroFromArtwork);
            scheduleBackground(2);
            return;
          }
        } catch (_) {
          // The native report can be replaced between frames.
        }
      }
      if (remaining > 0) deathCaptureTimer = $.Schedule(.35, function () { capture(remaining - 1); });
      else if (!deathHistory.has(current.deathCount)) {
        logDiagnostic('death', {id:current.deathCount, sample:'unavailable'});
        telemetry?.death(current,'unavailable',null,roster.heroFromArtwork);
      }
    }
    // Native labels and the local KDA often publish after the HUD death class.
    deathCaptureTimer = $.Schedule(.25, function () { capture(3); });
  }

  function attachDeaths(snapshot) {
    if (!deathHistory.size || snapshot.matchEpoch !== deathEpoch || !snapshot.own) return;
    var slots = new Map();
    snapshot.enemies.forEach(function (hero, index) {
      slots.set(hero, slots.has(hero) ? null : String(index + 1));
    });
    snapshot.deaths = Array.from(deathHistory.values()).filter(function (entry) {
      return entry.hero === snapshot.own;
    }).map(function (entry) {
      var reading = entry.reading;
      var age = Number.isFinite(snapshot.matchSecond) && Number.isFinite(entry.matchSecond)
        ? snapshot.matchSecond - entry.matchSecond : (Date.now() - entry.time) / 1000;
      return {id:entry.id, ageSeconds:Math.max(0, Math.floor(age / 30) * 30), total:reading.total, damage:reading.damage, partial:reading.partial === true,
        sources:reading.sources.flatMap(function (source) {
          var slot = slots.get(roster.heroFromArtwork(source.artwork));
          return slot ? [{slot:slot, total:source.total, damage:source.damage}] : [];
        }),
      };
    });
  }

  function scheduleBackground(delay) {
    if (!data?.live || !engine?.beginLive || !roster) return;
    if (backgroundRefresh !== null) {
      if (delay >= backgroundDelay) return;
      $.CancelScheduled(backgroundRefresh);
    }
    backgroundDelay = delay;
    backgroundRefresh = $.Schedule(delay, function () {
      backgroundRefresh = null;
      if (!shop.IsValid()) return;
      var snapshot = readRecommendations('hud');
      if (snapshot && retryEpoch !== snapshot.matchEpoch) {
        retryEpoch = snapshot.matchEpoch;
        earlyRetries = 0;
      }
      var awaitingRoster = snapshot && (
        ['hud','own','roster','partial'].includes(snapshot.reason) || snapshot.training && !snapshot.enemies.length
      );
      var canRetry = awaitingRoster && earlyRetries < 4;
      if (canRetry) earlyRetries += 1;
      scheduleBackground(canRetry ? 2 : 15);
    });
  }

  function readOwnLoadout(snapshot, origin) {
    var {matchEpoch, training, own} = snapshot;
    var phase = snapshot.diagnostic?.phase;
    var cached = state.ownInventory;
    if (cached && (cached.matchEpoch !== matchEpoch || (own && (cached.own !== own || cached.training !== training)) ||
        phase === 'draft' || phase === 'postgame')) state.ownInventory = cached = null;
    if (!snapshot.ready || !own) return null;

    var stock = (nativeShopOpen() || origin === 'purchase' && cached) && !shop.BHasClass('gEditingBuilds') && phase !== 'respawn'
      ? items?.ownedLoadout?.() : null;
    var hudItems = snapshot.ownHudItems || [];
    var stockItems = stock?.items || [];
    var consumed = stock?.consumed || [];
    var completeHud = snapshot.ownHudInventory === 'known' && Array.isArray(snapshot.ownHudItems);
    var known = completeHud && !stockItems.some(item => !hudItems.includes(item)) &&
      !consumed.some(item => hudItems.includes(item));
    // A precise HUD read supersedes old evidence. Include current shop
    // purchases and exclude consumed items if the two native views disagree.
    var previousItems = completeHud ? [] : cached?.items || [];
    var confirmed = Array.from(new Set([...stockItems, ...hudItems])).filter(item => !consumed.includes(item));
    // In partial reads, a finished upgrade replaces its old, unseen components.
    // Keep an explicitly repurchased component if the current HUD shows both.
    var excluded = new Set(consumed);
    function excludeParts(key) {
      for (const part of data.live.components?.[key] || []) {
        if (excluded.has(part)) continue;
        excluded.add(part);
        excludeParts(part);
      }
    }
    for (const key of confirmed) excludeParts(key);
    // Keep recency order internally, sorted keys only for the model/cache key.
    // A profile assembled from multiple partial snapshots must fit real slots.
    var limit = Math.min(12, Math.max(confirmed.length, snapshot.ownHudMaxItems ?? 12));
    var retained = previousItems.filter(key => !excluded.has(key) && !confirmed.includes(key));
    var recent = confirmed.concat(retained).slice(0, limit);
    var personal = recent.slice().sort();
    // A sorted inventory has no purchase order. Infer only a single new key
    // between confirmed snapshots, including upgrades that consume components.
    var recentItem = cached?.recentItem;
    if (known && cached?.confirmed) {
      var added = personal.filter(key => !cached.confirmed.includes(key));
      if (added.length) recentItem = added.length === 1 ? added[0] : undefined;
    }
    if (!personal.includes(recentItem) || (!known && personal.some(key => !cached?.confirmed?.includes(key)))) {
      recentItem = undefined;
    }
    state.ownInventory = {matchEpoch, training, own, items:recent, recentItem,
      confirmed:known ? personal : cached?.confirmed};
    snapshot.ownLoadout = {items:known || personal.length ? personal : undefined, souls:stock?.souls,
      inventory:known ? 'known' : personal.length ? 'partial' : 'unknown'};
    if (recentItem) snapshot.ownLoadout.recentItem = recentItem;
    if (known && personal.length === 12) {
      snapshot.ownLoadout.freeSlots = 0;
      snapshot.ownLoadout.autoReplace = true;
    }
    return personal;
  }

  function readRecommendations(origin, signal) {
    var readStart = Date.now();
    if (!roster || !engine || data.schema !== 1) {
      logDiagnostic('startup', {data:!!data, schema:data && data.schema, engine:!!engine, roster:!!roster});
      if (shopOpen) render();
      return;
    }
    observeDeath();
    var previous = state.snapshot;
    var snapshot = roster.read();
    state.snapshot = snapshot;
    logDiagnostic('roster', {
      ready:snapshot.ready, training:snapshot.training, reason:snapshot.reason || '',
      ownResolved:!!snapshot.own, enemyCount:snapshot.enemies.length, detail:snapshot.diagnostic,
    });
    if (!data.live || !engine.beginLive) {
      if (snapshot.ready && snapshot.enemies.length) state.result = engine.calculate(data, snapshot, ['any']);
      if (shopOpen) render();
      return snapshot;
    }
    var before = state.ownInventory;
    var personal = readOwnLoadout(snapshot, origin);
    signal = signal ?? ownershipSignal;
    if (signal != null && before && before.matchEpoch === snapshot.matchEpoch && before.own === snapshot.own &&
        personal?.some(key => !before.items.includes(key))) {
      snapshot.ownershipReadMs = Date.now() - signal;
      ownershipSignal = null;
    }
    var context = snapshot.ready && snapshot.own && snapshot.enemies.length
      ? JSON.stringify([snapshot.matchEpoch, snapshot.training, snapshot.own, snapshot.enemies]) : null;
    var sameContext = state.contextKey === context;
    if (!sameContext) {
      if (state.contextKey && shopOpen) finishTab('changed');
      resetRecommendations();
    }
    state.contextKey = context;
    if (context === null) {
      telemetry?.observe(snapshot,origin);
      if (shopOpen && (!sameContext || previous?.reason !== snapshot.reason)) render();
      return snapshot;
    }
    attachDeaths(snapshot);
    snapshot.recordTelemetry = !!telemetry;
    telemetry?.observe(snapshot,origin);
    var loadouts = snapshot.enemies.map(function (_, index) {
      var entry = snapshot.enemyLoadouts?.[index];
      return entry && [entry.inventory, entry.items, Math.floor((entry.ageSeconds || 0) / 60)];
    });
    var deaths = snapshot.deaths?.map(function ({ageSeconds, ...entry}) {
      return [entry, Math.floor(ageSeconds / 60)];
    });
    // Keep the five-minute progression cache, but invalidate at the actual
    // purchase phase boundaries and as cached enemy/recap evidence ages.
    var cutoffs = data.purchases?.metadata?.phaseCutoffsMinutes ?? [12,24];
    if (Number.isFinite(snapshot.ownLoadout?.souls)) {
      var souls = snapshot.ownLoadout.souls;
      state.walletBand = souls > 3200 ? 2 : souls > 1600 ? 1 : 0;
    }
    var now = snapshot.minute;
    if (nativeShopOpen() || state.cacheMinute == null || Math.floor(state.cacheMinute / 5) !== Math.floor(now / 5)) {
      state.cacheMinute = now;
    }
    var minute = Number.isFinite(now) ? [state.cacheMinute, cutoffs.filter(cutoff => now >= cutoff).length] : null;
    var evidence = JSON.stringify([context, minute, personal, snapshot.ownLoadout?.freeSlots,
      snapshot.ownLoadout?.recentItem, loadouts, snapshot.allies, deaths]);
    // A background calculation with changed gear and no wallet cannot be
    // reused as a high-wallet estimate when the native shop next opens.
    if (!Number.isFinite(snapshot.ownLoadout?.souls) && state.evidence !== evidence) state.walletBand = 0;
    state.evidence = evidence;
    var key = state.walletBand + '/' + evidence;
    // A temporary simulator failure must not pin the fallback until a purchase.
    // Retry on a background tick, never with every toggle of the native shop.
    if (key === state.resultKey) {
      if (calculation && calculation.key !== key) {
        cancelCalculation();
        if (shopOpen && tabRequested !== null) render();
      }
      if (state.fallback && origin === 'hud' && !calculation) beginCalculation(snapshot, key, origin, readStart);
    } else if (key !== calculation?.key) {
      beginCalculation(snapshot, key, origin, readStart);
      if (shopOpen && !state.result) render();
    }
    return snapshot;
  }

  function close() {
    finishTab('closed');
    if (pendingOpen !== null) $.CancelScheduled(pendingOpen);
    pendingOpen = null;
    if (!shopOpen) return;
    cancelSnap();
    if (items) items.hideTooltip();
    restoreStock('close');
    shopOpen = false;
    shop.RemoveClass('DCOpen');
    shop.RemoveClass('DCAnchor_' + anchor);
    restoreStockPointer();
  }

  function blockStockPointer() {
    if (stockPointerState !== null) return;
    var root = panels.root;
    // Both catalogues share this container. The borrowed cards live under our root.
    stockPointerState = root.GetParent().Children().filter(function (sibling) {
      return sibling !== root && sibling.IsValid();
    }).map(function (sibling) {
      var saved = {panel:sibling, hit:sibling.hittest, children:sibling.hittestchildren};
      sibling.hittest = false;
      sibling.hittestchildren = false;
      sibling.AddClass('DCSuppressedStock');
      return saved;
    });
  }

  function restoreStockPointer() {
    if (stockPointerState === null) return;
    stockPointerState.forEach(function (saved) {
      if (!saved.panel.IsValid()) return;
      saved.panel.hittest = saved.hit;
      saved.panel.hittestchildren = saved.children;
      saved.panel.RemoveClass('DCSuppressedStock');
    });
    stockPointerState = null;
  }

  function nativeSelection() {
    return nativeSelections.find(function (name) { return shop.BHasClass(name); }) || 'unknown';
  }

  function observeNativeNavigation() {
    if (typeof $.RegisterEventHandler !== 'function') return;
    function changed() {
      var openNow = nativeShopOpen();
      if (openNow !== nativeShopWasOpen) {
        nativeShopWasOpen = openNow;
        if (openNow) {
          if (data?.lite) return false;
          if (data?.live && engine?.beginLive) {
            manualBudget = false;
            applyBudget(state.result);
            // Confirm the current match before the counter tab can show cached cards.
            readRecommendations('shop');
            items?.watchOwnership?.(ownershipChanged);
          } else {
            resetRecommendations();
            openingRefresh = $.Schedule(.2, function () {
              openingRefresh = null;
              if (nativeShopOpen() && !shop.BHasClass('gEditingBuilds')) readRecommendations('shop');
            });
          }
        } else {
          if (openingRefresh !== null) $.CancelScheduled(openingRefresh);
          openingRefresh = null;
          // The selected build can populate after the opening event. Take
          // one final sample even if the purchase closed the shop immediately.
          if (data?.live && items?.watchOwnership && state.ownInventory) refreshPurchase(true);
          observeDeath(true);
        }
      }
      if (!openNow || shopOpen && anchor !== nativeSelection()) close();
      return false;
    }
    $.RegisterEventHandler('StyleClassesChanged', shop, changed);
    changed();
  }

  function show() {
    // Stock panels can be populated after the native shop opening event.
    if (data?.live && items?.watchOwnership) {
      items.watchOwnership(ownershipChanged);
      readRecommendations('tab');
    }
    if (data?.lite && roster) {
      state.snapshot = roster.read();
      telemetry?.observe(state.snapshot,'tab');
      state.traceCalculation = state.snapshot.ready && state.snapshot.enemies.length
        ? telemetry?.calculated(state.snapshot,null) : null;
    }
    if (anchor) shop.RemoveClass('DCAnchor_' + anchor);
    anchor = nativeSelection();
    shop.AddClass('DCAnchor_' + anchor);
    shopOpen = true;
    blockStockPointer();
    shop.AddClass('DCOpen');
    render();
  }

  function open() {
    if (pendingOpen !== null || !nativeShopOpen()) return;
    if (!panels) {
      var root = shop.FindChildTraverse('DeadlockCounterPanel');
      if (!root) return;
      panels = createView(root);
    }
    if (data?.live) tabRequested = Date.now();
    if (items?.prepareCatalog && !preparedCatalog) {
      preparedCatalog = true;
      var previousSelection = nativeSelection();
      var preparation = items.prepareCatalog();
      logDiagnostic('item', {catalog:preparation});
      if (preparation === 'requested') {
        var finish = function (retry) {
          pendingOpen = null;
          var selected = nativeSelection();
          if (!shop.BHasClass('gShopOpen') ||
              (selected !== 'showingAllItems' && selected !== previousSelection)) { finishTab('closed'); return; }
          var loaded = items.catalogReady();
          if (!loaded && retry) {
            pendingOpen = $.Schedule(.2, function () { finish(false); });
            return;
          }
          preparedCatalog = loaded;
          logDiagnostic('item', {catalog:loaded ? 'loaded' : 'empty'});
          show();
        };
        pendingOpen = $.Schedule(.1, function () { finish(true); });
        return;
      }
    }
    show();
  }

  shop.DeadlockCounterApp = {open:open, close:close, toggle:function () {
    if (pendingOpen !== null || (shopOpen && anchor === nativeSelection())) close();
    else open();
  }};
  observeNativeNavigation();
  if (roster) observeDeath();
  scheduleBackground(2);
})();

function DeadlockCounterOpen() {
  var app = $.GetContextPanel().DeadlockCounterApp;
  if (app) app.toggle();
}

