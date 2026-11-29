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

export function patchShop(text) {
  if (/<scripts>|DeadlockCounterPanel/.test(text)) throw new Error('Expected the stock shop layout');
  text = replaceOnce(text, '</styles>',
    '<include src="s2r://panorama/styles/citadel_shop_mod_view.vcss" />\n\t\t' +
    `<include src="s2r://${styles}/shop.vcss" />\n\t</styles>\n\t<scripts>\n` +
    ['data','engine','roster','stock-items','items','death-report','shop'].map(name => `\t\t<include src="s2r://${scripts}/${name}.vjs" />`).join('\n') + '\n\t</scripts>');
  const nav = `\n\t\t\t\t\t\t<Panel id="DeadlockCounterNav" class="NavigationButton" onmouseactivate="DeadlockCounterOpen()" onmouseover="CitadelUIShowTextTooltip( 'Контрпредметы' )" onmouseout="CitadelUIHideTextTooltip()">\n` +
    ['Background','EdgeOverlay','Icon'].map(name => `\t\t\t\t\t\t\t<Panel class="ShopNavigationTab ShopNavigationTab${name}" />`).join('\n') + '\n\t\t\t\t\t\t</Panel>';
  text = replaceOnce(text, /(\n\s*<\/Panel>\s*)(<Panel id="ShopModListsContainer")/, `${nav}$1$2`);
  text = replaceOnce(text, /(<CitadelShopFilters id="ShopFilters"\s*\/>)/, '$1\n\t\t\t\t\t\t<Panel id="DeadlockCounterPanel" />');
  return text;
}

async function main() {
  const {values} = parseArgs({options:{
    game:{type:'string'}, compiler:{type:'string'}, 'data-only':{type:'boolean'},
    output:{type:'string'}, catalogue:{type:'string'}, live:{type:'boolean'}, 'reference-abilities':{type:'string'},
    'data-dir':{type:'string'}, 'build-dir':{type:'string'},
  }});
  const game = values.game ?? process.env.DEADLOCK_DIR;
  const compiler = values.compiler ?? process.env.DEADLOCK_PANORAMA_COMPILER;
  if (!game || !compiler) throw new Error('Supply --game <Deadlock> and --compiler <modlock.exe>');
  const citadel = join(game, 'game', 'citadel');
  const client = readFileSync(join(citadel, 'steam.inf'), 'utf8').match(/^ClientVersion=(\d+)/m)?.[1];
  const archive = join(citadel, 'pak01_dir.vpk');
  const build = values['build-dir'] ? resolve(values['build-dir']) : join(root, 'mod', 'build', values.live ? 'live-test' : '');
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
  const {data, files} = await buildPanoramaData({dataDir, assetList, output:build, live:values.live, verifiedClient:abilities ? Number(client) : undefined});
  const dataClient = String(data.metadata.clientVersion);
  // Local 6860 and 6864 abilities.vdata snapshots contain identical gameplay definitions.
  if (dataClient !== client && !(dataClient === '6860' && client === '6864')) {
    throw new Error(`Catalog ${data.metadata.clientVersion} and installed client ${client} differ`);
  }
  const compile = (directory, name, addon) => {
    const output = join(dist, name);
    run(['panorama','compile','--addon',addon,'--output',output,join(build, directory)]);
    console.log(`${output}\n${run(['vpk','list',output]).trim()}`);
  };
  compile('data', 'Counter Items - Data.vpk', 'deadlock_counter_data');
  if (values['data-only']) return;

  const ui = join(build, 'engine');
  const stock = run(['panorama','decompile','--archive',archive,`${layout}.vxml_c`]);
  const target = join(ui, `${layout}.xml`);
  mkdirSync(dirname(target), {recursive:true});
  writeFileSync(target, patchShop(stock), 'utf8');
  abilities ??= JSON.parse(run(['kv3','--archive',archive,'scripts/abilities.vdata_c']));
  const stockClasses = Object.fromEntries(Object.entries(abilities)
    .filter(([key, item]) => /^upgrade_[a-z0-9_]+$/.test(key) &&
      /^[a-z0-9_]+$/i.test(item.m_strCSSClass || ''))
    .map(([key, item]) => [key, item.m_strCSSClass]));
  const stockIcons = values.live ? Object.fromEntries(Object.entries(abilities)
    .filter(([key, item]) => /^upgrade_[a-z0-9_]+$/.test(key) && (item.m_strAbilityImage || item.m_strShopIconLarge))
    .map(([key, item]) => [key, [item.m_strAbilityImage, item.m_strShopIconLarge].filter(Boolean)])) : null;
  writeFileSync(join(ui, scripts, 'stock-items.js'),
    '$.GetContextPanel().DeadlockCounterStockClasses = ' + JSON.stringify(stockClasses) + ';\n' +
    (stockIcons ? '$.GetContextPanel().DeadlockCounterStockIcons = ' + JSON.stringify(stockIcons) + ';\n' : '') +
    '$.GetContextPanel().DeadlockCounterClientVersion = ' + Number(client) + ';\n', 'utf8');
  for (const relative of [`${scripts}/roster.js`,`${scripts}/items.js`,`${scripts}/death-report.js`,`${scripts}/shop.js`,`${styles}/shop.css`]) {
    const path = join(ui, relative);
    mkdirSync(dirname(path), {recursive:true});
    copyFileSync(join(root, 'mod', relative), path);
  }
  if (files.engine !== join(ui, scripts, 'engine.js')) throw new Error('Unexpected engine output directory');
  const source = values.catalogue ? resolve(values.catalogue) :
    join(root, 'mod/backgrounds/concepts/compass-02-sale-circular-sage.png');
  const images = join(ui, 'panorama/images/deadlock_counter');
  const templatePath = 'panorama/images/items/vitality/healbane_psd.vtex_c';
  const templates = join(build, 'texture-template');
  run(['vpk','unpack',archive,templates,templatePath]);
  for (const [name, artwork] of [
    ['catalogue', source],
    ['case-files', join(root, 'mod/backgrounds/concepts/hero-01-case-files-sage.png')],
  ]) {
    execFileSync('python', ['-B', join(root, 'scripts', 'compile-panorama-background.py'),
      artwork, join(images, `${name}.vtex_c`), join(templates, templatePath)]);
  }
  compile('engine', 'Counter Items - UI.vpk', 'deadlock_counter');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
