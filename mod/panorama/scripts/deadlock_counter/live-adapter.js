  const engine = $.GetContextPanel().DeadlockCounterEngine;
  const actionNotes = {
    'parry-block':'Контрчары успевают закрыть попадание', 'threat-stopped':'Предмет успевает остановить угрозу',
    'healing-denied':'Предмет мешает цели восстановить здоровье', 'barrier-absorb':'Барьер принимает часть урона',
    'damage-reduced':'Предмет снижает урон попадания', 'cleanse':'Предмет снимает опасный эффект',
    'health-stolen':'Попадания временно крадут часть максимального здоровья цели',
    'decay-damage':'Разложение наносит урон от оставшегося здоровья цели',
    'buildup-applied':'Успеваешь заполнить шкалу эффекта',
    'bleed-damage':'После заполнения шкалы цель получает кровотечение',
    'outgoing-reduced':'После заполнения шкалы цель наносит меньше урона',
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
    if (row.matchup) return {...entry, score:row.score, liveScore:row.score, ...presentMatchup(row.matchup, names, heroName)};
    const sources = new Set(row.scenarioImpacts.filter(event => event.points > 0).flatMap(event => event.sources));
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
    const buildup = row.buildup ? ' Накопление успевает в ' + Math.round(row.buildup.activationShare * 100) +
      '% модельных боёв, в среднем за ' + String(row.buildup.seconds).replace('.', ',') + ' с после первого попадания.' : '';
    return {...entry, score:row.score, liveScore:row.score, hits, buyer:{reason:why + history + buildup}};
  }

  function format(data, selection, result) {
    const entries = new Map(data.items.map(item => [item.key, item]));
    const heroNames = new Map(data.heroes.map(hero => [hero.name, hero.nameRu || hero.name]));
    const heroName = name => heroNames.get(name) ?? name;
    const convert = (rows, names) => rows.filter(row => entries.has(row.key))
      .map(row => present(row, entries.get(row.key), names, result, heroName));
    const phase = {team:{}, sections:{}, byHero:{}, bySlot:{}};
    for (const budget of engine.budgets) {
      const shortlist = convert(result.byBudget[budget].team, selection.enemies);
      phase.team[budget] = shortlist;
      phase.sections[budget] = {best:shortlist.slice(0, 2), next:shortlist.slice(2, 6), specialist:shortlist.slice(6, 10)};
      phase.byHero[budget] = Object.create(null);
      phase.bySlot[budget] = result.byHero.map(hero => {
        const list = convert(hero.byBudget[budget], [hero.hero]);
        phase.byHero[budget][hero.hero] = list;
        return list;
      });
    }
    return {own:result.own.hero, enemies:selection.enemies, phases:{any:phase},
      diagnostic:{scenarioCount:result.scenarioCount, rated:result.team.length,
        deathHistory:result.deathHistory,
        partialInventories:result.threats.filter(enemy => enemy.items.length).length}};
  }

  engine.beginLive = function* (data, selection) {
    if (data.live?.schema !== 1) throw new Error('Incompatible fight model data');
    if (loaded !== data.live) {
      model = modelModule.createCounterModel(data.live);
      loaded = data.live;
      yield;
    }
    const result = yield* model.analyzeIncrementally(inputFor(selection));
    return format(data, selection, result);
  };
