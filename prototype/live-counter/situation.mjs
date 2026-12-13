const format = 'counter-items-situation';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = value => Array.isArray(value) ? value : [];

export function emptySnapshot(hero = 'Haze') {
  return {minute:0, scenarioCount:12, own:{hero, items:[]}, enemies:[]};
}

export function freeSlot(enemies) {
  const taken = new Set(enemies.map(enemy => String(enemy.slot)));
  let slot = 1;
  while (taken.has(String(slot))) slot += 1;
  return String(slot);
}

export function prepareSnapshot(input) {
  if (!object(input) || !object(input.own) || typeof input.own.hero !== 'string' || !input.own.hero.trim()) {
    throw new Error('В снимке нужен свой герой.');
  }
  const snapshot = structuredClone(input);
  snapshot.minute ??= 18;
  if (!Number.isFinite(snapshot.minute) || snapshot.minute < 0 || snapshot.minute > 90) {
    throw new Error('Минута должна быть от 0 до 90.');
  }
  snapshot.own.items ??= [];
  if (!Array.isArray(snapshot.own.items)) throw new Error('Свой закуп должен быть списком предметов.');
  snapshot.enemies ??= [];
  if (!Array.isArray(snapshot.enemies) || snapshot.enemies.length > 6) throw new Error('Снимок поддерживает до шести соперников.');
  const ids = new Set();
  for (const enemy of snapshot.enemies) {
    if (!object(enemy) || typeof enemy.hero !== 'string' || !enemy.hero.trim()) throw new Error('Укажи героя для каждого слота.');
    if (enemy.slot == null) continue;
    const slot = String(enemy.slot).trim();
    if (!slot || /[\r\n:]/.test(slot) || slot === 'own' || slot === 'ally' || ids.has(slot)) {
      throw new Error('Для каждого соперника нужен уникальный слот.');
    }
    ids.add(slot);
    enemy.slot = slot;
  }
  for (const enemy of snapshot.enemies) {
    if (enemy.slot == null) enemy.slot = freeSlot(snapshot.enemies);
    enemy.items ??= [];
    if (!Array.isArray(enemy.items)) throw new Error('Закуп соперника должен быть списком предметов.');
  }
  return snapshot;
}

function documentOf(title, snapshots, seconds) {
  if (!Array.isArray(snapshots) || !snapshots.length || snapshots.length > 180) {
    throw new Error('В сценарии должна быть от 1 до 180 точек.');
  }
  const result = {title:typeof title === 'string' && title.trim() ? title.trim().slice(0,100) : 'Свой сценарий',
    snapshots:snapshots.map(prepareSnapshot)};
  if (seconds !== undefined) {
    if (!Array.isArray(seconds) || seconds.length !== snapshots.length ||
        seconds.some(second => !Number.isFinite(second) || second < 0)) throw new Error('Временные отметки сценария некорректны.');
    result.seconds = seconds;
  }
  return result;
}

export function readScenario(text) {
  let input;
  try { input = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw new Error('Файл содержит некорректный JSON.'); }
  if (input?.format === format) {
    if (input.version !== 1) throw new Error('Версия файла сценария не поддерживается.');
    return documentOf(input.title, input.snapshots, input.seconds);
  }
  return documentOf(input?.title, Array.isArray(input) ? input : [input?.input ?? input]);
}

export function scenarioFile(title, snapshots, seconds) {
  return JSON.stringify({format, version:1, ...documentOf(title,snapshots,seconds)}, null, 2);
}

export function referencesToEnemy(snapshot, slot) {
  const matches = value => String(value ?? '') === slot || String(value ?? '') === `enemy:${slot}`;
  const found = [];
  if (matches(snapshot.focusSlot)) found.push('цель расчёта');
  if (list(snapshot.scenarios).some(scenario => list(scenario?.events).some(event =>
    matches(event?.source) || matches(event?.targetSource)) || list(scenario?.contributors).some(matches))) found.push('события боя');
  if (list(snapshot.observations).some(row => matches(row?.slot))) found.push('прошлый урон');
  if (list(snapshot.deaths).some(row => list(row?.sources).some(source => matches(source?.slot)))) found.push('сводки смерти');
  if (list(snapshot.encounter?.allyResponses).some(response => matches(response?.slot))) found.push('действия союзников');
  return found;
}
