import { emptySnapshot, freeSlot, prepareSnapshot, readScenario, referencesToEnemy, scenarioFile } from './lab-situation.mjs';
import { mountBattleEditor } from './lab-events.mjs';
import { mountContextEditor } from './lab-context.mjs';

const $ = id => document.getElementById(id);
const make = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const format = new Intl.NumberFormat('ru', {maximumFractionDigits:1});
const time = seconds => Number.isFinite(seconds) ? `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}` : 'До старта';
const ratingIndex = raw => Math.round(105 * raw / (raw + 5));
const roles = {
  carry:'Керри', frontline:'Фронтлайн', initiate:'Инициатор', support:'Поддержка',
  pick:'Охота за целью', zone:'Контроль зоны', farm:'Фарм',
};
const familiarHeroes = {Haze:'Хейза', Graves:'Грейвс', Victor:'Виктор'};
const shops = {best:'Приоритет', defense:'Защита', hybrid:'Атака'};
const modeNames = {recorded:'Запись', current:'Игровая модель', role:'Эксперимент по роли'};
const tracked = ['upgrade_colossus', 'upgrade_self_bubble'];
const computed = new WeakMap();
const pending = new WeakMap();
let config, source, position = 0, selectedItem, showAll = false, change = 0, series = 0, runningSeries = false;
let editor, editOwner, editId, editorTab = 'setup', jsonDirty = false;
const library = new Map();
const libraryKey = 'counter-items-lab-library-v1';
let chartScale;
const itemAliases = new Map();

const budget = () => Number($('budget').value);
const mode = () => $('rating').value;
const opponent = () => $('opponent').value;
const fitRole = () => $('fit-role').value || undefined;
const cacheKey = (price, role) => `${price}/${role ?? ''}`;
const calculation = frame => computed.get(frame)?.get(cacheKey(budget(),fitRole()));
const activeFrame = () => source?.frames[position];
const itemInfo = key => config.metadata.itemDetails[key] ?? itemAliases.get(key) ?? {};
const itemName = key => itemInfo(key).nameRu || itemInfo(key).name || key;
const heroName = hero => familiarHeroes[hero] || config.metadata.heroes[hero]?.nameRu || hero;
const status = (message = '', error = false) => {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
};
const showError = error => status(error.message, true);

async function json(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Не удалось получить данные.');
  return data;
}

function option(value, text) {
  const node = make('option', text);
  node.value = value;
  return node;
}

function button(text, className, action) {
  const node = make('button', text, className);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function visual(kind, id, label, category = '') {
  const css = kind === 'heroes' ? 'portrait' : `item-icon ${category}`;
  const fallback = () => make('span', label.slice(0, 2).toUpperCase(), css);
  if (!id) return fallback();
  const img = make('img', null, css);
  img.src = `/${kind}/${id}.webp`;
  img.alt = '';
  img.loading = 'lazy';
  img.addEventListener('error', () => img.replaceWith(fallback()));
  return img;
}

function libraryCard(key, hero, title, caption, action) {
  const node = button(null, 'source', action);
  node.dataset.key = key;
  const label = make('span');
  label.append(make('span', title, 'source-title'), make('small', caption));
  node.append(visual('heroes', config.metadata.heroes[hero]?.id, heroName(hero)), label);
  return node;
}

function updateLibrary() {
  const live = config.replays.filter(replay => !replay.training);
  const training = config.replays.filter(replay => replay.training);
  const cards = rows => rows.map(replay => libraryCard(replay.key, replay.own, heroName(replay.own),
    `${time(replay.lastSecond)} · ${replay.frames} расч.`, () => selectReplay(replay).catch(showError)));
  $('replay-list').replaceChildren(...cards(live));
  if (!live.length) $('replay-list').append(make('p', 'Загрузи console.log или JSONL регистратора.', 'muted'));
  $('training-list').hidden = !training.length;
  $('training-replays').replaceChildren(...cards(training));
  const picks = ['labHaze', 'labGraves', 'victorAura', 'victorControl'];
  const examples = picks.filter(key => config.presets[key]).map(key => {
    const preset = config.presets[key];
    return libraryCard(key, preset.input.own.hero, preset.title ?? preset.label,
      preset.input.scenarios ? 'Заданный эпизод' : 'Редактируемый состав', () => selectPreset(key));
  });
  const saved = [...library.values()].map(situation => libraryCard(situation.key, situation.frames[0].input.own.hero,
    situation.title, `${situation.frames.length} точек`, () => {
      openSource(situation, situation.frames.length-1);
      openEditor(activeFrame().input, false);
    }));
  $('preset-list').replaceChildren(...saved,...examples);
  const extra = Object.entries(config.presets).filter(([key]) => !picks.includes(key));
  $('extra-presets-row').hidden = !extra.length;
  $('extra-presets').replaceChildren(option('', 'Выбрать сценарий'),
    ...extra.map(([key, data]) => option(key, data.title ?? data.label)));
  markSource();
}

function markSource() {
  for (const card of document.querySelectorAll('.source')) card.setAttribute('aria-current', String(card.dataset.key === source?.key));
}

async function selectReplay(replay) {
  const request = ++change;
  status('Читаю запись матча…');
  const match = await json('/lab-replay?key=' + encodeURIComponent(replay.key));
  if (request !== change) return;
  openSource({...match, recorded:true, title:heroName(match.own)}, Math.max(0, match.frames.length - 1));
}

function manualFrame(input, id = crypto.randomUUID(), second = Math.round(input.minute * 60)) {
  return {id, second, minute:input.minute, input};
}

function selectPreset(key) {
  const preset = config.presets[key];
  if (!preset) return;
  const input = prepareSnapshot(preset.input);
  const minute = input.minute ?? 0;
  const minutes = input.scenarios ? [minute] : [...new Set([0,5,10,15,20,25,30,40,minute])].sort((a, b) => a - b);
  const frames = minutes.map(min => manualFrame({...structuredClone(input), minute:min}));
  openSource({key, title:preset.title ?? preset.label, note:preset.note ?? preset.description, frames},
    frames.findIndex(frame => frame.minute === minute));
  openEditor(frames[position].input, false);
}

function openSource(next, index) {
  change += 1;
  cancelSeries();
  source = next;
  position = index;
  selectedItem = tracked[0];
  showAll = false;
  $('opponent').replaceChildren(option('team', 'Весь состав'));
  $('rating').querySelector('[value=recorded]').disabled = !source.recorded;
  $('rating').value = source.recorded ? 'recorded' : 'current';
  const hero = next.frames[index].input.own.hero;
  $('fit-role').value = source.recorded && config.metadata.heroes[hero]?.lateRole === 'carry' ? 'carry' : '';
  $('workspace').hidden = false;
  $('editor').hidden = true;
  editor = null;
  markSource();
  status();
  updateFrame();
}

function header(frame) {
  const owned = frame.input.own;
  const profile = calculation(frame)?.current.own;
  const role = roles[owned.role ?? profile?.role];
  $('workspace-title').textContent = source.recorded ? heroName(owned.hero) : source.title;
  const details = [source.recorded ? (source.training ? 'Тренировка' : 'Запись матча') : heroName(owned.hero),
    role && `роль модели — ${role.toLocaleLowerCase('ru')}`, source.build].filter(Boolean);
  $('context').textContent = details.join(' · ');
  $('preset-note').hidden = !source.note;
  $('preset-note').textContent = source.note ?? '';
  const previous = opponent();
  $('opponent').replaceChildren(option('team', 'Весь состав'),
    ...frame.input.enemies.map(enemy => option(String(enemy.slot), heroName(enemy.hero))));
  if ([...$('opponent').options].some(o => o.value === previous)) $('opponent').value = previous;
  $('rating').querySelector('[value=role]').disabled = opponent() !== 'team';
  if (mode() === 'role' && opponent() !== 'team') $('rating').value = 'current';
}

function updateFrame() {
  const frame = activeFrame();
  if (!frame) return;
  $('position').max = source.frames.length - 1;
  $('position').value = position;
  $('time').textContent = time(frame.second);
  $('position').setAttribute('aria-valuetext', time(frame.second));
  $('previous').disabled = position === 0;
  $('next').disabled = position >= source.frames.length - 1;
  $('series').disabled = source.frames.length < 2;
  render();
  ensure(frame).catch(error => { if (activeFrame() === frame) showError(error); });
}

function ensure(frame, price = budget(), role = fitRole()) {
  if (!computed.has(frame)) computed.set(frame, new Map());
  if (!pending.has(frame)) pending.set(frame, new Map());
  const cached = computed.get(frame), requests = pending.get(frame);
  const key = cacheKey(price,role);
  if (cached.has(key)) return Promise.resolve(cached.get(key));
  if (!requests.has(key)) {
    const request = json('/lab-evaluate', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({input:frame.input,budget:price,role:role || undefined}),
    }).then(data => {
      cached.set(key, data);
      if (activeFrame() === frame && key === cacheKey(budget(),fitRole())) render();
      return data;
    }).finally(() => requests.delete(key));
    requests.set(key, request);
  }
  return requests.get(key);
}

function point(index) {
  position = Math.max(0, Math.min(source.frames.length - 1, index));
  updateFrame();
}

function cancelSeries() {
  series += 1;
  runningSeries = false;
  $('series').textContent = 'Пересчитать всю шкалу';
}

async function calculateSeries() {
  if (runningSeries) { cancelSeries(); status(); return; }
  const current = source;
  const price = budget();
  const role = fitRole();
  const ticket = ++series;
  runningSeries = true;
  $('series').textContent = 'Остановить пересчёт';
  if (mode() === 'recorded') $('rating').value = 'current';
  try {
    for (const [index, frame] of current.frames.entries()) {
      if (ticket !== series) return;
      status(`Пересчёт шкалы · ${index + 1} из ${current.frames.length}`);
      await ensure(frame, price, role);
      if (ticket === series) renderChart();
    }
    if (ticket === series) status();
  } finally {
    if (ticket === series) cancelSeries();
  }
}

function frameScores(frame) {
  const data = calculation(frame);
  const slot = frame.input.enemies.findIndex(enemy => String(enemy.slot) === opponent());
  const byTeam = opponent() === 'team';
  const recorded = byTeam ? frame.recorded?.team : frame.recorded?.bySlot?.[slot];
  const current = byTeam ? data?.current.team : data?.current.bySlot[slot];
  return {
    recorded:new Map((recorded ?? []).filter(row => row?.[0]).map(([key, raw, exact, netCost, status]) =>
      [key,{liveScore:ratingIndex(Number.isFinite(exact) ? exact : raw), netCost, status}])),
    current:new Map((current ?? []).map(row => [row.key,row])),
    role:new Map((byTeam ? data?.fit.items ?? [] : []).map(row => [row.key,row])),
  };
}

const eligible = row => row && row.netCost <= budget() && row.status !== 'slot-blocked';
function scoreAt(scores, key, rating = mode()) {
  const row = scores[rating].get(key);
  if (!eligible(row)) return null;
  return rating === 'role' ? row.roleScore : row.liveScore;
}

function toggleTrack(key) {
  const index = tracked.indexOf(key);
  if (index >= 0) tracked.splice(index, 1);
  else {
    if (tracked.length >= 4) tracked.shift();
    tracked.push(key);
  }
  render();
}

function renderChart() {
  const canvas = $('chart');
  if (!source || !canvas.clientWidth) return;
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth, height = canvas.clientHeight;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const context = canvas.getContext('2d');
  context.scale(ratio, ratio);
  const left = 37, right = width - 19, top = 14, bottom = height - 23;
  const seconds = source.frames.map(frame => frame.second ?? 0);
  const min = Math.min(...seconds), max = Math.max(...seconds);
  const xs = seconds.map((second, index) => left + (max === min
    ? (seconds.length === 1 ? .5 : index / (seconds.length - 1))
    : (second - min) / (max - min)) * (right - left));
  chartScale = xs;
  const y = score => bottom - Math.max(0, Math.min(100, score)) * (bottom - top) / 100;
  context.font = '12px Segoe UI, sans-serif';
  context.textBaseline = 'middle';
  for (const label of [0,25,50,75,100]) {
    context.strokeStyle = '#343e38';
    context.beginPath();
    context.moveTo(left, y(label));
    context.lineTo(right, y(label));
    context.stroke();
    context.fillStyle = '#aab6ab';
    context.textAlign = 'right';
    context.fillText(String(label), left - 8, y(label));
  }
  const count = max === min ? 1 : Math.max(2, Math.min(6, Math.floor(width / 105)));
  for (let i = 0; i < count; i++) {
    const fraction = count === 1 ? .5 : i / (count - 1);
    context.fillStyle = '#aab6ab';
    context.textAlign = 'center';
    context.fillText(time(min + Math.round((max - min) * fraction)), left + (right-left)*fraction, bottom + 14);
  }
  const scores = source.frames.map(frameScores);
  $('overlay-control').hidden = !source.recorded || mode() === 'recorded';
  const colors = ['#d6e589','#83dcc8','#eab781','#c4b8f1'];
  const legend = tracked.map((key, track) => {
    const val = scoreAt(scores[position], key);
    const label = `${itemName(key)}${Number.isFinite(val) ? ` · ${val}` : ''}`;
    const item = button(null, 'legend-button', () => toggleTrack(key));
    item.title = 'Убрать с графика';
    item.append(make('span', null, `legend-dot legend-swatch-${track}`), make('span', label));
    return item;
  });
  $('legend').replaceChildren(...legend);
  let hasPoints = false;
  function drawLine(key, track, rating, dashed = false) {
    const points = scores.flatMap((rows, index) => {
      const score = scoreAt(rows, key, rating);
      return Number.isFinite(score) ? [{index, x:xs[index], y:y(score)}] : [];
    });
    if (!points.length) return;
    hasPoints = true;
    context.strokeStyle = colors[track];
    context.fillStyle = colors[track];
    context.globalAlpha = dashed ? .5 : 1;
    context.lineWidth = dashed ? 1.5 : 2;
    context.setLineDash(dashed ? [4,4] : []);
    context.beginPath();
    points.forEach((p, index) => {
      if (index && points[index-1].index === p.index-1) context.lineTo(p.x,p.y);
      else context.moveTo(p.x,p.y);
    });
    context.stroke();
    if (!dashed) points.forEach(p => {
      context.beginPath();
      context.arc(p.x,p.y,p.index === position ? 5 : 2.6,0,Math.PI*2);
      context.fill();
    });
    context.globalAlpha = 1;
  }
  if (!$('overlay-control').hidden && $('overlay').checked) tracked.forEach((key, track) =>
    drawLine(key, track, 'recorded', true));
  tracked.forEach((key, track) => drawLine(key, track, mode()));
  context.strokeStyle = '#aab6ab';
  context.lineWidth = 1;
  context.setLineDash([3,5]);
  context.beginPath();
  context.moveTo(xs[position],top);
  context.lineTo(xs[position],bottom);
  context.stroke();
  $('chart-hint').hidden = hasPoints;
  $('chart-hint').textContent = !tracked.length ? 'Отметь предмет звёздочкой в таблице.' :
    'Для выбранных предметов пока нет точек при этом лимите и режиме.';
  canvas.setAttribute('aria-label', `${modeNames[mode()]} · оценки от 0 до 100 · ${tracked.map(itemName).join(', ')}`);
}

function renderRankings(frame, scores) {
  const keys = new Set([...scores[mode()].keys(),...scores.recorded.keys(),...scores.current.keys(),...scores.role.keys()]);
  const sorted = [...keys].filter(key => Object.values(scores).some(map => eligible(map.get(key))))
    .sort((a,b) => (scoreAt(scores, b) ?? -1) - (scoreAt(scores, a) ?? -1) ||
      (scores[mode()].get(a)?.roleRank ?? Infinity) - (scores[mode()].get(b)?.roleRank ?? Infinity));
  const visible = showAll ? sorted : sorted.slice(0, 9);
  $('more-items').hidden = sorted.length <= 9;
  $('more-items').textContent = showAll ? 'Первые девять' : 'Все предметы';
  const cells = visible.map(key => {
    const tr = make('tr'), label = make('td'), body = make('div', null, 'item-cell');
    const name = itemName(key);
    const pin = button(tracked.includes(key) ? '★' : '☆', 'pin', () => toggleTrack(key));
    pin.setAttribute('aria-pressed', String(tracked.includes(key)));
    pin.setAttribute('aria-label', `На графике · ${name}`);
    const choose = button(name, 'item-select', () => {
      selectedItem = key;
      inspector(frame, scores);
      $('item-detail').scrollIntoView({block:'nearest'});
    });
    body.append(pin, visual('items', config.metadata.items[key], name, itemInfo(key).category), choose);
    label.append(body);
    const cost = filtersCost(scores, key);
    tr.append(label, make('td', cost == null ? '—' : format.format(cost)));
    for (const rating of ['recorded','current','role']) {
      const value = scoreAt(scores, key, rating);
      tr.append(make('td', Number.isFinite(value) ? format.format(value) : '—',
        rating === mode() ? 'current-column' : ''));
    }
    return tr;
  });
  $('rankings').replaceChildren(...cells);
  $('ranking-note').textContent = mode() === 'role' ? 'Оценка по роли экспериментальная. Цена учитывает доплату за компоненты.' :
    cells.length ? '★ добавляет предмет на график. Выбери название для разбора.' : 'Нет оценок для выбранного бюджета.';
}

function filtersCost(scores, key) {
  return scores[mode()].get(key)?.netCost ?? scores.current.get(key)?.netCost ?? scores.recorded.get(key)?.netCost;
}

function renderSnapshot(frame) {
  const result = calculation(frame);
  const {input, recorded} = frame;
  const facts = [
    [source.recorded ? 'Расчёт' : 'Точка', source.recorded ? `№ ${frame.id}` : `${time(frame.second)} · ${position+1}/${source.frames.length}`],
    ['Свой герой', heroName(input.own.hero)],
    ['Свободные души', Number.isFinite(input.own.souls) ? format.format(input.own.souls) : 'Нет данных'],
    ['Сводки смерти', String(input.deaths?.length ?? 0)],
  ];
  if (input.own.items?.length) facts.push(['Свой закуп', input.own.items.map(itemName).join(', ')]);
  $('facts').replaceChildren(...facts.flatMap(([label,value]) => [make('dt',label),make('dd',value)]));
  const mix = mode() === 'recorded' ? frame.damageMix ?? result?.current.damageMix : result?.current.damageMix ?? frame.damageMix;
  const bar = make('div', null, 'mix-bar'), labels = make('div', null, 'mix-label');
  if (mix) for (const [tag,label] of [['bullet','Пули'],['spirit','Магия'],['melee','Ближний бой']]) {
    const amount = Math.round((mix[tag] ?? 0) * 100);
    const cell = make('span', null, `mix-${tag}`);
    cell.style.flex = mix[tag] || 0;
    bar.append(cell);
    labels.append(make('span', `${label} ${amount}%`));
  }
  $('damage').replaceChildren(...(mix ? [bar,labels] : []));
  $('enemies').replaceChildren(...input.enemies.map(enemy => {
    const row = make('details', null, 'enemy');
    row.append(make('summary', `${heroName(enemy.hero)} · ${enemy.items?.length ?? 0} предм.`));
    row.append(make('p', enemy.items?.length ? enemy.items.map(itemName).join(', ') : 'Закуп не виден.'));
    return row;
  }));
  const displays = recorded?.displays?.filter(group => group.budget === budget() &&
    (opponent() === 'team' ? group.view === 'team' : group.view !== 'team' && String(group.slot) === opponent())) ?? [];
  const shown = make('div', null, 'shown');
  if (source.recorded) {
    shown.append(make('strong', 'В магазине'));
    if (!displays.length) shown.append(make('p', 'В журнале нет показа при этом лимите и выборе противника.', 'muted'));
    else for (const display of displays) {
      const cards = display.cards.map(([key, value]) => `${itemName(key)} ${value ?? '—'}`);
      if (cards.length) shown.append(make('p', [shops[display.slot],...cards].filter(Boolean).join(' · ')));
    }
  }
  $('shown').replaceChildren(...(source.recorded ? [shown] : []));
}

const sign = value => `${value > 0 ? '+' : ''}${format.format(value)}`;
function inspector(frame, scores) {
  const record = scores.role.get(selectedItem);
  const row = scores.current.get(selectedItem);
  $('item-detail').hidden = !selectedItem;
  if (!selectedItem) return;
  $('item-title').textContent = itemName(selectedItem);
  const body = $('item-evidence');
  body.replaceChildren();
  const assumptions = calculation(frame)?.fit.assumptions ?? [];
  $('fit-method').hidden = !assumptions.length;
  $('fit-assumptions').replaceChildren(...assumptions.map(text => make('li',text)));
  const evidence = record?.evidence;
  if (evidence) {
    const measures = make('div', null, 'metric-list');
    for (const [name,val,unit] of [
      ['Исходящий урон', evidence.meanDamageDelta, ' HP'],
      ['Потерянный урон в отдельных боях', evidence.meanLostDamage, ' HP'],
      ['Здоровье к концу', evidence.meanHealthDelta, ' HP'],
      ['Потеря действий', evidence.meanActionBlockedDelta, ' с'],
      ['Время активного эффекта', evidence.meanActiveSeconds, ' с'],
    ]) if (Number.isFinite(val)) measures.append(make('span', `${name} ${sign(val)}${unit}`, 'metric'));
    if (measures.children.length) body.append(measures);
    if (Number.isFinite(record.components?.purchase)) {
      body.append(make('p', `Цена покупки в эксперименте меняет оценку на ${sign(record.components.purchase)}.`, 'muted'));
    }
  }
  if (row?.actions?.length) {
    const actionNames = {'activate':'Активация', 'damage-reduced':'Снижение урона', 'parry-block':'Парирование',
      'cleanse':'Снятие эффекта', 'outgoing-reduced':'Ослабление урона врага',
      'health-stolen':'Кража здоровья','buildup-applied':'Срабатывание накопления','heal':'Лечение',
      'threat-stopped':'Прерывание','decay-damage':'Урон Разложения','barrier-absorb':'Урон поглощён барьером'};
    const list = make('ul');
    for (const action of row.actions) list.append(make('li',
      [actionNames[action.type] ?? action.type, action.hero && heroName(action.hero), action.ability].filter(Boolean).join(' · ')));
    body.append(list);
  }
  if (!body.hasChildNodes()) body.append(make('p', 'Подробности появятся после расчёта выбранной точки.', 'muted'));
}

function render() {
  const frame = activeFrame();
  if (!frame) return;
  header(frame);
  const scores = frameScores(frame);
  renderChart();
  renderRankings(frame, scores);
  renderSnapshot(frame);
  inspector(frame, scores);
}

function chooseItem(text) {
  const value = text.trim().toLocaleLowerCase('ru');
  if (!value) return null;
  return Object.entries(config.metadata.itemDetails).find(([key,item]) =>
    [key,item.nameRu,item.name].some(label => label?.toLocaleLowerCase('ru') === value))?.[0] ?? null;
}

function addItem(field, list, draw) {
  const key = chooseItem(field.value);
  if (!key) { status('Выбери предмет из подсказок.', true); return; }
  if (!list.includes(key)) list.push(key);
  field.value = '';
  status();
  draw();
}

function chips(items, target, draw) {
  target.replaceChildren(...items.map((key, index) =>
    button(`${itemName(key)} ×`, 'chip', () => { items.splice(index,1); draw(); })));
}

function fillHeroes(select, current) {
  const heroes = Object.keys(config.metadata.heroes);
  const query = current?.trim().toLocaleLowerCase('ru');
  const known = heroes.find(hero => [hero,heroName(hero),config.metadata.heroes[hero]?.nameRu]
    .some(name => name?.toLocaleLowerCase('ru') === query));
  select.replaceChildren(...heroes
    .sort((a,b) => heroName(a).localeCompare(heroName(b), 'ru'))
    .map(hero => option(hero,heroName(hero))));
  if (!known && current) select.prepend(option(current,current));
  select.value = known ?? current;
}

function editorStatus(message = '', error = false) {
  const field = $('editor-status');
  field.textContent = message;
  field.classList.toggle('error', error);
}

function drawAdvanced() {
  mountContextEditor($('builder-context'), editor, {heroName,itemName,items:config.metadata.itemDetails});
  mountBattleEditor($('builder-events'), editor, {heroName});
}

function drawEditor() {
  const owned = $('owned');
  const drawOwn = () => {
    if (editor.own.replace && !editor.own.items.some(key => itemInfo(key) === itemInfo(editor.own.replace) ||
        key === editor.own.replace)) delete editor.own.replace;
    chips(editor.own.items, owned, () => {drawOwn(); drawAdvanced();});
  };
  drawOwn();
  $('edit-enemies').replaceChildren(...editor.enemies.map((enemy, index) => {
    const block = make('div', null, 'edit-enemy'), row = make('div', null, 'enemy-fields');
    const label = make('label', `Соперник ${index+1} · слот ${enemy.slot}`, 'field');
    const hero = make('select');
    fillHeroes(hero, enemy.hero);
    hero.addEventListener('change', () => { enemy.hero = hero.value; drawAdvanced(); });
    label.append(hero);
    const searchLabel = make('label', 'Видимый предмет', 'field'), search = make('input');
    search.setAttribute('list','catalog-items');
    searchLabel.append(search);
    const gear = make('div', null, 'chips');
    const draw = () => chips(enemy.items, gear, draw);
    row.append(label, searchLabel, button('Добавить','button secondary',() => {
      addItem(search,enemy.items,() => {
        if (enemy.inventory === 'unknown') enemy.inventory = 'partial';
        draw();
        drawAdvanced();
      });
    }), button('Убрать','button secondary',() => {
      const uses = referencesToEnemy(editor, String(enemy.slot));
      if (uses.length) {
        editorStatus(`Слот ${enemy.slot} используется в сценарии (${uses.join(', ')}). Сначала измени эти поля.`, true);
        return;
      }
      editor.enemies.splice(index,1);
      editorStatus();
      drawEditor();
    }));
    block.append(row,gear);
    draw();
    return block;
  }));
  $('add-enemy').disabled = editor.enemies.length >= 6;
  drawAdvanced();
}

function syncBasics() {
  if (!editor) return;
  const minute = $('edit-minute'), souls = $('edit-souls');
  editor.minute = minute.value === '' ? -1 : Number(minute.value);
  editor.own.hero = $('edit-hero').value;
  if ($('edit-role').value) editor.own.role = $('edit-role').value;
  else delete editor.own.role;
  if (souls.value === '') delete editor.own.souls;
  else editor.own.souls = Number(souls.value);
}

function fillEditor(input) {
  editor = prepareSnapshot(input);
  fillHeroes($('edit-hero'), input.own.hero);
  $('edit-role').value = input.own.role ?? '';
  $('edit-minute').value = editor.minute;
  $('edit-souls').value = input.own.souls ?? '';
  $('edit-json').value = JSON.stringify(editor, null, 2);
  jsonDirty = false;
  drawEditor();
}

function applyJsonDraft() {
  try {
    const {snapshots} = readScenario($('edit-json').value);
    if (snapshots.length !== 1) throw new Error('В этой вкладке редактируется одна точка. Для целой шкалы используй «Импорт JSON».');
    fillEditor(snapshots[0]);
    editorStatus('JSON применён.');
    return true;
  } catch (error) {
    editorStatus(error.message, true);
    return false;
  }
}

function switchEditorTab(next) {
  if (editorTab === 'json' && next !== 'json' && jsonDirty && !applyJsonDraft()) return false;
  editorTab = next;
  if (next === 'json' && !jsonDirty) {
    syncBasics();
    $('edit-json').value = JSON.stringify(editor, null, 2);
  }
  for (const tab of $('editor-tabs').querySelectorAll('[data-editor]')) {
    const shown = tab.dataset.editor === next;
    tab.setAttribute('aria-selected', String(shown));
    tab.tabIndex = shown ? 0 : -1;
    $(tab.getAttribute('aria-controls')).hidden = !shown;
  }
  return true;
}

function openEditor(input, scroll = true, owner = source?.recorded ? null : source, baseId = activeFrame()?.id, tab = 'setup') {
  editOwner = owner;
  editId = owner ? baseId : null;
  $('edit-title-input').value = owner?.title ?? `${heroName(input.own.hero)} · сценарий`;
  $('duplicate-frame').hidden = editId == null;
  fillEditor(input);
  switchEditorTab(tab);
  $('editor').hidden = false;
  editorStatus();
  if (scroll) $('editor').scrollIntoView({behavior:'smooth',block:'start'});
}

function saveLibrary() {
  try { localStorage.setItem(libraryKey, JSON.stringify([...library.values()])); return true; }
  catch { return false; }
}

function loadLibrary() {
  try {
    const stored = JSON.parse(localStorage.getItem(libraryKey));
    const previous = stored ?? [JSON.parse(localStorage.getItem('counter-items-lab-manual'))];
    if (!Array.isArray(previous)) return;
    for (const item of previous) {
      if (!item || typeof item.key !== 'string' || typeof item.title !== 'string' || !item.frames?.length) continue;
      const frames = item.frames.map(frame => manualFrame(prepareSnapshot(frame.input), frame.id, frame.second));
      library.set(item.key, {key:item.key,title:item.title,frames});
    }
  } catch {}
}

async function saveEditor(duplicate = false) {
  if (!editor || (jsonDirty && !applyJsonDraft())) return;
  syncBasics();
  const current = editor, tab = editorTab;
  $('save-frame').disabled = $('duplicate-frame').disabled = true;
  editorStatus('Проверяю входные данные и считаю рекомендации…');
  try {
    const input = prepareSnapshot(editor);
    const title = $('edit-title-input').value.trim() || `${heroName(input.own.hero)} · сценарий`;
    const frames = [...(editOwner?.frames ?? [])];
    const index = duplicate ? -1 : frames.findIndex(frame => frame.id === editId);
    if (index < 0 && frames.length >= 180) throw new Error('На одной шкале помещается до 180 точек.');
    const prior = frames[index];
    const next = manualFrame(input, prior?.id, prior?.minute === input.minute ? prior.second : undefined);
    await ensure(next, budget(), '');
    if (editor !== current) return;
    if (index < 0) frames.push(next);
    else frames[index] = next;
    frames.sort((a,b) => a.second-b.second);
    const key = library.has(editOwner?.key) ? editOwner.key : crypto.randomUUID();
    const saved = {key,title,frames};
    library.set(key,saved);
    const persisted = saveLibrary();
    updateLibrary();
    openSource(saved, frames.indexOf(next));
    openEditor(input, false, saved, next.id, tab);
    editorStatus(persisted ? 'Точка сохранена.' : 'Точка сохранена в открытой вкладке. Для хранения скачай сценарий.');
  } catch (error) {
    if (editor === current) editorStatus(error.message, true);
  } finally { $('save-frame').disabled = $('duplicate-frame').disabled = false; }
}

function downloadScenario() {
  const contents = scenarioFile(source.title, source.frames.map(frame => frame.input),
    source.frames.map(frame => frame.second ?? 0));
  const url = URL.createObjectURL(new Blob([contents],{type:'application/json'}));
  const link = make('a');
  link.href = url;
  link.download = (source.title.replace(/[\\/:*?"<>|]+/g,'-') || 'Сценарий') + '.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

$('import-button').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', async event => {
  let selected;
  try {
    const files = Array.from(event.target.files ?? []);
    for (const file of files) {
      status('Читаю журнал…');
      const data = await json('/lab-import', {
        method:'POST', headers:{'Content-Type':'application/octet-stream'}, body:file,
      });
      config.replays = data.replays;
      const additions = data.replays.filter(replay => data.added.includes(replay.key));
      selected = additions.find(replay => !replay.training) ?? additions[0] ?? selected;
      updateLibrary();
    }
    if (selected) await selectReplay(selected);
  } catch (error) { showError(error); }
  finally { event.target.value = ''; }
});
$('position').addEventListener('input', event => point(Number(event.target.value)));
$('previous').addEventListener('click', () => point(position-1));
$('next').addEventListener('click', () => point(position+1));
$('rating').addEventListener('change', render);
$('fit-role').addEventListener('change', () => { cancelSeries(); status(); updateFrame(); });
$('overlay').addEventListener('change', renderChart);
$('budget').addEventListener('change', () => { cancelSeries(); status(); updateFrame(); });
$('opponent').addEventListener('change', render);
$('series').addEventListener('click', () => calculateSeries().catch(showError));
$('more-items').addEventListener('click', () => { showAll = !showAll; render(); });
$('copy-frame').addEventListener('click', () => openEditor(activeFrame().input));
$('close-editor').addEventListener('click', () => { $('editor').hidden = true; editor = null; });
$('new-scenario').addEventListener('click', () => {
  if (config) openEditor(emptySnapshot(), true, null, null);
});
$('import-scenario').addEventListener('click', () => $('scenario-file').click());
$('scenario-file').addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    if (file.size > 4 * 1024 * 1024) throw new Error('Файл сценария больше 4 МБ.');
    const {title,snapshots,seconds} = readScenario(await file.text());
    const frames = snapshots.map((input,index) => manualFrame(input, undefined, seconds?.[index]))
      .sort((a,b) => a.second-b.second);
    const entry = {key:crypto.randomUUID(),title,frames};
    library.set(entry.key,entry);
    const persisted = saveLibrary();
    updateLibrary();
    openSource(entry,0);
    openEditor(frames[0].input,false);
    if (!persisted) editorStatus('Импорт открыт в этой вкладке. Для хранения скачай сценарий.');
  } catch (error) { showError(error); }
  finally { event.target.value = ''; }
});
$('export-scenario').addEventListener('click', () => {
  try { if (source) downloadScenario(); } catch (error) { showError(error); }
});
$('edit-form').addEventListener('submit', event => { event.preventDefault(); saveEditor(); });
$('duplicate-frame').addEventListener('click', () => saveEditor(true));
$('edit-json').addEventListener('input', () => {jsonDirty = true;});
$('apply-json').addEventListener('click', applyJsonDraft);
$('editor-tabs').addEventListener('click', event => {
  const target = event.target.closest('[data-editor]');
  if (target) switchEditorTab(target.dataset.editor);
});
$('editor-tabs').addEventListener('keydown', event => {
  const offsets = {ArrowLeft:-1, ArrowRight:1};
  if (!Object.hasOwn(offsets,event.key) && !['Home','End'].includes(event.key)) return;
  const tabs = [...$('editor-tabs').querySelectorAll('[data-editor]')];
  const index = tabs.findIndex(tab => tab.dataset.editor === editorTab);
  const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) :
    tabs[(index+offsets[event.key]+tabs.length)%tabs.length];
  event.preventDefault();
  if (switchEditorTab(next.dataset.editor)) next.focus();
});
$('edit-hero').addEventListener('change', () => { syncBasics(); drawAdvanced(); });
$('edit-role').addEventListener('change', syncBasics);
$('own-add').addEventListener('click', () => addItem($('edit-own-item'), editor.own.items, drawEditor));
$('add-enemy').addEventListener('click', () => {
  if (editor.enemies.length < 6) editor.enemies.push({hero:'Bebop',items:[],slot:freeSlot(editor.enemies)});
  drawEditor();
});
$('extra-presets').addEventListener('change', event => selectPreset(event.target.value));
$('trace').addEventListener('click', () => {
  sessionStorage.setItem('counter-items-lab-frame', JSON.stringify({input:activeFrame().input,item:selectedItem}));
  location.assign('/scenario');
});
$('chart').addEventListener('click', event => {
  if (!chartScale?.length) return;
  const x = event.clientX - $('chart').getBoundingClientRect().left;
  const best = chartScale.reduce((nearest, value, index) =>
    Math.abs(x-value) < Math.abs(x-chartScale[nearest]) ? index : nearest, position);
  point(best);
});
new ResizeObserver(renderChart).observe($('chart'));

async function start() {
  status('Загружаю каталог…');
  config = await json('/lab-config');
  for (const item of Object.values(config.metadata.itemDetails)) {
    itemAliases.set(item.name, item);
    if (item.nameRu) itemAliases.set(item.nameRu, item);
  }
  $('edit-role').replaceChildren(option('', 'По профилю'),
    ...Object.entries(roles).map(([key,label]) => option(key,label)));
  $('fit-role').replaceChildren(...[...$('edit-role').options].map(node => node.cloneNode(true)));
  loadLibrary();
  $('catalog-items').append(...Object.values(config.metadata.itemDetails).map(item =>
    option(item.nameRu || item.name, item.name)));
  updateLibrary();
  const first = config.replays.find(replay => !replay.training && replay.own === 'Haze') ??
    config.replays.find(replay => !replay.training) ?? config.replays[0];
  if (first) await selectReplay(first);
  else selectPreset('labHaze');
}
start().catch(showError);
