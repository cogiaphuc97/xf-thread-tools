// Headless CACHE probe against the LOCAL fixture server (0.47.0).
//
//   node tests/cache-headless.mjs
//
// Covers: stale extract-version cache is discarded and refetched at boot;
// persisted usage is loaded on boot; Settings cache usage reads it; the
// two-step Clear cache control empties posts/threads/thumbs/thumbsMeta and
// resets usage to 0. Requires Chrome (headless) + the BUILT bundle. Not part
// of npm test.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { startFixtureServer } from './fixture-server.mjs';
import { threadKeyFor } from '../src/parse.mjs';

const CHROME = process.env.CHROME || '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-cache-' + process.pid;
const PORT = 9442;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  [' + detail + ']' : ''));
}

const STUB = `
window.GM_getValue = function (k, d) {
  const v = localStorage.getItem('xft_' + k);
  return v === null ? d : JSON.parse(v);
};
window.GM_setValue = function (k, v) { localStorage.setItem('xft_' + k, JSON.stringify(v)); };
window.GM_deleteValue = function (k) { localStorage.removeItem('xft_' + k); };
window.GM_xmlhttpRequest = function (o) {
  const ctl = new AbortController();
  const t = o.timeout ? setTimeout(() => { try { ctl.abort(); } catch (e) {} if (o.ontimeout) o.ontimeout(); }, o.timeout) : 0;
  const hs = Object.assign({}, o.headers || {});
  const ref = hs.Referer; delete hs.Referer;
  fetch(o.url, { method: o.method || 'GET', signal: ctl.signal, headers: hs, referrer: ref, credentials: 'omit' })
    .then(async (r) => {
      clearTimeout(t);
      const res = { status: r.status, responseHeaders: [...r.headers.entries()].map(([k2, v2]) => k2 + ': ' + v2).join('\\r\\n') };
      if (o.responseType === 'blob') res.response = await r.blob();
      else res.responseText = await r.text();
      if (o.onload) o.onload(res);
    })
    .catch(() => { clearTimeout(t); if (o.onerror) o.onerror(); });
  return { abort: () => { try { ctl.abort(); } catch (e) {} } };
};
`;

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.addEventListener('open', () => {
      resolve({
        send(method, params = {}) {
          return new Promise((res, rej) => {
            const mid = ++id;
            pending.set(mid, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result)));
            ws.send(JSON.stringify({ id: mid, method, params }));
          });
        }
      });
    });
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

async function pageWs() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
      const page = list.find((t) => t.type === 'page' && t.url === 'about:blank') || list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch (e) { /* endpoint not up yet */ }
    await sleep(250);
  }
  throw new Error('chrome devtools endpoint never came up');
}

async function inject(cdp, stubPath) {
  const inj = await cdp.send('Runtime.evaluate', { expression: STUB + '\n' + readFileSync(stubPath, 'utf8') });
  if (inj.exceptionDetails) console.log('INJECT EXCEPTION:', JSON.stringify((inj.exceptionDetails.exception || {}).description || '').slice(0, 600));
}

async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP + '/profile', { recursive: true });
  const fx = await startFixtureServer({ pages: 3, perPage: 2, imgUrl: (n) => '/img/' + n + '.png' });
  const bundle = new URL('../xf-thread-tools.user.js', import.meta.url);
  const origin = new URL(fx.url).origin;
  const key777 = threadKeyFor(origin, '', 'threads', '777');
  const key999 = threadKeyFor(origin, '', 'threads', '999');
  const keyLegacy = threadKeyFor(origin, '', 'threads', 'legacy-888');

  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-features=Translate', '--window-size=1400,900',
    `--user-data-dir=${TMP}/profile`, '--remote-debugging-port=' + PORT,
    'about:blank'
  ], { stdio: 'ignore' });
  process.on('exit', () => { try { chrome.kill('SIGKILL'); } catch (e) {} });
  try {
    const cdp = await connect(await pageWs());
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: fx.url });
    await sleep(1500);
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 0, delayMs: 20, rowCap: 500, chunkSize: 50 })); true`);

    // 0) legacy v2 DB migrates in place to v3 (posts keyed by composite cacheKey)
    const legacySeeded = await ev(cdp, `(async () => {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('xf-thread-tools', 2);
        r.onupgradeneeded = () => {
          const d = r.result;
          d.createObjectStore('posts', { keyPath: 'postId' }).createIndex('threadKey', 'threadKey');
          d.createObjectStore('threads', { keyPath: 'threadKey' });
          d.createObjectStore('thumbs', { keyPath: 'key' });
          d.createObjectStore('thumbsMeta', { keyPath: 'key' });
        };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      await new Promise((res, rej) => {
        const tx = db.transaction('posts', 'readwrite');
        tx.objectStore('posts').put({ postId: 'legacy-1', threadKey: ${JSON.stringify(keyLegacy)}, pageN: 1, seq: 0, author: 'l', date: '', reactionCount: 0, bodyHtml: 'legacy-body-${'x'.repeat(100)}', links: [], images: [], videos: [], embeds: [] });
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
      db.close();
      return true;
    })()`);
    check('seeded legacy v2 posts store', legacySeeded === true);

    // 1) first inject upgrades the DB to v3 and migrates v2 posts in place
    await inject(cdp, bundle);
    await sleep(800);
    const migrated = await ev(cdp, `(async () => {
      const db = await new Promise((res, rej) => { const r = indexedDB.open('xf-thread-tools'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const info = await new Promise((res, rej) => {
        const tx = db.transaction('posts', 'readonly');
        const st = tx.objectStore('posts');
        const keyPath = st.keyPath;
        const all = st.getAll();
        tx.oncomplete = () => res({ keyPath, recs: all.result || [] });
        tx.onerror = () => rej(tx.error);
      });
      const version = db.version;
      db.close();
      return { version, keyPath: info.keyPath, recs: info.recs };
    })()`);
    const legacyRec = migrated.recs.find((r) => r.postId === 'legacy-1');
    check('IDB v3 migration: posts keyPath cacheKey, legacy v2 record keeps postId with composite cacheKey',
      migrated.version === 3 && migrated.keyPath === 'cacheKey' && !!legacyRec
        && legacyRec.cacheKey === keyLegacy + '\u0000' + 'legacy-1'
        && legacyRec.threadKey === keyLegacy,
      JSON.stringify({ version: migrated.version, keyPath: migrated.keyPath, legacy: legacyRec && { postId: legacyRec.postId, cacheKey: legacyRec.cacheKey, threadKey: legacyRec.threadKey } }));
    await cdp.send('Page.navigate', { url: fx.url });
    await sleep(1200);

    // seed a stale-version cache (extractVersion missing) marked complete
    const seeded = await ev(cdp, `(async () => {
      const db = await new Promise((res, rej) => { const r = indexedDB.open('xf-thread-tools'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      await new Promise((res, rej) => {
        const tx = db.transaction(['posts', 'threads'], 'readwrite');
        tx.objectStore('posts').put({ cacheKey: ${JSON.stringify(key777)} + String.fromCharCode(0) + 'stale-999', postId: 'stale-999', threadKey: ${JSON.stringify(key777)}, pageN: 1, seq: 0, author: 'stale', date: '', reactionCount: 0, bodyHtml: 'stale', links: [], images: ['http://127.0.0.1/img/stale.png'], videos: [], embeds: [] });
        tx.objectStore('threads').put({ threadKey: ${JSON.stringify(key777)}, pageCount: 3, postIds: ['stale-999'], pagesDone: [1, 2, 3], fetchedAt: Date.now(), complete: true });
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
      db.close();
      return true;
    })()`);
    check('seeded stale cache row', seeded === true && ((await fx.stats())['/threads/777/page-2'] || 0) === 0, JSON.stringify(await fx.stats()));

    // 2) enable autoFetch and inject again: stale meta/records must be dropped
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 1, delayMs: 20, rowCap: 500, chunkSize: 50 })); true`);
    await inject(cdp, bundle);
    for (let i = 0; i < 200 && !(await ev(cdp, `!!document.getElementById('xft-edge-btn')`)); i++) await sleep(10);
    await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`); // 0.52.3: auto-fetch kicks on first open
    let meta = null;
    let staleGone = false;
    let fetched2 = 0;
    for (let i = 0; i < 60; i++) {
      const st = await ev(cdp, `(async () => {
        const db = await new Promise((res, rej) => { const r = indexedDB.open('xf-thread-tools'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        const data = await new Promise((res, rej) => {
          const tx = db.transaction(['posts', 'threads'], 'readonly');
          const m = tx.objectStore('threads').get(${JSON.stringify(key777)});
          const p = tx.objectStore('posts').get(${JSON.stringify(key777)} + String.fromCharCode(0) + 'stale-999');
          const all = tx.objectStore('posts').getAll();
          tx.oncomplete = () => res({ meta: m.result || null, stale: !!p.result, ids: (all.result || []).map((r) => r.postId) });
        });
        db.close();
        return data;
      })()`);
      meta = st.meta;
      staleGone = st.stale === false;
      fetched2 = (await fx.stats())['/threads/777/page-2'] || 0;
      if (staleGone && meta && meta.extractVersion === 1 && fetched2 > 0 && st.ids.indexOf('1') >= 0) break;
      await sleep(300);
    }
    check('stale extract-version cache discarded and refetched', staleGone && !!meta && meta.extractVersion === 1 && fetched2 > 0,
      JSON.stringify({ staleGone, v: meta && meta.extractVersion, complete: meta && meta.complete, fetched2 }));
    check('fresh records present after refetch', !!meta && (meta.postIds || []).indexOf('1') >= 0, JSON.stringify(meta && meta.postIds));

    // 3) seed known post + thumb usage in a separate thread; reload; usage loads
    await ev(cdp, `(async () => {
      const db = await new Promise((res, rej) => { const r = indexedDB.open('xf-thread-tools'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const tk = ${JSON.stringify(key999)};
      await new Promise((res, rej) => {
        const tx = db.transaction(['posts', 'thumbs', 'thumbsMeta'], 'readwrite');
        for (let i = 0; i < 10; i++) {
          tx.objectStore('posts').put({ cacheKey: tk + String.fromCharCode(0) + 'bulk-' + i, postId: 'bulk-' + i, threadKey: tk, pageN: 1, seq: i, author: 'u', date: '', reactionCount: 0, bodyHtml: 'x'.repeat(50000), links: [], images: [], videos: [], embeds: [] });
        }
        tx.objectStore('thumbs').put({ key: 'k1', blob: new Blob(['x']) });
        tx.objectStore('thumbsMeta').put({ key: 'k1', bytes: 1048576, hits: 0, ts: Date.now() });
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
      db.close();
      return true;
    })()`);
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 0, delayMs: 20, rowCap: 500, chunkSize: 50 })); true`);
    await cdp.send('Page.navigate', { url: fx.url });
    await sleep(1200);
    await inject(cdp, bundle);
    await sleep(1200);

    // open panel + settings
    await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`);
    await sleep(400);
    await ev(cdp, `(() => { const b = [...document.querySelectorAll('#xft-panel button')].find((x) => /^Settings$/.test(x.textContent.trim())); if (b) b.click(); return !!b; })()`);
    await sleep(400);
    const usage1 = await ev(cdp, `(document.querySelector('.xft-settings .xft-set-cache') || {}).textContent || ''`);
    check('settings cache usage reflects persisted posts + thumbs', /^Cache: \d+\.\d MB \(posts [1-9]\d*\.\d MB · thumbs [1-9]\d*\.\d MB\)$/.test(usage1), JSON.stringify(usage1));

    // two-step Clear cache
    const clearInfo = await ev(cdp, `(() => {
      const btns = [...document.querySelectorAll('.xft-settings button')];
      const b = btns.find((x) => x.textContent.trim() === 'Clear cache');
      if (!b) return { found: false };
      b.click();
      const label1 = b.textContent.trim();
      b.click();
      return { found: true, label1 };
    })().valueOf()`);
    await sleep(500);
    check('Clear cache arms confirmation first', clearInfo.found && clearInfo.label1 === 'Confirm clear', JSON.stringify(clearInfo));

    const after = await ev(cdp, `(async () => {
      const db = await new Promise((res, rej) => { const r = indexedDB.open('xf-thread-tools'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const counts = await new Promise((res) => {
        const names = ['posts', 'threads', 'thumbs', 'thumbsMeta'];
        const tx = db.transaction(names, 'readonly');
        const out = {};
        let left = names.length;
        for (const n of names) {
          const rq = tx.objectStore(n).count();
          rq.onsuccess = () => { out[n] = rq.result; if (--left === 0) res(out); };
        }
      });
      db.close();
      const txt = (document.querySelector('.xft-settings .xft-set-cache') || {}).textContent || '';
      const btn = [...document.querySelectorAll('.xft-settings button')].find((x) => /Clear cache|Confirm clear/.test(x.textContent.trim()));
      return { counts, txt, btn: btn ? btn.textContent.trim() : null };
    })()`);
    // SPEC-02 R6: after clearAll() the Clear cache handler calls
    // resetThreadRuntime(), which re-seeds the live page and re-renders the
    // open grid. That re-caches the live page's thumbnails (2), so thumbs/
    // thumbsMeta may hold 0 or only that live reseed (<=2); posts/threads
    // must stay empty and usage must read 0.
    check('Clear cache empties all cache stores and resets usage', after.counts.posts === 0 && after.counts.threads === 0 && after.counts.thumbs <= 2 && after.counts.thumbsMeta <= 2 && /^Cache: 0\.0 MB/.test(after.txt) && after.btn === 'Clear cache',
      JSON.stringify(after));
    // clearAll() itself must wipe all four stores with no runtime reseed.
    const directClear = await ev(cdp, `(async () => {
      await window.__XFT_FETCH_FOR_TESTS.cache.clearAll();
      const db = await new Promise((res, rej) => { const r = indexedDB.open('xf-thread-tools'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const counts = await new Promise((res) => {
        const names = ['posts', 'threads', 'thumbs', 'thumbsMeta'];
        const tx = db.transaction(names, 'readonly');
        const out = {};
        let left = names.length;
        for (const n of names) {
          const rq = tx.objectStore(n).count();
          rq.onsuccess = () => { out[n] = rq.result; if (--left === 0) res(out); };
        }
      });
      db.close();
      return counts;
    })()`);
    check('clearAll() wipes all four stores directly', directClear.posts === 0 && directClear.threads === 0 && directClear.thumbs === 0 && directClear.thumbsMeta === 0, JSON.stringify(directClear));
    const fails = results.filter((r) => !r.ok).length;
    console.log(fails ? '\n' + fails + ' FAIL' : '\nALL PASS');
    process.exitCode = fails ? 1 : 0;
  } finally {
    try { chrome.kill('SIGKILL'); } catch (e) {}
    rmSync(TMP, { recursive: true, force: true });
    await fx.close().catch(() => {});
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
