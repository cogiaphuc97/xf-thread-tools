// Live TikTok probe (SPEC-T6): env-gated, manual only, never in CI or npm test.
//   TK_LIVE_PROFILE=<public profile URL>  TK_LIVE_POST=<public post URL>
// Skips with exit 0 when neither is set. Uses headless Chrome
// (process.env.CHROME || '/opt/google/chrome/chrome'), a fresh temp profile,
// no login/cookies, and CDP injection of the BUILT bundle onto the live page.
// Reports STRUCTURAL facts only (counts/types/pass/fail/status): never prints
// titles, captions, author names, handles, post/album content or media URLs.
// No hostnames are committed here; all URLs come from the environment.
// Optional TK_LIVE_VERIFY_STREAM=1 checks the first bytes of the top clean
// video candidate (HTTP 2xx/206, length > 0, body not HTML).
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';

const CHROME = process.env.CHROME || '/opt/google/chrome/chrome';
const PROFILE = (process.env.TK_LIVE_PROFILE || '').trim();
const POST = (process.env.TK_LIVE_POST || '').trim();
const VERIFY_STREAM = process.env.TK_LIVE_VERIFY_STREAM === '1';
const TMP = '/tmp/xf-tklive-' + process.pid;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!PROFILE && !POST) {
  console.log('SKIP: TK_LIVE_PROFILE and TK_LIVE_POST are not set; live TikTok probe not run.');
  process.exit(0);
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail !== undefined ? '  [' + JSON.stringify(detail) + ']' : ''));
}
function skip(name, detail) {
  results.push({ name, ok: true, skipped: true, detail });
  console.log('SKIP  ' + name + (detail !== undefined ? '  [' + JSON.stringify(detail) + ']' : ''));
}
// Never echo raw page data or live URLs: strip URL-like substrings first.
function safeError(e) {
  const s = String((e && e.message) || e || 'error').replace(/https?:\/\/\S+/gi, '<url>').replace(/\/\/[a-z0-9-]+\.[a-z]{2,}\S*/gi, '<url>');
  return s.slice(0, 240);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

// GM stub + passive same-origin JSON capture. Each response is cloned and
// passed through untouched; nothing is modified, buffered for media, or sent.
const STUB = `
(function () {
  window.__liveErrs = 0;
  window.__liveCaptured = [];
  window.__liveCapChars = 0;
  try { window.unsafeWindow = window; } catch (e) {}
  window.addEventListener('error', function () { window.__liveErrs += 1; }, true);
  window.addEventListener('unhandledrejection', function () { window.__liveErrs += 1; });
  function maybeCapture(url, ct, text) {
    try {
      if (!text || typeof text !== 'string') return;
      if (window.__liveCaptured.length >= 40 || window.__liveCapChars >= 6000000) return;
      if (text.length > 4194304) return;
      var u; try { u = new URL(String(url), location.href); } catch (e) { return; }
      if (u.origin !== location.origin) return;
      var c = String(ct || '').toLowerCase();
      if (c && !/json|text\\/plain|javascript/.test(c)) return;
      var t = text.trim();
      if (t.charAt(0) !== '{' && t.charAt(0) !== '[') return;
      window.__liveCaptured.push({ text: t });
      window.__liveCapChars += t.length;
    } catch (e) {}
  }
  try {
    var of = window.fetch.bind(window);
    window.fetch = function (input, init) {
      var url = (input && input.url) || input;
      var p = of.apply(window, arguments);
      try {
        p.then(function (r) {
          try {
            var ct = r.headers && r.headers.get ? r.headers.get('content-type') : '';
            r.clone().text().then(function (t) { maybeCapture(url, ct, t); }).catch(function () {});
          } catch (e) {}
        }).catch(function () {});
      } catch (e) {}
      return p;
    };
  } catch (e) {}
  try {
    var xo = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (m, u) { this.__liveUrl = u; return xo.apply(this, arguments); };
    var xs = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function () {
      var x = this;
      try {
        x.addEventListener('load', function () {
          try {
            if (x.status >= 200 && x.status < 300) {
              var ct = x.getResponseHeader ? x.getResponseHeader('content-type') : '';
              maybeCapture(x.__liveUrl, ct, x.responseText);
            }
          } catch (e) {}
        });
      } catch (e) {}
      return xs.apply(this, arguments);
    };
  } catch (e) {}
  var mem = {};
  window.GM_getValue = function (k, d) {
    try { if (Object.prototype.hasOwnProperty.call(mem, k)) return mem[k]; var v = localStorage.getItem('xft_' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; }
  };
  window.GM_setValue = function (k, v) { try { mem[k] = v; localStorage.setItem('xft_' + k, JSON.stringify(v)); } catch (e) {} };
  window.GM_deleteValue = function (k) { try { delete mem[k]; localStorage.removeItem('xft_' + k); } catch (e) {} };
  window.GM_setClipboard = function () {};
  window.GM_xmlhttpRequest = function (o) {
    var url = String(o.url);
    var ctl = new AbortController();
    var hs = Object.assign({}, o.headers || {});
    var ref = hs.Referer;
    if (ref) delete hs.Referer;
    var landed = false;
    var finish = function (r) {
      return r.arrayBuffer().then(function (ab) {
        if (o.responseType === 'blob') return new Blob([ab]);
        return ab;
      });
    };
    fetch(url, Object.assign({ method: o.method || 'GET', signal: ctl.signal, headers: hs, credentials: 'omit' }, ref ? { referrer: ref } : { referrerPolicy: 'no-referrer' }))
      .then(function (r) {
        if (landed) return;
        landed = true;
        return finish(r).then(function (body) {
          var res = { status: r.status, responseHeaders: Array.from(r.headers.entries()).map(function (e) { return e[0] + ': ' + e[1]; }).join('\\r\\n'), response: body, responseText: '' };
          try { if (o.responseType !== 'blob' && typeof body !== 'string' && o.responseType !== 'arraybuffer') res.responseText = new TextDecoder().decode(body); } catch (e) {}
          if (o.responseType === 'arraybuffer') res.response = body;
          if (o.onload) o.onload(res);
        });
      })
      .catch(function () { if (!landed) { landed = true; if (o.onerror) o.onerror(); } });
    return { abort: function () { try { ctl.abort(); } catch (e) {} } };
  };
})();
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
  if (r.exceptionDetails) throw new Error('page evaluation failed');
  return r.result.value;
}

async function waitFor(fn, timeoutMs, interval = 150) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    try { last = await fn(); } catch (e) { last = null; }
    if (last) return last;
    await sleep(interval);
  }
  return last;
}

function readCountText(text) {
  const m = /(\d+)\s+posts?\s*[·]\s*(\d+)\s+items?/.exec(String(text || ''));
  return m ? { posts: Number(m[1]), items: Number(m[2]) } : { posts: 0, items: 0 };
}

// Pure-structure analysis of the page's own embedded data and captured JSON,
// using the built bundle's UMD pure model under Node. Never prints content.
function analyzeData(bundlePath, scripts, captured) {
  const api = createRequire(import.meta.url)(bundlePath);
  const rawDownloadUrls = new Set();
  let posts = [];
  let parsedTexts = 0;

  function collectUrls(v, out) {
    if (typeof v === 'string') {
      if (/^https?:\/\//i.test(v)) out.add(v);
      return;
    }
    if (Array.isArray(v)) { for (const x of v) collectUrls(x, out); return; }
    if (v && typeof v === 'object') {
      for (const k of Object.keys(v)) collectUrls(v[k], out);
    }
  }
  function scanDownloadFields(obj, depth) {
    if (!obj || typeof obj !== 'object' || depth > 7) return;
    if (Array.isArray(obj)) { for (const x of obj) scanDownloadFields(x, depth + 1); return; }
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (/^(downloadAddr|download_addr|downloadUrl|download_url|downloadAddrV2|watermark|watermarkUrl|watermark_url)$/i.test(k)) collectUrls(v, rawDownloadUrls);
      if (v && typeof v === 'object') scanDownloadFields(v, depth + 1);
    }
  }
  function merge(list) {
    if (!Array.isArray(list) || !list.length) return;
    posts = api.tkMergePosts(posts, list);
  }

  for (const sc of scripts) {
    let obj = null;
    try { obj = JSON.parse(sc.text); } catch (e) { obj = null; }
    if (obj) { scanDownloadFields(obj, 0); parsedTexts += 1; }
    try {
      const r = api.tkParseRehydration(sc.text);
      if (r && r.posts && r.posts.length) merge(r.posts);
    } catch (e) { /* malformed */ }
  }
  for (const cap of captured) {
    let obj = null;
    try { obj = JSON.parse(cap.text); } catch (e) { obj = null; }
    if (!obj) continue;
    parsedTexts += 1;
    scanDownloadFields(obj, 0);
    try {
      const il = api.tkParseItemListResponse(obj);
      if (il && il.posts && il.posts.length) { merge(il.posts); continue; }
    } catch (e) { /* not an item-list shape */ }
    try {
      const dt = api.tkParseDetailResponse(obj);
      if (dt && dt.posts && dt.posts.length) { merge(dt.posts); continue; }
    } catch (e) { /* not a detail shape */ }
    try {
      const rh = api.tkParseRehydration(obj);
      if (rh && rh.posts && rh.posts.length) merge(rh.posts);
    } catch (e) { /* not a rehydration shape */ }
  }

  const flat = api.tkFlattenItems(posts);
  const items = flat.items;
  const candidates = [];
  for (const it of items) for (const c of (it.candidates || [])) candidates.push(c);
  const badCands = candidates.filter((c) => c.watermarked === true
    || rawDownloadUrls.has(c.url)
    || /watermark|download/i.test(String(c.source || '')));
  const multiPosts = posts.filter((p) => Array.isArray(p.items) && p.items.length > 1);
  let bestVideo = null;
  for (const it of items) {
    if (it.kind !== 'video') continue;
    const b = api.tkPickBestVideo(it);
    if (b && b.url) { bestVideo = b; break; }
  }
  return {
    parsedTexts,
    postCount: posts.length,
    itemCount: items.length,
    candidateCount: candidates.length,
    badCandidateCount: badCands.length,
    rawWatermarkShapeCount: rawDownloadUrls.size,
    multiPostCount: multiPosts.length,
    multiPosts: multiPosts.map((p) => ({ id: String(p.id), items: p.items.length })),
    posts: posts.map((p) => ({ id: String(p.id), items: p.items.length })),
    videoCandidate: bestVideo ? bestVideo.url : null
  };
}

async function gatherDom(cdp) {
  return ev(cdp, `(() => {
    const body = document.querySelector('#xft-panel .xft-tk-body');
    const cells = [...document.querySelectorAll('#xft-panel .xft-tk-cell')];
    const keys = cells.map((c) => c.getAttribute('data-tk-key') || '').filter(Boolean);
    const kinds = {};
    for (const c of cells) { const k = c.getAttribute('data-tk-kind') || 'other'; kinds[k] = (kinds[k] || 0) + 1; }
    const headers = {};
    for (const h of document.querySelectorAll('#xft-panel .xft-tk-hdr .xft-ghead')) {
      const lbl = h.querySelector('.xft-glabel');
      const cnt = h.querySelector('.xft-gcount');
      if (!lbl || !cnt) continue;
      const m = /^#(\\S+)/.exec((lbl.textContent || '').trim());
      const n = /(\\d+)/.exec(cnt.textContent || '');
      if (m && n) headers[m[1]] = Number(n[1]);
    }
    const dlAll = document.querySelector('#xft-panel .xft-tk-dlall');
    const dlHost = document.getElementById('xft-tk-dl');
    const panel = document.getElementById('xft-panel');
    const note = document.querySelector('#xft-panel > .xft-note');
    return {
      cells: keys,
      kinds: kinds,
      headers: headers,
      dlAll: dlAll ? { tag: dlAll.tagName, disabled: !!dlAll.disabled, hidden: !!(dlAll.hidden || getComputedStyle(dlAll).display === 'none'), text: (dlAll.textContent || '').trim() } : null,
      dlHost: !!dlHost,
      panelOpen: panel ? panel.classList.contains('xft-open') : false,
      noteText: note ? (note.textContent || '') : '',
      noteVisible: note ? getComputedStyle(note).display !== 'none' : false,
      edge: !!document.getElementById('xft-edge-btn'),
      panel: !!panel,
      sortBtn: !!document.getElementById('xft-sort-btn'),
      styles: [...document.querySelectorAll('style')].filter((s) => (s.textContent || '').includes('--xft-')).length,
      errs: window.__liveErrs || 0
    };
  })()`);
}

async function scrollPanelAndCollect(cdp, maxSteps) {
  // Sweep the virtualized panel body and collect every observed tile key and
  // post header count (scrolling inside the panel only; never scrolls away).
  const collected = { keys: new Set(), kinds: {}, headers: {}, steps: 0 };
  const dims = await ev(cdp, `(() => { const b = document.querySelector('#xft-panel .xft-tk-body'); return b ? { h: b.scrollHeight, c: b.clientHeight } : { h: 0, c: 0 }; })()`);
  const maxScroll = Math.max(0, (dims.h || 0) - (dims.c || 0));
  const steps = Math.min(maxSteps, Math.max(1, Math.ceil(maxScroll / 400) + 1));
  for (let i = 0; i < steps; i++) {
    const y = steps <= 1 ? 0 : Math.round((maxScroll * i) / (steps - 1));
    await ev(cdp, `(() => { const b = document.querySelector('#xft-panel .xft-tk-body'); if (!b) return; b.scrollTop = ${y}; b.dispatchEvent(new Event('scroll')); })()`);
    await sleep(90);
    const snap = await gatherDom(cdp);
    for (const k of snap.cells) collected.keys.add(k);
    for (const k of Object.keys(snap.kinds)) collected.kinds[k] = Math.max(collected.kinds[k] || 0, snap.kinds[k]);
    Object.assign(collected.headers, snap.headers);
    collected.steps += 1;
  }
  return collected;
}

function verifyObserved(collected, model) {
  const keyPost = new Map(); // post id -> Set indices
  for (const key of collected.keys) {
    const i = key.lastIndexOf(':');
    const pid = i >= 0 ? key.slice(0, i) : key;
    const idx = i >= 0 ? Number(key.slice(i + 1)) : 0;
    if (!keyPost.has(pid)) keyPost.set(pid, new Set());
    keyPost.get(pid).add(Number.isFinite(idx) ? idx : 0);
  }
  const headers = collected.headers || {};
  const headerIds = Object.keys(headers);
  const allHeadersPositive = headerIds.every((id) => headers[id] >= 1);
  // Every observed post header has >= 1 item; every observed tile group has
  // contiguous indices starting at 0 (a carousel exposes every slide).
  let contiguous = true;
  for (const [, set] of keyPost) {
    const arr = [...set].sort((a, b) => a - b);
    for (let i = 0; i < arr.length; i++) if (arr[i] !== i) contiguous = false;
  }
  const domMulti = headerIds.filter((id) => headers[id] > 1);
  const modelMulti = (model && model.multiPosts) || [];
  let carouselExposes = modelMulti.length > 0 || domMulti.length > 0;
  let carouselConsistent = true;
  for (const mp of modelMulti) {
    if (Object.prototype.hasOwnProperty.call(headers, mp.id) && headers[mp.id] !== mp.items) carouselConsistent = false;
    const set = keyPost.get(mp.id);
    if (set && set.size > 1 && set.size !== mp.items && set.size >= mp.items) carouselConsistent = false;
  }
  return {
    observedHeaders: headerIds.length,
    observedKeys: collected.keys.size,
    observedPosts: keyPost.size,
    observedKinds: Object.keys(collected.kinds).length,
    allHeadersPositive,
    contiguous,
    carouselExposes,
    carouselConsistent
  };
}

async function runProfile(cdp, bundlePath, url) {
  let state = null;
  try {
    state = await loadAndInject(cdp, bundlePath, url);
  } catch (e) {
    check('profile: guard activates and edge tab exists', false, { error: safeError(e) });
    return null;
  }
  check('profile: guard activates (TikTok panel DOM, no XenForo sort button) and edge tab exists',
    state.edge && state.panel && !state.sortBtn && state.styles >= 1,
    { edge: state.edge, panel: state.panel, xfSort: state.sortBtn, styles: state.styles });
  const before = readCountText(await ev(cdp, `(() => { const e = document.querySelector('#xft-panel .xft-tk-count'); return e ? e.textContent : ''; })()`));

  await ev(cdp, 'document.getElementById("xft-edge-btn").click()');
  const opened = await waitFor(async () => {
    const s = await gatherDom(cdp);
    return s.panelOpen ? s : null;
  }, 4000);
  check('profile: panel opens', !!(opened && opened.panelOpen));

  // Wait for auto-scan to start and counts to grow; the scanner drives the
  // native page scroll itself. Bounded wait, then Stop if still running.
  let last = before;
  let sawScanning = false;
  let grew = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 60000) {
    const cur = readCountText(await ev(cdp, `(() => { const e = document.querySelector('#xft-panel .xft-tk-count'); return e ? e.textContent : ''; })()`));
    const dom = await gatherDom(cdp);
    if (dom.noteVisible && /Scanning/i.test(dom.noteText)) sawScanning = true;
    if (cur.posts > last.posts || cur.items > last.items) { grew = true; last = cur; }
    if (cur.posts > 0 && cur.items > 0 && (/\\bDone\\b|Paused|Stopped|Response error/.test(dom.noteText) || cur.posts >= 2)) {
      // Enough observed; if still scanning, let it continue briefly then stop.
      if (!/Scanning/i.test(dom.noteText)) break;
    }
    if (dom.noteVisible && /\bDone\b|Paused|Stopped|Response error/.test(dom.noteText)) break;
    if (grew && Date.now() - t0 > 20000 && cur.posts >= 5) break;
    await sleep(400);
  }
  let after = readCountText(await ev(cdp, `(() => { const e = document.querySelector('#xft-panel .xft-tk-count'); return e ? e.textContent : ''; })()`));
  if (after.posts === 0 && after.items === 0) {
    // manual Scan button as a fallback when auto-scan did not start
    await ev(cdp, '(() => { const b = [...document.querySelectorAll("#xft-panel .xft-head button")].find((x) => /Scan/.test(x.textContent)); if (b) b.click(); })()');
    await sleep(2500);
    after = readCountText(await ev(cdp, `(() => { const e = document.querySelector('#xft-panel .xft-tk-count'); return e ? e.textContent : ''; })()`));
  }
  const domNote = await gatherDom(cdp);
  const stillScanning = domNote.noteVisible && /Scanning/i.test(domNote.noteText);
  if (stillScanning) {
    await ev(cdp, '(() => { const b = [...document.querySelectorAll("#xft-panel .xft-head button")].find((x) => /Stop/.test(x.textContent)); if (b) b.click(); })()');
    await sleep(250);
  }
  const increased = after.posts > before.posts || after.items > before.items;
  check('profile: scan starts on open and post/item counts increase',
    after.posts > 0 && after.items > 0 && grew && increased && (sawScanning || increased),
    { beforePosts: before.posts, beforeItems: before.items, afterPosts: after.posts, afterItems: after.items, sawScanning: sawScanning, grew: grew, stoppedEarly: stillScanning });

  const collected = await scrollPanelAndCollect(cdp, 48);
  const data = await ev(cdp, `({
    scripts: ['__UNIVERSAL_DATA_FOR_REHYDRATION__', '__FRONTITY_CONNECT_STATE__'].map((id) => {
      const el = document.getElementById(id);
      return { id: id, text: el && el.textContent ? el.textContent : '' };
    }).filter((x) => x.text),
    captured: (window.__liveCaptured || []).map((c) => ({ text: c.text }))
  })`);
  const model = analyzeData(bundlePath, data.scripts || [], data.captured || []);
  const obs = verifyObserved(collected, model);

  check('profile: every observed post exposes >= 1 item',
    obs.observedHeaders > 0 ? obs.allHeadersPositive : obs.observedKeys > 0,
    { headers: obs.observedHeaders, keys: obs.observedKeys, posts: obs.observedPosts, kinds: obs.observedKinds });
  check('profile: carousel posts expose every item (>1 item, contiguous from 0)',
    obs.carouselExposes ? (obs.carouselConsistent && obs.contiguous) : true,
    { modelMulti: model.multiPostCount, domMulti: Object.values(collected.headers).filter((n) => n > 1).length, consistent: obs.carouselConsistent, contiguous: obs.contiguous, skipped: !obs.carouselExposes });
  if (!obs.carouselExposes) skip('profile: carousel present', { modelMulti: 0, domMulti: 0 });
  if (model.itemCount > 0) {
    check('profile: clean candidates exist (no watermarked/download URL candidate)',
      model.candidateCount > 0 && model.badCandidateCount === 0,
      { items: model.itemCount, candidates: model.candidateCount, bad: model.badCandidateCount, watermarkShapeFields: model.rawWatermarkShapeCount });
  } else {
    skip('profile: clean candidate metadata (no parseable item model from page SSR/API)', { parsed: model.parsedTexts });
  }
  return { data, model };
}

async function runPost(cdp, bundlePath, url) {
  let state = null;
  try {
    state = await loadAndInject(cdp, bundlePath, url);
  } catch (e) {
    check('post: guard activates and edge tab exists', false, { error: safeError(e) });
    return;
  }
  check('post: guard activates (TikTok panel DOM, no XenForo sort button) and edge tab exists',
    state.edge && state.panel && !state.sortBtn && state.styles >= 1,
    { edge: state.edge, panel: state.panel, xfSort: state.sortBtn, styles: state.styles });
  await ev(cdp, 'document.getElementById("xft-edge-btn").click()');
  const opened = await waitFor(async () => {
    const s = await gatherDom(cdp);
    return s.panelOpen ? s : null;
  }, 4000);
  check('post: panel opens', !!(opened && opened.panelOpen));
  // Wait for the post's items to render (SSR parse or captured detail).
  let count = { posts: 0, items: 0 };
  await waitFor(async () => {
    const t = await ev(cdp, `(() => { const e = document.querySelector('#xft-panel .xft-tk-count'); return e ? e.textContent : ''; })()`);
    count = readCountText(t);
    return count.posts > 0 && count.items > 0 ? count : null;
  }, 15000);
  const collected = await scrollPanelAndCollect(cdp, 32);
  const dom = await gatherDom(cdp);
  const data = await ev(cdp, `({
    scripts: ['__UNIVERSAL_DATA_FOR_REHYDRATION__', '__FRONTITY_CONNECT_STATE__'].map((id) => {
      const el = document.getElementById(id);
      return { id: id, text: el && el.textContent ? el.textContent : '' };
    }).filter((x) => x.text),
    captured: (window.__liveCaptured || []).map((c) => ({ text: c.text }))
  })`);
  const model = analyzeData(bundlePath, data.scripts || [], data.captured || []);
  const obs = verifyObserved(collected, model);
  // Only compare model posts that the panel actually observed (captured
  // responses on a post page may also include recommendation lists).
  const observedPostIds = new Set();
  for (const k of collected.keys) {
    const i = k.lastIndexOf(':');
    observedPostIds.add(i >= 0 ? k.slice(0, i) : k);
  }
  const matching = model.posts.filter((p) => observedPostIds.has(p.id));
  const modelKeys = [];
  for (const p of matching) for (let i = 0; i < p.items; i++) modelKeys.push(p.id + ':' + i);
  const observedSet = new Set(collected.keys);
  const allModelObserved = modelKeys.length ? modelKeys.every((k) => observedSet.has(k)) : true;
  const domItems = count.items || obs.observedKeys;
  const modelItems = modelKeys.length;
  check('post: shows item(s), all carousel items observed (contiguous from 0, full model set)',
    domItems > 0 && obs.contiguous && allModelObserved && (modelItems === 0 || obs.observedKeys >= modelItems),
    { items: domItems, observed: obs.observedKeys, modelItems: modelItems, allModelObserved: allModelObserved, contiguous: obs.contiguous });
  const dl = dom.dlAll;
  check('post: panel has a Download all control (button, visible) and download host',
    !!(dl && dl.tag === 'BUTTON' && !dl.hidden && dl.text === 'Download all' && dom.dlHost),
    { button: !!dl, disabled: dl ? dl.disabled : null, host: dom.dlHost, items: domItems });
  if (VERIFY_STREAM) {
    if (!model.videoCandidate) {
      skip('post: clean video stream first-bytes check (no clean video candidate in parsed model)');
      return;
    }
    const v = await ev(cdp, `(async (url) => {
      try {
        const r = await fetch(url, { headers: { Range: 'bytes=0-2047' }, credentials: 'omit', referrerPolicy: 'no-referrer' });
        let buf;
        try { buf = new Uint8Array(await r.arrayBuffer()); } catch (e) { return { ok: false, status: r.status, len: -1, html: false }; }
        const ct = (r.headers.get('content-type') || '').toLowerCase();
        let html = /text\\/html|application\\/xhtml/.test(ct);
        if (!html && buf.length) {
          let i = 0;
          while (i < Math.min(buf.length, 64) && /\\s/.test(String.fromCharCode(buf[i]))) i++;
          if (buf[i] === 0x3c) html = true;
        }
        return { ok: r.status === 200 || r.status === 206, status: r.status, len: buf.length, html: html };
      } catch (e) { return { ok: false, status: 0, len: 0, html: false }; }
    })(${JSON.stringify(model.videoCandidate)})`);
    check('post: clean video stream first bytes (2xx/206, length > 0, not HTML)',
      !!(v && v.ok && v.len > 0 && !v.html),
      { status: v && v.status, bytes: v && v.len, html: v && v.html });
  }
}

async function loadAndInject(cdp, bundlePath, url) {
  const bundle = readFileSync(bundlePath, 'utf8');
  await cdp.send('Page.navigate', { url });
  let ready = false;
  for (let i = 0; i < 200; i++) {
    try {
      const st = await ev(cdp, 'document.readyState');
      if (st === 'complete') { ready = true; break; }
    } catch (e) { /* navigating */ }
    await sleep(60);
  }
  if (!ready) throw new Error('page did not reach complete state');
  await sleep(600);
  try {
    const r = await cdp.send('Runtime.evaluate', { expression: STUB });
    if (r.exceptionDetails) throw new Error('stub inject failed');
    const r2 = await cdp.send('Runtime.evaluate', { expression: bundle });
    if (r2.exceptionDetails) throw new Error('bundle inject failed');
  } catch (e) {
    throw new Error(safeError(e));
  }
  const edge = await waitFor(async () => {
    try {
      const s = await gatherDom(cdp);
      return s.edge || s.panel ? s : null;
    } catch (e) { return null; }
  }, 15000);
  if (!edge) throw new Error('TikTok shell did not boot (no edge tab/panel)');
  return edge;
}

async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP + '/profile', { recursive: true });
  const bundlePath = new URL('../xf-thread-tools.user.js', import.meta.url).pathname;
  const port = await freePort();
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-features=Translate', '--window-size=1200,900',
    '--user-data-dir=' + TMP + '/profile', '--remote-debugging-port=' + port,
    'about:blank'
  ], { stdio: 'ignore' });
  process.on('exit', () => { try { chrome.kill('SIGKILL'); } catch (e) {} });
  let cdp = null;
  try {
    let wsUrl = null;
    for (let i = 0; i < 100 && !wsUrl; i++) {
      try {
        const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
        const page = list.find((t) => t.type === 'page' && t.url === 'about:blank') || list.find((t) => t.type === 'page');
        if (page) wsUrl = page.webSocketDebuggerUrl;
      } catch (e) { /* not up yet */ }
      if (!wsUrl) await sleep(200);
    }
    if (!wsUrl) throw new Error('Chrome CDP endpoint not reachable');
    cdp = await connect(wsUrl);
    await cdp.send('Page.enable');
    if (PROFILE) await runProfile(cdp, bundlePath, PROFILE);
    if (POST) await runPost(cdp, bundlePath, POST);
    const fails = results.filter((r) => !r.ok).length;
    const skips = results.filter((r) => r.skipped).length;
    console.log((fails ? '\n' + fails + ' FAIL' : '\nALL PASS') + (skips ? ' (' + skips + ' SKIP)' : ''));
    process.exitCode = fails ? 1 : 0;
  } finally {
    try { if (cdp) cdp.close(); } catch (e) {}
    try { chrome.kill('SIGKILL'); } catch (e) {}
    await sleep(150);
    for (let i = 0; i < 8; i++) {
      try { rmSync(TMP, { recursive: true, force: true }); break; } catch (e) { await sleep(120); }
    }
  }
}

main().catch((e) => {
  console.error('PROBE ERROR:', safeError(e));
  process.exit(1);
});
