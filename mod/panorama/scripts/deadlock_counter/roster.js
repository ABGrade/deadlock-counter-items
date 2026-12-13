(function () {
  'use strict';

  const draftClasses = ['PreGameHeroDraft', 'GameStatePreGameHeroDraft'];
  const pregameClasses = ['GameStatePreGame', 'GameStatePreGameWait'];
  const postGameClasses = ['GameStatePostGame', 'GameStatePostGamePlayOfTheGame', 'inPostGame'];
  const spectatorClasses = ['TeamSpectator', 'replay_playback', 'deathReplayActive'];
  const trainingClasses = ['connectedToHeroTesting', 'connectedToNewPlayerSandbox'];
  const phaseClasses = draftClasses.concat(pregameClasses);
  const trackedClasses = draftClasses.concat(pregameClasses, postGameClasses, spectatorClasses, trainingClasses, [
    'WaitingForHudUpdate', 'connectedToHideout', 'joined_team', 'alive', 'dead', 'viewing_as_player', 'spec_mode',
    'gScoreboardOpen', 'gDetailView', 'wants_scoreboard',
  ]);

  function valid(panel) {
    return panel && (typeof panel.IsValid !== 'function' || panel.IsValid());
  }

  function find(panel, id) {
    return valid(panel) && (panel.id === id ? panel : panel.FindChildTraverse(id));
  }

  function findClass(panel, name) {
    return valid(panel) ? panel.FindChildrenWithClassTraverse(name) || [] : [];
  }

  function hasClass(panel, name) {
    return !!(valid(panel) && panel.BHasClass(name));
  }

  function normalize(value) {
    return typeof value === 'string'
      ? value.replace(/^#\|[^|]+\|#/, '').trim().replace(/\s+/g, ' ').toLowerCase()
      : '';
  }

  function artworkKey(value) {
    const match = typeof value === 'string' && value.match(
      /(?:\/images|\{images\}|^images)\/heroes\/([a-z0-9_]+?)_(?:card(?:_critical|_gloat)?|sm|mm|vertical)(?:[_.](?:psd|png))?(?:_[a-f0-9]{8})?\.(?:vtex(?:_c)?|webp|png|psd)$/i
    );
    return match ? match[1].toLowerCase() : '';
  }

  function stockClock(topBar) {
    const clock = find(topBar, 'GameTime');
    if (!valid(clock)) return 'missing';
    const text = String(clock.text || '').trim();
    if (/^[-−]\s*\d+:[0-5]\d$/.test(text)) return 'countdown';
    if (/^(?:\d+:)?\d+:[0-5]\d$/.test(text)) return 'elapsed';
    return 'unresolved';
  }

  function elapsedSeconds(topBar) {
    const clock = find(topBar, 'GameTime');
    const value = String(valid(clock) && clock.text || '').trim();
    if (/^[-−]\s*\d+:[0-5]\d$/.test(value)) return 0;
    if (!/^(?:\d+:)?\d+:[0-5]\d$/.test(value)) return undefined;
    return value.split(':').reduce((time, part) => time * 60 + Number(part), 0);
  }

  function deathsOnCard(card) {
    const kda = find(find(card, 'PlayerNameNWContainer'), 'KDAContainer');
    const label = findClass(kda, 'deaths').find(entry => hasClass(entry, 'PlayerStat'));
    const value = normalize(valid(label) && label.text);
    return /^\d{1,3}$/.test(value) ? Number(value) : undefined;
  }

  function itemArtwork(value) {
    if (typeof value !== 'string') return '';
    const match = value.toLowerCase().match(/(?:\{images\}|\/images)\/([\w/.-]+)/);
    return match ? match[1].replace(/\.(?:vtex|vsvg)(?:_c)?$/, '')
      .replace(/(?:_(?:psd|png|svg)(?:_[a-f0-9]{8})?|\.(?:psd|png|webp|svg))$/, '') : '';
  }

  function slotArtwork(panel) {
    const image = find(panel, 'ModIconImage');
    const icon = find(panel, 'mod_icon');
    const matches = new Set();
    for (const surface of [image, icon]) {
      if (!valid(surface) || surface.visible === false) continue;
      const read = [
        () => surface.src,
        () => surface.GetAttributeString?.('src', ''),
        () => surface.GetImageSource?.(),
        () => surface.style?.backgroundImage,
      ];
      for (const source of read) {
        try {
          const key = itemArtwork(source());
          if (key) matches.add(key);
        } catch (_) {
          // These accessors are not exposed by every Panorama panel type.
        }
      }
    }
    return matches;
  }

  function slotClassCandidates(panel, evidence) {
    // The scoreboard places the item CSS class on this inner panel in client 6894.
    const icon = find(panel, 'modIconContainer');
    let classes = evidence.byClass;
    if (evidence.slotTypes) {
      const tierLabel = find(panel, 'mod_tier_label');
      const tier = [1,2,3,4,5].find(level => panel.BHasClass('isTier' + level) ||
        hasClass(tierLabel, 'ModTierLevel' + level));
      const category = ['isWeapon','isArmor','isTech'].find(name => panel.BHasClass(name) || hasClass(icon, name));
      if (tier || category) {
        const type = (tier || '') + '/' + (category || '');
        if (!evidence.classesByType.has(type)) {
          const eligible = Array.from(evidence.byClass).flatMap(([name, keys]) => {
            const matches = keys.filter(key => {
              const [expectedTier, expectedCategory] = evidence.slotTypes[key] || [];
              return (!tier || !expectedTier || tier === expectedTier) &&
                (!category || !expectedCategory || category === expectedCategory);
            });
            return matches.length ? [[name, matches]] : [];
          });
          evidence.classesByType.set(type, eligible);
        }
        classes = evidence.classesByType.get(type);
      }
    }
    const candidates = new Set();
    for (const [name, keys] of classes) {
      if (!hasClass(icon, name) && !panel.BHasClass(name)) continue;
      for (const key of keys) candidates.add(key);
    }
    return candidates;
  }

  function inventoryItems(card, evidence, diagnostic) {
    const mods = find(find(card, 'PlayerNameNWContainer'), 'PlayerModsContainer');
    const keys = new Set();
    let slots = 0, vacant = 0;
    let readable = false;
    let complete = true;
    const count = field => { if (diagnostic) diagnostic[field] += 1; };
    for (const id of ['mod_universal','mod_universal_locked']) {
      const group = find(mods, id);
      const inventory = find(group, 'ModIconsContainer') || group;
      if (!valid(inventory) || typeof inventory.Children !== 'function') {
        complete = false;
        continue;
      }
      // The scoreboard's collapsed layout still contains the stock item slots.
      const pending = Array.from(inventory.Children());
      while (pending.length) {
        const panel = pending.pop();
        if (!valid(panel)) continue;
        if (panel.paneltype !== 'CitadelModIcon') {
          if (typeof panel.Children === 'function') pending.push(...panel.Children());
          continue;
        }
        slots += 1;
        count('slots');
        const occupied = hasClass(panel, 'hasAbility');
        if (panel.visible === false || hasClass(panel, 'isHidden')) {
          complete = false;
          count('concealed');
          continue;
        }
        if (hasClass(panel, 'Locked') || hasClass(panel, 'isTier0')) {
          if (occupied) complete = false;
          else vacant += 1;
          count('concealed');
          continue;
        }
        readable = true;
        if (!occupied) {
          vacant += 1;
          count('placeholder');
          continue;
        }

        const classMatches = slotClassCandidates(panel, evidence);
        let matches = classMatches;
        let ambiguous = false;
        if (classMatches.size !== 1) {
          const artwork = slotArtwork(panel);
          if (artwork.size) count('images');
          const imageMatches = new Set();
          for (const image of artwork) {
            const key = evidence.byArtwork.get(image);
            if (key && (!classMatches.size || classMatches.has(key))) imageMatches.add(key);
            if (key === null) ambiguous = true;
          }
          if (imageMatches.size) matches = imageMatches;
        }
        // A stock class can resolve a shared picture. Conflicting IDs across
        // image accessors cannot prove this slot.
        if (matches.size > 1 || (!matches.size && ambiguous)) {
          complete = false;
          count('ambiguous');
          continue;
        }
        const key = matches.values().next().value;
        if (!evidence.known.has(key)) {
          complete = false;
          count('unmapped');
          continue;
        }
        keys.add(key);
        count('matched');
      }
    }
    // Both stock groups together contain 12 item slots. A rebuilding HUD can temporarily expose fewer.
    return slots ? {items:Array.from(keys).sort(), complete:slots === 12 && readable && complete,
      maxItems:slots === 12 && readable ? 12 - vacant : 12} : null;
  }

  function teamCards(team) {
    const players = find(team, 'PlayersContainer');
    if (!valid(players)) return [];
    const cards = [];
    const seen = new Set();

    function add(card) {
      if (!valid(card) || card === players || seen.has(card) || cards.length >= 12) return;
      seen.add(card);
      cards.push(card);
    }

    // Player cards are runtime children. The stock labels also identify cards inside lane wrappers.
    const direct = typeof players.Children === 'function' ? players.Children() : [];
    for (const child of direct) {
      const detail = find(child, 'PlayerNameNWContainer');
      if (child.paneltype === 'CitadelHudTopBarPlayer' || (valid(detail) && detail.GetParent() === child)) {
        add(child);
      }
    }
    for (const label of findClass(players, 'HeroName')) {
      const info = label.GetParent();
      const detail = valid(info) && info.GetParent();
      if (valid(detail) && detail.id === 'PlayerNameNWContainer') add(detail.GetParent());
    }
    return cards;
  }

  function describeTeam(team) {
    const cards = teamCards(team);
    return {
      cards,
      local:cards.filter(card => hasClass(card, 'LocalPlayer')),
      diagnostic:{
        playersContainer:!!valid(find(team, 'PlayersContainer')),
        relation:hasClass(team, 'enemy') ? 'enemy' : hasClass(team, 'friend') ? 'friend' : '',
        cards:cards.length,
        labels:cards.filter(card => findClass(find(card, 'PlayerNameNWContainer'), 'HeroName').length > 0).length,
        badges:cards.filter(card => !!valid(find(card, 'HeroBadge'))).length,
      },
    };
  }

  function create(context, heroes, live) {
    const names = Object.create(null);
    const artworks = Object.create(null);
    const heroKeys = new Map(heroes.map(hero => [hero.key, hero.name]));
    let lastComplete = null;
    let inventoryScope = null, lastSecond, matchEpoch = 0, activeMatch = false;
    let deathCount, localHero = null;
    const seenInventories = new Map();
    const known = new Set(live ? live.catalog.items.map(item => item.key) : []);
    const byArtwork = new Map(), byClass = new Map();
    const slotTypes = context.DeadlockCounterStockSlotTypes;
    const inventoryEvidence = {known, byArtwork, byClass, slotTypes, classesByType:new Map()};
    function index(map, tag, key) {
      if (!tag) return;
      map.set(tag, map.has(tag) && map.get(tag) !== key ? null : key);
    }
    if (live) {
      for (const [key, icons] of Object.entries(context.DeadlockCounterStockIcons || {})) {
        for (const url of icons) index(byArtwork, itemArtwork(url), key);
      }
      for (const [key, name] of Object.entries(context.DeadlockCounterStockClasses || {})) {
        if (!name || (slotTypes && !Object.hasOwn(slotTypes, key))) continue;
        const keys = byClass.get(name) || [];
        keys.push(key);
        byClass.set(name, keys);
      }
    }
    for (const hero of heroes) {
      for (const label of [hero.name, hero.nameRu]) {
        const normalized = normalize(label);
        if (normalized) names[normalized] = hero;
      }
      for (const asset of [hero.portrait, hero.minimap]) {
        const key = artworkKey(asset);
        if (key) artworks[key] = hero;
      }
    }

    function resolveName(label, shopHeader) {
      if (!valid(label)) return null;
      let text = String(label.text || '');
      if (text.charAt(0) === '#' && text.charAt(1) !== '|' && typeof $.Localize === 'function') {
        text = $.Localize(text, label);
      }
      if (shopHeader) text = text.replace(/(?:'|’)s Recommended Mods\s*$/i, '');
      return names[normalize(text)] || null;
    }

    function resolveCard(card) {
      const detail = find(card, 'PlayerNameNWContainer');
      const byName = resolveName(findClass(detail, 'HeroName')[0]);
      if (byName) return byName;
      const image = find(find(card, 'HeroBadge'), 'HeroImage');
      if (!valid(image) || image.visible === false) return null;
      const source = image.src || (typeof image.GetImageSource === 'function' && image.GetImageSource());
      return artworks[artworkKey(source)] || null;
    }

    function findTopBar() {
      let candidate = null;
      for (let ancestor = context, depth = 0; valid(ancestor) && depth < 16; ancestor = ancestor.GetParent(), depth += 1) {
        const topBar = find(ancestor, 'TopBar');
        if (!valid(topBar)) continue;
        if (valid(find(topBar, 'TeamsContainer'))) return topBar;
        candidate = topBar;
      }
      return candidate;
    }

    function clearMatch() {
      seenInventories.clear();
      lastComplete = null;
      inventoryScope = null;
      lastSecond = undefined;
      deathCount = undefined;
      localHero = null;
      activeMatch = false;
      matchEpoch += 1;
    }

    function inspectHud() {
      const topBar = findTopBar();
      const container = find(topBar, 'TeamsContainer');
      const slots = ['TeamFriendly', 'TeamEnemy'].map(id => find(container, id));
      const observedClasses = new Set();
      let hud = null;
      for (let panel = topBar || context, depth = 0; valid(panel) && depth < 16; panel = panel.GetParent(), depth += 1) {
        if (!hud && panel.paneltype === 'CitadelHud') hud = panel;
        for (const name of trackedClasses) {
          if (hasClass(panel, name)) observedClasses.add(name);
        }
      }
      for (const panel of [container, ...slots]) {
        for (const name of phaseClasses) {
          if (hasClass(panel, name)) observedClasses.add(name);
        }
      }
      const training = trainingClasses.some(name => observedClasses.has(name));
      const terminal = postGameClasses.some(name => observedClasses.has(name)) ||
        draftClasses.some(name => observedClasses.has(name)) || (!training && observedClasses.has('connectedToHideout'));
      const spectator = spectatorClasses.some(name => observedClasses.has(name));
      const matchSecond = elapsedSeconds(topBar);
      if (!hud && valid(topBar) && valid(topBar.GetParent())) hud = topBar.GetParent();
      return {hud, topBar, container, slots, observedClasses, training, terminal, spectator, matchSecond};
    }

    function updateMatch(view) {
      if (!live) return;
      if (view.terminal) {
        if (activeMatch) clearMatch();
        return;
      }
      // Replay can use a different clock. A missing or briefly rebuilt HUD
      // does not invalidate a confirmed match or roll back the KDA count.
      if (view.spectator) return;
      if (view.matchSecond != null && lastSecond != null && view.matchSecond < lastSecond - 4) clearMatch();
      if (valid(view.container) && view.container !== inventoryScope) {
        seenInventories.clear();
        inventoryScope = view.container;
        activeMatch = true;
      }
      if (view.matchSecond != null) lastSecond = Math.max(lastSecond ?? 0, view.matchSecond);
    }

    function updateLocalDeath(view, card, pregame) {
      if (!live || view.terminal || view.spectator || pregame) return false;
      const resolved = resolveCard(card);
      if (view.training && resolved && localHero && resolved.name !== localHero) {
        deathCount = undefined;
        matchEpoch += 1;
      }
      if (resolved) localHero = resolved.name;
      const count = deathsOnCard(card);
      if (count != null) deathCount = Math.max(deathCount ?? 0, count);
      if (!localHero && !valid(card)) return false;
      return view.observedClasses.has('dead') || hasClass(card, 'Dead');
    }

    function readDeaths() {
      let hud = null, localDead = false, training = false;
      try {
        const view = inspectHud();
        hud = view.hud;
        training = view.training;
        updateMatch(view);
        if (live && !view.terminal && !view.spectator) {
          const candidates = findClass(view.container, 'LocalPlayer')
            .filter(card => card.paneltype === 'CitadelHudTopBarPlayer');
          const pregame = stockClock(view.topBar) === 'countdown' ||
            pregameClasses.some(name => view.observedClasses.has(name));
          if (candidates.length <= 1) localDead = updateLocalDeath(view, candidates[0], pregame);
        }
      } catch (_) {
        // The HUD can be replaced between observing the native panels.
      }
      return {hud, matchEpoch, deathCount, localDead, localHero, matchSecond:lastSecond, training};
    }

    function read() {
      const diagnostic = {
        phase:'hud', evidence:'', classes:[], clock:'missing', topBar:false, teamsContainer:false, teams:[], localSlot:null,
      };
      let training = false;
      let minute;
      let ownHudItems;
      let ownHudInventory, ownHudMaxItems;
      let allyHeroes = [];
      let localDead = false;
      const freshInventory = new Set();
      if (live) diagnostic.inventory = {rows:0, nonempty:0, cached:0, errors:0, slots:0, placeholder:0,
        concealed:0, images:0, unmapped:0, ambiguous:0, matched:0};

      function snapshot(reason, ownHero = null, enemyHeroes = []) {
        const own = ownHero && ownHero.name;
        const enemies = enemyHeroes.map(hero => hero.name);
        const ready = reason === '';
        // Only emit catalog keys and static structural evidence, never raw label text or panel identifiers.
        if (ownHero) diagnostic.own = ownHero.key;
        if (enemyHeroes.length) diagnostic.enemies = enemyHeroes.map(hero => hero.key).sort();
        const key = own ? JSON.stringify([training, own, enemies.slice().sort()]) : '';
        if (!live) return {own, enemies, ready, training, key, reason, diagnostic};
        const slots = new Map();
        const enemyLoadouts = enemyHeroes.map(hero => {
          const occurrence = (slots.get(hero.key) || 0) + 1;
          slots.set(hero.key, occurrence);
          const cached = seenInventories.get(hero.key + ':' + occurrence);
          if (!cached) return null;
          const elapsed = lastSecond != null && cached.second != null ?
            lastSecond - cached.second : (Date.now() - cached.time) / 1000;
          const ageSeconds = Math.max(0, Math.floor(elapsed / 30) * 30);
          const fresh = freshInventory.has(hero.key + ':' + occurrence);
          if (!fresh) diagnostic.inventory.cached += 1;
          return {items:cached.items, inventory:fresh && cached.complete ? 'complete' : 'partial', ageSeconds};
        });
        const allies = allyHeroes.map(hero => {
          const slot = 'ally:' + hero.key;
          const cached = seenInventories.get(slot);
          if (!cached) return {hero:hero.name, items:[], inventory:'unknown', ageSeconds:0};
          const elapsed = lastSecond != null && cached.second != null ?
            lastSecond - cached.second : (Date.now() - cached.time) / 1000;
          return {hero:hero.name, items:cached.items, ageSeconds:Math.max(0, Math.floor(elapsed / 30) * 30),
            inventory:cached.complete && freshInventory.has(slot) ? 'complete' : 'partial'};
        });
        return {own, allies, enemies, ready, training, key, reason, diagnostic, minute, enemyLoadouts, ownHudItems,
          ownHudInventory, ownHudMaxItems, matchEpoch,
          deathCount, localDead, localHero, matchSecond:lastSecond};
      }

      try {
        const view = inspectHud();
        const {topBar, container, slots, observedClasses} = view;
        if (lastComplete && ((valid(container) && lastComplete.container !== container) ||
            (valid(topBar) && lastComplete.topBar !== topBar))) lastComplete = null;
        if (live) {
          updateMatch(view);
          if (view.matchSecond != null) minute = Math.min(90, Math.floor(view.matchSecond / 60));
        }
        diagnostic.topBar = !!valid(topBar);
        diagnostic.teamsContainer = !!valid(container);
        diagnostic.classes = trackedClasses.filter(name => observedClasses.has(name));
        training = view.training;

        if (view.spectator) {
          lastComplete = null;
          diagnostic.phase = 'spectator';
          return snapshot('spectator');
        }
        if (postGameClasses.some(name => observedClasses.has(name))) {
          lastComplete = null;
          diagnostic.phase = 'postgame';
          return snapshot('draft');
        }
        if (draftClasses.some(name => observedClasses.has(name)) ||
            (!training && observedClasses.has('connectedToHideout'))) {
          lastComplete = null;
          diagnostic.phase = 'draft';
          return snapshot('draft');
        }
        const teams = slots.map(describeTeam);
        const localCount = teams[0].local.length + teams[1].local.length;
        const ownSide = localCount === 1 ? teams.findIndex(team => team.local.length === 1) : -1;
        const localCard = ownSide >= 0 ? teams[ownSide].local[0] : null;
        const namedEnemy = teams.findIndex(team => team.diagnostic.relation === 'enemy');
        const relativeSides = namedEnemy >= 0 && teams[1 - namedEnemy].diagnostic.relation === 'friend';
        diagnostic.teams = teams.map(team => ({...team.diagnostic, localCards:team.local.length}));
        diagnostic.localSlot = ownSide >= 0 ? ownSide : null;
        diagnostic.clock = stockClock(topBar);

        const joinedTeam = observedClasses.has('joined_team');
        const camera = observedClasses.has('spec_mode');
        const countdown = diagnostic.clock === 'countdown' || observedClasses.has('GameStatePreGameWait');
        if (live && countdown) minute = 0;
        const pregame = countdown || observedClasses.has('GameStatePreGame');
        const watchingAsPlayer = observedClasses.has('viewing_as_player');
        const dead = observedClasses.has('dead') || hasClass(localCard, 'Dead');
        if (localCount <= 1) localDead = updateLocalDeath(view, localCard, pregame);
        const respawn = !training && !pregame && joinedTeam && localCount <= 1 &&
          (localCard || relativeSides || lastComplete) &&
          (dead || (camera && watchingAsPlayer && !observedClasses.has('alive') && (localCard || lastComplete)));
        if (live && respawn && minute == null && lastSecond != null) minute = Math.min(90, Math.floor(lastSecond / 60));

        if (camera && !respawn) {
          lastComplete = null;
          diagnostic.phase = 'spectator';
          return snapshot('spectator');
        }
        if (!training && pregame) {
          lastComplete = null;
          diagnostic.phase = countdown ? 'countdown' : 'draft';
          if (!countdown || !joinedTeam || !localCard || localCard.visible === false) return snapshot('draft');
        }
        if (observedClasses.has('WaitingForHudUpdate') || (!valid(container) && !training)) {
          if (respawn && lastComplete && (ownSide < 0 || ownSide === 1 - lastComplete.enemySide)) {
            diagnostic.phase = 'respawn';
            diagnostic.evidence = 'respawn-cache';
            allyHeroes = lastComplete.allyHeroes;
            return snapshot('', lastComplete.own, lastComplete.enemies);
          }
          lastComplete = null;
          return snapshot('hud');
        }

        // A player camera can follow an ally until the local player respawns.
        const playerHud = joinedTeam && (localCard || relativeSides) &&
          (observedClasses.has('alive') || watchingAsPlayer);
        if (!training && !countdown && !respawn && diagnostic.clock !== 'elapsed' && !playerHud) {
          lastComplete = null;
          diagnostic.phase = 'unconfirmed';
          return snapshot('draft');
        }
        diagnostic.phase = training ? 'training' : countdown ? 'countdown' : respawn ? 'respawn' : 'live';
        diagnostic.evidence = training ? 'training' : countdown ? 'countdown-hud' :
          respawn ? 'respawn-hud' : playerHud ? 'player-hud' : 'clock';

        if (!training && !respawn && (!localCard || localCard.visible === false) && !(joinedTeam && relativeSides)) {
          return snapshot('own');
        }
        const own = (localCard && resolveCard(localCard)) ||
          ((!camera && (training || relativeSides || ownSide >= 0)) &&
            resolveName(findClass(context, 'HeroFavoritesHeaderLabel')[0], true)) || null;
        // With a following camera, use the last proven local side when the LocalPlayer marker drops out.
        const enemySide = ownSide >= 0 ? 1 - ownSide : respawn && lastComplete ? lastComplete.enemySide : namedEnemy;
        if (enemySide < 0) {
          const emptyTraining = training && own && teams.every(team => !team.cards.length);
          return snapshot(emptyTraining ? '' : own ? 'roster' : 'own', own);
        }

        const enemies = [];
        if (live && !live.ownOnly) {
          for (const card of teams[1 - enemySide].cards) {
            if (card.visible === false || hasClass(card, 'LocalPlayer')) continue;
            const portrait = find(card, 'HeroImageArea');
            if (valid(portrait) && portrait.visible === false) continue;
            const hero = resolveCard(card);
            if (!hero || hero === (own || lastComplete?.own) || allyHeroes.includes(hero)) continue;
            allyHeroes.push(hero);
            try {
              const visible = inventoryItems(card, inventoryEvidence);
              if (visible && (visible.complete || visible.items.length)) {
                const slot = 'ally:' + hero.key;
                seenInventories.set(slot, {items:visible.items, complete:visible.complete, second:lastSecond, time:Date.now()});
                freshInventory.add(slot);
              }
            } catch (_) { diagnostic.inventory.errors += 1; }
            if (allyHeroes.length === 5) break;
          }
        }
        const seen = new Set();
        const occurrences = new Map();
        if (live && !respawn && localCard) {
          try {
            const ownInventory = inventoryItems(localCard, inventoryEvidence);
            if (ownInventory && (ownInventory.complete || ownInventory.items.length)) {
              ownHudItems = ownInventory.items;
              ownHudMaxItems = ownInventory.maxItems;
              ownHudInventory = ownInventory.complete ? 'known' : 'partial';
            }
          }
          catch (_) { diagnostic.inventory.errors += 1; }
        }
        for (const card of teams[enemySide].cards) {
          if (card.visible === false || hasClass(card, 'LocalPlayer')) continue;
          const portrait = find(card, 'HeroImageArea');
          if (valid(portrait) && portrait.visible === false) continue;
          const hero = resolveCard(card);
          if (!hero || (!training && seen.has(hero.name))) continue;
          enemies.push(hero);
          seen.add(hero.name);
          if (live && !live.ownOnly) {
            const occurrence = (occurrences.get(hero.key) || 0) + 1;
            occurrences.set(hero.key, occurrence);
            const slot = hero.key + ':' + occurrence;
            try {
              const visible = inventoryItems(card, inventoryEvidence, diagnostic.inventory);
              if (visible !== null) {
                diagnostic.inventory.rows += 1;
                if (visible.items.length) {
                  diagnostic.inventory.nonempty += 1;
                  seenInventories.set(slot, {items:visible.items, complete:visible.complete, second:lastSecond, time:Date.now()});
                  freshInventory.add(slot);
                } else if (visible.complete) seenInventories.delete(slot);
              }
            } catch (_) { diagnostic.inventory.errors += 1; }
          }
          if (enemies.length === 6) break;
        }

        if (respawn && lastComplete && (!own || enemies.length < 6) &&
            (!own || own === lastComplete.own) && enemySide === lastComplete.enemySide &&
            enemies.every(hero => lastComplete.enemies.includes(hero))) {
          diagnostic.evidence = 'respawn-cache';
          allyHeroes = lastComplete.allyHeroes;
          return snapshot('', lastComplete.own, lastComplete.enemies);
        }
        if (!own) return snapshot('own', null, enemies);
        if (!training && enemies.length < 6) return snapshot(enemies.length ? 'partial' : 'roster', own, enemies);
        if (!training) lastComplete = {topBar, container, own, allyHeroes, enemies, enemySide};
        return snapshot('', own, enemies);
      } catch (error) {
        // The engine can replace the HUD between calls during a level transition.
        diagnostic.phase = 'hud';
        return snapshot('hud');
      }
    }

    return {read, readDeaths, heroFromArtwork:asset => heroKeys.get(asset) ?? artworks[artworkKey(asset)]?.name};
  }

  $.GetContextPanel().DeadlockCounterRoster = {create};
}());
