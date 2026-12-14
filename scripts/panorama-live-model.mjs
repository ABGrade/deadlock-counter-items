import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function liveModelSource(root) {
  const model = 'prototype/live-counter';
  const modules = [
    ['profileModule', 'profiles.mjs', [], ['profiles', 'russianAliases', 'spiritFromGun']],
    ['roleModule', 'roles.mjs', [], ['heroRoles']],
    ['buyerModule', `${model}/buyer.mjs`, ['profileModule', 'roleModule'], ['inferRole','createBuyerFit']],
    ['mechanicsModule', `${model}/mechanics.mjs`, [], ['baseItemEffect', 'itemEffects', 'MODEL_COVERAGE', 'compareKeys']],
    ['fightModule', `${model}/fight.mjs`, ['mechanicsModule'], ['simulateFight','prepareTimeline']],
    ['matchupModule', `${model}/matchup.mjs`, ['profileModule','mechanicsModule'], ['cheatDeathMatchup', 'escapeRating', 'escapeAbility']],
    ['threatModule', `${model}/threats.mjs`, ['profileModule', 'buyerModule', 'matchupModule', 'mechanicsModule'], ['buildThreats', 'generateScenariosIncrementally', 'offensiveStats','investmentBonuses']],
    ['predictModule', `${model}/predict.mjs`, ['profileModule'], ['purchaseContext','predictPurchase','featureNames','timingFit','defaultBudget','fullAdjustment']],
    ['modelModule', `${model}/model-core.mjs`, ['profileModule', 'buyerModule', 'mechanicsModule', 'fightModule', 'threatModule', 'matchupModule','predictModule'], ['createCounterModel']],
  ];
  const code = await Promise.all(modules.map(async ([name, file, dependencies, exports]) => {
    const source = (await readFile(join(root, file), 'utf8')).replaceAll('\r\n', '\n');
    const lines = source.replace(/^import \{[^\n]+\} from '[^'\n]+';\n/gm, '')
      .replace(/^export (?=const |function\*? )/gm, '');
    if (/^(?:import|export)\b/m.test(lines)) throw new Error(`Cannot bundle ${file} into Panorama`);
    const imports = dependencies.map(dependency => {
      const matches = source.matchAll(/^import \{([^\n]+)\} from '([^'\n]+)';/gm);
      const module = modules.find(entry => entry[0] === dependency);
      const line = [...matches].find(match => module[1].endsWith('/' + match[2].split('/').pop()) || module[1] === match[2].split('/').pop());
      if (!line) throw new Error(`Missing ${dependency} import in ${file}`);
      return `const {${line[1]}} = ${dependency};`;
    });
    return `const ${name} = (function () {\n${imports.join('\n')}\n${lines}\nreturn {${exports.join(', ')}};\n})();`;
  }));
  return `\n(function () {\n'use strict';\n${code.join('\n\n')}\n` +
    await readFile(join(root, 'mod/panorama/scripts/deadlock_counter/live-adapter.js'), 'utf8') + '\n})();\n';
}

function compactProperties(properties) {
  return Object.fromEntries(Object.entries(properties ?? {}).filter(([, property]) =>
    typeof property?.value === 'number' || typeof property?.value === 'string').map(([key, {value, tooltip_section, scale_function}]) =>
    [key, {value, ...(tooltip_section === 'innate' || tooltip_section === 'active' ? {tooltip_section} : {}),
      scale_function: scale_function?.stat_scale == null ? undefined : {stat_scale: scale_function.stat_scale}}]));
}

export function liveModelData(catalog, dossiers, rawItems) {
  const components = Object.fromEntries(rawItems.filter(item => item.component_items?.length)
    .map(item => [item.class_name, item.component_items]));
  const baseHeroes = Object.fromEntries(Object.entries(dossiers.heroes).map(([name, hero]) =>
    [name, {baseStats:{max_health:hero.baseStats?.max_health},
      perBoon:{MODIFIER_VALUE_BASE_HEALTH_FROM_LEVEL:hero.perBoon?.MODIFIER_VALUE_BASE_HEALTH_FROM_LEVEL},
      weapon:Object.fromEntries(['damage_falloff_start_range','damage_falloff_end_range','damage_falloff_end_scale',
        'cycle_time','max_spin_cycle_time','shots_per_second','clip_size','reload_duration',
        'reload_single_bullets','reload_single_bullets_initial_delay']
        .map(key => [key, hero.weapon?.[key]]))}]));
  return {schema:2, components, baseHeroes, catalog:{metadata:catalog.metadata,
    items:catalog.items.map(({id, key, name, nameRu, cost, tier, category, disabledOnHeroes, properties, counterRule}) =>
      ({id, key, name, nameRu, cost, tier, category, disabledOnHeroes, counterRule, properties:compactProperties(properties)})),
    heroes:catalog.heroes.map(({id, key, name, nameRu, abilities}) => ({id, key, name, nameRu,
      abilities:abilities.map(({key, name, properties, movement}) => ({key, name, movement, properties:compactProperties(properties)}))})),
  }};
}
