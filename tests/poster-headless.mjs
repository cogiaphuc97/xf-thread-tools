// Headless POSTER probe against the LOCAL fixture server (0.25.2).
//
//   node tests/poster-headless.mjs
//
// Hosts that embed a bare <video> tag + an XF unfurl card (card image =
// the poster frame; the video file has no og:image) previously rendered
// posterless tiles — ensureEmbedPoster fetched the video bytes and found
// nothing. Extraction now pairs the card image with its video; the grid
// tile and the viewer use it directly. Requires Chrome (headless) + the
// BUILT bundle. Not part of npm test.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import { startFixtureServer, animGif, tinyPng } from './fixture-server.mjs';

const CHROME = '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-poster-' + process.pid;
const PORT = 9427;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, timeoutMs = 8000, stepMs = 100) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await cond();
    if (v) return v;
    if (Date.now() >= end) return null;
    await sleep(stepMs);
  }
}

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
  const init = { method: o.method || 'GET', signal: ctl.signal, headers: hs, credentials: 'omit' };
  if (ref) init.referrer = ref; else init.referrerPolicy = 'no-referrer';
  fetch(o.url, init)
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

// Local test server (separate origin from the fixture page) covering the
// SPEC-05 network/thumbnail/failpolicy paths: status errors, timeouts,
// imgpage rejection, callback-throw fanout, referer-walled gif, stall block
// pixel. Self-contained; fixture-server stays read-only.
function startNetTestServer() {
  const png1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const pngOk = tinyPng();
  const gif = animGif();
  const hits = { ok: 0, gif403: 0, gif200: 0, gifNoRef: 0, gifWithRef: 0, block: 0, wallRef: 0, wallNoRef: 0, wallCached: 0, slow: 0, sign: 0, poster: 0, imgApi403: 0, imgPage403: 0, imgApi500: 0, imgPage500: 0, imgErrHtml: 0, imgGood: 0, imgTitleOk: 0 };
  const sockets = new Set();
  let port = 0;
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', '*');
    if (req.method === 'OPTIONS') { res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS'); res.statusCode = 204; res.end(); return; }
    const html = (s, status = 200) => { res.statusCode = status; res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(s); };
    if (u.pathname === '/gifwall.gif') {
      if (req.headers.referer) { hits.gif403++; hits.gifWithRef++; res.statusCode = 403; res.setHeader('content-type', 'text/plain'); res.end('referer wall'); return; }
      hits.gif200++; hits.gifNoRef++;
      res.setHeader('content-type', 'image/gif'); res.end(gif); return;
    }
    if (u.pathname === '/block.png') { hits.block++; res.setHeader('content-type', 'image/png'); res.end(png1); return; }
    if (u.pathname === '/wallblock.png') {
      if (req.headers.referer) { hits.wallRef++; res.statusCode = 403; res.end('referer wall'); return; }
      hits.wallNoRef++; if (u.searchParams.get('xftref')) hits.wallCached++;
      res.setHeader('content-type', 'image/png'); res.end(pngOk); return;
    }
    if (u.pathname === '/ok') {
      hits.ok++;
      const d = parseInt(u.searchParams.get('d') || '0', 10) || 0;
      setTimeout(() => { res.setHeader('content-type', 'text/plain'); res.end('ok'); }, d);
      return;
    }
    if (u.pathname === '/postjson') { res.setHeader('content-type', 'application/json'); res.end('{"ok":true,"method":"' + req.method + '"}'); return; }
    if (u.pathname === '/err403') { html('<html><head><title>403 Forbidden</title></head><body>no</body></html>', 403); return; }
    if (u.pathname === '/err500') { html('<html><head><title>500 Internal Server Error</title></head><body>no</body></html>', 500); return; }
    if (u.pathname === '/slow') { hits.slow++; return; }
    if (u.pathname === '/api/sign') {
      hits.sign++;
      setTimeout(() => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ success: true, url: 'http://127.0.0.1:' + port + '/media/fanout.mp4?exp=9999999999' })); }, 180);
      return;
    }
    if (u.pathname === '/posterpage') {
      hits.poster++;
      setTimeout(() => html('<html><head><meta property="og:image" content="http://127.0.0.1:' + port + '/media/poster.png"></head><body>emb</body></html>'), 150);
      return;
    }
    if (u.pathname === '/api/images/abc403') { hits.imgApi403++; html('{"error":"forbidden"}', 403); return; }
    if (u.pathname === '/img/abc403') { hits.imgPage403++; html('<html><head><title>403 Forbidden</title></head><body>no</body></html>', 403); return; }
    if (u.pathname === '/api/images/abc500') { hits.imgApi500++; html('err', 500); return; }
    if (u.pathname === '/img/abc500') { hits.imgPage500++; html('err', 500); return; }
    if (u.pathname === '/api/images/htmlerr') { hits.imgErrHtml++; html('err', 500); return; }
    if (u.pathname === '/img/htmlerr') {
      hits.imgErrHtml++;
      html('<html><head><title>500 Internal Server Error</title></head><body><img src="http://127.0.0.1:' + port + '/media/fake.jpg"></body></html>');
      return;
    }
    if (u.pathname === '/api/images/goodpage') {
      hits.imgGood++;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ image: { original_url: 'http://127.0.0.1:' + port + '/media/good.png' } }));
      return;
    }
    if (u.pathname === '/img/title-ok') {
      hits.imgTitleOk++;
      html('<html><head><title>Error handling tips - Example</title></head>' +
        '<body><img src="http://127.0.0.1:' + port + '/media/fake.jpg"></body></html>');
      return;
    }
    if (u.pathname.startsWith('/media/')) { res.setHeader('content-type', 'image/png'); res.end(pngOk); return; }
    res.statusCode = 404; res.end('nope');
  });
  srv.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => {
    port = srv.address().port;
    resolve({ server: srv, port, hits, base: 'http://127.0.0.1:' + port, closeAll: () => { for (const s of sockets) { try { s.destroy(); } catch (e) {} } try { srv.close(); } catch (e) {} } });
  }));
}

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

async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP + '/profile', { recursive: true });
  const net = await startNetTestServer();
  // post 2 carries the zpic SHAPE (generic hosts, .example TLD): an unfurl
  // card (bbCodeBlockUnfurl-image) directly followed by a bare <video> with
  // a cross-host webm source. Poster bytes come from the fixture /img/.
  const ZPIC = `
  <div class="bbCodeBlock bbCodeBlock--unfurl js-unfurl fauxBlockLink" data-url="https://zpic.example/view/ABC123#" data-host="zpic.example">
    <div class="contentRow"><div class="contentRow-figure">
      <img src="/img/501.png" loading="lazy" class="bbCodeBlockUnfurl-image" data-onerror="hide-parent">
    </div><div class="contentRow-main"><h3><a href="https://zpic.example/view/ABC123#">clip</a></h3></div></div>
  </div>
  <video class="videotag" controls=""><source src="https://cdn.example/s11/clip1.webm" type="video/webm"></video>`;
  const GIF_URL = net.base + '/gifwall.gif';
  // post 1 carries a cross-host no-referer-only gif: its thumb fetch must
  // ladder to no-referer and hover playback reuses the cached bytes
  const GIF_HTML = `<a href="${GIF_URL}" class="js-lbImage"><img src="${GIF_URL}" class="bbImage" data-url="${GIF_URL}" alt=""></a>`;
  const fx = await startFixtureServer({
    pages: 1, perPage: 3,
    imgUrl: (n) => '/img/' + n + '.png',
    richPosts: (n) => (n === 2 ? ZPIC : n === 1 ? GIF_HTML : null)
  });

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

    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 0, delayMs: 120, rowCap: 500, chunkSize: 50 })); true`);
    const inject = STUB + '\n' + readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8');
    writeFileSync(TMP + '/inject.js', inject);
    const inj = await cdp.send('Runtime.evaluate', { expression: inject });
    if (inj.exceptionDetails) console.log('INJECT EXCEPTION:', JSON.stringify((inj.exceptionDetails.exception || {}).description || '').slice(0, 600));
    await sleep(1500);

    // reset hit counters AFTER the native page-<img> loads (the unfurl img
    // sits in the live DOM) and BEFORE the panel opens — the only remaining
    // /img/501.png hit must be the thumb-cache GM fetch
    await fetch(`http://127.0.0.1:${fx.port}/__reset`);

    // open the panel and land on the All tab
    await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`);
    await sleep(700);

    // the webm is a Videos item; the unfurl image is NOT an image item
    const cells = await ev(cdp, `[...document.querySelectorAll('.xft-cell')].map((c) => c.dataset.xftUrl)`);
    check('webm collected as a video cell', cells.some((u) => /clip1\.webm$/.test(u)), JSON.stringify(cells));
    check('unfurl image NOT collected as media', !cells.some((u) => /501\.png$/.test(u)), JSON.stringify(cells));

    // the video tile shows the paired poster (thumb-cache img reaches .xft-ok)
    let tile = null;
    for (let i = 0; i < 60; i++) {
      tile = await ev(cdp, `(() => { const c = [...document.querySelectorAll('.xft-cell')].find((x) => /clip1\\.webm$/.test(x.dataset.xftUrl || '')); if (!c) return null; const im = c.querySelector('.xft-vtile img'); return im ? { ok: im.classList.contains('xft-ok'), src: im.getAttribute('src') || '', w: im.naturalWidth } : null; })()`);
      if (tile && tile.ok) break;
      await sleep(300);
    }
    check('video tile poster loads (unfurl image, via thumb cache)', !!tile && tile.ok && tile.w > 1 && /^blob:|^https?:/.test(tile.src), JSON.stringify(tile));

    // fixture poster bytes were fetched exactly once (thumb-cache one-fetch)
    const posterHits = (await fx.stats())['/img/501.png'] || 0;
    check('poster fetched once through the thumb cache', posterHits === 1, 'hits=' + posterHits);

    // ---- no-referer CDN gif: thumb ladder -> no-referer bytes; hover plays
    // original from the gif memory cache without another request ----
    let gifCell = null;
    for (let i = 0; i < 80; i++) {
      gifCell = await ev(cdp, `(() => { const c = [...document.querySelectorAll('.xft-cell')].find((x) => x.dataset.xftUrl === ${JSON.stringify(GIF_URL)}); if (!c) return null; const im = c.querySelector('img'); return im ? { src: im.getAttribute('src') || '', ok: im.classList.contains('xft-ok') } : null; })()`);
      if (gifCell && /^blob:/.test(gifCell.src)) break;
      await sleep(250);
    }
    check('gif cell renders still via no-referer ladder (403 then 200 no-referer)',
      !!gifCell && /^blob:/.test(gifCell.src) && net.hits.gif403 >= 1 && net.hits.gif200 === 1,
      JSON.stringify({ gifCell, hits: net.hits }));
    const gifStill = gifCell ? gifCell.src : '';
    await ev(cdp, `(() => { const c = [...document.querySelectorAll('.xft-cell')].find((x) => x.dataset.xftUrl === ${JSON.stringify(GIF_URL)}); const im = c && c.querySelector('img'); if (im) { im.dispatchEvent(new Event('pointerenter')); } return true; })()`);
    await sleep(250);
    const gifPlay = await ev(cdp, `(() => { const c = [...document.querySelectorAll('.xft-cell')].find((x) => x.dataset.xftUrl === ${JSON.stringify(GIF_URL)}); const im = c && c.querySelector('img'); return im ? { src: im.getAttribute('src') || '' } : null; })()`);
    check('gif hover plays original bytes from memory cache (no refetch)',
      !!gifPlay && /^blob:/.test(gifPlay.src) && gifPlay.src !== gifStill && net.hits.gif200 === 1,
      JSON.stringify({ still: gifStill, play: gifPlay, hits: net.hits }));

    // ---- shared network contract via __XFT_NET_FOR_TESTS ----
    const hookOk = await ev(cdp, `!!(window.__XFT_NET_FOR_TESTS && window.__XFT_NET_FOR_TESTS.gmGetText && window.__XFT_NET_FOR_TESTS.resolveImagePage)`);
    check('net test hook present', hookOk === true, 'hook=' + hookOk);

    const B = net.base;
    const statusRes = await ev(cdp, `new Promise((res) => {
      const N = window.__XFT_NET_FOR_TESTS, out = {};
      let left = 5;
      const fin = () => { if (--left === 0) res(out); };
      N.gmGetText(${JSON.stringify(B + '/ok')}, (t, s) => { out.ok = { t, s }; fin(); }, (s, e) => { out.ok = { err: s, e }; fin(); });
      N.gmGetText(${JSON.stringify(B + '/err403')}, (t, s) => { out.e403 = 'ok'; fin(); }, (s) => { out.e403 = s; fin(); });
      N.gmGetText(${JSON.stringify(B + '/err500')}, (t, s) => { out.e500 = 'ok'; fin(); }, (s) => { out.e500 = s; fin(); });
      N.gmPostJson(${JSON.stringify(B + '/postjson')}, { a: 1 }, (t, s) => { out.post = { t, s }; fin(); }, (s) => { out.post = { err: s }; fin(); });
      N.gmPostJson(${JSON.stringify(B + '/err500')}, { a: 1 }, (t, s) => { out.postErr = 'ok'; fin(); }, (s) => { out.postErr = s; fin(); });
    })`);
    check('gmGetText/gmPostJson status-aware (2xx ok, 403/500 error callback)',
      statusRes.ok && statusRes.ok.t === 'ok' && statusRes.ok.s === 200 && statusRes.e403 === 403 && statusRes.e500 === 500 && statusRes.post && statusRes.post.s === 200 && /"ok":true/.test(statusRes.post.t) && statusRes.postErr === 500,
      JSON.stringify(statusRes));

    const headRes = await ev(cdp, `new Promise((res) => {
      const N = window.__XFT_NET_FOR_TESTS, out = {};
      let left = 2;
      const fin = () => { if (--left === 0) res(out); };
      N.gmHeaderedJsonGet(${JSON.stringify(B + '/ok')}, {}, (t, s) => { out.ok = { t, s }; fin(); }, (s) => { out.ok = { err: s }; fin(); });
      N.gmHeaderedJsonGet(${JSON.stringify(B + '/err403')}, {}, (t, s) => { out.e403 = 'ok'; fin(); }, (s) => { out.e403 = s; fin(); });
    })`);
    check('gmHeaderedJsonGet status-aware', headRes.ok && headRes.ok.t === 'ok' && headRes.ok.s === 200 && headRes.e403 === 403, JSON.stringify(headRes));

    const imgErrRes = await ev(cdp, `new Promise((res) => {
      const N = window.__XFT_NET_FOR_TESTS, out = {};
      let left = 2;
      const fin = () => { if (--left === 0) res(out); };
      N.imgPageGet(${JSON.stringify(B + '/err403')}, () => { out.a = 'ok'; fin(); }, () => { out.a = 'err'; fin(); });
      N.imgPageGet(${JSON.stringify(B + '/err500')}, () => { out.b = 'ok'; fin(); }, () => { out.b = 'err'; fin(); });
    })`);
    check('imgPageGet rejects HTTP 403/500 (error callback)', imgErrRes.a === 'err' && imgErrRes.b === 'err', JSON.stringify(imgErrRes));

    const throwRes = await ev(cdp, `new Promise((res) => {
      const N = window.__XFT_NET_FOR_TESTS;
      let second = '';
      // first job's callback throws: its slot must still release and the next job must run
      N.imgPageGet(${JSON.stringify(B + '/ok?d=120')}, () => { throw new Error('boom'); }, () => {});
      N.imgPageGet(${JSON.stringify(B + '/ok?d=10')}, (t) => { second = t; }, () => { second = 'err'; });
      setTimeout(() => res({ second, st: N.state() }), 1000);
    })`);
    check('imgPageNet callback throw releases slot (next job completes, no leaks)',
      throwRes.second === 'ok' && throwRes.st.imgActive === 0 && throwRes.st.imgQueue === 0,
      JSON.stringify(throwRes));

    const imgCacheRes = await ev(cdp, `new Promise(async (res) => {
      const N = window.__XFT_NET_FOR_TESTS, out = {};
      const call = (u, force) => new Promise((r) => N.resolveImagePage(u, 'embedded', (hit) => r(hit), force));
      out.p403 = await call(${JSON.stringify(B + '/img/abc403')}, true);
      out.c403 = N.imgPageHas(${JSON.stringify(B + '/img/abc403')});
      out.p500 = await call(${JSON.stringify(B + '/img/abc500')}, true);
      out.c500 = N.imgPageHas(${JSON.stringify(B + '/img/abc500')});
      out.pHtml = await call(${JSON.stringify(B + '/img/htmlerr')}, true);
      out.cHtml = N.imgPageHas(${JSON.stringify(B + '/img/htmlerr')});
      out.good = await call(${JSON.stringify(B + '/img/goodpage')}, true);
      out.cGood = N.imgPageHas(${JSON.stringify(B + '/img/goodpage')});
      out.titleOk = await call(${JSON.stringify(B + '/img/title-ok')}, true);
      out.cTitleOk = N.imgPageHas(${JSON.stringify(B + '/img/title-ok')});
      res(out);
    })`);
    check('resolveImagePage rejects 403/500/HTML-error bodies, caches only success',
      imgCacheRes.p403 === '' && imgCacheRes.c403 === false && imgCacheRes.p500 === '' && imgCacheRes.c500 === false
      && imgCacheRes.pHtml === '' && imgCacheRes.cHtml === false
      && imgCacheRes.good === B + '/media/good.png' && imgCacheRes.cGood === true,
      JSON.stringify(imgCacheRes));
    check('resolveImagePage accepts benign keyword title ("Error handling tips") as a landing page',
      imgCacheRes.titleOk === B + '/media/fake.jpg' && imgCacheRes.cTitleOk === true && net.hits.imgTitleOk === 1,
      JSON.stringify({ titleOk: imgCacheRes.titleOk, cTitleOk: imgCacheRes.cTitleOk, hits: net.hits.imgTitleOk }));

    const embedFan = await ev(cdp, `new Promise((res) => {
      const N = window.__XFT_NET_FOR_TESTS, url = ${JSON.stringify(B + '/embed/fanout1')};
      N.resolveEmbedStream(url, () => { throw new Error('boom'); });
      N.resolveEmbedStream(url, (src) => res({ src, st: N.state() }));
    })`);
    check('resolveEmbedStream callback throw does not block fanout or leak inflight',
      !!embedFan.src && /fanout\.mp4/.test(embedFan.src) && embedFan.st.streamInflight === 0 && net.hits.sign === 1,
      JSON.stringify({ embedFan, sign: net.hits.sign }));

    const postFan = await ev(cdp, `new Promise((res) => {
      const N = window.__XFT_NET_FOR_TESTS, url = ${JSON.stringify(B + '/posterpage')};
      N.fetchEmbedPoster(url, () => { throw new Error('boom'); });
      N.fetchEmbedPoster(url, (p) => res({ p, st: N.state() }));
    })`);
    check('embedPosterInflight callback throw does not block fanout or leak inflight',
      !!postFan.p && /poster\.png$/.test(postFan.p) && postFan.st.posterInflight === 0 && net.hits.poster === 1,
      JSON.stringify({ postFan, poster: net.hits.poster }));

    // ---- clear-all generation: a put that settles after thumbClearAll must
    // not repopulate metadata/bytes ----
    const genRes = await ev(cdp, `new Promise((res) => {
      const N = window.__XFT_NET_FOR_TESTS;
      N.thumbDbPut('genrace-key', new Blob(['abc']), 3);
      N.thumbClearAll(false);
      setTimeout(() => res(N.state()), 350);
    })`);
    check('thumbClearAll generation token drops stale put metadata/bytes',
      genRes.thumbIdbMeta === 0 && genRes.thumbIdbTotal === 0,
      JSON.stringify(genRes));

    // ---- stall probe: same referer ladder as loader; ≤1px block pixel is failure ----
    const blockUrl = B + '/block.png';
    const wallUrl = B + '/wallblock.png';
    await ev(cdp, `(() => {
      const N = window.__XFT_NET_FOR_TESTS;
      const e1 = document.createElement('img'); e1.src = 'about:blank';
      N.enterStall(e1, ${JSON.stringify(blockUrl)});
      const e2 = document.createElement('img'); e2.src = 'about:blank';
      N.enterStall(e2, ${JSON.stringify(wallUrl)});
      return true;
    })()`);
    let stallRes = null;
    await waitFor(async () => {
      stallRes = await ev(cdp, `(() => { const N = window.__XFT_NET_FOR_TESTS; return { block: N.stallHas(${JSON.stringify(blockUrl)}), wall: N.stallHas(${JSON.stringify(wallUrl)}) }; })()`);
      return stallRes.block === true && stallRes.wall === false
        && net.hits.block >= 2 && net.hits.wallRef >= 1 && net.hits.wallNoRef >= 1 && net.hits.wallCached >= 1;
    }, 12000, 100);
    check('stall probe treats 1px block pixel as failure (stays stalled)',
      stallRes.block === true && net.hits.block >= 2,
      JSON.stringify({ stallRes, block: net.hits.block }));
    check('stall probe retries no-referer with cache-bust and recovers real media',
      stallRes.wall === false && net.hits.wallRef >= 1 && net.hits.wallNoRef >= 1 && net.hits.wallCached >= 1,
      JSON.stringify({ stallRes, wallRef: net.hits.wallRef, wallNoRef: net.hits.wallNoRef, wallCached: net.hits.wallCached }));

    // ---- timeouts: headered GET + fetch fallback settle with error callback ----
    const t0 = Date.now();
    const timeoutRes = await ev(cdp, `new Promise((res) => {
      const N = window.__XFT_NET_FOR_TESTS, out = {};
      let left = 2;
      const fin = () => { if (--left === 0) res(out); };
      N.gmHeaderedJsonGet(${JSON.stringify(B + '/slow')}, {}, () => { out.head = 'ok'; fin(); }, (s, e) => { out.head = { s, e }; fin(); });
      const saved = window.GM_xmlhttpRequest;
      window.GM_xmlhttpRequest = undefined;
      N.gmGetText(${JSON.stringify(B + '/slow')}, () => { out.fetch = 'ok'; fin(); }, (s, e) => { out.fetch = { s, e }; fin(); });
      window.GM_xmlhttpRequest = saved;
    })`);
    check('headered GET and fetch fallback timeouts settle via error callback',
      timeoutRes.head && timeoutRes.head.s === 0 && timeoutRes.head.e === 'timeout'
      && timeoutRes.fetch && timeoutRes.fetch.s === 0 && timeoutRes.fetch.e === 'timeout'
      && Date.now() - t0 >= 9500,
      JSON.stringify({ timeoutRes, ms: Date.now() - t0 }));

    // fetch fallback status gate (GM removed)
    const fetchStatus = await ev(cdp, `new Promise((res) => {
      const N = window.__XFT_NET_FOR_TESTS;
      const saved = window.GM_xmlhttpRequest;
      window.GM_xmlhttpRequest = undefined;
      N.gmGetText(${JSON.stringify(B + '/err403')}, () => res({ ok: true }), (s) => res({ s }));
      window.GM_xmlhttpRequest = saved;
    })`);
    check('fetch fallback rejects 403', fetchStatus && fetchStatus.s === 403, JSON.stringify(fetchStatus));

    const fails = results.filter((r) => !r.ok).length;
    console.log(fails ? '\n' + fails + ' FAIL' : '\nALL PASS');
    process.exitCode = fails ? 1 : 0;
  } finally {
    try { chrome.kill('SIGKILL'); } catch (e) {}
    rmSync(TMP, { recursive: true, force: true });
    net.closeAll();
    await fx.close();
  }
}

main().catch((e) => { console.error('PROBE ERROR:', e); process.exit(1); });
