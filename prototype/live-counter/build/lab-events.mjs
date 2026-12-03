const manualDrafts = new WeakMap();
const opened = new WeakMap();
const maxEpisodes = 256;
const maxEvents = 2048;

const eventKinds = [['attack','Входящая атака'],['output','Ответный урон'],['heal','Лечение']];
const damageChannels = [['bullet','Пули'],['spirit','Спиритизм'],['melee','Ближний бой']];
const deliveries = [['','Не задано'],['gun','Стрельба'],['ability','Способность'],['spirit','Спиритическое попадание'],['melee','Ближний бой']];
const controlTypes = [['','Без типа'],['stun','Оглушение'],['root','Обездвиживание'],['immobilize','Фиксация'],
  ['chain','Цепь'],['silence','Немота'],['disarm','Разоружение'],['mobility-lock','Запрет перемещения способностью'],
  ['sleep','Сон'],['fear','Страх'],['suppression','Подавление'],['item-lock','Запрет предметов'],['unknown','Неизвестный контроль']];
const abilityFlags = [['burst','Взрывной удар'],['parryable','Можно парировать'],['channeling','Поддерживаемая способность'],
  ['airborne','Противник в воздухе'],['enemyHasMobility','У противника есть рывок'],
  ['mobilityDependent','Попадание зависит от рывка'],['controlImmune','Противник защищён от контроля'],
  ['dispelBuffs','Снимает защитное усиление'],['requiresTargetable','Нужна доступная цель']];
const gunFlags = [['abilityCast','Отдельное применение способности'],['abilityDamage','Урон способности'],
  ['requiresWeapon','Требует оружия'],['weaponProc','Срабатывание оружейного эффекта'],['aggregateGun','Серия пуль одной строкой'],
  ['headshot','Попадание в голову'],['disarmImmune','Не прерывается разоружением']];

const slotOf = (enemy, index) => String(enemy.slot ?? index + 1);
const withoutPrefix = source => typeof source === 'string' ? source.replace(/^enemy:/, '') : source;
const isEnemy = source => source && source !== 'self' && source !== 'own' && source !== 'ally';

function assign(object, key, value) {
  if (value === undefined) delete object[key];
  else object[key] = value;
}

function newEpisode(episodes) {
  const ids = new Set(episodes.map((episode, index) => String(episode.id ?? index + 1)));
  let number = 1;
  while (ids.has(`episode-${number}`)) number += 1;
  return {id:`episode-${number}`, duration:10, events:[]};
}

export function mountBattleEditor(container, draft, {heroName = name => name, changed = () => {}} = {}) {
  const doc = container.ownerDocument;
  const slots = (draft.enemies ?? []).map((enemy, index) => {
    const slot = slotOf(enemy, index);
    return [slot, `${heroName(enemy.hero)} · ${slot}`];
  });
  const firstSlot = slots[0]?.[0];
  const sources = [['own',`Я${draft.own?.hero ? ' · ' + heroName(draft.own.hero) : ''}`],['ally','Союзник'],...slots];
  const friendly = [['self','Я'],['ally','Союзник']];
  const targetSlots = [['','По умолчанию'],...slots];

  function node(tag, text, className) {
    const element = doc.createElement(tag);
    if (text != null) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function group(className, ...children) {
    const element = node('div', null, className);
    element.append(...children);
    return element;
  }

  function button(label, run, disabled = false) {
    const control = node('button', label, 'button secondary');
    control.type = 'button';
    control.disabled = disabled;
    control.addEventListener('click', run);
    return control;
  }

  function label(name, control) {
    const element = node('label', null, 'field');
    element.append(node('span', name), control);
    return element;
  }

  function input(object, key, name, {type = 'number', min = 0, max, step = 'any', placeholder = '', fallback, notify = changed} = {}) {
    const control = node('input');
    control.name = key;
    control.type = type;
    if (type === 'number') {
      control.min = String(min);
      if (max !== undefined) control.max = String(max);
      control.step = String(step);
    }
    control.placeholder = placeholder;
    control.value = object[key] ?? fallback ?? '';
    control.addEventListener('input', () => {
      const value = control.value.trim();
      if (control.validity?.badInput) return;
      assign(object, key, value === '' ? undefined : type === 'number' ? Number(value) : value);
      notify();
    });
    return label(name, control);
  }

  function select(key, name, value, options, apply, unknown = 'Текущее значение') {
    const control = node('select');
    control.name = key;
    const rows = options.some(([id]) => id === value) ? options : [...options,[value,`${unknown} · ${value}`]];
    control.append(...rows.map(([id,text]) => {
      const option = node('option', text);
      option.value = id;
      return option;
    }));
    control.value = value;
    control.addEventListener('change', () => apply(control.value));
    return label(name, control);
  }

  function choice(object, key, name, options, {fallback = '', slot = false, notify = changed} = {}) {
    const value = String((slot ? withoutPrefix(object[key]) : object[key]) ?? fallback);
    return select(key, name, value, options, next => {
      assign(object, key, next === '' ? undefined : next);
      notify();
    }, slot ? 'Недоступный слот' : undefined);
  }

  function flag(object, key, name) {
    const control = node('input');
    control.type = 'checkbox';
    control.name = key;
    control.checked = object[key] === true;
    control.addEventListener('change', () => {
      assign(object, key, control.checked ? true : undefined);
      changed();
    });
    return label(name, control);
  }

  function toggleValue(object, key, name, choices = ['По умолчанию','Да','Нет']) {
    const value = object[key] == null ? '' : String(object[key]);
    return select(key, name, value, [['',choices[0]],['true',choices[1]],['false',choices[2]]], next => {
      assign(object, key, next === '' ? undefined : next === 'true');
      changed();
    });
  }

  function details(text, record, defaultOpen, renderContent) {
    const element = node('details', null, 'builder-block');
    const summary = node('summary', text);
    element.append(summary);
    let built = false;
    const populate = () => {
      if (element.open && !built) {
        element.append(renderContent(summary));
        built = true;
      }
    };
    element.open = opened.get(record) ?? defaultOpen;
    element.addEventListener('toggle', () => {
      if (record) opened.set(record, element.open);
      populate();
    });
    populate();
    return element;
  }

  function setEventKind(event, kind) {
    const amount = event.kind === 'heal' ? event.amount ?? event.damage ?? 0 : event.damage ?? event.amount ?? 0;
    const previousSource = withoutPrefix(event.source);
    const previousTarget = withoutPrefix(event.targetSource);
    event.kind = kind;
    if (kind === 'output') {
      event.source = 'own';
      event.target = 'enemy';
      assign(event, 'targetSource', previousTarget ?? (isEnemy(previousSource) ? previousSource : firstSlot));
    } else if (kind === 'attack') {
      event.source = isEnemy(previousSource) ? previousSource : previousTarget ?? firstSlot ?? 'own';
      event.target = event.target === 'ally' ? 'ally' : 'self';
      delete event.targetSource;
    } else {
      event.source ??= 'own';
      event.target = isEnemy(previousSource) ? 'enemy' : 'self';
      assign(event, 'targetSource', isEnemy(previousSource) ? previousSource : undefined);
    }
    if (kind === 'heal') {
      event.amount = amount;
      delete event.damage;
    } else {
      event.channel ??= 'spirit';
      event.damage = amount;
      delete event.amount;
    }
  }

  function advanced(event) {
    const text = (key, name) => input(event, key, name, {type:'text'});
    const numeric = (key, name, max) => input(event, key, name, {max});
    const attack = event.kind === 'attack';
    const dependency = details('Связи и периодические эффекты', null, false, () => {
      const timing = group('builder-grid', numeric('appliedAt','Когда эффект наложен, с'),
        flag(event, 'persistsAfterCaster','Эффект продолжает действовать сам'));
      if (!attack) return timing;
      const effects = group('builder-grid', text('effectId','Ключ эффекта'),
        toggleValue(event, 'application', 'Этап эффекта', ['По умолчанию','Наложение','Продолжение / тик']),
        numeric('debuffDuration','Длительность эффекта, с'), flag(event,'existingDebuff','Эффект уже наложен'),
        flag(event,'cleanseable','Эффект можно снять'),flag(event,'ultimate','Эффект ультимейта'));
      const hits = group('builder-grid', text('impactId','Ключ попадания'), text('requiresImpactId','Требует попадания с ключом'),
        text('sequenceId','Ключ серии'), numeric('sequenceStart','Начало серии, с'), numeric('castTime','Время применения, с'));
      return group('builder-block', timing, effects, hits,
        node('small', 'Для нескольких тиков укажи одинаковый ключ эффекта и время первого наложения.', 'muted'));
    });
    if (event.kind === 'heal') return dependency;

    const reaction = details(attack ? 'Сигнал, реакция и дистанция' : 'Дистанция и бросок', null, false, () => group('builder-grid',
      numeric('distance','Расстояние, м'), numeric('roll','Бросок, 0–1',1), ...(attack ? [numeric('cueLead','Фактический сигнал до удара, с'),
      numeric('cueExpectedLead','Ожидаемое время до удара, с'), numeric('cueReliability','Заметность сигнала, 0–1',1),
      numeric('cueRoll','Бросок обнаружения, 0–1',1), numeric('allyRoll','Бросок союзной реакции, 0–1',1)] : [])));
    const control = attack && details('Контроль и свойства удара', null, false, () => group('builder-grid',
      choice(event, 'controlType', 'Тип контроля', controlTypes), numeric('control','Время контроля, с'),
      ...abilityFlags.map(([key,name]) => flag(event, key, name)), toggleValue(event,'spellbreakerEligible','Срабатывание Разрушителя чар')));
    const resolution = details('Расчёт урона и оружейные эффекты', null, false, () => group('builder-grid',
      ...(attack ? [choice(event, 'applicationDelivery', 'Способ наложения', deliveries),
      numeric('spiritPowerScaling','Коэффициент Spirit Power противника'),
      numeric('baseDamage','Базовый урон при условии'), numeric('conditionalBonus','Добавочный урон по низкому HP'),
      numeric('lowHealthThreshold','Порог доли здоровья, 0–1',1), numeric('armorPierceChance','Шанс пробития, 0–1',1),
      numeric('deflectRoll','Бросок отражения, 0–1',1)] : [numeric('spiritScaling','Коэффициент своего Spirit Power'),
        numeric('procRoll','Бросок срабатывания, 0–1',1)]),
      toggleValue(event,'bulletContact','Засчитывать попадание пули'), ...gunFlags.map(([key,name]) => flag(event,key,name))));
    return group('builder-block', ...[reaction, control, dependency, resolution].filter(Boolean));
  }

  function eventTitle(event, index) {
    const kind = eventKinds.find(([value]) => value === event.kind)?.[1] ?? 'Событие';
    return `${index + 1}. ${event.time ?? 0} с · ${event.ability || kind}`;
  }

  function editEvent(episode, event, index) {
    return details(eventTitle(event,index), event, index === 0, summary => {
      const refresh = () => { summary.textContent = eventTitle(event,index); changed(); };
      const kind = select('kind','Тип события', event.kind ?? 'attack', eventKinds, selected => {
        setEventKind(event, selected);
        update();
      });
      const target = event.kind !== 'output' && select('target','Получатель', event.target ?? 'self',
        event.kind === 'heal' ? [...friendly,['enemy','Противник']] : friendly, value => {
          event.target = value;
          if (value !== 'enemy') delete event.targetSource;
          update();
        });
      const destination = (event.kind === 'output' || event.target === 'enemy') &&
        choice(event,'targetSource','Слот получателя',targetSlots,{slot:true});
      const origin = event.kind === 'output' ? sources.slice(0,1) : sources;
      const heal = event.kind === 'heal';
      const alias = heal ? 'damage' : 'amount';
      const damage = input(event, heal ? 'amount' : 'damage', heal ? 'Лечение, HP' : 'Урон, HP', {
        fallback:event[alias], notify:() => { delete event[alias]; changed(); },
      });
      const packet = event.kind === 'heal' ? [] : [choice(event,'channel','Тип урона',damageChannels,{fallback:'spirit'}),
        choice(event,'delivery','Способ попадания',deliveries)];
      const actions = group('builder-actions', button('Копировать событие', () => {
        const copy = structuredClone(event);
        episode.events.splice(index + 1, 0, copy);
        opened.set(copy, true);
        update();
      }, episode.events.length >= maxEvents), button('Удалить событие', () => {
        episode.events.splice(index,1);
        update();
      }));
      return group('builder-block', group('builder-grid', kind, input(event,'time','Время, с',{fallback:0,notify:refresh}),
        choice(event,'source','Источник',origin,{slot:true,fallback:event.kind === 'output' ? 'own' : firstSlot ?? 'own'}), ...[target,destination].filter(Boolean),
        ...packet, damage, input(event,'ability','Способность',{type:'text',notify:refresh})), advanced(event), actions);
    });
  }

  function editEpisode(episode, index) {
    return details(`Эпизод ${index + 1} · ${episode.id ?? index + 1}`, episode, index === 0, summary => {
      const refresh = () => { summary.textContent = `Эпизод ${index + 1} · ${episode.id ?? index + 1}`; changed(); };
      const addEvent = button('Добавить событие', () => {
        const event = {kind:'attack', time:episode.events.at(-1)?.time ?? 1, source:firstSlot ?? 'own',
          target:'self', channel:'spirit', delivery:'ability', damage:100};
        episode.events.push(event);
        opened.set(event, true);
        update();
      }, episode.events.length >= maxEvents);
      return group('builder-block', group('builder-grid',
        input(episode,'id','Ключ эпизода',{type:'text',notify:refresh}),
        input(episode,'duration','Длительность, с',{min:.1,max:600,placeholder:'До последнего события'}),
        input(episode,'weight','Относительный вес',{min:Number.EPSILON,max:1e6,placeholder:'1'}),
        input(episode,'probability','Вероятность, 0–1',{max:1,placeholder:'По весу'}),
        input(episode,'importance','Важность, 0–1',{max:1,placeholder:'По умолчанию'}),
        input(episode,'retreatAt','Начало попытки отхода, с',{max:600})),
        details('Здоровье союзника и его реакция', null, false, () => group('builder-grid',
          input(episode,'allyMaxHealth','Максимум HP союзника',{min:1,max:20000}),
          input(episode,'allyHealth','Текущее HP союзника',{max:20000}),input(episode,'allyRoll','Бросок реакции, 0–1',{max:1}))),
        group('builder-row', ...episode.events.map((event, eventIndex) => editEvent(episode,event,eventIndex))),
        group('builder-actions', addEvent, button('Удалить эпизод', () => {
          draft.scenarios.splice(index,1);
          if (!draft.scenarios.length) {
            delete draft.scenarios;
            manualDrafts.delete(draft);
          }
          update();
        })));
    });
  }

  function render() {
    const manual = Array.isArray(draft.scenarios);
    const mode = select('battleMode','Бои для расчёта',manual ? 'manual' : 'synthetic',
      [['synthetic','Сгенерировать автоматически'],['manual','Задать вручную']], selected => {
        if (selected === 'manual') draft.scenarios = manualDrafts.get(draft) ?? [newEpisode([])];
        else {
          manualDrafts.set(draft, draft.scenarios);
          delete draft.scenarios;
        }
        update();
      });
    if (!manual) {
      const automatic = group('builder-grid', mode,
        input(draft,'scenarioCount','Количество боёв',{min:4,max:120,step:1,placeholder:'32'}),
        input(draft,'seed','Вариант генерации',{max:4294967295,step:1,placeholder:'6864'}));
      container.replaceChildren(automatic);
      return;
    }
    const add = button('Добавить эпизод', () => {
      const episode = newEpisode(draft.scenarios);
      draft.scenarios.push(episode);
      opened.set(episode, true);
      update();
    }, draft.scenarios.length >= maxEpisodes);
    const guidance = node('small', 'Вероятности в сумме до 1. Свободная доля распределяется по весам эпизодов без явной вероятности.', 'muted');
    container.replaceChildren(group('builder-grid', mode), guidance,
      ...draft.scenarios.map(editEpisode), group('builder-actions', add));
  }

  function update() {
    render();
    changed();
  }

  render();
}
