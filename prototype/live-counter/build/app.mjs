/**
 * @template {HTMLElement} T
 * @param {string} id
 * @param {{new(): T}} [type]
 * @returns {T}
 */
function field(id, type) {
  const element = document.getElementById(id);
  if (!(element instanceof (type ?? HTMLElement))) throw new Error(`Не найден элемент ${id}`);
  return /** @type {T} */ (element);
}
const form = field('snapshot-form');
const preset = field('preset', HTMLSelectElement);
const snapshot = field('snapshot', HTMLTextAreaElement);
const run = field('run', HTMLButtonElement);
const summary = field('summary');
const results = field('results');
const evidence = field('enemy-evidence');
const buyNow = field('buy-now', HTMLInputElement);
const exportReview = field('export-review', HTMLButtonElement);
const format = new Intl.NumberFormat('ru', {maximumFractionDigits: 2});
const number = value => format.format(value);
const preciseFormat = new Intl.NumberFormat('ru', {maximumFractionDigits: 8});
const precise = value => Number.isFinite(value) ? preciseFormat.format(value) : '—';
const percent = value => Number.isFinite(value) ? `${precise(value * 100)}%` : '—';
const statuses = {
  available: 'Можно купить', saving: 'Нужно накопить', unknown: 'Доступность неизвестна',
  'slot-blocked': 'Нет свободного слота',
};
const actions = {
  parry: 'Парирование', counterspell: 'Контрчары', heal: 'Восстановление HP',
  barrier: 'Барьер', cleanse: 'Снятие эффекта', interrupt: 'Прерывание', antiheal: 'Снижение лечения',
  'parry-block': 'Парирование', 'threat-stopped': 'Угроза остановлена', 'healing-denied': 'Лечение снижено',
  'barrier-absorb': 'Урон поглощён барьером', 'damage-reduced': 'Урон снижен',
  'death-immunity': 'Сработал Обман смерти', 'protection-dispelled': 'Защита снята',
  'health-stolen': 'Кража максимального HP', 'decay-damage': 'Урон Разложения',
  'buildup-applied': 'Накопление завершилось', 'bleed-damage': 'Урон кровотечения',
  'outgoing-reduced': 'Исходящий урон врага снижен',
  'spirit-burn': 'Сработал спиритический ожог', 'spirit-burn-tick': 'Урон спиритического ожога',
  'escape-during-protection': 'Выход из боя под защитой', 'finish-during-protection': 'Добивание под защитой',
  escape: 'Выход из боя', 'retreat-started': 'Начало отхода', 'retreat-failed': 'Отход сорван',
  'untargetable-avoid': 'Прицельный удар пропущен во время рывка',
};
const retreatReasons = {died:'погиб по дороге', control:'помешал контроль', cover:'достиг укрытия', 'route-failed':'маршрут не удался'};
const eventKinds = {attack: 'Атака', output: 'Ответная атака', heal: 'Лечение'};
const targets = {own: 'Игрок', self: 'Игрок', ally: 'Союзник', enemy: 'Противник'};
const channels = {bullet: 'пули', spirit: 'Spirit', melee: 'мили'};
let budget = 6400;
let view = 'team';
let page = 'recommendations';
let reviewItem;
let reviewScenario;
let latest;
let latestInput;
let metadata;
let presets;

function node(tag, className, content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content !== undefined) element.textContent = content;
  return element;
}

function icon(className, route, id, name) {
  if (!Number.isSafeInteger(id)) return node('span', className, name.slice(0, 2));
  const element = node('img', className);
  element.src = `/${route}/${id}.webp`;
  element.alt = '';
  element.loading = 'lazy';
  element.addEventListener('error', () => element.replaceWith(node('span', className, name.slice(0, 2))));
  return element;
}

function describeImpact(impact) {
  const namedSources = (impact.sources ?? []).map(source =>
    latest.threats.find(threat => threat.source === source || threat.slot === source)?.hero ?? source);
  const causes = [...new Set([...namedSources, ...(impact.abilities ?? [])])].filter(Boolean);
  const points = number(impact.points);
  return `${impact.points > 0 ? '+' : ''}${points} · ${causes.join(' / ') || impact.id}`;
}

function matchupLines(matchup) {
  const {windowSeconds, escapeAbility, pressure, pursuit, lockdown} = matchup;
  const heroName = hero => metadata.heroes[hero]?.nameRu ?? hero;
  return [
    escapeAbility ? `${number(windowSeconds)} с защиты дают время на выход через ${escapeAbility}.` :
      `${number(windowSeconds)} с защиты дают время отойти к укрытию пешком.`,
    pressure && `Основная угроза фокуса — ${heroName(pressure.hero)}.`,
    pursuit && `Может догнать ${heroName(pursuit.hero)} · ${pursuit.ability}.`,
    lockdown && `Может сорвать отход ${heroName(lockdown.hero)} · ${lockdown.ability}.`,
  ].filter(Boolean);
}

function buildupLine(buildup) {
  const share = Math.round(buildup.activationShare * 100);
  return share ? `Эффект успевает сработать в ${share}% модельных боёв. В среднем ${number(buildup.seconds)} с от первого попадания.` :
    'В модельных боях шкала полностью не заполняется.';
}

function itemCard(item) {
  const article = node('article', 'item');
  const heading = node('div', 'item-header');
  const text = node('div');
  const name = item.nameRu || item.name;
  text.append(node('div', 'item-name', name),
    node('div', 'item-price', `${number(item.netCost)} душ${item.netCost !== item.cost ? ' · доплата' : ''}`));
  const score = node('span', 'item-score', number(item.score));
  score.append(node('small', '', '/100'));
  heading.append(icon('item-icon', 'items', metadata.items[item.key], name), text);
  const footer = node('div', 'item-footer');
  footer.append(node('p', 'item-status', statuses[item.status] ?? item.status), score);
  article.append(heading, footer);
  const details = node('details');
  details.append(node('summary', '', 'Почему этот предмет'));
  const list = node('ul');
  for (const line of item.matchup ? matchupLines(item.matchup) : []) list.append(node('li', '', line));
  if (item.buildup) list.append(node('li', '', buildupLine(item.buildup)));
  for (const impact of (item.scenarioImpacts ?? []).slice(0, 4)) {
    if (Number.isFinite(impact.points)) list.append(node('li', '', describeImpact(impact)));
  }
  for (const action of (item.actions ?? []).slice(0, 3)) {
    list.append(node('li', '', [actions[action.type] ?? action.type, action.hero, action.ability].filter(Boolean).join(' · ')));
  }
  if (item.upgradeFrom?.length) list.append(node('li', '', `Компоненты: ${item.upgradeFrom.join(', ')}`));
  if (item.replacement) list.append(node('li', '', `Замена: ${item.replacement}`));
  if (Number.isFinite(item.survivalGain)) list.append(node('li', '', `Изменение шанса пережить окно: ${number(item.survivalGain)} п. п.`));
  if (list.children.length) details.append(list);
  const limitations = (item.limitations ?? []).slice(0, 4);
  if (limitations.length) details.append(node('p', 'note', limitations.join(' ')));
  article.append(details);
  return article;
}

function itemGrid(items) {
  const container = node('div', 'results-grid');
  if (!items.length) return node('p', 'note', 'В этом бюджете подходящих покупок нет.');
  container.append(...items.map(itemCard));
  return container;
}

function heroColumn(hero) {
  const section = node('section', 'hero-column');
  const header = node('div', 'hero-heading');
  const heroInfo = metadata.heroes[hero.hero];
  const label = node('div');
  label.append(node('h3', '', heroInfo?.nameRu ?? hero.hero));
  if (Number.isFinite(hero.encounterProbability)) {
    label.append(node('p', 'note', `Вероятность контакта ${number(hero.encounterProbability * 100)}%`));
  }
  header.append(icon('hero-portrait', 'heroes', heroInfo?.id, hero.hero), label);
  section.append(header, itemGrid(hero.byBudget[budget] ?? []));
  return section;
}

function render() {
  field('recommendations').hidden = page !== 'recommendations';
  field('review').hidden = page !== 'review';
  if (page === 'review') {
    renderReview();
    return;
  }
  if (!latest) return;
  buyNow.closest('label').hidden = view === 'hero';
  if (view === 'team') {
    const choice = latest.byBudget[budget];
    results.replaceChildren(itemGrid(choice?.[buyNow.checked ? 'buyNow' : 'team'] ?? []));
  } else if (!latest.byHero.length) {
    results.replaceChildren(node('p', 'note', 'В снимке нет противников.'));
  } else {
    const columns = node('div', 'hero-layout');
    columns.append(...latest.byHero.map(heroColumn));
    results.replaceChildren(columns);
  }
}

function reviewTable(label, headings, rows) {
  const frame = node('div', 'table-frame');
  const table = node('table', 'review-table');
  table.setAttribute('aria-label', label);
  const heading = node('tr');
  for (const headingText of headings) {
    const cell = node('th', '', headingText);
    cell.scope = 'col';
    heading.append(cell);
  }
  const body = node('tbody');
  for (const row of rows) {
    const entry = node('tr');
    for (const value of row) {
      const cell = node('td');
      cell.append(value);
      entry.append(cell);
    }
    body.append(entry);
  }
  const head = node('thead');
  head.append(heading);
  table.append(head, body);
  frame.append(table);
  return frame;
}

function reviewChoice(text, id, selected, onChange) {
  const button = node('button', 'review-choice', text);
  button.type = 'button';
  button.setAttribute('aria-pressed', String(id === selected));
  button.addEventListener('click', () => onChange(id));
  return button;
}

function focusSelected(container) {
  const selected = container.querySelector('[aria-pressed="true"]');
  if (selected instanceof HTMLElement) selected.focus();
}

function displaySource(source) {
  return latest.threats.find(threat => threat.source === source || threat.slot === source)?.hero ?? targets[source] ?? source ?? '—';
}

function outcomeState(outcome) {
  return {exited:'Вышел из боя', survived:'Выжил', unresolved:'Исход не определён', eliminated:'Погиб'}[outcome.survivalStatus] ?? '—';
}

function reviewDetails(scenario, result) {
  const detail = field('review-detail');
  detail.replaceChildren(node('h4', '', `Сценарий ${scenario.id}`));
  const {before, after} = result;
  const stats = [
    ['Исход по модели', outcomeState(before), outcomeState(after)],
    ['HP к концу окна', `${number(before.health)} / ${number(before.maxHealth)}`, `${number(after.health)} / ${number(after.maxHealth)}`],
    ['Фактическая защита от смерти, с', precise(before.protection?.seconds), precise(after.protection?.seconds)],
    ...[
      ['Полученный урон', 'damageTaken'], ['Нанесённый урон', 'damageDealt'], ['Восстановленное HP', 'healing'],
      ['Срезанное лечение врага', 'healingDenied'], ['Под контролем, с', 'controlSeconds'], ['HP союзника', 'allyHealth'],
    ].map(([label, key]) => [label, precise(before[key]), precise(after[key])]),
  ];
  if (after.buildup?.[reviewItem] !== undefined) {
    stats.push(['Максимум шкалы', percent(before.buildup?.[reviewItem] ?? 0), percent(after.buildup[reviewItem])]);
  }
  detail.append(reviewTable('До и после покупки', ['Показатель', 'До покупки', 'После покупки'], stats));
  const comparisons = node('div', 'action-columns');
  for (const [name, snapshot] of [['Действия до покупки', before], ['Действия после покупки', after]]) {
    const block = node('section', 'audit-actions');
    block.append(node('h4', '', name));
    const rows = (snapshot.actions ?? []).map(action => [
      `${precise(action.time)} с`, [actions[action.type] ?? action.type, action.route || action.ability || action.name,
        retreatReasons[action.reason], action.source && displaySource(action.source)].filter(Boolean).join(' · '),
      Number.isFinite(action.amount) ? precise(action.amount) : '—',
    ]);
    block.append(rows.length ? reviewTable(name, ['Момент', 'Действие', 'Величина'], rows) : node('p', 'note', 'Срабатываний в журнале нет.'));
    comparisons.append(block);
  }
  detail.append(comparisons, node('h4', '', 'Входная последовательность боя'));
  const events = (scenario.events ?? []).slice().sort((a, b) => a.time - b.time);
  if (!events.length) {
    detail.append(node('p', 'note', 'Событий в этом сценарии нет.'));
    return;
  }
  detail.append(reviewTable('Входные события', ['Момент', 'Источник', 'Событие', 'Величина'], events.map(event => [
    `${precise(event.time)} с`, displaySource(event.source),
    [event.ability ?? eventKinds[event.kind] ?? event.kind, channels[event.channel], event.targetSource && displaySource(event.targetSource)]
      .filter(Boolean).join(' · '),
    precise(event.damage ?? event.amount),
  ])));
  const raw = node('details');
  raw.append(node('summary', '', 'Поля событий и действий'), node('pre', '', JSON.stringify({scenario, before, after}, null, 2)));
  detail.append(raw);
}

function renderReview() {
  const items = field('review-items');
  const scenarios = field('review-scenarios');
  const detail = field('review-detail');
  items.replaceChildren();
  scenarios.replaceChildren();
  detail.replaceChildren();
  const review = latest?.review;
  exportReview.disabled = !review;
  if (!review?.items.length) {
    items.append(node('p', 'note', review ? 'Для этого снимка нет оценённых предметов.' : 'Разбор появится после расчёта.'));
    return;
  }
  const candidates = new Map(latest.team.map(item => [item.key, item]));
  const selected = review.items.find(item => item.key === reviewItem) ?? review.items[0];
  reviewItem = selected.key;
  const nameOf = key => candidates.get(key)?.nameRu || candidates.get(key)?.name || key;
  items.append(reviewTable('Все оценённые предметы', ['Предмет', 'В магазине', 'Расчётный балл', 'Сумма вкладов', 'Доплата'], review.items.map(item => [
    reviewChoice(nameOf(item.key), item.key, reviewItem, key => {
      reviewItem = key;
      renderReview();
      focusSelected(items);
    }),
    `${item.score}/100`, precise(item.scoreExact), precise(item.net), precise(candidates.get(item.key)?.netCost),
  ])));
  if (selected.matchup) {
    const reasons = node('ul');
    reasons.append(...matchupLines(selected.matchup).map(line => node('li', '', line)));
    scenarios.append(node('h4', '', `Пригодность покупки · ${nameOf(reviewItem)}`), reasons,
      node('p', 'note', 'Баллы учитывают угрозу фокуса, возможность отхода, преследование и контроль по составу и видимому закупу.'));
    return;
  }
  scenarios.append(node('h4', '', `Вклад сценариев · ${nameOf(reviewItem)}`));
  const buildup = candidates.get(selected.key)?.buildup;
  if (buildup) scenarios.append(node('p', 'note', buildupLine(buildup)));
  const outcomes = selected.outcomes;
  const outcome = outcomes.find(row => row.id === reviewScenario) ?? outcomes[0];
  if (!outcome) return;
  reviewScenario = outcome.id;
  scenarios.append(reviewTable('Вклад сценариев в рейтинг',
    ['Сценарий', 'Вероятность', 'Важность', 'До', 'После', 'Вклад, баллы'], outcomes.map(row => [
      reviewChoice(row.id, row.id, reviewScenario, next => {
        reviewScenario = next;
        renderReview();
        focusSelected(scenarios);
      }),
      percent(row.probability), percent(row.importance), precise(row.baseline), precise(row.candidate), precise(row.points),
    ])));
  const quiet = 1 - outcomes.reduce((sum, row) => sum + row.probability, 0);
  if (quiet > 1e-8) scenarios.append(node('p', 'note', `Остаточная вероятность ${percent(quiet)} отведена спокойному исходу с нулевым вкладом.`));
  const scenario = review.scenarios.find(row => row.id === reviewScenario);
  if (scenario) reviewDetails(scenario, outcome);
}

function downloadReview() {
  if (!latest?.review) return;
  const contents = JSON.stringify({input: latestInput, result: latest}, null, 2);
  const url = URL.createObjectURL(new Blob([contents], {type: 'application/json'}));
  const link = node('a');
  link.href = url;
  link.download = 'deadlock-counter-items-review.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function threatSummary(threat) {
  const hero = metadata.heroes[threat.hero]?.nameRu ?? threat.hero;
  const {bullet, spirit, melee} = threat.distribution;
  const channels = `пули ${Math.round(bullet * 100)}% · Spirit ${Math.round(spirit * 100)}% · мили ${Math.round(melee * 100)}%`;
  const contacts = threat.observedContacts > 0 ? ` · наблюдения ${number(threat.observedContacts)}` : '';
  const deaths = threat.deaths > 0 ? ` · участвовал в эпизодах смерти ${threat.deaths}` : '';
  return node('li', '', `${hero} · ${channels}${contacts}${deaths}`);
}

function deathSummary(history) {
  if (!history?.count) return '';
  const types = {bullet:'пули', spirit:'Spirit', melee:'мили', weapon:'оружейный, без разбивки'};
  const mix = Object.entries(history.channels ?? {}).filter(([, share]) => share > 0)
    .map(([channel, share]) => `${types[channel]} ${Math.round(Number(share) * 100)}%`);
  return `Сводки перед смертью · ${history.count}${mix.length ? ` · известный урон ${mix.join(' / ')}` : ' · известны источники урона'}`;
}

async function request(path, options) {
  const response = await fetch(path, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
  return body;
}

async function calculate() {
  run.disabled = true;
  preset.disabled = true;
  summary.classList.remove('error');
  summary.textContent = 'Считаю рекомендации…';
  try {
    const input = JSON.parse(snapshot.value);
    const {result, elapsedMs, cached} = await request('/evaluate', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(input),
    });
    latestInput = input;
    latest = result;
    field('catalog-version').textContent = `Снимок каталога ${result.clientCatalog}`;
    const source = result.inputs === 'synthetic' ? 'Сценарии оценочные' : 'Сценарии заданы во входных данных';
    summary.textContent = `${result.own.hero} · ${result.minute} мин · ${result.scenarioCount} сценариев · ${source}`;
    const death = deathSummary(result.deathHistory);
    evidence.replaceChildren(...(death ? [node('li', '', death)] : []), ...result.threats.map(threatSummary));
    field('elapsed').textContent = cached ? 'Из кэша' : `${number(elapsedMs)} мс на расчёт`;
    field('details').hidden = false;
    field('diagnostics').textContent = JSON.stringify({
      inputs: result.inputs, assumptions: result.assumptions, missing: result.missing, coverage: result.coverage,
      threats: result.threats, team: result.team, byHero: result.byHero,
    }, null, 2);
    render();
  } catch (error) {
    latestInput = undefined;
    latest = undefined;
    results.replaceChildren();
    evidence.replaceChildren();
    field('elapsed').textContent = '';
    field('details').hidden = true;
    summary.classList.add('error');
    summary.textContent = error.message;
    render();
  } finally {
    run.disabled = false;
    preset.disabled = false;
  }
}

function showPreset() {
  const entry = presets[preset.value];
  snapshot.value = JSON.stringify(entry.input, null, 2);
  field('preset-note').textContent = entry.note;
  return calculate();
}

function bindToggle(id, key, onChange) {
  const buttons = [...field(id).querySelectorAll('button')];
  for (const button of buttons) {
    button.addEventListener('click', () => {
      for (const option of buttons) option.setAttribute('aria-pressed', String(option === button));
      onChange(button.dataset[key]);
      render();
    });
  }
}

form.addEventListener('submit', event => { event.preventDefault(); calculate(); });
preset.addEventListener('change', showPreset);
buyNow.addEventListener('change', render);
exportReview.addEventListener('click', downloadReview);
bindToggle('result-page', 'page', next => { page = next; });
bindToggle('view', 'view', next => { view = next; });
bindToggle('budget', 'budget', next => { budget = Number(next); });
try {
  ({presets, metadata} = await request('/setup'));
  for (const [id, entry] of Object.entries(presets)) {
    const option = node('option', '', entry.title);
    option.value = id;
    preset.append(option);
  }
  if (presets.fullTeam) preset.value = 'fullTeam';
  const transfer = sessionStorage.getItem('counter-items-lab-frame');
  if (transfer) {
    sessionStorage.removeItem('counter-items-lab-frame');
    const {input, item} = JSON.parse(transfer);
    snapshot.value = JSON.stringify(input, null, 2);
    reviewItem = item;
    field('result-page').querySelector('[data-page=review]').click();
    await calculate();
  } else await showPreset();
} catch (error) {
  summary.classList.add('error');
  summary.textContent = error.message;
}
