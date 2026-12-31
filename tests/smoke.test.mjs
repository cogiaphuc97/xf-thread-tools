// Smoke: the BUILT bundle is the deliverable — it must stay a valid single
// userscript with the UMD tail intact and the runtime guard inert under Node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const bundlePath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'xf-thread-tools.user.js');

// Copy lock (0.31): sentences that leaked an internal id or broke the
// panel's capitalization rule must not come back.
test('bundle copy lock: no leaked ids, no lowercase settings labels', () => {
  const text = readFileSync(bundlePath, 'utf8');
  for (const bad of [
    "Download the ' + panelSubTab", "'No ' + panelSubTab", "'from album'", 'search/filters', "'context: '", "'no posts cached yet",
    "'fetch delay (ms)'", "'render chunk'", "'panel row cap (Links)'", "'auto fetch on load (1/0)'", "'force animations (1/0)'",
    "'base path override", "'gofile salt", "'⚡ Sort by reactions'",
    // icon lock (0.32): no text glyph may stand in for an icon
    '⚡', '↻', '■', '▶', '⤒', '⤓', '➤', '⚙', '📁', '✓', '✗', '✕', '▾', '‹', '›', '▍', '＋', '↕', '⚠', '⬇',
    "'] - ' + albumDisplayName"
  ]) {
    assert.ok(!text.includes(bad), 'bundle still contains: ' + bad);
  }
  for (const good of ['Tóm tắt', 'Bài nổi bật', "'From an album'", "'No links match your search or filters.'", "'Gofile salt (website-token override)'",
    "'Sort by Reactions'", 'Lucide', 'function uiIcon']) {
    assert.ok(text.includes(good), 'bundle lost: ' + good);
  }
});

test('bundle is a userscript with current version header', () => {
  const text = readFileSync(bundlePath, 'utf8');
  assert.ok(text.startsWith('// ==UserScript=='), 'meta header first');
  assert.match(text, /@version\s+0\.54\.0/);
  // 0.28.2: gofile albums default-on — the shipped default must carry the host
  assert.match(text, /albumHosts:\s*\['gofile\.io'\]/);
  assert.match(text, /@grant\s+GM_xmlhttpRequest/);
  // media CDNs are arbitrary hosts: Tampermonkey refuses GM_xmlhttpRequest
  // unless the connect list allows them (0.45.1)
  assert.match(text, /@connect\s+\*/);
});

test('bundle passes node --check', () => {
  execFileSync('node', ['--check', bundlePath]);
});

test('UMD export exposes every pure function and limit constant (bundle equivalence)', () => {
  const api = require(bundlePath);
  // src/ pure modules export 192 symbols; the UMD tail re-exports 112 of them
  // (the module-tested set: functions + the pure numeric limit constants).
  // Config objects/keys (TK_DEFAULT_SETTINGS, TK_SETTINGS_KEY) stay unexported
  // so every non-constant export remains callable. The tail is the authority.
  const names = Object.keys(api);
  assert.equal(names.length, 112, `expected 112 UMD exports, got ${names.length}`);
  const constants = {
    ALBUM_WALK_MAX_IDS: 200,
    ALBUM_WALK_MAX_REQUESTS: 400,
    ALBUM_WALK_MAX_PAGES: 10,
    ZIP_MAX_ENTRIES: 0xFFFF,
    ZIP_MAX_ARCHIVE: 0xFFFFFFFF,
    ZIP_HEADROOM: 65536,
    ZIP_MAX_FILE_BYTES: 0xFFFFFFFF - 65536,
    TK_SCAN_MAX_POSTS: 10000,
    TK_SCAN_MAX_ITEMS: 100000,
    TK_SCAN_MAX_ITEMS_PER_POST: 100
  };
  for (const n of names) {
    if (Object.prototype.hasOwnProperty.call(constants, n)) assert.equal(api[n], constants[n], `${n} value`);
    else assert.equal(typeof api[n], 'function', `${n} not a function`);
  }
  for (const n of Object.keys(constants)) assert.ok(Object.prototype.hasOwnProperty.call(api, n), `UMD export missing ${n}`);
  for (const n of ['threadKeyFor', 'pageFromPathname', 'safeDecodeRouteSeg', 'normalizeAlbumHosts',
    'hideUnlockLeavesReaction', 'isRepliesResultPage', 'looksLikeHtmlErrorPage', 'albumResultState',
    'boundAlbumWalk', 'zipMaxEntrySize', 'zipLimitError',
    'tkSettings', 'tkRouteKind', 'tkRouteInfo', 'tkParseRehydration', 'tkParseItemListResponse',
    'tkParseDetailResponse', 'tkClassifyStatus', 'tkNormalizeItemStruct', 'tkPickBestVideo',
    'tkPickBestImage', 'tkPickPreview', 'tkMergePosts', 'tkFlattenItems', 'tkScanCapReached',
    'tkBuildDownloadJobs', 'tkZipName']) {
    assert.equal(typeof api[n], 'function', `UMD export missing function ${n}`);
  }
  assert.equal(api.tkRouteKind('/@probeuser'), 'profile', 'UMD TikTok route helper is callable');
  assert.equal(Object.prototype.hasOwnProperty.call(api, 'TK_DEFAULT_SETTINGS'), false, 'config objects stay out of UMD');
  assert.equal(Object.prototype.hasOwnProperty.call(api, 'TK_SETTINGS_KEY'), false, 'config keys stay out of UMD');
});

test('manifest symbols match the pure module exports exactly', () => {
  const M = JSON.parse(readFileSync(new URL('../scripts/modules.json', import.meta.url), 'utf8'));
  assert.equal(M.pureModules.length, 14);
  let total = 0;
  for (const m of M.pureModules) {
    const text = readFileSync(new URL('../' + m.file, import.meta.url), 'utf8');
    const exp = [...text.matchAll(/^export\s+(?:function|const)\s+(\w+)/gm)].map((x) => x[1]);
    assert.equal(new Set(m.symbols).size, m.symbols.length, m.name + ' manifest has duplicate symbols');
    assert.deepEqual([...m.symbols].sort(), [...exp].sort(), m.name + ' manifest symbols out of sync with exports');
    total += exp.length;
  }
  assert.equal(total, 192);
});

test('platform manifest: TikTok placeholders before rt-boot and hostless generic matches', () => {
  const M = JSON.parse(readFileSync(new URL('../scripts/modules.json', import.meta.url), 'utf8'));
  const names = M.runtimeFragments.map((m) => m.name);
  const bootAt = names.indexOf('rt-boot');
  assert.ok(bootAt > 0, 'rt-boot fragment registered');
  assert.deepEqual(names.slice(bootAt - 4, bootAt), ['rt-tk-scan', 'rt-tk-ui', 'rt-tk-download', 'rt-tk-boot']);
  const tk = M.pureModules.find((m) => m.name === 'tiktok');
  assert.ok(tk && tk.file === 'src/tiktok.mjs', 'tiktok pure module registered');
  const meta = readFileSync(new URL('../src/shell/meta.js', import.meta.url), 'utf8');
  const matches = meta.split('\n').filter((l) => /^\/\/ @match\s+/.test(l));
  for (const pat of ['*://*/@*', '*://*/t/*', '*://*/embed/v2/*', '*://*/embed/@*']) {
    assert.ok(matches.some((l) => l.trim() === '// @match        ' + pat), 'meta missing @match ' + pat);
  }
  for (const l of matches) assert.match(l, /^\/\/ @match\s+\*:\/\/\*\/\S+$/, 'match must stay hostless: ' + l);
  assert.match(meta, /^\/\/ @grant\s+unsafeWindow$/m);
  assert.match(meta, /^\/\/ @version\s+0\.54\.0$/m);
  assert.match(meta, /^\/\/ @grant\s+unsafeWindow$/m);
  const desc = meta.split('\n').find((l) => l.startsWith('// @description'));
  assert.ok(desc && /XenForo/i.test(desc) && /TikTok/i.test(desc), 'description names both platforms');
  assert.ok(!/https?:\/\/|[a-z0-9-]+\.(?:com|net|org|io|tv|cc)\b/i.test(desc), 'description carries a hostname');
});

test('runtime guard stays inert under Node (require touches no DOM)', () => {
  // require() above already evaluated the whole bundle; document is undefined
  // here — if any runtime code had run outside the guard it would have thrown.
  assert.equal(typeof globalThis.document, 'undefined');
});

test('bundle carries both platform boot paths and stays DOM-free at require time (0.54.0)', () => {
  const text = readFileSync(bundlePath, 'utf8');
  assert.match(text, /XFT_PAGE === 'tk'/, 'TikTok dispatch path present');
  assert.match(text, /__UNIVERSAL_DATA_FOR_REHYDRATION__/, 'TikTok marker check present');
  assert.match(text, /__FRONTITY_CONNECT_STATE__/, 'TikTok frontity marker check present');
  assert.match(text, /function initTikTok\(\)/, 'TikTok boot entry present');
  assert.match(text, /function main\(\)/, 'XenForo main body present');
  const api = require(bundlePath);
  assert.equal(typeof api.tkRouteKind, 'function');
  assert.equal(typeof globalThis.document, 'undefined');
});

test('TikTok runtime fragments follow the component contract (no createElement/innerHTML/inline styles/native selects)', () => {
  const dir = path.join(SRC);
  const files = require('fs').readdirSync(dir).filter((f) => /^rt-tk-.*\.js$/.test(f));
  assert.equal(files.length, 4, 'expected four TikTok runtime fragments');
  for (const f of files) {
    const text = readFileSync(path.join(SRC, f), 'utf8');
    assert.ok(!/document\.createElement\b/.test(text), f + ' creates DOM directly');
    assert.ok(!/\.innerHTML\s*=/.test(text), f + ' writes innerHTML');
    assert.ok(!/\.style\.(?:[a-zA-Z]+\s*=[^=]|(?:set|remove)Property\(|cssText\s*=[^=]|\[)/.test(text), f + ' writes an inline style');
    assert.ok(!/createElement\(\s*['"]select['"]\s*\)/.test(text), f + ' creates a native select');
  }
});

// Font lock (0.33): the panel font is embedded, so the UI never depends on
// what the host page or the OS has installed, and never requests a font.
test('bundle embeds Figtree + JetBrains Mono as data URIs and names them XFT Figtree / XFT JetBrains Mono', () => {
  const text = readFileSync(bundlePath, 'utf8');
  assert.equal((text.match(/@font-face\{font-family:"XFT Figtree"/g) || []).length, 2);
  assert.equal((text.match(/@font-face\{font-family:"XFT JetBrains Mono"/g) || []).length, 2);
  assert.equal((text.match(/src:url\(data:font\/woff2;base64,/g) || []).length, 4);
  assert.ok(!/fonts\.g(?:oogleapis|static)\.com/.test(text), 'bundle must not reference a font CDN');
  assert.ok(text.includes('SIL Open Font License'), 'OFL notice must travel with the fonts');
});

// ---- component folder (0.34): src/ui/CLAUDE.md describes the contract ----
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const read = (p) => readFileSync(path.join(SRC, p), 'utf8');
const listFragments = () => {
  const dir = path.join(SRC);
  return require('fs').readdirSync(dir).filter((f) => /^rt-.*\.js$/.test(f)).map((f) => [f, read(f)])
    .concat([['ui/rt-ui.js', read('ui/rt-ui.js')], ['ui/rt-uicss.js', read('ui/rt-uicss.js')]]);
};

test('component contract: the seven primitives are hoisted functions in src/ui/rt-ui.js, registered after rt-icons', () => {
  const ui = read('ui/rt-ui.js');
  for (const name of ['uiEl', 'uiIcon', 'uiSpinner', 'uiText', 'uiBadge', 'uiButton', 'uiLayout']) {
    assert.match(ui, new RegExp('^\\s*function ' + name + '\\(', 'm'), name + ' must be a hoisted function');
  }
  // no const arrow helpers: sibling fragments only see hoisted functions
  assert.ok(!/^\s*const ui\w+\s*=\s*\(/m.test(ui), 'no const-arrow ui helpers');
  const M = JSON.parse(readFileSync(path.join(SRC, '..', 'scripts', 'modules.json'), 'utf8')).runtimeFragments.map((m) => m.name);
  const icons = M.indexOf('rt-icons'), uiAt = M.indexOf('rt-ui'), css = M.indexOf('rt-uicss');
  assert.ok(icons >= 0 && uiAt === icons + 1, 'rt-ui comes right after rt-icons');
  assert.ok(css > uiAt, 'rt-uicss registered after rt-ui');
  assert.equal(M.indexOf('rt-viewstate') > uiAt, true, 'consumers come after rt-ui');
  const bundle = readFileSync(bundlePath, 'utf8');
  assert.ok(!bundle.includes('function mkBtn'), 'bundle must not contain mkBtn (AC-1)');
});

test('every button is a uiButton: createElement(\'button\') only in src/ui/rt-ui.js; no mkBtn left (AC-1, AC-2)', () => {
  for (const [f, text] of listFragments()) {
    assert.ok(!/\bmkBtn\b/.test(text), f + ' still mentions mkBtn');
    if (f !== 'ui/rt-ui.js') assert.ok(!/createElement\(\s*['"]button['"]\s*\)/.test(text), f + ' creates a <button> outside rt-ui.js');
  }
});

test('stylesheet lives in src/ui/rt-uicss.js with the three host-defence rules verbatim (AC-0c)', () => {
  const css = read('ui/rt-uicss.js'), boot = read('rt-boot.js');
  assert.match(css, /function uiCss\(\)\s*\{\s*return \[/);
  for (const rule of [
    'svg.xft-i,svg.xft-i *{fill:none!important;stroke:currentColor!important;stroke-width:2!important;stroke-linecap:round!important;stroke-linejoin:round!important;vector-effect:none!important}',
    '#xft-panel button,#xft-panel input,#xft-panel select,#xft-panel textarea,#xft-viewer button,#xft-viewer select{font-family:inherit !important}',
    '#xft-panel [hidden],#xft-viewer [hidden],#xft-edge-btn[hidden],[class^="xft-"][hidden],[class*=" xft-"][hidden]{display:none!important}'
  ]) assert.ok(css.includes(rule), 'defensive rule changed or missing: ' + rule.slice(0, 40));
  assert.ok(!/\.xft-[a-z-]+[{,:\[\s]/.test(boot), 'rt-boot.js must hold no .xft- class selector');
  assert.ok(!css.includes("'.xft-jumps"), 'the .xft-jumps wrapper rules are gone');
});

// 0.35.0 (AC-7): form and navigation controls are created only by the
// component folder; the native select is gone from the whole source tree
test('every input, textarea, label, details, summary and button comes from src/ui/rt-ui.js; no <select>/<option> is created anywhere (AC-7)', () => {
  for (const [f, text] of listFragments()) {
    if (f !== 'ui/rt-ui.js') {
      for (const tag of ['input', 'textarea', 'label', 'details', 'summary', 'button']) {
        assert.ok(!new RegExp("createElement\\(\\s*['\"]" + tag + "['\"]\\s*\\)").test(text), f + ' creates a <' + tag + '> outside rt-ui.js');
      }
    }
    assert.ok(!/createElement\(\s*['"]select['"]\s*\)/.test(text), f + ' creates a <select>');
    assert.ok(!/createElement\(\s*['"]option['"]\s*\)/.test(text), f + ' creates an <option>');
  }
  const bundle = readFileSync(bundlePath, 'utf8');
  assert.ok(!/createElement\(\s*['"]select['"]\s*\)/.test(bundle), 'bundle creates a <select>');
  assert.ok(!/createElement\(\s*['"]option['"]\s*\)/.test(bundle), 'bundle creates an <option>');
});

// 0.37.0 (AC-23b) + 0.38.0: the content migration and the surface migration
// — every file creates its DOM only through src/ui/rt-ui.js, apart from the
// allowed sites below with their exact counts. The stage-6 files (page
// widgets, the download save anchor, the thumb canvas) are listed until
// their stage; a new site anywhere else fails here
const CREATE_ALLOWED = {
  'rt-boot.js': 1,        // the one <style> injection
  'rt-download.js': 1,    // the <a> of a save (a download click target, not UI)
  'rt-thumbcache.js': 1   // the OffscreenCanvas fallback canvas (media, not UI)
};
test('element creation: document.createElement only in src/ui/rt-ui.js and the allowed sites, with exact counts (AC-23b, AC-30)', () => {
  const seen = {};
  for (const [f, text] of listFragments()) {
    const n = (text.match(/document\.createElement\b/g) || []).length;
    if (n) seen[f] = n;
    if (f === 'ui/rt-ui.js') { assert.ok(n >= 1, 'rt-ui.js is the creation site'); continue; }
    if (f === 'rt-boot.js') { assert.match(text, /createElement\('style'\)/); }
    assert.equal(n, CREATE_ALLOWED[f] || 0, f + ' calls document.createElement ' + n + ' times (allowed: ' + (CREATE_ALLOWED[f] || 0) + ')');
  }
  for (const f of Object.keys(CREATE_ALLOWED)) assert.equal(seen[f], CREATE_ALLOWED[f], 'allow-list is stale for ' + f + ': found ' + (seen[f] || 0));
  // the one named exception: the SVG namespace call in the icon component
  // (an SVG element cannot come from uiEl, which calls createElement)
  const ns = {};
  for (const [f, text] of listFragments()) { const n = (text.match(/createElementNS\(/g) || []).length; if (n) ns[f] = n; }
  assert.deepEqual(ns, { 'ui/rt-ui.js': 1 }, 'createElementNS belongs to uiIcon in rt-ui.js only');
  // the builders the stories moved are gone from the fragments (rt-ui.js
  // only names the old one in a comment)
  for (const [f, text] of listFragments()) if (f !== 'ui/rt-ui.js') assert.ok(!/\bbuildMediaEl\b|\bfaviconFor\b|\bmdRenderInto\b|\bmdInlineInto\b/.test(text), f + ' still names a builder that moved into rt-ui.js');
  const bundle = readFileSync(bundlePath, 'utf8');
  assert.ok(!/function buildMediaEl|\bfaviconFor\b/.test(bundle), 'bundle still holds buildMediaEl / faviconFor');
});

// 0.38.0 (AC-25, AC-27, AC-28): the surfaces and the AI tab are
// component-built and written through ui() only: no innerHTML, no class /
// text / hidden write on the migrated handles, the markdown renderer lives
// in rt-ui.js
test('surfaces and AI tab: panel, viewer and settings are uiSurface, the header texts uiText, the AI log uiMessage + uiRichText, the bar uiComposer; no innerHTML, no direct write on the migrated handles (AC-25, AC-27, AC-28)', () => {
  const panel = read('rt-panel.js'), chrome = read('rt-chrome.js'), sv = read('rt-settingsview.js'), ai = read('rt-aitab.js'), render = read('rt-render.js'), ui = read('ui/rt-ui.js');
  assert.match(panel, /panel = uiSurface\(\{ kind: 'panel' \}\)/);
  assert.match(panel, /panel\.ui\(\{ open \}\)/);
  assert.match(panel, /progressSpinEl = uiSpinner\(\{ hidden: true \}\)/);
  assert.match(panel, /title = uiText\(\{ className: 'xft-title', value: 'xf-thread-tools' \}\)/);
  assert.match(panel, /panelCountEl = uiText\(\{ className: 'xft-count', value: '0 items' \}\)/);
  assert.match(panel, /settingsView\.ui\(\{ open: settingsView\.hidden \}\)/);
  assert.match(chrome, /v = uiSurface\(\{ kind: 'viewer' \}\)/);
  assert.match(chrome, /v\.ui\(\{ open: instant \? 'instant' : false \}\)/);
  assert.match(chrome, /progressSpinEl\.ui\(\{ hidden: !busy \}\)/);
  assert.match(sv, /uiSurface\(\{ kind: 'settings' \}\)/);
  assert.match(sv, /wrap\.ui\(\{ open: 'instant' \}\)/);
  assert.match(ai, /aiCtxEl = uiText\(\{ className: 'xft-ai-ctx'/);
  assert.match(ai, /aiComposerEl = uiComposer\(\{/);
  assert.ok((ai.match(/uiMessage\(\{/g) || []).length >= 3, 'the bubbles are uiMessage');
  assert.ok((ai.match(/uiRichText\(null, mdParse\(/g) || []).length >= 2, 'completed assistant content goes through uiRichText');
  assert.match(ai, /aiPaintStream\(\)/); // pending streams plain text; markdown renders once on completion
  assert.match(ai, /aiPendEl\.ui\(\{ children: aiVisibleAnswer\(aiChat\.streamText\) \|\| '…', caret: true \}\)/);
  assert.match(ai, /uiMessage\(\{ role: 'pending'/); // its caret is the uiCaret inside uiMessage
  // the renderer is in rt-ui.js and nowhere else; its tag set is the base set
  assert.match(ui, /function uiRichText\(target, blocks\)/);
  assert.match(ui, /function mdRenderInto\(/);
  for (const [f, text] of [['rt-panel.js', panel], ['rt-chrome.js', chrome], ['rt-settingsview.js', sv], ['rt-aitab.js', ai], ['rt-render.js', render]]) {
    assert.ok(!/\.innerHTML\s*=/.test(text), f + ' writes innerHTML');
  }
  const tags = [...ui.slice(ui.indexOf('function mdInlineInto'), ui.indexOf('function uiComposer')).matchAll(/tag: '([a-z0-9]+)'/g)].map((m) => m[1]);
  for (const t of ['hr', 'pre', 'code', 'blockquote', 'li', 'p', 'strong', 'em', 'a', 'br']) assert.ok(tags.includes(t), 'renderer lost <' + t + '>');
  assert.match(ui, /uiEl\(\{ tag: b\.t \}\)/); // ul / ol
  assert.match(ui, /tag: 'h' \+ Math\.min\(4, Math\.max\(2, b\.level\)\)/);
  assert.ok(!/innerHTML/.test(ui.slice(ui.indexOf('function mdInlineInto'), ui.indexOf('function uiComposer'))), 'renderer touches innerHTML');
  // every later write on a migrated handle is a patch
  for (const [f, text] of [['rt-panel.js', panel], ['rt-chrome.js', chrome], ['rt-settingsview.js', sv], ['rt-aitab.js', ai], ['rt-render.js', render]]) {
    for (const v of ['progressEl', 'progressTextEl', 'progressSpinEl', 'panelCountEl', 'aiCtxEl', 'aiInputEl', 'aiComposerEl', 'linksBarEl', 'settingsView', 'panel']) {
      assert.ok(!new RegExp('\\b' + v + '\\s*\\.\\s*(textContent|className|innerHTML)\\s*=|\\b' + v + '\\s*\\.\\s*hidden\\s*=|\\b' + v + '\\s*\\.\\s*classList\\.(add|remove|toggle)\\(').test(text), f + ' writes ' + v + ' outside ui()');
    }
  }
  assert.ok(!/settingsCloseTimer/.test(panel), 'the settings close timer lives in uiSurface now');
});

// 0.37.0 (R19 / L6): every component function in src/ui/rt-ui.js has a row
// in src/ui/CLAUDE.md (props exactly as built); the probes reach each one
// through the test hook
test('every component in src/ui/rt-ui.js is documented in src/ui/CLAUDE.md and exposed on the test hook (R19)', () => {
  const ui = read('ui/rt-ui.js');
  // internal helpers (creation, attribute writes, tone classes, icon+text slot) are not components
  const HELPERS = ['uiAppend', 'uiSetAttrs', 'uiToneClasses', 'uiIconText'];
  const names = [...ui.matchAll(/^\s*function (ui[A-Z]\w*)\(/gm)].map((m) => m[1]).filter((n) => !HELPERS.includes(n));
  for (const must of ['uiTextInput', 'uiTextArea', 'uiCheckbox', 'uiField', 'uiCollapsible', 'uiTabs', 'uiMenu', 'uiEdgeTab']) assert.ok(names.includes(must), must + ' missing');
  const guidePath = path.join(SRC, 'ui', 'CLAUDE.md');
  if (!require('fs').existsSync(guidePath)) { console.log('NOTE: src/ui/CLAUDE.md is absent on this clone (it is never committed), so the guide lock (R19 / AC-33b) is not checked here'); return; }
  const guide = readFileSync(guidePath, 'utf8');
  for (const n of names) assert.ok(new RegExp('\\| `' + n + '` \\|').test(guide), n + ' has no row in src/ui/CLAUDE.md');
  const hook = ui.match(/window\.__XFT_UI_FOR_TESTS = \{([^}]*)\}/)[1];
  for (const n of names) assert.ok(hook.includes(n), n + ' not on window.__XFT_UI_FOR_TESTS');
});

// 0.36.0 (AC-14, AC-15, AC-16): the download dashboard is component-built
// and written through ui() only; rt-download.js holds no inline style write
test('download dashboard: every write is a ui() patch, setStat / setStatIcon are gone, no .style. write in src/rt-download.js (AC-14, AC-15, AC-16)', () => {
  const dl = read('rt-download.js'), panel = read('rt-panel.js'), render = read('rt-render.js'), aitab = read('rt-aitab.js');
  const bundle = readFileSync(bundlePath, 'utf8');
  assert.ok(!/setStatIcon|\bsetStat\b/.test(dl), 'rt-download.js still holds a setStat helper');
  assert.ok(!/function setStat/.test(bundle), 'bundle still holds setStat');
  assert.ok(!/\.style\s*\./.test(dl), 'rt-download.js still writes an inline style');
  assert.ok(!/_(rowName|rowFill|rowPct|rowMeta)\b/.test(dl), 'a per-node row cache survived (the row is one uiProgressRow now)');
  // the five dashboard handles: never written outside ui(), each patched
  for (const v of ['dlFillEl', 'dlPctEl', 'dlSpdEl', 'dlNameEl', 'dlStatsEl']) {
    assert.ok(!new RegExp(v + '\\s*\\.\\s*(style|textContent|title|className|classList|hidden|innerHTML|firstChild)\\b').test(dl), v + ' is written outside ui() in rt-download.js');
    // dlStatsEl itself never changes: its three uiText children carry the counts and the summary line
    if (v === 'dlStatsEl') assert.match(dl, /dlStatsEl\.children/); else assert.ok(new RegExp(v + '\\.ui\\(').test(dl), v + ' is never patched in rt-download.js');
  }
  assert.ok(!/dlBarEl\\s*\\.\\s*(hidden|classList)|dlListEl\\s*\\.\\s*hidden|dlListEl\\s*\\.\\s*classList/.test(dl), 'the bar / row list is toggled outside ui()');
  // the shell (rt-panel.js): bars are uiLayout, texts uiText, the bar a uiProgress, the list a uiEl
  assert.match(panel, /dlFillEl = uiProgress\(\{ className: 'xft-dlprog' \}\)/);
  for (const v of ['dlNameEl', 'dlSpdEl', 'dlPctEl']) assert.match(panel, new RegExp(v + " = uiText\\(\\{ className: 'xft-dl[a-z]+' \\}\\)"), v + ' is not a uiText with its legacy class');
  assert.match(panel, /dlStatsEl = uiLayout\(\{ className: 'xft-dlstats'/);
  assert.match(panel, /uiLayout\(\{ className: 'xft-dl[a-z]+', children: \[/);
  assert.match(panel, /noteEl = uiNote\(\{ tone: 'warning', hidden: true \}\)/);
  // job rows: uiProgressRow; the failed row shows the x icon in place of the percent
  assert.match(dl, /job\._rowEl = uiProgressRow\(\{\}\)/);
  assert.match(dl, /percent: fail \? null/);
  assert.match(dl, /icon: fail \? 'x' : null/);
  // the note line and the empty states are uiNote / uiEmpty
  assert.match(render, /noteEl\.ui\(\{ hidden: !notes\.length, children: notes\.join\(' '\) \}\)/);
  assert.equal((render.match(/uiEmpty\(/g) || []).length, 2, 'rt-render.js must build its two empty states with uiEmpty');
  assert.match(aitab, /uiEmpty\(\{\s*className: 'xft-ai-empty'/);
  // every dashboard string is still in the bundle, byte for byte
  for (const s of ["' files'", "'check'", "'x'", "'Zipping '", "' MB'", "'Stopped — '", "'Saved '", "' failed'", "'Nothing to download on this tab.'", "'…'", "'failed'", "'retry '", "'parts '"]) {
    assert.ok(bundle.includes(s), 'bundle lost: ' + s);
  }
});

// 0.39.0: the end-state locks of the component system (spec AC-30..AC-36)
// L2: no inline style write outside the component file, apart from the
// virtualizer (R16: row pooling, row transforms and the spacer height stay
// hand-written; a row is moved by one transform write that is compared first)
const STYLE_ALLOWED = {
  'rt-grid.js': 3 // the row transform, the two spacer heights
};
test('L2: inline style writes live in src/ui/rt-ui.js; the virtualizer is the only allow-listed site', () => {
  const seen = {};
  for (const [f, text] of listFragments()) {
    if (f === 'ui/rt-ui.js') continue;
    // property writes, setProperty / removeProperty, cssText, bracket writes
    const w = (text.match(/\.style\.(?:[a-zA-Z]+\s*=[^=]|(?:set|remove)Property\(|cssText\s*=[^=]|\[)/g) || []).length;
    if (w) seen[f] = w;
    assert.equal(w, STYLE_ALLOWED[f] || 0, f + ' writes an inline style ' + w + ' time(s) (allowed: ' + (STYLE_ALLOWED[f] || 0) + ')');
  }
  for (const f of Object.keys(STYLE_ALLOWED)) assert.equal(seen[f], STYLE_ALLOWED[f], 'allow-list is stale for ' + f + ': found ' + (seen[f] || 0));
});

test('L3: the icon element builder is uiIcon; iconEl is gone; the CSS-mask builder has its two homes', () => {
  const bundle = readFileSync(bundlePath, 'utf8');
  assert.ok(!/\biconEl\b/.test(bundle), 'bundle still names iconEl');
  for (const [f, text] of listFragments()) assert.ok(!/\biconEl\b/.test(text), f + ' still names iconEl');
  for (const [f, text] of listFragments()) {
    const n = (text.match(/\biconMask\(/g) || []).length;
    assert.ok(n === 0 || f === 'rt-icons.js' || f === 'rt-boot.js', f + ' calls iconMask (it belongs to the icon table and the one variable line in injectStyles)');
  }
  assert.match(read('ui/rt-ui.js'), /function uiIcon\(/);
});

test('L4: every .xft- class selector lives in src/ui/rt-uicss.js; rt-boot.js injects tokens only', () => {
  const boot = read('rt-boot.js');
  const ruleLines = boot.split('\n').filter((l) => /^\s*'[^']*\{/.test(l));
  for (const l of ruleLines) assert.ok(!/\.xft-[a-z]/.test(l), 'rt-boot.js holds a component rule: ' + l.slice(0, 80));
  assert.match(read('ui/rt-uicss.js'), /function uiCss\(/);
  // the three host-defence rules, word for word (0.29.3, 0.32.1, 0.33.1)
  const css = read('ui/rt-uicss.js');
  assert.ok(css.includes('svg.xft-i,svg.xft-i *{fill:none!important;stroke:currentColor!important;stroke-width:2!important;'));
  assert.ok(css.includes('{font-family:inherit !important}'));
  assert.ok(/\[class\^="xft-"\]\[hidden\]/.test(css));
});

// L5 (R6): every component has at least two call sites, or is on this
// allow-list with the reason it exists as a component anyway
const SINGLE_USE_OK = {
  uiSpinner: 'the header fetch indicator: one instance, patched hidden / shown',
  uiProgressRow: 'one per download job; the row cache holds the node',
  uiNote: 'one bar under the panel, three tones',
  uiCollapsible: 'the Advanced group of the settings form',
  uiEdgeTab: 'one tab at the screen edge',
  uiLinkRow: 'one per link of the Links tab',
  uiTable: 'the replies widget in the thread page',
  uiComposer: 'the AI input bar',
  uiTextArea: 'built into uiComposer; no other textarea exists',
  uiCaret: 'built into uiMessage: the end of a streaming reply'
};
test('L5: every component is used at least twice, or is on the single-use allow-list (R6)', () => {
  // comments stripped: a component named in a comment is not a call site
  const all = listFragments().map(([f, t]) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')).join('\n');
  const names = [...read('ui/rt-ui.js').matchAll(/^\s{4}function (ui[A-Z]\w*)\(/gm)].map((m) => m[1]);
  assert.ok(names.length >= 20, 'component count ' + names.length);
  for (const n of names) {
    const calls = (all.match(new RegExp('(?<![\\w.])' + n + '\\(', 'g')) || []).length - 1; // minus the definition
    if (calls < 2) assert.ok(SINGLE_USE_OK[n], n + ' has ' + calls + ' call site(s) and is not allow-listed');
  }
  for (const n of Object.keys(SINGLE_USE_OK)) assert.ok(names.includes(n), 'allow-list names a missing component: ' + n);
});

