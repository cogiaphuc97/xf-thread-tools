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
    "'Sort by Reactions'", 'Lucide', 'function iconEl']) {
    assert.ok(text.includes(good), 'bundle lost: ' + good);
  }
});

test('bundle is a userscript with current version header', () => {
  const text = readFileSync(bundlePath, 'utf8');
  assert.ok(text.startsWith('// ==UserScript=='), 'meta header first');
  assert.match(text, /@version\s+0\.37\.0/);
  // 0.28.2: gofile albums default-on — the shipped default must carry the host
  assert.match(text, /albumHosts:\s*\['gofile\.io'\]/);
  assert.match(text, /@grant\s+GM_xmlhttpRequest/);
});

test('bundle passes node --check', () => {
  execFileSync('node', ['--check', bundlePath]);
});

test('UMD export exposes every pure function (bundle equivalence)', () => {
  const api = require(bundlePath);
  // src/ pure modules export 82 symbols; the UMD tail re-exports 62 of them
  // (the module-tested set). The tail is the authority: complete and callable.
  const names = Object.keys(api);
  assert.ok(names.length >= 62, `expected >=62 UMD exports, got ${names.length}`);
  for (const n of names) assert.equal(typeof api[n], 'function', `${n} not a function`);
});

test('runtime guard stays inert under Node (require touches no DOM)', () => {
  // require() above already evaluated the whole bundle; document is undefined
  // here — if any runtime code had run outside the guard it would have thrown.
  assert.equal(typeof globalThis.document, 'undefined');
});

// Font lock (0.33): the panel font is embedded, so the UI never depends on
// what the host page or the OS has installed, and never requests a font.
test('bundle embeds Inter as data URIs and names it XFT Inter', () => {
  const text = readFileSync(bundlePath, 'utf8');
  assert.equal((text.match(/@font-face\{font-family:"XFT Inter"/g) || []).length, 2);
  assert.equal((text.match(/src:url\(data:font\/woff2;base64,/g) || []).length, 2);
  assert.ok(!/fonts\.g(?:oogleapis|static)\.com/.test(text), 'bundle must not reference a font CDN');
  assert.ok(text.includes('SIL Open Font License'), 'OFL notice must travel with the font');
  assert.ok(!text.includes("font-family:'Inter'") && !text.includes(',"Inter"'), 'host-defined Inter must not be picked up');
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

// 0.37.0 (AC-23b): the content migration — cells, headers, link rows, the
// media builders, the viewer media and the replies widget create nothing
// outside src/ui/rt-ui.js. The stage-5 / stage-6 files (surfaces, AI tab,
// page widgets, the download save anchor, the thumb canvas) still create
// elements and are listed here until their stage; stage 6 (L1) drops the list
test('content migration: no document.createElement outside src/ui/rt-ui.js in the migrated files (AC-23b)', () => {
  const PENDING = { 'rt-panel.js': 'stage 5 (uiSurface)', 'rt-aitab.js': 'stage 5 (uiMessage / uiRichText)', 'rt-sorter.js': 'stage 6 (page widgets)', 'rt-download.js': 'stage 6 (the save anchor)', 'rt-thumbcache.js': 'the OffscreenCanvas fallback canvas (media, not UI)' };
  const seen = {};
  for (const [f, text] of listFragments()) {
    const n = (text.match(/document\.createElement\b/g) || []).length;
    if (n) seen[f] = n;
    if (f === 'ui/rt-ui.js') { assert.ok(n >= 1, 'rt-ui.js is the creation site'); continue; }
    if (f === 'rt-boot.js') { assert.equal(n, 1, 'rt-boot.js creates the one <style> element'); assert.match(text, /createElement\('style'\)/); continue; }
    if (PENDING[f]) continue;
    assert.equal(n, 0, f + ' still calls document.createElement');
  }
  for (const f of Object.keys(PENDING)) assert.ok(seen[f], 'pending list is stale: ' + f + ' no longer creates elements — drop it');
  // the one named exception: the SVG namespace call in the icon builder
  const icons = read('rt-icons.js');
  assert.equal((icons.match(/createElementNS\(/g) || []).length, 1, 'rt-icons.js builds its svg with createElementNS');
  // the builders this story moved are gone from the fragments (rt-ui.js
  // only names the old one in a comment)
  for (const [f, text] of listFragments()) if (f !== 'ui/rt-ui.js') assert.ok(!/\bbuildMediaEl\b|\bfaviconFor\b/.test(text), f + ' still names a builder that moved into rt-ui.js');
  const bundle = readFileSync(bundlePath, 'utf8');
  assert.ok(!/function buildMediaEl|\bfaviconFor\b/.test(bundle), 'bundle still holds buildMediaEl / faviconFor');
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
  if (!require('fs').existsSync(guidePath)) return; // not committed: the lock skips when absent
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
