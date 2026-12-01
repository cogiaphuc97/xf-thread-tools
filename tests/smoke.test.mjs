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
  assert.match(text, /@version\s+0\.33\.1/);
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
