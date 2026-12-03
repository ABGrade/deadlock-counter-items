const styles = {
  gun:'Оружие', spirit:'Спиритизм', melee:'Ближний бой',
  'gun-spirit':'Оружие и спиритизм', 'gun-melee':'Оружие и ближний бой', 'spirit-melee':'Спиритизм и ближний бой',
};
const roles = {
  farm:'Фарм', frontline:'Передовая', support:'Поддержка', carry:'Керри',
  pick:'Охота на одиночные цели', initiate:'Инициация', zone:'Контроль зоны',
};
const inventoryStates = {unknown:'Не виден', partial:'Известна часть', complete:'Известен полностью'};
const channels = {bullet:'Пули', spirit:'Спиритизм', melee:'Ближний бой', weapon:'Оружие без уточнения'};
const responseTypes = {interrupt:'Прервать способность', antiheal:'Снизить лечение'};
const numberField = (label, key, min = 0, max, step = 'any') => ({label,key,type:'number',min,max,step});
const percentField = (label, key, min = 0, max = 100) => ({
  ...numberField(label + ', %',key,min,max), scale:100,
});
const choiceField = (label, key, options) => ({label,key,options});
const toggleField = (label, key) => ({label,key,type:'checkbox'});
const textField = (label, key) => ({label,key,type:'text'});
const get = (object, path) => path.reduce((value, key) => value?.[key], object);

function set(object, path, value) {
  const keys = path.slice(0, -1);
  for (const [index, key] of keys.entries()) {
    object[key] ??= typeof path[index + 1] === 'number' ? [] : {};
    object = object[key];
  }
  const key = path.at(-1);
  if (value === undefined) delete object[key];
  else object[key] = value;
}

function healthFields(enemy) {
  return [
    numberField('Текущее здоровье', 'health', enemy ? 0 : 1, enemy ? 20000 : undefined),
    numberField('Максимальное здоровье', 'maxHealth', 1, enemy ? 20000 : undefined),
    ...Object.entries(channels).slice(0, 3).map(([key,label]) =>
      percentField('Сопротивление · ' + label, ['resistances',key], -95, 95)),
  ];
}

function damageFields(includeWeapon) {
  return Object.entries(channels).slice(0, includeWeapon ? 4 : 3).map(([key,label]) =>
    numberField('Урон · ' + label, ['damage',key], 0, 100000));
}

export function mountContextEditor(container, draft, {
  heroName = value => value, itemName = value => value, items = {}, changed = () => {},
} = {}) {
  const document = container.ownerDocument;
  const make = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const choice = (entries, value, placeholder = 'По умолчанию') => {
    const select = make('select');
    const options = Object.entries(entries);
    select.append(make('option', placeholder));
    select.children[0].value = '';
    if (value != null && !Object.hasOwn(entries, value)) options.push([value, value]);
    for (const [key,label] of options) {
      const option = make('option', label);
      option.value = key;
      select.append(option);
    }
    select.value = String(value ?? '');
    return select;
  };
  const button = (label, handler, disabled = false) => {
    const control = make('button', label, 'button secondary');
    control.type = 'button';
    control.disabled = disabled;
    control.addEventListener('click', handler);
    return control;
  };
  const bound = (parent, spec) => {
    const path = [...parent, ...[].concat(spec.key)];
    const value = get(draft, path);
    const label = make('label', spec.label, 'field');
    const input = spec.options ? choice(spec.options, value) : make('input');
    if (!spec.options) {
      input.type = spec.type;
      if (spec.type === 'checkbox') input.checked = value === true;
      else if (spec.type === 'number') {
        input.min = String(spec.min);
        if (spec.max !== undefined) input.max = String(spec.max);
        input.step = String(spec.step);
        input.value = value == null ? '' : String(Number((value * (spec.scale ?? 1)).toPrecision(12)));
      } else input.value = String(value ?? '');
    }
    input.dataset.field = path.join('.');
    input.addEventListener('input', () => {
      const next = spec.type === 'checkbox' ? input.checked :
        input.value === '' ? undefined :
          spec.type === 'number' ? Number(input.value) / (spec.scale ?? 1) : input.value;
      set(draft, path, next);
      changed();
    });
    label.append(input);
    return label;
  };
  const form = (path, fields) => {
    const grid = make('div', null, 'builder-grid');
    grid.append(...fields.map(spec => bound(path, spec)));
    return grid;
  };
  const actions = (...buttons) => {
    const row = make('div', null, 'builder-actions');
    row.append(...buttons);
    return row;
  };
  const list = (path, row, addLabel, create, limit, canAdd = true) => {
    const wrapper = make('div', null, 'builder-list');
    const values = get(draft, path) ?? [];
    for (const [index,value] of values.entries()) {
      const box = make('div', null, 'builder-row');
      box.append(row([...path,index], value, index));
      box.append(actions(button('Удалить', () => {
        set(draft, path, values.filter((_, position) => position !== index));
        redraw();
      })));
      wrapper.append(box);
    }
    wrapper.append(actions(button(addLabel, () => {
      set(draft, path, [...values, create(values)]);
      redraw();
    }, !canAdd || values.length >= limit)));
    return wrapper;
  };
  const itemOptions = Object.fromEntries(Object.entries(items)
    .map(([key,item]) => [key, item.nameRu || item.name || itemName(key)])
    .sort(([,a],[,b]) => a.localeCompare(b, 'ru')));
  const picker = (options, label, onAdd) => {
    const chosen = choice(options, '', label);
    chosen.setAttribute('aria-label', label);
    return actions(chosen, button('Добавить', () => {
      if (chosen.value) onAdd(chosen.value);
    }));
  };
  const ownFields = () => {
    const group = make('div');
    const replacements = Object.fromEntries((draft.own.items ?? []).map(key => [key,itemName(key)]));
    group.append(form(['own'], [
      ...healthFields(false),
      numberField('Здоровье без бонусов предметов', 'baseHealth', 1),
      choiceField('Стиль боя', 'style', styles),
      choiceField('Дистанция боя', 'distance', {close:'Близкая', mid:'Средняя', long:'Дальняя'}),
      textField('Линия', 'lane'),
      numberField('Буны', 'boons', 0, 60, 1),
      percentField('Доля попаданий в голову', 'headshotRate'),
      numberField('Множитель лечения', 'healingMultiplier', 0, 5),
      numberField('Медиана реакции, с', ['reaction','median'], .04, 2),
      numberField('Разброс реакции, с', ['reaction','sigma'], .005, 1),
      percentField('Предугадывание', ['reaction','anticipation'], 0, 75),
      numberField('Окно парирования, с', 'parryWindow', .05, 5),
      numberField('Откат парирования, с', 'parryCooldown', .1, 120),
      numberField('Регенерация здоровья в секунду', 'regen', 0, 1000),
      percentField('Сокращение отката предметов', 'itemCooldownReduction', 0, 90),
      numberField('Свободные слоты', 'freeSlots', 0, 30, 1),
      numberField('Резерв душ', 'reserve', 0, undefined, 1),
      numberField('Выручка от продажи', 'sellCredit', 0, undefined, 1),
      choiceField('Заменить предмет из закупа', 'replace', replacements),
    ]));
    const cooldowns = draft.own.cooldowns ?? {};
    const cooldownGroup = make('div', null, 'builder-row');
    cooldownGroup.append(make('h4','Остаток отката предметов'));
    for (const key of Object.keys(cooldowns)) {
      cooldownGroup.append(form(['own','cooldowns'], [numberField(itemName(key) + ', с', key, 0, 600)]));
    }
    cooldownGroup.append(picker(itemOptions, 'Добавить откат предмета', key => {
      if (!Object.hasOwn(cooldowns, key)) {
        set(draft, ['own','cooldowns',key], 0);
        redraw();
      }
    }));
    group.append(cooldownGroup);
    group.append(make('h4','Пути отхода'), list(['own','escapeRoutes'], path => form(path, [
      choiceField('Способ отхода', 'kind', {movement:'Перемещение', ability:'Способность'}),
      textField('Название', 'name'),
      numberField('Отметка готовности, с', 'readyAt', 0, 600),
      numberField('Подготовка, с', 'castTime', 0, 600),
      numberField('Время движения, с', 'travelTime', 0, 600),
      numberField('Доступен до, с', 'availableUntil', 0, 600),
      percentField('Вероятность успешного отхода', 'success'),
      toggleField('Невозможно выбрать целью во время движения', 'untargetableInTravel'),
    ]), 'Добавить путь отхода', () => ({kind:'movement'}), 8));
    return group;
  };
  const enemyFields = () => {
    const group = make('div', null, 'builder-list');
    for (const [index,enemy] of draft.enemies.entries()) {
      const row = make('div', null, 'builder-row');
      row.append(make('h4', heroName(enemy.hero) + ' · слот ' + (enemy.slot ?? index + 1)));
      const states = {...inventoryStates};
      if (enemy.items?.length) delete states.unknown;
      row.append(form(['enemies',index], [
        ...healthFields(true),
        choiceField('Роль соперника', 'role', roles),
        choiceField('Стиль боя', 'style', styles),
        choiceField('Видимость закупа', 'inventory', states),
        numberField('Возраст данных закупа, с', 'ageSeconds'),
        numberField('Души соперника', 'souls', 0, undefined, 1),
        numberField('Дистанция, м', 'distance', 0, 500),
        numberField('Множитель внимания к вам', 'focus', .25, 2),
        textField('Линия', 'lane'),
      ]));
      group.append(row);
    }
    return group;
  };
  const sourceOptions = () => Object.fromEntries(draft.enemies.map((enemy, index) => {
    const slot = String(enemy.slot ?? index + 1);
    return [slot, heroName(enemy.hero) + ' · слот ' + slot];
  }));
  const evidenceFields = () => {
    const group = make('div');
    const slots = sourceOptions();
    const first = Object.keys(slots)[0];
    const source = choiceField('Источник', 'slot', slots);
    group.append(make('h4', 'Наблюдавшийся урон'), list(['observations'], path => form(path, [
      source, textField('Идентификатор эпизода', 'id'),
      numberField('Давность, с', 'ageSeconds'), ...damageFields(false),
    ]), 'Добавить эпизод урона', () => ({slot:first,damage:{}}), 120, !!first));
    group.append(make('h4', 'Сводки смерти'), list(['deaths'], path => {
      const row = make('div');
      row.append(form(path, [
        textField('Идентификатор сводки', 'id'), numberField('Давность, с', 'ageSeconds'),
        numberField('Весь полученный урон', 'total', 0, 2000000), ...damageFields(true),
        toggleField('Частичная сводка', 'partial'),
      ]));
      row.append(list([...path, 'sources'], sourcePath => form(sourcePath, [
        source, numberField('Урон источника всего', 'total', 0, 300000), ...damageFields(true),
      ]), 'Добавить источник', () => ({slot:first}), 6, !!first));
      return row;
    }, 'Добавить сводку смерти', values => {
      const ids = new Set(values.map(value => String(value.id)));
      let id = 1;
      while (ids.has(String(id))) id += 1;
      return {id,sources:[]};
    }, 12));
    return group;
  };
  const allyFields = () => {
    const group = make('div');
    const slots = sourceOptions();
    const first = Object.keys(slots)[0];
    group.append(form(['own'], [
      numberField('Текущее здоровье союзника', 'allyHealth', 0, 20000),
      numberField('Максимальное здоровье союзника', 'allyMaxHealth', 1, 20000),
    ]));
    group.append(list(['encounter','allyResponses'], path => form(path, [
      choiceField('Помощь союзника', 'kind', responseTypes),
      choiceField('Цель помощи', 'slot', slots),
      percentField('Доступность', 'availability'),
      numberField('Длительность, с', 'duration'),
      numberField('Задержка, с', 'delay'),
      numberField('Расстояние, м', 'distance'),
      numberField('Дальность помощи, м', 'range'),
      percentField('Снижение лечения', 'reduction'),
      toggleField('Эффект уже учтён во входном уроне', 'alreadyReflected'),
    ]), 'Добавить помощь', () => ({slot:first,kind:'interrupt',availability:1}), Infinity, !!first));
    return group;
  };
  const calculationFields = () => {
    const group = make('div');
    group.append(form([], [
      choiceField('Ключевой соперник', 'focusSlot', sourceOptions()),
      numberField('Число сценариев', 'scenarioCount', 4, 120, 1),
      numberField('Seed', 'seed', 0, 4294967295, 1),
      percentField('Вес боя', ['encounter','importance']),
      percentField('Вероятность отсутствия боя', ['calibration','quietProbability']),
      numberField('Полураспад наблюдений, с', ['calibration','observationHalfLife'], 1),
      numberField('Вес профиля героя', ['calibration','priorStrength'], .01),
    ]));
    const candidates = draft.candidates;
    const selection = make('div', null, 'builder-row');
    selection.append(make('h4', 'Кандидаты на покупку'));
    if (Array.isArray(candidates)) {
      selection.append(actions(button('Проверять все предметы', () => {
        delete draft.candidates;
        redraw();
      })));
      selection.append(actions(...candidates.map((key,index) => button(itemName(key) + ' ×', () => {
        draft.candidates = candidates.filter((_, position) => position !== index);
        redraw();
      }))));
      selection.append(picker(itemOptions, 'Выбрать предмет', key => {
        if (!candidates.includes(key)) {
          candidates.push(key);
          redraw();
        }
      }));
    } else selection.append(actions(button('Ограничить набор кандидатов', () => {
      draft.candidates = [];
      redraw();
    })));
    group.append(selection);
    return group;
  };
  const sections = [
    ['own','Параметры своего героя',ownFields], ['enemies','Параметры соперников',enemyFields],
    ['evidence','Наблюдавшийся урон и смерти',evidenceFields], ['allies','Участие союзников',allyFields],
    ['calculation','Параметры расчёта',calculationFields],
  ];
  function render() {
    const open = new Set([...container.children].filter(section => section.open).map(section => section.dataset.contextSection));
    container.replaceChildren(...sections.map(([key,title,body]) => {
      const section = make('details', null, 'builder-block');
      section.dataset.contextSection = key;
      section.open = open.has(key);
      section.append(make('summary', title),body());
      return section;
    }));
  }
  function redraw() {
    render();
    changed();
  }
  render();
}
