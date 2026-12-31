// tiktok: Pure data model for public-page routes, SSR/API parsing, item normalization, clean-source quality picking, merge/flatten, scan caps, download jobs and zip naming. No DOM, no storage, no network, no hostnames.
import { sanitizeFileSeg, safeOuterName, cleanThreadTitle } from './zip.mjs';
import { safeDecodeRouteSeg } from './parse.mjs';

export const TK_SETTINGS_KEY = 'xfThreadTools:tkSettings';
export const TK_SCAN_MAX_POSTS = 10000;
export const TK_SCAN_MAX_ITEMS = 100000;
export const TK_SCAN_MAX_ITEMS_PER_POST = 100;
export const TK_DEFAULT_SETTINGS = { dismissLoginWall: 1, autoScan: 1, maxPosts: 0, groupByPost: 0 };

function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function asArray(v) { return Array.isArray(v) ? v : []; }
function numOr0(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// ---- settings ---------------------------------------------------------------
export function tkSettings(raw) {
  let src = raw;
  if (typeof src === 'string') {
    try { src = JSON.parse(src); } catch (e) { src = null; }
  }
  const o = isObj(src) ? src : {};
  const bin = (v, def) => {
    if (v === true || v === 1) return 1;
    if (v === false || v === 0) return 0;
    return def;
  };
  let maxPosts = 0;
  const mp = o.maxPosts;
  if (typeof mp === 'number' && Number.isFinite(mp)) maxPosts = Math.floor(mp);
  else if (typeof mp === 'string' && mp.trim() !== '' && Number.isFinite(Number(mp))) maxPosts = Math.floor(Number(mp));
  if (!(maxPosts > 0)) maxPosts = 0;
  if (maxPosts > TK_SCAN_MAX_POSTS) maxPosts = TK_SCAN_MAX_POSTS;
  return {
    dismissLoginWall: bin(o.dismissLoginWall, TK_DEFAULT_SETTINGS.dismissLoginWall),
    autoScan: bin(o.autoScan, TK_DEFAULT_SETTINGS.autoScan),
    maxPosts,
    groupByPost: bin(o.groupByPost, TK_DEFAULT_SETTINGS.groupByPost)
  };
}

// ---- routes -----------------------------------------------------------------
function routePath(loc) {
  try {
    if (typeof loc === 'string') {
      const s = loc.trim();
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
        try { return (new URL(s).pathname || '') .split(/[?#]/)[0]; } catch (e) { return ''; }
      }
      return s.split(/[?#]/)[0];
    }
    if (!loc || typeof loc !== 'object') return '';
    let p = loc.pathname;
    if (typeof p !== 'string') {
      if (typeof loc.href === 'string') {
        try { p = new URL(loc.href).pathname || ''; } catch (e) { p = ''; }
      } else p = '';
    }
    return String(p).split(/[?#]/)[0];
  } catch (e) {
    return '';
  }
}

export function tkRouteKind(pathname) {
  const p = routePath(pathname);
  if (!p) return 'other';
  if (/^\/login(?:[/?#]|$)/.test(p)) return 'login';
  if (/^\/@[^/]+\/?$/.test(p)) return 'profile';
  if (/^\/@[^/]+\/(?:video|photo)\/\d+\/?$/.test(p)) return 'post';
  if (/^\/t\/[^/]+\/?$/.test(p)) return 'short';
  if (/^\/embed\/v2\/\d+(?:\/.*)?$/.test(p) || /^\/embed\/@[^/]+(?:\/.*)?$/.test(p)) return 'embed';
  return 'other';
}

export function tkRouteInfo(loc) {
  const p = routePath(loc);
  const kind = tkRouteKind(p);
  const out = { kind: kind, handle: '', postId: '', mediaKind: '', token: '' };
  if (kind === 'profile') {
    const m = /^\/@([^/]+)\/?$/.exec(p);
    if (m) out.handle = safeDecodeRouteSeg(m[1]).trim();
  } else if (kind === 'post') {
    const m = /^\/@([^/]+)\/(video|photo)\/(\d+)\/?$/.exec(p);
    if (m) {
      out.handle = safeDecodeRouteSeg(m[1]).trim();
      out.mediaKind = m[2];
      out.postId = m[3];
    }
  } else if (kind === 'short') {
    const m = /^\/t\/([^/]+)\/?$/.exec(p);
    if (m) out.token = safeDecodeRouteSeg(m[1]);
  } else if (kind === 'embed') {
    const m = /^\/embed\/v2\/(\d+)(?:\/.*)?$/.exec(p);
    if (m) {
      out.postId = m[1];
    } else {
      const e = /^\/embed\/@([^/]+)(?:\/(.*))?$/.exec(p);
      if (e) {
        out.handle = safeDecodeRouteSeg(e[1]).trim();
        const rest = e[2] || '';
        const mm = /^(video|photo)\/(\d+)/.exec(rest);
        if (mm) { out.mediaKind = mm[1]; out.postId = mm[2]; }
      }
    }
  }
  return out;
}

// ---- parsing helpers --------------------------------------------------------
function cleanUrl(u) {
  if (typeof u !== 'string') return '';
  const s = u.trim();
  if (!s || !/^https?:\/\//i.test(s)) return '';
  try {
    const p = new URL(s);
    if (p.protocol !== 'http:' && p.protocol !== 'https:') return '';
    return s;
  } catch (e) {
    return '';
  }
}

function collectUrlStrings(v, out) {
  if (!v) return;
  if (typeof v === 'string') {
    const u = cleanUrl(v);
    if (u) out.push(u);
    return;
  }
  if (Array.isArray(v)) {
    for (const x of v) collectUrlStrings(x, out);
    return;
  }
  if (isObj(v)) {
    for (const k of ['UrlList', 'urlList', 'url_list', 'urls', 'Urls']) if (v[k] !== undefined) collectUrlStrings(v[k], out);
    for (const k of ['src', 'url', 'Url', 'playAddr', 'PlayAddr']) if (v[k] !== undefined) collectUrlStrings(v[k], out);
    if (v.Uri !== undefined) collectUrlStrings(v.Uri, out);
    if (v.uri !== undefined) collectUrlStrings(v.uri, out);
  }
}

function isBadEntry(e) {
  if (!isObj(e)) return false;
  if (e.playable === false || e.playable === 0 || e.isPlayable === false) return true;
  if (e.valid === false || e.valid === 0 || e.isValid === false || e.isValid === 0) return true;
  if (e.unplayable === true || e.invalid === true) return true;
  return false;
}

function codecTier(codec) {
  const c = String(codec || '').toLowerCase();
  if (/avc1|h\.?264/.test(c)) return 2;
  if (/hvc1|h\.?265|hevc/.test(c)) return 1;
  return 0;
}

function cmpVideoCand(a, b) {
  const aa = numOr0(a.width) * numOr0(a.height);
  const ba = numOr0(b.width) * numOr0(b.height);
  if (aa !== ba) return ba - aa;
  const ah = numOr0(a.height), bh = numOr0(b.height);
  if (ah !== bh) return bh - ah;
  const ab = numOr0(a.bitrate), bb = numOr0(b.bitrate);
  if (ab !== bb) return bb - ab;
  const as = numOr0(a.size), bs = numOr0(b.size);
  if (as !== bs) return bs - as;
  const ac = codecTier(a.codec), bc = codecTier(b.codec);
  if (ac !== bc) return bc - ac;
  return 0;
}

function stableSortCands(list) {
  return list.map((c, i) => ({ c: c, i: i })).sort((x, y) => cmpVideoCand(x.c, y.c) || (x.i - y.i)).map((x) => x.c);
}

function candidateUsable(c) {
  if (!isObj(c)) return false;
  if (!cleanUrl(c.url)) return false;
  if (c.watermarked === true) return false;
  if (isBadEntry(c)) return false;
  if (c.invalid === true) return false;
  const src = String(c.source || '').toLowerCase();
  if (src && /watermark|download/.test(src)) return false;
  return true;
}

function newAcc() {
  return { posts: [], user: null, hasMore: false, hasMoreSeen: false, cursor: '', rawStatus: null, badStatus: null, okStatus: null, statusMsg: '' };
}

function noteStatusInfo(acc, src) {
  if (!isObj(src)) return;
  const sc = src.statusCode !== undefined ? src.statusCode : src.status_code;
  const sm = src.statusMsg !== undefined ? src.statusMsg : (src.status_msg !== undefined ? src.status_msg : '');
  if (sc !== undefined && sc !== null && sc !== '') {
    if (acc.rawStatus === null) acc.rawStatus = sc;
    const n = Number(sc);
    if (!Number.isFinite(n) || n !== 0) {
      if (!acc.badStatus) acc.badStatus = { statusCode: sc, statusMsg: typeof sm === 'string' ? sm : '' };
    } else if (!acc.okStatus) {
      acc.okStatus = { statusCode: sc, statusMsg: typeof sm === 'string' ? sm : '' };
    }
  }
  if (typeof sm === 'string' && sm && !acc.statusMsg) acc.statusMsg = sm;
}

function readPagingFlags(acc, containers) {
  if (acc.hasMoreSeen) return;
  for (const c of containers) {
    if (!isObj(c)) continue;
    const v = c.hasMore !== undefined ? c.hasMore : c.has_more;
    if (v !== undefined && v !== null) {
      acc.hasMore = !!v;
      acc.hasMoreSeen = true;
      return;
    }
  }
}

function readCursorField(acc, containers) {
  if (acc.cursor) return;
  for (const c of containers) {
    if (!isObj(c)) continue;
    const v = c.cursor !== undefined ? c.cursor : (c.maxCursor !== undefined ? c.maxCursor : c.max_cursor);
    if (v !== undefined && v !== null && typeof v !== 'object') {
      acc.cursor = String(v);
      return;
    }
  }
}

function addListToAcc(list, acc) {
  const items = [];
  for (const raw of asArray(list)) {
    const p = tkNormalizeItemStruct(raw);
    if (p) items.push(p);
  }
  if (items.length) acc.posts = tkMergePosts(acc.posts, items);
}

function extractItemEntry(raw, acc) {
  if (!raw || typeof raw !== 'object') return;
  const p = tkNormalizeItemStruct(raw);
  if (p) acc.posts = tkMergePosts(acc.posts, [p]);
}

function readUserFrom(container, acc) {
  if (!isObj(container)) return;
  const cands = [];
  if (isObj(container.userInfo)) {
    if (isObj(container.userInfo.user)) cands.push(container.userInfo.user);
    cands.push(container.userInfo);
  }
  if (isObj(container.userDetail)) {
    if (isObj(container.userDetail.user)) cands.push(container.userDetail.user);
    cands.push(container.userDetail);
  }
  if (isObj(container.user)) cands.push(container.user);
  for (const u of cands) {
    if (!isObj(u)) continue;
    const id = u.id !== undefined && u.id !== null ? String(u.id) : '';
    const handle = String(u.uniqueId || u.unique_id || u.handle || '').replace(/^@+/, '').trim();
    const secUid = String(u.secUid || u.sec_uid || '');
    if (!id && !handle) continue;
    if (!acc.user) acc.user = { id: id, handle: handle, secUid: secUid };
    else {
      if (!acc.user.id && id) acc.user.id = id;
      if (!acc.user.handle && handle) acc.user.handle = handle;
      if (!acc.user.secUid && secUid) acc.user.secUid = secUid;
    }
    return;
  }
}

function extractContainer(container, acc) {
  if (!isObj(container)) return;
  noteStatusInfo(acc, container);
  readPagingFlags(acc, [container]);
  readCursorField(acc, [container]);
  if (isObj(container.itemInfo)) {
    noteStatusInfo(acc, container.itemInfo);
    extractItemEntry(container.itemInfo.itemStruct || container.itemInfo, acc);
  }
  if (container.itemStruct !== undefined) extractItemEntry(container.itemStruct, acc);
  for (const k of ['itemList', 'item_list', 'items', 'awemeList', 'aweme_list']) {
    if (Array.isArray(container[k])) {
      addListToAcc(container[k], acc);
      readPagingFlags(acc, [container]);
      readCursorField(acc, [container]);
    }
  }
}

// ---- rehydration parsing ----------------------------------------------------
export function tkParseRehydration(input) {
  const acc = newAcc();
  let obj = input;
  if (typeof input === 'string') {
    const s = input.trim();
    if (!s) return { posts: [], user: null, state: 'empty', hasMore: null, hasMoreSeen: false, rawStatus: null };
    try { obj = JSON.parse(s); } catch (e) {
      return { posts: [], user: null, state: 'error', hasMore: null, hasMoreSeen: false, rawStatus: null };
    }
  }
  if (obj === null || obj === undefined) return { posts: [], user: null, state: 'empty', hasMore: null, hasMoreSeen: false, rawStatus: null };
  if (Array.isArray(obj)) {
    addListToAcc(obj, acc);
    return finishRehydration(acc);
  }
  if (!isObj(obj)) return { posts: [], user: null, state: 'error', hasMore: null, hasMoreSeen: false, rawStatus: null };

  const def = obj.__DEFAULT_SCOPE__;
  if (isObj(def)) {
    for (const key of Object.keys(def)) {
      const scope = def[key];
      if (!isObj(scope)) continue;
      extractContainer(scope, acc);
      readUserFrom(scope, acc);
    }
  }

  readUserFrom(obj, acc);
  const src = isObj(obj.source) ? obj.source : null;
  if (src) {
    readUserFrom(src, acc);
    extractContainer(src, acc);
    if (isObj(src.data)) {
      const d = src.data;
      noteStatusInfo(acc, d);
      readPagingFlags(acc, [d]);
      readCursorField(acc, [d]);
      extractContainer(d, acc);
      for (const k of ['videoList', 'video_list']) if (Array.isArray(d[k])) addListToAcc(d[k], acc);
      if (d.videoData !== undefined) {
        if (Array.isArray(d.videoData)) addListToAcc(d.videoData, acc);
        else if (isObj(d.videoData)) extractItemEntry(d.videoData, acc);
      }
      if (d.video !== undefined && isObj(d.video) && d.video.id) extractItemEntry(d.video, acc);
      readUserFrom(d, acc);
    }
  }
  if (isObj(obj.data)) {
    const d = obj.data;
    extractContainer(d, acc);
    for (const k of ['videoList', 'video_list']) if (Array.isArray(d[k])) addListToAcc(d[k], acc);
    if (d.videoData !== undefined) {
      if (Array.isArray(d.videoData)) addListToAcc(d.videoData, acc);
      else if (isObj(d.videoData)) extractItemEntry(d.videoData, acc);
    }
    readUserFrom(d, acc);
  }
  for (const k of ['videoList', 'video_list']) if (Array.isArray(obj[k])) addListToAcc(obj[k], acc);
  if (obj.videoData !== undefined) {
    if (Array.isArray(obj.videoData)) addListToAcc(obj.videoData, acc);
    else if (isObj(obj.videoData)) extractItemEntry(obj.videoData, acc);
  }
  extractContainer(obj, acc);
  readUserFrom(obj, acc);
  return finishRehydration(acc);
}

function finishRehydration(acc) {
  let state = 'empty';
  if (acc.posts.length > 0) state = 'ok';
  else {
    const st = acc.badStatus || acc.okStatus;
    if (st) {
      state = tkClassifyStatus({ statusCode: st.statusCode, statusMsg: st.statusMsg || acc.statusMsg || '', hasItems: false }).state;
    } else state = 'empty';
  }
  return { posts: acc.posts, user: acc.user, state: state, hasMore: acc.hasMoreSeen ? !!acc.hasMore : null, hasMoreSeen: acc.hasMoreSeen, rawStatus: acc.rawStatus };
}

// ---- item list / detail parsing --------------------------------------------
export function tkParseItemListResponse(obj) {
  let o = obj;
  if (typeof o === 'string') {
    try { o = JSON.parse(o); } catch (e) { return { posts: [], hasMore: null, hasMoreSeen: false, cursor: '', state: 'error' }; }
  }
  if (!isObj(o)) return { posts: [], hasMore: null, hasMoreSeen: false, cursor: '', state: 'error' };
  const acc = newAcc();
  let root = o;
  const hasRootList = Array.isArray(o.itemList) || Array.isArray(o.item_list) || Array.isArray(o.items);
  if (!hasRootList && isObj(o.data)) root = o.data;
  noteStatusInfo(acc, o);
  if (root !== o) noteStatusInfo(acc, root);
  readPagingFlags(acc, [root, o]);
  readCursorField(acc, [root, o]);
  let list = null;
  for (const k of ['itemList', 'item_list', 'items']) {
    if (Array.isArray(root[k])) { list = root[k]; break; }
  }
  if (!list) {
    for (const k of ['itemList', 'item_list', 'items']) {
      if (Array.isArray(o[k])) { list = o[k]; break; }
    }
  }
  if (list) addListToAcc(list, acc);
  let state;
  if (acc.posts.length > 0) state = 'ok';
  else if (acc.badStatus) state = tkClassifyStatus({ statusCode: acc.badStatus.statusCode, statusMsg: acc.badStatus.statusMsg || acc.statusMsg || '', hasItems: false }).state;
  else if (list !== null || acc.okStatus) state = 'empty';
  else state = 'error';
  return { posts: acc.posts, hasMore: acc.hasMoreSeen ? !!acc.hasMore : null, hasMoreSeen: acc.hasMoreSeen, cursor: acc.cursor, state: state };
}

export function tkParseDetailResponse(obj) {
  let o = obj;
  if (typeof o === 'string') {
    try { o = JSON.parse(o); } catch (e) { return { posts: [], state: 'error', hasMore: null, hasMoreSeen: false }; }
  }
  if (o === null || o === undefined) return { posts: [], state: 'error', hasMore: null, hasMoreSeen: false };
  const acc = newAcc();
  if (Array.isArray(o)) {
    addListToAcc(o, acc);
    return { posts: acc.posts, state: acc.posts.length ? 'ok' : 'empty', hasMore: null, hasMoreSeen: false };
  }
  if (!isObj(o)) return { posts: [], state: 'error', hasMore: null, hasMoreSeen: false };
  noteStatusInfo(acc, o);
  const containers = [o];
  if (isObj(o.data)) containers.push(o.data);
  if (isObj(o.itemInfo)) containers.push(o.itemInfo);
  if (isObj(o.videoDetail)) containers.push(o.videoDetail);
  for (const c of containers) {
    extractContainer(c, acc);
  }
  extractItemEntry(o, acc);
  const more = { hasMore: acc.hasMoreSeen ? !!acc.hasMore : null, hasMoreSeen: acc.hasMoreSeen };
  if (acc.posts.length > 0) return Object.assign({ posts: acc.posts, state: 'ok' }, more);
  const st = acc.badStatus || acc.okStatus;
  if (st) {
    const state = tkClassifyStatus({ statusCode: st.statusCode, statusMsg: st.statusMsg || acc.statusMsg || '', hasItems: false }).state;
    return Object.assign({ posts: [], state: state }, more);
  }
  return Object.assign({ posts: [], state: 'empty' }, more);
}

// ---- status classification --------------------------------------------------
export function tkClassifyStatus(info) {
  const i = isObj(info) ? info : {};
  const hsRaw = i.httpStatus !== undefined ? i.httpStatus : i.http_status;
  const hs = hsRaw === undefined || hsRaw === null || hsRaw === '' ? NaN : Number(hsRaw);
  const scRaw = i.statusCode !== undefined ? i.statusCode : i.status_code;
  const sc = scRaw === undefined || scRaw === null || scRaw === '' ? NaN : Number(scRaw);
  const hasItems = typeof i.hasItems === 'boolean' ? i.hasItems : undefined;
  const kind = String(i.kind || '').toLowerCase();

  if (i.redirectedToLogin === true || i.redirected_to_login === true || kind === 'login' || i.loginRequired === true || i.login_required === true) {
    return { state: 'login', reason: 'login-required' };
  }
  if (kind === 'challenge' || kind === 'captcha' || i.challenge === true || i.captcha === true) {
    return { state: 'challenge', reason: 'challenge' };
  }
  if (kind === 'private' || i.private === true || i.isPrivate === true) {
    return { state: 'private', reason: 'private' };
  }
  if (kind === 'rate' || kind === 'ratelimit' || kind === 'rate-limit' || i.rateLimited === true || i.rateLimit === true) {
    return { state: 'rate', reason: 'rate-limit' };
  }
  if (Number.isFinite(hs) && hs > 0) {
    if (hs === 401) return { state: 'login', reason: 'http-401' };
    if (hs === 403) return { state: 'challenge', reason: 'http-403' };
    if (hs === 429) return { state: 'rate', reason: 'http-429' };
    if (hs === 404) return { state: 'empty', reason: 'http-404' };
    if (hs >= 400) return { state: 'error', reason: 'http-' + Math.floor(hs) };
  }
  if (scRaw !== undefined && scRaw !== null && scRaw !== '') {
    if (Number.isFinite(sc) && sc !== 0) return { state: 'error', reason: 'status-' + Math.floor(sc) };
    if (!Number.isFinite(sc)) return { state: 'error', reason: 'status-' + String(scRaw).slice(0, 32) };
  }
  if (hasItems === true) return { state: 'ok', reason: '' };
  if (hasItems === false) return { state: 'empty', reason: 'empty' };
  if (Number.isFinite(hs) && hs >= 200 && hs < 300) return { state: 'ok', reason: '' };
  return { state: 'ok', reason: '' };
}

// ---- normalization ----------------------------------------------------------
function extractVideoPoster(video) {
  for (const k of ['originCover', 'origin_cover', 'cover', 'Cover', 'coverUrl', 'cover_url', 'dynamicCover', 'dynamic_cover']) {
    const v = video[k];
    if (!v) continue;
    if (typeof v === 'string') {
      const u = cleanUrl(v);
      if (u) return u;
    } else if (isObj(v)) {
      const arr = [];
      collectUrlStrings(v, arr);
      if (arr[0]) return arr[0];
    }
  }
  return '';
}

function extractImagePostCover(imagePost) {
  const c = imagePost && (imagePost.cover || imagePost.Cover);
  if (!c) return '';
  if (typeof c === 'string') return cleanUrl(c);
  if (isObj(c)) {
    const arr = [];
    const iu = c.imageURL !== undefined ? c.imageURL : c.image_url;
    if (iu !== undefined) collectUrlStrings(iu, arr);
    for (const k of ['urlList', 'url_list', 'url', 'src']) if (c[k] !== undefined) collectUrlStrings(c[k], arr);
    return arr[0] || '';
  }
  return '';
}

function extractVideoCandidates(video) {
  const out = [];
  const seen = new Set();
  const add = (rawUrl, meta) => {
    const url = cleanUrl(rawUrl);
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({
      url: url,
      width: numOr0(meta.width),
      height: numOr0(meta.height),
      bitrate: numOr0(meta.bitrate),
      codec: meta.codec || '',
      size: numOr0(meta.size),
      source: meta.source
    });
  };
  const vW = numOr0(video.width !== undefined ? video.width : video.Width);
  const vH = numOr0(video.height !== undefined ? video.height : video.Height);

  const bitrateLists = [video.bitrateInfo, video.BitrateInfo, video.bitrate_info, video.bit_rate, video.bitRate, video.bitrates];
  for (const list of bitrateLists) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!isObj(entry) || isBadEntry(entry)) continue;
      const pa = entry.PlayAddr !== undefined ? entry.PlayAddr
        : (entry.playAddr !== undefined ? entry.playAddr
          : (entry.play_addr !== undefined ? entry.play_addr : entry));
      if (isBadEntry(pa)) continue;
      const paObj = isObj(pa) ? pa : null;
      const urls = [];
      if (typeof pa === 'string') {
        const u = cleanUrl(pa);
        if (u) urls.push(u);
      } else if (Array.isArray(pa)) collectUrlStrings(pa, urls);
      else if (paObj) {
        if (paObj.UrlList !== undefined) collectUrlStrings(paObj.UrlList, urls);
        if (paObj.urlList !== undefined) collectUrlStrings(paObj.urlList, urls);
        if (paObj.url_list !== undefined) collectUrlStrings(paObj.url_list, urls);
        for (const k of ['Uri', 'uri', 'src', 'url', 'Url']) if (paObj[k] !== undefined) collectUrlStrings(paObj[k], urls);
      }
      if (isObj(entry) && entry !== paObj) {
        if (entry.UrlList !== undefined) collectUrlStrings(entry.UrlList, urls);
        if (entry.urlList !== undefined) collectUrlStrings(entry.urlList, urls);
        if (entry.url_list !== undefined) collectUrlStrings(entry.url_list, urls);
        for (const k of ['Uri', 'uri', 'src', 'url']) if (entry[k] !== undefined) collectUrlStrings(entry[k], urls);
      }
      const w = numOr0(paObj && (paObj.Width !== undefined ? paObj.Width : paObj.width))
        || numOr0(entry.Width !== undefined ? entry.Width : entry.width) || vW;
      const h = numOr0(paObj && (paObj.Height !== undefined ? paObj.Height : paObj.height))
        || numOr0(entry.Height !== undefined ? entry.Height : entry.height) || vH;
      const bitrate = numOr0(entry.Bitrate !== undefined ? entry.Bitrate
        : (entry.bitrate !== undefined ? entry.bitrate
          : (entry.bit_rate !== undefined ? entry.bit_rate : (paObj && paObj.bitrate))));
      const size = numOr0(paObj && (paObj.DataSize !== undefined ? paObj.DataSize
        : (paObj.dataSize !== undefined ? paObj.dataSize : paObj.data_size)))
        || numOr0(entry.DataSize !== undefined ? entry.DataSize
          : (entry.dataSize !== undefined ? entry.dataSize
            : (entry.data_size !== undefined ? entry.data_size : entry.size)));
      const codecRaw = entry.CodecType !== undefined ? entry.CodecType
        : (entry.codecType !== undefined ? entry.codecType
          : (entry.codec !== undefined ? entry.codec
            : (entry.codec_type !== undefined ? entry.codec_type
              : (paObj && (paObj.CodecType !== undefined ? paObj.CodecType : paObj.codecType)))));
      const codec = typeof codecRaw === 'string' ? codecRaw.trim().toLowerCase() : '';
      for (const u of urls) add(u, { width: w, height: h, bitrate: bitrate, codec: codec, size: size, source: 'bitrateInfo' });
    }
  }

  const playFields = [video.playAddr, video.play_addr, video.PlayAddr, video.playAddrHigh, video.src];
  for (const pf of playFields) {
    if (!pf || isBadEntry(pf)) continue;
    const urls = [];
    if (typeof pf === 'string') {
      const u = cleanUrl(pf);
      if (u) urls.push(u);
    } else if (isObj(pf)) {
      if (pf.UrlList !== undefined) collectUrlStrings(pf.UrlList, urls);
      if (pf.urlList !== undefined) collectUrlStrings(pf.urlList, urls);
      if (pf.url_list !== undefined) collectUrlStrings(pf.url_list, urls);
      for (const k of ['src', 'url', 'Url', 'Uri', 'uri']) if (pf[k] !== undefined) collectUrlStrings(pf[k], urls);
    }
    const w = (isObj(pf) && (numOr0(pf.width) || numOr0(pf.Width))) || vW;
    const h = (isObj(pf) && (numOr0(pf.height) || numOr0(pf.Height))) || vH;
    const bitrate = isObj(pf) ? numOr0(pf.bitrate !== undefined ? pf.bitrate : pf.Bitrate) : 0;
    const size = isObj(pf) ? numOr0(pf.size !== undefined ? pf.size
      : (pf.DataSize !== undefined ? pf.DataSize
        : (pf.dataSize !== undefined ? pf.dataSize : pf.data_size))) : 0;
    const codecRaw = isObj(pf) ? (pf.codec !== undefined ? pf.codec
      : (pf.CodecType !== undefined ? pf.CodecType : pf.codecType)) : undefined;
    const codec = typeof codecRaw === 'string' ? codecRaw.trim().toLowerCase() : '';
    for (const u of urls) add(u, { width: w, height: h, bitrate: bitrate, codec: codec, size: size, source: 'playAddr' });
  }
  return stableSortCands(out);
}

function imageMarkerTier(url, explicitOriginal) {
  if (explicitOriginal) return 2;
  const s = String(url || '').toLowerCase();
  if (/(^|[\/_.-])(orig|original|origin|raw)([\/_.?-]|$)/.test(s)) return 2;
  return 1;
}

function cmpImageCand(a, b) {
  const aa = numOr0(a.width) * numOr0(a.height);
  const ba = numOr0(b.width) * numOr0(b.height);
  if (aa !== ba) return ba - aa;
  const at = imageMarkerTier(a.url, a.original);
  const bt = imageMarkerTier(b.url, b.original);
  if (at !== bt) return bt - at;
  return 0;
}

function collectImageEntries(v, out, ctx) {
  const cw = ctx && ctx.width ? ctx.width : 0;
  const ch = ctx && ctx.height ? ctx.height : 0;
  const corig = !!(ctx && ctx.original);
  if (typeof v === 'string') {
    const u = cleanUrl(v);
    if (u) out.push({ url: u, width: cw, height: ch, original: corig });
    return;
  }
  if (!v) return;
  if (Array.isArray(v)) {
    for (const x of v) collectImageEntries(x, out, ctx);
    return;
  }
  if (!isObj(v)) return;
  const wRaw = v.width !== undefined ? v.width : (v.Width !== undefined ? v.Width : (v.w !== undefined ? v.w : cw));
  const hRaw = v.height !== undefined ? v.height : (v.Height !== undefined ? v.Height : (v.h !== undefined ? v.h : ch));
  const w = numOr0(wRaw) || cw;
  const h = numOr0(hRaw) || ch;
  const q = String(v.quality || v.role || v.type || '').toLowerCase();
  const orig = v.isOriginal === true || v.original === true || v.is_original === true
    || /^(orig|original|origin|source|high|hd)$/.test(q) || corig;
  const next = { width: w, height: h, original: orig };
  for (const k of ['src', 'url', 'Url', 'uri', 'Uri']) {
    if (typeof v[k] === 'string') collectImageEntries(v[k], out, next);
  }
  for (const k of ['UrlList', 'urlList', 'url_list', 'urls', 'Urls', 'imageURL', 'ImageURL']) {
    if (v[k] !== undefined) collectImageEntries(v[k], out, next);
  }
}

function extractImageCandidates(img) {
  const iu = img.imageURL !== undefined ? img.imageURL
    : (img.image_url !== undefined ? img.image_url
      : (img.ImageURL !== undefined ? img.ImageURL : undefined));
  const iw = numOr0(img.width !== undefined ? img.width : (isObj(iu) ? (iu.width !== undefined ? iu.width : iu.Width) : 0));
  const ih = numOr0(img.height !== undefined ? img.height : (isObj(iu) ? (iu.height !== undefined ? iu.height : iu.Height) : 0));
  const raw = [];
  if (iu !== undefined) collectImageEntries(iu, raw, { width: iw, height: ih, original: false });
  for (const k of ['urlList', 'UrlList', 'url_list']) {
    if (img[k] !== undefined) collectImageEntries(img[k], raw, { width: iw, height: ih, original: false });
  }
  const ordered = raw.map((e, i) => ({ e: e, i: i })).sort((x, y) => cmpImageCand(x.e, y.e) || (x.i - y.i));
  const out = [];
  const seen = new Set();
  for (const x of ordered) {
    const e = x.e;
    if (!e.url || seen.has(e.url)) continue;
    seen.add(e.url);
    out.push({ url: e.url, width: e.width, height: e.height, bitrate: 0, codec: '', size: 0, source: 'image', original: !!e.original });
  }
  return out;
}

const VIDEO_KEYS = ['playAddr', 'play_addr', 'PlayAddr', 'downloadAddr', 'download_addr', 'download', 'bitrateInfo', 'BitrateInfo', 'bitrate_info', 'bit_rate', 'bitRate', 'playAddrHigh', 'src', 'cover', 'originCover', 'origin_cover', 'dynamicCover', 'dynamic_cover', 'width', 'height', 'duration', 'uri', 'Uri', 'id'];

function hasVideoData(video) {
  if (typeof video === 'string') return !!cleanUrl(video);
  if (!isObj(video)) return false;
  for (const k of VIDEO_KEYS) {
    const v = video[k];
    if (v !== undefined && v !== null && v !== '' && v !== false) return true;
  }
  return false;
}

export function tkNormalizeItemStruct(raw) {
  let r = raw;
  if (isObj(r) && r.id === undefined && isObj(r.itemStruct)) r = r.itemStruct;
  if (isObj(r) && r.id === undefined && isObj(r.itemInfo) && isObj(r.itemInfo.itemStruct)) r = r.itemInfo.itemStruct;
  if (!isObj(r)) return null;
  const idRaw = r.id;
  if (idRaw === undefined || idRaw === null || String(idRaw).trim() === '') return null;
  if (r.isAd === true || r.isAd === 1 || r.adInfo || r.isLive === true || r.isLive === 1 || r.liveInfo) return null;
  const id = String(idRaw).trim();
  const author = isObj(r.author) ? r.author : (isObj(r.authorInfo) ? r.authorInfo : null);
  const handle = author ? String(author.uniqueId || author.unique_id || author.handle || '').replace(/^@+/, '').trim() : '';
  const ct = Number(r.createTime !== undefined ? r.createTime : r.create_time);
  const createTime = Number.isFinite(ct) ? ct : 0;

  const imagePost = isObj(r.imagePost) ? r.imagePost
    : (isObj(r.image_post) ? r.image_post : null);
  const images = imagePost && Array.isArray(imagePost.images) ? imagePost.images : null;
  const video = r.video !== undefined ? r.video : r.videoInfo;
  const posterCover = extractImagePostCover(imagePost);

  const items = [];
  if (images && images.length > 0) {
    const cover = posterCover;
    const limit = Math.min(images.length, TK_SCAN_MAX_ITEMS_PER_POST);
    for (let i = 0; i < limit; i++) {
      const img = isObj(images[i]) ? images[i] : {};
      const cands = extractImageCandidates(img);
      const item = {
        key: id + ':' + i,
        postId: id,
        index: i,
        kind: 'image',
        poster: cands.length ? cands[0].url : cover,
        width: cands.length ? cands[0].width : numOr0(img.width !== undefined ? img.width : (isObj(img.imageURL) && (img.imageURL.width !== undefined ? img.imageURL.width : img.imageURL.Width))),
        height: cands.length ? cands[0].height : numOr0(img.height !== undefined ? img.height : (isObj(img.imageURL) && (img.imageURL.height !== undefined ? img.imageURL.height : img.imageURL.Height))),
        candidates: cands,
        playable: null,
        hasCleanSource: cands.length > 0
      };
      item.playable = tkPickPreview(item);
      items.push(item);
    }
  } else if (hasVideoData(video)) {
    const v = isObj(video) ? video : { playAddr: video };
    const cands = extractVideoCandidates(v);
    const poster = extractVideoPoster(v);
    let width = numOr0(v.width !== undefined ? v.width : v.Width);
    let height = numOr0(v.height !== undefined ? v.height : v.Height);
    if ((!width || !height) && cands.length) {
      const best = tkPickBestVideo({ kind: 'video', candidates: cands });
      if (best) {
        if (!width) width = best.width;
        if (!height) height = best.height;
      }
    }
    const item = {
      key: id + ':0',
      postId: id,
      index: 0,
      kind: 'video',
      poster: poster,
      width: width,
      height: height,
      candidates: cands,
      playable: null,
      hasCleanSource: cands.length > 0
    };
    item.playable = tkPickPreview(item);
    items.push(item);
  } else {
    return null;
  }
  return { id: id, handle: handle, createTime: createTime, items: items };
}

// ---- quality pickers --------------------------------------------------------
export function tkPickBestVideo(item) {
  const list = item && Array.isArray(item.candidates) ? item.candidates : [];
  let best = null;
  for (const c of list) {
    if (!candidateUsable(c)) continue;
    if (best === null || cmpVideoCand(c, best) < 0) best = c;
  }
  return best;
}

export function tkPickBestImage(item) {
  const list = item && Array.isArray(item.candidates) ? item.candidates : [];
  for (const c of list) {
    if (candidateUsable(c)) return c;
  }
  return null;
}

export function tkPickPreview(item) {
  if (!item || typeof item !== 'object') return null;
  if (item.kind === 'image') return tkPickBestImage(item);
  const list = Array.isArray(item.candidates) ? item.candidates : [];
  let best = null;
  for (const c of list) {
    if (!candidateUsable(c)) continue;
    if (codecTier(c.codec) < 2) continue;
    if (best === null || cmpVideoCand(c, best) < 0) best = c;
  }
  if (best) return best;
  return tkPickBestVideo(item);
}

// ---- merge / flatten --------------------------------------------------------
function cloneCandidate(c) {
  return isObj(c) ? Object.assign({}, c) : c;
}
function cloneItem(it) {
  if (!isObj(it)) return it;
  const out = Object.assign({}, it);
  out.candidates = Array.isArray(it.candidates) ? it.candidates.map(cloneCandidate) : [];
  return out;
}
function clonePost(p) {
  if (!isObj(p)) return null;
  const out = Object.assign({}, p);
  out.items = Array.isArray(p.items) ? p.items.map(cloneItem) : [];
  return out;
}

function pickMoreComplete(cur, next) {
  const cc = Array.isArray(cur.candidates) ? cur.candidates.length : 0;
  const nc = Array.isArray(next.candidates) ? next.candidates.length : 0;
  if (nc > cc) return next;
  if (nc < cc) return cur;
  if (!cur.hasCleanSource && next.hasCleanSource) return next;
  if (!cur.poster && next.poster) return next;
  return cur;
}

function mergePost(a, b) {
  const out = clonePost(a);
  for (const k of Object.keys(b)) {
    if (k === 'items' || k === 'id') continue;
    if (b[k] === undefined) continue;
    if (k === 'handle' || k === 'createTime' || out[k] === undefined || out[k] === '' || out[k] === null) out[k] = b[k];
  }
  const aItems = Array.isArray(out.items) ? out.items : [];
  const bItems = Array.isArray(b.items) ? b.items : [];
  if (!aItems.length) out.items = bItems.map(cloneItem);
  else if (!bItems.length) out.items = aItems;
  else {
    const byKey = new Map();
    const order = [];
    const addItem = (it) => {
      if (!isObj(it)) return;
      const key = it.key !== undefined && it.key !== null ? String(it.key) : (String(it.postId !== undefined ? it.postId : out.id) + ':' + String(it.index !== undefined ? it.index : 0));
      if (byKey.has(key)) byKey.set(key, pickMoreComplete(byKey.get(key), it));
      else {
        byKey.set(key, it);
        order.push(key);
      }
    };
    aItems.forEach(addItem);
    bItems.forEach(addItem);
    out.items = order.map((k) => cloneItem(byKey.get(k)));
    out.items.sort((x, y) => (Number(x && x.index) || 0) - (Number(y && y.index) || 0));
  }
  return out;
}

export function tkMergePosts(existing, incoming) {
  const out = [];
  const index = new Map();
  const push = (p) => {
    if (!isObj(p) || p.id === undefined || p.id === null || String(p.id) === '') return;
    const id = String(p.id);
    if (index.has(id)) {
      const at = index.get(id);
      out[at] = mergePost(out[at], p);
    } else {
      index.set(id, out.length);
      out.push(clonePost(p));
    }
  };
  for (const p of asArray(existing)) push(p);
  for (const p of asArray(incoming)) push(p);
  return out;
}

export function tkFlattenItems(posts) {
  const items = [];
  const byKey = {};
  for (const post of asArray(posts)) {
    if (!isObj(post)) continue;
    const list = Array.isArray(post.items) ? post.items.slice() : [];
    list.sort((a, b) => (Number(a && a.index) || 0) - (Number(b && b.index) || 0));
    for (const it of list) {
      if (!isObj(it)) continue;
      items.push(it);
      if (it.key !== undefined && it.key !== null) {
        const k = String(it.key);
        if (!Object.prototype.hasOwnProperty.call(byKey, k)) byKey[k] = it;
      }
    }
  }
  return { items: items, byKey: byKey };
}

// ---- caps -------------------------------------------------------------------
export function tkScanCapReached(postCount, itemCount, maxPosts) {
  const pc = Math.max(0, Math.floor(Number(postCount) || 0));
  const ic = Math.max(0, Math.floor(Number(itemCount) || 0));
  const mp = Number(maxPosts);
  const configured = Number.isFinite(mp) && mp > 0 ? Math.floor(mp) : Infinity;
  const postCap = Math.min(configured, TK_SCAN_MAX_POSTS);
  if (pc >= postCap) return { reached: true, reason: 'post-cap' };
  if (ic >= TK_SCAN_MAX_ITEMS) return { reached: true, reason: 'item-cap' };
  return { reached: false, reason: '' };
}

// ---- download jobs / zip naming --------------------------------------------
export function tkBuildDownloadJobs(posts, opts) {
  const o = isObj(opts) ? opts : {};
  const keyFilter = Array.isArray(o.keys) ? new Set(o.keys.map((k) => String(k))) : null;
  const postIdFilter = o.postId !== undefined && o.postId !== null && String(o.postId) !== '' ? String(o.postId) : '';
  const grouped = o.groupByPost === true || Number(o.groupByPost) === 1;
  const jobs = [];
  const seen = new Set();
  for (const post of asArray(posts)) {
    if (!isObj(post)) continue;
    const pid = post.id !== undefined && post.id !== null ? String(post.id) : '';
    if (keyFilter === null && postIdFilter && pid !== postIdFilter) continue;
    for (const item of asArray(post.items)) {
      if (!isObj(item)) continue;
      const itemPid = item.postId !== undefined && item.postId !== null && String(item.postId) !== '' ? String(item.postId) : pid;
      const index = Number.isFinite(Number(item.index)) ? Math.max(0, Math.floor(Number(item.index))) : 0;
      const key = item.key !== undefined && item.key !== null ? String(item.key) : (itemPid + ':' + index);
      if (keyFilter !== null && !keyFilter.has(key)) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      const kind = item.kind === 'video' ? 'video' : 'image';
      const safePid = sanitizeFileSeg(itemPid) || 'post';
      const nn = String(index + 1).padStart(2, '0');
      const ext = kind === 'video' ? '.mp4' : '.jpg';
      const typeDir = kind === 'video' ? 'Videos' : 'Pics';
      let dir;
      let name;
      if (grouped) {
        dir = 'post_' + safePid + '/' + typeDir;
        name = nn + ext;
      } else {
        dir = typeDir;
        name = 'post_' + safePid + '_' + nn + ext;
      }
      const entry = dir + '/' + name;
      const cands = Array.isArray(item.candidates) ? item.candidates.slice() : [];
      const job = { key: key, kind: kind, postId: itemPid, index: index, name: name, dir: dir, entry: entry, candidates: cands };
      if (!cands.length) job.error = 'no clean source';
      jobs.push(job);
    }
  }
  return { jobs: jobs, total: jobs.length };
}

export function tkZipName(opts) {
  const o = isObj(opts) ? opts : {};
  const handleRaw = o.handle !== undefined && o.handle !== null ? String(o.handle).trim().replace(/^@+/, '') : '';
  const handle = cleanThreadTitle(safeOuterName(handleRaw)) || '';
  const pidRaw = o.postId !== undefined && o.postId !== null && String(o.postId) !== ''
    ? String(o.postId)
    : (o.id !== undefined && o.id !== null ? String(o.id) : '');
  const target = cleanThreadTitle(safeOuterName(pidRaw)) || '';
  let base = 'TikTok';
  if (handle && target) base = '@' + handle + ' - ' + target + ' - TikTok';
  else if (handle) base = '@' + handle + ' - TikTok';
  else if (target) base = target + ' - TikTok';
  base = safeOuterName(base).slice(0, 146).trim() || 'TikTok';
  return { zipName: base + '.zip' };
}
