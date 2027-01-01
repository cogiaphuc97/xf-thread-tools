// Platform shell (SPEC-T2): manifest structure, hostless meta, build gate,
// guard dispatch for XF / TikTok-shaped / hostile pages, Node require inert.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { tkRouteKind } from '../src/tiktok.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const manifest = () => JSON.parse(read('scripts/modules.json'));

const TK_SYMBOLS = [
  'TK_DEFAULT_SETTINGS', 'TK_SCAN_MAX_ITEMS', 'TK_SCAN_MAX_ITEMS_PER_POST',
  'TK_SCAN_MAX_POSTS', 'TK_SETTINGS_KEY', 'tkBuildDownloadJobs', 'tkClassifyStatus',
  'tkFlattenItems', 'tkMergePosts', 'tkNormalizeItemStruct', 'tkParseDetailResponse',
  'tkParseItemListResponse', 'tkParseRehydration', 'tkPickBestImage', 'tkPickBestVideo',
  'tkPickPreview', 'tkRouteInfo', 'tkRouteKind', 'tkScanCapReached', 'tkSettings',
  'tkZipName'
];

const EXISTING_FRAGMENT_ORDER = [
  'rt-font', 'rt-icons', 'rt-ui', 'rt-uicss', 'rt-settings', 'rt-hub', 'rt-extract',
  'rt-hide', 'rt-cache', 'rt-fetch', 'rt-sorter', 'rt-grid', 'rt-posters', 'rt-embednet',
  'rt-imgpage', 'rt-thumbcache', 'rt-albums', 'rt-replies', 'rt-sukebei', 'rt-viewstate',
  'rt-failpolicy', 'rt-download', 'rt-media', 'rt-chrome', 'rt-render', 'rt-settingsview',
  'rt-aitab', 'rt-panel'
];

test('manifest: tiktok pure module symbols match T1 exactly and runtime order is preserved', () => {
  const M = manifest();
  assert.equal(M.pureModules.length, 14);
  const tk = M.pureModules.find((m) => m.name === 'tiktok');
  assert.ok(tk, 'tiktok pure module missing');
  assert.equal(tk.file, 'src/tiktok.mjs');
  assert.ok(existsSync(path.join(ROOT, tk.file)), 'src/tiktok.mjs missing');
  assert.deepEqual([...tk.symbols].sort(), [...TK_SYMBOLS].sort());
  const src = read(tk.file);
  const exp = [...src.matchAll(/^export\s+(?:function|const)\s+(\w+)/gm)].map((x) => x[1]);
  assert.deepEqual([...exp].sort(), [...TK_SYMBOLS].sort());

  const names = M.runtimeFragments.map((m) => m.name);
  assert.deepEqual(
    names,
    [...EXISTING_FRAGMENT_ORDER, 'rt-tk-scan', 'rt-tk-ui', 'rt-tk-download', 'rt-tk-boot', 'rt-boot'],
    'runtime fragment order changed'
  );
  for (const [name, file] of [
    ['rt-tk-scan', 'src/rt-tk-scan.js'],
    ['rt-tk-ui', 'src/rt-tk-ui.js'],
    ['rt-tk-download', 'src/rt-tk-download.js'],
    ['rt-tk-boot', 'src/rt-tk-boot.js']
  ]) {
    const frag = M.runtimeFragments.find((m) => m.name === name);
    assert.equal(frag.file, file, name + ' file');
    assert.ok(existsSync(path.join(ROOT, file)), file + ' missing');
  }
  // Feature specs fill the placeholders in dependency order; files must exist
  // and stay non-empty. The boot fragment keeps the localhost-gated marker.
  for (const file of ['src/rt-tk-scan.js', 'src/rt-tk-ui.js', 'src/rt-tk-download.js']) {
    assert.ok(read(file).trim().length > 0, file + ' must be non-empty');
  }
  const boot = read('src/rt-tk-boot.js');
  assert.match(boot, /function initTikTok\(\)/);
  assert.match(boot, /\/\^\(localhost\|127\\\.\)\/\.test\(location\.hostname\)/);
  assert.match(boot, /window\.__XFT_TK_SHELL = true/);
});

test('meta: version is 0.55.1, generic hostless matches, unsafeWindow grant', () => {
  const meta = read('src/shell/meta.js');
  assert.match(meta, /^\/\/ @version\s+0\.55\.1$/m);
  assert.match(meta, /^\/\/ @name\s+xf-thread-tools$/m);
  assert.match(meta, /^\/\/ @grant\s+unsafeWindow$/m);
  assert.match(meta, /^\/\/ @connect\s+\*$/m);
  for (const pat of ['*://*/@*', '*://*/t/*', '*://*/embed/v2/*', '*://*/embed/@*']) {
    assert.ok(meta.split('\n').some((l) => l.trim() === '// @match        ' + pat), 'missing @match ' + pat);
  }
  const matches = meta.split('\n').filter((l) => /^\/\/ @match\s+/.test(l));
  assert.ok(matches.length >= 7, 'expected existing + generic matches');
  for (const l of matches) {
    assert.match(l, /^\/\/ @match\s+\*:\/\/\*\/\S+$/, 'match must be hostless: ' + l);
    assert.ok(!/[a-z0-9-]+\.[a-z]{2,}/i.test(l), 'match carries a hostname: ' + l);
  }
  const desc = meta.split('\n').find((l) => l.startsWith('// @description'));
  assert.ok(desc && /XenForo/i.test(desc) && /TikTok/i.test(desc), 'description names both platforms');
  assert.ok(!/https?:\/\/|[a-z0-9-]+\.(?:com|net|org|io|tv|cc)\b/i.test(desc), 'description carries a hostname');
  // new platform source modules stay hostless (no http(s) URLs)
  for (const file of ['src/shell/guard.js', 'src/rt-tk-scan.js', 'src/rt-tk-ui.js', 'src/rt-tk-download.js', 'src/rt-tk-boot.js']) {
    assert.ok(!/https?:\/\/|\/\/[a-z0-9-]+\.[a-z]{2,}/i.test(read(file)), file + ' must stay hostless');
  }
});

test('security: TK hook host gate anchored; XF-only top-level side effects gated; unused xfRouteOk removed', () => {
  const scan = read('src/rt-tk-scan.js');
  assert.match(scan, /\/\^\(localhost\|127\\\.0\\\.0\\\.1\)\$\/\.test\(String\(location\.hostname \|\| ''\)\)/);
  assert.equal(scan.indexOf('/^(localhost|127\\.)/.test'), -1, 'old loose host gate must not remain');
  const hostRe = /^(localhost|127\.0\.0\.1)$/;
  assert.equal(hostRe.test('localhost'), true);
  assert.equal(hostRe.test('127.0.0.1'), true);
  assert.equal(hostRe.test('localhost.attacker.invalid'), false);
  assert.equal(hostRe.test('127.0.0.1.attacker.invalid'), false);
  const ai = read('src/rt-aitab.js');
  assert.match(ai, /if \(typeof XFT_PAGE !== 'undefined' && XFT_PAGE === 'xf'\) \{\s*\(function aiRestoreChat\(\)/);
  const suk = read('src/rt-sukebei.js');
  assert.match(suk, /if \(typeof window !== 'undefined' && typeof XFT_PAGE !== 'undefined' && XFT_PAGE === 'xf'\) \{\s*window\.__XFT_SUKEBEI_FOR_TESTS/);
  const settings = read('src/rt-settings.js');
  assert.doesNotMatch(settings, /xfRouteOk/);
});

test('build succeeds and the bundle carries the platform shell', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { cwd: ROOT, stdio: 'pipe' });
  const bundlePath = path.join(ROOT, 'xf-thread-tools.user.js');
  execFileSync(process.execPath, ['--check', bundlePath], { stdio: 'pipe' });
  const text = readFileSync(bundlePath, 'utf8');
  assert.match(text, /XFT_PAGE === 'tk'/);
  assert.match(text, /__UNIVERSAL_DATA_FOR_REHYDRATION__/);
  assert.match(text, /__FRONTITY_CONNECT_STATE__/);
  assert.match(text, /window\.__XFT_TK_SHELL = true/);
  assert.match(text, /@grant\s+unsafeWindow/);
});

test('UMD exports include the TikTok pure model and Node require stays inert', () => {
  const api = require(path.join(ROOT, 'xf-thread-tools.user.js'));
  assert.equal(Object.keys(api).length, 112);
  assert.equal(typeof globalThis.document, 'undefined', 'guard must not touch DOM under Node');
});

function runGuard(opts = {}) {
  const guardSrc = read('src/shell/guard.js');
  const out = { ran: 0, page: '' };
  const warnings = [];
  const ctx = {
    console: { warn: (m) => warnings.push(String(m)) },
    tkRouteKind,
    __out: out,
    __throwOnMain: !!opts.throwOnMain
  };
  if (!opts.node) {
    const markerSet = new Set(opts.markers || []);
    ctx.document = {
      documentElement: { id: opts.xfId || '', dataset: { template: opts.tpl || '' } },
      querySelector: (sel) => {
        const ids = String(sel).split(',').map((s) => s.trim().replace(/^script#/, ''));
        return ids.some((id) => markerSet.has(id)) ? {} : null;
      }
    };
  }
  if (opts.hasLocation !== false) ctx.location = { pathname: opts.pathname || '/' };
  const code = [
    'let __ran = 0; let __page = "";',
    'function main() { __ran += 1; __page = XFT_PAGE; if (__throwOnMain) throw new Error("boom"); }',
    guardSrc,
    '__out.ran = __ran; __out.page = __page;'
  ].join('\n');
  vm.runInNewContext(code, ctx);
  return { ...out, warnings };
}

const REHYDRATION = '__UNIVERSAL_DATA_FOR_REHYDRATION__';
const FRONTITY = '__FRONTITY_CONNECT_STATE__';

test('guard: XF pages dispatch as xf unchanged (exact and suffixed templates)', () => {
  assert.deepEqual(runGuard({ xfId: 'XF', tpl: 'thread_view', pathname: '/threads/1.1/' }), { ran: 1, page: 'xf', warnings: [] });
  assert.deepEqual(runGuard({ xfId: 'XF', tpl: 'thread_view_type_article', pathname: '/threads/1.1/' }), { ran: 1, page: 'xf', warnings: [] });
  assert.deepEqual(runGuard({ xfId: 'XF', tpl: 'forum_list', pathname: '/forums/' }), { ran: 0, page: '', warnings: [] });
  assert.deepEqual(runGuard({ xfId: 'other', tpl: 'thread_view', pathname: '/threads/1.1/' }), { ran: 0, page: '', warnings: [] });
});

test('guard: TikTok shapes require route shape + data marker, login inert', () => {
  for (const pathname of ['/@probeuser', '/@probeuser/video/123', '/@probeuser/photo/456', '/t/abc123', '/embed/v2/123', '/embed/@probeuser']) {
    for (const marker of [REHYDRATION, FRONTITY]) {
      const r = runGuard({ pathname, markers: [marker] });
      assert.equal(r.ran, 1, pathname + ' ' + marker + ' should boot');
      assert.equal(r.page, 'tk', pathname + ' page kind');
    }
  }
  // hostile /@ path without marker: inert
  assert.equal(runGuard({ pathname: '/@probeuser' }).ran, 0);
  assert.equal(runGuard({ pathname: '/@probeuser/video/123' }).ran, 0);
  // login path with markers: inert
  assert.equal(runGuard({ pathname: '/login', markers: [REHYDRATION, FRONTITY] }).ran, 0);
  assert.equal(runGuard({ pathname: '/login/', markers: [REHYDRATION] }).ran, 0);
  // non-TikTok route with marker: inert
  assert.equal(runGuard({ pathname: '/somewhere', markers: [REHYDRATION] }).ran, 0);
  // XF takes precedence if both match
  const both = runGuard({ xfId: 'XF', tpl: 'thread_view', pathname: '/@probeuser', markers: [REHYDRATION] });
  assert.equal(both.ran, 1);
  assert.equal(both.page, 'xf');
});

test('guard: Node stays inert and init failures surface a console warning', () => {
  assert.deepEqual(runGuard({ node: true }), { ran: 0, page: '', warnings: [] });
  const r = runGuard({ xfId: 'XF', tpl: 'thread_view', pathname: '/threads/1.1/', throwOnMain: true });
  assert.equal(r.ran, 1);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /^\[xf-thread-tools\] init failed: boom$/);
  // sanity: the route helper the guard relies on is the T1 pure one
  assert.equal(tkRouteKind('/@probeuser'), 'profile');
  assert.equal(tkRouteKind('/login'), 'login');
});
