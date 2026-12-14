  const engine = $.GetContextPanel().DeadlockCounterEngine;
  const actionNotes = {
    'escape-stopped':'Мешает цели разорвать дистанцию',
    'return-fire':'Возвращает часть урона атакующему', 'heal-ally':'Восстанавливает здоровье союзника',
    'control-resisted':'Предотвращает контроль',
    'parry-block':'Контрчары успевают закрыть попадание', 'threat-stopped':'Предмет успевает остановить угрозу',
    'healing-denied':'Предмет мешает цели восстановить здоровье', 'barrier-absorb':'Барьер принимает часть урона',
    'damage-reduced':'Предмет снижает урон попадания', 'cleanse':'Предмет снимает опасный эффект',
    'health-stolen':'Попадания временно крадут часть максимального здоровья цели',
    'decay-damage':'Разложение наносит урон от оставшегося здоровья цели',
    'buildup-applied':'Успеваешь заполнить шкалу эффекта',
    'bleed-damage':'После заполнения шкалы цель получает кровотечение',
    'outgoing-reduced':'После заполнения шкалы цель наносит меньше урона',
    'spirit-burn':'Spirit-урон успевает запустить ожог и снижение лечения',
    'fire-rate-slowed':'Цель успевает сделать меньше обычных выстрелов',
    'bullet-deflected':'Отражает часть пуль или их эффектов',
    'armor-pierced':'Попадание обходит сопротивление пулям',
    'spirit-power-reduced':'Снижает урон, зависящий от Spirit Power цели',
    'spirit-stolen':'Удар в ближнем бою крадёт Spirit Power и сопротивление',
    'heal':'Срабатывание восстанавливает здоровье',
    'escape-during-protection':'Защитное окно позволяет уйти', 'finish-during-protection':'Защитное окно позволяет добить цель',
  };
  let loaded, model;

  function inputFor(selection) {
    const evidence = selection.enemyLoadouts || [];
    return {
      minute: Number.isFinite(selection.minute) ? selection.minute : undefined,
      scenarioCount:12,
      own:{hero:selection.own, ...selection.ownLoadout},
      allies:selection.allies ?? [],
      enemies:selection.enemies.map((hero, index) => ({hero, slot:String(index + 1), ...evidence[index]})),
      deaths:selection.deaths,
    };
  }

  function presentMatchup(matchup, names, heroName) {
    const seconds = String(matchup.windowSeconds).replace('.', ',');
    const reason = ['После смертельного урона есть ' + seconds + ' с на отход.'];
    reason.push(matchup.escapeAbility ? 'Уйти помогает ' + matchup.escapeAbility + '.' :
      'Шанс уйти зависит от того, насколько близко укрытие.');
    if (matchup.pursuit) reason.push(heroName(matchup.pursuit.hero) + ' может догнать с ' + matchup.pursuit.ability + '.');
    if (matchup.lockdown) reason.push(heroName(matchup.lockdown.hero) + ' может сорвать отход с ' + matchup.lockdown.ability + '.');
    const pressure = new Set(matchup.pressureHeroes ?? (matchup.pressure ? [matchup.pressure.hero] : []));
    const hits = Array.from(new Set(names)).filter(name => pressure.has(name)).map(name => ({
      name, interactions:[{tip:'Защитное окно может помочь пережить фокус'}],
    }));
    return {hits, buyer:{reason:reason.join(' ')}};
  }

  function present(row, entry, names, result, heroName) {
    // Five raw utility points correspond to the middle of the visible index.
    // Use fixed anchors so filtering the shortlist cannot change its scores.
    const liveScore = Math.round(105 * row.scoreExact / (row.scoreExact + 5));
    const purchase = {...entry, score:row.score, liveScore,
      netCost:row.netCost, walletCost:row.walletCost, replacement:row.replacement, upgradeFrom:row.upgradeFrom};
    const observed = row.buyer.matchup;
    const matchupNote = observed && observed.lift >= 1.15 && observed.buys >= 15 ?
      ' Против ' + heroName(observed.enemy) + ' покупали чаще · ' + observed.buys + ' из ' + observed.games + ' игр.' : '';
    const cover = row.allyCoverage;
    const covered = cover?.count && cover.factor <= 0.85 ?
      ' У союзников уже есть ' + (cover.kind === 'antiheal' ? 'антихил' : 'прерывание') + ' · ' + cover.count + '.' : '';
    const factor = row.prediction?.factor;
    const adjustment = Number.isFinite(factor) && (factor <= 0.85 || factor >= 1.15) ?
      ' Модель покупок ' + (factor > 1 ? '+' : '') + Math.round(100 * (factor - 1)) + '% к оценке.' : '';
    const timing = row.history?.timing;
    const windowNote = timing >= 1.25 ? ' Часто покупают на этой стадии.' :
      timing <= .7 ? ' На этой стадии покупают редко.' : '';
    const sequenceNote = row.history?.sequence >= 1.15 ? ' Часто берут после последней покупки.' : '';
    const fit = row.buyer.reason + windowNote + sequenceNote + covered + adjustment + matchupNote + ' ';
    if (row.matchup) {
      const details = presentMatchup(row.matchup, names, heroName);
      details.buyer.reason = fit + details.buyer.reason;
      return {...purchase, ...details};
    }
    const sources = new Set(row.helpedHeroes);
    const relevant = names.filter(name => sources.has(name));
    const hits = Array.from(new Set(relevant)).map(name => {
      const actions = row.actions.filter(action => action.hero === name && actionNotes[action.type]);
      const known = actions.slice(0, 2).map(action => ({tip:actionNotes[action.type] + (action.ability ? ' · ' + action.ability : '')}));
      return {name, interactions:known.length ? known : [{tip:'Улучшает исход одного из модельных боёв с этим героем'}]};
    });
    const amount = result.threats.filter(enemy => enemy.items.length > 0).length;
    const why = amount ? 'По видимой части закупа ' + amount + '/' + result.threats.length + ' соперников и профилям героев.' :
      'По профилям героев. Закуп соперников пока не виден.';
    const deathCount = result.deathHistory.count;
    const history = deathCount ? ' Учтён урон перед смертью · эпизодов ' + deathCount + '.' : '';
    const buildup = Number.isFinite(row.buildup?.seconds) ? ' Накопление успевает в ' + Math.round(row.buildup.activationShare * 100) +
      '% модельных боёв, в среднем за ' + String(row.buildup.seconds).replace('.', ',') + ' с после первого попадания.' : '';
    return {...purchase, hits, buyer:{reason:fit + why + history + buildup}};
  }

  function format(data, selection, result) {
    const entries = new Map(data.items.map(item => [item.key, item]));
    const heroNames = new Map(data.heroes.map(hero => [hero.name, hero.nameRu || hero.name]));
    const heroName = name => heroNames.get(name) ?? name;
    const convert = (rows, names) => rows.filter(row => entries.has(row.key))
      .map(row => present(row, entries.get(row.key), names, result, heroName));
    const phase = {team:{}, sections:{}, byHero:{}, bySlot:{}};
    for (const budget of engine.budgets) {
      const ranked = result.byBudget[budget].team;
      phase.team[budget] = convert(ranked.slice(0, 10), selection.enemies);
      const sections = engine.teamSections(ranked.filter(row => entries.has(row.key)));
      phase.sections[budget] = Object.fromEntries(Object.entries(sections)
        .map(([category, rows]) => [category, convert(rows, selection.enemies)]));
      phase.byHero[budget] = Object.create(null);
      phase.bySlot[budget] = result.byHero.map(hero => {
        const list = convert(hero.byBudget[budget], [hero.hero]);
        phase.byHero[budget][hero.hero] = list;
        return list;
      });
    }
    return {autoBudget:result.autoBudget, own:result.own.hero, enemies:selection.enemies, phases:{any:phase},
      ...(result.telemetry ? {telemetry:result.telemetry} : {}),
      diagnostic:{scenarioCount:result.scenarioCount, rated:result.team.length,
        deathHistory:result.deathHistory,
        damageMix:result.threatSummary.distribution,
        partialInventories:result.threats.filter(enemy => enemy.items.length).length}};
  }

  engine.beginLive = function* (data, selection) {
    if (data.live?.schema !== 2) throw new Error('Incompatible fight model data');
    if (loaded !== data.live) {
      model = modelModule.createCounterModel({...data.live, purchases:data.purchases});
      loaded = data.live;
      yield;
    }
    const result = yield* model.analyzeIncrementally(inputFor(selection), {
      telemetry:selection.recordTelemetry === true, teamLimit:Infinity,
    });
    return format(data, selection, result);
  };
