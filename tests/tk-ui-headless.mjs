// Headless UI probe (SPEC-T4): fresh Chrome, built bundle, local fixture.
// Covers the 9 UI scenarios: boot edge/closed/no scan; panel open auto-scan +
// incremental items + counts; 500+ item virtualization + selection; viewer
// (image/video/filmstrip/clean preview); filters + download handoff; settings
// persistence/validation; single post + empty/gated notice; SPA route change;
// console cleanliness + styles/locks. Requires Chrome + the BUILT bundle.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { startTkFixture } from './tk-fixture.mjs';

const CHROME = process.env.CHROME || '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-tkui-' + process.pid;
const PORT = 9573;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail !== undefined ? '  [' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) + ']' : ''));
}

const STUB = `
window.__errs = []; window.__warns = []; window.__net = [];
window.addEventListener('error', function (e) { if (e && e.message) window.__errs.push(String(e.message)); }, true);
window.addEventListener('unhandledrejection', function (e) { window.__errs.push('rejection: ' + String((e && e.reason && e.reason.message) || (e && e.reason))); });
var __ow = console.warn; console.warn = function () { window.__warns.push(Array.prototype.slice.call(arguments).map(String).join(' ')); __ow.apply(console, arguments); };
var __oe = console.error; console.error = function () { window.__errs.push(Array.prototype.slice.call(arguments).map(String).join(' ')); __oe.apply(console, arguments); };
window.GM_getValue = function (k, d) {
  const v = localStorage.getItem('xft_' + k);
  return v === null ? d : JSON.parse(v);
};
window.GM_setValue = function (k, v) { localStorage.setItem('xft_' + k, JSON.stringify(v)); };
window.GM_deleteValue = function (k) { localStorage.removeItem('xft_' + k); };
window.GM_setClipboard = function (t) { window.__clip = t; };
window.GM_xmlhttpRequest = function (o) {
  window.__net.push(String(o.url));
  const ctl = new AbortController();
  const t = o.timeout ? setTimeout(function () { try { ctl.abort(); } catch (e) {} if (o.ontimeout) o.ontimeout(o); }, o.timeout) : 0;
  const hs = Object.assign({}, o.headers || {});
  const ref = hs.Referer; delete hs.Referer;
  fetch(o.url, Object.assign({ method: o.method || 'GET', signal: ctl.signal, headers: hs, credentials: 'omit', body: o.data }, ref ? { referrer: ref } : { referrerPolicy: 'no-referrer' }))
    .then(async function (r) {
      clearTimeout(t);
      const res = { status: r.status, responseHeaders: Array.from(r.headers.entries()).map(function (e) { return e[0] + ': ' + e[1]; }).join('\\r\\n') };
      if (o.responseType === 'blob') res.response = await r.blob();
      else res.responseText = await r.text();
      if (o.onload) o.onload(res);
    })
    .catch(function () { clearTimeout(t); if (o.onerror) o.onerror(); });
  return { abort: function () { try { ctl.abort(); } catch (e) {} } };
};
`;

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.addEventListener('open', () => resolve({
      send(method, params = {}) {
        return new Promise((res, rej) => {
          const mid = ++id;
          pending.set(mid, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result)));
          ws.send(JSON.stringify({ id: mid, method, params }));
        });
      },
      close() { try { ws.close(); } catch (e) {} }
    }));
    ws.addEventListener('error', () => reject(new Error('ws error')));
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    });
  });
}

async function ev(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('page eval failed: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 500));
  return r.result.value;
}

async function waitUntil(fn, timeoutMs = 20000, interval = 70) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    try { last = await fn(); } catch (e) { last = null; }
    if (last && last.ok) return last;
    await sleep(interval);
  }
  return last || { ok: false };
}

const BASE_MODE = () => ({
  pageSize: 2, ssrCount: 1, domLinksCount: null, hasMore: null, transport: 'fetch',
  pageTransports: null, mode: 'ok', pageModes: null, detailMode: 'ok', detailModes: null,
  mediaMode: 'ok', mediaModes: null, duplicate: false, omitItemStruct: false,
  ssrItems: true, marker: true, loginModal: false, ssrMode: 'ok', apiDelayMs: null
});

const TINY_IMG = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#888"/></svg>');

function buildSeedPosts(origin, count, perPost, opts) {
  const o = opts || {};
  const posts = [];
  for (let p = 0; p < count; p++) {
    const items = [];
    for (let i = 0; i < perPost; i++) {
      const kind = (o.mix && i % 4 === 0) ? 'video' : 'image';
      const key = 'seedp' + p + ':' + i;
      const candUrl = kind === 'video'
        ? origin + '/media/seedp' + p + '/v' + i + '.mp4'
        : origin + '/media/seedp' + p + '/img' + i + '.jpg';
      items.push({
        key: key, postId: 'seedp' + p, index: i, kind: kind,
        poster: TINY_IMG,
        width: 1080, height: 1920,
        candidates: [{ url: candUrl, width: 1080, height: 1920, bitrate: 1000, codec: 'h264', size: 100, source: 'seed' }],
        playable: null, hasCleanSource: true
      });
    }
    posts.push({ id: 'seedp' + p, handle: 'seed', createTime: 0, items: items });
  }
  return posts;
}

async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP + '/profile', { recursive: true });
  const bundle = readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8');
  const fx = await startTkFixture({ totalPosts: 6, pageSize: 2, ssrCount: 1 });
  const origin = fx.url;
  const handle = fx.handle;
  const ids = fx.posts.map((p) => p.id);
  const photoIds = fx.posts.filter((p) => p.type === 'photo').map((p) => p.id);
  const videoIds = fx.posts.filter((p) => p.type === 'video').map((p) => p.id);
  const allConsoleIssues = [];
  let styleInfo = null;

  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-features=Translate', '--window-size=1200,800',
    `--user-data-dir=${TMP}/profile`, '--remote-debugging-port=' + PORT,
    'about:blank'
  ], { stdio: 'ignore' });
  process.on('exit', () => { try { chrome.kill('SIGKILL'); } catch (e) {} });

  let cdp = null;
  try {
    let wsUrl = null;
    for (let i = 0; i < 100 && !wsUrl; i++) {
      try {
        const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
        const page = list.find((t) => t.type === 'page' && t.url === 'about:blank') || list.find((t) => t.type === 'page');
        if (page) wsUrl = page.webSocketDebuggerUrl;
      } catch (e) { /* not up yet */ }
      if (!wsUrl) await sleep(200);
    }
    if (!wsUrl) throw new Error('Chrome CDP endpoint not reachable');
    cdp = await connect(wsUrl);
    await cdp.send('Page.enable');

    const goto = async (url, expectPath) => {
      await cdp.send('Page.navigate', { url });
      for (let i = 0; i < 160; i++) {
        let st = 'loading';
        let path = '';
        try {
          st = await ev(cdp, 'document.readyState');
          path = await ev(cdp, 'location.pathname');
        } catch (e) { /* navigating */ }
        if (st === 'complete' && (!expectPath || path === expectPath)) break;
        await sleep(30);
      }
      await sleep(80);
    };
    const inject = async () => {
      const r = await cdp.send('Runtime.evaluate', { expression: STUB + '\n' + bundle });
      if (r.exceptionDetails) throw new Error('inject: ' + JSON.stringify((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text || '').slice(0, 500));
      await sleep(140);
    };
    const prepare = async (url, opts) => {
      const o = opts || {};
      fx.setMode(Object.assign(BASE_MODE(), o.mode || {}));
      await goto(url, o.expectPath);
      await ev(cdp, 'localStorage.clear()');
      if (o.settings) {
        await ev(cdp, 'localStorage.setItem("xft_xfThreadTools:tkSettings", ' + JSON.stringify(JSON.stringify(o.settings)) + ')');
      }
      if (o.prepare) await ev(cdp, o.prepare);
      fx.reset();
      await inject();
      return ev(cdp, 'typeof window.__XFT_TK_UI_FOR_TESTS');
    };
    const ui = () => ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS ? window.__XFT_TK_UI_FOR_TESTS.state() : null');
    const waitUi = (pred, timeoutMs = 20000) => waitUntil(async () => {
      const s = await ui();
      return (s && pred(s)) ? { ok: true, value: s } : { ok: false, value: s };
    }, timeoutMs, 80);
    const recordConsole = async (label) => {
      try {
        const c = await ev(cdp, '({ errs: window.__errs || [], warns: window.__warns || [] })');
        if (c.errs.length || c.warns.length) allConsoleIssues.push({ scenario: label, errs: c.errs, warns: c.warns });
      } catch (e) { /* ignore */ }
    };
    const openPanelViaEdge = async () => {
      await ev(cdp, 'document.getElementById("xft-edge-btn").click()');
      const w = await waitUi((s) => s.panelOpen, 4000);
      return w.ok;
    };
    const waitScanDone = (timeoutMs = 25000) => waitUi((s) => s.scan.state === 'done' || s.scan.state === 'error' || s.scan.state === 'paused', timeoutMs);

    // ---------------- 1) Boot: edge tab, panel closed, no scan ----------------
    {
      const hook = await prepare(origin + '/@' + handle, {});
      await sleep(500);
      const s = await ui();
      const st = fx.stats();
      const dom = await ev(cdp, `({
        edge: !!document.getElementById('xft-edge-btn'),
        edgeDisp: document.getElementById('xft-edge-btn') ? getComputedStyle(document.getElementById('xft-edge-btn')).display : '',
        panel: !!document.getElementById('xft-panel'),
        panelOpenCls: document.getElementById('xft-panel') ? document.getElementById('xft-panel').classList.contains('xft-open') : null,
        viewer: !!document.getElementById('xft-viewer'),
        title: document.querySelector('#xft-panel .xft-title') ? document.querySelector('#xft-panel .xft-title').textContent : ''
      })`);
      await sleep(900);
      const s2 = await ui();
      const st2 = fx.stats();
      check('1 boot: edge tab exists, panel closed, no viewer, idle scan, zero API requests before first open',
        hook === 'object' && !!s && s.edgePresent && s.panelOpen === false && !s.scanning
          && s.scan.state === 'idle' && dom.edge && dom.edgeDisp !== 'none' && dom.panel && dom.panelOpenCls === false && !dom.viewer
          && st.apiHits === 0 && st.detailHits === 0 && st2.apiHits === 0 && s2.scan.state === 'idle',
        { hook, open: s && s.panelOpen, scan: s && s.scan.state, dom, api: [st.apiHits, st2.apiHits] });
      await recordConsole('1');
    }

    // ---------------- 2) Open panel: auto-scan, incremental items, counts/filters ----------------
    {
      await prepare(origin + '/@' + handle, { mode: { apiDelayMs: { 2: 350, 3: 350 } } });
      const opened = await openPanelViaEdge();
      await sleep(60);
      const sEarly = await ui();
      const noteEarly = await ev(cdp, '(() => { const n = document.querySelector("#xft-panel > .xft-note"); return n ? { text: n.textContent, disp: getComputedStyle(n).display } : null; })()');
      const inc = await waitUi((s) => s.itemCount > 1 && s.scan.state === 'scanning', 12000);
      const done = await waitScanDone(25000);
      await sleep(200);
      const s = await ui();
      const dom = await ev(cdp, `(() => {
        const cells = [...document.querySelectorAll('#xft-panel .xft-tk-cell')];
        const kinds = {};
        for (const c of cells) { const k = c.getAttribute('data-tk-kind') || ''; kinds[k] = (kinds[k] || 0) + 1; }
        const tabs = [...document.querySelectorAll('#xft-panel .xft-subtab')].map((b) => b.textContent);
        const note = document.querySelector('#xft-panel > .xft-note');
        const count = document.querySelector('#xft-panel .xft-tk-count');
        const grid = document.querySelector('#xft-panel .xft-tk-grid');
        return { cells: cells.length, kinds, tabs, note: note ? note.textContent : '', noteDisp: note ? getComputedStyle(note).display : '', count: count ? count.textContent : '',
          hdrs: grid ? grid.querySelectorAll('.xft-tk-hdr').length : -1,
          rows: grid ? grid.querySelectorAll('.xft-tk-row').length : -1,
          menu: (document.querySelector('#xft-panel .xft-tk-toolbar .xft-menu-btn') || {}).textContent || '' };
      })()`);
      // filter Videos then Photos then back to All
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-subtab")].find(b => b.textContent.startsWith("Videos"))).click()');
      await sleep(120);
      const sV = await ui();
      const vCells = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-tk-cell')].map(c => c.getAttribute('data-tk-kind'))`);
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-subtab")].find(b => b.textContent.startsWith("Photos"))).click()');
      await sleep(120);
      const sP = await ui();
      const pKinds = await ev(cdp, `[...new Set([...document.querySelectorAll('#xft-panel .xft-tk-cell')].map(c => c.getAttribute('data-tk-kind')))]`);
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-subtab")].find(b => b.textContent.startsWith("All"))).click()');
      await sleep(120);
      const sA = await ui();
      check('2 open panel: auto-scan starts, progress note renders, items appear incrementally, all 6 posts/12 items incl carousel slides, filter counts/tabs correct',
        opened && sEarly.panelOpen && sEarly.scanning && /Scanning/.test(noteEarly ? noteEarly.text : '')
          && inc.ok && done.ok
          && !!s && s.postCount === 6 && s.itemCount === 12 && s.counts.all === 12 && s.counts.video === 3 && s.counts.image === 9
          && s.scan.state === 'done' && s.scan.errorKind === '' && dom.cells === 12 && dom.kinds.video === 3 && dom.kinds.image === 9
          && /All 12/.test(dom.tabs.join('|')) && /Videos 3/.test(dom.tabs.join('|')) && /Photos 9/.test(dom.tabs.join('|'))
          && /6 posts · 12 items/.test(dom.count)
          && sV.visibleCount === 3 && vCells.length === 3 && vCells.every((k) => k === 'video')
          && sP.visibleCount === 9 && pKinds.length === 1 && pKinds[0] === 'image'
          && sA.visibleCount === 12
          && dom.hdrs === 0 && dom.rows === 3 && /^Flat$/.test(dom.menu.trim()),
        { opened, early: { open: sEarly && sEarly.panelOpen, scanning: sEarly && sEarly.scanning, note: noteEarly }, inc: { ok: inc.ok, items: inc.value && inc.value.itemCount }, done: done.ok, state: s && { posts: s.postCount, items: s.itemCount, counts: s.counts, scan: s.scan.state }, dom: { cells: dom.cells, kinds: dom.kinds, tabs: dom.tabs, count: dom.count, note: dom.note, noteDisp: dom.noteDisp, hdrs: dom.hdrs, rows: dom.rows, menu: dom.menu }, filters: { v: sV.visibleCount, vCells: vCells.length, p: sP.visibleCount, pKinds, a: sA.visibleCount } });
      await recordConsole('2');
    }

    // ---------------- 3) Virtualization + selection ----------------
    {
      await prepare(origin + '/@' + handle, { settings: { autoScan: 0, dismissLoginWall: 1, maxPosts: 0 } });
      await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.open()');
      await sleep(120);
      const seed = buildSeedPosts(origin, 50, 12, { mix: true });
      await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.seed(' + JSON.stringify(seed) + ')');
      await sleep(200);
      const s0 = await ui();
      const dims = await ev(cdp, `(() => { const b = document.querySelector('#xft-panel .xft-body'); return { scrollH: b.scrollHeight, clientH: b.clientHeight }; })()`);
      // select first tile checkbox at top
      await ev(cdp, '(() => { const cb = document.querySelector("#xft-panel [data-tk-key=\\"seedp0:0\\"] .xft-selbox"); if (cb) cb.click(); })()');
      await sleep(100);
      const sSel1 = await ui();
      // scroll to bottom
      await ev(cdp, `(() => { const b = document.querySelector('#xft-panel .xft-body'); b.scrollTop = b.scrollHeight; b.dispatchEvent(new Event('scroll')); })()`);
      await sleep(200);
      const sBot = await ui();
      const botDom = await ev(cdp, `(() => {
        const last = document.querySelector('#xft-panel [data-tk-key="seedp49:11"]');
        const first = document.querySelector('#xft-panel [data-tk-key="seedp0:0"]');
        const grid = document.querySelector('#xft-panel .xft-tk-grid');
        const kids = [...grid.children];
        const lastSp = kids[kids.length - 1];
        const r = last ? last.getBoundingClientRect() : null;
        const br = document.querySelector('#xft-panel .xft-body').getBoundingClientRect();
        return { lastPresent: !!last, firstPresent: !!first, lastRect: r ? { top: r.top, bottom: r.bottom } : null, bodyRect: { top: br.top, bottom: br.bottom }, lastSpacer: lastSp ? lastSp.className : '', lastSpH: lastSp ? lastSp.getBoundingClientRect().height : -1, kids: kids.length };
      })()`);
      // scroll mid and check a middle tile exists
      await ev(cdp, `(() => { const b = document.querySelector('#xft-panel .xft-body'); b.scrollTop = Math.floor(b.scrollHeight / 2); b.dispatchEvent(new Event('scroll')); })()`);
      await sleep(160);
      const sMid = await ui();
      const midDom = await ev(cdp, `({ anyTile: !!document.querySelector('#xft-panel .xft-tk-cell'), keys: [...document.querySelectorAll('#xft-panel .xft-tk-cell')].slice(0, 3).map(c => c.getAttribute('data-tk-key')) })`);
      // scroll back top: checkbox state persisted
      await ev(cdp, `(() => { const b = document.querySelector('#xft-panel .xft-body'); b.scrollTop = 0; b.dispatchEvent(new Event('scroll')); })()`);
      await sleep(160);
      const topSel = await ev(cdp, `(() => { const cell = document.querySelector('#xft-panel [data-tk-key="seedp0:0"]'); const cb = cell ? cell.querySelector('.xft-selbox') : null; return { present: !!cell, checked: cb ? cb.checked : null, cls: cell ? cell.className : '' }; })()`);
      // filter switches keep selection
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-subtab")].find(b => b.textContent.startsWith("Photos"))).click()');
      await sleep(160);
      const sPhotos = await ui();
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-subtab")].find(b => b.textContent.startsWith("Videos"))).click()');
      await sleep(160);
      const sVideos = await ui();
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-subtab")].find(b => b.textContent.startsWith("All"))).click()');
      await sleep(160);
      const sAll = await ui();
      check('3 virtualization: 600 items bounded DOM rows, bottom renders last item, mid has tiles, selection survives scroll and filter switches',
        s0.itemCount === 600 && s0.counts.video === 150 && s0.counts.image === 450
          && s0.rowsAttached < 120 && s0.gridRowsBounded !== false && dims.scrollH > 4000
          && sSel1.selected.indexOf('seedp0:0') >= 0
          && sBot.rowsAttached < 120 && botDom.lastPresent && !botDom.firstPresent && botDom.lastSpH >= 0
          && sMid.rowsAttached < 120 && midDom.anyTile && midDom.keys.length > 0
          && topSel.present && topSel.checked === true && /xft-sel/.test(topSel.cls)
          && sPhotos.selected.indexOf('seedp0:0') >= 0 && sVideos.selected.indexOf('seedp0:0') >= 0 && sAll.selected.indexOf('seedp0:0') >= 0
          && sPhotos.visibleCount === 450 && sVideos.visibleCount === 150 && sAll.visibleCount === 600,
        { s0: s0 && { items: s0.itemCount, rows: s0.rowsAttached, entries: s0.entriesAttached, cells: s0.cellsAttached, counts: s0.counts }, dims, sel: sSel1 && sSel1.selected, bot: { rows: sBot && sBot.rowsAttached, botDom }, mid: { rows: sMid && sMid.rowsAttached, any: midDom.anyTile }, topSel, filters: { p: sPhotos && sPhotos.selected, v: sVideos && sVideos.selected, a: sAll && sAll.selected } });
      await recordConsole('3');
    }

    // ---------------- 3b) Grid metrics + scroll stability (flat default) ----------------
    {
      await prepare(origin + '/@' + handle, { settings: { autoScan: 0, dismissLoginWall: 1, maxPosts: 0 } });
      await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.open()');
      await sleep(120);
      const seed = buildSeedPosts(origin, 50, 12, {});
      await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.seed(' + JSON.stringify(seed) + ')');
      await sleep(180);
      const geom = await ev(cdp, `(() => {
        const body = document.querySelector('#xft-panel .xft-tk-body');
        const grid = document.querySelector('#xft-panel .xft-tk-grid');
        const row0 = grid.querySelector('.xft-tk-row');
        if (!body || !grid || !row0) return { error: 'missing grid parts' };
        const rowH = row0.getBoundingClientRect().height;
        const gap = parseFloat(getComputedStyle(row0).marginBottom) || 6;
        const perPost = 12;
        const totalRows = Math.ceil(50 * perPost / 4);
        const rowBlock = rowH + gap;
        const entryTop = function (r) { return r * rowBlock; };
        const gridOffset = grid.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
        const maxScroll = Math.max(0, body.scrollHeight - body.clientHeight);
        function expectedFor(gridY) {
          if (gridY <= 0) return 0;
          const r = Math.floor(gridY / rowBlock);
          return Math.min(totalRows - 1, Math.max(0, r));
        }
        function keyForRow(r) {
          const idx = r * 4;
          return 'seedp' + Math.floor(idx / perPost) + ':' + (idx % perPost);
        }
        function audit() {
          const scrollTop = body.scrollTop;
          const gridY = scrollTop - gridOffset;
          const rExp = expectedFor(gridY);
          const key = keyForRow(rExp);
          const cell = grid.querySelector('[data-tk-key="' + key + '"]');
          if (!cell) return { ok: false, why: 'missing expected tile', key: key, scrollTop: scrollTop, gridY: gridY, r: rExp };
          const row = cell.closest('.xft-tk-row');
          const actualTop = row.getBoundingClientRect().top - grid.getBoundingClientRect().top;
          const wantTop = entryTop(rExp);
          if (Math.abs(actualTop - wantTop) > 1.5) return { ok: false, why: 'row top mismatch', key: key, actualTop: actualTop, wantTop: wantTop, scrollTop: scrollTop, gridY: gridY };
          if (grid.querySelectorAll('.xft-tk-hdr').length) return { ok: false, why: 'unexpected grouped header in flat mode' };
          const rows = Array.from(grid.querySelectorAll('.xft-tk-row'));
          for (const rr of rows) {
            const cells = rr.querySelectorAll('.xft-tk-cell');
            if (cells.length > 4) return { ok: false, why: 'row wider than 4 cells' };
            const c = cells[0];
            const k = c ? (c.getAttribute('data-tk-key') || '') : '';
            const m = /^seedp(\d+):(\d+)$/.exec(k);
            if (!m) continue;
            const flatIdx = Number(m[1]) * perPost + Number(m[2]);
            const rowIdx = Math.floor(flatIdx / 4);
            const at = rr.getBoundingClientRect().top - grid.getBoundingClientRect().top;
            const wt = entryTop(rowIdx);
            if (Math.abs(at - wt) > 1.5) return { ok: false, why: 'rendered row mismatch', key: k, at: at, wt: wt, scrollTop: scrollTop, gridY: gridY };
          }
          return { ok: true, key: key, scrollTop: scrollTop, gridY: gridY, top: actualTop, wantTop: wantTop };
        }
        const steps = [0, 700, 850, 620, 1300, 950, 750, 1400, 1100, 900];
        const samples = [];
        let cur = 0;
        let ok = true;
        let bad = null;
        for (let i = 0; i < steps.length; i++) {
          cur = i === 0 ? 0 : Math.min(maxScroll, cur + steps[i]);
          body.scrollTop = cur;
          body.dispatchEvent(new Event('scroll'));
          const after = body.scrollTop;
          const a = audit();
          samples.push({ cur: cur, after: after, key: a.key, ok: a.ok, why: a.why || '', top: a.top, wantTop: a.wantTop });
          if (!a.ok || Math.abs(after - Math.min(cur, maxScroll)) > 0.5) { ok = false; bad = samples[samples.length - 1]; break; }
        }
        const fixedScroll = Math.min(maxScroll, 5000);
        body.scrollTop = fixedScroll;
        body.dispatchEvent(new Event('scroll'));
        const fixedAfter = body.scrollTop;
        const fixedAudit = audit();
        if (!fixedAudit.ok || Math.abs(fixedAfter - fixedScroll) > 0.5) { ok = false; bad = { fixed: true, fixedScroll: fixedScroll, fixedAfter: fixedAfter, audit: fixedAudit }; }
        return { ok: ok, bad: bad, samples: samples, fixed: { scrollTop: fixedAfter, audit: fixedAudit }, rowH: rowH, gap: gap, totalRows: totalRows, gridOffset: gridOffset, maxScroll: maxScroll, scrollH: body.scrollHeight };
      })()`);
      const s = await ui();
      check('3b grid metrics (flat): row entries use row height; no headers; rendered rows/spacers align; tile keys pack 4 across post boundaries at fixed and incremental scrolls (600 seeded items)',
        geom && geom.ok === true && geom.rowH > 20 && geom.totalRows === 150
          && geom.fixed && geom.fixed.audit && geom.fixed.audit.ok === true && geom.fixed.audit.key.indexOf('seedp') === 0
          && geom.samples && geom.samples.length >= 8 && geom.samples.every((x) => x.ok === true)
          && s && s.itemCount === 600 && s.scrollH === undefined,
        geom);
      await recordConsole('3b');
    }

    // ---------------- 3c) Grid display mode: flat default <-> group by post ----------------
    {
      await prepare(origin + '/@' + handle, { settings: { autoScan: 0, dismissLoginWall: 1, maxPosts: 0 } });
      await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.open()');
      await sleep(120);
      const seed = buildSeedPosts(origin, 3, 3, {});
      await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.seed(' + JSON.stringify(seed) + ')');
      await sleep(160);
      const gridInfo = () => ev(cdp, `(() => {
        const grid = document.querySelector('#xft-panel .xft-tk-grid');
        const hdrs = grid ? [...grid.querySelectorAll('.xft-tk-hdr')] : [];
        const btn = document.querySelector('#xft-panel .xft-tk-toolbar .xft-menu-btn');
        return {
          hdrs: hdrs.length,
          hdrText: hdrs.map((h) => h.textContent),
          cells: grid ? grid.querySelectorAll('.xft-tk-cell').length : -1,
          rows: grid ? grid.querySelectorAll('.xft-tk-row').length : -1,
          menu: btn ? btn.textContent.trim() : '',
          menuTitle: btn ? (btn.getAttribute('title') || '') : '',
          gm: JSON.parse(localStorage.getItem('xft_xfThreadTools:tkSettings') || 'null')
        };
      })()`);
      const flat0 = await gridInfo();
      const menuOpts = await ev(cdp, `(() => {
        document.querySelector('#xft-panel .xft-tk-toolbar .xft-menu-btn').click();
        return [...document.querySelectorAll('#xft-panel .xft-tk-toolbar .xft-fpop button')].map((b) => b.textContent.trim());
      })()`);
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-tk-toolbar .xft-fpop button")].find(b => /Group by post/.test(b.textContent))).click()');
      await sleep(160);
      const grouped = await gridInfo();
      // selection + viewer still work in grouped mode; settings toggle preserves mode
      await ev(cdp, '(() => { const cb = document.querySelector("#xft-panel [data-tk-key=\\"seedp0:0\\"] .xft-selbox"); if (cb) cb.click(); })()');
      await sleep(60);
      const selGrouped = await ui();
      await ev(cdp, 'document.querySelector("#xft-panel [data-tk-key=\\"seedp0:0\\"]").click()');
      await sleep(100);
      const viewerGrouped = await ev(cdp, `(() => { const s = window.__XFT_TK_UI_FOR_TESTS.state(); const open = s.viewer.open && s.viewer.key === 'seedp0:0'; document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return { open: open, total: s.viewer.total }; })()`);
      await sleep(220);
      await ev(cdp, 'document.querySelector("#xft-panel .xft-head button[title=\\"Settings\\"]").click()');
      await sleep(120);
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-settings input[type=checkbox]")][0]).click()');
      await sleep(100);
      const afterSettings = await gridInfo();
      await ev(cdp, 'document.querySelector("#xft-panel .xft-head button[title=\\"Settings\\"]").click()');
      await sleep(100);
      // switch back via toolbar menu
      await ev(cdp, 'document.querySelector("#xft-panel .xft-tk-toolbar .xft-menu-btn").click()');
      await sleep(60);
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-tk-toolbar .xft-fpop button")].find(b => /^Flat$/.test(b.textContent.trim()))).click()');
      await sleep(160);
      const flat1 = await gridInfo();
      // hook setSetting syncs toolbar menu + grid immediately
      const hookG = await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.setSetting({ groupByPost: 1 })');
      await sleep(120);
      const hookGrouped = await gridInfo();
      const hookF = await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.setSetting({ groupByPost: 0 })');
      await sleep(120);
      const hookFlat = await gridInfo();
      const hdrText = grouped.hdrText.join('|');
      check('3c grid mode: default flat has no headers and toolbar shows Flat; Group by post adds #postId headers with counts and keeps all cells; persists to GM; settings toggle + hook setSetting keep menu/grid synced; switch back removes headers',
        flat0.hdrs === 0 && flat0.cells === 9 && flat0.rows === 3 && flat0.menu === 'Flat' && flat0.menuTitle === 'Grid layout'
          && menuOpts.length === 2 && /Flat/.test(menuOpts[0]) && /Group by post/.test(menuOpts[1])
          && grouped.hdrs === 3 && grouped.cells === 9 && grouped.rows === 3 && grouped.menu === 'Group by post'
          && /#seedp0/.test(hdrText) && /#seedp1/.test(hdrText) && /#seedp2/.test(hdrText) && /3 items/.test(hdrText)
          && grouped.gm && grouped.gm.groupByPost === 1
          && selGrouped.selected.indexOf('seedp0:0') >= 0
          && viewerGrouped.open === true && viewerGrouped.total === 9
          && afterSettings.hdrs === 3 && afterSettings.menu === 'Group by post' && afterSettings.gm && afterSettings.gm.groupByPost === 1 && afterSettings.gm.dismissLoginWall === 0
          && flat1.hdrs === 0 && flat1.cells === 9 && flat1.rows === 3 && flat1.menu === 'Flat' && flat1.gm && flat1.gm.groupByPost === 0
          && hookG.groupByPost === 1 && hookGrouped.hdrs === 3 && hookGrouped.menu === 'Group by post'
          && hookF.groupByPost === 0 && hookFlat.hdrs === 0 && hookFlat.menu === 'Flat',
        { flat0, menuOpts, grouped, selGrouped: selGrouped && selGrouped.selected, viewerGrouped, afterSettings, flat1, hookG, hookGrouped, hookF, hookFlat });
      await recordConsole('3c');
    }

    // ---------------- 4) Viewer ----------------
    {
      await prepare(origin + '/@' + handle, {});
      await openPanelViaEdge();
      const done = await waitScanDone(25000);
      await sleep(150);
      const vid = videoIds[0];
      const pid = photoIds[0];
      // image viewer: letterbox click closes
      await ev(cdp, `document.querySelector('#xft-panel [data-tk-key="${pid}:0"]').click()`);
      await sleep(120);
      const vImg = await ui();
      const imgDom = await ev(cdp, `({ viewer: !!document.getElementById('xft-viewer'), stage: !!document.querySelector('#xft-viewer .xft-vstage'), img: !!document.querySelector('#xft-viewer img'), thumbs: document.querySelectorAll('#xft-viewer .xft-vthumb').length })`);
      await ev(cdp, 'document.querySelector("#xft-viewer .xft-vstage").click()');
      await sleep(260);
      const closed1 = await ev(cdp, '!!document.getElementById("xft-viewer")');
      // reopen image, Esc closes
      await ev(cdp, `document.querySelector('#xft-panel [data-tk-key="${pid}:0"]').click()`);
      await sleep(120);
      await ev(cdp, 'document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
      await sleep(260);
      const closed2 = await ev(cdp, '!!document.getElementById("xft-viewer")');
      // video viewer: clean preview, controls, click video keeps open
      await ev(cdp, `document.querySelector('#xft-panel [data-tk-key="${vid}:0"]').click()`);
      await sleep(80);
      const vVid = await ui();
      const vidDom = await ev(cdp, `(() => { const v = document.querySelector('#xft-viewer video'); return v ? { src: v.src, attrSrc: v.getAttribute('src'), controls: v.hasAttribute('controls'), playsinline: v.hasAttribute('playsinline'), poster: v.getAttribute('poster') || '' } : null; })()`);
      await ev(cdp, '(() => { const v = document.querySelector("#xft-viewer video"); if (v) v.click(); })()');
      await sleep(80);
      const vStill = await ui();
      const previewOk = !!vVid && new RegExp('/media/' + vid + '/1080-h264\\.mp4$').test(vVid.viewer.previewUrl.replace(/[?#].*$/, ''))
        && !/watermark|download/i.test(vidDom.src + ' ' + vidDom.attrSrc + ' ' + vVid.viewer.previewUrl);
      // close video with Close button
      await ev(cdp, '([...document.querySelectorAll("#xft-viewer .xft-viewer-bar button")].find(b => /Close/.test(b.textContent))).click()');
      await sleep(260);
      // seed 100 items: filmstrip bounded + prev/next stage updates
      const seed = buildSeedPosts(origin, 1, 100, {});
      await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.seed(' + JSON.stringify(seed) + ')');
      await sleep(200);
      await ev(cdp, 'document.querySelector("#xft-panel [data-tk-key=\\"seedp0:0\\"]").click()');
      await sleep(140);
      const vSeed0 = await ui();
      const stripCount = await ev(cdp, 'document.querySelectorAll("#xft-viewer .xft-vthumb").length');
      const info0 = await ev(cdp, 'document.querySelector("#xft-viewer .xft-viewer-bar span:first-child").textContent');
      await ev(cdp, '([...document.querySelectorAll("#xft-viewer .xft-viewer-bar button")].find(b => /Next/.test(b.textContent))).click()');
      await sleep(140);
      const vSeed1 = await ui();
      const info1 = await ev(cdp, 'document.querySelector("#xft-viewer .xft-viewer-bar span:first-child").textContent');
      check('4 viewer: tile opens, image letterbox click + Esc close, video controls/clean preview (never watermark), bounded filmstrip, prev/next updates stage',
        done.ok && vImg.viewer.open && vImg.viewer.kind === 'image' && imgDom.viewer && imgDom.stage && imgDom.img
          && !closed1 && !closed2
          && !!vVid && vVid.viewer.open && vVid.viewer.kind === 'video' && !!vidDom && vidDom.controls && vidDom.playsinline && previewOk
          && vStill.viewer.open && vStill.viewer.kind === 'video'
          && vSeed0.viewer.open && vSeed0.viewer.total === 100 && stripCount > 1 && stripCount <= 33 && stripCount < 100
          && vSeed1.viewer.index === 1 && vSeed1.viewer.previewUrl !== vSeed0.viewer.previewUrl
          && /2\/100/.test(info1) && info0 !== info1,
        { done: done.ok, vImg: vImg && vImg.viewer, imgDom, closed: [closed1, closed2], vVid: vVid && vVid.viewer, vidDom, previewOk, vStill: vStill && vStill.viewer.open, seed: { v0: vSeed0 && vSeed0.viewer, stripCount, info0, v1: vSeed1 && vSeed1.viewer, info1 } });
      await recordConsole('4');
    }

    // ---------------- 4b) Viewer sync during scan + fallback filtering ----------------
    {
      await prepare(origin + '/@' + handle, { settings: { autoScan: 1, dismissLoginWall: 1, maxPosts: 0 }, mode: { apiDelayMs: { 2: 900, 3: 900 } } });
      await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.open()');
      const firstVid = await waitUntil(async () => {
        const r = await ev(cdp, `(() => {
          const cell = document.querySelector('#xft-panel .xft-tk-cell[data-tk-kind="video"]');
          const s = window.__XFT_TK_UI_FOR_TESTS.state();
          return { cell: cell ? cell.getAttribute('data-tk-key') : '', scanning: s.scanning, posts: s.postCount };
        })()`);
        return r && r.cell && r.scanning ? { ok: true, value: r } : { ok: false, value: r };
      }, 12000, 60);
      let syncProbe = null;
      if (firstVid.ok) {
        const vidKey = firstVid.value.cell;
        await ev(cdp, 'document.querySelector(\'#xft-panel [data-tk-key="' + vidKey + '"]\').click()');
        await sleep(120);
        const before = await ev(cdp, `(() => {
          const v = document.querySelector('#xft-viewer video');
          window.__tkVNode = v || null;
          window.__tkVSrc = v ? v.src : '';
          const s = window.__XFT_TK_UI_FOR_TESTS.state();
          return { key: s.viewer.key, open: s.viewer.open, hasVideo: !!v, src: window.__tkVSrc, posts: s.postCount, scan: s.scan.state };
        })()`);
        const extra = buildSeedPosts(origin, 1, 2, {});
        extra[0].id = 'appendedpost1';
        extra[0].items[0].key = 'appendedpost1:0';
        extra[0].items[0].postId = 'appendedpost1';
        extra[0].items[1].key = 'appendedpost1:1';
        extra[0].items[1].postId = 'appendedpost1';
        const appended = await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.append(' + JSON.stringify(extra) + ')');
        await sleep(180);
        const afterAppend = await ev(cdp, `(() => {
          const v = document.querySelector('#xft-viewer video');
          const s = window.__XFT_TK_UI_FOR_TESTS.state();
          return { nodeSame: !!v && v === window.__tkVNode, srcSame: !!v && v.src === window.__tkVSrc, src: v ? v.src : '', open: s.viewer.open, key: s.viewer.key, posts: s.postCount, scan: s.scan.state };
        })()`);
        const done = await waitScanDone(25000);
        const afterDone = await ev(cdp, `(() => {
          const v = document.querySelector('#xft-viewer video');
          const s = window.__XFT_TK_UI_FOR_TESTS.state();
          return { nodeSame: !!v && v === window.__tkVNode, srcSame: !!v && v.src === window.__tkVSrc, src: v ? v.src : '', open: s.viewer.open, key: s.viewer.key, posts: s.postCount, scan: s.scan.state };
        })()`);
        syncProbe = { vidKey, before, appended, afterAppend, done: done.ok, afterDone };
      }
      check('4b viewer sync: open video during active scan + hub append keeps viewer open and the same video DOM node/src',
        !!syncProbe && syncProbe.before.open && syncProbe.before.hasVideo && syncProbe.before.key === syncProbe.vidKey
          && syncProbe.before.scan === 'scanning' && syncProbe.before.src.indexOf('.mp4') > 0
          && syncProbe.appended === true && syncProbe.afterAppend.nodeSame === true && syncProbe.afterAppend.srcSame === true
          && syncProbe.afterAppend.open === true && syncProbe.afterAppend.key === syncProbe.vidKey
          && syncProbe.afterAppend.posts > syncProbe.before.posts
          && syncProbe.done && syncProbe.afterDone.nodeSame === true && syncProbe.afterDone.srcSame === true && syncProbe.afterDone.open === true,
        syncProbe);
      await recordConsole('4b');

      // fallback candidates, single info span, video filmstrip placeholder
      await prepare(origin + '/@' + handle, { settings: { autoScan: 0, dismissLoginWall: 1, maxPosts: 0 } });
      await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.open()');
      await sleep(100);
      const v1 = videoIds[0];
      const candPost = [{
        id: 'vcand1', handle: 'seed', createTime: 0,
        items: [
          {
            key: 'vcand1:0', postId: 'vcand1', index: 0, kind: 'video', poster: '', width: 1080, height: 1920,
            candidates: [
              { url: origin + '/media/' + v1 + '/watermarked.mp4', source: 'downloadAddr', watermarked: true, width: 1080, height: 1920, bitrate: 9000, codec: 'h264' },
              { url: origin + '/media/' + v1 + '/1080-h264.mp4', source: 'bitrateInfo', width: 1080, height: 1920, bitrate: 5000, codec: 'h264' },
              { url: origin + '/media/' + v1 + '/download.mp4', source: 'downloadAddr', width: 1080, height: 1920, bitrate: 8000, codec: 'h264' },
              { url: 'javascript:alert(1)', source: 'bitrateInfo', codec: 'h264' },
              { url: 'http://user:pass@example.invalid/v.mp4', source: 'bitrateInfo', codec: 'h264' },
              { url: origin + '/media/' + v1 + '/540-h264.mp4', source: 'bitrateInfo', width: 720, height: 1280, bitrate: 3000, codec: 'h264' }
            ],
            playable: null, hasCleanSource: true
          },
          {
            key: 'vcand1:1', postId: 'vcand1', index: 1, kind: 'video', poster: '', width: 1080, height: 1920,
            candidates: [{ url: origin + '/media/' + v1 + '/other.mp4', source: 'bitrateInfo', width: 1080, height: 1920, bitrate: 1000, codec: 'h264' }],
            playable: null, hasCleanSource: true
          }
        ]
      }];
      await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.seed(' + JSON.stringify(candPost) + ')');
      await sleep(140);
      const vFall = await ev(cdp, `(() => {
        const cell = document.querySelector('#xft-panel [data-tk-key="vcand1:0"]');
        if (cell) cell.click();
        const v = document.querySelector('#xft-viewer video');
        const spans = document.querySelectorAll('#xft-viewer .xft-viewer-bar > span');
        const thumbs = document.querySelectorAll('#xft-viewer .xft-vthumb');
        const thumbImgs = document.querySelectorAll('#xft-viewer .xft-vthumb img');
        const ph = document.querySelectorAll('#xft-viewer .xft-vthumb .xft-tk-ph');
        const s = window.__XFT_TK_UI_FOR_TESTS.state();
        const out = {
          open: s.viewer.open, kind: s.viewer.kind, spans: spans.length, spanText: spans[0] ? spans[0].textContent : '',
          thumbs: thumbs.length, thumbImgs: thumbImgs.length, ph: ph.length,
          src: v ? (v.getAttribute('src') || '') : '', previewUrl: s.viewer.previewUrl, errs: window.__errs.slice()
        };
        if (v) {
          v.dispatchEvent(new Event('error'));
          out.srcAfter1 = v.getAttribute('src') || '';
          v.dispatchEvent(new Event('error'));
          out.srcAfter2 = v.getAttribute('src') || '';
        }
        return out;
      })()`);
      check('4b viewer candidates: fallback skips watermarked/download/bad/credential URLs; single info span; video without poster uses filmstrip placeholder (no preview <img>)',
        vFall && vFall.open && vFall.kind === 'video'
          && vFall.spans === 1 && /^1\/2 · #vcand1 #1$/.test(vFall.spanText)
          && vFall.thumbs === 2 && vFall.thumbImgs === 0 && vFall.ph === 2
          && /\/1080-h264\.mp4$/.test(vFall.src) && /\/540-h264\.mp4$/.test(vFall.srcAfter1) && /\/540-h264\.mp4$/.test(vFall.srcAfter2)
          && !/watermark|download\.mp4|javascript|user:pass/i.test([vFall.src, vFall.srcAfter1, vFall.srcAfter2, vFall.previewUrl].join(' '))
          && vFall.errs.length === 0,
        vFall);
      await recordConsole('4b-fallback');
    }

    // ---------------- 5) Filters + download handoff ----------------
    {
      await prepare(origin + '/@' + handle, {});
      await ev(cdp, 'window.__XFT_TK_DL_STUB_FOR_TESTS = { calls: [], start: function (jobs, opts) { this.calls.push({ jobs: jobs, opts: opts }); } }');
      await openPanelViaEdge();
      const done = await waitScanDone(25000);
      await sleep(150);
      // Download all on All filter
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-tk-toolbar button")].find(b => /Download all/.test(b.textContent))).click()');
      await sleep(80);
      const allDl = await ui();
      const stub1 = await ev(cdp, 'window.__XFT_TK_DL_STUB_FOR_TESTS.calls.slice()');
      // Videos filter + Download all
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-subtab")].find(b => b.textContent.startsWith("Videos"))).click()');
      await sleep(120);
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-tk-toolbar button")].find(b => /Download all/.test(b.textContent))).click()');
      await sleep(80);
      const vidDl = await ui();
      const stub2 = await ev(cdp, 'window.__XFT_TK_DL_STUB_FOR_TESTS.calls.slice()');
      // Photos: select two, Download selected
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-subtab")].find(b => b.textContent.startsWith("Photos"))).click()');
      await sleep(120);
      await ev(cdp, '(() => { const cbs = [...document.querySelectorAll("#xft-panel .xft-tk-cell .xft-selbox")]; if (cbs[0]) cbs[0].click(); if (cbs[1]) cbs[1].click(); })()');
      await sleep(100);
      const selS = await ui();
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-tk-toolbar button")].find(b => /Download selected/.test(b.textContent))).click()');
      await sleep(80);
      const selDl = await ui();
      const stub3 = await ev(cdp, 'window.__XFT_TK_DL_STUB_FOR_TESTS.calls.slice()');
      const selBtns = await ev(cdp, `(() => { const bs = [...document.querySelectorAll('#xft-panel .xft-tk-toolbar button')]; const allB = bs.find(b => /Download all/.test(b.textContent)); const selB = bs.find(b => /Download selected/.test(b.textContent)); return { allDisabled: allB ? allB.disabled : null, selDisabled: selB ? selB.disabled : null, selHidden: selB ? getComputedStyle(selB).display === 'none' : null }; })()`);
      // Videos filter while selected photos hidden: Download selected disabled and hook returns null
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-subtab")].find(b => b.textContent.startsWith("Videos"))).click()');
      await sleep(120);
      const hiddenSelBtns = await ev(cdp, `(() => { const bs = [...document.querySelectorAll('#xft-panel .xft-tk-toolbar button')]; const selB = bs.find(b => /Download selected/.test(b.textContent)); return { selDisabled: selB ? selB.disabled : null, selHidden: selB ? getComputedStyle(selB).display === 'none' : null }; })()`);
      const callsBefore = stub3.length;
      const hiddenRes = await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.clickDownload("selected")');
      const callsAfter = await ev(cdp, 'window.__XFT_TK_DL_STUB_FOR_TESTS.calls.length');
      const ad = allDl.lastDownload;
      const vd = vidDl.lastDownload;
      const sd = selDl.lastDownload;
      const stubUsed = !!(ad && ad.engine === 'stub');
      const flatEntries = ad ? ad.jobs.map((j) => j.entry) : [];
      const flatOk = !!ad && ad.jobs.length === 12
        && ad.jobs.every((j) => /^(Videos|Pics)\/post_\d+_\d{2}\.(mp4|jpg)$/.test(j.entry)
          && j.dir === (j.kind === 'video' ? 'Videos' : 'Pics')
          && j.name === 'post_' + j.postId + '_' + String(j.index + 1).padStart(2, '0') + (j.kind === 'video' ? '.mp4' : '.jpg')
          && j.entry === j.dir + '/' + j.name)
        && ad.jobs.filter((j) => j.kind === 'video').length === 3
        && ad.jobs.filter((j) => j.kind === 'image').length === 9
        && new Set(flatEntries).size === 12;
      check('5 filters + download: Download all/selected build jobs over current filtered/selected items, clean zip name, flat Videos/Pics entries, no hidden jobs, stub receives them',
        done.ok && !!ad && ad.total === 12 && ad.jobs.length === 12 && ad.zipName === '@demo_user - TikTok.zip' && flatOk
          && !!vd && vd.total === 3 && vd.jobs.length === 3 && vd.zipName === '@demo_user - TikTok.zip' && vd.jobs.every((j) => j.kind === 'video' && j.entry === 'Videos/' + j.name && !/watermark|download/i.test(JSON.stringify(j.candidates)))
          && !!sd && sd.total === 2 && sd.jobs.length === 2 && sd.zipName === '@demo_user - TikTok.zip' && sd.jobs.every((j) => j.kind === 'image' && j.entry === 'Pics/' + j.name && selS.selected.indexOf(j.key) >= 0)
          && (!stubUsed || (stub1.length === 1 && stub2.length === 2 && stub3.length === 3 && stub2[1].jobs.length === 3 && stub3[2].jobs.length === 2 && stub1[0].opts.zipName === '@demo_user - TikTok.zip' && stub3[2].opts.zipName === '@demo_user - TikTok.zip'))
          && selBtns.selHidden === false && hiddenSelBtns.selDisabled === true
          && hiddenRes === null && callsAfter === callsBefore,
        { done: done.ok, all: ad && { total: ad.total, zip: ad.zipName, engine: ad.engine, flatOk }, vid: vd && { total: vd.total, keys: vd.keys, zip: vd.zipName }, sel: sd && { total: sd.total, keys: sd.keys, zip: sd.zipName, sel: selS.selected }, stubUsed, stubLens: [stub1.length, stub2.length, stub3.length], selBtns, hiddenSelBtns, hiddenRes, calls: [callsBefore, callsAfter] });
      // Switch grid mode to Group by post via toolbar, then download all: nested post folders with Pics/Videos
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-subtab")].find(b => b.textContent.startsWith("All"))).click()');
      await sleep(120);
      await ev(cdp, 'document.querySelector("#xft-panel .xft-tk-toolbar .xft-menu-btn").click()');
      await sleep(60);
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-tk-toolbar .xft-fpop button")].find(b => /^Group by post$/.test(b.textContent.trim()))).click()');
      await sleep(160);
      const groupState = await ui();
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-tk-toolbar button")].find(b => /Download all/.test(b.textContent))).click()');
      await sleep(80);
      const groupDl = await ui();
      const stub4 = await ev(cdp, 'window.__XFT_TK_DL_STUB_FOR_TESTS.calls.slice()');
      const gd = groupDl.lastDownload;
      const groupEntries = gd ? gd.jobs.map((j) => j.entry) : [];
      const groupOk = !!gd && gd.total === 12 && gd.jobs.length === 12 && gd.zipName === '@demo_user - TikTok.zip'
        && gd.jobs.every((j) => /^post_\d+\/(Videos|Pics)\/\d{2}\.(mp4|jpg)$/.test(j.entry)
          && j.dir === 'post_' + j.postId + '/' + (j.kind === 'video' ? 'Videos' : 'Pics')
          && j.name === String(j.index + 1).padStart(2, '0') + (j.kind === 'video' ? '.mp4' : '.jpg')
          && j.entry === j.dir + '/' + j.name)
        && gd.jobs.filter((j) => j.kind === 'video').length === 3
        && gd.jobs.filter((j) => j.kind === 'image').length === 9
        && new Set(groupEntries).size === 12
        && selS.selected.length === 2 && selS.selected.every((k) => groupState.selected.indexOf(k) >= 0);
      check('5c grouped download: toolbar Group by post passes current mode; entries are post_<id>/Videos|Pics/<NN>; selection unchanged',
        groupState && groupState.settings && groupState.settings.groupByPost === 1 && groupOk
          && (!stubUsed || (stub4.length === 4 && stub4[3].jobs.length === 12 && stub4[3].opts.zipName === '@demo_user - TikTok.zip')),
        { groupByPost: groupState && groupState.settings && groupState.settings.groupByPost, gd: gd && { total: gd.total, zip: gd.zipName, first: groupEntries[0] }, groupEntries: groupEntries.slice(0, 4), selected: groupState && groupState.selected, selKeys: selS.selected, stubLen: stub4.length });
      await recordConsole('5');
    }

    // ---------------- 5b) Download start false + zip busy ----------------
    {
      await prepare(origin + '/@' + handle, { settings: { autoScan: 0, dismissLoginWall: 1, maxPosts: 0 } });
      await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.open()');
      await sleep(100);
      const seed = buildSeedPosts(origin, 1, 2, {});
      await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.seed(' + JSON.stringify(seed) + ')');
      await sleep(120);
      const falseProbe = await ev(cdp, `(() => {
        window.__XFT_TK_DL_STUB_FOR_TESTS = { calls: 0, start: function () { this.calls += 1; return false; } };
        const res = window.__XFT_TK_UI_FOR_TESTS.clickDownload('all');
        const s = window.__XFT_TK_UI_FOR_TESTS.state();
        const n = document.querySelector('#xft-panel > .xft-note');
        return {
          res: res ? { called: res.called, engine: res.engine, error: res.error, total: res.total } : null,
          calls: window.__XFT_TK_DL_STUB_FOR_TESTS.calls,
          note: n ? n.textContent : '',
          noteDisp: n ? getComputedStyle(n).display : '',
          last: s.lastDownload ? { called: s.lastDownload.called, error: s.lastDownload.error } : null
        };
      })()`);
      const zipProbe = await ev(cdp, `(() => {
        delete window.__XFT_TK_DL_STUB_FOR_TESTS;
        window.__zprobe = null;
        const H = window.__XFT_TK_DL_FOR_TESTS;
        const job = {
          key: 'zprobe:0', kind: 'image', postId: 'zprobe', index: 0, name: '01.jpg',
          entry: 'post_zprobe/01.jpg',
          candidates: [{ url: ${JSON.stringify(origin + '/media/' + photoIds[0] + '/img0-orig.jpg')}, source: 'image' }]
        };
        const started = H.start([job], {
          zipName: 'zprobe.zip',
          onUpdate: function (st) {
            if (window.__zprobe || !st) return;
            if (!(st.zipBusy || st.phase === 'zip')) return;
            const r = window.__XFT_TK_UI_FOR_TESTS.clickDownload('all');
            const ui = window.__XFT_TK_UI_FOR_TESTS.state();
            const n = document.querySelector('#xft-panel > .xft-note');
            window.__zprobe = {
              phase: st.phase, zipBusy: st.zipBusy,
              res: r === null ? null : { called: r.called, engine: r.engine },
              note: n ? n.textContent : '',
              last: ui.lastDownload ? { called: ui.lastDownload.called, engine: ui.lastDownload.engine } : null
            };
          }
        });
        return { started: started, immediate: window.__zprobe };
      })()`);
      const zp = await waitUntil(async () => {
        const r = await ev(cdp, 'window.__zprobe');
        return r ? { ok: true, value: r } : { ok: false };
      }, 12000, 50);
      check('5b download handoff: false tkDlStart is reported (not Queued) and zip/zipBusy blocks a second start',
        falseProbe && falseProbe.res && falseProbe.res.called === false && falseProbe.res.engine === 'stub'
          && falseProbe.calls === 1 && !/Queued/i.test(falseProbe.note) && /could not start/i.test(falseProbe.note)
          && falseProbe.noteDisp !== 'none' && falseProbe.last && falseProbe.last.called === false
          && zipProbe && zipProbe.started === true && zp.ok
          && zp.value && zp.value.res === null && zp.value.zipBusy === true && zp.value.phase === 'zip'
          && !/Queued/i.test(zp.value.note) && /already running/i.test(zp.value.note)
          && zp.value.last && zp.value.last.called === false,
        { falseProbe, zipProbe, zp: zp.value || null });
      await recordConsole('5b');
    }

    // ---------------- 6) Settings ----------------
    {
      await prepare(origin + '/@' + handle, { settings: { autoScan: 0, dismissLoginWall: 1, maxPosts: 0 } });
      await openPanelViaEdge();
      await sleep(700);
      const sIdle = await ui();
      const apiIdle = fx.stats().apiHits;
      // click Scan button -> starts
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-head button")].find(b => b.textContent.trim() === "Scan")).click()');
      const scanning = await waitUi((s) => s.scan.state === 'scanning' || s.scan.state === 'done', 5000);
      const done = await waitScanDone(25000);
      // settings view: sort/gm checks
      await ev(cdp, 'document.querySelector("#xft-panel .xft-head button[title=\\"Settings\\"]").click()');
      await sleep(180);
      const setDom = await ev(cdp, `(() => {
        const rows = [...document.querySelectorAll('#xft-panel .xft-settings .xft-set-row')];
        return { open: !!document.querySelector('#xft-panel .xft-settings') && !document.querySelector('#xft-panel .xft-settings').hidden, rows: rows.map(r => r.textContent) };
      })()`);
      // toggle dismiss checkbox off then on
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-settings input[type=checkbox]")][0]).click()');
      await sleep(80);
      const gm1 = await ev(cdp, 'JSON.parse(localStorage.getItem("xft_xfThreadTools:tkSettings"))');
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-settings input[type=checkbox]")][0]).click()');
      await sleep(80);
      // maxPosts invalid + clamp + valid via input change
      const setMax = async (val) => ev(cdp, `(() => { const ii = document.querySelectorAll('#xft-panel .xft-settings .xft-input')[0]; ii.value = ${JSON.stringify(val)}; ii.dispatchEvent(new Event('change', { bubbles: true })); return { val: ii.value }; })()`);
      await setMax('-5');
      await sleep(60);
      const gmNeg = await ev(cdp, 'JSON.parse(localStorage.getItem("xft_xfThreadTools:tkSettings"))');
      const negVal = await ev(cdp, 'document.querySelector("#xft-panel .xft-settings .xft-input").value');
      await setMax('99999999');
      await sleep(60);
      const gmClamp = await ev(cdp, 'JSON.parse(localStorage.getItem("xft_xfThreadTools:tkSettings"))');
      await setMax('3');
      await sleep(60);
      const gm3 = await ev(cdp, 'JSON.parse(localStorage.getItem("xft_xfThreadTools:tkSettings"))');
      const keys = await ev(cdp, 'Object.keys(localStorage)');
      const rawKey = await ev(cdp, 'localStorage.getItem("xfThreadTools:tkSettings")');
      const sAfter = await ui();
      const hookSet = await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.setSetting({ maxPosts: -9, autoScan: 0 })');
      check('6 settings: autoScan=0 blocks auto start, Scan starts; toggles persist to GM key and apply; maxPosts sanitized/clamped; no raw localStorage key',
        sIdle.scan.state === 'idle' && apiIdle === 0
          && scanning.ok && done.ok && done.value.itemCount === 12
          && setDom.open && setDom.rows.length === 3 && /Dismiss login wall/.test(setDom.rows[0]) && /Auto-scan/.test(setDom.rows[1]) && /Max posts/.test(setDom.rows[2])
          && gm1 && gm1.dismissLoginWall === 0
          && gmNeg && gmNeg.maxPosts === 0 && negVal === '0'
          && gmClamp && gmClamp.maxPosts === 10000
          && gm3 && gm3.maxPosts === 3
          && keys.every((k) => k.startsWith('xft_')) && rawKey === null
          && sAfter.settings.maxPosts === 3
          && hookSet.maxPosts === 0 && hookSet.autoScan === 0,
        { sIdle: sIdle && { state: sIdle.scan.state, api: apiIdle }, scanning: scanning.ok, done: { ok: done.ok, items: done.value && done.value.itemCount }, setDom, gm1, gmNeg, negVal, gmClamp, gm3, keys, rawKey, sAfter: sAfter && sAfter.settings, hookSet });
      await recordConsole('6');
    }

    // ---------------- 7) Single post route + empty/gated ----------------
    {
      const pid = photoIds[0];
      const url = origin + '/@' + handle + '/photo/' + pid;
      await prepare(url, {});
      await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.open()');
      await sleep(600);
      const s = await ui();
      const dom = await ev(cdp, `({ cells: document.querySelectorAll('#xft-panel .xft-tk-cell').length, kinds: [...new Set([...document.querySelectorAll('#xft-panel .xft-tk-cell')].map(c => c.getAttribute('data-tk-kind')))], rescan: [...document.querySelectorAll('#xft-panel .xft-head button')].map(b => b.textContent.trim()), scanDisp: (() => { const b = [...document.querySelectorAll('#xft-panel .xft-head button')].find(x => x.textContent.trim() === 'Scan'); return b ? getComputedStyle(b).display : null; })() })`);
      const st = fx.stats();
      await sleep(600);
      const st2 = fx.stats();
      // empty SSR post route
      const emptyId = ids[0];
      await prepare(origin + '/@' + handle + '/video/' + emptyId, {
        prepare: '(() => { const el = document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__"); if (el) el.textContent = JSON.stringify({ __DEFAULT_SCOPE__: {} }); })()'
      });
      await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.open()');
      await sleep(250);
      const sEmpty = await ui();
      const emptyDom = await ev(cdp, `({ emptyText: (document.querySelector('#xft-panel .xft-tk-body .xft-empty') || {}).textContent || '', rescan: [...document.querySelectorAll('#xft-panel .xft-head button')].filter(b => /Rescan/.test(b.textContent)).map(b => getComputedStyle(b).display) })`);
      // gated SSR (login) post route
      await prepare(origin + '/@' + handle + '/video/' + emptyId, {
        prepare: '(() => { const el = document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__"); if (el) el.textContent = JSON.stringify({ statusCode: 0, kind: "login", redirectedToLogin: true }); })()'
      });
      await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.open()');
      await sleep(250);
      const sGate = await ui();
      const gateDom = await ev(cdp, `(() => { const n = document.querySelector('#xft-panel > .xft-note'); return { note: n ? n.textContent : '', noteDisp: n ? getComputedStyle(n).display : '', emptyText: (document.querySelector('#xft-panel .xft-tk-body .xft-empty') || {}).textContent || '', rescan: [...document.querySelectorAll('#xft-panel .xft-head button')].filter(b => /Rescan/.test(b.textContent)).length }; })()`);
      check('7 single post: no scan, 3 carousel slides listed, Scan hidden, Rescan available; empty SSR shows Rescan empty state; login gate shows notice',
        s.route.kind === 'post' && s.route.postId === pid && s.postCount === 1 && s.itemCount === 3 && s.counts.image === 3
          && s.scan.state === 'done' && dom.cells === 3 && dom.kinds.length === 1 && dom.kinds[0] === 'image'
          && /Rescan/.test(dom.rescan.join('|')) && dom.scanDisp === 'none'
          && st.apiHits === 0 && st.detailHits === 0 && st2.apiHits === 0
          && sEmpty.postCount === 1 && sEmpty.scan.state === 'idle' && /Rescan/.test(emptyDom.emptyText)
          && emptyDom.rescan.length === 1 && emptyDom.rescan[0] !== 'none'
          && sGate.scan.state === 'paused' && sGate.scan.errorKind === 'login'
          && /Login required/.test(gateDom.note) && gateDom.noteDisp !== 'none' && /Login required/.test(gateDom.emptyText)
          && gateDom.rescan >= 1,
        { single: { route: s.route, post: s.postCount, items: s.itemCount, state: s.scan.state, dom }, api: [st.apiHits, st.detailHits, st2.apiHits], empty: { s: sEmpty && { posts: sEmpty.postCount, state: sEmpty.scan.state }, emptyDom }, gate: { state: sGate && sGate.scan.state, kind: sGate && sGate.scan.errorKind, gateDom } });
      await recordConsole('7');
    }

    // ---------------- 8) SPA route change ----------------
    {
      await prepare(origin + '/@' + handle, {});
      await openPanelViaEdge();
      const done = await waitScanDone(25000);
      await sleep(150);
      // select one tile + open viewer + switch filter
      await ev(cdp, '(() => { const cell = document.querySelector("#xft-panel .xft-tk-cell"); if (cell) { const cb = cell.querySelector(".xft-selbox"); if (cb) cb.click(); cell.click(); } })()');
      await sleep(150);
      await ev(cdp, '([...document.querySelectorAll("#xft-panel .xft-subtab")].find(b => b.textContent.startsWith("Videos"))).click()');
      await sleep(120);
      const before = await ui();
      const videoId = videoIds[0];
      const apiBefore = fx.stats().apiHits;
      const pushed = await ev(cdp, `(async () => {
        const html = await window.fetch('/@${handle}/video/${videoId}').then(r => r.text());
        const m = /<script[^>]*id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\\s\\S]*?)<\\/script>/i.exec(html);
        const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
        if (el && m) el.textContent = m[1];
        const main = document.querySelector('main');
        if (main) main.innerHTML = '<a class="tk-cell" data-post-id="${videoId}" href="/@${handle}/video/${videoId}">post ${videoId}</a>';
        history.pushState({}, '', '/@${handle}/video/${videoId}');
        window.dispatchEvent(new PopStateEvent('popstate'));
        return { parsed: !!m, path: location.pathname };
      })()`);
      await sleep(300);
      const after = await ui();
      const apiAfter = fx.stats().apiHits;
      const domAfter = await ev(cdp, `({ viewer: !!document.getElementById('xft-viewer'), cells: [...document.querySelectorAll('#xft-panel .xft-tk-cell')].map(c => c.getAttribute('data-tk-key')), title: document.querySelector('#xft-panel .xft-title').textContent, activeTab: (document.querySelector('#xft-panel .xft-subtab.xft-tab-active') || {}).textContent || '' })`);
      await sleep(500);
      const apiStill = fx.stats().apiHits;
      check('8 SPA route change: profile -> post clears selection/viewer/filter, title updates, post items shown, no scan requests',
        done.ok && pushed.parsed && before.selected.length >= 1 && before.viewer.open
          && after.route.kind === 'post' && after.route.postId === videoId && after.postCount === 1 && after.itemCount === 1
          && after.selected.length === 0 && after.viewer.open === false && after.filter === 'all'
          && domAfter.title === '#' + videoId && domAfter.cells.indexOf(videoId + ':0') >= 0 && !domAfter.viewer
          && /All/.test(domAfter.activeTab)
          && apiAfter === apiBefore && apiStill === apiBefore,
        { before: before && { sel: before.selected, viewer: before.viewer.open, filter: before.filter }, pushed, after: after && { route: after.route, posts: after.postCount, items: after.itemCount, sel: after.selected, viewer: after.viewer.open, filter: after.filter }, domAfter, api: [apiBefore, apiAfter, apiStill] });
      await recordConsole('8');
    }

    // ---------------- 9) console + styles + locks ----------------
    {
      await prepare(origin + '/@' + handle, {});
      await openPanelViaEdge();
      const done = await waitScanDone(25000);
      await sleep(150);
      const info = await ev(cdp, `(() => {
        const p = document.getElementById('xft-panel');
        const cs = p ? getComputedStyle(p) : null;
        const row = document.querySelector('#xft-panel .xft-tk-row');
        const rs = row ? getComputedStyle(row) : null;
        const root = getComputedStyle(document.documentElement);
        const styles = [...document.querySelectorAll('style')].map(s => s.textContent || '').join('\\n');
        const stopBtn = [...document.querySelectorAll('#xft-panel .xft-head button')].find(b => /Stop/.test(b.textContent));
        return {
          panelWidth: p ? Math.round(p.getBoundingClientRect().width) : 0,
          panelDisplay: cs ? cs.display : '',
          cols: rs ? rs.gridTemplateColumns.split(' ').length : 0,
          colsVar: root.getPropertyValue('--xft-grid-cols').trim(),
          accent: root.getPropertyValue('--xft-c-accent').trim(),
          dur: root.getPropertyValue('--xft-dur-base').trim(),
          hostDef: styles.includes('#xft-panel [hidden],#xft-viewer [hidden],#xft-edge-btn[hidden],[class^="xft-"][hidden],[class*=" xft-"][hidden]{display:none!important}') && styles.includes('svg.xft-i,svg.xft-i *{fill:none!important'),
          nowallCss: styles.includes('html[data-xft-tk-nowall="1"]'),
          panels: document.querySelectorAll('#xft-panel').length,
          stopHiddenDisp: stopBtn ? getComputedStyle(stopBtn).display : null
        };
      })()`);
      styleInfo = info;
      const uiSrc = readFileSync(new URL('../src/rt-tk-ui.js', import.meta.url), 'utf8');
      const bootSrc = readFileSync(new URL('../src/rt-tk-boot.js', import.meta.url), 'utf8');
      const dlSrc = readFileSync(new URL('../src/rt-tk-download.js', import.meta.url), 'utf8');
      const cssSrc = readFileSync(new URL('../src/ui/rt-uicss.js', import.meta.url), 'utf8');
      const localExact = '/^(localhost|127\\.0\\.0\\.1)$/';
      const locks = {
        noCreate: !/document\.createElement/.test(uiSrc + bootSrc),
        noInner: !/innerHTML\s*=/.test(uiSrc + bootSrc),
        noStyle: !/\.style\./.test(uiSrc + bootSrc),
        noSelect: !/createElement\(\s*['"]select['"]/.test(uiSrc + bootSrc),
        hostRules: cssSrc.includes('#xft-panel [hidden],#xft-viewer [hidden],#xft-edge-btn[hidden],[class^="xft-"][hidden],[class*=" xft-"][hidden]{display:none!important}'),
        usesComponents: /uiSurface\(\{\s*kind:\s*'panel'/.test(uiSrc) && /uiSurface\(\{\s*kind:\s*'viewer'/.test(uiSrc) && /uiEdgeTab\(/.test(uiSrc) && /uiMediaFrame\(/.test(uiSrc) && /uiCheckbox\(/.test(uiSrc) && /uiTabs\(/.test(uiSrc),
        localExact: uiSrc.includes('const TK_UI_LOCAL_RE = ' + localExact + ';')
          && dlSrc.includes('.test(String(location.hostname || \'\'))') && dlSrc.indexOf('127\\.0\\.0\\.1') >= 0
          && bootSrc.includes(localExact) && !/TK_UI_LOCAL_RE = \/\^\(localhost\|127\\\.\)\//.test(uiSrc)
      };
      check('9 console clean; tokens/panel 560/4-col grid/styles + host defence loaded; component locks green in source',
        allConsoleIssues.length === 0 && done.ok
          && info.panelWidth === 560 && info.panelDisplay !== 'none' && info.cols === 4 && info.colsVar === '4'
          && !!info.accent && !!info.dur && info.hostDef && info.nowallCss && info.panels === 1
          && locks.noCreate && locks.noInner && locks.noStyle && locks.noSelect && locks.hostRules && locks.usesComponents && locks.localExact,
        { consoleIssues: allConsoleIssues, info, locks });
    }

    const fails = results.filter((r) => !r.ok).length;
    console.log(fails ? '\n' + fails + ' FAIL' : '\nALL PASS');
    if (fails) {
      console.log('FAILED: ' + results.filter((r) => !r.ok).map((r) => r.name.split(':')[0]).join(', '));
    }
    process.exitCode = fails ? 1 : 0;
  } finally {
    try { if (cdp) cdp.close(); } catch (e) {}
    try { chrome.kill('SIGKILL'); } catch (e) {}
    await sleep(100);
    await fx.close().catch(() => {});
    rmSync(TMP, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error('PROBE ERROR:', e && e.stack || e); process.exit(1); });
