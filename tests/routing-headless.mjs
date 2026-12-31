// Headless ROUTING/IDENTITY probe against LOCAL fixture servers (SPEC-02).
//   node tests/routing-headless.mjs
// Covers: R1 namespaced thread caches/chat across subpath forums and origins;
// R2 inferred basePath never persisted + root page fetch after subpath visit;
// R3 safe malformed route decode; R4 terminal /page-N parser; R5 Album Hosts
// blank=defaults / none=opt-out on save+reload; R6 Clear cache resets live
// runtime via SPEC-01 helper and auto-fetch latch; R7 legacy stored AI key
// stays in GM storage but is never sent. Requires Chrome (headless) + the
// BUILT bundle. Not part of npm test.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tinyPng } from './fixture-server.mjs';
import { DEFAULT_SETTINGS } from '../src/config.mjs';

const CHROME = process.env.CHROME || '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-routing-' + process.pid;
const PORT = 9494;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DEFAULT_HOSTS = DEFAULT_SETTINGS.albumHosts.slice();
const DEFAULT_HOST = DEFAULT_HOSTS[0];
const ALBUM_URL = 'https://' + DEFAULT_HOST + '/d/abc123';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  [' + detail + ']' : ''));
}

const STUB = `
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

// ---- local route fixture: multiple subpath mounts + special malformed/slug routes ----
const ROUTES = {
  '/threads/777': { base: '', id: '777', postBase: 3000, pages: 2, perPage: 2, img: 'r' },
  '/forumA/threads/777': { base: '/forumA', id: '777', postBase: 1000, pages: 2, perPage: 2, img: 'a' },
  '/forumB/threads/777': { base: '/forumB', id: '777', postBase: 2000, pages: 2, perPage: 2, img: 'b' },
  '/forumC/threads/777': { base: '/forumC', id: '777', postBase: 1500, pages: 2, perPage: 2, img: 'p' },
  '/forumD/threads/777': { base: '/forumD', id: '777', postBase: 1500, pages: 2, perPage: 2, img: 'q' },
  '/albumtest/threads/555': { base: '/albumtest', id: '555', postBase: 6000, pages: 1, perPage: 1, img: '', link: ALBUM_URL },
  '/cleartest/threads/666': { base: '/cleartest', id: '666', postBase: 7000, pages: 3, perPage: 2, img: 'c' },
  '/settings/threads/999': { base: '/settings', id: '999', postBase: 9000, pages: 1, perPage: 0, img: '' },
  '/threads/foo%ZZ.1': { base: '', id: '1', postBase: 4000, pages: 1, perPage: 1, img: 'm' },
  '/threads/foo%25ZZ.1': { base: '', id: '1', postBase: 4000, pages: 1, perPage: 1, img: 'm' },
  '/threads/page-2-title.123': { base: '', id: '123', postBase: 5000, pages: 1, perPage: 1, img: 's' }
};

function postHtml(id, imgUrl, linkUrl) {
  const media = imgUrl ? `<a href="${imgUrl}" class="js-lbImage"><img src="${imgUrl}" class="bbImage" data-url="${imgUrl}" alt=""></a>` : '';
  const link = linkUrl ? `<a href="${linkUrl}">album link</a>` : '';
  return `<article class="message message--post" data-content="post-${id}">
    <div class="message-inner"><div class="message-cell"><div class="message-main js-quickEditTarget">
      <header><a class="username message-name">u${id}</a></header>
      <div class="message-body"><div class="bbWrapper">${media}${link}</div></div>
      <footer><div class="reactionsBar js-reactionsList"></div></footer>
    </div></div></div>
  </article>`;
}

function threadPageHtml(spec, pageNo) {
  const nav = spec.pages > 1
    ? `<nav class="pageNav"><div class="pageNav-inner">` + Array.from({ length: spec.pages }, (_, i) => {
      const n = i + 1;
      return n === pageNo
        ? `<span class="pageNav-page pageNav-page--current">${n}</span>`
        : `<a href="${spec.base}/threads/${spec.id}/page-${n}" class="pageNav-page">${n}</a>`;
    }).join('') + `</div></nav>`
    : '';
  const posts = [];
  for (let j = 0; j < spec.perPage; j++) {
    const id = spec.postBase + (pageNo - 1) * spec.perPage + j + 1;
    const imgUrl = spec.img ? `/img/${spec.img}-p${pageNo}-${j}.png` : '';
    posts.push(postHtml(id, imgUrl, spec.link));
  }
  return `<!doctype html><html id="XF" data-template="thread_view" lang="en">
<head><meta charset="utf-8"><title>route fixture</title></head>
<body><div class="p-body"><div class="p-body-inner">
<h1 class="p-title-value">route fixture</h1>
<div class="pageContent">${nav}</div>
<div class="block">${posts.join('\n')}</div>
</div></div></body></html>`;
}

async function startRoutesServer() {
  const png = tinyPng();
  const hits = new Map();
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    res.on('error', () => {});
    const rawUrl = req.url || '/';
    const rawPath = rawUrl.split('?')[0];
    hits.set(rawPath, (hits.get(rawPath) || 0) + 1);
    if (/^\/img\/[a-z0-9-]+\.png$/i.test(rawPath)) {
      res.setHeader('access-control-allow-origin', '*');
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(png);
      return;
    }
    let clean = rawPath.replace(/\/+$/, '') || '/';
    let pageNo = 1;
    const pm = clean.match(/\/page-(\d+)$/);
    if (pm) { pageNo = parseInt(pm[1], 10); clean = clean.slice(0, pm.index); }
    const spec = ROUTES[clean];
    if (spec && pageNo >= 1 && pageNo <= spec.pages) {
      res.setHeader('access-control-allow-origin', '*');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(threadPageHtml(spec, pageNo));
      return;
    }
    res.statusCode = 404;
    res.end('nope');
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  return {
    port,
    hits: () => Object.fromEntries(hits),
    reset: () => hits.clear(),
    close: () => new Promise((r) => { for (const s of sockets) { try { s.destroy(); } catch (e) {} } server.close(r); })
  };
}

async function startAiServer() {
  const reqs = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    res.on('error', () => {});
    res.setHeader('access-control-allow-origin', '*');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' });
      res.end();
      return;
    }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url === '/api/tags') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'probe-model', details: { context_length: 8192 } }] }));
        return;
      }
      if (req.url === '/api/chat' && req.method === 'POST') {
        reqs.push({ authorization: req.headers.authorization || '', body });
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        const parts = ['## Head\n', '**reply**\n', 'end'];
        let i = 0;
        const t = setInterval(() => {
          if (i < parts.length) res.write(JSON.stringify({ message: { content: parts[i++] } }) + '\n');
          else { res.write(JSON.stringify({ done: true }) + '\n'); clearInterval(t); res.end(); }
        }, 15);
        res.on('close', () => clearInterval(t));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  return {
    port,
    reqs,
    close: () => new Promise((r) => { for (const s of sockets) { try { s.destroy(); } catch (e) {} } server.close(r); })
  };
}

async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP + '/profile', { recursive: true });
  const srv = await startRoutesServer();
  const srv2 = await startRoutesServer();
  const ai = await startAiServer();
  const origin1 = 'http://127.0.0.1:' + srv.port;
  const bundle = readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8');
  const aiBase = 'http://127.0.0.1:' + ai.port;
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-features=Translate', '--window-size=1400,900',
    `--user-data-dir=${TMP}/profile`, '--remote-debugging-port=' + PORT,
    'about:blank'
  ], { stdio: 'ignore' });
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
    await cdp.send('Network.enable');
    // keep default-host album probes local-only: never hit a real file host
    await cdp.send('Network.setBlockedURLs', { urls: ['*://' + DEFAULT_HOST + '/*', '*://*.' + DEFAULT_HOST + '/*'] });

    const setSettings = (s, extra) => ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify(${JSON.stringify(s)}));${extra || ''} true`);
    const inject = async () => {
      const r = await cdp.send('Runtime.evaluate', { expression: STUB + '\n' + bundle });
      if (r.exceptionDetails) throw new Error('inject: ' + JSON.stringify((r.exceptionDetails.exception || {}).description || '').slice(0, 500));
    };
    const waitEdge = async () => {
      for (let i = 0; i < 300 && !(await ev(cdp, `!!document.getElementById('xft-edge-btn')`)); i++) await sleep(20);
      return ev(cdp, `!!document.getElementById('xft-edge-btn')`);
    };
    const waitHook = async () => {
      for (let i = 0; i < 300 && !(await ev(cdp, `!!(window.__XFT_FETCH_FOR_TESTS && window.__XFT_FETCH_FOR_TESTS.hub)`)); i++) await sleep(20);
    };
    const goto = async (url, settings, extra) => {
      await cdp.send('Page.navigate', { url });
      await sleep(750);
      if (settings) await setSettings(settings, extra);
      else if (extra) await ev(cdp, extra + ' true');
      await inject();
      await waitHook();
    };
    const openPanel = async () => {
      await waitEdge();
      await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`);
      await sleep(120);
    };
    const clickHead = (label) => ev(cdp, `(() => {
      const b = [...document.querySelectorAll('#xft-panel .xft-head button')].find((x) => x.textContent.includes(${JSON.stringify(label)}));
      if (!b) return false;
      b.click(); return true;
    })()`);
    const openSettings = async () => {
      const ok = await ev(cdp, `(() => {
        const b = [...document.querySelectorAll('#xft-panel .xft-head button')].find((x) => x.textContent.includes('Settings'));
        if (!b) return false;
        b.click(); return true;
      })()`);
      await sleep(120);
      return ok;
    };
    const setField = (labelPart, value) => ev(cdp, `(() => {
      const rows = [...document.querySelectorAll('.xft-settings .xft-set-row')];
      const row = rows.find((r) => (r.textContent || '').includes(${JSON.stringify(labelPart)}));
      if (!row) return false;
      const inp = row.querySelector('input');
      if (!inp) return false;
      inp.ui({ value: ${JSON.stringify(value)} });
      return true;
    })()`);
    const getField = (labelPart) => ev(cdp, `(() => {
      const rows = [...document.querySelectorAll('.xft-settings .xft-set-row')];
      const row = rows.find((r) => (r.textContent || '').includes(${JSON.stringify(labelPart)}));
      const inp = row ? row.querySelector('input') : null;
      return inp ? inp.value : null;
    })()`);
    const clickSettingsButton = (text) => ev(cdp, `(() => {
      const b = [...document.querySelectorAll('.xft-settings button')].find((x) => x.textContent.trim() === ${JSON.stringify(text)});
      if (!b) return false;
      b.click(); return true;
    })()`);
    const hubSnap = () => ev(cdp, `(() => {
      const T = window.__XFT_FETCH_FOR_TESTS, h = T.hub;
      const recs = Array.from(h.records.values());
      return {
        threadKey: h.meta.threadKey,
        recordIds: recs.map((r) => r.postId).sort(),
        recordPages: recs.map((r) => r.pageN),
        recordThreadKeys: Array.from(new Set(recs.map((r) => r.threadKey))),
        pageCount: h.meta.pageCount,
        pagesDone: Array.from(h.pagesDone).sort((a, b) => a - b),
        complete: !!h.meta.complete,
        running: !!h.fetchRunning,
        partialNotice: !!h.partialNotice,
        state: T.state()
      };
    })()`);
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
    const cells = () => ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-cell')].map((c) => c.dataset.xftUrl || '')`);
    const storedSettings = () => ev(cdp, `JSON.parse(localStorage.getItem('xft_xfThreadTools:settings') || '{}')`);
    const idbDump = () => ev(cdp, `(async () => {
      const db = await new Promise((res, rej) => { const r = indexedDB.open('xf-thread-tools'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const data = await new Promise((res) => {
        const names = ['posts', 'threads'];
        const tx = db.transaction(names, 'readonly');
        const out = {};
        for (const n of names) { const rq = tx.objectStore(n).getAll(); rq.onsuccess = () => { out[n] = rq.result || []; }; }
        tx.oncomplete = () => res(out);
      });
      db.close();
      return data;
    })()`);
    const readAiChat = () => ev(cdp, `(() => { const raw = localStorage.getItem('xft_xfThreadTools:aiChat'); if (raw === null) return null; try { return JSON.parse(raw); } catch (e) { return null; } })()`);
    const aiLogInfo = () => ev(cdp, `(() => {
      const log = document.querySelector('#xft-panel .xft-ai-log');
      if (!log) return null;
      return {
        users: [...log.querySelectorAll('.xft-ai-user')].map((e) => e.textContent),
        assts: [...log.querySelectorAll('.xft-ai-asst')].map((e) => e.textContent),
        empty: !!log.querySelector('.xft-ai-empty'),
        pend: !!log.querySelector('.xft-ai-pend')
      };
    })()`);
    const waitAiLog = async (pred, ms) => {
      const t0 = Date.now();
      let st = null;
      for (;;) {
        st = await aiLogInfo();
        if (st && pred(st)) return st;
        if (Date.now() - t0 > (ms || 6000)) return st;
        await sleep(60);
      }
    };
    const openAiTab = async () => {
      await openPanel();
      await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-tab')].find((b) => /AI/.test(b.textContent)).click(); true`);
      await sleep(180);
    };
    const sendAi = async (text) => {
      await ev(cdp, `(() => { const ta = document.querySelector('#xft-panel .xft-ai-input'); ta.ui({ value: ${JSON.stringify(text)} }); return true; })()`);
      await ev(cdp, `document.querySelector('#xft-panel .xft-ai-send').click(); true`);
    };
    const base = { autoFetch: 0, delayMs: 20, rowCap: 500, chunkSize: 50, forceAnimations: 1, mediaGroup: 'flat' };

    // ---------------- 1) R1 same-origin subpath forums, same thread id ----------------
    {
      await goto(origin1 + '/forumA/threads/777/', Object.assign({}, base, { autoFetch: 1 }));
      await openPanel();
      let s = await waitHub((x) => x.complete && !x.running && x.pagesDone.length === 2, 7000);
      const hitA = srv.hits();
      const keyA = s.threadKey;
      check('R1 forumA fetches its own subpath pages and namespaces records',
        s.complete && s.recordIds.join(',') === '1001,1002,1003,1004' && s.recordThreadKeys.length === 1 && s.recordThreadKeys[0] === keyA
          && (hitA['/forumA/threads/777/page-2'] || 0) > 0 && !(hitA['/threads/777/page-2'] || 0) && !(hitA['/forumB/threads/777/page-2'] || 0)
          && keyA.includes('/forumA') && keyA.includes('777'),
        JSON.stringify({ ids: s.recordIds, key: keyA, hits: hitA }));

      await goto(origin1 + '/forumB/threads/777/', Object.assign({}, base, { autoFetch: 1 }));
      await openPanel();
      s = await waitHub((x) => x.complete && !x.running && x.pagesDone.length === 2, 7000);
      const hitB = srv.hits();
      const keyB = s.threadKey;
      const dump1 = await idbDump();
      const keysInIdb = dump1.threads.map((t) => t.threadKey);
      const aPosts = dump1.posts.filter((p) => p.threadKey === keyA).map((p) => p.postId).sort();
      const bPosts = dump1.posts.filter((p) => p.threadKey === keyB).map((p) => p.postId).sort();
      check('R1 forumB fetches separately; both subpath caches coexist without overwrite/cross-load',
        s.complete && s.recordIds.join(',') === '2001,2002,2003,2004' && keyB !== keyA && keyB.includes('/forumB')
          && (hitB['/forumB/threads/777/page-2'] || 0) > 0
          && keysInIdb.includes(keyA) && keysInIdb.includes(keyB)
          && aPosts.join(',') === '1001,1002,1003,1004' && bPosts.join(',') === '2001,2002,2003,2004',
        JSON.stringify({ ids: s.recordIds, keyB, keysInIdb, aPosts, bPosts }));

      // clearing forumB's cache must never clear forumA's records
      await ev(cdp, `window.__XFT_FETCH_FOR_TESTS.cache.clearThread(${JSON.stringify(keyB)})`);
      await sleep(120);
      const dump2 = await idbDump();
      const aStill = dump2.posts.filter((p) => p.threadKey === keyA).map((p) => p.postId).sort();
      const bStill = dump2.posts.filter((p) => p.threadKey === keyB);
      check('R1 clearThread(forumB) leaves forumA cache intact (no cross-clear)',
        aStill.join(',') === '1001,1002,1003,1004' && bStill.length === 0 && !dump2.threads.some((t) => t.threadKey === keyB),
        JSON.stringify({ aStill, bCount: bStill.length }));

      // switching back to forumA loads its cached posts and renders only forumA media
      await goto(origin1 + '/forumA/threads/777/', Object.assign({}, base, { autoFetch: 1 }));
      await openPanel();
      await sleep(250);
      s = await waitHub((x) => x.recordIds.length === 4, 4000);
      const urls = await cells();
      check('R1 switching back to forumA keeps its posts (no forumB cross-load)',
        s.recordIds.join(',') === '1001,1002,1003,1004' && s.threadKey === keyA
          && urls.length === 4 && urls.every((u) => /\/img\/a-p[12]-[01]\.png$/.test(u)),
        JSON.stringify({ ids: s.recordIds, urls }));

      // R1b: two same-origin subpath forums using IDENTICAL post ids must not
      // overwrite, cross-load, or cross-clear each other's cache entries.
      await goto(origin1 + '/forumC/threads/777/', Object.assign({}, base, { autoFetch: 1 }));
      await openPanel();
      let sc = await waitHub((x) => x.complete && !x.running && x.pagesDone.length === 2, 7000);
      const keyC = sc.threadKey;
      check('R1b forumC fetches identical-id posts under its own key',
        sc.complete && sc.recordIds.join(',') === '1501,1502,1503,1504' && keyC.includes('/forumC'),
        JSON.stringify({ ids: sc.recordIds, keyC }));

      await goto(origin1 + '/forumD/threads/777/', Object.assign({}, base, { autoFetch: 1 }));
      await openPanel();
      let sd = await waitHub((x) => x.complete && !x.running && x.pagesDone.length === 2, 7000);
      const keyD = sd.threadKey;
      const dumpD = await idbDump();
      const cPostsD = dumpD.posts.filter((p) => p.threadKey === keyC).map((p) => p.postId).sort();
      const dPostsD = dumpD.posts.filter((p) => p.threadKey === keyD).map((p) => p.postId).sort();
      const metaCD = dumpD.threads.filter((t) => t.threadKey === keyC || t.threadKey === keyD).map((t) => t.threadKey).sort();
      check('R1b same post IDs in two subpath forums coexist in IDB without overwrite',
        sd.complete && sd.recordIds.join(',') === '1501,1502,1503,1504'
          && keyD.includes('/forumD') && keyD !== keyC
          && cPostsD.join(',') === '1501,1502,1503,1504' && dPostsD.join(',') === '1501,1502,1503,1504'
          && metaCD.length === 2,
        JSON.stringify({ ids: sd.recordIds, keyC, keyD, cPostsD, dPostsD, metaCD }));

      await goto(origin1 + '/forumC/threads/777/', Object.assign({}, base, { autoFetch: 1 }));
      await openPanel();
      await sleep(250);
      sc = await waitHub((x) => x.recordIds.length === 4, 4000);
      const urlsC = await cells();
      check('R1b switching back to forumC loads its own identical-ID posts and media (no cross-load)',
        sc.recordIds.join(',') === '1501,1502,1503,1504' && sc.threadKey === keyC
          && sc.recordThreadKeys.length === 1 && sc.recordThreadKeys[0] === keyC
          && urlsC.length === 4 && urlsC.every((u) => /\/img\/p-p[12]-[01]\.png$/.test(u)),
        JSON.stringify({ ids: sc.recordIds, keyC, keys: sc.recordThreadKeys, urlsC }));

      await ev(cdp, `window.__XFT_FETCH_FOR_TESTS.cache.clearThread(${JSON.stringify(keyC)})`);
      await sleep(120);
      const dumpE = await idbDump();
      const cAfter = dumpE.posts.filter((p) => p.threadKey === keyC);
      const dAfter = dumpE.posts.filter((p) => p.threadKey === keyD).map((p) => p.postId).sort();
      check('R1b clearThread(forumC) removes only C records; identical-ID D records survive',
        cAfter.length === 0 && dAfter.join(',') === '1501,1502,1503,1504'
          && dumpE.threads.some((t) => t.threadKey === keyD),
        JSON.stringify({ cAfter: cAfter.length, dAfter }));

      await goto(origin1 + '/forumD/threads/777/', Object.assign({}, base, { autoFetch: 1 }));
      await openPanel();
      await sleep(250);
      sd = await waitHub((x) => x.recordIds.length === 4, 4000);
      const urlsD = await cells();
      check('R1b forumD keeps its cached identical-ID posts after C clear (no cross-clear)',
        sd.recordIds.join(',') === '1501,1502,1503,1504' && sd.threadKey === keyD
          && sd.recordThreadKeys.length === 1 && sd.recordThreadKeys[0] === keyD
          && urlsD.length === 4 && urlsD.every((u) => /\/img\/q-p[12]-[01]\.png$/.test(u)),
        JSON.stringify({ ids: sd.recordIds, keyD, keys: sd.recordThreadKeys, urlsD }));
    }

    // ---------------- 2) R2 inferred base not persisted; root fetch no leak ----------------
    {
      await goto(origin1 + '/forumA/threads/777/', Object.assign({}, base, { autoFetch: 1, basePath: '', aiKey: 'legacy-settings-field' }));
      await openPanel();
      await waitHub((x) => x.complete && !x.running, 6000);
      await openSettings();
      const baseField = await getField('Base path override');
      // group change saves settings (non-Settings path)
      const grouped = await ev(cdp, `(() => {
        const w = document.querySelector('#xft-panel .xft-gsel');
        if (!w) return false;
        w.querySelector('button').click();
        const it = [...w.querySelectorAll('.xft-fpop button')].find((b) => b.textContent.trim() === 'Page');
        if (!it) return false;
        it.click(); return true;
      })()`);
      await sleep(150);
      const storedAfterGroup = await storedSettings();
      await setField('Base path override', '');
      await clickSettingsButton('Save');
      await sleep(150);
      const storedAfterSave = await storedSettings();
      const aiKeyRaw = await ev(cdp, `localStorage.getItem('xft_xfThreadTools:settings') || ''`);
      check('R2/R7 blank basePath field = explicit override; saveSettings persists "" and strips aiKey',
        baseField === '' && grouped === true
          && storedAfterGroup.mediaGroup === 'page' && storedAfterGroup.basePath === ''
          && storedAfterSave.basePath === '' && !aiKeyRaw.includes('legacy-settings-field') && !('aiKey' in storedAfterSave),
        JSON.stringify({ baseField, grouped, before: storedAfterGroup.basePath, after: storedAfterSave.basePath, hasAiKey: 'aiKey' in storedAfterSave }));

      // navigate root forum: page fetch must target root, never the forumA subpath
      const before = srv.hits();
      await cdp.send('Page.navigate', { url: origin1 + '/threads/777/' });
      await sleep(750);
      await inject();
      await waitHook();
      await openPanel();
      const s = await waitHub((x) => x.complete && !x.running && x.pagesDone.length === 2, 7000);
      const after = srv.hits();
      const rootPage2Delta = (after['/threads/777/page-2'] || 0) - (before['/threads/777/page-2'] || 0);
      const aPage2Delta = (after['/forumA/threads/777/page-2'] || 0) - (before['/forumA/threads/777/page-2'] || 0);
      check('R2 root forum after subpath save fetches root page-2 (no /forumA leak)',
        s.complete && s.recordIds.join(',') === '3001,3002,3003,3004'
          && s.threadKey.includes('"threads","777"') && !s.threadKey.includes('/forumA')
          && rootPage2Delta > 0 && aPage2Delta === 0,
        JSON.stringify({ rootPage2Delta, aPage2Delta, ids: s.recordIds, key: s.threadKey }));
    }

    // ---------------- 3) R3/R4 malformed percent route + slug page parser ----------------
    {
      await goto(origin1 + '/threads/foo%ZZ.1/', Object.assign({}, base, { autoFetch: 0 }));
      const edge = await waitEdge();
      const path = await ev(cdp, `location.pathname`);
      const errs = await ev(cdp, `window.__errs.slice()`);
      const s = await waitHub(() => true, 1500);
      check('R3 malformed percent-encoded route boots without exception (edge visible)',
        edge === true && errs.length === 0 && s.threadKey.includes('"1"') && s.recordIds.includes('4001') && s.recordPages.every((p) => p === 1),
        JSON.stringify({ path, edge, errs, ids: s.recordIds, key: s.threadKey }));

      await goto(origin1 + '/threads/page-2-title.123/', Object.assign({}, base, { autoFetch: 0 }));
      const s2 = await waitHub((x) => x.recordIds.length > 0, 1500);
      check('R4 slug text page-2-title stays page 1 (record pageN=1, pagesDone [1])',
        s2.recordIds.includes('5001') && s2.recordPages.every((p) => p === 1)
          && s2.pagesDone.join(',') === '1' && s2.complete === true,
        JSON.stringify({ ids: s2.recordIds, pages: s2.recordPages, done: s2.pagesDone, complete: s2.complete }));
    }

    // ---------------- 4) R1/R7 AI chat isolation + legacy key never sent ----------------
    {
      const aiSettings = Object.assign({}, base, { aiModel: 'probe-model', aiBase: aiBase, aiProvider: 'ollama' });
      const seedKey = `localStorage.setItem('xft_xfThreadTools:aiKey', JSON.stringify('legacy-probe-key'));`;

      await goto(origin1 + '/forumA/threads/777/', aiSettings, seedKey);
      await openAiTab();
      await waitAiLog((x) => x.empty, 4000);
      await sendAi('question A');
      let log = await waitAiLog((x) => x.users.length === 1 && x.assts.length === 1 && !x.pend, 6000);
      const storeA = await readAiChat();
      const keysA = Object.keys(storeA || {});
      const partsA = keysA.length === 1 ? JSON.parse(keysA[0]) : null;
      const secretStill = await ev(cdp, `localStorage.getItem('xft_xfThreadTools:aiKey')`);
      check('R1 AI chat stored under namespaced key; R7 legacy GM secret untouched + never sent',
        !!log && log.users[0] === 'question A' && keysA.length === 1
          && partsA && partsA[0] === origin1 && partsA[1] === '/forumA' && partsA[2] === 'threads' && partsA[3] === '777'
          && secretStill === JSON.stringify('legacy-probe-key')
          && ai.reqs.length > 0 && ai.reqs.every((r) => r.authorization === ''),
        JSON.stringify({ partsA, secretStill: !!secretStill, auths: ai.reqs.map((r) => r.authorization) }));
      const keyA = keysA[0];

      await goto(origin1 + '/forumB/threads/777/', aiSettings);
      await openAiTab();
      const emptyB = await waitAiLog((x) => x.empty, 4000);
      await sendAi('question B');
      log = await waitAiLog((x) => x.users.length === 1 && x.assts.length === 1 && !x.pend, 6000);
      const storeB = await readAiChat();
      const keysB = Object.keys(storeB || {});
      const keyB = keysB.find((k) => k !== keyA);
      const partsB = keyB ? JSON.parse(keyB) : null;
      check('R1 same-origin subpath forums keep separate AI chat histories/keys',
        !!emptyB && !!log && log.users[0] === 'question B' && keysB.length === 2
          && partsB && partsB[1] === '/forumB' && partsB[3] === '777' && keyB !== keyA,
        JSON.stringify({ keysB, partsB }));

      await goto(origin1 + '/forumA/threads/777/', aiSettings);
      await openAiTab();
      const restoredA = await waitAiLog((x) => x.users.length === 1 && !x.pend, 5000);
      check('R1 reload on forumA restores only forumA chat history',
        !!restoredA && restoredA.users.length === 1 && restoredA.users[0] === 'question A' && restoredA.empty === false,
        JSON.stringify(restoredA));
      await goto(origin1 + '/forumB/threads/777/', aiSettings);
      await openAiTab();
      const restoredB = await waitAiLog((x) => x.users.length === 1 && !x.pend, 5000);
      check('R1 reload on forumB restores only forumB chat history',
        !!restoredB && restoredB.users.length === 1 && restoredB.users[0] === 'question B',
        JSON.stringify(restoredB));

      // different origin (same path + thread id): key must include the origin
      const origin2 = 'http://127.0.0.1:' + srv2.port;
      await goto(origin2 + '/forumA/threads/777/', aiSettings, seedKey);
      await openAiTab();
      await waitAiLog((x) => x.empty, 4000);
      await sendAi('question origin2');
      log = await waitAiLog((x) => x.users.length === 1 && x.assts.length === 1 && !x.pend, 6000);
      const store2 = await readAiChat();
      const keys2 = Object.keys(store2 || {});
      const parts2 = keys2.length === 1 ? JSON.parse(keys2[0]) : null;
      check('R1 matched origin difference changes thread/AI chat key (origin in key)',
        !!log && keys2.length === 1 && parts2 && parts2[0] === origin2 && parts2[1] === '/forumA' && parts2[3] === '777'
          && keys2[0] !== keyA && ai.reqs.every((r) => r.authorization === ''),
        JSON.stringify({ parts2, auths: ai.reqs.map((r) => r.authorization) }));
    }

    // ---------------- 5) R5 Album Hosts blank=defaults / none=opt-out ----------------
    {
      // Start from explicit opt-out on an empty settings-only thread
      await goto(origin1 + '/settings/threads/999/', Object.assign({}, base, { autoFetch: 0, albumHosts: ['none'], basePath: '' }));
      await openPanel();
      await openSettings();
      const initialHosts = await getField('Album hosts');
      check('R5 loaded opt-out renders as explicit none in Settings',
        initialHosts === 'none', JSON.stringify({ initialHosts }));

      await setField('Album hosts', '');
      await clickSettingsButton('Save');
      await sleep(150);
      const blankField = await getField('Album hosts');
      const storedBlank = await storedSettings();
      check('R5 blank Album Hosts save normalizes to shipped defaults immediately',
        blankField === DEFAULT_HOSTS.join(', ') && Array.isArray(storedBlank.albumHosts)
          && storedBlank.albumHosts.join(',') === DEFAULT_HOSTS.join(','),
        JSON.stringify({ blankField, albumHosts: storedBlank.albumHosts }));

      // Reload the album fixture route WITHOUT overwriting stored settings
      await goto(origin1 + '/albumtest/threads/555/', null);
      let s = await waitHub((x) => x.recordIds.length > 0, 1500);
      let rec = await ev(cdp, `(() => { const r = Array.from(window.__XFT_FETCH_FOR_TESTS.hub.records.values())[0]; return r ? { albums: r.albums || [], videos: r.videos || [] } : null; })()`);
      check('R5 defaults active after reload: default-host /d/ link classified as album',
        !!rec && rec.albums.some((u) => u === ALBUM_URL || u.indexOf(DEFAULT_HOST + '/d/abc123') >= 0) && !rec.videos.some((u) => u.indexOf(DEFAULT_HOST) >= 0),
        JSON.stringify({ albums: rec && rec.albums.length, videos: rec && rec.videos.length }));

      // Switch to explicit none and save, then reload twice
      await goto(origin1 + '/settings/threads/999/', null);
      await openPanel();
      await openSettings();
      const defaultShown = await getField('Album hosts');
      await setField('Album hosts', 'none');
      await clickSettingsButton('Save');
      await sleep(150);
      const noneField = await getField('Album hosts');
      const storedNone = await storedSettings();
      check('R5 explicit none save stores [] opt-out and shows none',
        defaultShown === DEFAULT_HOSTS.join(', ') && noneField === 'none'
          && Array.isArray(storedNone.albumHosts) && storedNone.albumHosts.length === 0,
        JSON.stringify({ defaultShown, noneField, albumHosts: storedNone.albumHosts }));

      await goto(origin1 + '/albumtest/threads/555/', null);
      rec = await ev(cdp, `(() => { const r = Array.from(window.__XFT_FETCH_FOR_TESTS.hub.records.values())[0]; return r ? { albums: r.albums || [], videos: r.videos || [] } : null; })()`);
      check('R5 none stays off after reload: /d/ link routed to video page, not album',
        !!rec && rec.albums.length === 0 && rec.videos.some((u) => u.indexOf(DEFAULT_HOST + '/d/abc123') >= 0),
        JSON.stringify({ albums: rec && rec.albums.length, videos: rec && rec.videos.length }));

      await cdp.send('Page.navigate', { url: origin1 + '/albumtest/threads/555/' });
      await sleep(750);
      await inject();
      await waitHook();
      const s2 = await waitHub((x) => x.recordIds.length > 0, 1500);
      rec = await ev(cdp, `(() => { const r = Array.from(window.__XFT_FETCH_FOR_TESTS.hub.records.values())[0]; return r ? { albums: r.albums || [], videos: r.videos || [] } : null; })()`);
      check('R5 none remains off on a second reload (persisted opt-out)',
        !!rec && s2.recordIds.includes('6001') && rec.albums.length === 0 && rec.videos.some((u) => u.indexOf(DEFAULT_HOST) >= 0),
        JSON.stringify({ ids: s2.recordIds, albums: rec && rec.albums.length }));
    }

    // ---------------- 6) R6 Clear cache resets live runtime + latch ----------------
    {
      await goto(origin1 + '/cleartest/threads/666/', Object.assign({}, base, { autoFetch: 1 }));
      await openPanel();
      let s = await waitHub((x) => x.complete && !x.running && x.pagesDone.length === 3, 7000);
      await sleep(250);
      const beforeCells = await cells();
      // add an in-memory ghost record on page 2 (never persisted)
      await ev(cdp, `(() => {
        const T = window.__XFT_FETCH_FOR_TESTS, h = T.hub;
        h.records.set('ghost-999', { postId: 'ghost-999', threadKey: h.meta.threadKey, pageN: 2, seq: 99, author: 'ghost', date: '', reactionCount: 0, bodyHtml: '', links: [], images: [location.origin + '/img/ghost.png'], videos: [], embeds: [] });
        T.bumpRecords();
        T.renderPanelBody();
        return true;
      })()`);
      await sleep(120);
      const ghostBefore = (await cells()).some((u) => /ghost\.png$/.test(u));
      check('R6 baseline: full cache fetched, ghost record visible before clear',
        s.complete && beforeCells.length === 6 && ghostBefore,
        JSON.stringify({ cells: beforeCells.length, ghostBefore }));

      await openSettings();
      await clickSettingsButton('Clear cache');
      const armedLabel = await ev(cdp, `(() => { const b = [...document.querySelectorAll('.xft-settings button')].find((x) => /Clear cache|Confirm clear/.test(x.textContent.trim())); return b ? b.textContent.trim() : null; })()`);
      await clickSettingsButton('Confirm clear');
      let usage = '';
      for (let i = 0; i < 80; i++) {
        usage = await ev(cdp, `(document.querySelector('.xft-settings .xft-set-cache') || {}).textContent || ''`);
        if (/^Cache: 0\.0 MB/.test(usage)) break;
        await sleep(50);
      }
      s = await hubSnap();
      const afterCells = await cells();
      const counts = await ev(cdp, `(async () => {
        const db = await new Promise((res, rej) => { const r = indexedDB.open('xf-thread-tools'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        const out = {};
        await new Promise((resolve) => {
          const names = ['posts', 'threads', 'thumbs', 'thumbsMeta'];
          const tx = db.transaction(names, 'readonly');
          let left = names.length;
          for (const n of names) { const rq = tx.objectStore(n).count(); rq.onsuccess = () => { out[n] = rq.result; if (--left === 0) resolve(); }; }
        });
        db.close();
        return out;
      })()`);
      check('R6 Clear cache resets live runtime via resetThreadRuntime (grid/hub/ghost/IDB)',
        armedLabel === 'Confirm clear' && /^Cache: 0\.0 MB/.test(usage)
          && s.recordIds.join(',') === '7001,7002' && s.pagesDone.join(',') === '1'
          && s.complete === false && s.partialNotice === false
          && s.state.panelAutoFetchDone === false && s.state.hadSavedCache === false
          && afterCells.length === 2 && afterCells.every((u) => /\/img\/c-p1-[01]\.png$/.test(u))
          && !afterCells.some((u) => /ghost\.png$/.test(u))
          && counts.posts === 0 && counts.threads === 0 && counts.thumbs <= 2 && counts.thumbsMeta <= 2,
        JSON.stringify({ armedLabel, usage, ids: s.recordIds, done: s.pagesDone, afterCells, counts, state: s.state }));

      // close + reopen: the auto-fetch latch must fire again and refetch pages 2-3
      const hitsBefore = srv.hits();
      await clickHead('Close');
      await sleep(100);
      await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`);
      s = await waitHub((x) => x.complete && !x.running && x.pagesDone.join(',') === '1,2,3', 7000);
      const hitsAfter = srv.hits();
      const p2 = (hitsAfter['/cleartest/threads/666/page-2'] || 0) - (hitsBefore['/cleartest/threads/666/page-2'] || 0);
      const p3 = (hitsAfter['/cleartest/threads/666/page-3'] || 0) - (hitsBefore['/cleartest/threads/666/page-3'] || 0);
      check('R6 reopen after clear re-arms auto-fetch latch (fetches pages 2-3, no ghost)',
        s.complete && p2 > 0 && p3 > 0 && !s.recordIds.includes('ghost-999') && s.recordIds.length === 6,
        JSON.stringify({ p2, p3, ids: s.recordIds, state: s.state }));

      // reload: no ghost posts, fresh cache loads all 6 real posts
      await cdp.send('Page.navigate', { url: origin1 + '/cleartest/threads/666/' });
      await sleep(750);
      await inject();
      await waitHook();
      await openPanel();
      await sleep(250);
      s = await waitHub((x) => x.recordIds.length === 6, 4000);
      const reloadCells = await cells();
      check('R6 reload after clear shows no ghost posts (6 real posts only)',
        s.recordIds.join(',') === '7001,7002,7003,7004,7005,7006'
          && reloadCells.length === 6 && !reloadCells.some((u) => /ghost\.png$/.test(u)),
        JSON.stringify({ ids: s.recordIds, cells: reloadCells }));
    }

    const fails = results.filter((r) => !r.ok).length;
    console.log(fails ? '\n' + fails + ' FAIL' : '\nALL PASS');
    process.exitCode = fails ? 1 : 0;
  } finally {
    try { if (cdp) cdp.close(); } catch (e) {}
    try { chrome.kill('SIGKILL'); } catch (e) {}
    await sleep(100);
    await srv.close().catch(() => {});
    await srv2.close().catch(() => {});
    await ai.close().catch(() => {});
    rmSync(TMP, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error('PROBE ERROR:', e && e.stack || e); process.exit(1); });
