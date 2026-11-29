(function () {
  'use strict';

  var shop = $.GetContextPanel();
  var data = shop.DeadlockCounterData;
  var engine = shop.DeadlockCounterEngine;
  var items = shop.DeadlockCounterItems;
  var rosterApi = shop.DeadlockCounterRoster;
  var roster = data && rosterApi && rosterApi.create(shop, data.heroes, data.live);
  var deathReport = shop.DeadlockCounterDeathReport;
  var deathHistory = new Map();
  var deathEpoch;
  var deathHud;
  var deathRecaps = [];
  var deathCaptureTimer = null;
  var deathSeen = false;
  var deathRetried = false;
  var deathWasActive = false;
  var watchedDeathCount;
  var state = {budget:6400, view:'team', snapshot:null, calculatedKey:null, result:null, retry:null};
  var calculation = null;
  var inventoryRefresh = null;
  var openingRefresh = null;
  var nativeShopWasOpen = false;
  var diagnostics = new Set();
  var mountResults = [];
  var panels;
  var shopOpen = false;
  var openFromGameplay = false;
  var pendingOpen = null;
  var preparedCatalog = false;
  var pendingSnap = null;
  var stockPointerState = null;
  var anchor;
  var nativeSelections = ['showingFavorites','showingRecommendations','showingAllItems','showingWeapon','showingTech','showingArmor','showingFilters'];
  var views = {team:'По составу', heroes:'По героям'};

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
    var art = {team:catalogueImage(background, 'catalogue'), heroes:catalogueImage(background, 'case-files')};
    var accent = panel('Panel', background, 'DCAccent');
    accent.hittest = false;
    panel('Panel', accent, 'DCAccentInk').hittest = false;
    panel('Panel', accent, 'DCAccentGrain').hittest = false;
    var selectors = panel('Panel', root, 'DCSelectors');
    var view = controls(selectors, views, function (key) { state.view = key; refresh(false, true); });
    var budget = controls(selectors, {1600:'До 1 600', 3200:'До 3 200', 6400:'До 6 400'}, function (key) {
      state.budget = Number(key);
      refresh(false, true);
    });
    var actions = panel('Panel', selectors, 'DCActions');
    var debugButton = panel('Button', actions, 'DCControl');
    debugButton.AddClass('DCDebug');
    var debugLabel = label(debugButton, 'DCControlText', 'Диагностика');
    debugButton.SetPanelEvent('onactivate', captureDiagnostics);
    var returnButton = panel('Button', actions, 'DCControl');
    label(returnButton, 'DCControlText', 'Назад в каталог');
    returnButton.SetPanelEvent('onactivate', close);
    var body = panel('Panel', root, 'DCBody');
    var results = panel('Panel', body, 'DCResults');
    var details = panel('Panel', body, 'DCDetails');
    details.AddClass('DCHidden');
    var status = label(root, 'DCStatus', '');
    status.AddClass('DCHidden');
    return {root:root, art:art, status:status, debugLabel:debugLabel, view:view, budget:budget, results:results, details:details};
  }

  function heroName(name) {
    var hero = data.heroes.find(function (entry) { return entry.name === name; });
    return hero ? hero.nameRu || hero.name : name;
  }

  function money(value) {
    return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' душ';
  }

  function details(item) {
    var box = panels.details;
    box.RemoveAndDeleteChildren();
    box.RemoveClass('DCHidden');
    var head = panel('Panel', box, 'DCDetailHeader');
    label(head, 'DCDetailTitle', item.nameRu || item.name);
    var closeButton = panel('Button', head, 'DCDetailClose');
    label(closeButton, 'DCControlText', '×');
    closeButton.SetPanelEvent('onactivate', function () { box.AddClass('DCHidden'); });
    label(box, 'DCDetailTarget', 'Почему рекомендовано');
    if (Number.isFinite(item.liveScore)) label(box, 'DCDescription', 'Польза покупки · ' + item.liveScore + '/100');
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
    if (outcome === 'sent') return;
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

  function card(parent, item, enemies, hero) {
    var slot = panel('Panel', parent, 'DCItemSlot');
    var host = panel('Panel', slot, 'DCItemHost');
    var mounted = items && items.mount && items.mount(host, item, data.live ? scheduleInventoryRefresh : undefined);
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
      label(button, 'DCItemPrice', money(item.cost)).hittest = false;
      if (items) {
        items.bindTooltip(button, item);
        button.SetPanelEvent('onactivate', function () { selectItem(item); });
      }
    }
    if (enemies) {
      var covered = enemies.filter(function (name) {
        return item.hits.some(function (hit) { return hit.name === name; });
      }).length;
      label(slot, 'DCCoverage', covered + '/' + enemies.length).hittest = false;
    }
    var why = panel('Button', slot, 'DCWhyButton');
    label(why, 'DCWhyLabel', '?');
    why.SetPanelEvent('onactivate', function () { details(item); });
  }

  function catalogueImage(parent, name) {
    var art = icon(parent, 'DCCatalogueImage');
    art.loadState = 'requested';
    if (typeof $.RegisterEventHandler === 'function') {
      try {
        $.RegisterEventHandler('ImageLoaded', art, function () {
          art.loadState = 'loaded';
          logDiagnostic('item', {artwork:name, state:art.loadState});
          return false;
        });
        $.RegisterEventHandler('ImageFailed', art, function () {
          art.loadState = 'failed';
          logDiagnostic('item', {artwork:name, state:art.loadState});
          return false;
        });
      } catch (_) {}
    }
    art.SetImage('s2r://panorama/images/deadlock_counter/' + name + '.vtex');
    return art;
  }

  function catalogue(parent, sections, enemies) {
    var paper = panel('Panel', parent, 'DCCatalogue');
    var rows = [];
    ['best', 'next', 'specialist'].forEach(function (section) {
      var row = panel('Panel', paper, 'DCTierRow');
      row.AddClass('DCCatalogue_' + section);
      sections[section].forEach(function (item) { card(row, item, enemies); });
      if (sections[section].length) rows.push(row);
    });
    if (!sections.best.length && !sections.next.length && !sections.specialist.length) {
      label(paper, 'DCCatalogueMessage', 'В этом бюджете нет достаточно полезных контрпредметов.');
    }
    snapAfterLayout(paper, rows);
  }

  function heroView(parent, result, names, bySlot) {
    var sheet = panel('Panel', parent, 'DCHeroSheet');
    var heroes = panel('Panel', sheet, 'DCHeroHeaderBar');
    var scroll = panel('Panel', sheet, 'DCHeroScroll');
    var columns = panel('Panel', scroll, 'DCHeroColumns');
    names.slice(0, 6).forEach(function (name, index) {
      var hero = data.heroes.find(function (entry) { return entry.name === name; });
      var heading = panel('Panel', heroes, 'DCHeroHeading');
      heading.hittest = false;
      if (hero) icon(heading, 'DCHeroIcon', hero.minimap || hero.portrait);
      label(heading, 'DCHeroName', heroName(name)).hittest = false;
      var column = panel('Panel', columns, 'DCHeroColumn');
      var list = bySlot ? bySlot[index] || [] : result[name] || [];
      if (!list.length) label(column, 'DCHeroEmpty', 'Нет подходящих предметов').hittest = false;
      list.forEach(function (item) { card(column, item, null, name); });
    });
  }

  function cancelSnap() {
    if (pendingSnap !== null) $.CancelScheduled(pendingSnap);
    pendingSnap = null;
  }

  function snapAfterLayout(parent, rows) {
    rows = rows.filter(function (row) { return typeof row.SetPositionInPixels === 'function'; });
    if (!rows.length) return;
    pendingSnap = $.Schedule(.03, function () {
      pendingSnap = null;
      if (!shopOpen || !parent.IsValid() || !parent.actuallayoutwidth || !parent.actuallayoutheight) return;
      rows.forEach(function (row) {
        if (!Number.isFinite(row.actualxoffset) || !Number.isFinite(row.actualyoffset)) return;
        // Keep the native icon and text on the pixel grid after percentage-based placement.
        var scaleX = row.actualuiscale_x || 1;
        var scaleY = row.actualuiscale_y || 1;
        row.SetPositionInPixels(Math.round(row.actualxoffset) / scaleX, Math.round(row.actualyoffset) / scaleY, 0);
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
    Object.keys(panels.art).forEach(function (view) {
      panels.art[view].SetHasClass('DCHidden', state.view !== view);
    });
    var snapshot = state.snapshot;
    if (!data || !engine || !roster || data.schema !== 1) {
      label(target, 'DCMessage', 'Включи совместимый пакет «Counter Items — данные» в Deadlock Mod Manager.');
    } else if (!snapshot || !snapshot.ready) {
      var waiting = snapshot && {
        own:'Не удалось определить твоего героя из HUD.',
        roster:'Состав раскрыт не полностью. Открой вкладку ещё раз, когда в HUD появятся соперники.',
        partial:'Состав раскрыт не полностью. Открой вкладку ещё раз, когда в HUD появятся соперники.',
        hud:'Состав пока недоступен в игровом интерфейсе.',
        error:'Ошибка чтения состава. Подробности в журнале Deadlock.',
        spectator:'Рекомендации доступны для участника матча.',
      }[snapshot.reason];
      label(target, 'DCMessage', waiting || 'Ждём, пока игра раскроет состав.');
    } else if (!snapshot.enemies.length) {
      label(target, 'DCMessage', 'Вражеских героев пока нет. Добавь противника в тренировке и открой вкладку снова.');
    } else if (state.result) {
      var match = state.result.phases.any;
      if (state.view === 'team') catalogue(target, match.sections[state.budget], snapshot.enemies);
      else heroView(target, match.byHero[state.budget], snapshot.enemies, match.bySlot && match.bySlot[state.budget]);
      for (var start = 0; start < mountResults.length; start += 8) {
        logDiagnostic('cards', {view:state.view, budget:state.budget, offset:start, cards:mountResults.slice(start, start + 8)});
      }
    } else if (calculation) label(target, 'DCMessage', 'Оцениваем контрпредметы…');
  }

  function cancelRetry() {
    if (state.retry !== null) $.CancelScheduled(state.retry);
    state.retry = null;
  }

  function scheduleInventoryRefresh() {
    if (!shopOpen || inventoryRefresh !== null) return;
    inventoryRefresh = $.Schedule(.15, function () {
      inventoryRefresh = null;
      if (shopOpen) refresh(false, true);
    });
  }

  function cancelCalculation() {
    if (calculation && calculation.timer !== null) $.CancelScheduled(calculation.timer);
    calculation = null;
  }

  function nativeShopOpen() {
    return !!(data && data.live && engine && engine.beginLive &&
      shop.BHasClass('gShopOpen') && !shop.BHasClass('gEditingBuilds'));
  }

  function mayCalculate() {
    return shopOpen || nativeShopOpen();
  }

  function beginCalculation(snapshot, key) {
    cancelCalculation();
    var job = {key:key, work:engine.beginLive(data, snapshot), timer:null, started:Date.now(), maxSlice:0, steps:0};
    calculation = job;
    function slice() {
      if (calculation !== job || !mayCalculate()) return;
      job.timer = null;
      var start = Date.now();
      try {
        var step = job.work.next();
        job.maxSlice = Math.max(job.maxSlice, Date.now() - start);
        job.steps += 1;
        if (!step.done) {
          job.timer = $.Schedule(.01, slice);
          return;
        }
        state.result = step.value;
        logDiagnostic('model', {mode:'next-fight', elapsedMs:Date.now() - job.started,
          maxSliceMs:job.maxSlice, steps:job.steps, stockInventory:snapshot.diagnostic && snapshot.diagnostic.inventory,
          ...step.value.diagnostic});
      } catch (error) {
        logDiagnostic('model', {mode:'fallback', error:String(error)});
        state.result = engine.calculate(data, snapshot, ['any']);
      }
      state.calculatedKey = key;
      calculation = null;
      if (shopOpen) render();
    }
    job.timer = $.Schedule(.01, slice);
  }

  function logDiagnostic(kind, fields) {
    if (typeof $.Msg !== 'function' || (kind !== 'sample' && kind !== 'model' && diagnostics.size >= 64)) return;
    var entry = JSON.stringify(fields);
    var key = kind + ' ' + entry;
    if (diagnostics.has(key)) return;
    diagnostics.add(key);
    $.Msg((data && data.live ? '[CounterItems 0.4] ' : '[CounterItems 0.3] ') + key);
  }

  function restoreStock(reason) {
    if (!items || !items.restoreCards) return;
    var restored = items.restoreCards();
    for (var start = 0; start < restored.length; start += 12) {
      logDiagnostic('restore', {reason:reason, offset:start, cards:restored.slice(start, start + 12).map(function (entry) {
        return {key:entry.before.key, result:entry.result};
      })});
    }
  }

  function captureDiagnostics() {
    if (!panels) return;
    var paper = panels.results.FindChildrenWithClassTraverse(state.view === 'team' ? 'DCCatalogue' : 'DCHeroSheet')[0];
    var art = panels.art[state.view];
    var rowClass = state.view === 'team' ? 'DCTierRow' : 'DCHeroColumn';
    var sections = paper ? paper.FindChildrenWithClassTraverse(rowClass).map(function (row) {
      return {
        x:row.actualxoffset, y:row.actualyoffset,
        width:row.actuallayoutwidth, height:row.actuallayoutheight,
        uiScaleX:row.actualuiscale_x, uiScaleY:row.actualuiscale_y,
      };
    }) : [];
    var context = {view:state.view, budget:state.budget};
    logDiagnostic('sample', {
      tab:nativeSelection(), view:state.view, budget:state.budget,
      page:{width:panels.root.actuallayoutwidth, height:panels.root.actuallayoutheight},
      stockPointer:stockPointerState ? stockPointerState.filter(function (saved) {
        return saved.panel.IsValid();
      }).map(function (saved) {
        return [saved.panel.id, saved.panel.hittest, saved.panel.hittestchildren];
      }) : [],
      paper:paper ? {width:paper.actuallayoutwidth, height:paper.actuallayoutheight} : null,
      artwork:art ? {width:art.actuallayoutwidth, height:art.actuallayoutheight, state:art.loadState} : null,
      sections:sections, placements:mountResults.length,
      model:state.result && state.result.diagnostic,
    });
    var cards = items && items.stockSnapshot ? items.stockSnapshot() : [];
    for (var start = 0; start < cards.length; start += 4) {
      logDiagnostic('sample', {context:context, offset:start, cards:cards.slice(start, start + 4)});
    }
    panels.debugLabel.text = 'Записано';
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
    if (deathCaptureTimer !== null || (alreadyCaptured && !enteredDeath)) return;
    var sameDeath = deathSeen && status.deathCount === watchedDeathCount && !alreadyCaptured;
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
      if (hud && current.localHero && current.deathCount > 0 && !deathHistory.has(current.deathCount)) {
        try {
          var reading = deathReport.read(hud.FindChildTraverse('CitadelHudDamageReport'), hud.FindChildTraverse('hud_damage_summary'),
            current.localHero, roster.heroFromArtwork);
          if (reading && recapSignature(reading) !== prior?.signature && (!best || best.partial)) best = reading;
          if (!best && reading && remaining === 0 && reading.sources.some(source => source.killingBlow)) {
            // Identical summaries can be genuine. Keep reduced weight if the
            // new death count and a visible killing-blow row are both present.
            best = {...reading, partial:true};
          }
          if (best && (!best.partial || remaining === 0)) {
            if (deathHistory.size === 12) deathHistory.delete(deathHistory.keys().next().value);
            deathHistory.set(current.deathCount, {
              id:current.deathCount, hero:current.localHero, matchSecond:current.matchSecond, time:Date.now(),
              reading:best, signature:recapSignature(best),
            });
            logDiagnostic('death', {id:current.deathCount, sample:'captured',
              typed:Object.values(best.damage || {}).some(value => value > 0), sources:best.sources.length});
            if (mayCalculate()) refresh(false, true);
            return;
          }
        } catch (_) {
          // The native report can be replaced between frames.
        }
      }
      if (remaining > 0) deathCaptureTimer = $.Schedule(.35, function () { capture(remaining - 1); });
      else if (!deathHistory.has(current.deathCount)) logDiagnostic('death', {id:current.deathCount, sample:'unavailable'});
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

  function refresh(allowRetry, refreshView) {
    if (!roster || !engine || data.schema !== 1) {
      logDiagnostic('startup', {data:!!data, schema:data && data.schema, engine:!!engine, roster:!!roster});
      if (refreshView && shopOpen) render();
      return;
    }
    var snapshot = roster.read();
    observeDeath();
    logDiagnostic('roster', {
      ready:snapshot.ready, training:snapshot.training, reason:snapshot.reason || '',
      ownResolved:!!snapshot.own, enemyCount:snapshot.enemies.length, detail:snapshot.diagnostic,
    });
    if (data.live && engine.beginLive) {
      if (snapshot.ready && snapshot.enemies.length) {
        attachDeaths(snapshot);
        if (snapshot.diagnostic && snapshot.diagnostic.phase === 'respawn') {
          if (state.snapshot && state.snapshot.key === snapshot.key && state.snapshot.matchEpoch === snapshot.matchEpoch) {
            snapshot.ownLoadout = state.snapshot.ownLoadout;
          }
        } else {
          var stockOwn = items && items.ownedLoadout ? items.ownedLoadout() : {};
          snapshot.ownLoadout = {items:Array.from(new Set([...(snapshot.ownHudItems || []), ...(stockOwn.items || [])])).sort(),
            souls:stockOwn.souls};
        }
        var key = JSON.stringify([snapshot.key, snapshot.matchEpoch, snapshot.minute, snapshot.enemies,
          snapshot.enemyLoadouts, snapshot.ownLoadout, snapshot.deaths]);
        if (state.calculatedKey !== key && (!calculation || calculation.key !== key)) {
          state.result = null;
          state.calculatedKey = null;
          beginCalculation(snapshot, key);
        }
      } else {
        cancelCalculation();
        if (snapshot.ready) {
          state.result = null;
          state.calculatedKey = null;
        }
      }
    } else if (snapshot.ready && state.calculatedKey !== snapshot.key) {
      state.result = snapshot.enemies.length ? engine.calculate(data, snapshot, ['any']) : null;
      state.calculatedKey = snapshot.key;
    }
    var changed = !state.snapshot || snapshot.key !== state.snapshot.key ||
      snapshot.ready !== state.snapshot.ready || snapshot.reason !== state.snapshot.reason;
    state.snapshot = snapshot;
    if ((changed || refreshView) && shopOpen) render();
    if (allowRetry && !snapshot.ready && mayCalculate()) {
      cancelRetry();
      state.retry = $.Schedule(.3, function () {
        state.retry = null;
        if (mayCalculate()) refresh(false);
      });
    }
  }

  function close() {
    if (pendingOpen !== null) $.CancelScheduled(pendingOpen);
    pendingOpen = null;
    if (!shopOpen) return;
    cancelSnap();
    if (items) items.hideTooltip();
    restoreStock('close');
    cancelRetry();
    if (!nativeShopOpen()) cancelCalculation();
    if (inventoryRefresh !== null) $.CancelScheduled(inventoryRefresh);
    inventoryRefresh = null;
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
          // Let native lists publish on the opening frame before taking the snapshot.
          openingRefresh = $.Schedule(.12, function () {
            openingRefresh = null;
            if (nativeShopOpen()) refresh(true, false);
          });
        } else {
          if (openingRefresh !== null) $.CancelScheduled(openingRefresh);
          openingRefresh = null;
          cancelRetry();
          cancelCalculation();
          observeDeath(true);
        }
      }
      if (shopOpen && (anchor !== nativeSelection() || (openFromGameplay && !shop.BHasClass('gShopOpen')))) close();
      return false;
    }
    $.RegisterEventHandler('StyleClassesChanged', shop, changed);
    changed();
  }

  function show() {
    if (anchor) shop.RemoveClass('DCAnchor_' + anchor);
    anchor = nativeSelection();
    shop.AddClass('DCAnchor_' + anchor);
    openFromGameplay = shop.BHasClass('gShopOpen');
    shopOpen = true;
    blockStockPointer();
    shop.AddClass('DCOpen');
    cancelRetry();
    refresh(true, true);
  }

  function open() {
    if (pendingOpen !== null) return;
    if (!panels) {
      var root = shop.FindChildTraverse('DeadlockCounterPanel');
      if (!root) return;
      panels = createView(root);
      render();
    }
    if (items && !preparedCatalog && shop.BHasClass('gShopOpen')) {
      preparedCatalog = true;
      var previousSelection = nativeSelection();
      var preparation = items.prepareCatalog();
      logDiagnostic('item', {catalog:preparation});
      if (preparation === 'requested') {
        var finish = function (retry) {
          pendingOpen = null;
          var selected = nativeSelection();
          if (!shop.BHasClass('gShopOpen') ||
              (selected !== 'showingAllItems' && selected !== previousSelection)) return;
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
})();

function DeadlockCounterOpen() {
  var app = $.GetContextPanel().DeadlockCounterApp;
  if (app) app.toggle();
}

