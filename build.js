// Builds a single HTML file: dist/ParaLab.html (runs offline).
// Usage: node build.js [--web] [output.html]
const fs = require('fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const v = fs.readFileSync(__dirname + '/VERSION', 'utf8').trim();
const menuVersion = fs.readFileSync(path.join(__dirname, 'device/menu/VERSION'), 'utf8').trim();
const menuBuildTag = Buffer.alloc(32);
menuBuildTag.write('PLBLD:' + v);
const flashVersionSource = fs.readFileSync(path.join(__dirname, 'device/flash-tool/src/version.h'), 'utf8');
const flashRevision = Number(flashVersionSource.match(/^#define FLASH_TOOL_REVISION (0x[0-9a-fA-F]+)u$/m)?.[1]);
if (!Number.isInteger(flashRevision) || flashRevision <= 0 || flashRevision > 0xFFFFFF)
  throw new Error('Invalid Flash Tool version in device/flash-tool/src/version.h');
const flashVersionTag = Buffer.alloc(12);
flashVersionTag.write('PLMLVER1');
flashVersionTag.writeUInt32LE(flashRevision, 8);

function menuBinary(file) {
  const binary = fs.readFileSync(path.join(__dirname, file));
  if (!binary.subarray(-32).equals(menuBuildTag))
    throw new Error(file + ' does not match VERSION; rebuild the menu binary');
  const payload = binary.subarray(0, -32);
  if (!payload.includes(Buffer.from('PLVER:' + menuVersion + '\0')))
    throw new Error(file + ' does not match device/menu/VERSION; rebuild the menu binary');
  return payload;
}

function flashBinary(file) {
  const binary = fs.readFileSync(path.join(__dirname, file));
  if (!binary.includes(flashVersionTag))
    throw new Error(file + ' does not match device/flash-tool/src/version.h; rebuild the Flash Tool');
  return binary;
}
const brandIcon = fs.readFileSync(path.join(__dirname, 'src/paralab-icon.svg'), 'utf8').trim();
let html = fs.readFileSync(__dirname + '/src/index.html', 'utf8')
  .replaceAll('__BRAND_ICON__', 'data:image/svg+xml,' + encodeURIComponent(brandIcon))
  .replace('__STUDIO_LAYOUT__', () => fs.readFileSync(__dirname + '/src/studio.css', 'utf8'));
html = html.replace(/__DEVICE_ART_([a-z-]+)__/g, (_, model) => {
  const data = fs.readFileSync(path.join(__dirname, 'src/art', model + '.webp'));
  return 'data:image/webp;base64,' + data.toString('base64');
});
const translationLicenses = ['LICENSE-zh-patcher-MIT.txt', 'LICENSE-OpenCC-Apache-2.0.txt', 'OFL-Cubic11.txt', 'OFL-FusionPixel.txt'];
html = html.replace('__ZH_LICENSES__', () => translationLicenses.map(file => {
  const notice = fs.readFileSync(path.join(__dirname, 'src/translation', file), 'utf8');
  return '<pre>' + notice.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '</pre>';
}).join(''));
const core = fs.readFileSync(__dirname + '/src/core.js', 'utf8');
const labItems = fs.readFileSync(__dirname + '/src/lab_items.js', 'utf8');
const settings = fs.readFileSync(__dirname + '/src/settings.js', 'utf8');
const homeMenu = fs.readFileSync(__dirname + '/src/home_menu.js', 'utf8');
const myLab = fs.readFileSync(__dirname + '/src/mylab.js', 'utf8');
const myLabScreenScripts = ['grid_fit.js', 'item_fit.js', 'games_fit.js',
  'bubble_fit.js', 'puzzle_fit.js', 'egg_fit.js', 'text_fit.js', 'card_fit.js',
  'panel_fit.js', 'generator_fit.js', 'page_hints.js',
  'simulation_fit.js', 'food_fit.js', 'lab_pan.js',
  'letter_wrap.js', 'craft_wrap.js', 'record_badge.js', 'dialog_wrap.js',
  'tutorial_fit.js', 'screen_support.js'];
let myLabMenu = [...myLabScreenScripts, 'menu.js']
  .map(name => fs.readFileSync(path.join(__dirname, 'src/mylab', name), 'utf8')).join('\n');
myLabMenu = myLabMenu.replace('__MYLAB_KEY_SEARCH_WASM_B64__', fs.readFileSync(path.join(__dirname, 'src/key_search.wasm')).toString('base64'));
for (const [name, file] of Object.entries({
  MENU: 'device/menu/feld-mylab.bin', HOOK: 'device/menu/feld-mylab-hook.bin',
  STUB: 'device/menu/stub_feld_tpl.bin', FLASH: 'device/flash-tool/flashapp-mylab.bin',
  UART_ENTRY: 'device/menu/my-lab-uart-entry.bin', UART_WRITE_APP: 'device/flash-tool/flashapp-mylab-bootstrap.bin',
  SETTINGS_LAYOUT: 'device/menu/my-lab-settings-layout.bin',
  PARADISE_MENU: 'device/menu/feld-mylab-paradise.bin', PARADISE_HOOK: 'device/menu/feld-mylab-paradise-hook.bin',
  PARADISE_FLASH: 'device/flash-tool/flashapp-mylab-paradise.bin', PARADISE_GAME: 'device/menu/my-lab-paradise-game.bin',
})) {
  const binary = (name === 'MENU' || name.endsWith('_MENU')) ? menuBinary(file) :
    file.startsWith('device/flash-tool/') ? flashBinary(file) : fs.readFileSync(path.join(__dirname, file));
  myLabMenu = myLabMenu.replaceAll('__MYLAB_' + name + '_B64__', binary.toString('base64'));
}
const labRelease = fs.readFileSync(__dirname + '/src/lab_release.js', 'utf8')
  .replace("'__LAB_RELEASE_HELPER__'", () => fs.readFileSync(__dirname + '/device/rom-patches/my-lab/helper.json', 'utf8').trim());
const specialFood = fs.readFileSync(__dirname + '/src/special_food.js', 'utf8')
  .replace("'__SPECIAL_FOOD_HELPER__'", () => fs.readFileSync(__dirname + '/device/rom-patches/special-food/helper.json', 'utf8').trim())
  .replace("'__SPECIAL_FOOD_RELEASE__'", () => fs.readFileSync(__dirname + '/device/rom-patches/my-lab/helper.json', 'utf8').trim());
const args = process.argv.slice(2);
const web = args.includes('--web');
const analyticsCard = `<section class="analytics-card" id="analyticsCard" aria-labelledby="analyticsTitle" hidden>
  <h2 id="analyticsTitle" tabindex="-1">
    <span id="analyticsPromptTitle" data-t="Would you share usage statistics?">Would you share usage statistics?</span>
    <span id="analyticsSettingsTitle" data-t="Usage Statistics Settings" hidden>Usage Statistics Settings</span>
  </h2>
  <p data-t="Sharing which features you use helps us decide what to improve in ParaLab."></p>
  <p data-t="If you agree, Google Analytics 4 receives feature activity, ROM editions and built-in item IDs."></p>
  <div class="analytics-actions">
    <button class="btn" id="analyticsDecline" type="button" data-t="Do Not Share">Do Not Share</button>
    <button class="btn" id="analyticsAccept" type="button" data-t="Agree to Share">Agree to Share</button>
  </div>
  <details id="analyticsDetails">
    <summary data-t="Data and Settings">Data and Settings</summary>
    <p data-t="Usage statistics exclude ROM files, save data and filenames. Google Analytics 4 may use cookies to distinguish browsers and visits."></p>
    <p data-t="You can change your choice anytime in Usage Statistics Settings at the bottom of the page."></p>
  </details>
  <button class="btn small" id="analyticsClose" type="button" data-t="Close" hidden>Close</button>
</section>`;
const analyticsSettings = '<button id="analyticsSettings" class="analytics-settings" type="button" aria-controls="analyticsCard" aria-expanded="false" data-t="Usage Statistics Settings">Usage Statistics Settings</button>';
html = html.replace('__ANALYTICS_CARD__', web ? analyticsCard : '')
  .replace('__ANALYTICS_SETTINGS__', web ? analyticsSettings : '')
  .replace('__ANALYTICS_SCRIPT__', () => web
    ? '<script>' + fs.readFileSync(path.join(__dirname, 'src/analytics.js'), 'utf8') + '</script>' : '');
const outputArg = args.find(arg => arg !== '--web');
const output = outputArg ? path.resolve(outputArg) : path.join(__dirname, web ? 'dist/web/index.html' : 'dist/ParaLab.html');
const guideDirectory = path.join(__dirname, 'src/art/guide');
function guideAsset(file) {
  const source = path.join(guideDirectory, file);
  if (web) {
    const target = path.join(path.dirname(output), 'guide', file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    return 'guide/' + file;
  }
  const mime = path.extname(file).slice(1);
  return 'data:image/' + mime + ';base64,' + fs.readFileSync(source).toString('base64');
}
html = html.replace(/__GUIDE_([a-z.-]+)__/g, (_, file) => guideAsset(file));
const localeDirectory = path.join(__dirname, 'src/locales');
const localeFiles = fs.readdirSync(localeDirectory).filter(file => file.endsWith('.json')).sort();
const taskImages = new Set(Array.from(html.matchAll(/data-frame="([a-z.-]+[.]png)"/g), match => match[1]));
const guideFrames = Object.fromEntries(Array.from(taskImages, file => {
  // Device recordings are shared. Website screenshots have a frame in every interface language.
  const deviceFrame = ['entry.png', 'shortcut.png', 'my-lab-uart.png'].includes(file);
  const variants = deviceFrame ? [] : localeFiles.map(localeFile => {
    const locale = path.basename(localeFile, '.json');
    return [locale, guideAsset(locale + '/' + file.replace(/\.png$/, '.webp'))];
  });
  return [file, Object.fromEntries([['en', guideAsset(file)], ...variants])];
}));
// Hosted assets use content names in one shared directory.
const webDirectory = web ? 'catalog' : null;
const { buildCatalog, contentName } = require('./tools/build_catalog.js');
const { config: catalogConfig, assets: catalogAssets } = buildCatalog(__dirname, webDirectory);
const linkRelease = require('./tools/build_link')(__dirname, webDirectory, path.dirname(output));
html = html.replace(/__LINK_SCREEN_(home|catalog|bridge)__/g, (_, screen) =>
    'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, 'assets/paralink/h717', screen + '.png')).toString('base64'))
  .replace(/__LINK_WIRING_(h717|paradise)__/g, (_, device) =>
    'data:image/svg+xml;base64,' + fs.readFileSync(path.join(__dirname, 'assets/paralink', 'wiring-' + device + '.svg')).toString('base64'));
function linkManifest(releases) {
  if (web) return JSON.stringify(releases);
  const payloads = [];
  const manifest = JSON.stringify(releases, (key, value) => {
    if (key !== 'source') return value;
    if (!payloads.includes(value)) payloads.push(value);
    return payloads.indexOf(value);
  }).replace(/"source":(\d+)/g, '"source":payloads[$1]');
  return '(() => { const payloads = ' + JSON.stringify(payloads) + '; return ' + manifest + '; })()';
}
const linkScript = fs.readFileSync(path.join(__dirname, 'src/link.js'), 'utf8')
  .replace('/*__LINK_RELEASE__*/ {}', () => linkManifest(linkRelease));
const featureScripts = {};
function featureScript(key, marker, source) {
  if (/<\/script/i.test(source)) throw new Error(key + ' contains a script end tag');
  new (require('vm').Script)(source, { filename: key + '.js' });
  if (!web) {
    html = html.replace(marker, () => source);
    return;
  }
  const hash = createHash('sha256').update(source).digest();
  const filename = key + '-' + hash.toString('hex').slice(0, 16) + '.js';
  catalogAssets.set(filename, source);
  featureScripts[key] = { url: './' + webDirectory + '/' + filename, integrity: 'sha256-' + hash.toString('base64') };
  html = html.replace('<script>\n' + marker + '\n</script>', '');
}
function combineSources(files) {
  return files.map(file => fs.readFileSync(path.join(__dirname, file), 'utf8')).join('\n');
}
featureScript('textConversion', '__ZH_CONVERTER__', combineSources([
  'src/translation/opencc_data.js', 'src/translation/zh_converter.js',
]));
featureScript('translationFonts', '__ZH_FONTS__', combineSources([
  'src/translation/glyphs_cubic11.js', 'src/translation/glyphs_fusion12.js',
]));
featureScript('myLabMenu', '__MYLAB_MENU__', myLabMenu);
const { arcFiles, arcBuild } = require('./src/core.js');
const foodDirectory = path.join(__dirname, 'device/rom-patches/special-food');
const foodTemplate = fs.readFileSync(path.join(foodDirectory, 'food-item.ARC'));
const [foodData, foodArt] = arcFiles(foodTemplate, 0);
const foodArchives = { 8: foodTemplate.toString('base64') };
// Only the name tables vary. Keep the original item data and artwork for every planet.
for (const [field, planet] of [[7, 'cosmic'], [9, 'tamagotchi']]) {
  const names = fs.readFileSync(path.join(foodDirectory, `food-names-${planet}.ARC`));
  foodArchives[field] = Buffer.from(arcBuild([foodData, foodArt, names])).toString('base64');
}
const relaySetting = process.env.PARALAB_PLAYDATE_RELAY_URL?.trim();
let playdateRelay = '';
if (web && relaySetting) {
  const url = new URL(relaySetting);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('PARALAB_PLAYDATE_RELAY_URL must be an HTTPS origin or an HTTP loopback origin');
  }
  playdateRelay = url.origin;
}
const app = fs.readFileSync(__dirname + '/src/app.js', 'utf8')
  .replace('__PLAYDATE_RELAY_URL__', () => JSON.stringify(playdateRelay))
  .replace('/*__CHANGELOG__*/ []', () => JSON.stringify(require('./src/changelog.json').releases).replaceAll('<', '\\u003c'))
  .replace('/*__LINK_SCRIPT__*/', () => linkScript)
  .replace('/*__GUIDE_FRAMES__*/ {}', () => JSON.stringify(guideFrames))
  .replace('/*__SAVE_EDITOR__*/', () => fs.readFileSync(path.join(__dirname, 'src/save_editor.js'), 'utf8'))
  .replace('__FLASH_TOOL_REVISION__', String(flashRevision))
  .replace('/*__FOOD_ARCHIVES__*/ {}', () => JSON.stringify(foodArchives))
  .replace('/*__COLLECTION_REFERENCE__*/ {}', () => JSON.stringify(require('./src/collection_reference.json')))
  .replace('/*__CATALOG_CONFIG__*/ {}', () => JSON.stringify(catalogConfig).replaceAll('<', '\\u003c'));
const dictionaries = Object.fromEntries(localeFiles.map(file => [
    path.basename(file, '.json'), JSON.parse(fs.readFileSync(path.join(localeDirectory, file), 'utf8')),
  ]));
const localeAssets = {};
if (web) {
  for (const [locale, dictionary] of Object.entries(dictionaries)) {
    const bytes = Buffer.from(JSON.stringify(dictionary));
    const file = contentName('locale-' + locale + '.json', bytes);
    catalogAssets.set(file, bytes);
    localeAssets[locale] = './' + webDirectory + '/' + file;
  }
}
const editionLabels = JSON.parse(fs.readFileSync(path.join(__dirname, 'src/edition_labels.json'), 'utf8'));
const gameTerms = JSON.parse(fs.readFileSync(path.join(__dirname, 'src/game_terms.json'), 'utf8'));
const localeSources = {
  __ROM_LOCALE__: fs.readFileSync(path.join(__dirname, 'src/rom_locale.js'), 'utf8')
    .replace('/*__GAME_TERMS__*/ {}', () => JSON.stringify(gameTerms).replaceAll('<', '\\u003c')),
  __I18N__: fs.readFileSync(path.join(__dirname, 'src/i18n.js'), 'utf8')
    .replace('/*__LOCALE_DICTIONARIES__*/ {}', () => JSON.stringify(web ? {} : dictionaries).replaceAll('<', '\\u003c'))
    .replace('/*__LOCALE_FILES__*/ {}', () => JSON.stringify(localeAssets))
    .replace('/*__FEATURE_SCRIPTS__*/ {}', () => JSON.stringify(featureScripts))
    .replace('/*__EDITION_LABELS__*/ {}', () => JSON.stringify(editionLabels).replaceAll('<', '\\u003c')),
};
for (const [marker, source] of Object.entries(localeSources)) {
  if (/<\/script/i.test(source)) throw new Error(marker + ' contains a script end tag');
  new (require('vm').Script)(source, { filename: marker });
  html = html.replace(marker, () => source);
}
// Preserve ROM compatibility inspection without shipping extra emulator programs.
// No emulator, game, or WAD binary is embedded in ParaLab.
const emu = fs.readFileSync(__dirname + '/src/emu.js', 'utf8');
// Field switch: program and stub template
let feld = fs.readFileSync(__dirname + '/src/feld.js', 'utf8');
{
  const d = (f) => fs.readFileSync(__dirname + '/device/menu/' + f).toString('base64');
  for (const f of ['feld.bin', 'stub_feld_tpl.bin']) if (!fs.existsSync(__dirname + '/device/menu/' + f)) throw new Error('device/menu/' + f + ' is missing');
  feld = feld.replace('__FELD_B64__', menuBinary('device/menu/feld.bin').toString('base64'))
    .replace('__FELD_STUB_B64__', d('stub_feld_tpl.bin'))
    .replace('__FELD_FONT_B64__', Buffer.from(fs.readFileSync(__dirname + '/device/menu/src/feld/font.h', 'utf8')
      .match(/0x[0-9a-f]{2}/gi).map(Number)).toString('base64'))
    .replace('__FELD_TITLE_B64__', Buffer.from(fs.readFileSync(__dirname + '/device/menu/src/feld/title_rows.h', 'utf8')
      .match(/0x[0-9a-f]{2}/gi).map(Number)).toString('base64'))
    .replace('__FELD_CARE_B64__', d('paradise-care.bin'));
  feld = feld.replace('__FELDC_B64__', menuBinary('device/menu/feldc.bin').toString('base64'));
}
// Six fields: helper page (source in device/rom-patches/src)
let six = fs.readFileSync(__dirname + '/src/six.js', 'utf8');
{
  const binary = (name) => fs.readFileSync(__dirname + '/device/rom-patches/' + name + '.bin').toString('base64');
  six = six.replace('__SIX_B64__', binary('six')).replace('__BOOK_B64__', binary('book'))
    .replace('__BOOK_GEN1_B64__', binary('book-gen1')).replace('__BOOK_JADE_B64__', binary('book-jade'));
}
if (six.includes('</script')) throw new Error('script end tag inside source');
const lz4 = fs.readFileSync(__dirname + '/device/rom-patches/experimental-lz4/patch.js', 'utf8')
  .replace("'__LEGACY_LZ4_B64__'", JSON.stringify(fs.readFileSync(__dirname + '/device/rom-patches/experimental-lz4/helper.bin').toString('base64')))
  .replace("'__LEGACY_LZ4_GEN1_B64__'", JSON.stringify(fs.readFileSync(__dirname + '/device/rom-patches/experimental-lz4/helper-gen1.bin').toString('base64')))
  .replace("'__LEGACY_LZ4_JADE_B64__'", JSON.stringify(fs.readFileSync(__dirname + '/device/rom-patches/experimental-lz4/helper-jade.bin').toString('base64')));
const growth = (suffix = '') => fs.readFileSync(__dirname + '/device/rom-patches/experimental-neon/growth' + suffix + '.bin').toString('base64');
const neon = fs.readFileSync(__dirname + '/device/rom-patches/experimental-neon/transplant.js', 'utf8')
  .replace("'__NEON_GROWTH_B64__'", JSON.stringify(growth()))
  .replace("'__NEON_GROWTH_GEN1_B64__'", JSON.stringify(growth('-gen1')))
  .replace("'__NEON_GROWTH_JADE_B64__'", JSON.stringify(growth('-jade')));
for (const [name, source] of [['legacy LZ4', lz4], ['Neon transplant', neon]]) {
  if (source.includes('</script')) throw new Error('script end tag inside ' + name);
  new Function(source);
}
// Flash app for the device tab (our own code, source in device/flash-tool/src)
const flash = fs.readFileSync(__dirname + '/src/flash.js', 'utf8')
  .replace('__FLASH_APP_B64__', flashBinary('device/flash-tool/flashapp.bin').toString('base64'));
// every script must parse (a stray quote in a text broke the whole page once)
{
  const vm = require('vm');
  for (const [n, src] of [['core.js', core], ['lab_items.js', labItems], ['settings.js', settings], ['home_menu.js', homeMenu], ['app.js', app], ['emu.js', emu], ['feld.js', feld], ['six.js', six], ['flash.js', flash], ['saves.js', fs.readFileSync(__dirname + '/src/saves.js', 'utf8')]]) {
    try { new vm.Script(src, { filename: n }); } catch (e) { throw new Error(n + ': ' + e.message); }
  }
}
const saves = fs.readFileSync(__dirname + '/src/saves.js', 'utf8');
const residentBanks = fs.readFileSync(__dirname + '/src/paradise_resident_banks.js', 'utf8')
  .replace('__RESIDENT_BANK_HELPER__', fs.readFileSync(__dirname + '/device/rom-patches/resident-banks/helper.bin').toString('base64'))
  .replace('__RESIDENT_BANK_JADE_HELPER__', fs.readFileSync(__dirname + '/device/rom-patches/resident-banks/helper-jade.bin').toString('base64'));
new (require('vm').Script)(residentBanks, { filename: 'paradise_resident_banks.js' });
const residents = fs.readFileSync(__dirname + '/src/paradise_residents.js', 'utf8');
for (const [name, source] of [['paradise_resident_banks.js', residentBanks], ['paradise_residents.js', residents]]) {
  if (source.includes('</script')) throw new Error(name + ' contains a script end tag');
  new (require('vm').Script)(source, { filename: name });
}
const remotePlaydate = fs.readFileSync(path.join(__dirname, 'src/remote_playdate.js'), 'utf8');
new (require('vm').Script)(remotePlaydate, { filename: 'remote_playdate.js' });
html = html.replace('__REMOTE_PLAYDATE__', () => remotePlaydate);
const visit = fs.readFileSync(__dirname + '/src/visit.js', 'utf8');
if (visit.includes('</script')) throw new Error('script end tag inside source');
new (require('vm').Script)(visit, { filename: 'visit.js' });
new (require('vm').Script)(myLab, { filename: 'mylab.js' });
new (require('vm').Script)(myLabMenu, { filename: 'src/mylab/menu.js' });
if (myLab.includes('</script') || myLabMenu.includes('</script')) throw new Error('script end tag inside source');
if (saves.includes('</script')) throw new Error('script end tag inside source');
if (flash.includes('</script')) throw new Error('script end tag inside source');
if (feld.includes('</script')) throw new Error('script end tag inside source');
if (core.includes('</script') || app.includes('</script') || emu.includes('</script')) throw new Error('script end tag inside source');
if (labItems.includes('</script')) throw new Error('lab_items.js contains a script end tag');
html = html.replace('__LAB_ITEMS__', () => labItems);
html = html.replace('__CORE__', () => core).replace('__SETTINGS__', () => settings).replace('__HOME_MENU__', () => homeMenu).replace('__LAB_RELEASE__', () => labRelease).replace('__EMU__', () => emu).replace('__FELD__', () => feld).replace('__SIX__', () => six).replace('__LEGACY_LZ4__', () => lz4).replace('__NEON_TRANSPLANT__', () => neon).replace('__SPECIAL_FOOD__', () => specialFood).replace('__FLASH__', () => flash).replace('__SAVES__', () => saves).replace('__RESIDENTS__', () => residents).replace('__RESIDENT_BANKS__', () => residentBanks).replace('__VISIT__', () => visit).replace('__MYLAB__', () => myLab).replace('__MYLAB_MENU__', () => myLabMenu).replace('__APP__', () => app).split('__VERSION__').join('v' + v);
if (web) {
  const scriptHashes = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/gi), match =>
    "'sha256-" + createHash('sha256').update(match[1].replaceAll('\r\n', '\n')).digest('base64') + "'");
  const turnstile = 'https://challenges.cloudflare.com';
  const tags = 'https://www.googletagmanager.com https://tagmanager.google.com';
  const analytics = 'https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com';
  const relay = playdateRelay ? ' ' + playdateRelay + ' ' + playdateRelay.replace(/^http/, 'ws') : '';
  const policy = [
    "default-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "script-src 'self' 'wasm-unsafe-eval' " + scriptHashes.join(' ') + ' ' + turnstile + ' ' + tags,
    "style-src 'self' 'unsafe-inline'",
    "worker-src 'self' blob:",
    "img-src 'self' data: blob: https://tamagotchi-official.com " + analytics,
    "frame-src " + turnstile,
    "connect-src 'self' " + turnstile + ' ' + analytics + relay,
  ].join('; ');
  html = html.replace('<meta charset="utf-8">', () =>
    '<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="' + policy + '">\n' +
    '<meta name="referrer" content="no-referrer">');
}
fs.mkdirSync(path.dirname(output), { recursive: true });
if (web) {
  const directory = path.join(path.dirname(output), webDirectory);
  fs.mkdirSync(directory, { recursive: true });
  for (const [filename, bytes] of catalogAssets) fs.writeFileSync(path.join(directory, filename), bytes);
}
// Preserve the file timestamp when the source and embedded assets have not changed.
if (!fs.existsSync(output) || fs.readFileSync(output, 'utf8') !== html) fs.writeFileSync(output, html);
console.log(output, Buffer.byteLength(html), 'bytes, version', v);
