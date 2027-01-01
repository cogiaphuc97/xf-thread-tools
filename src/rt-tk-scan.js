// rt-tk-scan: TikTok web response capture and profile scanner (SPEC-T3).
// Declarations/state only at fragment top level; DOM/network work happens when
// tkInitScan() / tkScanStart() are called by the TikTok boot layer.

const tkHub = {
  route: { kind: 'other', handle: '', postId: '', mediaKind: '', token: '' },
  profile: { handle: '', secUid: '' },
  posts: new Map(),
  order: [],
  scan: {
    state: 'idle',
    notice: '',
    errorKind: '',
    scannedPosts: 0,
    scannedItems: 0,
    hasMore: true,
    hasMoreSeen: false,
    capReached: false
  },
  version: 0
};

let tkScanInited = false;
let tkScanGen = 0;
let tkScanTimer = 0;
let tkScanSession = null;
let tkScanMaxPosts = 0;
let tkScanRouteKeyCur = '';
let tkScanWatchStarted = false;
let tkScanWatchTimer = 0;
let tkScanPopHandler = null;
const tkScanListeners = new Set();

const TK_SCAN_JSON_MAX = 4 * 1024 * 1024;
const TK_SCAN_STEP_MS = 650;
const TK_SCAN_WAIT_MS = 4000;
const TK_SCAN_SETTLE_MS = 250;
const TK_SCAN_FALLBACK_DELAY_MS = 1200;
const TK_SCAN_FALLBACK_MAX = 200;
const TK_SCAN_DEADLINE_MS = 10 * 60 * 1000;
const TK_SCAN_FALLBACK_DEADLINE_MS = 5 * 60 * 1000;
let tkScanDeadlineMs = TK_SCAN_DEADLINE_MS;
let tkScanFallbackDeadlineMs = TK_SCAN_FALLBACK_DEADLINE_MS;
const TK_SCAN_NOTICES = {
  login: 'Login required for this content',
  private: 'Private content',
  challenge: 'Verification challenge — open the page and retry',
  rate: 'Rate limited — try again shortly',
  error: 'Response error — try again'
};

function tkScanIsObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function tkScanCopyRoute(r) {
  return {
    kind: (r && r.kind) || 'other',
    handle: (r && r.handle) || '',
    postId: (r && r.postId) || '',
    mediaKind: (r && r.mediaKind) || '',
    token: (r && r.token) || ''
  };
}

function tkScanReadRoute() {
  try {
    if (typeof location !== 'undefined' && location) return tkRouteInfo(location);
  } catch (e) { /* ignore */ }
  return { kind: 'other', handle: '', postId: '', mediaKind: '', token: '' };
}

function tkScanRouteKey(r) {
  const x = r || {};
  return [x.kind || '', x.handle || '', x.postId || '', x.mediaKind || '', x.token || ''].join('|');
}

function tkHubEmit() {
  tkHub.version += 1;
  const list = Array.from(tkScanListeners);
  for (let i = 0; i < list.length; i++) {
    try { list[i](tkScanSnapshot()); } catch (e) { /* listener isolated */ }
  }
}

function tkHubSubscribe(fn) {
  if (typeof fn !== 'function') return function () {};
  tkScanListeners.add(fn);
  return function () { tkScanListeners.delete(fn); };
}

function tkScanSnapshot() {
  const snap = {
    route: tkScanCopyRoute(tkHub.route),
    profile: { handle: tkHub.profile.handle, secUid: tkHub.profile.secUid },
    order: tkHub.order.slice(),
    scan: Object.assign({}, tkHub.scan),
    version: tkHub.version
  };
  try {
    Object.defineProperty(snap, 'posts', { enumerable: true, get: function () { return tkHub.posts; } });
  } catch (e) { snap.posts = tkHub.posts; }
  return snap;
}

function tkScanSyncCounts() {
  const arr = [];
  for (let i = 0; i < tkHub.order.length; i++) {
    const p = tkHub.posts.get(tkHub.order[i]);
    if (p) arr.push(p);
  }
  const flat = tkFlattenItems(arr);
  tkHub.scan.scannedPosts = arr.length;
  tkHub.scan.scannedItems = flat.items.length;
  return { posts: arr, flat: flat };
}

function tkScanPostSig(p) {
  if (!p) return '';
  const parts = [p.id, p.handle || '', String(p.createTime || 0)];
  const items = Array.isArray(p.items) ? p.items : [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i] || {};
    const cands = Array.isArray(it.candidates) ? it.candidates : [];
    parts.push([it.key || '', it.kind || '', it.poster || '', String(it.width || 0), String(it.height || 0), String(it.hasCleanSource), cands.length].join(','));
    for (let j = 0; j < cands.length; j++) parts.push((cands[j] && cands[j].url) || '');
  }
  return parts.join('|');
}

function tkScanPostsSig(list) {
  return list.map(tkScanPostSig).join('\n');
}

function tkScanApplyPosts(incoming, meta) {
  if (!Array.isArray(incoming) || !incoming.length) return false;
  const existing = [];
  for (let i = 0; i < tkHub.order.length; i++) {
    const p = tkHub.posts.get(tkHub.order[i]);
    if (p) existing.push(p);
  }
  const beforeSig = tkScanPostsSig(existing);
  let merged = tkMergePosts(existing, incoming);
  if (tkScanMaxPosts > 0 && merged.length > tkScanMaxPosts) {
    merged = merged.slice(0, tkScanMaxPosts);
  }
  tkHub.posts.clear();
  tkHub.order = [];
  for (let i = 0; i < merged.length; i++) {
    const p = merged[i];
    if (!p || p.id === undefined || p.id === null) continue;
    const id = String(p.id);
    tkHub.posts.set(id, p);
    tkHub.order.push(id);
  }
  tkScanSyncCounts();
  return tkScanPostsSig(merged) !== beforeSig;
}

function tkScanUpdateProfile(user, handleHint) {
  let changed = false;
  if (handleHint && !tkHub.profile.handle) {
    tkHub.profile.handle = String(handleHint);
    changed = true;
  }
  if (user && typeof user === 'object') {
    const h = String(user.handle || '').replace(/^@+/, '').trim();
    const sec = String(user.secUid || '');
    if (h && !tkHub.profile.handle) { tkHub.profile.handle = h; changed = true; }
    if (sec && tkHub.profile.secUid !== sec) { tkHub.profile.secUid = sec; changed = true; }
  }
  return changed;
}

function tkScanDomPostDefs() {
  const out = [];
  if (typeof document === 'undefined') return out;
  const seen = new Set();
  let anchors;
  try { anchors = document.querySelectorAll('a[href]'); } catch (e) { return out; }
  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i];
    let href = '';
    try { href = a.getAttribute('href') || ''; } catch (e) { continue; }
    if (!href) continue;
    let u;
    try {
      if (typeof location === 'undefined' || !location) continue;
      u = new URL(href, location.href);
    } catch (e) { continue; }
    const info = tkRouteInfo({ pathname: u.pathname });
    if (info.kind !== 'post' || !info.postId) continue;
    if (seen.has(info.postId)) continue;
    seen.add(info.postId);
    out.push({
      id: info.postId,
      handle: info.handle || tkHub.route.handle || '',
      createTime: 0,
      mediaKind: info.mediaKind || '',
      items: []
    });
  }
  return out;
}

function tkScanAddPlaceholders() {
  const list = tkScanDomPostDefs();
  if (!list.length) return false;
  return tkScanApplyPosts(list, { source: 'dom' });
}

function tkScanPostKindFromDom(id) {
  if (typeof document === 'undefined') return '';
  try {
    const links = document.querySelectorAll('a[href]');
    for (let i = 0; i < links.length; i++) {
      const href = links[i].getAttribute('href') || '';
      let u;
      try { u = new URL(href, location.href); } catch (e) { continue; }
      const info = tkRouteInfo({ pathname: u.pathname });
      if (info.kind === 'post' && String(info.postId) === String(id) && info.mediaKind) return info.mediaKind;
    }
  } catch (e) { /* ignore */ }
  return '';
}

function tkScanLooksLikeItem(o) {
  if (!tkScanIsObj(o)) return false;
  if (o.id === undefined || o.id === null || String(o.id).trim() === '') return false;
  return !!(o.video || o.videoInfo || o.imagePost || o.image_post);
}

function tkScanHasListArray(o) {
  if (!o || typeof o !== 'object') return false;
  if (Array.isArray(o)) return false;
  const roots = [o];
  if (tkScanIsObj(o.data)) roots.push(o.data);
  for (let i = 0; i < roots.length; i++) {
    const r = roots[i];
    if (!tkScanIsObj(r)) continue;
    const keys = ['itemList', 'item_list', 'items', 'awemeList', 'aweme_list'];
    for (let k = 0; k < keys.length; k++) {
      if (Array.isArray(r[keys[k]])) return true;
    }
  }
  return false;
}

function tkScanRecognizedJson(o) {
  if (!o || typeof o !== 'object') return false;
  if (Array.isArray(o)) return o.some(tkScanLooksLikeItem);
  if (tkScanLooksLikeItem(o)) return true;
  const roots = [o];
  if (tkScanIsObj(o.data)) roots.push(o.data);
  for (let i = 0; i < roots.length; i++) {
    const r = roots[i];
    if (!tkScanIsObj(r)) continue;
    const keys = ['itemList', 'item_list', 'items', 'awemeList', 'aweme_list', 'videoList', 'video_list'];
    for (let k = 0; k < keys.length; k++) {
      if (Array.isArray(r[keys[k]])) return true;
    }
    if (r.itemStruct !== undefined || r.itemInfo !== undefined || r.videoDetail !== undefined) return true;
  }
  return false;
}

function tkScanClassifyRaw(obj, httpStatus) {
  const src = tkScanIsObj(obj) ? obj : {};
  const sc = src.statusCode !== undefined ? src.statusCode : src.status_code;
  const sm = src.statusMsg !== undefined ? src.statusMsg : src.status_msg;
  return tkClassifyStatus({
    httpStatus: httpStatus,
    kind: src.kind,
    private: src.private === true || src.isPrivate === true,
    isPrivate: src.isPrivate === true,
    rateLimited: src.rateLimited === true,
    rateLimit: src.rateLimit === true,
    challenge: src.challenge === true,
    captcha: src.captcha === true,
    redirectedToLogin: src.redirectedToLogin === true,
    redirected_to_login: src.redirected_to_login === true,
    loginRequired: src.loginRequired === true,
    login_required: src.login_required === true,
    statusCode: sc,
    statusMsg: sm
  });
}

function tkScanClearTimer() {
  if (tkScanTimer) {
    try { clearTimeout(tkScanTimer); } catch (e) { /* ignore */ }
    tkScanTimer = 0;
  }
}

function tkScanCancelRun() {
  tkScanClearTimer();
  tkScanSession = null;
  tkScanGen += 1;
}

function tkScanSetTimer(gen, delay, fn) {
  tkScanClearTimer();
  const d = Math.max(0, Number(delay) || 0);
  tkScanTimer = setTimeout(function () {
    tkScanTimer = 0;
    if (gen !== tkScanGen) return;
    try { fn(); } catch (e) { /* swallow scan-loop errors */ }
  }, d);
}

function tkScanPauseGated(kind, noticeOverride) {
  const k = (kind === 'login' || kind === 'private' || kind === 'challenge' || kind === 'rate' || kind === 'error') ? kind : 'error';
  tkScanCancelRun();
  tkHub.scan.state = k === 'error' ? 'error' : 'paused';
  tkHub.scan.errorKind = k;
  tkHub.scan.notice = noticeOverride || TK_SCAN_NOTICES[k] || TK_SCAN_NOTICES.error;
  tkHubEmit();
}

function tkScanSetError(notice) {
  tkScanPauseGated('error', notice || TK_SCAN_NOTICES.error);
}

function tkScanCheckCapNow() {
  if (!(tkScanSession || tkHub.scan.state === 'scanning')) return false;
  const cap = tkScanCapReached(tkHub.order.length, tkHub.scan.scannedItems, tkScanMaxPosts);
  if (!cap.reached) return false;
  tkHub.scan.capReached = true;
  tkHub.scan.state = 'done';
  tkHub.scan.errorKind = '';
  tkHub.scan.notice = cap.reason === 'post-cap'
    ? 'Post cap reached (' + tkScanMaxPosts + ')'
    : 'Item cap reached';
  tkScanCancelRun();
  return true;
}

function tkScanInCaptureState() {
  const st = tkHub.scan.state;
  return st === 'scanning' || st === 'idle';
}

function tkScanTrimPostsToCap() {
  if (!(tkScanMaxPosts > 0) || tkHub.order.length <= tkScanMaxPosts) return false;
  const keep = tkHub.order.slice(0, tkScanMaxPosts);
  const next = new Map();
  for (let i = 0; i < keep.length; i++) {
    const p = tkHub.posts.get(keep[i]);
    if (p) next.set(keep[i], p);
  }
  tkHub.posts.clear();
  let changed = false;
  tkHub.order = [];
  for (let i = 0; i < keep.length; i++) {
    const p = next.get(keep[i]);
    if (!p) continue;
    tkHub.posts.set(keep[i], p);
    tkHub.order.push(keep[i]);
  }
  if (tkHub.order.length !== keep.length) changed = true;
  tkScanSyncCounts();
  return true;
}

function tkScanLoadMaxPosts() {
  try { tkScanMaxPosts = tkSettings(readStore(TK_SETTINGS_KEY, {})).maxPosts; } catch (e) { tkScanMaxPosts = 0; }
}

function tkScanUpdateAfterIngest() {
  let changed = false;
  tkScanSyncCounts();
  if (tkScanCheckCapNow()) changed = true;
  if (tkHub.route.kind !== 'profile' && tkHub.scan.scannedItems > 0
      && (tkHub.scan.state === 'idle' || tkHub.scan.state === 'scanning')) {
    tkHub.scan.state = 'done';
    tkHub.scan.errorKind = '';
    tkHub.scan.notice = '';
    changed = true;
  }
  return changed;
}

function tkScanIngestJson(obj, sourceMeta, gen) {
  try {
    if (gen !== undefined && gen !== null && gen !== tkScanGen) return false;
    if (!tkScanInCaptureState()) return false;
    let data = obj;
    if (typeof data === 'string') {
      const s = data.trim();
      if (!s) return false;
      try { data = JSON.parse(s); } catch (e) { return false; }
    }
    if (!data || typeof data !== 'object') return false;
    const meta = sourceMeta || {};
    const httpStatus = meta.httpStatus !== undefined ? meta.httpStatus : undefined;
    if (httpStatus !== undefined && Number(httpStatus) >= 400) {
      tkScanNoteHttpStatus(Number(httpStatus), gen);
      return true;
    }
    const closeEnough = tkScanRecognizedJson(data);
    const cls = tkScanClassifyRaw(data, httpStatus);
    if (cls.state === 'login' || cls.state === 'private' || cls.state === 'challenge' || cls.state === 'rate') {
      if (closeEnough || tkHub.scan.state === 'scanning') {
        tkScanPauseGated(cls.state);
        return true;
      }
      return false;
    }
    if (cls.state === 'error') {
      if (closeEnough) { tkScanSetError('Response error'); return true; }
      return false;
    }
    if (!closeEnough) return false;
    const listRes = tkParseItemListResponse(data);
    const detRes = tkParseDetailResponse(data);
    if (listRes.state === 'error' && detRes.state === 'error') return false;
    const parsedPosts = tkMergePosts(listRes.posts, detRes.posts);
    let changed = false;
    if (parsedPosts.length) changed = tkScanApplyPosts(parsedPosts, meta) || changed;
    if (listRes.hasMoreSeen) {
      const hm = !!listRes.hasMore;
      if (tkHub.scan.hasMore !== hm || tkHub.scan.hasMoreSeen !== true) {
        tkHub.scan.hasMore = hm;
        tkHub.scan.hasMoreSeen = true;
        changed = true;
      }
    }
    if (tkScanUpdateAfterIngest()) changed = true;
    if (changed) tkHubEmit();
    return changed;
  } catch (e) {
    return false;
  }
}

function tkScanNoteHttpStatus(status, gen) {
  if (gen !== undefined && gen !== null && gen !== tkScanGen) return;
  if (!tkScanInCaptureState()) return;
  const st = Number(status) || 0;
  if (!st) return;
  const cls = tkClassifyStatus({ httpStatus: st });
  if (cls.state === 'login' || cls.state === 'private' || cls.state === 'challenge' || cls.state === 'rate') {
    tkScanPauseGated(cls.state);
    return;
  }
  if (st >= 400) tkScanSetError('Response error (HTTP ' + st + ')');
}

function tkScanCaptureSynthetic(objOrText) {
  try {
    let data = objOrText;
    if (typeof data === 'string') {
      try { data = JSON.parse(data); } catch (e) { return false; }
    }
    if (!data || typeof data !== 'object') return false;
    const changed = tkScanIngestJson(data, { source: 'synthetic' }, tkScanGen);
    if (changed && tkHub.scan.state !== 'done') tkHubEmit();
    return !!changed;
  } catch (e) {
    return false;
  }
}

// ---- capture hooks ----------------------------------------------------------

function tkScanUrlOf(input) {
  if (!input) return '';
  if (typeof input === 'string') return input;
  if (typeof input === 'object') {
    try {
      if (typeof input.url === 'string') return input.url;
      if (typeof input.href === 'string') return input.href;
    } catch (e) { /* ignore */ }
  }
  try { return String(input); } catch (e) { return ''; }
}

function tkScanAbsUrl(u) {
  if (typeof u !== 'string' || !u) return '';
  try {
    if (typeof location === 'undefined' || !location) return '';
    const base = location.href || (location.origin + '/');
    return new URL(u, base).href;
  } catch (e) {
    return '';
  }
}

function tkScanSameOrigin(u) {
  if (!u || typeof location === 'undefined' || !location) return false;
  try {
    const parsed = new URL(u, location.href);
    const origin = location.origin || ((location.protocol || '') + '//' + (location.host || ''));
    return parsed.origin === origin;
  } catch (e) {
    return false;
  }
}

function tkScanHeader(res, name) {
  try {
    if (!res || !res.headers || typeof res.headers.get !== 'function') return '';
    const v = res.headers.get(name);
    return v === null || v === undefined ? '' : String(v);
  } catch (e) {
    return '';
  }
}

function tkScanIsJsonCt(ct) {
  return String(ct || '').toLowerCase().indexOf('json') >= 0;
}

function tkScanReadBoundedText(copy, maxBytes, allowTextFallback, cb) {
  let done = false;
  const finish = function (text) {
    if (done) return;
    done = true;
    try { cb(text); } catch (e) { /* ignore */ }
  };
  try {
    const body = copy && copy.body;
    if (body && typeof body.getReader === 'function' && typeof TextDecoder === 'function') {
      const reader = body.getReader();
      const dec = new TextDecoder('utf-8');
      let total = 0;
      let text = '';
      const pump = function () {
        reader.read().then(function (r) {
          if (done) { try { reader.cancel(); } catch (e) { /* ignore */ } return; }
          try {
            if (!r || r.done) { finish(text + dec.decode()); return; }
            const chunk = r.value;
            const n = chunk && chunk.byteLength !== undefined ? chunk.byteLength : (chunk && chunk.length) || 0;
            if (total + n > maxBytes) {
              done = true;
              try { reader.cancel(); } catch (e) { /* ignore */ }
              try { cb(null); } catch (e) { /* ignore */ }
              return;
            }
            total += n;
            if (typeof chunk === 'string') text += chunk;
            else text += dec.decode(chunk, { stream: true });
            pump();
          } catch (e) { finish(null); }
        }, function () { finish(null); });
      };
      pump();
      return;
    }
  } catch (e) { /* fall through */ }
  if (allowTextFallback && copy && typeof copy.text === 'function') {
    try {
      const pr = copy.text();
      if (pr && typeof pr.then === 'function') {
        pr.then(function (text) {
          if (typeof text !== 'string' || text.length > maxBytes) { finish(null); return; }
          finish(text);
        }, function () { finish(null); });
        return;
      }
    } catch (e) { /* ignore */ }
  }
  finish(null);
}

function tkScanOnFetchResponse(res, urlHint, gen, reqMeta) {
  if (!res || typeof res !== 'object') return;
  if (gen !== undefined && gen !== null && gen !== tkScanGen) return;
  if (reqMeta && reqMeta.active === false) return;
  if (!tkScanInCaptureState()) return;
  let url = '';
  try { url = res.url || tkScanAbsUrl(urlHint); } catch (e) { url = ''; }
  if (!tkScanSameOrigin(url)) return;
  const status = Number(res.status) || 0;
  const ct = tkScanHeader(res, 'content-type');
  if (!tkScanIsJsonCt(ct)) return;
  const ok = status >= 200 && status < 300;
  const reqScanning = !!(reqMeta && reqMeta.scanning);
  if (!ok) {
    if (reqScanning) { tkScanNoteHttpStatus(status, gen); return; }
    if (tkHub.scan.state !== 'idle') return;
  }
  const lenHeader = tkScanHeader(res, 'content-length');
  if (lenHeader) {
    const n = Number(lenHeader);
    if (Number.isFinite(n) && n > TK_SCAN_JSON_MAX) return;
  }
  if (typeof res.clone !== 'function') return;
  let copy;
  try { copy = res.clone(); } catch (e) { return; }
  tkScanReadBoundedText(copy, TK_SCAN_JSON_MAX, !!lenHeader, function (text) {
    try {
      if (gen !== undefined && gen !== null && gen !== tkScanGen) return;
      if (!tkScanInCaptureState()) return;
      if (typeof text !== 'string' || !text) return;
      let obj;
      try { obj = JSON.parse(text); } catch (e) { return; }
      if (!ok) {
        if (tkHub.scan.state === 'scanning' || tkScanRecognizedJson(obj)) tkScanNoteHttpStatus(status, gen);
        return;
      }
      tkScanIngestJson(obj, { source: 'fetch', url: url, httpStatus: status }, gen);
    } catch (e) { /* capture errors never touch the page */ }
  });
}

function tkScanXhrJsonBounded(xhr) {
  const rt = xhr.responseType;
  if (rt === 'json') {
    return xhr.response && typeof xhr.response === 'object' ? xhr.response : null;
  }
  if (rt && rt !== 'text') return null;
  let text;
  try { text = xhr.responseText; } catch (e) { return null; }
  if (typeof text !== 'string' || !text) return null;
  if (text.length > TK_SCAN_JSON_MAX) return null;
  try {
    if (typeof TextEncoder !== 'undefined' && text.length > (TK_SCAN_JSON_MAX / 4)) {
      if (new TextEncoder().encode(text).length > TK_SCAN_JSON_MAX) return null;
    }
  } catch (e) { /* ignore */ }
  try { return JSON.parse(text); } catch (e) { return null; }
}

function tkScanOnXhrLoad(xhr, meta) {
  try {
    if (!meta || (meta.gen !== undefined && meta.gen !== null && meta.gen !== tkScanGen)) return;
    if (meta.active === false) return;
    if (!tkScanInCaptureState()) return;
    let url = meta.url || '';
    if (!url) {
      try { url = xhr.responseURL ? tkScanAbsUrl(xhr.responseURL) : ''; } catch (e) { url = ''; }
    }
    if (!tkScanSameOrigin(url)) return;
    const status = Number(xhr.status) || 0;
    let ct = '';
    try { ct = xhr.getResponseHeader('content-type') || ''; } catch (e) { ct = ''; }
    if (!tkScanIsJsonCt(ct)) return;
    const ok = status >= 200 && status < 300;
    const reqScanning = !!meta.scanning;
    if (!ok) {
      if (reqScanning) { tkScanNoteHttpStatus(status, meta.gen); return; }
      if (tkHub.scan.state !== 'idle') return;
      const objErr = tkScanXhrJsonBounded(xhr);
      if (objErr && tkScanInCaptureState() && tkScanRecognizedJson(objErr)) tkScanNoteHttpStatus(status, meta.gen);
      return;
    }
    let cl = '';
    try { cl = xhr.getResponseHeader('content-length') || ''; } catch (e) { cl = ''; }
    if (cl) {
      const n = Number(cl);
      if (Number.isFinite(n) && n > TK_SCAN_JSON_MAX) return;
    }
    const obj = tkScanXhrJsonBounded(xhr);
    if (!obj || typeof obj !== 'object') return;
    tkScanIngestJson(obj, { source: 'xhr', url: url, httpStatus: status }, meta.gen);
  } catch (e) { /* ignore */ }
}

function tkScanHookFetch(pw) {
  let orig;
  try { orig = pw.fetch; } catch (e) { return; }
  if (typeof orig !== 'function') return;
  const wrapped = function () {
    const self = this;
    const args = arguments;
    const reqGen = tkScanGen;
    const reqMeta = { scanning: tkHub.scan.state === 'scanning', active: tkScanInCaptureState() };
    let urlHint = '';
    try { urlHint = tkScanUrlOf(args[0]); } catch (e) { urlHint = ''; }
    const p = orig.apply(self, args);
    try {
      if (reqMeta.active && p && typeof p.then === 'function') {
        p.then(function (res) {
          try { tkScanOnFetchResponse(res, urlHint, reqGen, reqMeta); } catch (e) { /* ignore */ }
        }, function () { /* swallow rejection branch only in our copy */ });
      }
    } catch (e) { /* ignore */ }
    return p;
  };
  try { pw.fetch = wrapped; } catch (e) { /* ignore */ }
  try {
    if (pw.fetch !== wrapped && typeof Object.defineProperty === 'function') {
      Object.defineProperty(pw, 'fetch', { value: wrapped, configurable: true, writable: true });
    }
  } catch (e) { /* ignore */ }
}

function tkScanHookXhr(pw) {
  let X;
  try { X = pw.XMLHttpRequest; } catch (e) { return; }
  if (!X || !X.prototype) return;
  const proto = X.prototype;
  let origOpen, origSend;
  try {
    origOpen = proto.open;
    origSend = proto.send;
  } catch (e) { return; }
  if (typeof origOpen !== 'function' || typeof origSend !== 'function') return;
  const metaKey = '__xftTkScanMeta';
  const listenKey = '__xftTkScanListen';
  proto.open = function (method, url) {
    try {
      this[metaKey] = { url: tkScanAbsUrl(tkScanUrlOf(url)), gen: tkScanGen, scanning: false, active: false };
    } catch (e) { /* ignore */ }
    return origOpen.apply(this, arguments);
  };
  proto.send = function () {
    try {
      const xhr = this;
      if (xhr[metaKey]) {
        xhr[metaKey].gen = tkScanGen;
        xhr[metaKey].scanning = tkHub.scan.state === 'scanning';
        xhr[metaKey].active = tkScanInCaptureState();
      }
      if (!xhr[listenKey]) {
        xhr[listenKey] = true;
        if (typeof xhr.addEventListener === 'function') {
          xhr.addEventListener('load', function () {
            try { tkScanOnXhrLoad(xhr, xhr[metaKey]); } catch (e) { /* ignore */ }
          });
        }
      }
    } catch (e) { /* ignore */ }
    return origSend.apply(this, arguments);
  };
}

function tkScanInstallHooks() {
  if (typeof window === 'undefined') return;
  let pw = window;
  try {
    if (typeof unsafeWindow !== 'undefined' && unsafeWindow) pw = unsafeWindow;
  } catch (e) { pw = window; }
  if (!pw) return;
  const flag = (typeof Symbol === 'function') ? Symbol.for('xft.tk.scan.hooked') : '__xftTkScanHooked';
  try {
    if (pw[flag]) return;
  } catch (e) { /* ignore */ }
  try {
    Object.defineProperty(pw, flag, { value: true, configurable: true });
  } catch (e) {
    try { pw[flag] = true; } catch (e2) { /* ignore */ }
  }
  tkScanHookFetch(pw);
  tkScanHookXhr(pw);
}

// ---- SSR / DOM initial parse ------------------------------------------------

function tkScanExtractScriptBody(html, id) {
  try {
    const re = new RegExp('<script[^>]*id=["\']' + id + '["\'][^>]*>([\\s\\S]*?)<\\/script>', 'i');
    const m = re.exec(String(html || ''));
    return m ? m[1] : '';
  } catch (e) {
    return '';
  }
}

function tkScanParseHtmlRehydration(html) {
  const ids = ['__UNIVERSAL_DATA_FOR_REHYDRATION__', '__FRONTITY_CONNECT_STATE__'];
  let posts = [];
  let user = null;
  let gate = '';
  let any = false;
  for (let i = 0; i < ids.length; i++) {
    const body = tkScanExtractScriptBody(html, ids[i]);
    if (!body || !body.trim()) continue;
    any = true;
    const r = tkParseRehydration(body);
    if (r.user) user = user ? Object.assign({}, r.user, user) : r.user;
    if (r.posts && r.posts.length) posts = tkMergePosts(posts, r.posts);
    if (r.state === 'login' || r.state === 'private' || r.state === 'challenge' || r.state === 'rate') gate = r.state;
  }
  return {
    posts: posts,
    user: user,
    state: posts.length ? 'ok' : (gate || (any ? 'empty' : 'error'))
  };
}

function tkScanParseSsr(mode) {
  let changed = false;
  let gate = '';
  if (typeof document === 'undefined') return { changed: false, gate: '' };
  let scripts = [];
  try {
    scripts = document.querySelectorAll('script#__UNIVERSAL_DATA_FOR_REHYDRATION__, script#__FRONTITY_CONNECT_STATE__');
  } catch (e) { scripts = []; }
  for (let i = 0; i < scripts.length; i++) {
    const el = scripts[i];
    const text = (el && el.textContent) || '';
    if (!text.trim()) continue;
    const r = tkParseRehydration(text);
    if (r.user) {
      if (tkScanUpdateProfile(r.user, '')) changed = true;
    }
    if (r.posts && r.posts.length) {
      if (tkScanApplyPosts(r.posts, { source: 'ssr' })) changed = true;
    }
    if (r.state === 'login' || r.state === 'private' || r.state === 'challenge' || r.state === 'rate') gate = r.state;
    let raw = null;
    try { raw = JSON.parse(text); } catch (e) { raw = null; }
    if (raw && typeof raw === 'object') {
      const cls = tkScanClassifyRaw(raw, undefined);
      if (cls.state === 'login' || cls.state === 'private' || cls.state === 'challenge' || cls.state === 'rate') {
        gate = cls.state;
      } else if (cls.state === 'error' && r.state === 'error' && !gate) {
        gate = 'error';
      }
    }
    if (tkHub.route.kind === 'profile' && r.hasMoreSeen) {
      if (tkHub.scan.hasMore !== !!r.hasMore || tkHub.scan.hasMoreSeen !== true) {
        tkHub.scan.hasMore = !!r.hasMore;
        tkHub.scan.hasMoreSeen = true;
        changed = true;
      }
    }
  }
  if (tkScanAddPlaceholders()) changed = true;
  tkScanSyncCounts();
  return { changed: changed, gate: gate };
}

function tkScanResetStore(route, mode, keepData) {
  tkScanCancelRun();
  tkHub.route = tkScanCopyRoute(route);
  if (!keepData) {
    tkHub.posts.clear();
    tkHub.order = [];
    tkHub.profile.handle = tkHub.route.handle || '';
    tkHub.profile.secUid = '';
  } else if (!tkHub.profile.handle) {
    tkHub.profile.handle = tkHub.route.handle || '';
  }
  tkHub.scan.state = 'idle';
  tkHub.scan.notice = '';
  tkHub.scan.errorKind = '';
  tkHub.scan.capReached = false;
  tkScanLoadMaxPosts();
  tkScanRouteKeyCur = tkScanRouteKey(tkHub.route);
  const parsed = tkScanParseSsr(mode);
  if (mode === 'rescan') {
    // A fresh rescan must walk the profile again even when SSR/DOM still
    // reports the end of the list; existing captured data is kept and merged.
    tkHub.scan.hasMore = true;
    tkHub.scan.hasMoreSeen = false;
  }
  tkScanTrimPostsToCap();
  if (mode !== 'reset' && mode !== 'rescan' && parsed.gate) {
    const k = parsed.gate;
    tkHub.scan.state = k === 'error' ? 'error' : 'paused';
    tkHub.scan.errorKind = k;
    tkHub.scan.notice = TK_SCAN_NOTICES[k] || TK_SCAN_NOTICES.error;
  } else if (mode !== 'reset' && mode !== 'rescan' && tkHub.route.kind !== 'profile' && tkHub.scan.scannedItems > 0) {
    tkHub.scan.state = 'done';
  }
  tkScanSyncCounts();
  return parsed;
}

// ---- route watcher ----------------------------------------------------------

function tkScanWatchRoute() {
  try {
    const r = tkScanReadRoute();
    const key = tkScanRouteKey(r);
    if (key === tkScanRouteKeyCur) return;
    if (!tkScanInited) return;
    tkScanResetStore(r, 'route');
    tkHubEmit();
  } catch (e) { /* ignore */ }
}

function tkScanStartRouteWatcher() {
  if (tkScanWatchStarted) return;
  if (typeof window === 'undefined') return;
  tkScanWatchStarted = true;
  tkScanPopHandler = function () { tkScanWatchRoute(); };
  try { window.addEventListener('popstate', tkScanPopHandler); } catch (e) { /* ignore */ }
  const poll = function () {
    try { tkScanWatchRoute(); } catch (e) { /* ignore */ }
    try { tkScanWatchTimer = setTimeout(poll, 400); } catch (e) { /* ignore */ }
  };
  try { tkScanWatchTimer = setTimeout(poll, 400); } catch (e) { /* ignore */ }
}

function tkInitScan() {
  const route = tkScanReadRoute();
  tkHub.route = tkScanCopyRoute(route);
  tkHub.profile.handle = tkHub.route.handle || '';
  tkHub.profile.secUid = '';
  tkScanRouteKeyCur = tkScanRouteKey(tkHub.route);
  tkScanInited = true;
  tkScanLoadMaxPosts();
  const parsed = tkScanParseSsr('init');
  tkScanTrimPostsToCap();
  if (parsed.gate) {
    const k = parsed.gate;
    tkHub.scan.state = k === 'error' ? 'error' : 'paused';
    tkHub.scan.errorKind = k;
    tkHub.scan.notice = TK_SCAN_NOTICES[k] || TK_SCAN_NOTICES.error;
  } else if (tkHub.route.kind !== 'profile' && tkHub.scan.scannedItems > 0) {
    tkHub.scan.state = 'done';
  }
  tkScanInstallHooks();
  tkScanStartRouteWatcher();
  tkHubEmit();
  return tkScanSnapshot();
}

// ---- profile scanner --------------------------------------------------------

function tkScanPickScrollRoot() {
  const win = typeof window !== 'undefined' ? window : null;
  const doc = typeof document !== 'undefined' ? document : null;
  if (!win || !doc) {
    return {
      el: null, win: null,
      top: function () { return 0; },
      viewport: function () { return 800; },
      scrollBy: function () {},
      scrollToTop: function () {},
      atBottom: function () { return true; }
    };
  }
  let el = doc.scrollingElement || doc.documentElement || doc.body;
  if (el && el.scrollHeight > (win.innerHeight || 0) + 8) {
    const rootEl = el;
    return {
      el: rootEl, win: win,
      top: function () { return win.scrollY || rootEl.scrollTop || 0; },
      viewport: function () { return win.innerHeight || 800; },
      scrollBy: function (d) {
        const target = (win.scrollY || rootEl.scrollTop || 0) + d;
        try {
          if (typeof win.scrollTo === 'function') win.scrollTo(0, target);
          else rootEl.scrollTop = target;
        } catch (e) { try { rootEl.scrollTop = target; } catch (e2) {} }
      },
      scrollToTop: function () {
        try {
          if (typeof win.scrollTo === 'function') win.scrollTo(0, 0);
          else rootEl.scrollTop = 0;
        } catch (e) { try { rootEl.scrollTop = 0; } catch (e2) {} }
      },
      atBottom: function () {
        const y = win.scrollY || rootEl.scrollTop || 0;
        const vh = win.innerHeight || 800;
        const h = rootEl.scrollHeight || 0;
        return y + vh >= h - 2;
      }
    };
  }
  let anchor = null;
  try { anchor = doc.querySelector('a[href*="/video/"], a[href*="/photo/"]'); } catch (e) { anchor = null; }
  let p = anchor;
  while (p && p !== doc.body && p !== doc.documentElement) {
    let cs = null;
    try { cs = win.getComputedStyle(p); } catch (e) { cs = null; }
    if (cs && /(auto|scroll|overlay)/.test(cs.overflowY || '') && p.scrollHeight > p.clientHeight + 8) {
      const box = p;
      return {
        el: box, win: null,
        top: function () { return box.scrollTop || 0; },
        viewport: function () { return box.clientHeight || 800; },
        scrollBy: function (d) { box.scrollTop = (box.scrollTop || 0) + d; },
        scrollToTop: function () { box.scrollTop = 0; },
        atBottom: function () { return (box.scrollTop || 0) + (box.clientHeight || 0) >= (box.scrollHeight || 0) - 2; }
      };
    }
    p = p.parentElement;
  }
  const fallback = doc.scrollingElement || doc.documentElement || doc.body;
  return {
    el: fallback, win: win,
    top: function () { return (fallback && fallback.scrollTop) || win.scrollY || 0; },
    viewport: function () { return win.innerHeight || 800; },
    scrollBy: function (d) {
      try {
        if (fallback) fallback.scrollTop = (fallback.scrollTop || 0) + d;
        else if (typeof win.scrollBy === 'function') win.scrollBy(0, d);
      } catch (e) { /* ignore */ }
    },
    scrollToTop: function () {
      try {
        if (fallback) fallback.scrollTop = 0;
        try { if (typeof win.scrollTo === 'function') win.scrollTo(0, 0); } catch (e2) { /* ignore */ }
      } catch (e) { /* ignore */ }
    },
    atBottom: function () {
      const y = (fallback && fallback.scrollTop) || win.scrollY || 0;
      const h = (fallback && fallback.scrollHeight) || 0;
      return y + (win.innerHeight || 800) >= h - 2;
    }
  };
}

function tkScanDispatchScroll(root) {
  if (!root || typeof Event !== 'function') return;
  const fire = function (target) {
    if (!target) return;
    try { target.dispatchEvent(new Event('scroll')); } catch (e) { /* ignore */ }
  };
  fire(root.el);
  if (root.win) {
    fire(root.win);
    try { if (typeof document !== 'undefined') fire(document); } catch (e) { /* ignore */ }
  }
}

function tkScanScrollTop() {
  try {
    const root = tkScanPickScrollRoot();
    if (root && typeof root.scrollToTop === 'function') root.scrollToTop();
    tkScanDispatchScroll(root);
  } catch (e) { /* ignore */ }
}

function tkScanScheduleStep(gen, delay) {
  if (gen !== tkScanGen || !tkScanSession || tkHub.scan.state !== 'scanning') return;
  tkScanSetTimer(gen, delay, function () { tkScanStep(gen); });
}

function tkScanDeadlineReached(session) {
  if (!session) return false;
  const now = Date.now();
  if (session.detailPhase) {
    const base = session.detailStartedAt || session.startedAt || now;
    return tkScanFallbackDeadlineMs > 0 && now - base >= tkScanFallbackDeadlineMs;
  }
  return tkScanDeadlineMs > 0 && session.startedAt > 0 && now - session.startedAt >= tkScanDeadlineMs;
}

function tkScanTimeout(gen) {
  if (gen !== tkScanGen || !tkScanSession) return;
  tkHub.scan.state = 'done';
  tkHub.scan.errorKind = '';
  tkHub.scan.notice = 'Scan time limit reached';
  tkScanCancelRun();
  tkHubEmit();
}

function tkScanStep(gen) {
  if (gen !== tkScanGen || !tkScanSession || tkHub.scan.state !== 'scanning') return;
  const session = tkScanSession;
  if (tkScanDeadlineReached(session)) { tkScanTimeout(gen); return; }
  if (session.detailPhase) {
    tkScanFallbackTick(gen);
    return;
  }
  let domChanged = false;
  try { if (tkScanAddPlaceholders()) domChanged = true; } catch (e) { /* ignore */ }
  tkScanSyncCounts();
  if (domChanged) tkHubEmit();
  if (tkScanCheckCapNow()) {
    tkHubEmit();
    return;
  }
  if (!tkHub.scan.hasMore) {
    if (!session.hasMoreSince) session.hasMoreSince = Date.now();
    if (Date.now() - session.hasMoreSince >= TK_SCAN_SETTLE_MS) {
      session.hasMoreSince = 0;
      tkScanFinish(gen);
      return;
    }
    tkScanScheduleStep(gen, 100);
    return;
  }
  session.hasMoreSince = 0;
  const root = tkScanPickScrollRoot();
  const v0 = tkHub.version;
  const stepPx = Math.max(200, Math.floor(root.viewport() * 0.8));
  try {
    root.scrollBy(stepPx);
  } catch (e) { /* ignore */ }
  const atBottom = root.atBottom();
  // Hidden/background tabs suspend rendering, so native scroll events do not fire.
  // Dispatch synthetic scroll on every step; the page's own scroll listeners still
  // run and request the next page (fetch/XHR is captured normally).
  tkScanDispatchScroll(root);
  const startedAt = Date.now();
  const poll = function () {
    if (gen !== tkScanGen || !tkScanSession || tkHub.scan.state !== 'scanning') return;
    if (tkScanDeadlineReached(session)) { tkScanTimeout(gen); return; }
    const elapsed = Date.now() - startedAt;
    const changed = tkHub.version !== v0;
    if (changed) {
      session.noGrowth = 0;
      if (!tkHub.scan.hasMore) {
        tkScanSetTimer(gen, Math.max(50, Math.min(TK_SCAN_SETTLE_MS, TK_SCAN_STEP_MS - elapsed)), function () { tkScanStep(gen); });
        return;
      }
      const remain = Math.max(0, TK_SCAN_STEP_MS - elapsed);
      tkScanSetTimer(gen, remain, function () { tkScanStep(gen); });
      return;
    }
    if (!atBottom) {
      if (elapsed >= TK_SCAN_STEP_MS) {
        tkScanStep(gen);
        return;
      }
      tkScanSetTimer(gen, 60, poll);
      return;
    }
    if (elapsed >= TK_SCAN_WAIT_MS) {
      session.noGrowth = (session.noGrowth || 0) + 1;
      if (session.noGrowth >= 4) {
        tkScanFinish(gen);
        return;
      }
      tkScanDispatchScroll(root);
      tkScanScheduleStep(gen, 100);
      return;
    }
    tkScanSetTimer(gen, 60, poll);
  };
  tkScanSetTimer(gen, 60, poll);
}

function tkScanFetchDetailText(url, cb) {
  let done = false;
  const finish = function (res) {
    if (done) return;
    done = true;
    try { cb(res); } catch (e) { /* ignore */ }
  };
  try {
    if (typeof GM_xmlhttpRequest === 'function') {
      let req = null;
      try {
        req = GM_xmlhttpRequest({
          method: 'GET',
          url: url,
          timeout: 15000,
          onload: function (r) {
            const text = r && (r.responseText !== undefined ? r.responseText : r.response);
            finish({ status: r && r.status, text: typeof text === 'string' ? text : '', error: false });
          },
          onerror: function () { finish({ status: 0, text: '', error: true }); },
          ontimeout: function () { finish({ status: 0, text: '', error: true }); }
        });
      } catch (e) {
        finish({ status: 0, text: '', error: true });
      }
      return;
    }
  } catch (e) { /* ignore */ }
  try {
    if (typeof fetch === 'function') {
      fetch(url, { credentials: 'same-origin' }).then(function (r) {
        return r.text().then(function (text) {
          finish({ status: r.status, text: text, error: false });
        });
      }).catch(function () {
        finish({ status: 0, text: '', error: true });
      });
      return;
    }
  } catch (e) { /* ignore */ }
  finish({ status: 0, text: '', error: true });
}

function tkScanFallbackNext(gen) {
  if (gen !== tkScanGen || !tkScanSession) return;
  tkScanSetTimer(gen, 20, function () { tkScanFallbackTick(gen); });
}

function tkScanFallbackTick(gen) {
  if (gen !== tkScanGen || !tkScanSession || tkHub.scan.state !== 'scanning') return;
  const session = tkScanSession;
  if (!session.detailPhase) return;
  if (tkScanDeadlineReached(session)) { tkScanTimeout(gen); return; }
  if (!session.detailQueue || session.detailIndex >= session.detailQueue.length) {
    session.detailPhase = false;
    tkScanFinish(gen);
    return;
  }
  const now = Date.now();
  const wait = session.detailLastAt
    ? Math.max(0, TK_SCAN_FALLBACK_DELAY_MS - (now - session.detailLastAt))
    : 0;
  if (wait > 0) {
    tkScanSetTimer(gen, wait, function () { tkScanFallbackTick(gen); });
    return;
  }
  const id = session.detailQueue[session.detailIndex];
  session.detailIndex += 1;
  session.detailLastAt = Date.now();
  const handle = tkHub.profile.handle || tkHub.route.handle || '';
  let kind = '';
  try {
    const ph = tkHub.posts.get(String(id));
    if (ph && ph.mediaKind) kind = String(ph.mediaKind);
  } catch (e) { kind = ''; }
  if (!kind) kind = tkScanPostKindFromDom(id);
  if (!kind) kind = tkHub.route.mediaKind || 'video';
  const path = '/@' + encodeURIComponent(handle) + '/' + kind + '/' + encodeURIComponent(id);
  let url = path;
  try {
    if (typeof location !== 'undefined' && location.origin) url = location.origin + path;
  } catch (e) { /* ignore */ }
  tkScanFetchDetailText(url, function (res) {
    if (gen !== tkScanGen || !tkScanSession) return;
    try {
      const status = Number(res && res.status) || 0;
      if (status === 429) { tkScanPauseGated('rate'); return; }
      if (status === 403) { tkScanPauseGated('challenge'); return; }
      if (status === 401) { tkScanPauseGated('login'); return; }
      if (status < 200 || status >= 300 || !res || res.error) {
        if (status >= 500 || status === 0 || !res || res.error) {
          tkScanSetError('Detail fetch failed' + (status ? ' (HTTP ' + status + ')' : ''));
          return;
        }
        session.detailFailure = true;
        tkScanFallbackNext(gen);
        return;
      }
      const parsed = tkScanParseHtmlRehydration(res.text || '');
      if (parsed.state === 'login' || parsed.state === 'private' || parsed.state === 'challenge' || parsed.state === 'rate') {
        tkScanPauseGated(parsed.state);
        return;
      }
      let changed = false;
      if (parsed.posts && parsed.posts.length) {
        if (tkScanApplyPosts(parsed.posts, { source: 'detail', postId: id })) changed = true;
        if (parsed.user && tkScanUpdateProfile(parsed.user, '')) changed = true;
      } else {
        session.detailFailure = true;
      }
      if (changed) tkHubEmit();
      if (tkScanCheckCapNow()) {
        tkHubEmit();
        return;
      }
      tkScanFallbackNext(gen);
    } catch (e) {
      tkScanFallbackNext(gen);
    }
  });
}

function tkScanFinish(gen) {
  if (gen !== tkScanGen || !tkScanSession) return;
  const session = tkScanSession;
  if (!session.detailPhase && !session.detailStartedOnce) {
    const placeholders = [];
    for (let i = 0; i < tkHub.order.length; i++) {
      const p = tkHub.posts.get(tkHub.order[i]);
      if (p && (!Array.isArray(p.items) || p.items.length === 0)) placeholders.push(p.id);
    }
    if (placeholders.length) {
      session.detailStartedOnce = true;
      session.detailPhase = true;
      session.detailStartedAt = Date.now();
      session.detailQueue = placeholders.slice(0, TK_SCAN_FALLBACK_MAX);
      session.detailIndex = 0;
      session.detailLastAt = 0;
      session.detailFailure = false;
      tkHub.scan.state = 'scanning';
      tkHub.scan.errorKind = '';
      tkHubEmit();
      tkScanSetTimer(gen, 200, function () { tkScanFallbackTick(gen); });
      return;
    }
  }
  tkHub.scan.state = 'done';
  tkHub.scan.errorKind = '';
  if (session.detailFailure && !tkHub.scan.notice) tkHub.scan.notice = 'Some posts could not be loaded';
  tkScanCancelRun();
  tkHubEmit();
}

function tkScanStart(opts) {
  try {
    if (!tkScanInited) tkInitScan();
    const o = opts && typeof opts === 'object' ? opts : {};
    if (tkHub.scan.state === 'scanning') return tkScanSnapshot();
    const manual = o.manual !== false;
    if ((tkHub.scan.state === 'paused' || tkHub.scan.state === 'error') && !manual) {
      return tkScanSnapshot();
    }
    const route = tkHub.route || tkScanReadRoute();
    if (route.kind !== 'profile') {
      tkScanClearTimer();
      tkScanSession = null;
      tkHub.scan.errorKind = '';
      tkHub.scan.notice = '';
      tkScanSyncCounts();
      if (tkHub.scan.scannedItems > 0) tkHub.scan.state = 'done';
      else tkHub.scan.state = 'scanning';
      tkHubEmit();
      return tkScanSnapshot();
    }
    tkScanClearTimer();
    tkScanSession = null;
    const gen = tkScanGen;
    const st = tkSettings(readStore(TK_SETTINGS_KEY, {}));
    tkScanMaxPosts = st.maxPosts;
    tkHub.scan.state = 'scanning';
    tkHub.scan.notice = '';
    tkHub.scan.errorKind = '';
    tkHub.scan.capReached = false;
    const session = {
      gen: gen,
      noGrowth: 0,
      startedAt: Date.now(),
      detailPhase: false,
      detailStartedOnce: false,
      detailStartedAt: 0,
      detailQueue: null,
      detailIndex: 0,
      detailLastAt: 0,
      detailFailure: false,
      hasMoreSince: 0
    };
    tkScanSession = session;
    let changed = false;
    try { if (tkScanTrimPostsToCap()) changed = true; } catch (e) { /* ignore */ }
    try { if (tkScanAddPlaceholders()) changed = true; } catch (e) { /* ignore */ }
    tkScanSyncCounts();
    if (tkScanCheckCapNow()) {
      tkHubEmit();
      return tkScanSnapshot();
    }
    if (changed) tkHubEmit();
    else tkHubEmit();
    tkScanScheduleStep(gen, 0);
    return tkScanSnapshot();
  } catch (e) {
    return tkScanSnapshot();
  }
}

function tkScanStop() {
  tkScanCancelRun();
  tkHub.scan.state = 'stopped';
  tkHub.scan.notice = '';
  tkHub.scan.errorKind = '';
  tkHubEmit();
  return tkScanSnapshot();
}

function tkScanReset() {
  const route = tkScanReadRoute();
  tkScanResetStore(route, 'reset');
  tkHubEmit();
  return tkScanSnapshot();
}

function tkScanRescan() {
  tkScanStop();
  const route = tkScanReadRoute();
  tkScanScrollTop();
  tkScanResetStore(route, 'rescan', true);
  tkHubEmit();
  return tkScanStart({ manual: true });
}

// ---- localhost test hook ----------------------------------------------------

function tkScanInstallTestHook() {
  try {
    if (typeof window === 'undefined' || typeof location === 'undefined') return;
    if (typeof XFT_PAGE !== 'undefined' && XFT_PAGE !== 'tk') return;
    if (!/^(localhost|127\.0\.0\.1)$/.test(String(location.hostname || ''))) return;
    window.__XFT_TK_SCAN_FOR_TESTS = {
      hub: function () { return tkHub; },
      state: function () { return tkScanSnapshot(); },
      init: function () { return tkInitScan(); },
      start: function (opts) { return tkScanStart(opts); },
      stop: function () { return tkScanStop(); },
      reset: function () { return tkScanReset(); },
      rescan: function () { return tkScanRescan(); },
      capture: function (objOrText) { return tkScanCaptureSynthetic(objOrText); },
      route: function () { return tkScanCopyRoute(tkHub.route); },
      config: function (c) {
        if (!c || typeof c !== 'object') return;
        const d = Number(c.deadlineMs);
        if (Number.isFinite(d) && d > 0) tkScanDeadlineMs = Math.floor(d);
        const f = Number(c.fallbackDeadlineMs);
        if (Number.isFinite(f) && f > 0) tkScanFallbackDeadlineMs = Math.floor(f);
      }
    };
  } catch (e) { /* ignore */ }
}

tkScanInstallTestHook();
