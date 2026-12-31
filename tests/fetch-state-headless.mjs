// Headless FETCH/CACHE/RENDER STATE probe against LOCAL fixture servers
// (SPEC-01). Covers: completeness recompute on grow/shrink + pageN purge;
// Stop/abort during hung body and retry backoff + Retry-After; clearThread
// byte accounting; autoFetch=0 zero-record panel open; persisted partial
// no-auto-fetch + Resume; render signature notes/records; sorter wait on
// order flip; clone sanitization; resetThreadRuntime contract.
// Requires Chrome (headless) + the BUILT bundle. Not part of npm test.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import { startFixtureServer, threadHtml } from './fixture-server.mjs';
import { threadKeyFor } from '../src/parse.mjs';

const CHROME = process.env.CHROME || '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-fetch-state-' + process.pid;
const PORT = 9480;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  [' + detail + ']' : ''));
}

const STUB = `
window.__xss = 0;
window.__errs = [];
window.addEventListener('error', function (e) { if (e && e.message) window.__errs.push(String(e.message)); }, true);
window.addEventListener('unhandledrejection', function (e) { window.__errs.push('rejection: ' + String((e && e.reason && e.reason.message) || (e && e.reason))); });
window.GM_getValue = function (k, d) { const v = localStorage.getItem('xft_' + k); return v === null ? d : JSON.parse(v); };
window.GM_setValue = function (k, v) { localStorage.setItem('xft_' + k, JSON.stringify(v)); };
window.GM_deleteValue = function (k) { localStorage.removeItem('xft_' + k); };
window.GM_setClipboard = function (t) { window.__clip = t; };
window.GM_xmlhttpRequest = function (o) {
  const ctl = new AbortController();
  const t = o.timeout ? setTimeout(() => { try { ctl.abort(); } catch (e) {} if (o.ontimeout) o.ontimeout(o); }, o.timeout) : 0;
  const hs = Object.assign({}, o.headers || {});
  const ref = hs.Referer; delete hs.Referer;
  fetch(o.url, Object.assign({ method: o.method || 'GET', signal: ctl.signal, headers: hs, credentials: 'omit', body: o.data }, ref ? { referrer: ref } : { referrerPolicy: 'no-referrer' }))
    .then(async (r) => {
      clearTimeout(t);
      const res = { status: r.status, responseHeaders: [...r.headers.entries()].map(([k2, v2]) => k2 + ': ' + v2).join('\\r\\n') };
      if (o.responseType === 'stream' && r.body) {
        const [live, copy] = r.body.tee();
        if (o.onloadstart) o.onloadstart({ status: r.status, response: live });
        res.responseText = await new Response(copy).text();
      } else if (o.responseType === 'blob') res.response = await r.blob();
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
    let id = 0; const pending = new Map();
    ws.addEventListener('open', () => resolve({ send(method, params = {}) { return new Promise((res, rej) => { const mid = ++id; pending.set(mid, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result))); ws.send(JSON.stringify({ id: mid, method, params })); }); }, close() { try { ws.close(); } catch (e) {} } }));
    ws.addEventListener('error', () => reject(new Error('ws error')));
    ws.addEventListener('message', (ev) => { const msg = JSON.parse(ev.data); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } });
  });
}
async function ev(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('page eval failed: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 500));
  return r.result.value;
}

// custom local server for stall body / 500 retry / 429 Retry-After
function startStallServer() {
  const pageHtml = threadHtml(3, 1, () => []);
  const hits = { page1: 0, page2: 0, page3: 0, h429: 0 };
  const page2Times = [];
  let mode = 'normal';
  const openRes = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    res.on('error', () => {});
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/threads/777/' || u.pathname === '/threads/777') {
      hits.page1++;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(pageHtml(1));
      return;
    }
    if (u.pathname === '/threads/777/page-2') {
      hits.page2++;
      page2Times.push(Date.now());
      if (mode === 'hang') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.write('<!doctype html><html><head><title>hang</title></head><body>');
        openRes.push(res);
        return;
      }
      if (mode === '500') {
        res.writeHead(500, { 'content-type': 'text/html; charset=utf-8' });
        res.end('server error');
        return;
      }
      if (mode === '429') {
        hits.h429++;
        if (hits.h429 === 1) {
          res.writeHead(429, { 'content-type': 'text/html; charset=utf-8', 'retry-after': '1' });
          res.end('slow down');
          return;
        }
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(pageHtml(2));
      return;
    }
    if (u.pathname === '/threads/777/page-3') {
      hits.page3++;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(pageHtml(3));
      return;
    }
    res.writeHead(404); res.end('nope');
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        url: 'http://127.0.0.1:' + port + '/threads/777/',
        setMode: (m) => { mode = m; },
        stats: () => Object.assign({}, hits),
        times: () => page2Times.slice(),
        reset: () => { hits.page1 = 0; hits.page2 = 0; hits.page3 = 0; hits.h429 = 0; page2Times.length = 0; },
        close: () => new Promise((r) => {
          for (const x of openRes) { try { x.destroy(); } catch (e) {} }
          for (const s of sockets) { try { s.destroy(); } catch (e) {} }
          server.close(r);
        })
      });
    });
  });
}

async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP + '/profile', { recursive: true });
  const fxs = [];
  const fxGrow = await startFixtureServer({ pages: 3, perPage: 2, imgUrl: (n) => '/img/' + n + '.png' });
  const fxShrink = await startFixtureServer({ pages: 2, perPage: 2, imgUrl: (n) => '/img/' + n + '.png' });
  const fxAcc = await startFixtureServer({ pages: 3, perPage: 2, imgUrl: (n) => '/img/' + n + '.png' });
  const fxZero = await startFixtureServer({ pages: 3, perPage: 0, imgUrl: () => [] });
  const fxPartial = await startFixtureServer({ pages: 3, perPage: 2, imgUrl: (n) => '/img/' + n + '.png' });
  const fxRender = await startFixtureServer({ pages: 2, perPage: 1, imgUrl: (n) => '/img/' + n + '.png' });
  const fxSort = await startFixtureServer({ pages: 4, perPage: 4, imgUrl: () => [] });
  const hostile = '<p class="xft-hostile-p">safe text</p>'
    + '<img class="bbImage" src="/img/9.png" onerror="window.__xss=1" onload="window.__xss=2" alt="safeimg">'
    + '<img src="/definitely-missing.png" onerror="window.__xss=3" alt="missingimg">'
    + '<img src="javascript:alert(1)" alt="jsimg">'
    + '<a href="javascript:alert(1)" onclick="window.__xss=4">bad link</a>'
    + '<a href="/threads/777/post-1">good link</a>'
    + '<div class="message-signature">sig safe</div>';
  const fxHostile = await startFixtureServer({ pages: 2, perPage: 2, imgUrl: (n) => '/img/' + n + '.png', richPosts: (n) => (n === 3 ? hostile : null) });
  fxs.push(fxGrow, fxShrink, fxAcc, fxZero, fxPartial, fxRender, fxSort, fxHostile);
  const stall = await startStallServer();
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-features=Translate', '--window-size=1400,900', `--user-data-dir=${TMP}/profile`, '--remote-debugging-port=' + PORT, 'about:blank'], { stdio: 'ignore' });
  process.on('exit', () => { try { chrome.kill('SIGKILL'); } catch (e) {} });
  let cdp = null;
  try {
    let wsUrl = null;
    for (let i = 0; i < 80 && !wsUrl; i++) {
      try {
        const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
        const page = list.find((t) => t.type === 'page' && t.url === 'about:blank') || list.find((t) => t.type === 'page');
        if (page) wsUrl = page.webSocketDebuggerUrl;
      } catch (e) {}
      if (!wsUrl) await sleep(250);
    }
    cdp = await connect(wsUrl);
    await cdp.send('Page.enable');
    const bundle = readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8');
    const inject = async () => {
      const r = await cdp.send('Runtime.evaluate', { expression: STUB + '\n' + bundle });
      if (r.exceptionDetails) throw new Error('inject: ' + JSON.stringify((r.exceptionDetails.exception || {}).description || '').slice(0, 500));
    };
    const setSettings = (s) => ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify(${JSON.stringify(s)})); true`);
    const base = { autoFetch: 0, delayMs: 20, rowCap: 500, chunkSize: 50, forceAnimations: 1, mediaGroup: 'flat' };
    const nav = async (url, settings, openEarly = false) => {
      await cdp.send('Page.navigate', { url });
      await sleep(1100);
      await setSettings(settings);
      await inject();
      if (openEarly) await openPanel();
    };
    const waitEdge = async () => {
      for (let i = 0; i < 250 && !(await ev(cdp, `!!document.getElementById('xft-edge-btn')`)); i++) await sleep(20);
    };
    const openPanel = async () => {
      await waitEdge();
      await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`);
      await sleep(150);
    };
    const hookReady = async () => {
      for (let i = 0; i < 250 && !(await ev(cdp, `!!(window.__XFT_FETCH_FOR_TESTS && window.__XFT_FETCH_FOR_TESTS.hub)`)); i++) await sleep(20);
    };
    const hubSnap = async () => { await hookReady(); return ev(cdp, `(() => {
      const T = window.__XFT_FETCH_FOR_TESTS, h = T.hub;
      return {
        complete: !!h.meta.complete, pageCount: h.meta.pageCount,
        pagesDone: Array.from(h.pagesDone).sort((a, b) => a - b),
        recordIds: Array.from(h.records.keys()),
        recordPages: Array.from(h.records.values()).map((r) => r.pageN),
        recordSize: h.records.size, fetchRunning: !!h.fetchRunning,
        partialNotice: !!h.partialNotice, partialWhy: h.partialWhy,
        hideReactionNote: !!h.hideReactionNote, capNotice: !!h.capNotice,
        orderRestart: !!h.orderRestart, stopPersist: !!T.cache.stopPersist,
        state: T.state()
      };
    })()`); };
    const stateSnap = async () => ev(cdp, `(() => { const T = window.__XFT_FETCH_FOR_TESTS; return T ? T.state() : null; })()`);
    const waitHub = async (pred, ms) => {
      const t0 = Date.now();
      let s = null;
      for (;;) {
        s = await hubSnap();
        if (pred(s)) return s;
        if (Date.now() - t0 > (ms || 6000)) return s;
        await sleep(40);
      }
    };
    const noteInfo = () => ev(cdp, `(() => { const n = document.querySelector('#xft-panel .xft-note'); return n ? { text: n.textContent, disp: getComputedStyle(n).display } : null; })()`);
    const countText = () => ev(cdp, `(document.querySelector('#xft-panel .xft-count') || { textContent: '' }).textContent`);
    const cells = () => ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-cell')].map((c) => c.dataset.xftUrl || '')`);
    const headBtn = (label) => ev(cdp, `(() => {
      const b = [...document.querySelectorAll('#xft-panel .xft-head button')].find((x) => x.textContent.includes(${JSON.stringify(label)}));
      return b ? { disp: getComputedStyle(b).display, hidden: !!b.hidden, disabled: !!b.disabled } : null;
    })()`);
    const clickHead = (label) => ev(cdp, `(() => {
      const b = [...document.querySelectorAll('#xft-panel .xft-head button')].find((x) => x.textContent.includes(${JSON.stringify(label)}));
      if (!b) return false;
      b.click(); return true;
    })()`);
    const seedIdb = async (records, meta) => ev(cdp, `(async () => {
      const db = await new Promise((res, rej) => { const r = indexedDB.open('xf-thread-tools'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      await new Promise((res, rej) => {
        const tx = db.transaction(['posts', 'threads'], 'readwrite');
        for (const rec of ${JSON.stringify(records)}) {
          rec.cacheKey = (rec.threadKey || '') + String.fromCharCode(0) + rec.postId;
          tx.objectStore('posts').put(rec);
        }
        const meta = ${JSON.stringify(meta)};
        if (meta) tx.objectStore('threads').put(meta);
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
      db.close();
      return true;
    })()`);
    const keyFor = (origin, id) => threadKeyFor(origin, '', 'threads', id || '777');
    const idbPostIds = (key) => ev(cdp, `(async () => {
      const db = await new Promise((res, rej) => { const r = indexedDB.open('xf-thread-tools'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const all = await new Promise((res, rej) => {
        const tx = db.transaction('posts', 'readonly'); const g = tx.objectStore('posts').getAll();
        g.onsuccess = () => res(g.result || []); g.onerror = () => rej(g.error);
      });
      db.close();
      return all.filter((r) => r.threadKey === ${JSON.stringify(key)}).map((r) => r.postId).sort();
    })()`);
    const mkRec = (postId, pageN, seq, origin, imgs) => ({ postId: postId, threadKey: keyFor(origin), pageN: pageN, seq: seq, author: 'u' + postId, date: '', reactionCount: 0, bodyHtml: 'body ' + postId, links: [], images: (imgs || []).map((u) => origin + u), videos: [], embeds: [] });
    const metaFor = (origin, pageCount, pagesDone, complete) => ({ threadKey: keyFor(origin), pageCount: pageCount, postIds: [], pagesDone: pagesDone, fetchedAt: Date.now(), complete: complete, extractVersion: 1 });

    // ---------------- 1) C1 grow / shrink ----------------
    {
      const o = new URL(fxGrow.url).origin;
      await nav(fxGrow.url, Object.assign({}, base, { autoFetch: 0 }));
      await waitEdge();
      await cdp.send('Page.navigate', { url: fxGrow.url });
      await sleep(900);
      await setSettings(Object.assign({}, base, { autoFetch: 1 }));
      await seedIdb([
        mkRec('1', 1, 0, o, ['/img/1.png']), mkRec('2', 1, 1, o, ['/img/2.png']),
        mkRec('3', 2, 0, o, ['/img/3.png']), mkRec('4', 2, 1, o, ['/img/4.png'])
      ], metaFor(o, 2, [1, 2], true));
      await fxGrow.reset();
      await inject();
      await hookReady();
      let s = await waitHub((x) => x.complete === false && x.pageCount === 3, 4000);
      check('C1 grow: saved complete(2 pages) with DOM pageCount 3 recomputes incomplete',
        s.complete === false && s.pageCount === 3 && JSON.stringify(s.pagesDone) === '[1,2]' && s.recordSize === 4,
        JSON.stringify({ complete: s.complete, pageCount: s.pageCount, pagesDone: s.pagesDone, size: s.recordSize }));
      await openPanel();
      await sleep(500);
      let st = await fxGrow.stats();
      check('C6 grow: persisted cache first open issues no page requests (Resume required)',
        !st['/threads/777/page-3'] && !st['/threads/777/page-2'],
        JSON.stringify(st));
      const note = await noteInfo();
      check('C1 grow: partial note names missing coverage and Resume is visible',
        !!note && note.disp !== 'none' && /List is partial \(2\/3 pages cached\)/.test(note.text) && (await headBtn('Resume')).disp !== 'none',
        JSON.stringify(note));
      await clickHead('Resume');
      s = await waitHub((x) => x.complete === true && x.pagesDone.join(',') === '1,2,3', 5000);
      await sleep(300);
      st = await fxGrow.stats();
      const urls = await cells();
      const ids = (await idbPostIds(keyFor(o))).join(',');
      check('C1 grow: Resume fetches page 3 once, missing page appears, thread completes',
        st['/threads/777/page-3'] === 1 && s.complete === true && s.recordSize === 6
          && urls.some((u) => /\/img\/5\.png$/.test(u)) && urls.some((u) => /\/img\/6\.png$/.test(u)) && ids === '1,2,3,4,5,6',
        JSON.stringify({ st, complete: s.complete, size: s.recordSize, urls, ids }));

      // shrink: DOM pageCount 2, saved meta says 3 with page3 records
      const o2 = new URL(fxShrink.url).origin;
      await nav(fxShrink.url, Object.assign({}, base, { autoFetch: 0 }));
      await waitEdge();
      await cdp.send('Page.navigate', { url: fxShrink.url });
      await sleep(900);
      await setSettings(Object.assign({}, base, { autoFetch: 1 }));
      await seedIdb([
        mkRec('1', 1, 0, o2, ['/img/1.png']), mkRec('2', 1, 1, o2, ['/img/2.png']),
        mkRec('3', 2, 0, o2, ['/img/3.png']), mkRec('4', 2, 1, o2, ['/img/4.png']),
        mkRec('5', 3, 0, o2, ['/img/5.png']), mkRec('6', 3, 1, o2, ['/img/6.png'])
      ], metaFor(o2, 3, [1, 2, 3], true));
      await fxShrink.reset();
      await inject();
      await hookReady();
      s = await waitHub((x) => x.pageCount === 2, 4000);
      await sleep(200);
      const usage = await ev(cdp, `(() => { const c = window.__XFT_FETCH_FOR_TESTS.cache; const es = Array.from(c.bytesByPost.entries()); return { total: c.totalBytes, sum: es.reduce((a, e) => a + e[1], 0), keys: es.map((e) => e[0]).sort() }; })()`);
      const keyO2 = keyFor(o2);
      const ckey = (tk, pid) => tk + '\u0000' + pid;
      check('C1 shrink: pageN>pageCount records purged from hub + cache; recomputed complete matches coverage',
        s.recordPages.every((p) => p <= 2) && JSON.stringify(s.pagesDone) === '[1,2]' && s.complete === true
          && JSON.stringify(await idbPostIds(keyO2)) === '["1","2","3","4"]'
          && usage.keys.indexOf(ckey(keyO2, '5')) < 0 && usage.keys.indexOf(ckey(keyO2, '6')) < 0
          && usage.total === usage.sum && usage.keys.indexOf(ckey(keyO2, '1')) >= 0,
        JSON.stringify({ pagesDone: s.pagesDone, complete: s.complete, recordPages: s.recordPages, idb: await idbPostIds(keyO2), usage }));
      await openPanel();
      await sleep(400);
      const urls2 = await cells();
      st = await fxShrink.stats();
      check('C1 shrink: hidden page-3 media never renders and no page request fires',
        urls2.length === 4 && !urls2.some((u) => /\/img\/[56]\.png$/.test(u)) && !st['/threads/777/page-3'] && !st['/threads/777/page-2'],
        JSON.stringify({ urls2, st }));
    }

    // ---------------- 2) C2 stop/abort hung body + retry delay, Retry-After ----------------
    {
      await nav(stall.url, Object.assign({}, base, { autoFetch: 1 }));
      stall.setMode('hang');
      stall.reset();
      await openPanel();
      for (let i = 0; i < 100 && (await stall.stats()).page2 < 1; i++) await sleep(30);
      const t0 = Date.now();
      await clickHead('Stop');
      let settled = null;
      for (;;) {
        settled = await ev(cdp, `(() => {
          const h = window.__XFT_FETCH_FOR_TESTS.hub;
          const b = [...document.querySelectorAll('#xft-panel .xft-head button')].find((x) => x.textContent.includes('Stop'));
          const r = [...document.querySelectorAll('#xft-panel .xft-head button')].find((x) => x.textContent.includes('Resume'));
          const sp = document.querySelector('#xft-panel .xft-spinner');
          return { running: !!h.fetchRunning, stopDisp: b ? getComputedStyle(b).display : 'none', resumeDisp: r ? getComputedStyle(r).display : 'none', spinDisp: sp ? getComputedStyle(sp).display : 'none', prog: (document.querySelector('#xft-panel .xft-progress') || { textContent: '' }).textContent.trim() };
        })()`);
        if (!settled.running && settled.stopDisp === 'none' && settled.resumeDisp !== 'none' && settled.spinDisp === 'none') break;
        if (Date.now() - t0 > 3000) break;
        await sleep(20);
      }
      const stopMs = Date.now() - t0;
      const st1 = await stall.stats();
      await sleep(150); // let the deferred grid/note rebuild settle
      const note1 = await noteInfo();
      check('C2 Stop during hung body settles <1s, spinner gone, Resume shown, no page 3',
        stopMs < 1000 && st1.page2 === 1 && st1.page3 === 0 && settled.resumeDisp !== 'none'
          && !!note1 && note1.disp !== 'none' && /partial/i.test(note1.text),
        JSON.stringify({ stopMs, settled, st1, note1 }));

      // retry delay: page-2 500 then 3s backoff; Stop during backoff settles <1s
      stall.setMode('500');
      const before500 = (await stall.stats()).page2;
      await clickHead('Resume');
      for (let i = 0; i < 100 && (await stall.stats()).page2 <= before500; i++) await sleep(30);
      await sleep(120);
      const t1 = Date.now();
      await clickHead('Stop');
      let settled2 = null;
      for (;;) {
        settled2 = await ev(cdp, `(() => { const h = window.__XFT_FETCH_FOR_TESTS.hub; const b = [...document.querySelectorAll('#xft-panel .xft-head button')].find((x) => x.textContent.includes('Stop')); return { running: !!h.fetchRunning, stopDisp: b ? getComputedStyle(b).display : 'none' }; })()`);
        if (!settled2.running && settled2.stopDisp === 'none') break;
        if (Date.now() - t1 > 3000) break;
        await sleep(20);
      }
      const stop2Ms = Date.now() - t1;
      await sleep(350);
      const st2 = await stall.stats();
      check('C2 Stop during retry backoff settles <1s and aborts the sleep (no retry fired)',
        stop2Ms < 1000 && st2.page2 === before500 + 1 && st2.page3 === 0,
        JSON.stringify({ stop2Ms, before500, st2, settled2 }));

      // Retry-After: 1s on 429 (honored instead of 3s default), then completes
      stall.setMode('429');
      const before429 = (await stall.stats()).page2;
      await clickHead('Resume');
      const done = await waitHub((x) => x.complete === true && x.pagesDone.length === 3, 6000);
      const st3 = await stall.stats();
      const times = stall.times();
      const i429 = times.length - 2; // last two page-2 hits: 429 then 200
      const gap = i429 >= 0 ? times[i429 + 1] - times[i429] : -1;
      const errs = await ev(cdp, `window.__errs.slice()`);
      check('IMP-1 429 Retry-After honored (~1s, not 3s default) then completes with no errors',
        done.complete === true && st3.page2 >= before429 + 2 && gap >= 700 && gap < 2600 && errs.length === 0,
        JSON.stringify({ complete: done.complete, st3, gap, errs }));

      // R6b resetThreadRuntime invalidates an active fetch (abort + clear run)
      await ev(cdp, `(async () => { await window.__XFT_FETCH_FOR_TESTS.cache.clearAll(); return true; })()`);
      await nav(stall.url, Object.assign({}, base, { autoFetch: 1, delayMs: 20 }));
      stall.setMode('hang');
      stall.reset();
      await openPanel();
      for (let i = 0; i < 150 && (await stall.stats()).page2 < 1; i++) await sleep(30);
      const resetT0 = Date.now();
      await ev(cdp, `window.__XFT_FETCH_FOR_TESTS.resetThreadRuntime(); true`);
      let resetSettled = null;
      for (;;) {
        resetSettled = await ev(cdp, `(() => { const T = window.__XFT_FETCH_FOR_TESTS; return { running: !!T.hub.fetchRunning, currentRun: !!T.state().currentRun, abortRef: !!T.hub.abortRef, partialNotice: !!T.hub.partialNotice, partialWhy: T.hub.partialWhy, complete: !!T.hub.meta.complete }; })()`);
        if (!resetSettled.running && !resetSettled.currentRun) break;
        if (Date.now() - resetT0 > 3000) break;
        await sleep(20);
      }
      const resetMs = Date.now() - resetT0;
      await sleep(350);
      const afterReset = await ev(cdp, `(() => {
        const T = window.__XFT_FETCH_FOR_TESTS, h = T.hub;
        const keys = Array.from(T.cache.bytesByPost.keys());
        return {
          running: !!h.fetchRunning, currentRun: !!T.state().currentRun, complete: !!h.meta.complete,
          partialNotice: !!h.partialNotice, partialWhy: h.partialWhy,
          recordIds: Array.from(h.records.keys()).sort(), pagesDone: Array.from(h.pagesDone),
          lateBytes: keys.filter((k) => /\\u0000(2|3)$/.test(k))
        };
      })()`);
      const stReset = await stall.stats();
      check('R6b resetThreadRuntime aborts active fetch, clears currentRun, late pages never land',
        resetMs < 1000 && stReset.page3 === 0 && resetSettled && !resetSettled.currentRun
          && afterReset.running === false && afterReset.currentRun === false && afterReset.complete === false
          && afterReset.partialNotice === false && afterReset.partialWhy === ''
          && JSON.stringify(afterReset.recordIds) === '["1"]' && JSON.stringify(afterReset.pagesDone) === '[1]'
          && afterReset.lateBytes.length === 0,
        JSON.stringify({ resetMs, resetSettled, afterReset, stReset }));
    }

    // ---------------- 3) C3 clearThread byte accounting ----------------
    {
      await nav(fxAcc.url, Object.assign({}, base, { autoFetch: 1, delayMs: 20 }));
      await openPanel();
      let s = await waitHub((x) => x.complete === true && x.pagesDone.length === 3 && !x.fetchRunning, 6000);
      await sleep(250);
      const snapUsage = () => ev(cdp, `(() => { const c = window.__XFT_FETCH_FOR_TESTS.cache; const es = Array.from(c.bytesByPost.entries()); const obj = {}; for (const [k, v] of es) obj[k] = v; return { total: c.totalBytes, sum: es.reduce((a, e) => a + e[1], 0), map: obj }; })()`);
      const u1 = await snapUsage();
      // seed a second thread while the page is live, then reload so loadUsage counts both
      const oAcc = new URL(fxAcc.url).origin;
      const k777 = keyFor(oAcc);
      const k888 = keyFor(oAcc, '888');
      const ckey = (tk, pid) => tk + '\u0000' + pid;
      await seedIdb([
        { postId: 'other-1', threadKey: k888, pageN: 1, seq: 0, author: 'o', date: '', reactionCount: 0, bodyHtml: 'y'.repeat(150000), links: [], images: [], videos: [], embeds: [] },
        { postId: 'other-2', threadKey: k888, pageN: 1, seq: 1, author: 'o', date: '', reactionCount: 0, bodyHtml: 'y'.repeat(150000), links: [], images: [], videos: [], embeds: [] }
      ], null);
      await cdp.send('Page.navigate', { url: fxAcc.url });
      await sleep(900);
      await setSettings(Object.assign({}, base, { autoFetch: 0, delayMs: 300 }));
      await inject();
      await hookReady();
      await sleep(300);
      const u2 = await snapUsage();
      const otherBytes = (u2.map[ckey(k888, 'other-1')] || 0) + (u2.map[ckey(k888, 'other-2')] || 0);
      check('C3 usage invariant after reload with two threads (total === sum, 777 + 888 tracked)',
        u1.total === u1.sum && u2.total === u2.sum && otherBytes > 0 && u2.total === u2.sum
          && !!u2.map[ckey(k777, '1')] && !!u2.map[ckey(k777, '6')] && !!u2.map[ckey(k888, 'other-1')],
        JSON.stringify({ u1, u2 }));

      // Refresh clears 777 and refetches; accounting must stay exact
      await openPanel();
      await clickHead('Refresh');
      await sleep(80);
      await waitHub((x) => x.fetchRunning === true, 1500);
      s = await waitHub((x) => x.complete === true && x.pagesDone.length === 3 && !x.fetchRunning, 6000);
      await sleep(300);
      const u3 = await snapUsage();
      const t777 = Object.fromEntries(Object.entries(u3.map).filter(([k]) => k !== ckey(k888, 'other-1') && k !== ckey(k888, 'other-2')));
      const t777sum = Object.values(t777).reduce((a, b) => a + b, 0);
      check('C3 Refresh (clearThread) subtracts each post once: total invariant, other thread untouched',
        u3.total === u3.sum && u3.map[ckey(k888, 'other-1')] === u2.map[ckey(k888, 'other-1')] && u3.map[ckey(k888, 'other-2')] === u2.map[ckey(k888, 'other-2')]
          && u3.total === u2.total && u3.total === otherBytes + t777sum && Object.keys(t777).length === 6,
        JSON.stringify({ u2total: u2.total, u3, otherBytes, t777sum }));

      // clear thread 777 while 888 remains: 888 bytes exact
      await ev(cdp, `window.__XFT_FETCH_FOR_TESTS.cache.clearThread(${JSON.stringify(k777)})`);
      await sleep(100);
      const u4 = await snapUsage();
      check('C3 clearThread(777) leaves thread 888 byte accounting exact',
        u4.total === u4.sum && u4.total === otherBytes && u4.map[ckey(k888, 'other-1')] === u2.map[ckey(k888, 'other-1')] && u4.map[ckey(k888, 'other-2')] === u2.map[ckey(k888, 'other-2')]
          && u4.map[ckey(k777, '1')] === undefined && Object.keys(u4.map).length === 2,
        JSON.stringify({ u4, otherBytes }));
      await ev(cdp, `window.__XFT_FETCH_FOR_TESTS.cache.clearThread(${JSON.stringify(k888)})`);
      await sleep(80);
      const u5 = await snapUsage();
      check('C3 clearThread(888) empties remaining bytes to zero', u5.total === 0 && u5.sum === 0 && Object.keys(u5.map).length === 0, JSON.stringify(u5));
    }

    // ---------------- 4) C7 autoFetch=0 + zero live posts ----------------
    {
      await nav(fxZero.url, Object.assign({}, base, { autoFetch: 0 }));
      await hookReady();
      await fxZero.reset();
      await openPanel();
      await sleep(600);
      const st = await fxZero.stats();
      const s = await hubSnap();
      const pageReqs = Object.keys(st).filter((k) => /\/page-\d+/.test(k));
      check('C7 autoFetch=0 + zero live posts + open drawer issues zero page requests',
        pageReqs.length === 0 && s.recordSize === 0 && s.fetchRunning === false,
        JSON.stringify({ st, recordSize: s.recordSize, running: s.fetchRunning }));
    }

    // ---------------- 5) C6 persisted partial no auto; Resume remainder ----------------
    {
      await nav(fxPartial.url, Object.assign({}, base, { autoFetch: 1, autoFetchMaxPages: 0, delayMs: 800 }));
      await openPanel();
      // wait for page 2 to land, then stop during the inter-page delay
      let s = await waitHub((x) => x.pagesDone.includes(2) && !x.pagesDone.includes(3), 5000);
      const t0 = Date.now();
      await clickHead('Stop');
      let settled = false;
      for (;;) {
        const h = await hubSnap();
        if (!h.fetchRunning) { settled = true; break; }
        if (Date.now() - t0 > 3000) break;
        await sleep(20);
      }
      const stopMs = Date.now() - t0;
      await sleep(300);
      s = await hubSnap();
      const stBefore = await fxPartial.stats();
      check('partial/stop saved: Stop during delay settles <1s, meta persists pagesDone [1,2] incomplete',
        settled && stopMs < 1000 && s.complete === false && JSON.stringify(s.pagesDone) === '[1,2]' && !stBefore['/threads/777/page-3'],
        JSON.stringify({ stopMs, complete: s.complete, pagesDone: s.pagesDone, stBefore }));

      // reload: persisted partial must NOT auto-fetch even with autoFetch=1 maxPages=0
      await cdp.send('Page.navigate', { url: fxPartial.url });
      await sleep(1000);
      await setSettings(Object.assign({}, base, { autoFetch: 1, autoFetchMaxPages: 0, delayMs: 20 }));
      await fxPartial.reset();
      await inject();
      await hookReady();
      s = await hubSnap();
      const state0 = await stateSnap();
      await openPanel();
      await sleep(700);
      const st = await fxPartial.stats();
      const note = await noteInfo();
      const resume = await headBtn('Resume');
      check('C6 persisted partial: reload + first open makes no page requests, shows partial + Resume',
        state0.hadSavedCache === true && s.complete === false && JSON.stringify(s.pagesDone) === '[1,2]'
          && !st['/threads/777/page-2'] && !st['/threads/777/page-3'] && s.fetchRunning === false
          && !!note && note.disp !== 'none' && /List is partial \(2\/3 pages cached\)/.test(note.text) && !!resume && resume.disp !== 'none',
        JSON.stringify({ state0, s: { complete: s.complete, pagesDone: s.pagesDone, running: s.fetchRunning }, st, note, resume }));
      await clickHead('Resume');
      s = await waitHub((x) => x.complete === true && x.pagesDone.join(',') === '1,2,3', 5000);
      await sleep(200);
      const st2 = await fxPartial.stats();
      check('C6 Resume fetches only the remainder (page 3), thread completes',
        st2['/threads/777/page-3'] === 1 && !st2['/threads/777/page-2'] && s.complete === true && s.recordSize === 6,
        JSON.stringify({ st2, complete: s.complete, size: s.recordSize }));
    }

    // ---------------- 6) C8 render signature + R6a resetThreadRuntime ----------------
    {
      await nav(fxRender.url, Object.assign({}, base, { autoFetch: 0 }), true);
      await hookReady();
      for (let i = 0; i < 60 && (await cells()).length < 1; i++) await sleep(50);
      const c0 = await countText();
      const baseNote = await noteInfo();
      check('C8 baseline: fresh partial thread shows live item + partial note',
        c0 === '1 items' && !!baseNote && baseNote.disp !== 'none' && /List is partial \(1\/2 pages cached\)/.test(baseNote.text),
        JSON.stringify({ c0, baseNote }));

      await ev(cdp, `(() => { window.__XFT_FETCH_FOR_TESTS.hub.hideReactionNote = true; window.__XFT_FETCH_FOR_TESTS.renderPanelBody(); return true; })()`);
      await sleep(60);
      const n1 = await noteInfo();
      const c1 = await countText();
      await ev(cdp, `(() => { window.__XFT_FETCH_FOR_TESTS.hub.hideReactionNote = false; window.__XFT_FETCH_FOR_TESTS.hub.capNotice = true; window.__XFT_FETCH_FOR_TESTS.renderPanelBody(); return true; })()`);
      await sleep(60);
      const n2 = await noteInfo();
      const c2 = await countText();
      await ev(cdp, `(() => { window.__XFT_FETCH_FOR_TESTS.hub.capNotice = false; window.__XFT_FETCH_FOR_TESTS.cache.stopPersist = true; window.__XFT_FETCH_FOR_TESTS.renderPanelBody(); return true; })()`);
      await sleep(60);
      const n3 = await noteInfo();
      const c3 = await countText();
      check('C8 note flags re-render without item-count change',
        n1.text.indexOf('required reaction') >= 0 && n2.text.indexOf('Cache cap reached') >= 0 && n3.text.indexOf('Cache cap reached') >= 0
          && c1 === c0 && c2 === c0 && c3 === c0,
        JSON.stringify({ c0, n1: n1.text, n2: n2.text, n3: n3.text }));

      // same-count record replacement refreshes grid
      await ev(cdp, `(() => {
        const T = window.__XFT_FETCH_FOR_TESTS;
        T.cache.stopPersist = false;
        const r = T.hub.records.get('1');
        r.images = [location.origin + '/img/99.png'];
        T.bumpRecords();
        T.renderPanelBody();
        return true;
      })()`);
      await sleep(80);
      let urls = await cells();
      check('C8 same-count record replacement refreshes the grid URL',
        urls.length === 1 && /\/img\/99\.png$/.test(urls[0]),
        JSON.stringify(urls));

      // R6a resetThreadRuntime contract
      await ev(cdp, `(async () => {
        const T = window.__XFT_FETCH_FOR_TESTS, h = T.hub;
        await T.cache.clearAll();
        h.orderRestart = true;
        h.hideReactionNote = true;
        h.partialNotice = true; h.partialWhy = 'boom';
        h.pagesDone.add(2);
        h.meta.complete = true;
        h.progress = { done: 2, total: 2 };
        h.records.set('ghost', { postId: 'ghost', threadKey: h.meta.threadKey, pageN: 2, seq: 0, author: 'g', date: '', reactionCount: 0, bodyHtml: '', links: [], images: ['javascript:x'], videos: [], embeds: [] });
        T.resetThreadRuntime();
        return true;
      })()`);
      await sleep(120);
      const rs = await hubSnap();
      urls = await cells();
      const rn = await noteInfo();
      const rst = await stateSnap();
      const cacheAfterReset = await ev(cdp, `(() => { const c = window.__XFT_FETCH_FOR_TESTS.cache; return { total: c.totalBytes, n: c.bytesByPost.size }; })()`);
      check('R6a resetThreadRuntime leaves cleared cache empty (memory-only live reseed)', cacheAfterReset.total === 0 && cacheAfterReset.n === 0, JSON.stringify(cacheAfterReset));
      check('R6a resetThreadRuntime clears state/notices/grid, reseeds live page, resets flags',
        rs.recordSize === 1 && JSON.stringify(rs.recordIds) === '["1"]' && rs.complete === false
          && rs.pageCount === 2 && JSON.stringify(rs.pagesDone) === '[1]'
          && rs.partialNotice === false && rs.partialWhy === '' && rs.hideReactionNote === false && rs.capNotice === false
          && rs.orderRestart === false && rs.stopPersist === false && rs.fetchRunning === false
          && rst.panelAutoFetchDone === false && rst.hadSavedCache === false && rst.sorterPending === false && rst.currentRun === false
          && urls.length === 1 && /\/img\/1\.png$/.test(urls[0])
          && !!rn && rn.disp !== 'none' && rn.text.indexOf('required reaction') < 0 && rn.text.indexOf('Cache cap reached') < 0 && /List is partial \(1\/2 pages cached\)/.test(rn.text),
        JSON.stringify({ rs, rst, urls, rn }));
    }

    // ---------------- 7) C5 sorter waits for restart run on order flip ----------------
    {
      const N = 16;
      const reactOf = (n) => (n % 4 === 0 ? 0 : (n * 7) % 13);
      const EXPECTED = Array.from({ length: N }, (_, i) => i + 1).sort((a, b) => {
        const ra = reactOf(a), rb = reactOf(b);
        if (ra > 0 && rb > 0 && ra !== rb) return rb - ra;
        if (ra > 0 && rb <= 0) return -1;
        if (rb > 0 && ra <= 0) return 1;
        return a - b;
      });
      await nav(fxSort.url, Object.assign({}, base, { autoFetch: 1, delayMs: 900, chunkSize: 200 }), true);
      await hookReady();
      let s = await waitHub((x) => x.fetchRunning === true, 2000);
      await ev(cdp, `(() => {
        window.__sortLog = [];
        if (window.__sortTimer) clearInterval(window.__sortTimer);
        window.__sortTimer = setInterval(() => {
          const T = window.__XFT_FETCH_FOR_TESTS;
          const b = document.getElementById('xft-sort-btn');
          if (!T || !b) return;
          window.__sortLog.push({ l: (b.textContent || '').trim(), r: !!T.hub.fetchRunning, o: !!T.hub.orderRestart, c: !!T.hub.meta.complete, n: T.hub.records.size });
        }, 10);
        return true;
      })()`);
      await ev(cdp, `document.getElementById('xft-sort-btn').click(); true`);
      const picked = await ev(cdp, `(() => {
        const w = document.querySelector('#xft-panel .xft-ordsel');
        if (!w) return false;
        if (!w.querySelector('.xft-fpop')) w.querySelector('button').click();
        const it = [...w.querySelectorAll('.xft-fpop button')].find((b) => b.textContent.trim() === 'Latest');
        if (!it) return false;
        it.click(); return true;
      })()`);
      let label = '';
      let final = null;
      for (let i = 0; i < 260; i++) {
        const cur = await hubSnap();
        label = await ev(cdp, `(document.getElementById('xft-sort-btn') || { textContent: '' }).textContent.trim()`);
        if (cur.recordSize >= N && cur.complete && !cur.fetchRunning && label.indexOf('Chronological') >= 0) { final = cur; break; }
        await sleep(50);
      }
      await sleep(400);
      const log = await ev(cdp, `(() => { clearInterval(window.__sortTimer); return window.__sortLog || []; })()`);
      const bad = log.filter((x) => x.l.indexOf('Chronological') >= 0 && (x.r || x.o || !x.c || x.n < N));
      const order = await ev(cdp, `[...document.querySelectorAll('article.message--post')].map((a) => { const dc = a.getAttribute('data-content') || ''; return dc.indexOf('post-') === 0 ? dc.slice(5) : (a.getAttribute('data-post-id') || '?'); }).map(Number)`);
      check('C5 sorter waits for the final restart run, never sorts aborted partial data',
        picked === true && !!final && final.recordSize === N && label === 'Chronological' && bad.length === 0,
        JSON.stringify({ picked, size: final && final.recordSize, label, bad: bad.slice(0, 4), logLen: log.length }));
      check('C5 final sorted order includes all 4 pages (16 posts) in reaction order',
        JSON.stringify(order) === JSON.stringify(EXPECTED),
        JSON.stringify({ got: order, want: EXPECTED }));
    }

    // ---------------- 8) C9 sorter clone sanitization ----------------
    {
      await nav(fxHostile.url, Object.assign({}, base, { autoFetch: 0, delayMs: 20 }), false);
      await waitEdge();
      await ev(cdp, `window.__xss = 0; true`);
      await ev(cdp, `document.getElementById('xft-sort-btn').click(); true`);
      let label = '';
      for (let i = 0; i < 200; i++) {
        label = await ev(cdp, `(document.getElementById('xft-sort-btn') || { textContent: '' }).textContent.trim()`);
        if (label.indexOf('Chronological') >= 0) break;
        await sleep(50);
      }
      await sleep(300);
      const info = await ev(cdp, `(() => {
        const clone = document.querySelector('article.xf-fetched[data-post-id="3"]');
        if (!clone) return null;
        const body = clone.querySelector('.bbWrapper');
        const all = [...body.querySelectorAll('*')];
        const attrs = all.flatMap((el) => [...el.attributes].map((a) => el.tagName.toLowerCase() + ':' + a.name + '=' + a.value));
        const badAttrs = attrs.filter((s) => /^[a-z0-9]+:on/i.test(s));
        const badUrls = [];
        for (const el of all) for (const n of ['href', 'src', 'xlink:href', 'action', 'formaction']) {
          const v = el.getAttribute(n);
          if (v && /^(javascript|vbscript):/i.test(v.replace(/[\\u0000-\\u0020]+/g, '').trim())) badUrls.push(el.tagName.toLowerCase() + ':' + n + '=' + v);
        }
        const img = body.querySelector('img[alt="safeimg"]');
        const good = [...body.querySelectorAll('a')].find((a) => a.textContent.indexOf('good link') >= 0);
        return {
          text: body.textContent,
          p: !!body.querySelector('p.xft-hostile-p'),
          imgSrc: img ? img.getAttribute('src') : null,
          imgLoading: img ? img.getAttribute('loading') : null,
          goodHref: good ? good.getAttribute('href') : null,
          badAttrs, badUrls,
          badLinkHref: ([...body.querySelectorAll('a')].find((a) => a.textContent.indexOf('bad link') >= 0) || { getAttribute: () => null }).getAttribute('href'),
          scripts: body.querySelectorAll('script').length,
          sig: !!body.querySelector('.message-signature')
        };
      })()`);
      const xss = await ev(cdp, `window.__xss`);
      check('C9 hostile cached clone strips on* attrs + javascript: URLs, keeps safe content/media/signature',
        label.indexOf('Chronological') >= 0 && !!info && info.p && info.text.indexOf('safe text') >= 0
          && info.text.indexOf('good link') >= 0 && info.text.indexOf('sig safe') >= 0
          && !!info.imgSrc && /\/img\/9\.png$/.test(info.imgSrc) && info.imgLoading === 'lazy'
          && info.goodHref === '/threads/777/post-1' && info.badLinkHref === null
          && info.badAttrs.length === 0 && info.badUrls.length === 0 && info.scripts === 0 && info.sig
          && (xss === 0 || xss === undefined),
        JSON.stringify({ label, info, xss }));
    }

    const fails = results.filter((r) => !r.ok);
    console.log(fails.length ? '\n' + fails.length + ' FAILURES' : '\nALL PASS');
    process.exitCode = fails.length ? 1 : 0;
  } finally {
    try { if (cdp) cdp.close(); } catch (e) {}
    try { chrome.kill('SIGKILL'); } catch (e) {}
    await sleep(100);
    for (const fx of fxs) await fx.close().catch(() => {});
    await stall.close().catch(() => {});
  }
}
main().catch((e) => { console.error('PROBE ERROR:', e && e.stack || e); process.exit(1); });
