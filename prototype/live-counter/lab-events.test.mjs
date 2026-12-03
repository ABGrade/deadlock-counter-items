import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeSnapshot } from './model.mjs';
import { mountBattleEditor } from './build/lab-events.mjs';

const document = {createElement: tag => new Element(tag)};

class Element {
  constructor(tag) {
    this.tagName = tag;
    this.ownerDocument = document;
    this.children = [];
    this.listeners = new Map();
    this.value = '';
  }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  trigger(type) { this.listeners.get(type)?.(); }
}

function nodes(root, predicate) {
  return [...(predicate(root) ? [root] : []), ...root.children.flatMap(child => nodes(child, predicate))];
}

function field(root, name, value) {
  const control = nodes(root, element => element.name === name)[0];
  assert.ok(control, `Поле ${name}`);
  if (value !== undefined) {
    control.value = value;
    control.trigger(control.tagName === 'select' ? 'change' : 'input');
  }
  return control;
}

function click(root, label) {
  const target = nodes(root, element => element.tagName === 'button' && element.textContent === label)[0];
  assert.ok(target, `Кнопка ${label}`);
  target.trigger('click');
}

const fixture = () => ({own:{hero:'Haze'}, enemies:[{hero:'Bebop',slot:'bot-a'},{hero:'Bebop',slot:'bot-b'}]});

test('switching calculation modes preserves manual events across remounts', () => {
  const draft = fixture();
  const root = document.createElement('section');
  let changes = 0;
  mountBattleEditor(root, draft, {changed:() => { changes += 1; }});
  assert.equal(field(root, 'battleMode').value, 'synthetic');
  field(root, 'battleMode', 'manual');
  click(root, 'Добавить событие');
  field(root, 'source', 'bot-b');
  field(root, 'damage', '0');
  field(root, 'battleMode', 'synthetic');
  assert.equal(draft.scenarios, undefined);
  mountBattleEditor(root, draft);
  field(root, 'battleMode', 'manual');
  assert.equal(draft.scenarios[0].events[0].source, 'bot-b');
  assert.equal(draft.scenarios[0].events[0].damage, 0);
  assert.equal(changes, 5);
});

test('episode edits and healing, attack and output all normalize with stable slot references', () => {
  const draft = fixture();
  draft.scenarios = [{id:'test', events:[]}];
  const root = document.createElement('section');
  mountBattleEditor(root, draft);
  field(root, 'duration', '15');
  field(root, 'probability', '0.5');
  click(root, 'Добавить событие');
  field(root, 'source', 'bot-b');
  click(root, 'Копировать событие');
  const editors = nodes(root, element => element.name === 'kind');
  const latest = editors.at(-1);
  latest.value = 'heal';
  latest.trigger('change');
  assert.equal(draft.scenarios[0].events.at(-1).target, 'enemy');
  click(root, 'Добавить эпизод');
  assert.equal(draft.scenarios.length, 2);
  assert.notEqual(draft.scenarios[0].id, draft.scenarios[1].id);
  const [detail] = normalizeSnapshot(draft).scenarios;
  assert.equal(detail.duration, 15);
  assert.equal(detail.probability, .5);
  assert.deepEqual(detail.events.map(event => [event.kind,event.source]), [['attack','enemy:bot-b'],['heal','enemy:bot-b']]);
});

test('remounting after a roster edit exposes the unavailable slot without replacing it', () => {
  const draft = fixture();
  draft.scenarios = [{id:'test', events:[{kind:'output', time:1, target:'enemy', targetSource:'bot-b', damage:20}]}];
  const root = document.createElement('section');
  mountBattleEditor(root, draft);
  assert.equal(field(root, 'targetSource').value, 'bot-b');
  draft.enemies.pop();
  mountBattleEditor(root, draft);
  const target = field(root, 'targetSource');
  assert.equal(target.value, 'bot-b');
  assert.ok(target.children.some(option => option.value === 'bot-b' && option.textContent.includes('Недоступный слот')));
  assert.equal(draft.scenarios[0].events[0].targetSource, 'bot-b');
  field(root, 'targetSource', 'bot-a');
  assert.equal(normalizeSnapshot(draft).scenarios[0].events[0].targetSource, 'enemy:bot-a');
});

test('editing a legacy amount controls damage and deleting the event removes it from the fight', () => {
  const draft = fixture();
  draft.scenarios = [{id:'test', events:[{kind:'attack', time:1, source:'bot-b', channel:'spirit', amount:200}]}];
  const root = document.createElement('section');
  mountBattleEditor(root, draft);
  assert.equal(Number(field(root, 'damage').value), 200);
  field(root, 'damage', String(0));
  const [event] = normalizeSnapshot(draft).scenarios[0].events;
  assert.equal(event.damage, 0);
  assert.equal(event.amount, undefined);
  click(root, 'Удалить событие');
  assert.deepEqual(normalizeSnapshot(draft).scenarios[0].events, []);
});
