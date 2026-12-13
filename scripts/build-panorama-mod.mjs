import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildPanoramaData } from './build-panorama-data.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const scripts = 'panorama/scripts/deadlock_counter';
const styles = 'panorama/styles/deadlock_counter';
const layout = 'panorama/layout/citadel_hud_hero_shop';

function replaceOnce(text, pattern, replacement) {
  const next = text.replace(pattern, replacement);
  if (next === text) throw new Error(`Shop layout changed around ${pattern}`);
  return next;
}

export function patchShop(text, lite = false) {
  if (/<scripts>|DeadlockCounterPanel/.test(text)) throw new Error('Expected the stock shop layout');
  text = replaceOnce(text, '</styles>',
    '<include src="s2r://panorama/styles/citadel_shop_mod_view.vcss" />\n\t\t' +
    `<include src="s2r://${styles}/shop.vcss" />\n\t</styles>\n\t<scripts>\n` +
    ['data','engine','roster','stock-items','items','death-report','telemetry','shop'].filter(name => !lite || name !== 'death-report').map(name => `\t\t<include src="s2r://${scripts}/${name}.vjs" />`).join('\n') + '\n\t</scripts>');
  const nav = `\n\t\t\t\t\t\t<Panel id="DeadlockCounterNav" class="NavigationButton" onmouseactivate="DeadlockCounterOpen()" onmouseover="CitadelUIShowTextTooltip( 'Контрпредметы' )" onmouseout="CitadelUIHideTextTooltip()">\n` +
    ['Background','EdgeOverlay','Icon'].map(name => `\t\t\t\t\t\t\t<Panel class="ShopNavigationTab ShopNavigationTab${name}" />`).join('\n') + '\n\t\t\t\t\t\t</Panel>';
  text = replaceOnce(text, /(\n\s*<\/Panel>\s*)(<Panel id="ShopModListsContainer")/, `${nav}$1$2`);
  text = replaceOnce(text, /(<CitadelShopFilters id="ShopFilters"\s*\/>)/, '$1\n\t\t\t\t\t\t<Panel id="DeadlockCounterPanel" />');
  return text;
}

// Disabled legacy upgrades can reuse artwork of items still on sale.
// KV3 represents this flag as either a boolean, a number or a string.
export function stockInventory(abilities, catalogItems) {
  const stockClasses = {}, stockIcons = {}, stockSlotTypes = {};
  const slotCategory = {EItemSlotType_WeaponMod:'isWeapon', EItemSlotType_Armor:'isArmor', EItemSlotType_Tech:'isTech'};
  for (const [key, item] of Object.entries(abilities)) {
    if (!/^upgrade_[a-z0-9_]+$/.test(key) || [true, 1, 'true', '1'].includes(item.m_bDisabled)) continue;
    if (/^[a-z0-9_]+$/i.test(item.m_strCSSClass || '')) stockClasses[key] = item.m_strCSSClass;
    if (!catalogItems) continue;
    const icons = [...new Set([item.m_strAbilityImage, item.m_strShopIconLarge].filter(Boolean))];
    if (icons.length) stockIcons[key] = icons;
    const tier = /^EModTier_([1-5])$/.exec(item.m_iItemTier)?.[1];
    stockSlotTypes[key] = [tier ? Number(tier) : null, slotCategory[item.m_eItemSlotType] ?? null];
  }
  const categories = {weapon:'isWeapon', vitality:'isArmor', spirit:'isTech'};
  for (const {key, tier, category, disabledOnHeroes = []} of catalogItems ?? []) {
    const actual = stockSlotTypes[key];
    const exclusions = abilities[key]?.m_vecDisabledOnHeroes ?? [];
    if (exclusions.length !== disabledOnHeroes.length || exclusions.some(hero => !disabledOnHeroes.includes(hero))) {
      throw new Error('Hero exclusions changed for ' + key);
    }
    if (!actual || actual[0] !== tier || actual[1] !== categories[category]) {
      throw new Error(`Catalog item ${key} is missing, disabled or changed in installed client`);
    }
  }
  return {stockClasses, stockIcons:catalogItems && stockIcons, stockSlotTypes:catalogItems && stockSlotTypes};
}

async function main() {
  const {values} = parseArgs({options:{
    game:{type:'string'}, compiler:{type:'string'},
    output:{type:'string'}, live:{type:'boolean'}, lite:{type:'boolean'}, 'reference-abilities':{type:'string'},
    'data-dir':{type:'string'}, 'build-dir':{type:'string'},
  }});
  const game = values.game ?? process.env.DEADLOCK_DIR;
  const compiler = values.compiler ?? process.env.DEADLOCK_PANORAMA_COMPILER;
  if (!game || !compiler) throw new Error('Supply --game <Deadlock> and --compiler <modlock.exe>');
  const citadel = join(game, 'game', 'citadel');
  const client = readFileSync(join(citadel, 'steam.inf'), 'utf8').match(/^ClientVersion=(\d+)/m)?.[1];
  const archive = join(citadel, 'pak01_dir.vpk');
  const build = values['build-dir'] ? resolve(values['build-dir']) : join(root, 'mod', 'build', values.live ? 'live-test' : values.lite ? 'lite' : '');
  const dist = values.output ? resolve(values.output) : join(root, 'mod', 'dist');
  const run = (args) => execFileSync(compiler, args, {encoding:'utf8', maxBuffer:40 * 1024 * 1024});
  mkdirSync(build, {recursive:true});
  mkdirSync(dist, {recursive:true});
  const assetList = join(build, 'stock-assets.txt');
  writeFileSync(assetList, run(['vpk','list',archive]), 'utf8');
  let abilities;
  if (values.live && values['reference-abilities']) {
    abilities = JSON.parse(run(['kv3','--archive',archive,'scripts/abilities.vdata_c']));
    const reference = JSON.parse(readFileSync(values['reference-abilities'], 'utf8').replace(/^\uFEFF/, ''));
    if (JSON.stringify(abilities) !== JSON.stringify(reference)) throw new Error('Reference and installed abilities differ');
  }
  const dataDir = values['data-dir'] ? resolve(values['data-dir']) : undefined;
  const {data, files} = await buildPanoramaData({dataDir, assetList, output:build, live:values.live, lite:values.lite});
  const dataClient = String(data.metadata.clientVersion);
  if (dataClient !== client) {
    throw new Error(`Catalog ${data.metadata.clientVersion} and installed client ${client} differ`);
  }
  const ui = join(build, 'engine');
  if (files.engine !== join(ui, scripts, 'engine.js')) throw new Error('Unexpected engine output directory');
  copyFileSync(files.data, join(ui, scripts, 'data.js'));
  const stock = run(['panorama','decompile','--archive',archive,`${layout}.vxml_c`]);
  const target = join(ui, `${layout}.xml`);
  mkdirSync(dirname(target), {recursive:true});
  writeFileSync(target, patchShop(stock, values.lite), 'utf8');
  abilities ??= JSON.parse(run(['kv3','--archive',archive,'scripts/abilities.vdata_c']));
  for (const hero of data.live?.catalog.heroes ?? []) {
    for (const skill of hero.abilities) {
      const current = abilities[skill.key];
      if (!current) throw new Error('Missing ability '+skill.key);
      const movement = current.m_bTooltipShowAsMovementAbility === true ||
        (current.m_AbilityBehaviorsBits ?? '').split(' | ').includes('CITADEL_ABILITY_BEHAVIOR_MOVEMENT');
      if (!!skill.movement !== movement) throw new Error('Movement behavior changed for '+skill.key);
    }
  }
  const {stockClasses, stockIcons, stockSlotTypes} = stockInventory(abilities, (data.live ?? data.lite)?.catalog.items);
  writeFileSync(join(ui, scripts, 'stock-items.js'),
    '$.GetContextPanel().DeadlockCounterStockClasses = ' + JSON.stringify(stockClasses) + ';\n' +
    (stockIcons ? '$.GetContextPanel().DeadlockCounterStockIcons = ' + JSON.stringify(stockIcons) + ';\n' : '') +
    (stockSlotTypes ? '$.GetContextPanel().DeadlockCounterStockSlotTypes = ' + JSON.stringify(stockSlotTypes) + ';\n' : '') +
    '$.GetContextPanel().DeadlockCounterClientVersion = ' + Number(client) + ';\n', 'utf8');
  for (const relative of [`${scripts}/roster.js`,`${scripts}/items.js`,`${scripts}/death-report.js`,`${scripts}/telemetry.js`,`${scripts}/shop.js`,`${styles}/shop.css`]) {
    if (values.lite && /\/death-report\.js$/.test(relative)) continue;
    const path = join(ui, relative);
    mkdirSync(dirname(path), {recursive:true});
    copyFileSync(join(root, 'mod', relative), path);
  }
  const images = join(ui, 'panorama/images/deadlock_counter');
  const templatePath = 'panorama/images/items/vitality/healbane_psd.vtex_c';
  const templates = join(build, 'texture-template');
  run(['vpk','unpack',archive,templates,templatePath]);
  for (const [texture, source] of [
    ['sales-flyer', 'counter-items-sales-050.png'],
    ['case-files', 'counter-items-case-files-050.png'],
  ]) {
    execFileSync('python', ['-B', join(root, 'scripts', 'compile-panorama-background.py'),
      join(root, 'mod/backgrounds/concepts', source), join(images, `${texture}.vtex_c`), join(templates, templatePath)]);
  }
  const output = join(dist, 'Counter Items.vpk');
  run(['panorama','compile','--addon','deadlock_counter','--output',output,ui]);
  console.log(`${output}\n${run(['vpk','list',output]).trim()}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
