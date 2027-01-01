// Headless CAPTURE/SCAN probe (SPEC-T3): fresh Chrome, built bundle, local fixture.
// Covers the 11 scenarios in SPEC-T3: boot/SSR/DOM placeholders with no scan before
// start; profile scan via page fetch/XHR pagination incl. carousel slides; hook
// transparency; stop/resume/rescan/reset; maxPosts cap; gated/error modes + manual
// retry; single/embed/short routes; hostile /@ page; SPA route change; detail fallback
// + 429 stop; clean console and no captions/real hostnames in fixture output.
// Requires Chrome + the BUILT bundle. Not part of npm test.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { startTkFixture } from './tk-fixture.mjs';

const CHROME = process.env.CHROME || '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-tkscan-' + process.pid;
const PORT = 9571;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail !== undefined ? '  [' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) + ']' : ''));
}

const STUB = `
window.__errs = []; window.__warns = []; window.__clones = []; window.__net = [];
window.addEventListener('error', function (e) { if (e && e.message) window.__errs.push(String(e.message)); }, true);
window.addEventListener('unhandledrejection', function (e) { window.__errs.push('rejection: ' + String((e && e.reason && e.reason.message) || (e && e.reason))); });
var __ow = console.warn; console.warn = function () { window.__warns.push(Array.prototype.slice.call(arguments).map(String).join(' ')); __ow.apply(console, arguments); };
var __oe = console.error; console.error = function () { window.__errs.push(Array.prototype.slice.call(arguments).map(String).join(' ')); __oe.apply(console, arguments); };
try {
  var __oc = Response.prototype.clone;
  Response.prototype.clone = function () {
    try { window.__clones.push(String(this.url || '')); } catch (e) {}
    return __oc.apply(this, arguments);
  };
} catch (e) {}
try {
  var __of = window.fetch.bind(window);
  window.fetch = function (u) { window.__net.push(String((u && u.url) || u)); return __of.apply(window, arguments); };
} catch (e) {}
try {
  var __xo = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u) { window.__net.push(String(u)); return __xo.apply(this, arguments); };
} catch (e) {}
window.__gmKeys = [];
window.GM_getValue = function (k, d) {
  window.__gmKeys.push(String(k));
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

const SNAP_EXPR = `(() => {
  const h = window.__XFT_TK_SCAN_FOR_TESTS;
  if (!h) return null;
  const s = h.state();
  const posts = s.order.map(function (id) {
    const p = s.posts.get(id);
    if (!p) return { id: id, missing: true };
    return {
      id: p.id,
      handle: p.handle || '',
      createTime: p.createTime || 0,
      items: (p.items || []).map(function (it) {
        return {
          key: it.key,
          postId: it.postId,
          index: it.index,
          kind: it.kind,
          poster: it.poster,
          width: it.width,
          height: it.height,
          hasClean: it.hasCleanSource,
          playable: it.playable && it.playable.url,
          candidates: (it.candidates || []).map(function (c) { return { url: c.url, width: c.width, height: c.height, codec: c.codec, bitrate: c.bitrate, source: c.source }; })
        };
      })
    };
  });
  return { route: s.route, profile: s.profile, order: s.order, scan: s.scan, version: s.version, posts: posts };
})()`;

const BASE_MODE = () => ({
  pageSize: 2,
  ssrCount: 1,
  domLinksCount: null,
  hasMore: null,
  transport: 'fetch',
  pageTransports: null,
  mode: 'ok',
  pageModes: null,
  detailMode: 'ok',
  detailModes: null,
  mediaMode: 'ok',
  mediaModes: null,
  duplicate: false,
  omitItemStruct: false,
  ssrItems: true,
  marker: true,
  loginModal: false,
  ssrMode: 'ok',
  omitHasMore: false,
  extraSsrScript: false,
  apiDelayMs: null
});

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
  let scenario2Json = '';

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
    const pageClean = async () => ev(cdp, '({ errs: window.__errs || [], warns: window.__warns || [] })');
    const recordConsole = async (label) => {
      try {
        const c = await pageClean();
        if (c.errs.length || c.warns.length) allConsoleIssues.push({ scenario: label, errs: c.errs, warns: c.warns });
      } catch (e) { /* ignore */ }
    };
    const prepare = async (url, patch, expectPath) => {
      fx.setMode(Object.assign(BASE_MODE(), patch || {}));
      await goto(url, expectPath);
      await ev(cdp, 'localStorage.clear()');
      fx.reset();
      await inject();
      const hookType = await ev(cdp, 'typeof window.__XFT_TK_SCAN_FOR_TESTS');
      if (hookType === 'object') await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.init()');
      return hookType;
    };
    const inject = async () => {
      const r = await cdp.send('Runtime.evaluate', { expression: STUB + '\n' + bundle });
      if (r.exceptionDetails) throw new Error('inject: ' + JSON.stringify((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text || '').slice(0, 500));
    };
    const snap = () => ev(cdp, SNAP_EXPR);
    const waitState = (pred, timeoutMs) => waitUntil(async () => {
      const s = await snap();
      return (s && pred(s, s.scan)) ? { ok: true, value: s } : { ok: false, value: s };
    }, timeoutMs || 20000, 80);

    // ---------------- 1) Boot: SSR + DOM placeholders, no scan before start ----------------
    {
      await prepare(origin + '/@' + handle, {});
      await sleep(300);
      const s = await snap();
      const st = fx.stats();
      check('1 boot: SSR parsed + DOM placeholder merged, idle, zero scan/API requests before start',
        !!s && s.route.kind === 'profile' && s.route.handle === handle
          && s.profile.handle === handle && s.profile.secUid === 'sec_' + handle
          && s.order.length === 2 && s.order[0] === ids[0] && s.order[1] === ids[1]
          && s.posts[0].items.length === 1 && s.posts[1].items.length === 0
          && s.scan.state === 'idle' && st.apiHits === 0 && st.detailHits === 0 && st.mediaHits === 0,
        { route: s && s.route, order: s && s.order, items: s && s.posts.map((p) => p.items.length), scan: s && s.scan, api: st.apiHits, detail: st.detailHits });
      const gated = await ev(cdp, `({
        suk: typeof window.__XFT_SUKEBEI_FOR_TESTS,
        aiRead: (window.__gmKeys || []).indexOf('xfThreadTools:aiChat') >= 0
      })`);
      check('1b TK page gates XF-only top-level side effects (no sukebei hook, no aiChat GM read)',
        gated.suk === 'undefined' && gated.aiRead === false, gated);
      await recordConsole('1');
    }

    // ---------------- 2) Profile scan: fetch+XHR pages, carousel items, dedup, order ----------------
    {
      await prepare(origin + '/@' + handle, { duplicate: true, transport: 'mixed' });
      await ev(cdp, `window.__xftSynthScrolls = 0; window.addEventListener('scroll', function (ev) { if (ev && ev.isTrusted === false) window.__xftSynthScrolls += 1; }, true);`);
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.start({ manual: true })');
      const w = await waitState((s) => s.scan.state === 'done', 25000);
      await sleep(120);
      const s = await snap();
      const st = fx.stats();
      const synthScrolls = await ev(cdp, 'window.__xftSynthScrolls');
      const okIds = !!s && s.order.length === 6 && s.order.every((id, i) => id === ids[i]);
      let carouselOk = true;
      let videoOk = true;
      let itemTotal = 0;
      if (s) {
        scenario2Json = JSON.stringify(s);
        for (const p of s.posts) {
          itemTotal += p.items.length;
          const def = fx.posts.find((d) => d.id === p.id);
          if (!def) { carouselOk = false; continue; }
          if (def.type === 'photo') {
            if (p.items.length !== 3) carouselOk = false;
            p.items.forEach((it, idx) => {
              const urls = it.candidates.map((c) => c.url);
              if (it.kind !== 'image' || it.index !== idx || it.key !== p.id + ':' + idx) carouselOk = false;
              if (urls.length !== 2 || urls[0].indexOf('/media/' + p.id + '/img' + idx + '-orig.jpg') < 0 || urls[1].indexOf('/media/' + p.id + '/img' + idx + '-mid.jpg') < 0) carouselOk = false;
              if (!it.hasClean || it.poster !== urls[0]) carouselOk = false;
            });
          } else {
            if (p.items.length !== 1) videoOk = false;
            const it = p.items[0];
            const urls = it.candidates.map((c) => c.url);
            if (it.kind !== 'video' || it.index !== 0 || !urls.length) videoOk = false;
            if (urls.some((u) => /watermark|download/i.test(u))) videoOk = false;
            if (urls.some((u) => u.indexOf(origin + '/media/' + p.id + '/') !== 0)) videoOk = false;
            if (!urls.some((u) => u.indexOf('/1080-h264.mp4') >= 0)) videoOk = false;
          }
        }
      }
      const hasBothTransports = st.api.some((a) => a.via === 'fetch') && st.api.some((a) => a.via === 'xhr');
      check('2 scan: all profile posts/pages captured (fetch+XHR), 3 slides per carousel, clean video candidates, dedup, stable order, synthetic scroll events dispatched',
        w.ok && !!s && okIds && carouselOk && videoOk && itemTotal === 12 && s.scan.scannedPosts === 6 && s.scan.scannedItems === 12
          && s.scan.state === 'done' && !s.scan.capReached && s.scan.errorKind === ''
          && s.scan.notice === '' && hasBothTransports && st.apiHits === 3 && synthScrolls > 0
          && scenario2Json.indexOf('watermark.mp4') < 0 && !/watermark|download/i.test(scenario2Json),
        { state: s && s.scan.state, order: s && s.order.length, items: itemTotal, carousel: carouselOk, video: videoOk, api: st.api.map((a) => a.page + ':' + a.via), transports: hasBothTransports, synthScrolls, notice: s && s.scan.notice });
      await recordConsole('2');
    }

    // ---------------- 3) Hook transparency ----------------
    {
      await prepare(origin + '/@' + handle, { duplicate: false, transport: 'fetch' });
      const apiPath = '/api/item-list?handle=' + encodeURIComponent(handle) + '&page=2&via=fetch';
      const expectedText = await (await fetch(origin + apiPath)).text();
      const res = await ev(cdp, `(async () => {
        const a = await window.__tkFixture.request(${JSON.stringify(apiPath)}, 'fetch');
        const b = await window.__tkFixture.request('/api/item-list?handle=${encodeURIComponent(handle)}&page=2&via=xhr', 'xhr');
        const chain = await window.fetch('/api/item-list?handle=${encodeURIComponent(handle)}&page=3&via=fetch')
          .then(r => r.json().then(j => ({ status: r.status, ok: r.ok, n: j.itemList ? j.itemList.length : -1, hasMore: j.hasMore })))
          .catch(e => ({ error: String(e && e.message || e) }));
        return { a: { status: a.status, text: a.text, ok: a.ok, ct: a.contentType }, b: { status: b.status, text: b.text, ok: b.ok, ct: b.contentType }, chain };
      })()`);
      const clonesBefore = await ev(cdp, 'window.__clones.length');
      const mediaRes = await ev(cdp, `(async () => {
        const m = await window.fetch('/media/${ids[0]}/cover.jpg').then(r => r.arrayBuffer().then(b => ({ status: r.status, len: b.byteLength, ct: r.headers.get('content-type') })));
        const h = await window.fetch('/@${handle}').then(r => r.text().then(t => ({ status: r.status, len: t.length, ct: r.headers.get('content-type') })));
        return { m, h };
      })()`);
      const clonesAfter = await ev(cdp, 'window.__clones.length');
      const html = await ev(cdp, 'document.documentElement.outerHTML ? true : false');
      check('3 hook transparency: page fetch/XHR/chains resolve identical JSON; media/HTML untouched and not cloned',
        res.a.status === 200 && res.b.status === 200 && res.a.ok && res.b.ok
          && res.a.text === expectedText && res.b.text === expectedText
          && /json/i.test(res.a.ct) && /json/i.test(res.b.ct)
          && res.chain && res.chain.ok && res.chain.status === 200 && res.chain.n === 2 && res.chain.hasMore === true
          && mediaRes.m.status === 200 && mediaRes.m.len > 0 && /image/.test(mediaRes.m.ct)
          && mediaRes.h.status === 200 && mediaRes.h.len > 0 && /html/.test(mediaRes.h.ct)
          && clonesBefore === clonesAfter && html,
        { statuses: [res.a.status, res.b.status, res.chain && res.chain.status], same: res.a.text === expectedText && res.b.text === expectedText, chain: res.chain, clones: [clonesBefore, clonesAfter], media: mediaRes.m });
      await recordConsole('3');
    }

    // ---------------- 4) Stop / Resume / Rescan / Reset ----------------
    {
      await prepare(origin + '/@' + handle, { transport: 'fetch', apiDelayMs: { 2: 900 } });
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.start({ manual: true })');
      const hit = await waitUntil(async () => { const st = fx.stats(); return st.apiHits >= 1 ? { ok: true, value: st } : { ok: false }; }, 9000, 40);
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.stop()');
      const stoppedNow = await snap();
      const hitsAfterStop = fx.stats().apiHits;
      await sleep(1200);
      const sStopped = await snap();
      const hitsAfterLate = fx.stats().apiHits;
      const stopOk = hit.ok && stoppedNow.scan.state === 'stopped'
        && stoppedNow.posts[0].items.length === 1
        && (!stoppedNow.posts[1] || stoppedNow.posts[1].items.length === 0)
        && sStopped.scan.state === 'stopped'
        && sStopped.order.indexOf(ids[2]) < 0
        && hitsAfterLate === hitsAfterStop;
      // Stop barrier: a request issued AFTER Stop uses the current gen but must not mutate the stopped store.
      const barrierFetch = await ev(cdp, `window.fetch('/api/item-list?handle=${encodeURIComponent(handle)}&page=2&via=fetch').then(r => r.text()).then(t => ({ ok: true, len: t.length }))`);
      await sleep(300);
      const sBarrier = await snap();
      const barrierOk = barrierFetch && barrierFetch.ok && sBarrier.scan.state === 'stopped'
        && sBarrier.order.length === sStopped.order.length
        && sBarrier.version === sStopped.version
        && sBarrier.posts.every((p, i) => p.items.length === sStopped.posts[i].items.length);
      // Resume continues and fills everything (late page skipped -> placeholders via detail fallback)
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.start({ manual: true })');
      const resumed = await waitState((s) => s.scan.state === 'done', 30000);
      const sResumed = await snap();
      let resumedItems = 0;
      if (sResumed) for (const p of sResumed.posts) resumedItems += p.items.length;
      const resumeOk = resumed.ok && sResumed.order.length === 6 && sResumed.order.every((id, i) => id === ids[i])
        && resumedItems === 12 && sResumed.posts.every((p) => p.items.length > 0);
      // Rescan keeps captured data, scrolls back to top, and walks fresh pagination
      fx.setMode({ apiDelayMs: null });
      await ev(cdp, 'window.__tkFixture.resetPager()');
      await ev(cdp, 'window.scrollTo(0, Math.max(document.documentElement.scrollHeight, document.body.scrollHeight))');
      const rescanStart = await ev(cdp, `(() => {
        const h = window.__XFT_TK_SCAN_FOR_TESTS;
        h.rescan();
        const s = h.state();
        return { state: s.scan.state, scrollY: window.scrollY, order: s.order.slice(), items: s.order.map(id => { const p = s.posts.get(id); return p ? p.items.length : -1; }) };
      })()`);
      const rescanned = await waitState((s) => s.scan.state === 'done', 25000);
      const sRescan = await snap();
      let rescanItems = 0;
      if (sRescan) for (const p of sRescan.posts) rescanItems += p.items.length;
      const rescanOk = rescanStart.state === 'scanning' && rescanStart.scrollY === 0 && rescanStart.order.length === 6
        && rescanStart.items.every((n) => n > 0)
        && rescanned.ok && sRescan.order.length === 6 && rescanItems === 12;
      // Reset returns idle with SSR/DOM reparsed, captured items cleared
      const afterReset = await ev(cdp, `(() => {
        const h = window.__XFT_TK_SCAN_FOR_TESTS;
        h.reset();
        const s = h.state();
        return { state: s.scan.state, notice: s.scan.notice, errorKind: s.scan.errorKind, cap: s.scan.capReached, order: s.order.length, items: s.order.map(id => { const p = s.posts.get(id); return p ? p.items.length : -1; }) };
      })()`);
      const hitsBeforeIdle = fx.stats().apiHits;
      await sleep(600);
      const hitsAfterIdle = fx.stats().apiHits;
      const resetOk = afterReset.state === 'idle' && afterReset.notice === '' && afterReset.errorKind === '' && !afterReset.cap
        && afterReset.items[0] === 1 && afterReset.items.slice(1).every((n) => n === 0) && hitsAfterIdle === hitsBeforeIdle;
      check('4 stop/resume/rescan/reset: stop keeps data, late responses ignored (incl. post-Stop request), resume reloads all, rescan preserves data + scrolls to top + reloads, reset idle+reparsed',
        stopOk && barrierOk && resumeOk && rescanOk && resetOk,
        { stopOk, barrierOk, hits: [hitsAfterStop, hitsAfterLate], stopState: sStopped.scan.state, stopOrder: stoppedNow.order.length, resumeOk, resumed: { ok: resumed.ok, order: sResumed && sResumed.order.length, items: resumedItems }, rescanOk, rescanStart, rescanItems, resetOk, afterReset });
      await recordConsole('4');
    }

    // ---------------- 5) maxPosts cap ----------------
    {
      await prepare(origin + '/@' + handle, { domLinksCount: 1, transport: 'fetch' });
      await ev(cdp, `window.GM_setValue('xfThreadTools:tkSettings', { maxPosts: 2, autoScan: 1, dismissLoginWall: 1 })`);
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.start({ manual: true })');
      const done = await waitState((s) => s.scan.state === 'done' && s.scan.capReached === true, 15000);
      const s = await snap();
      const apiAfter = fx.stats().apiHits;
      await sleep(900);
      const apiStill = fx.stats().apiHits;
      check('5 maxPosts=2: scan stops at 2 posts with cap notice and no further API requests',
        done.ok && s.order.length === 2 && s.scan.scannedPosts === 2 && s.scan.capReached === true
          && /cap|limit/i.test(s.scan.notice || '') && apiAfter === 1 && apiStill === 1,
        { order: s && s.order.length, scan: s && s.scan, api: [apiAfter, apiStill] });
      await recordConsole('5');
    }

    // ---------------- 6) gated/error modes + manual retry + empty ----------------
    {
      const modeResults = [];
      for (const mode of ['login', 'private', 'rate', 'challenge', 'http500']) {
        await prepare(origin + '/@' + handle, { mode: mode, transport: 'fetch' });
        await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.start({ manual: true })');
        const expectedState = mode === 'http500' ? 'error' : 'paused';
        const expectedKind = mode === 'http500' ? 'error' : mode;
        const w = await waitState((s, sc) => (sc.state === expectedState || sc.state === 'paused' || sc.state === 'error') && sc.errorKind === expectedKind, 10000);
        const s = await snap();
        const stats1 = fx.stats().apiHits;
        await sleep(900);
        const stats2 = fx.stats().apiHits;
        const s2 = await snap();
        const ok = w.ok && s.scan.state === expectedState && s.scan.errorKind === expectedKind
          && (s.scan.notice || '').length > 0 && stats1 >= 1 && stats1 <= 2 && stats2 === stats1
          && s2.scan.state === expectedState && s2.scan.errorKind === expectedKind;
        modeResults.push({ mode, ok, state: s.scan.state, kind: s.scan.errorKind, notice: s.scan.notice, hits: [stats1, stats2] });
        if (mode === 'rate') {
          fx.setMode({ mode: 'ok' });
          await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.start({ manual: true })');
          const retry = await waitState((s3) => s3.scan.state === 'done', 25000);
          const sr = await snap();
          let retryItems = 0;
          if (sr) for (const p of sr.posts) retryItems += p.items.length;
          modeResults.push({ mode: 'rate-retry', ok: retry.ok && sr.scan.errorKind === '' && sr.scan.state === 'done' && sr.order.length === 6 && retryItems === 12, order: sr && sr.order.length, state: sr && sr.scan.state });
        }
        await recordConsole('6-' + mode);
      }
      // empty mode stops cleanly with no item overflow
      await prepare(origin + '/@' + handle, { mode: 'empty', transport: 'fetch', domLinksCount: 1 });
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.start({ manual: true })');
      const emptyDone = await waitState((s) => s.scan.state === 'done', 12000);
      const se = await snap();
      const emptyHits = fx.stats().apiHits;
      await sleep(800);
      const emptyHits2 = fx.stats().apiHits;
      modeResults.push({ mode: 'empty', ok: emptyDone.ok && se.order.length === 1 && emptyHits === 1 && emptyHits2 === 1, order: se && se.order.length, hits: [emptyHits, emptyHits2] });
      check('6 gated modes login/private/rate/challenge/http500 pause immediately with notice, bounded hits, manual retry works; empty stops',
        modeResults.every((m) => m.ok), modeResults);
      await recordConsole('6-empty');
    }

    // ---------------- 7) single post / embed / short ----------------
    {
      const photoId = photoIds[0];
      await prepare(origin + '/@' + handle + '/photo/' + photoId, {});
      await sleep(150);
      const sp = await snap();
      const stP = fx.stats();
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.start({ manual: true })');
      await sleep(300);
      const stP2 = fx.stats();
      const sp2 = await snap();
      const singleOk = sp.route.kind === 'post' && sp.route.postId === photoId && sp.route.mediaKind === 'photo'
        && sp.order.length === 1 && sp.order[0] === photoId && sp.posts[0].items.length === 3
        && sp.posts[0].items.every((it) => it.kind === 'image')
        && sp.scan.state === 'done'
        && stP.apiHits === 0 && stP.detailHits === 0 && stP2.apiHits === 0 && stP2.detailHits === 0
        && sp2.scan.state === 'done';

      const videoId = videoIds[0];
      await prepare(origin + '/embed/v2/' + videoId, {});
      await sleep(150);
      const se = await snap();
      const stE = fx.stats();
      const embedOk = se.route.kind === 'embed' && se.route.postId === videoId
        && se.order.length === 1 && se.order[0] === videoId && se.posts[0].items.length === 1
        && se.posts[0].items[0].kind === 'video' && se.posts[0].items[0].candidates.length > 0
        && se.posts[0].items[0].candidates.every((c) => !/watermark|download/i.test(c.url))
        && se.scan.state === 'done' && stE.apiHits === 0 && stE.detailHits === 0;

      fx.setMode(Object.assign(BASE_MODE(), {}));
      await goto(origin + '/t/short_abc123', '/@' + handle + '/video/' + videoId);
      const stS = fx.stats();
      await ev(cdp, 'localStorage.clear()');
      fx.reset();
      await inject();
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.init()');
      await sleep(150);
      const ss = await snap();
      const stS2 = fx.stats();
      const shortOk = stS.shortRedirects >= 1 && ss.route.kind === 'post' && ss.route.postId === videoId
        && ss.order.length === 1 && ss.posts[0].items.length === 1 && ss.scan.state === 'done'
        && stS2.apiHits === 0 && stS2.detailHits === 0;
      check('7 single photo post imports all 3 slides; embed frontity parsed; short redirect lands on post route',
        singleOk && embedOk && shortOk,
        { singleOk, single: { route: sp.route, items: sp.posts[0] && sp.posts[0].items.length, state: sp.scan.state }, embedOk, shortOk, short: { redirects: stS.shortRedirects, route: ss.route, items: ss.posts[0] && ss.posts[0].items.length } });
      await recordConsole('7');
    }

    // ---------------- 8) hostile /@ page without marker ----------------
    {
      fx.setMode(Object.assign(BASE_MODE(), { marker: false }));
      await goto(origin + '/@' + handle);
      await ev(cdp, 'localStorage.clear()');
      fx.reset();
      await inject();
      await sleep(300);
      const hostile = await ev(cdp, `({
        hook: typeof window.__XFT_TK_SCAN_FOR_TESTS,
        shell: window.__XFT_TK_SHELL === true,
        markers: document.querySelectorAll('script#__UNIVERSAL_DATA_FOR_REHYDRATION__, script#__FRONTITY_CONNECT_STATE__').length,
        xft: [...document.querySelectorAll('style')].filter(s => (s.textContent || '').includes('--xft-')).length
      })`);
      const stH = fx.stats();
      check('8 hostile /@ page without marker: no hook installed, no hub/boot, no network',
        hostile.hook === 'undefined' && !hostile.shell && hostile.markers === 0 && hostile.xft === 0
          && stH.apiHits === 0 && stH.detailHits === 0,
        { hostile, api: stH.apiHits });
      await recordConsole('8');
      fx.setMode({ marker: true });
    }

    // ---------------- 9) SPA route change profile -> post ----------------
    {
      await prepare(origin + '/@' + handle, {});
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.start({ manual: true })');
      const done = await waitState((s) => s.scan.state === 'done', 25000);
      const before = await snap();
      const videoId = videoIds[0];
      const apiBefore = fx.stats().apiHits;
      const pushed = await ev(cdp, `(async () => {
        const html = await window.fetch('/@${handle}/video/${videoId}').then(r => r.text());
        const m = /<script[^>]*id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\\s\\S]*?)<\\/script>/i.exec(html);
        const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
        if (el && m) el.textContent = m[1];
        const main = document.querySelector('main');
        if (main) {
          main.innerHTML = '<a class="tk-card" data-post-id="${videoId}" href="/@${handle}/video/${videoId}">post ${videoId}</a>';
        }
        history.pushState({}, '', '/@${handle}/video/${videoId}');
        window.dispatchEvent(new PopStateEvent('popstate'));
        return { parsed: !!m, path: location.pathname };
      })()`);
      await sleep(200);
      const after = await snap();
      const apiAfter = fx.stats().apiHits;
      await sleep(900);
      const apiStill = fx.stats().apiHits;
      check('9 SPA route change: profile -> post resets store, loads new SSR, clears old posts/state, no scan requests',
        done.ok && before.order.length === 6 && pushed.parsed && after.route.kind === 'post' && after.route.postId === videoId
          && after.order.length === 1 && after.order[0] === videoId
          && after.posts[0].items.length === 1 && after.scan.state === 'done'
          && apiAfter === apiBefore && apiStill === apiBefore,
        { pushed, beforeOrder: before.order.length, after: { route: after.route, order: after.order, items: after.posts[0] && after.posts[0].items.length, state: after.scan.state }, api: [apiBefore, apiAfter, apiStill] });
      await recordConsole('9');
    }

    // ---------------- 10) detail fallback + 429 stop ----------------
    {
      await prepare(origin + '/@' + handle, { ssrItems: false, omitItemStruct: true, hasMore: false, domLinksCount: 2, detailMode: 'ok' });
      const pre = await snap();
      await ev(cdp, `(document.querySelectorAll('a.tk-card') || []).forEach(a => a.remove())`);
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.start({ manual: true })');
      const fb = await waitState((s) => s.scan.state === 'done', 20000);
      const sf = await snap();
      const stF = fx.stats();
      let fbItems = 0;
      if (sf) for (const p of sf.posts) fbItems += p.items.length;
      await sleep(1400);
      const detailStill = fx.stats().detailHits;
      const photoDetailHit = stF.hits.some((h) => String(h.path || '').indexOf('/@' + encodeURIComponent(handle) + '/photo/' + ids[1]) === 0);
      const fbOk = pre.order.length === 2 && pre.posts.every((p) => p.items.length === 0)
        && fb.ok && sf.order.length === 2 && sf.order[0] === ids[0] && sf.order[1] === ids[1]
        && sf.posts[0].items.length === 1 && sf.posts[1].items.length === 3 && fbItems === 4
        && stF.apiHits === 0 && stF.detailHits === 2 && detailStill === 2
        && photoDetailHit
        && sf.scan.state === 'done' && sf.scan.notice === '';

      // detail 429: stop with rate notice, bounded one request
      await prepare(origin + '/@' + handle, { ssrItems: false, omitItemStruct: true, hasMore: false, domLinksCount: 2, detailMode: 'rate' });
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.start({ manual: true })');
      const rate = await waitState((s) => s.scan.state === 'paused', 12000);
      const sr = await snap();
      const hits1 = fx.stats().detailHits;
      await sleep(1500);
      const hits2 = fx.stats().detailHits;
      const sr2 = await snap();
      const rateOk = rate.ok && sr.scan.state === 'paused' && sr.scan.errorKind === 'rate'
        && (sr.scan.notice || '').length > 0 && hits1 === 1 && hits2 === 1
        && sr2.scan.state === 'paused' && sr2.scan.errorKind === 'rate';
      check('10 detail fallback fills placeholders via bounded detail fetches; 429 stops with rate notice, no loop',
        fbOk && rateOk,
        { fbOk, preItems: pre.posts.map((p) => p.items.length), fb: { state: sf && sf.scan.state, items: sf && sf.posts.map((p) => p.items.length), api: stF.apiHits, detail: [stF.detailHits, detailStill] }, rateOk, rate: { state: sr && sr.scan.state, kind: sr && sr.scan.errorKind, notice: sr && sr.scan.notice, hits: [hits1, hits2] } });
      await recordConsole('10');
    }

    // ---------------- 12) hasMore absent + second SSR script without page flags ----------------
    {
      // SSR + API responses omit hasMore: scan must keep scrolling until all pages load.
      await prepare(origin + '/@' + handle, { omitHasMore: true, extraSsrScript: true, transport: 'fetch' });
      await sleep(120);
      const init = await snap();
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.start({ manual: true })');
      const loaded = await waitState((s) => s.order.length === 6 && s.posts.every((p) => p.items.length > 0), 15000);
      const s = await snap();
      const st = fx.stats();
      const items = s.posts.reduce((n, p) => n + p.items.length, 0);
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.stop()');
      const absentOk = init.scan.hasMore === true && init.scan.hasMoreSeen === false
        && loaded.ok && s.order.length === 6 && items === 12
        && s.scan.hasMore === true && s.scan.hasMoreSeen === false
        && st.apiHits >= 3 && s.scan.state === 'scanning';

      // SSR hasMore:true followed by a second script without page flags keeps true.
      await prepare(origin + '/@' + handle, { ssrCount: 1, extraSsrScript: true, transport: 'fetch' });
      await sleep(120);
      const s2 = await snap();
      const secondOk = s2.scan.hasMore === true && s2.scan.hasMoreSeen === true;
      check('12 hasMore: absent flags stay unseen and scanning continues through pages; second SSR script without flags keeps true hasMore',
        absentOk && secondOk,
        { init: init.scan, loaded: { ok: loaded.ok, order: s && s.order.length, items, api: st.apiHits }, absentOk, second: s2.scan, secondOk });
      await recordConsole('12');
    }

    // ---------------- 13) unrelated failing JSON before scan; auto-scan still starts ----------------
    {
      await prepare(origin + '/@' + handle, { transport: 'fetch' });
      const stray = await ev(cdp, `(async () => {
        const out = [];
        for (const st of [401, 403, 429, 500]) {
          const r = await window.fetch('/api/unrelated?status=' + st);
          out.push({ st: r.status, text: await r.text() });
        }
        return out;
      })()`);
      await sleep(200);
      const idle = await snap();
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.start({ manual: false })');
      const auto = await waitState((s) => s.scan.state === 'done', 25000);
      const s = await snap();
      let items = 0;
      if (s) for (const p of s.posts) items += p.items.length;
      check('13 unrelated failing JSON (401/403/429/500) at idle does not pause/error; auto-scan from idle loads all posts',
        stray.length === 4 && stray.every((x) => x.st >= 400)
          && idle.scan.state === 'idle' && idle.scan.errorKind === '' && idle.scan.notice === ''
          && auto.ok && s.order.length === 6 && items === 12 && s.scan.state === 'done',
        { stray: stray.map((x) => x.st), idle: idle.scan, auto: { ok: auto.ok, state: s && s.scan.state, order: s && s.order.length, items } });
      await recordConsole('13');
    }

    // ---------------- 14) maxPosts trims SSR/DOM posts at init/start ----------------
    {
      fx.setMode(Object.assign(BASE_MODE(), { ssrCount: 4, domLinksCount: 4, transport: 'fetch' }));
      await goto(origin + '/@' + handle);
      await ev(cdp, 'localStorage.clear()');
      await ev(cdp, `localStorage.setItem('xft_xfThreadTools:tkSettings', JSON.stringify({ maxPosts: 2, autoScan: 1, dismissLoginWall: 1 }))`);
      fx.reset();
      await inject();
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.init()');
      const sInit = await snap();
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.start({ manual: true })');
      const capDone = await waitState((s) => s.scan.state === 'done' && s.scan.capReached === true, 6000);
      const sCap = await snap();
      const api0 = fx.stats().apiHits;
      const capOk = sInit.order.length === 2 && sInit.order[0] === ids[0] && sInit.order[1] === ids[1]
        && capDone.ok && sCap.order.length === 2 && sCap.order[0] === ids[0] && sCap.order[1] === ids[1]
        && sCap.scan.capReached === true && api0 === 0;
      check('14 maxPosts=2 trims SSR > maxPosts at init/start (profile order), cap reached with no API requests',
        capOk, { init: { order: sInit.order.length, ids: sInit.order }, start: { order: sCap.order.length, ids: sCap.order, scan: sCap.scan }, api: api0 });
      await recordConsole('14');
    }

    // ---------------- 15) wall-clock scan deadlines (main + detail fallback) ----------------
    {
      await prepare(origin + '/@' + handle, { transport: 'fetch', apiDelayMs: { 2: 1600 } });
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.config({ deadlineMs: 150 })');
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.start({ manual: true })');
      const mainDone = await waitState((s) => s.scan.state === 'done', 2500);
      const sMain = await snap();
      const apiAt = fx.stats().apiHits;
      const mainOk = mainDone.ok && sMain.scan.state === 'done' && /time limit/i.test(sMain.scan.notice || '')
        && sMain.scan.errorKind === '' && apiAt <= 1;

      await prepare(origin + '/@' + handle, { ssrItems: false, omitItemStruct: true, hasMore: false, domLinksCount: 2, detailMode: 'ok' });
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.config({ fallbackDeadlineMs: 500 })');
      await ev(cdp, 'window.__XFT_TK_SCAN_FOR_TESTS.start({ manual: true })');
      const fbDone = await waitState((s) => s.scan.state === 'done', 4000);
      const sFb = await snap();
      const detailAt = fx.stats().detailHits;
      const fbOk = fbDone.ok && sFb.scan.state === 'done' && /time limit/i.test(sFb.scan.notice || '')
        && sFb.scan.errorKind === '' && detailAt === 1;
      check('15 wall-clock deadline ends main scroll loop and detail fallback with bounded work',
        mainOk && fbOk,
        { mainOk, main: { state: sMain && sMain.scan.state, notice: sMain && sMain.scan.notice, api: apiAt }, fbOk, fallback: { state: sFb && sFb.scan.state, notice: sFb && sFb.scan.notice, detail: detailAt } });
      await recordConsole('15');
    }

    // ---------------- 16) oversized chunked JSON capture is bounded and ignored ----------------
    {
      await prepare(origin + '/@' + handle, { transport: 'fetch' });
      const before = await snap();
      const big = await ev(cdp, `window.fetch('/api/large-json').then(r => r.text()).then(t => ({ status: 200, len: t.length }))`);
      await sleep(350);
      const after = await snap();
      const c = await pageClean();
      const bigOk = big && big.len > 4 * 1024 * 1024
        && after.order.length === before.order.length
        && after.order.indexOf('7999999999999999999') < 0
        && after.version === before.version
        && c.errs.length === 0 && c.warns.length === 0;
      check('16 chunked JSON > 4MB reads bounded (no crash, no capture), page fetch intact',
        bigOk, { len: big && big.len, order: after.order.length, version: [before.version, after.version], errs: c.errs, warns: c.warns });
      await recordConsole('16');
    }

    // ---------------- 11) console cleanliness / hostname / data hygiene ----------------
    {
      const fxSrc = readFileSync(new URL('./tk-fixture.mjs', import.meta.url), 'utf8');
      const hosts = [...fxSrc.matchAll(/(?:https?:)?\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?/gi)]
        .map((m) => m[1].toLowerCase())
        .filter((h) => h !== '127.0.0.1' && h !== 'localhost');
      const urls = [...scenario2Json.matchAll(/https?:\/\/[^"'\s]+/g)].map((m) => m[0]);
      const badUrls = urls.filter((u) => u.indexOf(origin + '/') !== 0);
      const captionLeak = /synthetic caption not for storage/.test(scenario2Json);
      check('11 clean console (no errors/warnings); fixture hostnames only 127.0.0.1; no caption leak; scan URLs fixture-only',
        allConsoleIssues.length === 0 && hosts.length === 0 && badUrls.length === 0 && !captionLeak && urls.length > 0,
        { consoleIssues: allConsoleIssues, badHosts: hosts, badUrls: badUrls.slice(0, 3), captionLeak, urlCount: urls.length });
    }

    const fails = results.filter((r) => !r.ok).length;
    console.log(fails ? '\n' + fails + ' FAIL' : '\nALL PASS');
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
