// Headless TikTok download/zip probe (SPEC-T5): fresh Chrome, built bundle,
// local tk-fixture media endpoints + a probe-owned edge server for Range/status
// quirks + a second origin. Covers the 9 SPEC-T5 scenarios:
//   1 mixed video+carousel zip, exact bytes, state, dashboard
//   2 watermark safety (flagged/empty candidates never requested)
//   3 candidate fallback/retry, HTML burn, retry-failed, ttfb timeout, noRef 403
//   4 range chunking (4 exact parts), wrong part length rejected, 200/noCR fallback
//   5 split zip parts + under-cap single zip + entry-limit visible failure
//   6 stop/restart + stale late response guard + retry remaining
//   7 file/connection concurrency caps + polite start gap
//   8 UI component contract, button visibility transitions, close/empty state
//   9 clean console, local-only network
// Requires Chrome (process.env.CHROME || /opt/google/chrome/chrome) + the
// BUILT bundle. Not part of npm test.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { startTkFixture, tkFixtureMediaBytes } from './tk-fixture.mjs';

const CHROME = process.env.CHROME || '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-tkdl-' + process.pid;
const PORT = 9587;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail !== undefined ? '  [' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) + ']' : ''));
}
function sha(buf) {
  return createHash('sha256').update(buf).digest('hex');
}
function fxHash(id, name, size = 4096) {
  return sha(Buffer.from(tkFixtureMediaBytes(id, name, size)));
}
function edgeBytes(pathname, size = 4096) {
  let h = 2166136261;
  const s = String(pathname);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const out = Buffer.alloc(size);
  for (let i = 0; i < size; i++) out[i] = (h + Math.imul(i, 29) + ((i * 13) & 0xff)) & 0xff;
  return out;
}
function edgeHash(pathname, size = 4096) {
  return sha(edgeBytes(pathname, size));
}

const STUB = `
(function () {
  window.__errs = [];
  window.__warns = [];
  window.__netUrls = [];
  window.addEventListener('error', function (e) { if (e && e.message) window.__errs.push(String(e.message)); }, true);
  window.addEventListener('unhandledrejection', function (e) { window.__errs.push('rejection: ' + String((e && e.reason && e.reason.message) || (e && e.reason))); });
  var oe = console.error;
  console.error = function () { window.__errs.push(Array.prototype.slice.call(arguments).map(String).join(' ')); oe.apply(console, arguments); };
  var ow = console.warn;
  console.warn = function () { window.__warns.push(Array.prototype.slice.call(arguments).map(String).join(' ')); ow.apply(console, arguments); };
  window.__gm = { active: 0, peak: 0, originActive: {}, originPeak: {}, log: [], aborted: 0, delay: 0 };
  window.__gmOrigins = {};
  var of = window.fetch.bind(window);
  window.fetch = function (u) {
    try { window.__netUrls.push(String((u && u.url) || u)); } catch (e) {}
    return of.apply(window, arguments);
  };
  window.GM_getValue = function (k, d) {
    var v = localStorage.getItem('xft_' + k);
    return v === null ? d : JSON.parse(v);
  };
  window.GM_setValue = function (k, v) { localStorage.setItem('xft_' + k, JSON.stringify(v)); };
  window.GM_deleteValue = function (k) { localStorage.removeItem('xft_' + k); };
  window.GM_setClipboard = function (t) { window.__clip = t; };
  window.GM_xmlhttpRequest = function (o) {
    var url = String(o.url);
    var origin = '*';
    try { origin = new URL(url, location.href).origin; } catch (e) {}
    window.__gmOrigins[origin] = true;
    var g = window.__gm;
    var hs0 = o.headers || {};
    var range = hs0.Range || '';
    var hasRef = Object.prototype.hasOwnProperty.call(hs0, 'Referer');
    var ref = hasRef ? String(hs0.Referer) : '';
    var rec = { url: url, origin: origin, range: range, hasRef: hasRef, referer: ref, t: Date.now(), status: 0 };
    g.log.push(rec);
    g.active++;
    if (g.active > g.peak) g.peak = g.active;
    g.originActive[origin] = (g.originActive[origin] || 0) + 1;
    if (g.originActive[origin] > (g.originPeak[origin] || 0)) g.originPeak[origin] = g.originActive[origin];
    var isNoAbort = url.indexOf('/noabort/') >= 0;
    var done = false;
    var ctl = new AbortController();
    var release = function () {
      g.active = Math.max(0, g.active - 1);
      g.originActive[origin] = Math.max(0, (g.originActive[origin] || 0) - 1);
    };
    var finish = function (fn) {
      if (done) return;
      done = true;
      var wait = g.delay | 0;
      var run = function () { release(); fn(); };
      if (wait > 0) setTimeout(run, wait); else run();
    };
    var timeoutId = o.timeout ? setTimeout(function () {
      if (done) return;
      done = true;
      try { ctl.abort(); } catch (e) {}
      release();
      if (o.ontimeout) o.ontimeout();
    }, o.timeout) : 0;
    var hs = Object.assign({}, hs0);
    var fetchRef = hs.Referer;
    delete hs.Referer;
    var init = Object.assign({ method: o.method || 'GET', signal: ctl.signal, headers: hs, credentials: 'omit' },
      fetchRef ? { referrer: fetchRef } : { referrerPolicy: 'no-referrer' });
    of(url, init).then(async function (r) {
      rec.status = r.status;
      var responseHeaders = Array.from(r.headers.entries()).map(function (e) { return e[0] + ': ' + e[1]; }).join('\\r\\n');
      var response = null;
      var responseText = '';
      try {
        if (o.responseType === 'blob') response = await r.blob(); else responseText = await r.text();
      } catch (e) {
        if (o.onerror) o.onerror();
        return;
      }
      clearTimeout(timeoutId);
      if (o.onprogress && response) {
        try { o.onprogress({ loaded: response.size || 0, total: response.size || 0 }); } catch (e) {}
      }
      if (isNoAbort) {
        setTimeout(function () {
          release();
          if (o.onload) o.onload({ status: r.status, responseHeaders: responseHeaders, response: response, responseText: responseText });
        }, 350);
        return;
      }
      finish(function () {
        if (o.onload) o.onload({ status: r.status, responseHeaders: responseHeaders, response: response, responseText: responseText });
      });
    }).catch(function () {
      clearTimeout(timeoutId);
      if (isNoAbort) return;
      finish(function () { if (o.onerror) o.onerror(); });
    });
    return {
      abort: function () {
        if (isNoAbort) { g.aborted++; return; }
        if (done) return;
        done = true;
        clearTimeout(timeoutId);
        try { ctl.abort(); } catch (e) {}
        release();
        g.aborted++;
      }
    };
  };
})();
`;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'Range, Referer',
  'access-control-expose-headers': 'content-range, content-length, content-type, retry-after, accept-ranges'
};

async function startEdge() {
  const log = [];
  const counts = new Map();
  const sockets = new Set();
  const parseRange = (h, total) => {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(h || '').trim());
    if (!m || (m[1] === '' && m[2] === '')) return null;
    let start;
    let end;
    if (m[1] === '') {
      const suffix = Number(m[2]);
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = Number(m[1]);
      end = m[2] === '' ? total - 1 : Number(m[2]);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) return null;
    end = Math.min(end, total - 1);
    return { start, end };
  };
  const send = (req, res, rec, status, body, type, extra, opts) => {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body || ''));
    const headers = Object.assign({ 'content-type': type || 'application/octet-stream', 'content-length': buf.length, 'cache-control': 'no-store' }, CORS, extra || {});
    rec.status = status;
    if (req.method === 'HEAD' || (opts && opts.empty)) {
      try { res.writeHead(status, headers); res.end(); } catch (e) {}
      return;
    }
    try { res.writeHead(status, headers); res.end(buf); } catch (e) {}
  };
  const sendBytes = (req, res, rec, pathname, size, rangeHeader, extraType) => {
    const bytes = edgeBytes(pathname, size);
    const type = extraType || (/\.mp4$/i.test(pathname) ? 'video/mp4' : 'application/octet-stream');
    const rg = parseRange(rangeHeader, size);
    if (rg) {
      const chunk = bytes.subarray(rg.start, rg.end + 1);
      send(req, res, rec, 206, chunk, type, {
        'content-range': 'bytes ' + rg.start + '-' + rg.end + '/' + size,
        'accept-ranges': 'bytes'
      });
      return;
    }
    send(req, res, rec, 200, bytes, type, { 'accept-ranges': 'bytes' });
  };
  const server = http.createServer((req, res) => {
    res.on('error', () => {});
    if (req.method === 'OPTIONS') {
      try { res.writeHead(204, CORS); res.end(); } catch (e) {}
      return;
    }
    let pathname = '/';
    try { pathname = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname); } catch (e) {}
    const range = String(req.headers.range || '');
    const rec = { path: pathname, method: req.method, range: range, referer: String(req.headers.referer || ''), status: 0 };
    log.push(rec);
    if (pathname.indexOf('/perm404/') === 0) {
      send(req, res, rec, 404, 'not found', 'text/plain; charset=utf-8');
      return;
    }
    if (pathname.indexOf('/flaky/') === 0) {
      const n = (counts.get(pathname) || 0) + 1;
      counts.set(pathname, n);
      if (n === 1) { send(req, res, rec, 404, 'not found', 'text/plain; charset=utf-8'); return; }
      const bytes = edgeBytes(pathname, 4096);
      send(req, res, rec, 200, bytes, 'video/mp4', { 'accept-ranges': 'bytes' });
      return;
    }
    if (pathname.indexOf('/refwall/') === 0) {
      if (req.headers.referer) { send(req, res, rec, 403, 'referer wall', 'text/plain; charset=utf-8'); return; }
      const bytes = edgeBytes(pathname, 4096);
      send(req, res, rec, 200, bytes, 'video/mp4', { 'accept-ranges': 'bytes' });
      return;
    }
    if (pathname.indexOf('/badpart/') === 0) {
      const total = 16384;
      const bytes = edgeBytes(pathname, total);
      if (!range) { send(req, res, rec, 200, bytes, 'video/mp4', { 'accept-ranges': 'bytes' }); return; }
      const rg = parseRange(range, total);
      if (!rg) { send(req, res, rec, 416, 'bad range', 'text/plain; charset=utf-8', { 'content-range': 'bytes */' + total }); return; }
      let chunk = bytes.subarray(rg.start, rg.end + 1);
      if (rg.start > 0 && chunk.length > 1) chunk = chunk.subarray(0, chunk.length - 1);
      send(req, res, rec, 206, chunk, 'video/mp4', {
        'content-range': 'bytes ' + rg.start + '-' + rg.end + '/' + total,
        'accept-ranges': 'bytes'
      });
      return;
    }
    if (pathname.indexOf('/rangeignore/') === 0) {
      const bytes = edgeBytes(pathname, 8192);
      send(req, res, rec, 200, bytes, 'video/mp4', { 'accept-ranges': 'bytes' });
      return;
    }
    if (pathname.indexOf('/norangehdr/') === 0) {
      const total = 16384;
      const bytes = edgeBytes(pathname, total);
      if (range) {
        const rg = parseRange(range, total) || { start: 0, end: total - 1 };
        const chunk = bytes.subarray(rg.start, rg.end + 1);
        send(req, res, rec, 206, chunk, 'video/mp4', {});
        return;
      }
      send(req, res, rec, 200, bytes, 'video/mp4', { 'accept-ranges': 'bytes' });
      return;
    }
    if (pathname.indexOf('/noabort/') === 0) {
      const bytes = edgeBytes(pathname, 4096);
      setTimeout(() => {
        try { send(req, res, rec, 200, bytes, 'video/mp4', { 'accept-ranges': 'bytes' }); } catch (e) {}
      }, 500);
      return;
    }
    if (pathname.indexOf('/bomhtml/') === 0) {
      const body = Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from('<!doctype html><html><body>challenge</body></html>')
      ]);
      send(req, res, rec, 200, body, 'application/octet-stream', { 'accept-ranges': 'bytes' });
      return;
    }
    if (pathname.indexOf('/big17/') === 0) {
      sendBytes(req, res, rec, pathname, 17 * 4096, range, 'video/mp4');
      return;
    }
    if (pathname.indexOf('/big40/') === 0) {
      sendBytes(req, res, rec, pathname, 40 * 4096, range, 'video/mp4');
      return;
    }
    if (pathname.indexOf('/chunk/') === 0) {
      sendBytes(req, res, rec, pathname, 16384, range, 'video/mp4');
      return;
    }
    if (pathname.indexOf('/file/') === 0) {
      sendBytes(req, res, rec, pathname, 4096, range, 'application/octet-stream');
      return;
    }
    send(req, res, rec, 404, 'not found', 'text/plain; charset=utf-8');
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  const port = await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
  const origin = 'http://127.0.0.1:' + port;
  return {
    origin: origin,
    log: log,
    reset: () => { log.length = 0; counts.clear(); },
    count: (prefix) => log.filter((r) => r.path.indexOf(prefix) === 0).length,
    close: () => new Promise((resolve) => {
      for (const s of sockets) { try { s.destroy(); } catch (e) {} }
      sockets.clear();
      try { server.close(() => resolve()); } catch (e) { resolve(); }
    })
  };
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.addEventListener('open', () => resolve({
      send(method, params) {
        return new Promise((res, rej) => {
          const mid = ++id;
          pending.set(mid, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result)));
          ws.send(JSON.stringify({ id: mid, method, params }));
        });
      }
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
  if (r.exceptionDetails) {
    throw new Error('page eval failed: ' + JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text).slice(0, 600));
  }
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

async function waitUntil(fn, timeoutMs = 20000, interval = 70) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    try { last = await fn(); } catch (e) { last = null; }
    if (last) return last;
    await sleep(interval);
  }
  return last;
}

const SETUP_PAGE = `(() => {
  window.__gmReset = function () {
    window.__gm.log = [];
    window.__gm.peak = 0;
    window.__gm.originPeak = {};
    window.__gm.originActive = {};
    window.__gm.aborted = 0;
    window.__gm.delay = 0;
  };
  window.__saves = [];
  window.__zipInfo = async function (ab) {
    const u = new Uint8Array(ab);
    const dv = new DataView(ab);
    let eocd = -1;
    for (let i = u.length - 22; i >= Math.max(0, u.length - 66000); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('no EOCD');
    const count = dv.getUint16(eocd + 10, true);
    let off = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    const entries = [];
    for (let i = 0; i < count; i++) {
      if (dv.getUint32(off, true) !== 0x02014b50) throw new Error('bad CD at ' + off);
      const nlen = dv.getUint16(off + 28, true);
      const elen = dv.getUint16(off + 30, true);
      const clen = dv.getUint16(off + 32, true);
      const lho = dv.getUint32(off + 42, true);
      const usize = dv.getUint32(off + 24, true);
      const name = dec.decode(u.subarray(off + 46, off + 46 + nlen));
      if (dv.getUint32(lho, true) !== 0x04034b50) throw new Error('bad local header ' + name);
      const lnlen = dv.getUint16(lho + 26, true);
      const lelen = dv.getUint16(lho + 28, true);
      const data = u.slice(lho + 30 + lnlen + lelen, lho + 30 + lnlen + lelen + usize);
      if (data.length !== usize) throw new Error('short data ' + name);
      const dig = await crypto.subtle.digest('SHA-256', data);
      const hex = Array.from(new Uint8Array(dig)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
      entries.push({ name: name, size: usize, sha: hex });
      off += 46 + nlen + elen + clen;
    }
    return { count: count, entries: entries };
  };
  const origClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.download) { return origClick.call(this); }
    const rec = { name: this.download, ready: false };
    window.__saves.push(rec);
    const href = this.href;
    fetch(href).then(function (r) { return r.arrayBuffer(); }).then(async function (ab) {
      try { rec.info = await window.__zipInfo(ab); } catch (e) { rec.err = String(e); }
      rec.ready = true;
    }).catch(function (e) { rec.err = String(e); rec.ready = true; });
  };
  const host = document.createElement('div');
  host.id = 'xft-tk-dl-probe';
  window.__tkdlHost = host;
  document.body.appendChild(host);
  const H = window.__XFT_TK_DL_FOR_TESTS;
  if (!H) return { hook: false };
  const ok1 = H.init(host);
  const ok2 = H.init(host);
  return { hook: true, ok1: ok1, ok2: ok2, bars: host.querySelectorAll('.xft-dlbar').length };
})()`;

const UI_SNAP = `(() => {
  const host = window.__tkdlHost || document.getElementById('xft-tk-dl');
  if (!host) return null;
  const q = (s) => host.querySelector(s);
  const vis = (el) => !!el && getComputedStyle(el).display !== 'none';
  const btn = (label) => {
    const list = Array.from(host.querySelectorAll('button'));
    return list.find((b) => (b.textContent || '').trim() === label) || null;
  };
  const bar = q('.xft-dlbar');
  const stat = q('.xft-dlstats');
  const empty = q('.xft-empty');
  return {
    bar: bar ? { vis: vis(bar), cls: bar.className, text: bar.textContent } : null,
    name: q('.xft-dlname') ? q('.xft-dlname').textContent : '',
    pct: q('.xft-dlpct') ? q('.xft-dlpct').textContent : '',
    stats: stat ? stat.textContent : '',
    stop: vis(btn('Stop')),
    close: vis(btn('Close')),
    retryFailed: vis(btn('Retry failed')),
    retryRemaining: vis(btn('Retry remaining')),
    rows: Array.from(host.querySelectorAll('.xft-dlrow')).map((r) => ({ cls: r.className, text: r.textContent })),
    rowCount: host.querySelectorAll('.xft-dlrow').length,
    barCount: host.querySelectorAll('.xft-dlbar').length,
    emptyVis: vis(empty),
    buttons: Array.from(host.querySelectorAll('button')).map((b) => ({ label: (b.textContent || '').trim(), vis: vis(b), tag: b.tagName, cls: b.className })),
    inlineBad: Array.from(host.querySelectorAll('.xft-dlbar, .xft-dlbar *'))
      .filter((el) => { const s = el.getAttribute('style'); return s && s.trim() && !el.classList.contains('xft-progress-fill'); })
      .map((el) => el.className)
  };
})()`;

async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP + '/profile', { recursive: true });
  const fx = await startTkFixture({ handle: 'demo_user', mediaSize: 4096, ssrCount: 0 });
  const edge = await startEdge();
  const pageOrigin = fx.origin;
  const state = () => ev(cdp, 'window.__XFT_TK_DL_FOR_TESTS.state()');
  const uiSnap = () => ev(cdp, UI_SNAP);
  const saves = () => ev(cdp, 'window.__saves.map((r) => ({ name: r.name, ready: r.ready, err: r.err || null, info: r.info || null }))');
  const gmSnap = () => ev(cdp, `({
    active: window.__gm.active,
    peak: window.__gm.peak,
    originPeak: Object.assign({}, window.__gm.originPeak),
    originActive: Object.assign({}, window.__gm.originActive),
    aborted: window.__gm.aborted,
    log: window.__gm.log.map((r) => ({ url: r.url, origin: r.origin, range: r.range, hasRef: r.hasRef, referer: r.referer, t: r.t, status: r.status }))
  })`);
  const setCfg = (obj) => ev(cdp, 'window.__XFT_TK_DL_FOR_TESTS.config(' + JSON.stringify(obj) + ')');
  const resetCfg = () => setCfg({ partCap: null, chunkMin: null, chunkParts: null, retryMax: null, ttfb: null, stall: null, read: null, watchdog: null, gap: null, maxEntry: null });
  const resetFx = async () => {
    fx.setMode({ mediaModes: null, mediaMode: 'ok', mediaSize: 4096 });
    await fx.reset();
  };
  const resetAll = async () => {
    await resetFx();
    edge.reset();
    await ev(cdp, 'window.__gmReset()');
    await resetCfg();
  };
  const startRun = (jobs, opts) => {
    const o = opts || {};
    let optsStr = '{ zipName: ' + JSON.stringify(o.zipName || '');
    if (o.onUpdate) optsStr += ', onUpdate: function () { window.__updates = (window.__updates || 0) + 1; }';
    optsStr += ' }';
    return ev(cdp, 'window.__saves = []; window.__XFT_TK_DL_FOR_TESTS.start(' + JSON.stringify(jobs) + ', ' + optsStr + ')');
  };
  const waitDone = (ms) => waitUntil(async () => {
    const s = await state();
    return s && (s.phase === 'done' || s.phase === 'stopped') && !s.running && !s.zipBusy ? s : null;
  }, ms || 30000);
  const waitDoneTrack = async (ms) => {
    let maxOver = 0;
    let last = null;
    const end = Date.now() + (ms || 30000);
    while (Date.now() < end) {
      const s = await state();
      last = s;
      if (s) {
        for (const j of (s.jobs || [])) {
          if (j.total > 0 && j.loaded > j.total) maxOver = Math.max(maxOver, j.loaded - j.total);
        }
        if ((s.phase === 'done' || s.phase === 'stopped') && !s.running && !s.zipBusy) return { s: s, maxOver: maxOver };
      }
      await sleep(15);
    }
    return { s: last, maxOver: maxOver };
  };
  const waitSaves = async (n, ms) => {
    const end = Date.now() + (ms || 12000);
    let cur = [];
    while (Date.now() < end) {
      cur = await saves();
      if (cur.length >= n && cur.slice(0, n).every((r) => r.ready)) return cur;
      await sleep(80);
    }
    return cur;
  };
  const clickBtn = (label) => ev(cdp, `(() => {
    const host = window.__tkdlHost || document.getElementById('xft-tk-dl');
    const b = Array.from(host.querySelectorAll('button')).find((x) => (x.textContent || '').trim() === ${JSON.stringify(label)});
    if (!b) return 'missing';
    if (b.hidden || getComputedStyle(b).display === 'none') return 'hidden';
    b.click();
    return 'clicked';
  })()`);
  const job = (key, kind, postId, index, name, entry, cands, extra) => Object.assign({
    key: key,
    kind: kind,
    postId: postId,
    index: index,
    name: name,
    entry: entry,
    candidates: cands
  }, extra || {});
  const fxCand = (id, name, source) => ({ url: fx.origin + '/media/' + id + '/' + name, source: source || 'bitrateInfo' });
  const edgeCand = (path, source) => ({ url: edge.origin + path, source: source || 'bitrateInfo' });
  const entriesMap = (info) => {
    const m = {};
    for (const e of (info && info.entries) || []) m[e.name] = e.sha;
    return m;
  };

  let cdp = null;
  let chrome = null;
  try {
    chrome = spawn(CHROME, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-features=Translate', '--window-size=1400,900',
      `--user-data-dir=${TMP}/profile`, '--remote-debugging-port=' + PORT,
      'about:blank'
    ], { stdio: 'ignore' });
    process.on('exit', () => { try { chrome.kill('SIGKILL'); } catch (e) {} });
    cdp = await connect(await pageWs());
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: fx.origin + '/@' + fx.handle });
    await sleep(1200);
    const inject = STUB + '\n' + readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8');
    const inj = await cdp.send('Runtime.evaluate', { expression: inject });
    if (inj.exceptionDetails) console.log('INJECT EXCEPTION:', JSON.stringify((inj.exceptionDetails.exception || {}).description || '').slice(0, 600));
    await sleep(600);
    const setup = await ev(cdp, SETUP_PAGE);
    check('S8: localhost hook present + tkDlInit idempotent (one bar)', setup && setup.hook && setup.ok1 === true && setup.ok2 === true && setup.bars === 1, JSON.stringify(setup));

    // ---------------- Scenario 1: mixed download + zip bytes + dashboard ----
    await resetAll();
    const vId = '7000000000000000101';
    const pId = '7000000000000000102';
    const jobs1 = [
      job(vId + ':0', 'video', vId, 0, '01.mp4', 'post_' + vId + '/01.mp4', [fxCand(vId, '1080-h264.mp4', 'bitrateInfo')]),
      job(pId + ':0', 'image', pId, 0, '01.jpg', 'post_' + pId + '/01.jpg', [fxCand(pId, 'img0-orig.jpg', 'image')]),
      job(pId + ':1', 'image', pId, 1, '02.jpg', 'post_' + pId + '/02.jpg', [fxCand(pId, 'img1-orig.jpg', 'image')]),
      job(pId + ':2', 'image', pId, 2, '03.jpg', 'post_' + pId + '/03.jpg', [fxCand(pId, 'img2-orig.jpg', 'image')])
    ];
    await ev(cdp, 'window.__updates = 0; true');
    const started1 = await startRun(jobs1, { zipName: 'tk-basic.zip', onUpdate: true });
    const s1 = await waitDone(20000);
    const sv1 = await waitSaves(1, 10000);
    const m1 = entriesMap(sv1[0] && sv1[0].info);
    const exp1 = {};
    exp1['post_' + vId + '/01.mp4'] = fxHash(vId, '1080-h264.mp4', 4096);
    exp1['post_' + pId + '/01.jpg'] = fxHash(pId, 'img0-orig.jpg', 4096);
    exp1['post_' + pId + '/02.jpg'] = fxHash(pId, 'img1-orig.jpg', 4096);
    exp1['post_' + pId + '/03.jpg'] = fxHash(pId, 'img2-orig.jpg', 4096);
    const okEntries1 = Object.keys(exp1).every((k) => m1[k] === exp1[k]) && Object.keys(m1).length === 4;
    check('S1: mixed video+3 images saved as one tk-basic.zip, exact bytes', started1 === true && s1 && s1.phase === 'done' && s1.done === 4 && s1.fail === 0 && s1.total === 4 && s1.bytes === 16384 && sv1.length === 1 && sv1[0].name === 'tk-basic.zip' && okEntries1,
      JSON.stringify({ started: started1, s1: s1 && { phase: s1.phase, done: s1.done, fail: s1.fail, bytes: s1.bytes }, saves: sv1.map((x) => x.name), entries: sv1[0] && sv1[0].info && sv1[0].info.entries }));
    const up1 = await ev(cdp, 'window.__updates | 0');
    const u1 = await uiSnap();
    check('S1: state counters + onUpdate callback + dashboard done summary', up1 > 0 && u1 && u1.bar && u1.bar.vis && u1.barCount === 1 && u1.name.indexOf('tk-basic.zip') >= 0 && u1.pct === '100%' && u1.stats.indexOf('Saved 4/4 files') >= 0 && u1.stop === false && u1.close === true && u1.retryFailed === false && u1.retryRemaining === false && u1.inlineBad.length === 0,
      JSON.stringify({ updates: up1, ui: u1 && { bar: u1.bar && u1.bar.cls, name: u1.name, pct: u1.pct, stats: u1.stats, stop: u1.stop, close: u1.close, retryFailed: u1.retryFailed, retryRemaining: u1.retryRemaining, inlineBad: u1.inlineBad } }));
    const clkClose = await clickBtn('Close');
    await sleep(120);
    const u1c = await uiSnap();
    check('S8: Close hides dashboard only when idle', clkClose === 'clicked' && u1c && u1c.bar && u1c.bar.vis === false, JSON.stringify({ clkClose, vis: u1c && u1c.bar && u1c.bar.vis }));

    // ---------------- Scenario 2: watermark safety --------------------------
    await resetAll();
    const wmId = '7000000000000000201';
    const wmOnlyId = '7000000000000000202';
    const wmFlagId = '7000000000000000203';
    const jobs2 = [
      job(wmId + ':0', 'video', wmId, 0, '01.mp4', 'post_' + wmId + '/01.mp4', [
        fxCand(wmId, '1080-h264.mp4', 'bitrateInfo'),
        { url: fx.origin + '/media/' + wmId + '/watermark.mp4', source: 'downloadAddr', watermarked: true }
      ]),
      job(wmOnlyId + ':0', 'video', wmOnlyId, 0, '01.mp4', 'post_' + wmOnlyId + '/01.mp4', [], { error: 'no clean source' }),
      job(wmFlagId + ':0', 'video', wmFlagId, 0, '01.mp4', 'post_' + wmFlagId + '/01.mp4', [
        { url: fx.origin + '/media/' + wmFlagId + '/watermark.mp4', source: 'downloadAddr', watermarked: true }
      ])
    ];
    await startRun(jobs2, { zipName: 'tk-wm.zip' });
    const s2 = await waitDone(15000);
    const sv2 = await waitSaves(1, 8000);
    const st2 = await fx.stats();
    const gm2 = await gmSnap();
    const wmHits2 = st2.media.filter((m) => /watermark/.test(m.name)).length;
    const wmGm2 = gm2.log.filter((r) => /watermark/.test(r.url)).length;
    const m2 = entriesMap(sv2[0] && sv2[0].info);
    const fail2 = (s2.jobs || []).filter((j) => j.state === 'fail' && j.errWhy === 'no clean source').length;
    check('S2: watermarked URLs never requested; only clean source downloads', s2 && s2.total === 3 && s2.done === 1 && s2.fail === 2 && fail2 === 2 && st2.media.length === 1 && st2.media[0].name === '1080-h264.mp4' && wmHits2 === 0 && wmGm2 === 0 && m2['post_' + wmId + '/01.mp4'] === fxHash(wmId, '1080-h264.mp4', 4096) && Object.keys(m2).length === 1,
      JSON.stringify({ s2: s2 && { total: s2.total, done: s2.done, fail: s2.fail, jobs: s2.jobs }, media: st2.media.map((m) => m.name), wmHits2, wmGm2, entries: Object.keys(m2) }));
    check('S2: empty/flagged jobs fail immediately with no clean source', fail2 === 2, JSON.stringify(s2 && s2.jobs));

    // ---------------- Scenario 3: candidate fallback / retry / HTML ---------
    // 3a: 500 transient retried <=2, then fallback candidate succeeds
    await resetAll();
    const rId = '7000000000000000301';
    fx.setMode({ mediaModes: {
      ['/media/' + rId + '/1080-h264.mp4']: '500',
      ['/media/' + rId + '/540-h264.mp4']: 'ok'
    } });
    const jobs3a = [
      job(rId + ':0', 'video', rId, 0, '01.mp4', 'post_' + rId + '/01.mp4', [
        fxCand(rId, '1080-h264.mp4'), fxCand(rId, '540-h264.mp4')
      ])
    ];
    const t3a = Date.now();
    await startRun(jobs3a, { zipName: 'tk-fb1.zip' });
    const s3a = await waitDone(25000);
    const sv3a = await waitSaves(1, 8000);
    const st3a = await fx.stats();
    const rec1080 = st3a.media.filter((m) => m.name === '1080-h264.mp4');
    const rec540 = st3a.media.filter((m) => m.name === '540-h264.mp4');
    const m3a = entriesMap(sv3a[0] && sv3a[0].info);
    check('S3a: 500 retried exactly 3 attempts then fallback candidate 200', s3a && s3a.done === 1 && s3a.fail === 0 && rec1080.length === 3 && rec1080.every((m) => m.status === 500) && rec540.length === 1 && rec540[0].status === 206 && m3a['post_' + rId + '/01.mp4'] === fxHash(rId, '540-h264.mp4', 4096),
      JSON.stringify({ elapsed: Date.now() - t3a, s3a: s3a && { done: s3a.done, fail: s3a.fail }, rec1080: rec1080.map((m) => m.status), rec540: rec540.map((m) => m.status), entries: Object.keys(m3a) }));

    // 3b: HTML 200 burns the candidate once, next candidate succeeds
    await fx.reset();
    fx.setMode({ mediaModes: {
      ['/media/' + rId + '/1080-h264.mp4']: 'html',
      ['/media/' + rId + '/540-h264.mp4']: 'ok'
    } });
    await startRun(jobs3a, { zipName: 'tk-fb2.zip' });
    const s3b = await waitDone(12000);
    const sv3b = await waitSaves(1, 8000);
    const st3b = await fx.stats();
    const h1080 = st3b.media.filter((m) => m.name === '1080-h264.mp4');
    const h540 = st3b.media.filter((m) => m.name === '540-h264.mp4');
    const m3b = entriesMap(sv3b[0] && sv3b[0].info);
    check('S3b: HTML 200 burns candidate (1 hit) and falls back', s3b && s3b.done === 1 && s3b.fail === 0 && h1080.length === 1 && h540.length === 1 && h540[0].status === 206 && m3b['post_' + rId + '/01.mp4'] === fxHash(rId, '540-h264.mp4', 4096),
      JSON.stringify({ hits1080: h1080.length, hits540: h540.length, done: s3b && s3b.done, entries: Object.keys(m3b) }));

    // 3c: all candidates fail -> visible reason + Retry failed only re-requests failed job
    await resetAll();
    edge.reset();
    const cGoodId = '7000000000000000302';
    const cFailId = '7000000000000000303';
    const jobs3c = [
      job(cGoodId + ':0', 'image', cGoodId, 0, '01.jpg', 'post_' + cGoodId + '/01.jpg', [fxCand(cGoodId, 'good.jpg', 'image')]),
      job(cFailId + ':0', 'video', cFailId, 0, '01.mp4', 'post_' + cFailId + '/01.mp4', [edgeCand('/flaky/x.mp4')])
    ];
    await startRun(jobs3c, { zipName: 'tk-retry.zip' });
    const s3c = await waitDone(12000);
    const sv3c = await waitSaves(1, 8000);
    const u3c = await uiSnap();
    const failRow3c = (u3c.rows || []).find((r) => r.cls.indexOf('xft-dlrow-bad') >= 0);
    const edge3c1 = edge.log.filter((r) => r.path.indexOf('/flaky/') === 0);
    const goodBefore = (await fx.stats()).media.filter((m) => m.name === 'good.jpg').length;
    check('S3c: all candidates fail -> visible reason + Retry failed button',
      s3c && s3c.done === 1 && s3c.fail === 1 && (s3c.jobs || []).find((j) => j.key === cFailId + ':0').errWhy === 'HTTP 404' && edge3c1.length === 1 && u3c && u3c.retryFailed === true && u3c.stats.indexOf('Saved 1/2 files | 1 failed') >= 0 && !!failRow3c && failRow3c.text.indexOf('HTTP 404') >= 0,
      JSON.stringify({ s3c: s3c && { done: s3c.done, fail: s3c.fail, jobs: s3c.jobs }, retry: u3c && u3c.retryFailed, stats: u3c && u3c.stats, rows: u3c && u3c.rows }));
    await ev(cdp, 'window.__saves = []; true');
    const clkRetryFail = await clickBtn('Retry failed');
    const s3c2 = await waitUntil(async () => {
      const s = await state();
      return s && s.total === 1 && s.phase === 'done' && !s.running && !s.zipBusy && s.done === 1 ? s : null;
    }, 12000);
    const sv3c2 = await waitSaves(1, 8000);
    const edge3c2 = edge.log.filter((r) => r.path.indexOf('/flaky/') === 0);
    const goodAfter = (await fx.stats()).media.filter((m) => m.name === 'good.jpg').length;
    const m3c2 = entriesMap(sv3c2[0] && sv3c2[0].info);
    const u3c2 = await uiSnap();
    check('S3c: Retry failed re-requests only failed job and completes',
      clkRetryFail === 'clicked' && s3c2 && s3c2.done === 1 && s3c2.fail === 0 && edge3c2.length === 2 && edge3c2[1].status === 200 && goodAfter === goodBefore && sv3c2.length === 1 && sv3c2[0].name === 'tk-retry.zip' && m3c2['post_' + cFailId + '/01.mp4'] === edgeHash('/flaky/x.mp4', 4096) && Object.keys(m3c2).length === 1 && u3c2 && u3c2.retryFailed === false,
      JSON.stringify({ click: clkRetryFail, s3c2: s3c2 && { total: s3c2.total, done: s3c2.done, fail: s3c2.fail }, edgeHits: edge3c2.map((r) => r.status), goodBefore, goodAfter, saves: sv3c2.map((x) => x.name), entries: Object.keys(m3c2), retry: u3c2 && u3c2.retryFailed }));

    // 3d: TTFB leash configurable -> timeout failure, abort handle fired
    await resetAll();
    const tId = '7000000000000000304';
    fx.setMode({ mediaModes: { ['/media/' + tId + '/stall.mp4']: 'stall' } });
    await setCfg({ ttfb: 400, retryMax: 0 });
    const jobs3d = [job(tId + ':0', 'video', tId, 0, '01.mp4', 'post_' + tId + '/01.mp4', [fxCand(tId, 'stall.mp4')])];
    const t3d = Date.now();
    await startRun(jobs3d, { zipName: 'tk-timeout.zip' });
    const s3d = await waitDone(6000);
    const el3d = Date.now() - t3d;
    const gm3d = await gmSnap();
    check('S3d: TTFB timeout aborts and fails with timeout reason',
      s3d && s3d.done === 0 && s3d.fail === 1 && s3d.jobs[0].errWhy === 'timeout' && el3d < 3500 && gm3d.aborted >= 1 && (await saves()).length === 0,
      JSON.stringify({ elapsed: el3d, jobs: s3d && s3d.jobs, aborted: gm3d.aborted }));
    await setCfg({ ttfb: null, retryMax: null });

    // 3e: 403 referer wall -> one noRef retry succeeds
    await resetAll();
    const jobs3e = [job('ref:0', 'video', 'refpost1', 0, '01.mp4', 'post_refpost1/01.mp4', [edgeCand('/refwall/w.mp4')])];
    await startRun(jobs3e, { zipName: 'tk-ref.zip' });
    const s3e = await waitDone(10000);
    const sv3e = await waitSaves(1, 8000);
    const edge3e = edge.log.filter((r) => r.path.indexOf('/refwall/') === 0);
    const gm3e = (await gmSnap()).log.filter((r) => r.url.indexOf('/refwall/') >= 0);
    const m3e = entriesMap(sv3e[0] && sv3e[0].info);
    check('S3e: 403 referer wall retries once without Referer',
      s3e && s3e.done === 1 && s3e.fail === 0 && edge3e.length === 2 && edge3e[0].status === 403 && edge3e[0].referer !== '' && edge3e[1].status === 200 && edge3e[1].referer === '' && gm3e.length === 2 && gm3e[0].hasRef === true && gm3e[0].referer === pageOrigin + '/' && gm3e[1].hasRef === false && m3e['post_refpost1/01.mp4'] === edgeHash('/refwall/w.mp4', 4096),
      JSON.stringify({ edge: edge3e, gm: gm3e, saves: sv3e.map((x) => x.name) }));

    // ---------------- Scenario 4: range chunking ----------------------------
    await resetAll();
    const bId = '7000000000000000401';
    fx.setMode({ mediaSize: 16384 });
    await fx.reset();
    await setCfg({ chunkMin: 4096, chunkParts: 4 });
    const jobs4a = [job(bId + ':0', 'video', bId, 0, '01.mp4', 'post_' + bId + '/01.mp4', [fxCand(bId, 'big.mp4')])];
    await startRun(jobs4a, { zipName: 'tk-chunk.zip' });
    const s4a = await waitDone(15000);
    const sv4a = await waitSaves(1, 8000);
    const st4a = await fx.stats();
    const rec4a = st4a.media.filter((m) => m.id === bId && m.name === 'big.mp4');
    const ranges4a = rec4a.map((m) => m.range).sort();
    const expRanges = ['bytes=0-4095', 'bytes=4096-8191', 'bytes=8192-12287', 'bytes=12288-16383'].sort();
    const m4a = entriesMap(sv4a[0] && sv4a[0].info);
    check('S4a: page-plan chunking issues 4 exact Range requests and assembles exact bytes',
      s4a && s4a.done === 1 && s4a.fail === 0 && s4a.bytes === 16384 && rec4a.length === 4 && JSON.stringify(ranges4a) === JSON.stringify(expRanges) && rec4a.every((m) => m.status === 206 && m.bytes === 4096) && sv4a.length === 1 && sv4a[0].name === 'tk-chunk.zip' && m4a['post_' + bId + '/01.mp4'] === fxHash(bId, 'big.mp4', 16384),
      JSON.stringify({ s4a: s4a && { done: s4a.done, fail: s4a.fail, bytes: s4a.bytes }, records: rec4a.map((m) => ({ range: m.range, status: m.status, bytes: m.bytes })), saves: sv4a.map((x) => x.name), got: m4a['post_' + bId + '/01.mp4'], want: fxHash(bId, 'big.mp4', 16384), entries: Object.keys(m4a) }));

    // 4b: wrong part length -> fail/retry, never assemble corrupt zip
    await resetAll();
    edge.reset();
    fx.setMode({ mediaSize: 16384 });
    await setCfg({ chunkMin: 4096, chunkParts: 4, retryMax: 0 });
    const jobs4b = [job('bp:0', 'video', 'badpart1', 0, '01.mp4', 'post_badpart1/01.mp4', [edgeCand('/badpart/big.mp4')])];
    await startRun(jobs4b, { zipName: 'tk-badpart.zip' });
    const s4b = await waitDone(10000);
    const saves4b = await saves();
    const edge4b = edge.log.filter((r) => r.path.indexOf('/badpart/') === 0);
    check('S4b: part byte-length mismatch fails/retries and saves no corrupt zip',
      s4b && s4b.done === 0 && s4b.fail === 1 && s4b.jobs[0].state === 'fail' && s4b.jobs[0].errWhy === 'part size mismatch' && s4b.bytes === 0 && saves4b.length === 0 && edge4b.length >= 2,
      JSON.stringify({ s4b: s4b && { done: s4b.done, fail: s4b.fail, jobs: s4b.jobs }, saves: saves4b.map((x) => x.name), edgeHits: edge4b.length }));

    // 4c: 200 ignoring Range + 206 without Content-Range single-stream fallback
    await resetAll();
    edge.reset();
    await setCfg({ chunkMin: 4096, chunkParts: 4, retryMax: 0 });
    const jobs4c = [
      job('ri:0', 'video', 'rangeignore1', 0, '01.mp4', 'post_rangeignore1/01.mp4', [edgeCand('/rangeignore/full.mp4')]),
      job('nh:0', 'video', 'norangehdr1', 0, '01.mp4', 'post_norangehdr1/01.mp4', [edgeCand('/norangehdr/full.mp4')])
    ];
    await startRun(jobs4c, { zipName: 'tk-nocr.zip' });
    const s4c = await waitDone(12000);
    const sv4c = await waitSaves(1, 8000);
    const edge4c = edge.log;
    const riLog = edge4c.filter((r) => r.path.indexOf('/rangeignore/') === 0);
    const nhLog = edge4c.filter((r) => r.path.indexOf('/norangehdr/') === 0);
    const m4c = entriesMap(sv4c[0] && sv4c[0].info);
    check('S4c: 200 ignores Range and 206 missing Content-Range both fall back to single stream',
      s4c && s4c.done === 2 && s4c.fail === 0 && sv4c.length === 1 && sv4c[0].name === 'tk-nocr.zip' && riLog.length === 1 && riLog[0].status === 200 && nhLog.length === 2 && nhLog[0].status === 206 && nhLog[0].range !== '' && nhLog[1].status === 200 && nhLog[1].range === '' && m4c['post_rangeignore1/01.mp4'] === edgeHash('/rangeignore/full.mp4', 8192) && m4c['post_norangehdr1/01.mp4'] === edgeHash('/norangehdr/full.mp4', 16384),
      JSON.stringify({ s4c: s4c && { done: s4c.done, fail: s4c.fail }, ri: riLog.length, nh: nhLog.map((r) => ({ status: r.status, range: r.range })), entries: Object.keys(m4c) }));

    // 4d: probe bytes reused as prefix; scaled 17MB-ish (plan len 1) and 40MB-ish (part0 > chunkMin) cases
    await resetAll();
    const big17Path = '/big17/x.mp4';
    const big40Path = '/big40/x.mp4';
    const big17Size = 17 * 4096;
    const big40Size = 40 * 4096;
    await setCfg({ chunkMin: 65536, chunkParts: 4, retryMax: 0 });
    await ev(cdp, 'window.__gm.delay = 100; true');
    const jobs4d1 = [job('big17:0', 'video', 'big17', 0, '01.mp4', 'post_big17/01.mp4', [edgeCand(big17Path)])];
    await startRun(jobs4d1, { zipName: 'tk-big17.zip' });
    const t4d1 = await waitDoneTrack(20000);
    const sv4d1 = await waitSaves(1, 10000);
    const log4d1 = edge.log.filter((r) => r.path.indexOf('/big17/') === 0);
    const ranges4d1 = log4d1.map((r) => r.range).sort();
    const expRanges4d1 = ['bytes=0-65535', 'bytes=65536-' + (big17Size - 1)].sort();
    const reqBytes4d1 = log4d1.reduce((a, r) => {
      const m = /^bytes=(\d+)-(\d+)$/.exec(r.range || '');
      return a + (m ? (Number(m[2]) - Number(m[1]) + 1) : big17Size);
    }, 0);
    const m4d1 = entriesMap(sv4d1[0] && sv4d1[0].info);
    check('S4d: 17MB-ish scaled total reuses probe prefix (no duplicate full-range request), exact bytes, loaded<=total',
      t4d1.s && t4d1.s.done === 1 && t4d1.s.fail === 0 && t4d1.maxOver === 0
        && log4d1.length === 2 && JSON.stringify(ranges4d1) === JSON.stringify(expRanges4d1)
        && ranges4d1.indexOf('bytes=0-' + (big17Size - 1)) < 0
        && reqBytes4d1 === big17Size
        && m4d1['post_big17/01.mp4'] === edgeHash(big17Path, big17Size)
        && sv4d1.length === 1 && sv4d1[0].name === 'tk-big17.zip',
      JSON.stringify({ s: t4d1.s && { done: t4d1.s.done, fail: t4d1.s.fail, jobs: t4d1.s.jobs }, maxOver: t4d1.maxOver, ranges: ranges4d1, reqBytes: reqBytes4d1, want: big17Size, entries: Object.keys(m4d1) }));

    await resetAll();
    await setCfg({ chunkMin: 65536, chunkParts: 4, retryMax: 0 });
    await ev(cdp, 'window.__gm.delay = 100; true');
    const jobs4d2 = [job('big40:0', 'video', 'big40', 0, '01.mp4', 'post_big40/01.mp4', [edgeCand(big40Path)])];
    await startRun(jobs4d2, { zipName: 'tk-big40.zip' });
    const t4d2 = await waitDoneTrack(25000);
    const sv4d2 = await waitSaves(1, 12000);
    const log4d2 = edge.log.filter((r) => r.path.indexOf('/big40/') === 0);
    const ranges4d2 = log4d2.map((r) => r.range).sort();
    const expRanges4d2 = ['bytes=0-65535', 'bytes=65536-81919', 'bytes=81920-' + (big40Size - 1)].sort();
    const reqBytes4d2 = log4d2.reduce((a, r) => {
      const m = /^bytes=(\d+)-(\d+)$/.exec(r.range || '');
      return a + (m ? (Number(m[2]) - Number(m[1]) + 1) : big40Size);
    }, 0);
    const m4d2 = entriesMap(sv4d2[0] && sv4d2[0].info);
    check('S4d: 40MB-ish scaled total reuses probe as part0 prefix (no duplicate part0 request), exact bytes, loaded<=total',
      t4d2.s && t4d2.s.done === 1 && t4d2.s.fail === 0 && t4d2.maxOver === 0
        && log4d2.length === 3 && JSON.stringify(ranges4d2) === JSON.stringify(expRanges4d2)
        && ranges4d2.indexOf('bytes=0-81919') < 0
        && reqBytes4d2 === big40Size
        && m4d2['post_big40/01.mp4'] === edgeHash(big40Path, big40Size)
        && sv4d2.length === 1 && sv4d2[0].name === 'tk-big40.zip',
      JSON.stringify({ s: t4d2.s && { done: t4d2.s.done, fail: t4d2.s.fail, jobs: t4d2.s.jobs }, maxOver: t4d2.maxOver, ranges: ranges4d2, reqBytes: reqBytes4d2, want: big40Size, entries: Object.keys(m4d2) }));
    await ev(cdp, 'window.__gm.delay = 0; true');

    // ---------------- Scenario 5: zip split / limits ------------------------
    await resetAll();
    const spId = '7000000000000000501';
    fx.setMode({ mediaSize: 4096 });
    await fx.reset();
    await setCfg({ partCap: 6000 });
    const jobs5a = [
      job(spId + ':0', 'image', spId, 0, '01.jpg', 'post_' + spId + '/01.jpg', [fxCand(spId, 's1.jpg', 'image')]),
      job(spId + ':1', 'image', spId, 1, '02.jpg', 'post_' + spId + '/02.jpg', [fxCand(spId, 's2.jpg', 'image')]),
      job(spId + ':2', 'image', spId, 2, '03.jpg', 'post_' + spId + '/03.jpg', [fxCand(spId, 's3.jpg', 'image')])
    ];
    await startRun(jobs5a, { zipName: 'tk-split.zip' });
    const s5a = await waitDone(12000);
    const sv5a = await waitSaves(2, 12000);
    const names5a = sv5a.map((x) => x.name).sort();
    const all5a = {};
    for (const sv of sv5a) {
      const em = entriesMap(sv.info);
      for (const k of Object.keys(em)) all5a[k] = em[k];
    }
    const exp5a = {};
    exp5a['post_' + spId + '/01.jpg'] = fxHash(spId, 's1.jpg', 4096);
    exp5a['post_' + spId + '/02.jpg'] = fxHash(spId, 's2.jpg', 4096);
    exp5a['post_' + spId + '/03.jpg'] = fxHash(spId, 's3.jpg', 4096);
    const ok5a = sv5a.length === 2 && JSON.stringify(names5a) === JSON.stringify(['tk-split.zip.001', 'tk-split.zip.002']) &&
      Object.keys(exp5a).every((k) => all5a[k] === exp5a[k]) && Object.keys(all5a).length === 3 &&
      sv5a.every((sv) => sv.info && sv.info.count === sv.info.entries.length);
    check('S5a: lowered partCap splits into valid .zip.001/.zip.002 with exact entries', s5a && s5a.done === 3 && s5a.fail === 0 && s5a.parts === 2 && ok5a,
      JSON.stringify({ s5a: s5a && { done: s5a.done, parts: s5a.parts }, saves: sv5a.map((x) => ({ name: x.name, count: x.info && x.info.count, entries: x.info && x.info.entries.map((e) => e.name) })) }));

    // 5b: under cap keeps the single .zip name
    await setCfg({ partCap: null });
    await fx.reset();
    const jobs5b = [
      job('u1:0', 'image', spId, 0, '01.jpg', 'post_' + spId + '/01.jpg', [fxCand(spId, 'u1.jpg', 'image')]),
      job('u2:0', 'image', spId, 1, '02.jpg', 'post_' + spId + '/02.jpg', [fxCand(spId, 'u2.jpg', 'image')])
    ];
    await startRun(jobs5b, { zipName: 'tk-single.zip' });
    const s5b = await waitDone(10000);
    const sv5b = await waitSaves(1, 8000);
    check('S5b: under-cap run saves exactly one zip with the plain .zip name',
      s5b && s5b.done === 2 && s5b.parts === 0 && sv5b.length === 1 && sv5b[0].name === 'tk-single.zip' && sv5b[0].info && sv5b[0].info.count === 2,
      JSON.stringify({ saves: sv5b.map((x) => ({ name: x.name, count: x.info && x.info.count })), parts: s5b && s5b.parts }));

    // 5c: entry-limited job fails visibly, no corrupt zip
    await resetAll();
    await setCfg({ maxEntry: 100 });
    const jobs5c = [job('lim:0', 'image', 'limitpost1', 0, '01.jpg', 'post_limitpost1/01.jpg', [fxCand('7000000000000000502', 'lim.jpg', 'image')])];
    await startRun(jobs5c, { zipName: 'tk-limit.zip' });
    const s5c = await waitDone(10000);
    const sv5c = await saves();
    const u5c = await uiSnap();
    const limRow = (u5c.rows || []).find((r) => r.text.indexOf('exceeds zip entry limit') >= 0);
    check('S5c: over-limit entry fails with visible reason and no zip',
      s5c && s5c.done === 0 && s5c.fail === 1 && s5c.jobs[0].errWhy === 'exceeds zip entry limit' && sv5c.length === 0 && u5c && u5c.stats.indexOf('1 failed') >= 0 && !!limRow && u5c.inlineBad.length === 0,
      JSON.stringify({ jobs: s5c && s5c.jobs, saves: sv5c.length, stats: u5c && u5c.stats, rows: u5c && u5c.rows, inlineBad: u5c && u5c.inlineBad }));
    await resetCfg();

    // ---------------- Scenario 6: stop/restart, stale guard, retry remaining
    // 6a: stop mid-download, late old response cannot mutate the new run
    await resetAll();
    edge.reset();
    const jobs6a = [job('slow:0', 'video', 'slowpost1', 0, '01.mp4', 'post_slowpost1/01.mp4', [edgeCand('/noabort/slow.mp4')])];
    await startRun(jobs6a, { zipName: 'tk-stale.zip' });
    const stopSeen6a = await waitUntil(async () => {
      const u = await uiSnap();
      return u && u.stop ? u : null;
    }, 4000, 30);
    const clkStop6a = await clickBtn('Stop');
    await sleep(80);
    const s6a = await state();
    const gm6a = await gmSnap();
    const stopUi6a = await uiSnap();
    check('S6a: Stop aborts active run, frees buffers, exposes Retry remaining',
      stopSeen6a && clkStop6a === 'clicked' && s6a.phase === 'stopped' && s6a.running === false && s6a.jobs[0].state === 'queue' && s6a.retainedBytes === 0 && s6a.held === 0 && gm6a.aborted >= 1 && stopUi6a && stopUi6a.retryRemaining === true && stopUi6a.stop === false && stopUi6a.close === true,
      JSON.stringify({ clkStop6a, s6a: s6a && { phase: s6a.phase, running: s6a.running, jobs: s6a.jobs, retained: s6a.retainedBytes }, aborted: gm6a.aborted, ui: stopUi6a && { retryRemaining: stopUi6a.retryRemaining, stop: stopUi6a.stop, close: stopUi6a.close } }));

    // start a new clean run while the old /noabort response is still in flight
    const newId = '7000000000000000602';
    const jobs6b2 = [job(newId + ':0', 'image', newId, 0, '01.jpg', 'post_' + newId + '/01.jpg', [fxCand(newId, 'after.jpg', 'image')])];
    await startRun(jobs6b2, { zipName: 'tk-after-stop.zip' });
    const s6a2 = await waitDone(10000);
    const sv6a2 = await waitSaves(1, 6000);
    await sleep(1100);
    const s6a3 = await state();
    const sv6a3 = await saves();
    const gm6a3 = await gmSnap();
    const m6a2 = entriesMap(sv6a2[0] && sv6a2[0].info);
    check('S6a: late response from stopped run cannot mutate new run',
      s6a2 && s6a2.done === 1 && s6a2.fail === 0 && s6a3.done === 1 && s6a3.fail === 0 && s6a3.total === 1 && s6a3.bytes === 4096 && sv6a3.length === 1 && sv6a3[0].name === 'tk-after-stop.zip' && m6a2['post_' + newId + '/01.jpg'] === fxHash(newId, 'after.jpg', 4096) && gm6a3.active === 0,
      JSON.stringify({ done: s6a3 && s6a3.done, bytes: s6a3 && s6a3.bytes, saves: sv6a3.map((x) => x.name), active: gm6a3.active }));

    // 6b: Retry remaining finishes only the remaining jobs, row visible while running
    await resetAll();
    const remId = '7000000000000000601';
    fx.setMode({ mediaModes: { ['/media/' + remId + '/stall.mp4']: 'stall' } });
    const jobs6b = [
      job(remId + ':0', 'image', remId, 0, '01.jpg', 'post_' + remId + '/01.jpg', [fxCand(remId, 'fast.jpg', 'image')]),
      job(remId + ':1', 'video', remId, 1, '02.mp4', 'post_' + remId + '/02.mp4', [fxCand(remId, 'stall.mp4')])
    ];
    await startRun(jobs6b, { zipName: 'tk-remain.zip' });
    const mid6b = await waitUntil(async () => {
      const s = await state();
      const u = await uiSnap();
      const stallJob = s && (s.jobs || []).find((j) => j.key === remId + ':1');
      return s && s.done >= 1 && stallJob && stallJob.state === 'run' && u && u.stop ? { s, u } : null;
    }, 8000, 50);
    const rowSeen6b = mid6b && mid6b.u.rowCount >= 1 && mid6b.u.rows.some((r) => r.text.indexOf('02.mp4') >= 0);
    const clkStop6b = await clickBtn('Stop');
    const s6bStop = await waitUntil(async () => {
      const s = await state();
      return s && s.phase === 'stopped' && !s.running ? s : null;
    }, 4000, 40);
    const sv6bStop = await saves();
    const fastHitsBefore = (await fx.stats()).media.filter((m) => m.name === 'fast.jpg').length;
    const u6bStop = await uiSnap();
    fx.setMode({ mediaModes: null });
    await ev(cdp, 'window.__saves = []; true');
    const clkRetryRem = await clickBtn('Retry remaining');
    const s6bRetry = await waitUntil(async () => {
      const s = await state();
      return s && s.total === 1 && s.phase === 'done' && !s.running && !s.zipBusy && s.done === 1 ? s : null;
    }, 12000);
    const sv6bRetry = await waitSaves(1, 8000);
    const fastHitsAfter = (await fx.stats()).media.filter((m) => m.name === 'fast.jpg').length;
    const m6bRetry = entriesMap(sv6bRetry[0] && sv6bRetry[0].info);
    const u6bDone = await uiSnap();
    check('S6b: Stop keeps done job, Retry remaining downloads only the remainder',
      mid6b && rowSeen6b && clkStop6b === 'clicked' && s6bStop && s6bStop.done === 1 && s6bStop.fail === 0 && s6bStop.retainedBytes === 0 && s6bStop.jobs.find((j) => j.key === remId + ':0').state === 'done' && s6bStop.jobs.find((j) => j.key === remId + ':1').state === 'queue' && sv6bStop.length === 0 && u6bStop && u6bStop.retryRemaining === true &&
        clkRetryRem === 'clicked' && s6bRetry && s6bRetry.done === 1 && s6bRetry.fail === 0 && sv6bRetry.length === 1 && sv6bRetry[0].name === 'tk-remain.zip' && m6bRetry['post_' + remId + '/02.mp4'] === fxHash(remId, 'stall.mp4', 4096) && Object.keys(m6bRetry).length === 1 && fastHitsAfter === fastHitsBefore && u6bDone && u6bDone.retryRemaining === false,
      JSON.stringify({ rowSeen: rowSeen6b, stop: clkStop6b, s6bStop: s6bStop && { done: s6bStop.done, jobs: s6bStop.jobs }, retry: clkRetryRem, s6bRetry: s6bRetry && { total: s6bRetry.total, done: s6bRetry.done }, saves: sv6bRetry.map((x) => x.name), entries: Object.keys(m6bRetry), fastHitsBefore, fastHitsAfter }));
    await resetCfg();

    // ---------------- Scenario 7: concurrency caps + polite gap ------------
    // 7a: single origin -> file concurrency capped at 4; starts ~200ms apart
    await resetAll();
    const oneId = '7000000000000000701';
    const jobs7a = [];
    for (let i = 0; i < 12; i++) {
      const nn = String(i + 1).padStart(2, '0');
      jobs7a.push(job(oneId + ':' + i, 'image', oneId, i, nn + '.jpg', 'post_' + oneId + '/' + nn + '.jpg', [fxCand(oneId, 'p' + (i + 1) + '.jpg', 'image')]));
    }
    await ev(cdp, 'window.__gm.delay = 900; true');
    await startRun(jobs7a, { zipName: 'tk-conc1.zip' });
    const s7a = await waitDone(30000);
    const sv7a = await waitSaves(1, 8000);
    const g7a = await gmSnap();
    const times7a = [];
    const seen7a = new Set();
    for (const r of g7a.log) {
      if (r.url.indexOf('/media/' + oneId + '/') < 0 || seen7a.has(r.url)) continue;
      seen7a.add(r.url);
      times7a.push(r.t);
    }
    times7a.sort((a, b) => a - b);
    let minGap7a = 99999;
    for (let i = 1; i < times7a.length; i++) minGap7a = Math.min(minGap7a, times7a[i] - times7a[i - 1]);
    check('S7a: one origin -> <=4 concurrent files and polite start gap',
      s7a && s7a.done === 12 && s7a.fail === 0 && sv7a.length === 1 && sv7a[0].info && sv7a[0].info.count === 12 && g7a.peak === 4 && (g7a.originPeak[fx.origin] || 0) <= 4 && times7a.length === 12 && minGap7a >= 140,
      JSON.stringify({ peak: g7a.peak, originPeak: g7a.originPeak, starts: times7a.length, minGap: minGap7a, saves: sv7a.length }));

    // 7b: two origins -> <=6 global files, <=4 per origin
    await resetAll();
    edge.reset();
    const multiId = '7000000000000000702';
    const jobs7b = [];
    for (let i = 0; i < 6; i++) {
      const na = String(i * 2 + 1).padStart(2, '0');
      const nb = String(i * 2 + 2).padStart(2, '0');
      jobs7b.push(job(multiId + ':a' + i, 'image', multiId, i * 2, na + '.jpg', 'post_' + multiId + '/' + na + '.jpg', [fxCand(multiId, 'ma' + i + '.jpg', 'image')]));
      jobs7b.push(job(multiId + ':b' + i, 'video', multiId, i * 2 + 1, nb + '.mp4', 'post_' + multiId + '/' + nb + '.mp4', [edgeCand('/chunk/mb' + i + '.mp4')]));
    }
    await ev(cdp, 'window.__gm.delay = 2000; true');
    await startRun(jobs7b, { zipName: 'tk-conc2.zip' });
    const s7b = await waitDone(40000);
    const sv7b = await waitSaves(1, 8000);
    const g7b = await gmSnap();
    check('S7b: two origins -> <=6 concurrent files global, <=4 per origin',
      s7b && s7b.done === 12 && s7b.fail === 0 && sv7b.length === 1 && sv7b[0].info && sv7b[0].info.count === 12 && g7b.peak === 6 && (g7b.originPeak[fx.origin] || 0) <= 4 && (g7b.originPeak[edge.origin] || 0) <= 4,
      JSON.stringify({ peak: g7b.peak, originPeak: g7b.originPeak, done: s7b && s7b.done, saves: sv7b.length }));

    // 7c: chunked jobs -> connections <=12 global / <=8 per origin
    await resetAll();
    edge.reset();
    const chId = '7000000000000000703';
    fx.setMode({ mediaSize: 16384 });
    await fx.reset();
    await setCfg({ chunkMin: 4096, chunkParts: 4 });
    const jobs7c = [];
    for (let i = 0; i < 8; i++) {
      const nn = String(i + 1).padStart(2, '0');
      const isFx = i < 4;
      const cand = isFx ? fxCand(chId, 'ch' + i + '.mp4') : edgeCand('/chunk/ch' + i + '.mp4');
      jobs7c.push(job(chId + ':' + i, 'video', chId, i, nn + '.mp4', 'post_' + chId + '/' + nn + '.mp4', [cand]));
    }
    await ev(cdp, 'window.__gm.delay = 500; true');
    await startRun(jobs7c, { zipName: 'tk-conc3.zip' });
    const s7c = await waitDone(45000);
    const sv7c = await waitSaves(1, 8000);
    const g7c = await gmSnap();
    const st7c = await fx.stats();
    const fxChunkHits = st7c.media.filter((m) => m.name.indexOf('ch') === 0).length;
    const edgeChunkHits = edge.log.filter((r) => r.path.indexOf('/chunk/ch') === 0).length;
    const m7c = entriesMap(sv7c[0] && sv7c[0].info);
    let okHashes7c = Object.keys(m7c).length === 8;
    for (let i = 0; i < 8; i++) {
      const nn = String(i + 1).padStart(2, '0');
      const exp = i < 4 ? fxHash(chId, 'ch' + i + '.mp4', 16384) : edgeHash('/chunk/ch' + i + '.mp4', 16384);
      if (m7c['post_' + chId + '/' + nn + '.mp4'] !== exp) okHashes7c = false;
    }
    check('S7c: chunked transfers respect connection caps (<=12 global / <=8 per origin)',
      s7c && s7c.done === 8 && s7c.fail === 0 && sv7c.length === 1 && g7c.peak > 6 && g7c.peak <= 12 && (g7c.originPeak[fx.origin] || 0) <= 8 && (g7c.originPeak[edge.origin] || 0) <= 8 && fxChunkHits === 16 && edgeChunkHits === 16 && okHashes7c,
      JSON.stringify({ peak: g7c.peak, originPeak: g7c.originPeak, fxChunkHits, edgeChunkHits, done: s7c && s7c.done, okHashes: okHashes7c }));
    await resetAll();

    // ---------------- Scenario 8: UI contract + empty state -----------------
    const u8 = await uiSnap();
    const btnLabels8 = (u8.buttons || []).map((b) => b.label).sort();
    const btnTagsOk = (u8.buttons || []).every((b) => b.tag === 'BUTTON');
    check('S8: dashboard has uiButton Stop/Retry/Close and no stray inline styles',
      u8 && u8.barCount === 1 && btnTagsOk && btnLabels8.indexOf('Stop') >= 0 && btnLabels8.indexOf('Close') >= 0 && btnLabels8.indexOf('Retry failed') >= 0 && btnLabels8.indexOf('Retry remaining') >= 0 && (u8.buttons || []).every((b) => b.cls.indexOf('xft-dl') >= 0 || b.cls.indexOf('xft-btn') >= 0) && u8.inlineBad.length === 0,
      JSON.stringify({ buttons: u8 && u8.buttons, inlineBad: u8 && u8.inlineBad }));
    await startRun([], { zipName: 'tk-empty.zip' });
    const s8e = await waitDone(3000);
    const sv8e = await saves();
    const u8e = await uiSnap();
    check('S8: empty run shows empty state, no zip',
      s8e && s8e.phase === 'done' && s8e.total === 0 && sv8e.length === 0 && u8e && u8e.bar && u8e.bar.vis && u8e.stats.indexOf('Nothing to download.') >= 0 && u8e.emptyVis === true && u8e.close === true && u8e.inlineBad.length === 0,
      JSON.stringify({ s8e: s8e && { phase: s8e.phase, total: s8e.total }, saves: sv8e.length, stats: u8e && u8e.stats, emptyVis: u8e && u8e.emptyVis, close: u8e && u8e.close }));

    // ---------------- Scenario 10: BOM sniff, candidate URL safety, zip entry safety, zip error ----
    await resetAll();
    const bomId = '7000000000000000801';
    const jobsBom1 = [
      job('bomfallback:0', 'video', bomId, 0, '01.mp4', 'post_' + bomId + '/01.mp4', [
        edgeCand('/bomhtml/challenge.mp4'), edgeCand('/file/clean.mp4')
      ])
    ];
    await startRun(jobsBom1, { zipName: 'tk-bom1.zip' });
    const sBom1 = await waitDone(12000);
    const svBom1 = await waitSaves(1, 8000);
    const bomLog1 = edge.log.filter((r) => r.path.indexOf('/bomhtml/') === 0);
    const cleanLog1 = edge.log.filter((r) => r.path.indexOf('/file/clean.mp4') === 0);
    const mBom1 = entriesMap(svBom1[0] && svBom1[0].info);
    check('S10: BOM-prefixed HTML as octet-stream is rejected and falls back to the clean candidate',
      sBom1 && sBom1.done === 1 && sBom1.fail === 0 && bomLog1.length === 1 && bomLog1[0].status === 200
        && cleanLog1.length >= 1
        && mBom1['post_' + bomId + '/01.mp4'] === edgeHash('/file/clean.mp4', 4096)
        && Object.keys(mBom1).length === 1,
      JSON.stringify({ s: sBom1 && { done: sBom1.done, fail: sBom1.fail, jobs: sBom1.jobs }, bomHits: bomLog1.length, cleanHits: cleanLog1.length, entries: Object.keys(mBom1) }));

    await resetAll();
    const bomId2 = '7000000000000000802';
    const jobsBom2 = [
      job('bomonly:0', 'video', bomId2, 0, '01.mp4', 'post_' + bomId2 + '/01.mp4', [edgeCand('/bomhtml/challenge.mp4')])
    ];
    await startRun(jobsBom2, { zipName: 'tk-bom2.zip' });
    const sBom2 = await waitDone(12000);
    const svBom2 = await saves();
    const bomLog2 = edge.log.filter((r) => r.path.indexOf('/bomhtml/') === 0);
    check('S10: BOM-prefixed HTML-only job fails visibly as HTML response with no zip',
      sBom2 && sBom2.done === 0 && sBom2.fail === 1 && sBom2.jobs[0].errWhy === 'HTML response'
        && svBom2.length === 0 && bomLog2.length === 1,
      JSON.stringify({ s: sBom2 && { done: sBom2.done, fail: sBom2.fail, jobs: sBom2.jobs }, saves: svBom2.length, bomHits: bomLog2.length }));

    // candidate URL safety + query preservation
    await resetAll();
    const badPort = edge.origin.replace(/^http:\/\//, '').split(':')[1];
    const badHost = '127.0.0.1:' + badPort;
    const jobsBadCand = [
      job('badcand1:0', 'video', 'badcand1', 0, '01.mp4', 'post_badcand1/01.mp4', [
        { url: 'javascript:alert(1)', source: 'bitrateInfo' },
        { url: 'http://user:pass@' + badHost + '/file/x.mp4', source: 'bitrateInfo' },
        { url: 'data:video/mp4;base64,AAAA', source: 'bitrateInfo' },
        { url: '//' + badHost + '/file/x.mp4', source: 'bitrateInfo' }
      ]),
      job('badcand2:0', 'video', 'badcand2', 0, '02.mp4', 'post_badcand2/02.mp4', [
        edgeCand('/file/ok.mp4?token=sig123', 'bitrateInfo')
      ]),
      job('badcand3:0', 'video', 'badcand3', 0, '03.mp4', 'post_badcand3/03.mp4', [
        { url: 'http://u:p@' + badHost + '/file/cred.mp4', source: 'bitrateInfo' },
        edgeCand('/file/clean3.mp4', 'bitrateInfo')
      ])
    ];
    await startRun(jobsBadCand, { zipName: 'tk-candsafe.zip' });
    const sBadCand = await waitDone(15000);
    const svBadCand = await waitSaves(1, 10000);
    const gBadCand = await gmSnap();
    const mBadCand = entriesMap(svBadCand[0] && svBadCand[0].info);
    const allUrlsBad = gBadCand.log.map((r) => r.url).join(' ');
    const badJob1 = sBadCand && sBadCand.jobs.find((j) => j.key === 'badcand1:0');
    check('S10: non-http(s)/credential candidate URLs are rejected before fetch; clean query signatures preserved',
      sBadCand && sBadCand.done === 2 && sBadCand.fail === 1 && badJob1 && badJob1.state === 'fail' && badJob1.errWhy === 'no clean source'
        && !/javascript:|data:|user:pass|u:p@|(?:^|\s)\/\/127\.0\.0\.1/.test(allUrlsBad)
        && /\/file\/ok\.mp4\?token=sig123/.test(allUrlsBad)
        && mBadCand['post_badcand2/02.mp4'] === edgeHash('/file/ok.mp4', 4096)
        && mBadCand['post_badcand3/03.mp4'] === edgeHash('/file/clean3.mp4', 4096)
        && Object.keys(mBadCand).length === 2,
      JSON.stringify({ s: sBadCand && { done: sBadCand.done, fail: sBadCand.fail, jobs: sBadCand.jobs }, urls: gBadCand.log.map((r) => r.url), entries: Object.keys(mBadCand) }));

    // malicious raw entry cannot traverse outside post dir
    await resetAll();
    const malPost = 'malpost1';
    const jobsMalEntry = [
      job('mal1:0', 'video', malPost, 0, '01.mp4', '../../evil1.mp4', [edgeCand('/file/01.mp4')]),
      job('mal2:0', 'video', malPost, 1, '02.mp4', '/abs/evil2.mp4', [edgeCand('/file/01.mp4')]),
      job('mal3:0', 'video', malPost, 2, '03.mp4', 'a\\..\\evil3.mp4', [edgeCand('/file/01.mp4')]),
      job('mal4:0', 'video', malPost, 3, '04.mp4', 'post_ok/./evil4.mp4', [edgeCand('/file/01.mp4')]),
      job('mal5:0', 'video', malPost, 4, '05.mp4', 'post_ok//evil5.mp4', [edgeCand('/file/01.mp4')])
    ];
    await startRun(jobsMalEntry, { zipName: 'tk-malentry.zip' });
    const sMalEntry = await waitDone(15000);
    const svMalEntry = await waitSaves(1, 10000);
    const mMalEntry = entriesMap(svMalEntry[0] && svMalEntry[0].info);
    const malNames = Object.keys(mMalEntry);
    check('S10: malicious zip entry paths are rejected/derived under the sanitized post dir (no traversal saved)',
      sMalEntry && sMalEntry.done === 5 && sMalEntry.fail === 0 && svMalEntry.length === 1 && malNames.length === 5
        && malNames.every((n) => n.indexOf('..') < 0 && n.indexOf('/./') < 0 && n.indexOf('//') < 0 && n.indexOf('\\') < 0 && n.charAt(0) !== '/' && n.indexOf('post_' + malPost + '/') === 0)
        && ['01.mp4', '02.mp4', '03.mp4', '04.mp4', '05.mp4'].every((n) => mMalEntry['post_' + malPost + '/' + n] === edgeHash('/file/01.mp4', 4096)),
      JSON.stringify({ s: sMalEntry && { done: sMalEntry.done, fail: sMalEntry.fail, jobs: sMalEntry.jobs }, names: malNames, entries: mMalEntry }));

    // zip error frees blob refs and arrays
    await resetAll();
    let longEntry = 'post_ziperr';
    while (longEntry.length < 70000) longEntry += '/a';
    longEntry += '/long.mp4';
    const jobsZipErr = [job('ziperr:0', 'image', 'ziperr1', 0, '01.jpg', longEntry, [edgeCand('/file/ziperr.jpg')])];
    await startRun(jobsZipErr, { zipName: 'tk-ziperr.zip' });
    const sZipErr = await waitDone(12000);
    const svZipErr = await saves();
    check('S10: zip build error reports visibly, saves nothing, and frees held blob/array refs',
      sZipErr && sZipErr.phase === 'done' && /^zip failed:/.test(sZipErr.lastErr || '')
        && sZipErr.retainedBytes === 0 && sZipErr.held === 0 && sZipErr.partJobs === 0 && sZipErr.sealQ === 0
        && svZipErr.length === 0,
      JSON.stringify({ s: sZipErr && { phase: sZipErr.phase, lastErr: sZipErr.lastErr, retainedBytes: sZipErr.retainedBytes, held: sZipErr.held, partJobs: sZipErr.partJobs, sealQ: sZipErr.sealQ, done: sZipErr.done, fail: sZipErr.fail }, saves: svZipErr.length }));

    // ---------------- Scenario 9: clean console + local-only network ---------
    const errs9 = await ev(cdp, 'window.__errs.slice()');
    const warns9 = await ev(cdp, 'window.__warns.slice()');
    const origins9 = await ev(cdp, 'Object.keys(window.__gmOrigins)');
    const net9 = await ev(cdp, 'window.__netUrls.slice()');
    const allowedOrigins = [fx.origin, edge.origin];
    const badOrigins = origins9.filter((o) => allowedOrigins.indexOf(o) < 0);
    const badNet = [];
    for (const u of net9) {
      const s = String(u);
      if (s.indexOf('blob:') === 0 || s.indexOf('data:') === 0) continue;
      let o = '';
      try { o = new URL(s, pageOrigin).origin; } catch (e) { o = 'bad'; }
      if (allowedOrigins.indexOf(o) < 0) badNet.push(s);
    }
    check('S9: no console/uncaught errors and no real-network requests',
      errs9.length === 0 && badOrigins.length === 0 && badNet.length === 0,
      JSON.stringify({ errs: errs9.slice(0, 5), warns: warns9.slice(0, 5), badOrigins, badNet: badNet.slice(0, 5) }));

    const fails = results.filter((r) => !r.ok).length;
    console.log(fails ? '\n' + fails + ' FAILURES' : '\nALL PASS');
    process.exitCode = fails ? 1 : 0;
  } catch (e) {
    console.error('PROBE ERROR:', e);
    process.exitCode = 1;
  } finally {
    try { if (chrome) chrome.kill('SIGKILL'); } catch (e) {}
    rmSync(TMP, { recursive: true, force: true });
    await edge.close().catch(() => {});
    await fx.close().catch(() => {});
  }
}

main().catch((e) => { console.error('PROBE ERROR:', e); process.exit(1); });
