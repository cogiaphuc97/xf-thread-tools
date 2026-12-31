// Neutral local fixture server for the TikTok web probes (SPEC-T3, read-only to T4/T5/T6).
// Zero dependencies. Serves synthetic profile/post/embed/short pages, a page-world
// pagination script (native fetch/XHR triggered by scrolling near the bottom), detail
// pages, and ranged media endpoints. No real hostnames; every URL is built from the
// ephemeral 127.0.0.1 origin at runtime.
import http from 'node:http';

export const TK_FIXTURE_MEDIA_SIZE = 4096;

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

// Deterministic bytes per media path (T5/T6 can compare zip contents with this).
export function tkFixtureMediaBytes(id, name, size) {
  const n = Number.isFinite(Number(size)) && Number(size) > 0 ? Math.floor(Number(size)) : TK_FIXTURE_MEDIA_SIZE;
  const seed = hashSeed(String(id) + '/' + String(name));
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (seed + Math.imul(i, 31) + ((i * 17) & 0xff)) & 0xff;
  return out;
}

function defaultDefs(total) {
  const n = Number.isFinite(Number(total)) && Number(total) > 0 ? Math.floor(Number(total)) : 6;
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({
      id: '7' + String(i + 1).padStart(18, '0'),
      type: i % 2 === 0 ? 'video' : 'photo',
      images: 3
    });
  }
  return out;
}

function normalizeDefs(posts, total) {
  if (!Array.isArray(posts) || !posts.length) return defaultDefs(total);
  return posts.map((p, i) => {
    if (typeof p === 'string' || typeof p === 'number') {
      return { id: String(p), type: i % 2 === 0 ? 'video' : 'photo', images: 3 };
    }
    const id = String(p.id);
    const type = p.type || (p.imagePost ? 'photo' : 'video');
    const imgs = p.images !== undefined ? Number(p.images) : (p.imagePost && Array.isArray(p.imagePost.images) ? p.imagePost.images.length : 3);
    return { id, type, images: Number.isFinite(imgs) && imgs > 0 ? Math.floor(imgs) : 3 };
  });
}

function buildPost(def, origin, handle) {
  const id = def.id;
  const base = origin + '/media/' + id + '/';
  if (def.type === 'photo') {
    const n = def.images || 3;
    const images = [];
    for (let i = 0; i < n; i++) {
      images.push({
        imageURL: {
          width: 1080 + i,
          height: 1350 + i,
          urlList: [base + 'img' + i + '-orig.jpg', base + 'img' + i + '-mid.jpg']
        }
      });
    }
    return {
      id: id,
      createTime: 1700000000 + (hashSeed(id) % 1000),
      author: { uniqueId: handle },
      desc: 'synthetic caption not for storage',
      imagePost: {
        cover: { imageURL: { urlList: [base + 'cover.jpg'] } },
        images: images
      }
    };
  }
  return {
    id: id,
    createTime: 1700000000 + (hashSeed(id) % 1000),
    author: { uniqueId: handle },
    desc: 'synthetic caption not for storage',
    video: {
      width: 1080,
      height: 1920,
      originCover: base + 'cover.jpg',
      cover: base + 'cover.jpg',
      playAddr: base + 'play.mp4',
      downloadAddr: base + 'watermark.mp4',
      bitrateInfo: [
        { Bitrate: 1800000, CodecType: 'h264', PlayAddr: { Width: 1080, Height: 1920, DataSize: 120000, UrlList: [base + '1080-h264.mp4'] } },
        { Bitrate: 900000, CodecType: 'h264', PlayAddr: { Width: 540, Height: 960, DataSize: 60000, UrlList: [base + '540-h264.mp4'] } },
        { Bitrate: 1800000, CodecType: 'h265', PlayAddr: { Width: 1080, Height: 1920, DataSize: 110000, UrlList: [base + '1080-h265.mp4'] } }
      ]
    }
  };
}

function escapeScriptJson(s) {
  return String(s).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

function gateBody(mode) {
  if (mode === 'login') return { statusCode: 0, redirectedToLogin: true, kind: 'login', itemList: [], hasMore: false };
  if (mode === 'private') return { statusCode: 0, kind: 'private', private: true, itemList: [], hasMore: false };
  if (mode === 'rate') return { statusCode: 0, kind: 'rate', rateLimited: true, itemList: [], hasMore: false };
  if (mode === 'challenge') return { statusCode: 0, kind: 'challenge', challenge: true, itemList: [], hasMore: false };
  if (mode === 'empty') return { statusCode: 0, itemList: [], hasMore: false, cursor: '' };
  return null;
}

const PAGE_SCRIPT = `
(function () {
  var cfg = window.__tkFixtureConfig || {};
  var handle = cfg.handle || '';
  var defaultTransport = cfg.defaultTransport || 'fetch';
  var pageTransports = cfg.pageTransports || {};
  var nextPage = 2;
  var loading = false;
  var done = false;
  var lastResult = null;
  var log = [];
  function pickTransport(page) {
    if (pageTransports[page]) return pageTransports[page];
    if (defaultTransport === 'mixed') return page % 2 === 0 ? 'fetch' : 'xhr';
    return defaultTransport === 'xhr' ? 'xhr' : 'fetch';
  }
  function isGated(j) {
    if (!j || typeof j !== 'object') return false;
    if (j.redirectedToLogin === true || j.redirected_to_login === true) return true;
    if (j.kind === 'login' || j.kind === 'private' || j.kind === 'rate' || j.kind === 'challenge') return true;
    if (j.private === true || j.challenge === true || j.rateLimited === true || j.loginRequired === true) return true;
    return false;
  }
  function addCards(list) {
    var grid = document.querySelector('.tk-grid');
    if (!grid || !Array.isArray(list)) return;
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (!it || it.id === undefined || it.id === null) continue;
      var id = String(it.id);
      if (document.querySelector('a[data-post-id="' + id + '"]')) continue;
      var kind = it.imagePost ? 'photo' : 'video';
      var a = document.createElement('a');
      a.className = 'tk-card';
      a.setAttribute('data-post-id', id);
      a.setAttribute('href', '/@' + encodeURIComponent(handle) + '/' + kind + '/' + id);
      a.textContent = 'post ' + id;
      grid.appendChild(a);
    }
  }
  function handleResult(page, transport, status, text) {
    loading = false;
    var json = null;
    try { json = JSON.parse(text); } catch (e) { json = null; }
    var entry = { page: page, transport: transport, status: status, text: text, json: json };
    lastResult = entry;
    log.push({ page: page, transport: transport, status: status });
    if (status >= 200 && status < 300 && json && !isGated(json)) {
      if (Array.isArray(json.itemList)) addCards(json.itemList);
      if (json.hasMore === false) done = true;
      else nextPage = page + 1;
      if (json.hasMore === true) nextPage = page + 1;
      if (json.hasMore === undefined) nextPage = page + 1;
    }
    window.dispatchEvent(new CustomEvent('tk-fixture-result'));
  }
  function loadNext() {
    if (loading || done) return;
    loading = true;
    var page = nextPage;
    var transport = pickTransport(page);
    var url = '/api/item-list?handle=' + encodeURIComponent(handle) + '&page=' + encodeURIComponent(page) + '&via=' + encodeURIComponent(transport);
    if (transport === 'xhr') {
      var x = new XMLHttpRequest();
      x.open('GET', url, true);
      x.onload = function () { handleResult(page, transport, x.status, x.responseText || ''); };
      x.onerror = function () { loading = false; log.push({ page: page, transport: transport, error: true }); window.dispatchEvent(new CustomEvent('tk-fixture-result')); };
      x.send();
    } else {
      window.fetch(url, { headers: { accept: 'application/json' } }).then(function (r) {
        return r.text().then(function (text) { return { status: r.status, text: text }; });
      }).then(function (res) {
        handleResult(page, transport, res.status, res.text);
      }).catch(function () {
        loading = false;
        log.push({ page: page, transport: transport, error: true });
        window.dispatchEvent(new CustomEvent('tk-fixture-result'));
      });
    }
  }
  function nearBottom() {
    var y = window.scrollY || document.documentElement.scrollTop || (document.body && document.body.scrollTop) || 0;
    var h = Math.max(document.documentElement.scrollHeight || 0, document.body ? document.body.scrollHeight : 0);
    return (window.innerHeight || 800) + y >= h - 450;
  }
  function onScroll() { if (nearBottom()) loadNext(); }
  window.addEventListener('scroll', onScroll, { passive: true });
  document.addEventListener('scroll', onScroll, true);
  function rawRequest(url, transport) {
    var t = transport === 'xhr' ? 'xhr' : 'fetch';
    if (t === 'xhr') {
      return new Promise(function (resolve, reject) {
        var x = new XMLHttpRequest();
        x.open('GET', url, true);
        x.onload = function () {
          var json = null;
          try { json = JSON.parse(x.responseText || ''); } catch (e) { json = null; }
          var ct = '';
          try { ct = x.getResponseHeader('content-type') || ''; } catch (e) {}
          resolve({ status: x.status, ok: x.status >= 200 && x.status < 300, text: x.responseText || '', json: json, contentType: ct, transport: t });
        };
        x.onerror = function () { reject(new Error('xhr error')); };
        x.send();
      });
    }
    return window.fetch(url, { headers: { accept: 'application/json' } }).then(function (r) {
      return r.text().then(function (text) {
        var json = null;
        try { json = JSON.parse(text); } catch (e) { json = null; }
        return { status: r.status, ok: r.ok, text: text, json: json, contentType: r.headers.get('content-type') || '', transport: t };
      });
    });
  }
  window.__tkFixture = {
    state: function () { return { nextPage: nextPage, loading: loading, done: done, last: lastResult, log: log.slice() }; },
    request: rawRequest,
    resetPager: function () { nextPage = 2; loading = false; done = false; lastResult = null; log = []; },
    checkScroll: onScroll
  };
})();
`;

export async function startTkFixture(options = {}) {
  const cfg = Object.assign({
    handle: 'demo_user',
    posts: null,
    totalPosts: 6,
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
    shortToken: 'short_abc123',
    shortPostId: null,
    apiDelayMs: null,
    mediaSize: TK_FIXTURE_MEDIA_SIZE
  }, options || {});
  cfg.pageSize = Number.isFinite(Number(cfg.pageSize)) && Number(cfg.pageSize) > 0 ? Math.floor(Number(cfg.pageSize)) : 2;
  cfg.ssrCount = Number.isFinite(Number(cfg.ssrCount)) && Number(cfg.ssrCount) >= 0 ? Math.floor(Number(cfg.ssrCount)) : 1;
  const defs = normalizeDefs(cfg.posts, cfg.totalPosts);
  const defById = new Map(defs.map((d) => [d.id, d]));
  const stats = {
    hits: [],
    api: [],
    detail: [],
    media: [],
    apiHits: 0,
    detailHits: 0,
    mediaHits: 0,
    postPages: 0,
    profilePages: 0,
    embedPages: 0,
    shortRedirects: 0
  };
  const sockets = new Set();
  const timers = new Set();
  const stalled = new Set();
  let origin = '';
  let server = null;

  function resetStats() {
    stats.hits = [];
    stats.api = [];
    stats.detail = [];
    stats.media = [];
    stats.apiHits = 0;
    stats.detailHits = 0;
    stats.mediaHits = 0;
    stats.postPages = 0;
    stats.profilePages = 0;
    stats.embedPages = 0;
    stats.shortRedirects = 0;
  }

  function statsSnapshot() {
    return {
      hits: stats.hits.map((h) => Object.assign({}, h)),
      api: stats.api.map((h) => Object.assign({}, h)),
      detail: stats.detail.map((h) => Object.assign({}, h)),
      media: stats.media.map((h) => Object.assign({}, h)),
      apiHits: stats.apiHits,
      detailHits: stats.detailHits,
      mediaHits: stats.mediaHits,
      postPages: stats.postPages,
      profilePages: stats.profilePages,
      embedPages: stats.embedPages,
      shortRedirects: stats.shortRedirects
    };
  }

  function hasMoreAfter(end) {
    if (cfg.hasMore === true) return true;
    if (cfg.hasMore === false) return false;
    return end < defs.length;
  }

  function pageMode(page) {
    if (cfg.pageModes && Object.prototype.hasOwnProperty.call(cfg.pageModes, page)) return cfg.pageModes[page];
    return cfg.mode || 'ok';
  }

  function detailModeFor(id) {
    if (cfg.detailModes && Object.prototype.hasOwnProperty.call(cfg.detailModes, id)) return cfg.detailModes[id];
    return cfg.detailMode || 'ok';
  }

  function mediaModeFor(id, name) {
    if (cfg.mediaModes) {
      const keyFull = '/media/' + id + '/' + name;
      const keyPair = id + '/' + name;
      if (Object.prototype.hasOwnProperty.call(cfg.mediaModes, keyFull)) return cfg.mediaModes[keyFull];
      if (Object.prototype.hasOwnProperty.call(cfg.mediaModes, keyPair)) return cfg.mediaModes[keyPair];
      if (Object.prototype.hasOwnProperty.call(cfg.mediaModes, name)) return cfg.mediaModes[name];
    }
    return cfg.mediaMode || 'ok';
  }

  function delayFor(page) {
    const d = cfg.apiDelayMs;
    if (typeof d === 'number') return Math.max(0, d);
    if (d && typeof d === 'object' && d[page] !== undefined) return Math.max(0, Number(d[page]) || 0);
    return 0;
  }

  function htmlShell(title, head, body, extraScript) {
    return '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>' + title + '</title>' +
      '<style>html,body{margin:0;padding:0}body{font-family:sans-serif}' +
      '.tk-wrap{min-height:1650px;padding:16px}.tk-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}' +
      '.tk-card{display:block;height:520px;box-sizing:border-box;border:1px solid #888;background:#eee;padding:8px;text-decoration:none;color:#111}' +
      '.tk-login-overlay{position:fixed;inset:0;z-index:5;background:rgba(0,0,0,.5)}' +
      '.tk-login-dialog{margin:12vh auto;width:320px;background:#fff;padding:16px;border-radius:8px}</style>' +
      (head || '') + '</head><body>' + body + (extraScript || '') + '</body></html>';
  }

  function profileHtml() {
    const page1 = defs.slice(0, cfg.ssrCount);
    const ssrList = cfg.ssrItems === false ? [] : page1.map((d) => buildPost(d, origin, cfg.handle));
    const ssrHasMore = cfg.ssrItems === false ? false : hasMoreAfter(cfg.ssrCount);
    let itemScope = { statusCode: 0, itemList: ssrList, hasMore: ssrHasMore, cursor: cfg.ssrItems === false ? '' : 'cursor_1' };
    if (cfg.omitHasMore) delete itemScope.hasMore;
    if (cfg.ssrMode && cfg.ssrMode !== 'ok') {
      const gate = gateBody(cfg.ssrMode);
      if (gate) itemScope = gate;
    }
    const ssrObj = {
      __DEFAULT_SCOPE__: {
        'webapp.user-detail': { statusCode: 0, userInfo: { user: { id: '9000000001', uniqueId: cfg.handle, secUid: 'sec_' + cfg.handle } } },
        'webapp.item-list': itemScope
      }
    };
    let linkCount = cfg.domLinksCount;
    if (linkCount === 'all') linkCount = defs.length;
    if (linkCount === null || linkCount === undefined) linkCount = cfg.pageSize;
    linkCount = Math.max(0, Math.min(defs.length, Math.floor(Number(linkCount) || 0)));
    const links = defs.slice(0, linkCount).map((d) => {
      const kind = d.type === 'photo' ? 'photo' : 'video';
      return '<a class="tk-card" data-post-id="' + d.id + '" href="/@' + encodeURIComponent(cfg.handle) + '/' + kind + '/' + d.id + '">post ' + d.id + '</a>';
    }).join('');
    const body = '<main class="tk-wrap"><div class="tk-grid">' + links + '</div></main>' +
      (cfg.loginModal ? '<div class="tk-login-overlay" data-xft-tk-login="1" role="dialog" aria-modal="true"><div class="tk-login-dialog"><form class="tk-login-form"><input name="username" autocomplete="off"><button type="submit">Log in</button></form></div></div>' : '');
    const head = cfg.marker === false ? '' :
      '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">' + escapeScriptJson(JSON.stringify(ssrObj)) + '</script>' +
      (cfg.extraSsrScript ? '<script id="__FRONTITY_CONNECT_STATE__" type="application/json">' + escapeScriptJson(JSON.stringify({ source: { data: { userInfo: { user: { id: '9000000002', uniqueId: cfg.handle } } } } })) + '</script>' : '');
    let extra = '';
    if (cfg.marker !== false) {
      const pageCfg = {
        handle: cfg.handle,
        defaultTransport: cfg.transport,
        pageTransports: cfg.pageTransports || {}
      };
      extra = '<script>window.__tkFixtureConfig = ' + escapeScriptJson(JSON.stringify(pageCfg)) + ';</script><script>' + PAGE_SCRIPT + '</script>';
    }
    return htmlShell('profile fixture', head, body, extra);
  }

  function detailHtml(def) {
    const item = buildPost(def, origin, cfg.handle);
    const ssrObj = {
      __DEFAULT_SCOPE__: {
        'webapp.video-detail': { statusCode: 0, itemInfo: { itemStruct: item } }
      }
    };
    const head = '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">' + escapeScriptJson(JSON.stringify(ssrObj)) + '</script>';
    const kind = def.type === 'photo' ? 'photo' : 'video';
    const body = '<main class="tk-wrap"><a class="tk-card" data-post-id="' + def.id + '" href="/@' + encodeURIComponent(cfg.handle) + '/' + kind + '/' + def.id + '">post ' + def.id + '</a></main>';
    return htmlShell('post fixture', head, body, '');
  }

  function embedHtml(def) {
    const item = buildPost(def, origin, cfg.handle);
    const state = { source: { data: { videoList: [item] } } };
    const head = '<script id="__FRONTITY_CONNECT_STATE__" type="application/json">' + escapeScriptJson(JSON.stringify(state)) + '</script>';
    return htmlShell('embed fixture', head, '<main class="tk-wrap"><div id="tk-embed"></div></main>', '');
  }

  function sendJson(res, status, obj) {
    if (res.writableEnded) return;
    const text = JSON.stringify(obj);
    try {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(text),
        'cache-control': 'no-store'
      });
      res.end(text);
    } catch (e) { /* client gone */ }
  }

  function sendText(res, status, type, text, extraHeaders) {
    if (res.writableEnded) return;
    try {
      res.writeHead(status, Object.assign({ 'content-type': type, 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store' }, extraHeaders || {}));
      res.end(text);
    } catch (e) { /* client gone */ }
  }

  function contentTypeFor(name) {
    if (/\.mp4$/i.test(name)) return 'video/mp4';
    if (/\.jpe?g$/i.test(name)) return 'image/jpeg';
    if (/\.png$/i.test(name)) return 'image/png';
    if (/\.webp$/i.test(name)) return 'image/webp';
    return 'application/octet-stream';
  }

  function serveMedia(req, res, id, name) {
    const mode = mediaModeFor(id, name);
    const rangeHeader = String(req.headers.range || '');
    const rec = { method: req.method, id: id, name: name, mode: mode, status: 0, range: rangeHeader, bytes: 0 };
    stats.media.push(rec);
    stats.mediaHits += 1;
    if (mode === 'stall') {
      rec.status = 0;
      stalled.add(res);
      res.on('close', () => stalled.delete(res));
      return;
    }
    if (mode === 'html') {
      const body = '<!doctype html><html><body>challenge page</body></html>';
      rec.status = 200;
      rec.bytes = Buffer.byteLength(body);
      sendText(res, 200, 'text/html; charset=utf-8', body, { 'accept-ranges': 'bytes' });
      return;
    }
    if (mode === '403' || mode === '429' || mode === '500') {
      const code = Number(mode);
      const body = 'mode ' + mode;
      rec.status = code;
      rec.bytes = Buffer.byteLength(body);
      sendText(res, code, 'text/plain; charset=utf-8', body);
      return;
    }
    const sizeCfg = cfg.mediaSize;
    const size = Number.isFinite(Number(sizeCfg)) && Number(sizeCfg) > 0 ? Math.floor(Number(sizeCfg)) : TK_FIXTURE_MEDIA_SIZE;
    const bytes = tkFixtureMediaBytes(id, name, size);
    const total = bytes.length;
    const headers = {
      'content-type': contentTypeFor(name),
      'accept-ranges': 'bytes',
      'cache-control': 'no-store'
    };
    const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (m && (m[1] !== '' || m[2] !== '')) {
      let start, end;
      if (m[1] === '') {
        const suffix = Number(m[2]);
        if (!Number.isFinite(suffix) || suffix <= 0) {
          rec.status = 416;
          sendText(res, 416, 'text/plain; charset=utf-8', 'range not satisfiable', { 'content-range': 'bytes */' + total });
          return;
        }
        start = Math.max(0, total - suffix);
        end = total - 1;
      } else {
        start = Number(m[1]);
        end = m[2] === '' ? total - 1 : Number(m[2]);
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
        rec.status = 416;
        sendText(res, 416, 'text/plain; charset=utf-8', 'range not satisfiable', { 'content-range': 'bytes */' + total });
        return;
      }
      end = Math.min(end, total - 1);
      const chunk = bytes.subarray(start, end + 1);
      headers['content-range'] = 'bytes ' + start + '-' + end + '/' + total;
      headers['content-length'] = chunk.length;
      rec.status = 206;
      rec.bytes = req.method === 'HEAD' ? 0 : chunk.length;
      try {
        res.writeHead(206, headers);
        res.end(req.method === 'HEAD' ? undefined : Buffer.from(chunk));
      } catch (e) {}
      return;
    }
    headers['content-length'] = total;
    rec.status = 200;
    rec.bytes = req.method === 'HEAD' ? 0 : total;
    try {
      res.writeHead(200, headers);
      res.end(req.method === 'HEAD' ? undefined : Buffer.from(bytes));
    } catch (e) {}
  }

  const serverHandler = (req, res) => {
    res.on('error', () => {});
    let url = null;
    try { url = new URL(req.url || '/', 'http://127.0.0.1'); } catch (e) { url = null; }
    if (!url) { try { res.writeHead(400); res.end('bad request'); } catch (e) {} return; }
    const rawPath = url.pathname;
    if (rawPath === '/favicon.ico') { try { res.writeHead(204); res.end(); } catch (e) {} return; }
    let pathname = rawPath;
    try { pathname = decodeURIComponent(rawPath); } catch (e) {}

    if (pathname === '/api/unrelated') {
      const status = Number(url.searchParams.get('status')) || 401;
      stats.hits.push({ path: pathname, method: req.method, status: status });
      sendJson(res, status, { ok: false, error: 'unrelated' });
      return;
    }

    if (pathname === '/api/large-json') {
      stats.hits.push({ path: pathname, method: req.method, status: 200 });
      try {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.write('{"statusCode":0,"itemList":[{"id":"7999999999999999999","imagePost":{"images":[{}]}}],"pad":"');
        const chunk = 'x'.repeat(64 * 1024);
        for (let i = 0; i < 72; i++) res.write(chunk);
        res.end('"}');
      } catch (e) { /* client gone */ }
      return;
    }

    if (pathname.indexOf('/api/item-list') === 0) {
      const page = Number(url.searchParams.get('page') || '2') || 2;
      const via = url.searchParams.get('via') || '';
      const mode = pageMode(page);
      const rec = { page: page, via: via, mode: mode, status: 0 };
      stats.hits.push({ path: pathname, method: req.method, status: 0 });
      stats.api.push(rec);
      stats.apiHits += 1;
      const respond = () => {
        if (mode === 'http500') {
          rec.status = 500;
          sendJson(res, 500, { statusCode: 500, statusMsg: 'fixture error', kind: 'error' });
          return;
        }
        const gate = gateBody(mode);
        if (gate) {
          rec.status = 200;
          sendJson(res, 200, gate);
          return;
        }
        if (mode === 'empty') {
          rec.status = 200;
          sendJson(res, 200, { statusCode: 0, itemList: [], hasMore: false, cursor: '' });
          return;
        }
        const offset = cfg.ssrCount + (page - 2) * cfg.pageSize;
        let chunk = defs.slice(offset, offset + cfg.pageSize);
        if (cfg.duplicate && offset > 0 && defs.length) {
          chunk = [defs[0]].concat(chunk);
        }
        let itemList;
        if (cfg.omitItemStruct) {
          itemList = chunk.map((d) => ({ id: d.id }));
        } else {
          itemList = chunk.map((d) => buildPost(d, origin, cfg.handle));
        }
        const hasMore = cfg.hasMore !== null && cfg.hasMore !== undefined ? !!cfg.hasMore : (offset + cfg.pageSize < defs.length);
        rec.status = 200;
        const body = { statusCode: 0, itemList: itemList, hasMore: hasMore, cursor: 'cursor_' + page };
        if (cfg.omitHasMore) delete body.hasMore;
        sendJson(res, 200, body);
      };
      const d = delayFor(page);
      if (d > 0) {
        const t = setTimeout(() => { timers.delete(t); respond(); }, d);
        timers.add(t);
      } else respond();
      return;
    }

    if (pathname.indexOf('/media/') === 0) {
      const m = /^\/media\/([^/]+)\/([^/]+)$/.exec(pathname);
      if (m) {
        stats.hits.push({ path: pathname, method: req.method, status: 0 });
        serveMedia(req, res, m[1], m[2]);
        return;
      }
      stats.hits.push({ path: pathname, method: req.method, status: 404 });
      sendText(res, 404, 'text/plain; charset=utf-8', 'not found');
      return;
    }

    const shortM = /^\/t\/([^/]+)\/?$/.exec(pathname);
    if (shortM) {
      stats.hits.push({ path: pathname, method: req.method, status: 302 });
      stats.shortRedirects += 1;
      const targetId = cfg.shortPostId || (defs[0] && defs[0].id);
      const target = defById.get(targetId) || defs[0];
      if (!target) { sendText(res, 404, 'text/plain; charset=utf-8', 'not found'); return; }
      const kind = target.type === 'photo' ? 'photo' : 'video';
      try {
        res.writeHead(302, { location: '/@' + encodeURIComponent(cfg.handle) + '/' + kind + '/' + target.id });
        res.end();
      } catch (e) {}
      return;
    }

    const embedM = /^\/embed\/v2\/(\d+)\/?$/.exec(pathname);
    if (embedM) {
      const def = defById.get(embedM[1]);
      stats.hits.push({ path: pathname, method: req.method, status: def ? 200 : 404 });
      stats.embedPages += 1;
      if (!def) { sendText(res, 404, 'text/plain; charset=utf-8', 'not found'); return; }
      sendText(res, 200, 'text/html; charset=utf-8', embedHtml(def));
      return;
    }

    const detailM = /^\/@([^/]+)\/(video|photo)\/(\d+)\/?$/.exec(pathname);
    if (detailM) {
      const id = detailM[3];
      const def = defById.get(id);
      const mode = detailModeFor(id);
      const rec = { id: id, mode: mode, status: 0 };
      stats.detail.push(rec);
      stats.detailHits += 1;
      stats.postPages += 1;
      if (!def) {
        rec.status = 404;
        stats.hits.push({ path: pathname, method: req.method, status: 404 });
        sendText(res, 404, 'text/plain; charset=utf-8', 'not found');
        return;
      }
      if (mode === 'rate') { rec.status = 429; stats.hits.push({ path: pathname, method: req.method, status: 429 }); sendJson(res, 429, { kind: 'rate', rateLimited: true }); return; }
      if (mode === 'login') { rec.status = 401; stats.hits.push({ path: pathname, method: req.method, status: 401 }); sendJson(res, 401, { kind: 'login', redirectedToLogin: true }); return; }
      if (mode === 'challenge') { rec.status = 403; stats.hits.push({ path: pathname, method: req.method, status: 403 }); sendJson(res, 403, { kind: 'challenge', challenge: true }); return; }
      if (mode === 'private') { rec.status = 403; stats.hits.push({ path: pathname, method: req.method, status: 403 }); sendJson(res, 403, { kind: 'private', private: true }); return; }
      if (mode === 'http500') { rec.status = 500; stats.hits.push({ path: pathname, method: req.method, status: 500 }); sendJson(res, 500, { statusCode: 500 }); return; }
      rec.status = 200;
      stats.hits.push({ path: pathname, method: req.method, status: 200 });
      sendText(res, 200, 'text/html; charset=utf-8', detailHtml(def));
      return;
    }

    const profileM = /^\/@([^/]+)\/?$/.exec(pathname);
    if (profileM) {
      stats.hits.push({ path: pathname, method: req.method, status: 200 });
      stats.profilePages += 1;
      sendText(res, 200, 'text/html; charset=utf-8', profileHtml());
      return;
    }

    stats.hits.push({ path: pathname, method: req.method, status: 404 });
    sendText(res, 404, 'text/plain; charset=utf-8', 'not found');
  };

  server = http.createServer(serverHandler);
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  const port = await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
  origin = 'http://127.0.0.1:' + port;

  return {
    url: origin,
    origin: origin,
    port: port,
    handle: cfg.handle,
    posts: defs.map((d) => ({ id: d.id, type: d.type, images: d.images })),
    stats: statsSnapshot,
    reset: resetStats,
    setMode: (patch) => { if (patch && typeof patch === 'object') Object.assign(cfg, patch); },
    config: () => Object.assign({}, cfg),
    close: () => new Promise((resolve) => {
      for (const t of timers) { try { clearTimeout(t); } catch (e) {} }
      timers.clear();
      for (const r of stalled) { try { r.destroy(); } catch (e) {} }
      stalled.clear();
      for (const s of sockets) { try { s.destroy(); } catch (e) {} }
      sockets.clear();
      try { server.close(() => resolve()); } catch (e) { resolve(); }
    })
  };
}
