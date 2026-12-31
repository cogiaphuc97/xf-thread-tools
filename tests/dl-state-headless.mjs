// Headless DOWNLOAD STATE probe against the LOCAL fixture server + a local
// media server (no real site). Drives the BUILT bundle through raw CDP with a
// fresh profile; every scenario navigates to its own fixture origin so
// IndexedDB/localStorage start clean.
//
//   node tests/dl-state-headless.mjs
//
// Covers the SPEC-04 download-state scenarios:
//   1. stop mid-arrayBuffer then start a new download -> old resolution
//      cannot pollute the new run's counters/parts/saves; blob read failure
//      is caught and retried cleanly (no uncaught rejection)
//   2. stop mid-run then stale aborted callbacks fire -> pools never go
//      negative and the per-origin/global caps hold
//   3. a click during the single-zip finish phase is ignored; the old build
//      cannot overwrite a second run's dashboard/saves (no second download)
//   4. Album-tab Download with a selection made on All intersects the Album
//      child list only (album folder plan valid, no non-album entries)
//   5. referer-wall 403 retry -> chunked part requests carry noRef and the
//      file completes; a later candidate needing the referer resets policy
//      and succeeds
//   6. after finish and after Stop every job blob is null and part bytes are 0
//   7. an HTML body after the moved-page resolve fails permanently for that
//      candidate (one attempt, no DL_RETRY_MAX retry loop)
//   8. a moved-page resolved stream URL retries a transient failure directly
//      (never re-resolves the original HTML candidate)
// Requires Chrome (headless) + the BUILT bundle. Not part of npm test.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import { startFixtureServer, tinyPng } from './fixture-server.mjs';

const CHROME = process.env.CHROME || '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-dlstate-' + process.pid;
const PORT = 9455;
const BUNDLE = readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  [' + detail + ']' : ''));
}

const STUB = `
window.__xftErrs = [];
addEventListener('error', (e) => { window.__xftErrs.push(String((e && e.message) || e)); });
addEventListener('unhandledrejection', (e) => { const r = e && e.reason; window.__xftErrs.push('rejection: ' + String((r && r.message) || r || e)); });
window.__xftAborts = 0;
window.__xftAbortErrors = 0;
window.GM_getValue = function (k, d) {
  const v = localStorage.getItem('xft_' + k);
  return v === null ? d : JSON.parse(v);
};
window.GM_setValue = function (k, v) { localStorage.setItem('xft_' + k, JSON.stringify(v)); };
window.GM_deleteValue = function (k) { localStorage.removeItem('xft_' + k); };
window.GM_xmlhttpRequest = function (o) {
  let settled = false, aborted = false;
  const ctl = new AbortController();
  const t = o.timeout ? setTimeout(() => {
    if (settled) return;
    settled = true;
    try { ctl.abort(); } catch (e) {}
    if (o.ontimeout) o.ontimeout();
  }, o.timeout) : 0;
  const hs = Object.assign({}, o.headers || {});
  const ref = hs.Referer; delete hs.Referer;
  const init = Object.assign({ method: o.method || 'GET', signal: ctl.signal, headers: hs, credentials: 'omit' },
    ref ? { referrer: ref } : { referrerPolicy: 'no-referrer' });
  fetch(o.url, init)
    .then(async (r) => {
      if (settled) return;
      const res = { status: r.status, responseHeaders: [...r.headers.entries()].map(([k2, v2]) => k2 + ': ' + v2).join('\\r\\n') };
      try {
        if (o.responseType === 'blob') res.response = await r.blob();
        else res.responseText = await r.text();
      } catch (e) {
        if (settled) return;
        settled = true; clearTimeout(t);
        if (o.onerror) o.onerror();
        return;
      }
      if (settled) return;
      settled = true; clearTimeout(t);
      if (o.onload) o.onload(res);
    })
    .catch(() => {
      if (settled || aborted) return;
      settled = true; clearTimeout(t);
      if (o.onerror) o.onerror();
    });
  return {
    abort: () => {
      if (aborted) return;
      aborted = true;
      window.__xftAborts++;
      try { ctl.abort(); } catch (e) {}
      // stale callbacks land AFTER a stop+restart and its new connections
      // are live, so the run-identity guards are actually exercised
      setTimeout(() => {
        if (settled) return;
        settled = true; clearTimeout(t);
        window.__xftAbortErrors++;
        if (o.onerror) o.onerror();
      }, 1600);
    }
  };
};
window.__xftZipInfo = function (ab) {
  const u = new Uint8Array(ab), dv = new DataView(ab);
  let eocd = -1;
  for (let i = u.length - 22; i >= Math.max(0, u.length - 66000); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('no EOCD');
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder(), entries = [];
  for (let k = 0; k < count; k++) {
    if (dv.getUint32(off, true) !== 0x02014b50) throw new Error('bad CD at ' + off);
    const nlen = dv.getUint16(off + 28, true), elen = dv.getUint16(off + 30, true), clen = dv.getUint16(off + 32, true);
    entries.push({ name: dec.decode(u.subarray(off + 46, off + 46 + nlen)), size: dv.getUint32(off + 24, true) });
    off += 46 + nlen + elen + clen;
  }
  return { entries: entries, count: count };
};
window.__xftSaves = [];
const __xftOrigClick = HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click = function () {
  if (!this.download) return __xftOrigClick.call(this);
  const rec = { name: this.download, entries: null, count: 0, err: null };
  window.__xftSaves.push(rec);
  const href = this.href;
  fetch(href).then((r) => r.arrayBuffer()).then((ab) => {
    try { const info = window.__xftZipInfo(ab); rec.entries = info.entries; rec.count = info.count; }
    catch (e) { rec.err = String(e); }
  }).catch((e) => { rec.err = String(e); });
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

async function waitFor(cdp, expression, timeoutMs = 8000, intervalMs = 50) {
  const until = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < until) {
    last = await ev(cdp, expression);
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error('waitFor timeout: ' + expression.slice(0, 120) + ' last=' + JSON.stringify(last));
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

const state = (cdp) => ev(cdp, `window.__XFT_DL_FOR_TESTS.state()`);
const clickDl = (cdp) => ev(cdp, `(document.querySelector('.xft-dlbtn').click(), true)`);
const statsText = (cdp) => ev(cdp, `(document.querySelector('#xft-panel .xft-dlstats') || { textContent: '' }).textContent`);
const errs = (cdp) => ev(cdp, `window.__xftErrs.slice()`);
const saves = (cdp) => ev(cdp, `window.__xftSaves.map((x) => ({ name: x.name, entries: x.entries, count: x.count, err: x.err }))`);

const SETTINGS = { autoFetch: 1, delayMs: 20, rowCap: 900, mediaGroup: 'flat', albumHosts: ['127.0.0.1'] };

// Close a fixture server without hanging on Chrome's keep-alive sockets:
// navigate away first, then bound the wait (the outer cleanup exits anyway).
async function closeFx(fx, cdp) {
  try {
    if (cdp) { await cdp.send('Page.navigate', { url: 'about:blank' }); await sleep(80); }
  } catch (e) { /* keep closing */ }
  await Promise.race([fx.close().catch(() => {}), sleep(400)]);
}

async function openScenario(cdp, url, expectCount) {
  await cdp.send('Page.navigate', { url });
  await sleep(700);
  await waitFor(cdp, `document.readyState === 'complete'`, 5000);
  await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', ${JSON.stringify(JSON.stringify(SETTINGS))}); true`);
  const inject = STUB + '\n' + BUNDLE;
  const inj = await cdp.send('Runtime.evaluate', { expression: inject });
  if (inj.exceptionDetails) console.log('INJECT EXCEPTION:', JSON.stringify((inj.exceptionDetails.exception || {}).description || '').slice(0, 500));
  await sleep(300);
  // pool/part bounds monitor for every scenario
  await ev(cdp, `(() => {
    window.__xftBounds = { violations: [], maxActive: 0, maxConns: 0, maxOriginFiles: 0, maxOriginConns: 0 };
    setInterval(() => {
      const H = window.__XFT_DL_FOR_TESTS; if (!H) return;
      const st = H.state(), b = window.__xftBounds;
      if (st.netActive < 0 || st.netConns < 0 || st.partBytes < 0 || st.partJobs < 0 || st.netQueue < 0) b.violations.push({ why: 'neg', a: st.netActive, c: st.netConns, p: st.partBytes });
      for (const [o, n] of st.originFiles) if (n < 0 || n > 4) b.violations.push({ why: 'originFiles', o: o, n: n });
      for (const [o, n] of st.originConns) if (n < 0 || n > 8) b.violations.push({ why: 'originConns', o: o, n: n });
      if (st.netActive > 6) b.violations.push({ why: 'active', n: st.netActive });
      if (st.netConns > 12) b.violations.push({ why: 'conns', n: st.netConns });
      if (st.netActive > b.maxActive) b.maxActive = st.netActive;
      if (st.netConns > b.maxConns) b.maxConns = st.netConns;
      for (const [, n] of st.originFiles) if (n > b.maxOriginFiles) b.maxOriginFiles = n;
      for (const [, n] of st.originConns) if (n > b.maxOriginConns) b.maxOriginConns = n;
    }, 15);
    const btn = document.getElementById('xft-edge-btn');
    if (btn) btn.click();
    return true;
  })()`);
  await sleep(250);
  if (expectCount) {
    await waitFor(cdp, `parseInt(((document.querySelector('#xft-panel .xft-count') || { textContent: '' }).textContent.match(/(\\d+)/) || [0, '0'])[1], 10) >= ${expectCount}`, 8000, 100);
  }
}

// ---------------------------------------------------------------------------
// local media server (Range, referer walls, HTML moved-page fixtures)
const PNG = tinyPng();
const CORS = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range, retry-after' };
const CHUNK_MIN = 16 * 1048576;
const CHUNK_TOTAL = CHUNK_MIN + 65536;
const CHUNK_BUF = Buffer.alloc(CHUNK_TOTAL, 0x41);

function startMediaServer(handler) {
  const log = [];
  const srv = http.createServer((req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, Object.assign({
        'access-control-allow-methods': 'GET,POST,OPTIONS',
        'access-control-allow-headers': 'range,content-type',
        'access-control-max-age': '600'
      }, CORS));
      res.end();
      return;
    }
    const u = new URL(req.url, 'http://127.0.0.1');
    const rec = { path: u.pathname, range: req.headers.range || '', referer: req.headers.referer || '', accept: req.headers.accept || '', status: 0 };
    log.push(rec);
    handler(req, res, u, rec);
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({
    port: srv.address().port, log,
    close: () => new Promise((r) => {
      try { if (srv.closeAllConnections) srv.closeAllConnections(); } catch (e) {}
      srv.close(() => r());
    })
  })));
}

function sendPng(res, rec) {
  rec.status = 200;
  res.writeHead(200, Object.assign({ 'content-type': 'image/png' }, CORS));
  res.end(PNG);
}

function sendHtml(res, rec, html) {
  rec.status = 200;
  res.writeHead(200, Object.assign({ 'content-type': 'text/html; charset=utf-8' }, CORS));
  res.end(html);
}

async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP + '/profile', { recursive: true });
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

    // ===== 1. stop mid-arrayBuffer -> new run clean; blob read failure caught
    {
      const fx = await startFixtureServer({ pages: 1, perPage: 1, imgUrl: () => '/img/1.png' });
      try {
        await openScenario(cdp, fx.url, 1);
        await ev(cdp, `(() => {
          const orig = Blob.prototype.arrayBuffer;
          window.__xftHold = { armed: false, release: null };
          window.__xftHoldOn = true;
          window.__xftRejectOnce = false;
          window.__xftRejected = 0;
          Blob.prototype.arrayBuffer = function () {
            if (window.__xftRejectOnce) { window.__xftRejectOnce = false; window.__xftRejected++; return Promise.reject(new Error('simulated read failure')); }
            if (window.__xftHoldOn && !window.__xftHold.armed) {
              window.__xftHold.armed = true;
              const self = this;
              return new Promise((resolve, reject) => { window.__xftHold.release = () => orig.call(self).then(resolve, reject); });
            }
            return orig.call(this);
          };
          return true;
        })()`);
        await clickDl(cdp);
        await waitFor(cdp, `window.__xftHold.armed === true`, 8000, 25);
        await clickDl(cdp); // stop while the old arrayBuffer await is pending
        await waitFor(cdp, `!window.__XFT_DL_FOR_TESTS.state().running && window.__XFT_DL_FOR_TESTS.state().phase === 'done'`, 3000, 25);
        const stopped = await state(cdp);
        check('1a stop mid-arrayBuffer clears job/part buffers',
          stopped.jobs.every((j) => !j.hasBlob) && stopped.partBytes === 0 && stopped.partJobs === 0,
          JSON.stringify({ partBytes: stopped.partBytes, partJobs: stopped.partJobs, blobs: stopped.jobs.map((j) => j.hasBlob) }));
        await ev(cdp, `window.__xftHoldOn = false; true`);
        await clickDl(cdp); // fresh run
        await waitFor(cdp, `window.__xftSaves.length === 1 && window.__xftSaves[0].entries && window.__xftSaves[0].entries.length === 1`, 10000, 50);
        await waitFor(cdp, `window.__XFT_DL_FOR_TESTS.state().phase === 'done' && window.__XFT_DL_FOR_TESTS.state().done === 1`, 3000, 25);
        const before = await state(cdp);
        await ev(cdp, `(typeof window.__xftHold.release === 'function' && (window.__xftHold.release(), true))`);
        await sleep(450);
        const after = await state(cdp);
        const sv = await saves(cdp);
        check('1b stale arrayBuffer resolution cannot touch the new run (counters/parts/saves)',
          after.done === 1 && after.bytes === before.bytes && after.partBytes === 0 && after.partJobs === 0
            && after.jobs.every((j) => !j.hasBlob) && sv.length === 1 && sv[0].entries.length === 1,
          JSON.stringify({ before: { done: before.done, bytes: before.bytes }, after: { done: after.done, bytes: after.bytes, partBytes: after.partBytes, partJobs: after.partJobs }, saves: sv.length }));
        check('1c no uncaught error/rejection from the stale resolution', (await errs(cdp)).length === 0, JSON.stringify(await errs(cdp)));
        // arrayBuffer rejection is caught + retried (transient), run completes cleanly
        await ev(cdp, `window.__xftRejectOnce = true; true`);
        await clickDl(cdp);
        await waitFor(cdp, `window.__xftRejected === 1`, 5000, 25);
        await waitFor(cdp, `window.__xftSaves.length === 2 && window.__xftSaves[1].entries && window.__xftSaves[1].entries.length === 1`, 10000, 100);
        await waitFor(cdp, `window.__XFT_DL_FOR_TESTS.state().phase === 'done' && window.__XFT_DL_FOR_TESTS.state().done === 1`, 3000, 25);
        check('1d blob.arrayBuffer rejection caught, retried and saved without unhandled rejection',
          (await errs(cdp)).length === 0, JSON.stringify(await errs(cdp)));
      } finally { await closeFx(fx, cdp); }
    }

    // ===== 2. stop mid-run, stale aborted callbacks during a new run, caps hold
    {
      // grid thumbs (non-Range) answer instantly; download Range probes are slow
      // so the engine's own 4-per-origin slot cap is what limits concurrency
      const media = await startMediaServer((req, res, u, rec) => {
        if (/^\/slow\/\d+\.jpg$/.test(u.pathname)) {
          if (req.headers.range) { setTimeout(() => { rec.status = 200; try { res.writeHead(200, Object.assign({ 'content-type': 'image/png' }, CORS)); res.end(PNG); } catch (e) {} }, 2000); return; }
          sendPng(res, rec); return;
        }
        rec.status = 404; res.writeHead(404, CORS); res.end('nope');
      });
      const fx = await startFixtureServer({
        pages: 1, perPage: 6,
        imgUrl: (n) => 'http://127.0.0.1:' + media.port + '/slow/' + n + '.jpg'
      });
      try {
        await openScenario(cdp, fx.url, 6);
        await clickDl(cdp);
        await waitFor(cdp, `window.__XFT_DL_FOR_TESTS.state().netConns >= 1`, 5000, 20);
        await clickDl(cdp); // Stop
        await waitFor(cdp, `window.__XFT_DL_FOR_TESTS.state().phase === 'done' && !window.__XFT_DL_FOR_TESTS.state().running`, 3000, 20);
        const s0 = await state(cdp);
        check('2a stop resets pools and frees buffers immediately',
          s0.netActive === 0 && s0.netConns === 0 && s0.originFiles.length === 0 && s0.originConns.length === 0
            && s0.partBytes === 0 && s0.jobs.every((j) => !j.hasBlob),
          JSON.stringify({ active: s0.netActive, conns: s0.netConns, of: s0.originFiles, oc: s0.originConns }));
        await clickDl(cdp); // new run: 6 slow files, cap 4 per origin
        await waitFor(cdp, `window.__XFT_DL_FOR_TESTS.state().netActive === 4 && window.__XFT_DL_FOR_TESTS.state().netConns === 4`, 6000, 20);
        await waitFor(cdp, `window.__xftAbortErrors >= 1`, 4000, 20);
        const mid = await state(cdp);
        const oc = Object.fromEntries(mid.originConns);
        const of = Object.fromEntries(mid.originFiles);
        check('2b stale aborted callbacks do not decrement new-run connections/slots',
          mid.netActive === 4 && mid.netConns === 4 && Object.values(of).every((n) => n === 4)
            && Object.values(oc).every((n) => n === 4)
            && (await ev(cdp, `window.__xftAbortErrors`)) >= 1,
          JSON.stringify({ active: mid.netActive, conns: mid.netConns, of: of, oc: oc, abortErrors: await ev(cdp, `window.__xftAbortErrors`) }));
        await waitFor(cdp, `window.__xftSaves.length === 1 && window.__xftSaves[0].entries && window.__xftSaves[0].entries.length === 6`, 20000, 100);
        await waitFor(cdp, `window.__XFT_DL_FOR_TESTS.state().phase === 'done' && window.__XFT_DL_FOR_TESTS.state().done === 6`, 5000, 50);
        const end = await state(cdp);
        const bounds = await ev(cdp, `window.__xftBounds`);
        const sv = await saves(cdp);
        check('2c end state pools zero/clean, per-origin and global caps never violated',
          end.netActive === 0 && end.netConns === 0
            && end.originFiles.every(([, n]) => n === 0) && end.originConns.every(([, n]) => n === 0)
            && bounds.violations.length === 0 && bounds.maxActive <= 4 && bounds.maxConns <= 8
            && bounds.maxOriginFiles <= 4 && bounds.maxOriginConns <= 8
            && sv.length === 1 && sv[0].entries.length === 6 && (await errs(cdp)).length === 0,
          JSON.stringify({ active: end.netActive, conns: end.netConns, bounds: bounds, errs: await errs(cdp) }));
      } finally {
        await closeFx(fx, cdp);
        await Promise.race([media.close().catch(() => {}), sleep(400)]);
      }
    }

    // ===== 3. single-zip finish race: click during zip phase is ignored
    {
      const fx = await startFixtureServer({ pages: 1, perPage: 1, imgUrl: () => '/img/1.png' });
      try {
        await openScenario(cdp, fx.url, 1);
        await ev(cdp, `(() => {
          window.__xftZipRace = { fired: false };
          const bar = document.querySelector('#xft-panel .xft-dlbar');
          const obs = new MutationObserver(() => {
            if (window.__xftZipRace.fired) return;
            if (bar.classList.contains('xft-dlzip')) {
              window.__xftZipRace.fired = true;
              window.__xftZipRace.text = (document.querySelector('#xft-panel .xft-dlstats') || { textContent: '' }).textContent;
              const b = document.querySelector('.xft-dlbtn');
              b.click();
              window.__xftZipRace.stateAfter = window.__XFT_DL_FOR_TESTS.state();
              obs.disconnect();
            }
          });
          obs.observe(bar, { attributes: true, attributeFilter: ['class'] });
          return true;
        })()`);
        await clickDl(cdp);
        await waitFor(cdp, `window.__xftZipRace.fired === true`, 5000, 20);
        await waitFor(cdp, `window.__xftSaves.length >= 1 && window.__xftSaves[0].entries`, 10000, 50);
        await waitFor(cdp, `/Saved 1\\/1 files/.test((document.querySelector('#xft-panel .xft-dlstats') || { textContent: '' }).textContent)`, 5000, 50);
        await sleep(400);
        const race = await ev(cdp, `window.__xftZipRace`);
        const fin = await state(cdp);
        const sv = await saves(cdp);
        check('3a click during zip phase does not start a second run',
          race.fired && race.stateAfter && race.stateAfter.running === false && race.stateAfter.phase === 'zip'
            && race.stateAfter.seq === fin.seq,
          JSON.stringify({ after: race.stateAfter && { running: race.stateAfter.running, phase: race.stateAfter.phase, seq: race.stateAfter.seq }, fin: { seq: fin.seq, phase: fin.phase } }));
        check('3b single-zip finish saves once and dashboard stays the first run',
          fin.phase === 'done' && fin.done === 1 && fin.total === 1 && sv.length === 1
            && sv[0].entries.length === 1 && sv[0].entries[0].name === '001_1.png' && (await errs(cdp)).length === 0,
          JSON.stringify({ fin: { phase: fin.phase, done: fin.done, total: fin.total }, saves: sv.map((s) => s.entries) }));
      } finally { await closeFx(fx, cdp); }
    }

    // ===== 4. Album-tab selection intersects only album children
    {
      const fx = await startFixtureServer({
        pages: 1, perPage: 1,
        imgUrl: () => '/img/50.png',
        richPosts: (n, albumOrigin) => n === 1 ? `<a href="${albumOrigin}/a/ab12">album a</a>` : null
      });
      try {
        await openScenario(cdp, fx.url, 2);
        await waitFor(cdp, `[...document.querySelectorAll('#xft-panel .xft-cell')].some((c) => /\\/f\\/slug901$/.test(c.dataset.xftUrl || ''))`, 10000, 100);
        const sel = await ev(cdp, `(() => {
          const cells = [...document.querySelectorAll('#xft-panel .xft-cell')];
          const a = cells.find((c) => /\\/img\\/50\\.png$/.test(c.dataset.xftUrl || ''));
          const b = cells.find((c) => /\\/f\\/slug901$/.test(c.dataset.xftUrl || ''));
          if (!a || !b) return { ok: false, urls: cells.map((c) => c.dataset.xftUrl) };
          a.querySelector('.xft-selbox').click();
          b.querySelector('.xft-selbox').click();
          return { ok: true };
        })()`);
        await sleep(250);
        const selN = await ev(cdp, `document.querySelectorAll('#xft-panel .xft-cell.xft-sel').length`);
        const selUrls = await ev(cdp, `window.__XFT_DL_FOR_TESTS.selected()`);
        check('4a selected a direct image + an album child on the All tab', sel.ok && selN === 2 && selUrls.length === 2, JSON.stringify({ sel: sel, selN: selN, selUrls: selUrls }));
        await ev(cdp, `([...document.querySelectorAll('#xft-panel .xft-subtab')].find((b) => /^Album/.test(b.textContent)).click(), true)`);
        await sleep(300);
        // setSubTab clears the UI selection on a real sub-tab switch; re-seed the
        // same All-tab URL set on the Album tab to exercise the cross-list case
        await ev(cdp, `(window.__XFT_DL_FOR_TESTS.select(${JSON.stringify(selUrls)}), true)`);
        await sleep(100);
        const label = await ev(cdp, `(document.querySelector('.xft-dlbtn') || { textContent: '' }).textContent`);
        await clickDl(cdp);
        await waitFor(cdp, `window.__xftSaves.length >= 1 && window.__xftSaves[0].entries`, 10000, 50);
        await waitFor(cdp, `window.__XFT_DL_FOR_TESTS.state().phase === 'done'`, 3000, 25);
        const fin = await state(cdp);
        const sv = await saves(cdp);
        const entries = sv[0].entries.map((e) => e.name);
        check('4b Album-tab download contains only album children in a valid folder plan',
          fin.total === 1 && fin.done === 1 && entries.length === 1
            && /^[^/]+\/Pics\/\d+_slug901\.jpg$/.test(entries[0])
            && /\/Pics\//.test(entries[0]) && !entries[0].includes('50.jpg') && !entries[0].includes('001_50'),
          JSON.stringify({ label: label, total: fin.total, entries: entries, saves: sv.length }));
      } finally { await closeFx(fx, cdp); }
    }

    // ===== 5. referer wall + chunk noRef + referer-required candidate reset
    {
      const media = await startMediaServer((req, res, u, rec) => {
        if (u.pathname === '/chunk/wall.jpg') {
          if (!req.headers.range) { sendPng(res, rec); return; }
          if (req.headers.referer) { rec.status = 403; res.writeHead(403, CORS); res.end('referer wall'); return; }
          const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range);
          const s = parseInt(m[1], 10);
          let e = m[2] === '' ? CHUNK_TOTAL - 1 : parseInt(m[2], 10);
          if (e >= CHUNK_TOTAL) e = CHUNK_TOTAL - 1;
          rec.status = 206;
          res.writeHead(206, Object.assign({
            'content-type': 'application/octet-stream',
            'content-range': 'bytes ' + s + '-' + e + '/' + CHUNK_TOTAL,
            'content-length': String(e - s + 1),
            'accept-ranges': 'bytes'
          }, CORS));
          res.end(CHUNK_BUF.subarray(s, e + 1));
          return;
        }
        if (u.pathname === '/ref/c1.jpg' || u.pathname === '/ref/c1.md.jpg') {
          if (!req.headers.range) { sendPng(res, rec); return; }
          if (u.pathname === '/ref/c1.jpg') { rec.status = 403; res.writeHead(403, CORS); res.end('always 403'); return; }
          if (!req.headers.referer) { rec.status = 403; res.writeHead(403, CORS); res.end('need referer'); return; }
          sendPng(res, rec);
          return;
        }
        rec.status = 404; res.writeHead(404, CORS); res.end('nope');
      });
      const fx = await startFixtureServer({
        pages: 1, perPage: 2,
        imgUrl: (n) => 'http://127.0.0.1:' + media.port + (n === 1 ? '/chunk/wall.jpg' : '/ref/c1.md.jpg')
      });
      try {
        await openScenario(cdp, fx.url, 2);
        await clickDl(cdp);
        await waitFor(cdp, `window.__xftSaves.length >= 1 && window.__xftSaves[0].entries && window.__xftSaves[0].entries.length === 2`, 20000, 100);
        await waitFor(cdp, `window.__XFT_DL_FOR_TESTS.state().phase === 'done' && window.__XFT_DL_FOR_TESTS.state().done === 2`, 5000, 50);
        const fin = await state(cdp);
        const sv = await saves(cdp);
        const wallEntry = sv[0].entries.find((e) => /wall\.jpg$/.test(e.name));
        const c1Entry = sv[0].entries.find((e) => /c1\.jpg$/.test(e.name));
        const wallLog = media.log.filter((r) => r.path === '/chunk/wall.jpg' && r.range);
        const c0Log = media.log.filter((r) => r.path === '/ref/c1.jpg' && r.range);
        const c1Log = media.log.filter((r) => r.path === '/ref/c1.md.jpg' && r.range);
        const wallJob = fin.jobs.find((j) => /wall/.test(j.name));
        const c1Job = fin.jobs.find((j) => /c1/.test(j.name));
        check('5a referer-wall 403 -> noRef probe + chunk parts carry noRef and assemble the full file',
          !!wallEntry && wallEntry.size === CHUNK_TOTAL
            && wallLog.length === 3 && !!wallLog[0].referer && wallLog[0].status === 403
            && wallLog.slice(1).every((r) => !r.referer && r.status === 206)
            && !!wallJob && wallJob.xftNoRef === true,
          JSON.stringify({ size: wallEntry && wallEntry.size, want: CHUNK_TOTAL, wallLog: wallLog.map((r) => ({ ref: !!r.referer, st: r.status, range: r.range })), job: wallJob }));
        check('5b referer-required next candidate resets policy and succeeds',
          !!c1Entry && fin.done === 2 && fin.fail === 0
            && c0Log.length === 2 && !!c0Log[0].referer && c0Log[0].status === 403 && !c0Log[1].referer && c0Log[1].status === 403
            && c1Log.length === 1 && !!c1Log[0].referer && c1Log[0].status === 200
            && !!c1Job && c1Job.xftNoRef === false,
          JSON.stringify({ c0: c0Log.map((r) => ({ ref: !!r.referer, st: r.status })), c1: c1Log.map((r) => ({ ref: !!r.referer, st: r.status })), job: c1Job, done: fin.done }));
        check('5c no errors in the referer scenarios', (await errs(cdp)).length === 0, JSON.stringify(await errs(cdp)));
      } finally {
        await closeFx(fx, cdp);
        await Promise.race([media.close().catch(() => {}), sleep(400)]);
      }
    }

    // ===== 6. buffer cleanup after finish and after stop
    {
      const fx = await startFixtureServer({ pages: 1, perPage: 2, imgUrl: (n) => n === 1 ? '/img/1.png' : '/img/2.png?d=1500' });
      try {
        await openScenario(cdp, fx.url, 2);
        await clickDl(cdp);
        await waitFor(cdp, `window.__xftSaves.length >= 1 && window.__xftSaves[0].entries && window.__xftSaves[0].entries.length === 2`, 12000, 80);
        await waitFor(cdp, `window.__XFT_DL_FOR_TESTS.state().phase === 'done' && window.__XFT_DL_FOR_TESTS.state().done === 2`, 3000, 25);
        const fin = await state(cdp);
        check('6a after finish jobs hold no blobs, part bytes zero',
          fin.jobs.every((j) => !j.hasBlob) && fin.partBytes === 0 && fin.partJobs === 0 && fin.sealQ === 0,
          JSON.stringify({ blobs: fin.jobs.map((j) => j.hasBlob), partBytes: fin.partBytes, partJobs: fin.partJobs }));
        await clickDl(cdp);
        await waitFor(cdp, `window.__XFT_DL_FOR_TESTS.state().jobs.some((j) => j.state === 'done' && j.hasBlob)`, 6000, 20);
        await clickDl(cdp); // Stop while the slow second job still runs, first job blob resident
        await waitFor(cdp, `window.__XFT_DL_FOR_TESTS.state().phase === 'done' && !window.__XFT_DL_FOR_TESTS.state().running`, 3000, 20);
        const st = await state(cdp);
        check('6b after Stop resident job/part/queued blobs are cleared',
          st.jobs.every((j) => !j.hasBlob) && st.partBytes === 0 && st.partJobs === 0
            && st.sealQ === 0 && st.queuedBlobs === 0 && (await errs(cdp)).length === 0,
          JSON.stringify({ blobs: st.jobs.map((j) => j.hasBlob), partBytes: st.partBytes, partJobs: st.partJobs, q: st.queuedBlobs, errs: await errs(cdp) }));
      } finally { await closeFx(fx, cdp); }
    }

    // ===== 7. HTML response after moved-page resolve fails permanently
    {
      const pageHtml = (host) => '<!doctype html><html><head><meta property="og:video" content="http://' + host + '/html/again.jpg"></head><body>moved page</body></html>';
      const media = await startMediaServer((req, res, u, rec) => {
        if (u.pathname === '/html/c.jpg') {
          if (req.headers.range) { sendHtml(res, rec, pageHtml(req.headers.host)); return; }
          if (/image\//.test(req.headers.accept || '')) { sendPng(res, rec); return; }
          sendHtml(res, rec, pageHtml(req.headers.host));
          return;
        }
        if (u.pathname === '/html/again.jpg') {
          sendHtml(res, rec, '<!doctype html><html><body>still html</body></html>');
          return;
        }
        rec.status = 404; res.writeHead(404, CORS); res.end('nope');
      });
      const fx = await startFixtureServer({
        pages: 1, perPage: 1,
        imgUrl: () => 'http://127.0.0.1:' + media.port + '/html/c.jpg'
      });
      try {
        await openScenario(cdp, fx.url, 1);
        const t0 = Date.now();
        await clickDl(cdp);
        await waitFor(cdp, `/Saved 0\\/1 files .*1 failed/.test((document.querySelector('#xft-panel .xft-dlstats') || { textContent: '' }).textContent)`, 4000, 25);
        const elapsed = Date.now() - t0;
        const txt = await statsText(cdp);
        await sleep(700);
        const fin = await state(cdp);
        const cRange = media.log.filter((r) => r.path === '/html/c.jpg' && r.range);
        const cPage = media.log.filter((r) => r.path === '/html/c.jpg' && !r.range && !/image\//.test(r.accept) && !r.referer);
        const againRange = media.log.filter((r) => r.path === '/html/again.jpg' && r.range);
        check('7 HTML-again moved-page candidate fails permanently in one attempt (no retry loop)',
          fin.phase === 'done' && fin.fail === 1 && fin.done === 0 && fin.jobs[0].errWhy === 'moved page unresolved'
            && cRange.length === 1 && cPage.length === 1 && againRange.length === 1
            && elapsed < 2500 && /Saved 0\/1 files .*1 failed/.test(txt),
          JSON.stringify({ elapsed: elapsed, errWhy: fin.jobs[0].errWhy, cRange: cRange.length, cPage: cPage.length, again: againRange.length, txt: txt }));
        const retry = await ev(cdp, `(() => { const b = document.querySelector('#xft-panel .xft-dlretry'); return b ? { text: b.textContent.trim(), vis: getComputedStyle(b).display !== 'none' } : null; })()`);
        check('7b failed moved-page job is pinned as retryable failure, no extra requests after 700ms',
          !!retry && retry.vis && /Retry failed \(1\)/.test(retry.text)
            && media.log.filter((r) => r.path === '/html/c.jpg' && r.range).length === 1
            && media.log.filter((r) => r.path === '/html/again.jpg' && r.range).length === 1,
          JSON.stringify({ retry: retry, cRange: media.log.filter((r) => r.path === '/html/c.jpg' && r.range).length }));
      } finally {
        await closeFx(fx, cdp);
        await Promise.race([media.close().catch(() => {}), sleep(400)]);
      }
    }

    // ===== 8. moved-page resolved stream retries transient failure directly
    {
      let streamTries = 0;
      const pageHtml = (host) => '<!doctype html><html><head><meta property="og:video" content="http://' + host + '/stream/ok.jpg"></head><body>moved page</body></html>';
      const media = await startMediaServer((req, res, u, rec) => {
        if (u.pathname === '/html/ok.jpg') {
          if (req.headers.range) { sendHtml(res, rec, pageHtml(req.headers.host)); return; }
          if (/image\//.test(req.headers.accept || '')) { sendPng(res, rec); return; }
          sendHtml(res, rec, pageHtml(req.headers.host));
          return;
        }
        if (u.pathname === '/stream/ok.jpg') {
          if (!req.headers.range) { sendPng(res, rec); return; }
          streamTries++;
          if (streamTries === 1) { rec.status = 500; res.writeHead(500, CORS); res.end('transient'); return; }
          sendPng(res, rec);
          return;
        }
        rec.status = 404; res.writeHead(404, CORS); res.end('nope');
      });
      const fx = await startFixtureServer({
        pages: 1, perPage: 1,
        imgUrl: () => 'http://127.0.0.1:' + media.port + '/html/ok.jpg'
      });
      try {
        await openScenario(cdp, fx.url, 1);
        const t0 = Date.now();
        await clickDl(cdp);
        await waitFor(cdp, `window.__xftSaves.length >= 1 && window.__xftSaves[0].entries && window.__xftSaves[0].entries.length === 1`, 12000, 50);
        await waitFor(cdp, `window.__XFT_DL_FOR_TESTS.state().phase === 'done' && window.__XFT_DL_FOR_TESTS.state().done === 1`, 5000, 50);
        const elapsed = Date.now() - t0;
        const fin = await state(cdp);
        const sv = await saves(cdp);
        const pageRange = media.log.filter((r) => r.path === '/html/ok.jpg' && r.range);
        const streamLog = media.log.filter((r) => r.path === '/stream/ok.jpg' && r.range);
        const job = fin.jobs.find((j) => /ok/.test(j.name)) || {};
        check('8 moved-page resolved stream URL retries transient failure without re-resolving HTML',
          fin.done === 1 && fin.fail === 0 && job.movedPage === true && job.state === 'done'
            && sv.length === 1 && sv[0].entries.length === 1 && /ok\.jpg$/.test(sv[0].entries[0].name)
            && pageRange.length === 1
            && streamLog.length === 2 && streamLog[0].status === 500 && streamLog[1].status === 200
            && elapsed >= 1800 && elapsed < 9000 && (await errs(cdp)).length === 0,
          JSON.stringify({ elapsed: elapsed, job: job, pageRange: pageRange.length, stream: streamLog.map((r) => ({ st: r.status, range: r.range })), entries: sv[0] && sv[0].entries.map((e) => e.name), errs: await errs(cdp) }));
      } finally {
        await closeFx(fx, cdp);
        await Promise.race([media.close().catch(() => {}), sleep(400)]);
      }
    }

    const len = results.filter((r) => !r.ok).length;
    console.log(len ? '\n' + len + ' FAILURES' : '\nALL PASS');
    process.exitCode = len ? 1 : 0;
  } finally {
    try { chrome.kill('SIGKILL'); } catch (e) {}
    rmSync(TMP, { recursive: true, force: true });
  }
  process.exit(process.exitCode || 0);
}

main().catch((e) => { console.error('PROBE ERROR:', e); process.exit(1); });
