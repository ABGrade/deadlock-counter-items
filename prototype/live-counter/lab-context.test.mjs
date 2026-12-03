import assert from 'node:assert/strict';
import test from 'node:test';
import {mountContextEditor} from './build/lab-context.mjs';

class Element extends EventTarget {
  constructor(tagName) {
    super();
    this.tagName = tagName;
    this.ownerDocument = document;
    this.children = [];
    this.dataset = {};
  }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this[name] = value; }
}

const document = {createElement: tagName => new Element(tagName)};
const descendants = element => element.children.flatMap(child => [child, ...descendants(child)]);
const field = (root, path) => descendants(root).find(element => element.dataset.field === path);
const action = (root, label) => descendants(root).find(element => element.tagName === 'button' && element.textContent === label);
const change = (element, value) => {
  element.value = value;
  element.dispatchEvent(new Event('input'));
};
const click = element => element.dispatchEvent(new Event('click'));

test('edits supported scalar inputs without replacing other fields or multiplying fractions in the model', () => {
  const root = document.createElement('div');
  const draft = {own:{hero:'Warden', health:700, reaction:{median:.22, custom:true}}, enemies:[],
    calibration:{quietProbability:.15, custom:true}, custom:{keep:true}};
  let changes = 0;
  mountContextEditor(root, draft, {changed:()=>changes += 1});
  assert.equal(field(root, 'calibration.quietProbability').value, '15');
  change(field(root, 'own.health'), '900');
  change(field(root, 'own.reaction.median'), '');
  change(field(root, 'calibration.quietProbability'), '25');
  assert.deepEqual(draft.own, {hero:'Warden', health:900, reaction:{custom:true}});
  assert.deepEqual(draft.calibration, {quietProbability:.25, custom:true});
  assert.deepEqual(draft.custom, {keep:true});
  assert.equal(changes, 3);
});

test('adds a death source, observed damage and ally help for the same stable enemy slot', () => {
  const root = document.createElement('div');
  const draft = {own:{hero:'Warden'}, enemies:[{hero:'Bebop', slot:'lane-left'}]};
  mountContextEditor(root, draft, {});
  click(action(root, 'Добавить эпизод урона'));
  change(field(root, 'observations.0.damage.spirit'), '175');
  click(action(root, 'Добавить сводку смерти'));
  click(action(root, 'Добавить источник'));
  change(field(root, 'deaths.0.sources.0.damage.spirit'), '240');
  click(action(root, 'Добавить помощь'));
  assert.equal(draft.observations[0].slot, 'lane-left');
  assert.equal(draft.observations[0].damage.spirit, 175);
  assert.equal(draft.deaths[0].sources[0].slot, 'lane-left');
  assert.equal(draft.deaths[0].sources[0].damage.spirit, 240);
  assert.deepEqual(draft.encounter.allyResponses, [{slot:'lane-left',kind:'interrupt',availability:1}]);
});

test('keeps an explicit visible inventory and offers its carried item as a replacement', () => {
  const root = document.createElement('div');
  const draft = {own:{hero:'Warden', items:['upgrade_colossus']},
    enemies:[{hero:'Bebop', slot:'1', inventory:'complete', items:[]}]};
  mountContextEditor(root, draft, {itemName:key=>key === 'upgrade_colossus' ? 'Колосс' : key});
  assert.equal(field(root, 'enemies.0.inventory').value, 'complete');
  assert.ok(field(root, 'own.replace').children.some(option =>
    option.value === 'upgrade_colossus' && option.textContent === 'Колосс'));
});

test('records parry timing, regeneration and a configurable retreat route', () => {
  const root = document.createElement('div');
  const draft = {own:{hero:'Warden'}, enemies:[]};
  mountContextEditor(root, draft);
  change(field(root, 'own.parryWindow'), '.7');
  change(field(root, 'own.parryCooldown'), '8');
  change(field(root, 'own.regen'), '10');
  click(action(root, 'Добавить путь отхода'));
  change(field(root, 'own.escapeRoutes.0.kind'), 'ability');
  change(field(root, 'own.escapeRoutes.0.travelTime'), '.5');
  change(field(root, 'own.escapeRoutes.0.success'), '65');
  const untargetable = field(root, 'own.escapeRoutes.0.untargetableInTravel');
  untargetable.checked = true;
  untargetable.dispatchEvent(new Event('input'));
  assert.equal(draft.own.parryWindow, .7);
  assert.equal(draft.own.parryCooldown, 8);
  assert.equal(draft.own.regen, 10);
  assert.deepEqual(draft.own.escapeRoutes, [
    {kind:'ability',travelTime:.5,success:.65,untargetableInTravel:true},
  ]);
});
