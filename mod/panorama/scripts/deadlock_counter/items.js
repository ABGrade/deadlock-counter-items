(function () {
  'use strict';

  var shop = $.GetContextPanel();
  var stockClasses = shop.DeadlockCounterStockClasses || {};
  var classUses = Object.create(null);
  Object.keys(stockClasses).forEach(function (key) {
    var name = stockClasses[key];
    classUses[name] = (classUses[name] || 0) + 1;
  });
  var categoryClass = {weapon:'isWeapon', vitality:'isArmor', spirit:'isTech'};
  var unavailable = ['shopClosed','purchasingDisabled','gEditingBuilds','spec_mode',
    'owned','usedAsComponent','itemDisabled','disabledFromPurchasing'];
  var tooltip = null;
  var jumpVersion = 0;
  var diagnostic = {lists:[]};
  var borrowedCards = [];

  function valid(panel) {
    return !!panel && typeof panel.IsValid === 'function' && panel.IsValid();
  }

  function catalogItem(item) {
    var data = shop.DeadlockCounterData;
    var version = Number(data && data.metadata && data.metadata.clientVersion);
    if (!item || !data || data.schema !== 1 ||
        (version !== 6860 && version !== shop.DeadlockCounterClientVersion)) return null;
    if (typeof item.id !== 'number' || item.id <= 0 || (item.id >>> 0) !== item.id ||
        !/^upgrade_[a-z0-9_]+$/.test(item.key) || !Array.isArray(data.items)) return null;
    return data.items.find(function (entry) {
      return entry.id === item.id && entry.key === item.key;
    }) || null;
  }

  function normalizeName(text) {
    return typeof text === 'string' ? text.replace(/^#\|[^|]+\|#/, '').trim().toLowerCase() : '';
  }

  function localNames(item) {
    var token = '#' + item.key;
    var localized = typeof $.Localize === 'function' ? $.Localize(token) : '';
    return [item.name, item.nameRu, localized !== token && localized !== item.key ? localized : '']
      .map(normalizeName).filter(Boolean);
  }

  function findStockCards(item, listId) {
    var names = localNames(item);
    var typeClass = categoryClass[item.category];
    var id = listId || 'ShopModsFiltered';
    var list = shop.FindChildTraverse(id);
    if (!typeClass || !valid(list) || typeof list.FindChildrenWithClassTraverse !== 'function') {
      diagnostic.lists.push({id:id, present:false});
      return [];
    }
    var cssClass = stockClasses[item.key];
    var labels = list.FindChildrenWithClassTraverse('modName') || [];
    var exactNames = labels.filter(function (label) {
      return valid(label) && names.indexOf(normalizeName(label.text)) >= 0;
    });
    var cssMatches = cssClass ? list.FindChildrenWithClassTraverse(cssClass) || [] : [];

    function cardsFrom(nodes) {
      var cards = [];
      for (var i = 0; i < nodes.length; i++) {
        for (var node = nodes[i]; valid(node) && node !== list; node = node.GetParent()) {
          if (node.paneltype !== 'CitadelShopMod') continue;
          if (node.BHasClass(typeClass) && node.BHasClass('ModTier' + item.tier) && cards.indexOf(node) === -1) cards.push(node);
          break;
        }
      }
      return cards;
    }

    var namedCards = cardsFrom(exactNames);
    var classCards = cardsFrom(cssMatches);
    diagnostic.lists.push({
      id:id, labels:labels.length, names:namedCards.length,
      classNodes:cssMatches.length, classCards:classCards.length,
    });
    if (!namedCards.length) return classUses[cssClass] === 1 ? classCards : [];
    if (!classCards.length) return namedCards;
    return namedCards.filter(function (card) { return classCards.indexOf(card) !== -1; });
  }

  function canActivate(card, source) {
    if (!shop.BHasClass('gShopOpen')) return 'closed';
    if (!card.BHasClass('canAffordMod')) return 'cannot-afford';
    for (var node = card; valid(node); node = node === card && valid(source) ? source : node.GetParent()) {
      var blocked = unavailable.find(function (name) { return node.BHasClass(name); });
      if (blocked || node.enabled === false) return blocked || 'disabled';
      if (node.BHasClass('RestrictedItems') && !card.BHasClass('AllowedInRestrictedShop')) return 'restricted';
      // Search and category classes hide cards in the catalog without changing their eligibility.
      if (node === shop) return '';
    }
    return 'missing-shop';
  }

  function borrowedItem(entry) {
    return borrowedCards.find(function (saved) {
      return saved.entry.key === entry.key && valid(saved.card) && saved.card.GetParent() === saved.host;
    });
  }

  function resizeMountedCard(card) {
    var changed = [];
    var layout = [
      ['ModCard', {width:'100%'}],
      ['ModIconImage', {width:'94px', height:'84px', margin:'0px'}],
    ];
    layout.forEach(function ([id, styles]) {
      var child = card.FindChildTraverse(id);
      if (!valid(child) || !child.style) return;
      // These controls use the native card's own layout and stylesheet.
      Object.keys(styles).forEach(function (name) {
        changed.push({panel:child, name:name, value:child.style[name]});
        child.style[name] = styles[name];
      });
    });
    return changed;
  }

  function restoreStyle(panel, name, value) {
    if (!valid(panel) || !panel.style) return;
    if (value) panel.style[name] = value;
    else if (typeof panel.ClearPropertyFromCode === 'function') panel.ClearPropertyFromCode(name);
    else panel.style[name] = '';
  }

  function mount(host, item) {
    diagnostic = {lists:[]};
    var entry = catalogItem(item);
    if (!entry || !valid(host) || !shop.BHasClass('gShopOpen')) {
      diagnostic.mount = 'context';
      return false;
    }
    if (borrowedItem(entry)) {
      diagnostic.mount = 'shared';
      return false;
    }
    var cards = findStockCards(entry);
    if (cards.length !== 1) {
      diagnostic.mount = cards.length ? 'ambiguous' : 'missing';
      return false;
    }
    var card = cards[0];
    var parent = card.GetParent();
    if (!valid(parent) || typeof card.SetParent !== 'function' ||
        typeof parent.Children !== 'function' || typeof parent.MoveChildBefore !== 'function') {
      diagnostic.mount = 'unsupported-parent';
      return false;
    }
    var children = parent.Children();
    var index = children.indexOf(card);
    if (index < 0) {
      diagnostic.mount = 'missing-sibling';
      return false;
    }
    var next = children.slice(index + 1).find(valid);
    var position = card.style && card.style.position;
    card.SetParent(host);
    if (card.GetParent() !== host) {
      diagnostic.mount = 'move-failed';
      return false;
    }
    // The native grid can keep a code-set position on a card after reparenting.
    if (typeof card.SetPositionInPixels === 'function') card.SetPositionInPixels(0, 0, 0);
    else if (card.style) card.style.position = '0px 0px 0px';
    var layout = resizeMountedCard(card);
    borrowedCards.push({card:card, parent:parent, next:next, host:host, entry:entry, position:position, layout:layout});
    diagnostic.mount = 'native';
    return true;
  }

  function restoreCards() {
    var result = [];
    // Reverse the moves so a borrowed next sibling has already returned to its original parent.
    while (borrowedCards.length) {
      var saved = borrowedCards.pop();
      var key = saved.entry.key;
      saved.layout.forEach(function (entry) { restoreStyle(entry.panel, entry.name, entry.value); });
      if (!valid(saved.card) || saved.card.GetParent() !== saved.host || !valid(saved.parent)) {
        result.push({key:key, result:'source-or-card-replaced'});
        continue;
      }
      if (typeof $.DispatchEvent === 'function') {
        try { $.DispatchEvent('CitadelHideModTooltip', saved.card, saved.entry.id | 0, -1); } catch (_) {}
      }
      // The shop can repopulate its list while a card is borrowed. Keep its replacement.
      var replacements = findStockCards(saved.entry).filter(function (candidate) {
        return candidate.GetParent() === saved.parent;
      });
      if (replacements.length === 1 && typeof saved.card.DeleteAsync === 'function') {
        saved.card.visible = false;
        saved.card.DeleteAsync(0);
        result.push({key:key, result:'catalog-repopulated'});
        continue;
      }
      saved.card.SetParent(saved.parent);
      restoreStyle(saved.card, 'position', saved.position);
      if (valid(saved.next) && saved.next.GetParent() === saved.parent) {
        saved.parent.MoveChildBefore(saved.card, saved.next);
      }
      var children = saved.parent.Children();
      var index = children.indexOf(saved.card);
      var next = children.indexOf(saved.next);
      result.push({key:key, result:index >= 0 && (next < 0 || index + 1 === next) ? 'restored' : 'restore-mismatch'});
    }
    return result;
  }

  function activate(item) {
    diagnostic = {lists:[]};
    var entry = catalogItem(item);
    if (!entry || !valid(shop) || typeof $.DispatchEvent !== 'function') return 'failed';
    if (!shop.BHasClass('gShopOpen')) return 'unavailable';
    try {
      var shared = borrowedItem(entry);
      var cards = shared ? [shared.card] : findStockCards(entry);
      if (!cards.length && shop.BHasClass('showingFavorites')) cards = findStockCards(entry, 'ShopModsSelectedBuild');
      if (!cards.length && shop.BHasClass('showingRecommendations')) cards = findStockCards(entry, 'ShopModsRecommended');
      if (cards.length !== 1) return cards.length ? 'failed' : 'missing';
      var card = cards[0];
      diagnostic.blocked = canActivate(card, shared && shared.parent);
      if (diagnostic.blocked) return 'unavailable';
      // The native item card emits this targeted event with its CUtlStringToken.
      // Preserve all 32 bits when crossing the signed Panorama argument parser.
      $.DispatchEvent('CitadelPurchaseModItem', card, entry.id | 0);
      return 'sent';
    } catch (_) {
      return 'failed';
    }
  }

  function hideTooltip() {
    var active = tooltip;
    tooltip = null;
    if (!active || !valid(active.anchor)) return;
    try { $.DispatchEvent('CitadelHideModTooltip', active.anchor, active.id | 0, -1); } catch (_) {}
  }

  function bindTooltip(anchor, item) {
    var entry = catalogItem(item);
    if (!entry || !valid(anchor) || typeof anchor.SetPanelEvent !== 'function' ||
        typeof $.DispatchEvent !== 'function') return false;
    anchor.SetPanelEvent('onmouseover', function () {
      if (!valid(anchor) || !shop.BHasClass('DCOpen')) return;
      if (tooltip && tooltip.anchor === anchor) return;
      hideTooltip();
      try {
        // CPlayerSlot -1 is the stock default when a card has no bound player.
        $.DispatchEvent('CitadelShowModTooltip', anchor, entry.id | 0, -1);
        tooltip = {anchor:anchor, id:entry.id};
      } catch (_) {}
    });
    anchor.SetPanelEvent('onmouseout', function () {
      if (tooltip && tooltip.anchor === anchor) hideTooltip();
    });
    return true;
  }

  function catalogReady() {
    var list = shop.FindChildTraverse('ShopModsFiltered');
    return shop.BHasClass('showingAllItems') && valid(list) &&
      list.FindChildrenWithClassTraverse('modName').some(function (label) {
        var name = normalizeName(label.text);
        return name && name.charAt(0) !== '{';
      });
  }

  function selectCatalog() {
    if (!valid(shop) || typeof $.DispatchEvent !== 'function') return false;
    try {
      // Panorama parses the symbolic enum name, just like the stock XML action.
      $.DispatchEvent('CitadelSelectShopTab', 'EShopTab_AllItems');
      return true;
    } catch (_) {
      return false;
    }
  }

  function prepareCatalog() {
    if (catalogReady()) return 'ready';
    if (shop.BHasClass('showingAllItems') || selectCatalog()) return 'requested';
    return 'failed';
  }

  function readSouls() {
    var wallet = shop.FindChildTraverse('GoldAPContainer');
    var amount = valid(wallet) && !wallet.BHasClass('infiniteMoney') && wallet.FindChildTraverse('CurrentGoldAmount');
    var number = valid(amount) && amount.FindChildTraverse('hudCurGoldLabel');
    var text = valid(number) && String(number.text || '').trim();
    var souls = text && /^(?:[0-9]+|[0-9]{1,3}(?:[ ,.\u00a0\u202f][0-9]{3})+)$/.test(text)
      ? Number(text.replace(/[^0-9]/g, '')) : undefined;
    return Number.isSafeInteger(souls) ? souls : undefined;
  }

  // Stock cards may live in the selected build before the complete catalog
  // is created. Subscribe only to changes in ownership, never to wallet ticks.
  var stockLists = ['ShopModsFiltered','ShopModsSelectedBuild','ShopModsRecommended'];
  var watched;
  function watchOwnership(onChange) {
    if (!shop.DeadlockCounterData?.live || typeof $.RegisterEventHandler !== 'function') return;
    if (!watched) watched = new WeakSet();
    function state(card) {
      return card.BHasClass('owned') ? 1 : card.BHasClass('usedAsComponent') ? 2 : 0;
    }
    function watch(card) {
      if (watched.has(card)) return;
      var last = state(card);
      $.RegisterEventHandler('StyleClassesChanged', card, function () {
        if (!valid(card)) return false;
        var current = state(card);
        if (current !== last) {
          last = current;
          if (valid(shop) && shop.BHasClass('gShopOpen') && !shop.BHasClass('gEditingBuilds')) onChange();
        }
        return false;
      });
      watched.add(card);
    }
    for (var id of stockLists) {
      var list = shop.FindChildTraverse(id);
      if (!valid(list)) continue;
      for (var label of list.FindChildrenWithClassTraverse('modName') || []) {
        for (var card = label; valid(card) && card !== list; card = card.GetParent()) {
          if (card.paneltype === 'CitadelShopMod') { watch(card); break; }
        }
      }
    }
  }

  var identityIndex;
  function stockIdentities(entries) {
    if (identityIndex?.entries !== entries) {
      identityIndex = {entries, keys:entries.map(item => ({
        key:item.key, name:normalizeName(item.name), ru:normalizeName(item.nameRu),
        cls:classUses[stockClasses[item.key]] === 1 ? stockClasses[item.key] : null,
      }))};
    }
    return identityIndex.keys;
  }

  function ownedLoadout() {
    var data = shop.DeadlockCounterData;
    var owned = new Set();
    var consumed = new Set();
    function recordOwnership(node, key) {
      if (node.BHasClass('owned')) owned.add(key);
      else if (node.BHasClass('usedAsComponent')) consumed.add(key);
    }
    if (data && data.live) {
      var entries = stockIdentities(data.live.catalog.items);
      var cards = new Set();
      for (var id of stockLists) {
        var list = shop.FindChildTraverse(id);
        if (!valid(list)) continue;
        for (var cls of ['owned','usedAsComponent']) {
          for (var card of list.FindChildrenWithClassTraverse(cls) || []) cards.add(card);
        }
      }
      for (var node of cards) {
        if (!valid(node) || node.paneltype !== 'CitadelShopMod') continue;
        var label = (node.FindChildrenWithClassTraverse('modName') || [])[0];
        var labelName = normalizeName(label && label.text);
        var key = null;
        for (var entry of entries) {
          if (!(labelName && (entry.name === labelName || entry.ru === labelName)) &&
              !(entry.cls && node.BHasClass(entry.cls))) continue;
          if (key) { key = null; break; } // Conflicting name and class evidence.
          key = entry.key;
        }
        if (key) recordOwnership(node, key);
      }
      borrowedCards.forEach(function (saved) {
        if (valid(saved.card)) recordOwnership(saved.card, saved.entry.key);
      });
    }
    return {items:Array.from(owned).sort(), consumed:Array.from(consumed).filter(key => !owned.has(key)).sort(), souls:readSouls()};
  }

  function openInCatalog(item, onReady) {
    var entry = catalogItem(item);
    if (!entry || !valid(shop) || typeof $.DispatchEvent !== 'function' ||
        typeof $.Schedule !== 'function') return false;
    var version = ++jumpVersion;
    try {
      if (!shop.BHasClass('showingAllItems') && !selectCatalog()) return false;
      $.Schedule(.08, function () {
        if (version !== jumpVersion) return;
        var card = null;
        try {
          if (valid(shop) && shop.BHasClass('showingAllItems')) {
            var cards = findStockCards(entry);
            if (cards.length === 1) {
              var candidate = cards[0];
              if (typeof candidate.SetFocus === 'function' && candidate.SetFocus() !== false) card = candidate;
            }
          }
        } catch (_) {}
        if (typeof onReady === 'function') onReady(card);
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  shop.DeadlockCounterItems = {bindTooltip:bindTooltip, hideTooltip:hideTooltip,
    activate:activate, openInCatalog:openInCatalog, catalogReady:catalogReady, prepareCatalog:prepareCatalog,
    mount:mount, restoreCards:restoreCards,
    watchOwnership:watchOwnership, ownedLoadout:ownedLoadout, readSouls:readSouls, diagnostic:function () { return diagnostic; }};
})();
