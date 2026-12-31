// Headless PLATFORM probe (SPEC-T2): local self-contained fixture server,
// fresh Chrome profile, built bundle. Covers:
//   - XF thread page still boots unchanged (toolbar sort + edge button, no TikTok marker);
//   - TikTok-shaped marker page (/@handle + rehydration script) boots only the
//     placeholder shell marker, with no XF DOM / IndexedDB / network side effects;
//   - hostile /@ page without marker stays inert;
//   - /login page with markers stays inert;
//   - Node require() of the bundle stays inert.
// Requires Chrome + the BUILT bundle. Not part of npm test.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import http from 'node:http';

const CHROME = process.env.CHROME || '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-platform-' + process.pid;
const PORT = 9533;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  [' + detail + ']' : ''));
}

const STUB = `
window.__errs = []; window.__warns = []; window.__idbOpens = []; window.__net = [];
window.addEventListener('error', function (e) { if (e && e.message) window.__errs.push(String(e.message)); }, true);
window.addEventListener('unhandledrejection', function (e) { window.__errs.push('rejection: ' + String((e && e.reason && e.reason.message) || (e && e.reason))); });
var __ow = console.warn; console.warn = function () { window.__warns.push(Array.prototype.slice.call(arguments).map(String).join(' ')); __ow.apply(console, arguments); };
var __oe = console.error; console.error = function () { window.__errs.push(Array.prototype.slice.call(arguments).map(String).join(' ')); __oe.apply(console, arguments); };
try { var __io = indexedDB.open.bind(indexedDB); indexedDB.open = function (name) { window.__idbOpens.push(String(name)); return __io.apply(indexedDB, arguments); }; } catch (e) {}
try { var __f = window.fetch.bind(window); window.fetch = function (u) { window.__net.push(String(u)); return __f.apply(window, arguments); }; } catch (e) {}
try { var __xo = XMLHttpRequest.prototype.open; XMLHttpRequest.prototype.open = function (m, u) { window.__net.push(String(u)); return __xo.apply(this, arguments); }; } catch (e) {}
window.GM_getValue = function (k, d) { const v = localStorage.getItem('xft_' + k); return v === null ? d : JSON.parse(v); };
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
      if (o.responseType === 'stream' && r.body) {
        const q = r.body.tee();
        if (o.onloadstart) o.onloadstart({ status: r.status, response: q[0] });
        res.responseText = await new Response(q[1]).text();
      } else if (o.responseType === 'blob') res.response = await r.blob();
      else res.responseText = await r.text();
      if (o.onload) o.onload(res);
    })
    .catch(function () { clearTimeout(t); if (o.onerror) o.onerror(); });
  return { abort: function () { try { ctl.abort(); } catch (e) {} } };
};
`;

const XF_PAGE = `<!doctype html><html id="XF" data-template="thread_view" lang="en">
<head><meta charset="utf-8"><title>xf fixture</title></head>
<body><div class="p-body"><div class="p-body-inner">
<h1 class="p-title-value">probe thread</h1>
<div class="pageContent"><nav class="pageNav"><div class="pageNav-inner"><span class="pageNav-page pageNav-page--current">1</span></div></nav></div>
<div class="block">
<article class="message message--post" data-content="post-9001">
  <div class="message-inner"><div class="message-cell"><div class="message-main js-quickEditTarget">
    <header><a class="username message-name">u9001</a></header>
    <div class="message-body"><div class="bbWrapper">fixture body</div></div>
    <footer><div class="reactionsBar js-reactionsList"></div></footer>
  </div></div></div>
</article>
</div>
</div></div></body></html>`;

const TK_MARKER = `<!doctype html><html lang="en">
<head><meta charset="utf-8"><title>tk fixture</title>
<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{"__DEFAULT_SCOPE__":{}}</script>
</head><body><main id="probe-main">profile fixture</main></body></html>`;

const HOSTILE_PAGE = `<!doctype html><html lang="en">
<head><meta charset="utf-8"><title>hostile fixture</title></head>
<body><main>hostile @ page, no marker</main></body></html>`;

const LOGIN_PAGE = `<!doctype html><html lang="en">
<head><meta charset="utf-8"><title>login fixture</title>
<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{"__DEFAULT_SCOPE__":{}}</script>
<script id="__FRONTITY_CONNECT_STATE__" type="application/json">{"source":{}}</script>
</head><body><form id="login-form"><input name="user"></form></body></html>`;

async function startServer() {
  const routes = {
    '/threads/700/': { type: 'text/html; charset=utf-8', body: XF_PAGE },
    '/@probeuser': { type: 'text/html; charset=utf-8', body: TK_MARKER },
    '/@hostile': { type: 'text/html; charset=utf-8', body: HOSTILE_PAGE },
    '/login': { type: 'text/html; charset=utf-8', body: LOGIN_PAGE }
  };
  const hits = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    res.on('error', () => {});
    const rawPath = (req.url || '/').split('?')[0];
    if (rawPath === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    hits.push(rawPath);
    let clean = rawPath;
    try { clean = decodeURIComponent(rawPath); } catch (e) {}
    const route = routes[clean] || routes[clean.replace(/\/+$/, '') || '/'];
    if (route) {
      res.writeHead(200, { 'content-type': route.type });
      res.end(route.body);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  return {
    port,
    hits,
    close: () => new Promise((r) => { for (const s of sockets) { try { s.destroy(); } catch (e) {} } server.close(r); })
  };
}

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

async function main() {
  // Node require() of the built bundle must remain inert.
  {
    const req = createRequire(import.meta.url);
    const bundlePath = new URL('../xf-thread-tools.user.js', import.meta.url);
    let api = null;
    let threw = '';
    try { api = req(bundlePath.pathname); } catch (e) { threw = String(e && e.message || e); }
    check('Node require() of the bundle stays inert', !threw && api && typeof globalThis.document === 'undefined' && Object.keys(api).length === 93,
      JSON.stringify({ threw, exports: api ? Object.keys(api).length : null, doc: typeof globalThis.document }));
  }

  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP + '/profile', { recursive: true });
  const bundle = readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8');
  const srv = await startServer();
  const origin = 'http://127.0.0.1:' + srv.port;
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
    for (let i = 0; i < 80 && !wsUrl; i++) {
      try {
        const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
        const page = list.find((t) => t.type === 'page' && t.url === 'about:blank') || list.find((t) => t.type === 'page');
        if (page) wsUrl = page.webSocketDebuggerUrl;
      } catch (e) {}
      if (!wsUrl) await sleep(250);
    }
    if (!wsUrl) throw new Error('Chrome CDP endpoint not reachable');
    cdp = await connect(wsUrl);
    await cdp.send('Page.enable');

    const goto = async (url) => {
      await cdp.send('Page.navigate', { url });
      for (let i = 0; i < 100; i++) {
        const st = await ev(cdp, `document.readyState`).catch(() => 'loading');
        if (st === 'complete') break;
        await sleep(25);
      }
      await sleep(60);
    };
    const inject = async () => {
      const r = await cdp.send('Runtime.evaluate', { expression: STUB + '\n' + bundle });
      if (r.exceptionDetails) throw new Error('inject: ' + JSON.stringify((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text || '').slice(0, 500));
    };
    const pageState = () => ev(cdp, `(() => ({
      tkShell: window.__XFT_TK_SHELL === true,
      edge: !!document.getElementById('xft-edge-btn'),
      sort: !!document.getElementById('xft-sort-btn'),
      panel: !!document.getElementById('xft-panel'),
      viewer: !!document.getElementById('xft-viewer'),
      xftStyles: [...document.querySelectorAll('style')].filter((s) => (s.textContent || '').includes('--xft-')).length,
      idbOpens: window.__idbOpens.slice(),
      net: window.__net.slice(),
      warns: window.__warns.slice(),
      errs: window.__errs.slice()
    }))()`);

    // ---------------- 1) XenForo thread page boots unchanged ----------------
    {
      await goto(origin + '/threads/700/');
      await inject();
      let st = null;
      for (let i = 0; i < 160; i++) {
        st = await pageState();
        if (st.edge && st.sort) break;
        await sleep(25);
      }
      check('XF page boots: toolbar sort + panel edge button injected, no TikTok shell marker',
        st.edge && st.sort && st.panel && !st.tkShell && st.warns.length === 0 && st.errs.length === 0
          && st.idbOpens.includes('xf-thread-tools'),
        JSON.stringify({ edge: st.edge, sort: st.sort, panel: st.panel, tkShell: st.tkShell, warns: st.warns, errs: st.errs, idb: st.idbOpens }));
    }

    // ---------------- 2) TikTok-shaped marker page boots placeholder only ----------------
    {
      await goto(origin + '/@probeuser');
      const before = srv.hits.length;
      await inject();
      let st = null;
      for (let i = 0; i < 60; i++) {
        st = await pageState();
        if (st.tkShell) break;
        await sleep(25);
      }
      await sleep(150);
      st = await pageState();
      const newHits = srv.hits.slice(before);
      check('TikTok-shaped marker page boots shell marker; no XF DOM/IDB/network side effects',
        st.tkShell && !st.edge && !st.sort && !st.panel && !st.viewer && st.xftStyles === 0
          && st.idbOpens.length === 0 && st.net.length === 0 && newHits.length === 0
          && st.warns.length === 0 && st.errs.length === 0,
        JSON.stringify({ tkShell: st.tkShell, edge: st.edge, sort: st.sort, panel: st.panel, xftStyles: st.xftStyles, idb: st.idbOpens, net: st.net, hits: newHits, warns: st.warns, errs: st.errs }));
    }

    // ---------------- 3) hostile /@ page without marker stays inert ----------------
    {
      await goto(origin + '/@hostile');
      const before = srv.hits.length;
      await inject();
      await sleep(200);
      const st = await pageState();
      const newHits = srv.hits.slice(before);
      check('hostile /@ page without marker: inert (no shell marker, no XF DOM/IDB/network)',
        !st.tkShell && !st.edge && !st.sort && !st.panel && st.xftStyles === 0
          && st.idbOpens.length === 0 && st.net.length === 0 && newHits.length === 0
          && st.warns.length === 0 && st.errs.length === 0,
        JSON.stringify({ tkShell: st.tkShell, edge: st.edge, xftStyles: st.xftStyles, idb: st.idbOpens, net: st.net, hits: newHits, warns: st.warns, errs: st.errs }));
    }

    // ---------------- 4) /login page with markers stays inert ----------------
    {
      await goto(origin + '/login');
      const before = srv.hits.length;
      await inject();
      await sleep(200);
      const st = await pageState();
      const newHits = srv.hits.slice(before);
      check('/login page with markers: inert',
        !st.tkShell && !st.edge && !st.sort && !st.panel && st.xftStyles === 0
          && st.idbOpens.length === 0 && st.net.length === 0 && newHits.length === 0
          && st.warns.length === 0 && st.errs.length === 0,
        JSON.stringify({ tkShell: st.tkShell, edge: st.edge, xftStyles: st.xftStyles, idb: st.idbOpens, net: st.net, hits: newHits, warns: st.warns, errs: st.errs }));
    }

    const fails = results.filter((r) => !r.ok).length;
    console.log(fails ? '\n' + fails + ' FAIL' : '\nALL PASS');
    process.exitCode = fails ? 1 : 0;
  } finally {
    try { if (cdp) cdp.close(); } catch (e) {}
    try { chrome.kill('SIGKILL'); } catch (e) {}
    await sleep(100);
    await srv.close().catch(() => {});
    rmSync(TMP, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error('PROBE ERROR:', e && e.stack || e); process.exit(1); });
