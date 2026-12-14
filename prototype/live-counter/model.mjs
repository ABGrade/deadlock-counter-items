import { readFileSync } from 'node:fs';
import { createCounterModel } from './model-core.mjs';
export { defaults, scoreScenarios } from './model-core.mjs';

const readProjectData = name => JSON.parse(readFileSync(new URL(`../../data/${name}.json`, import.meta.url), 'utf8'));
const components = Object.fromEntries(readProjectData('raw-items')
  .filter(item => item.component_items?.length).map(item => [item.class_name, item.component_items]));

export const {analyzeMatch, normalizeSnapshot} = createCounterModel({
  fullTiming: readProjectData('full-timing'),
  purchaseModel: readProjectData('purchase-model'),
  purchases: readProjectData('role-purchases'), catalog: readProjectData('catalog'), baseHeroes: readProjectData('hero-dossiers').heroes, components,
});
