// parse: Pure parsing/classification: reaction-count text (EN/VI), link filtering, link partition/group/filter, post sorting, size estimation. (split from the single-file userscript; see scripts/modules.json)
import { DEFAULT_CAP_BYTES, DEFAULT_SETTINGS } from './config.mjs';
import { IMG_EXT_RE, VID_EXT_RE } from './media.mjs';

// --- step 5: reaction count text parser (EN + VI), pure ---
// numbers carry XF's thousands separator (live 2026-11-19: "and 1,007
// others" — EN comma, VI dot); capture digits + separators, strip later
export const OTHERS_RE = /(?:and|và)\s+(\d[\d.,]*)\s+(?:others|người khác)\s*$/i;
// truncated-list badge tail (custom styles): "UserA, UserB +247",
// "UserA, UserB, … +247" — the name list is cut and the count rides a
// "+N" suffix instead of the stock "and N others" phrase
export const PLUS_RE = /(?:…|\.\.\.|,)?\s*\+\s*(\d[\d.,]*)\s*$/;
export const ELLIPSIS_RE = /…|\.{3}/g;
export const NAME_SEP_RE = /\s+(?:and|và)\s+/i;
const parseGroupedInt = (t) => parseInt(String(t).replace(/[\s.,]/g, ''), 10) || 0;

/**
 * Parse an XF reactionsBar-link text into a reaction count.
 * Observed live forms (2026-10-29): 'Aman899'; 'Em Bị Đâm and TrìnhCa8';
 * 'longdevilk3, thead, adidasphatt and 15 others'; VI: 'A, B và C', 'X và 5 người khác'.
 * Names are split on ',' and on terminal 'and'/'và'; a trailing
 * 'and|và N others|người khác' contributes N. Empty/null/no-bar input yields 0.
 *
 * 0.23.2 truncated-list shapes: the MOST-reacted post is the only one whose
 * name list XF truncates — stock renders 'A, B and N others', but custom
 * styles badge the tail as 'A, B +N' / 'A, B, … +N' or collapse to a bare
 * count ('247', '❤ 247'). Without these, a 200-react post parses as 2-3
 * and sorts to the bottom. A text with NO letters anywhere is treated as a
 * bare count badge (a name list always carries letters); ellipsis tokens
 * never count as names.
 *
 * 0.23.3 root cause (live element, 2026-11-19): XF number-formats the
 * count — 'A, B and 1,007 others' (EN ',' / VI '.'). \d+ stopped at the
 * separator, the others-phrase never matched, and '1,007 others' parsed
 * as two more NAMES. Every 1000+ post has mis-sorted since 0.4.1; the
 * badge shapes below are harmless extra robustness.
 */
export function parseReactionCount(text) {
  if (text === null || text === undefined) return 0;
  const s = String(text).trim().replace(/\s+/g, ' ');
  if (!s) return 0;
  // bare count badge: digits + icon/symbol noise only, no letters
  if (!/[a-zà-ỹ]/i.test(s)) {
    const digits = s.replace(/[^0-9]/g, '');
    if (digits) return parseInt(digits, 10) || 0;
    return 0; // icon-only / symbol noise — no count to read
  }
  let names = s;
  let others = 0;
  const m = s.match(OTHERS_RE);
  const p = m ? null : s.match(PLUS_RE);
  if (m) {
    others = parseGroupedInt(m[1]);
    names = s.slice(0, m.index);
  } else if (p) {
    others = parseGroupedInt(p[1]);
    names = s.slice(0, p.index);
  }
  let count = 0;
  names = names.replace(ELLIPSIS_RE, ','); // truncation markers are not names
  for (const commaPart of names.split(',')) {
    for (const part of commaPart.split(NAME_SEP_RE)) {
      if (part.trim()) count += 1;
    }
  }
  return count + others;
}

export function hostKey(host) {
  return String(host || '').toLowerCase().replace(/^www\./, '');
}

/**
 * Namespaced thread identity for per-thread caches and chat history (pure).
 * Includes origin (scheme+host+port), effective base path, route prefix
 * (`threads`/`t`) and thread id; a JSON array keeps the delimiter unambiguous
 * so no two route shapes can collide across subpath forums or matched origins.
 */
export function threadKeyFor(origin, basePath, prefix, id) {
  const s = (v) => String(v === null || v === undefined ? '' : v);
  return JSON.stringify([s(origin), s(basePath), s(prefix), s(id)]);
}

/**
 * Current page number from a thread pathname (pure): only a terminal
 * `/page-N` (optional trailing slash) counts — slug text such as
 * `/threads/page-2-title.123` is page 1.
 */
export function pageFromPathname(pathname) {
  const m = String(pathname === null || pathname === undefined ? '' : pathname).match(/\/page-(\d+)\/?$/);
  if (!m) return 1;
  const n = parseInt(m[1], 10);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

/** Decode one route slug segment safely; malformed percent-encoding falls back to the raw segment (pure). */
export function safeDecodeRouteSeg(seg) {
  const s = String(seg === null || seg === undefined ? '' : seg);
  try { return decodeURIComponent(s); } catch (e) { return s; }
}

/**
 * Normalize the Album Hosts setting (pure). Accepts the settings-form string
 * or a stored array; blank/absent adopts the shipped defaults, explicit
 * `none` (or an empty stored array = saved opt-out) yields [], otherwise
 * lowercase host tokens with leading wildcard dots stripped and duplicates
 * removed. Invalid tokens are ignored.
 */
export function normalizeAlbumHosts(value) {
  const defaults = (DEFAULT_SETTINGS.albumHosts || []).slice();
  if (value === null || value === undefined) return defaults;
  if (Array.isArray(value)) {
    if (!value.length) return []; // saved opt-out (explicit `none` persisted as [])
  } else if (typeof value === 'string') {
    value = value.split(',');
  } else {
    return defaults;
  }
  const out = [];
  let sawNone = false;
  for (const raw of value) {
    const h = String(raw === null || raw === undefined ? '' : raw).trim().toLowerCase().replace(/^[*.]+/, '');
    if (!h) continue;
    if (h === 'none') { sawNone = true; continue; }
    if (h.length >= 3 && /^[a-z0-9.*-]+$/.test(h) && out.indexOf(h) === -1) out.push(h);
  }
  if (sawNone) return [];
  return out.length ? out : defaults;
}

/**
 * Filter raw post-body hrefs down to external http(s) links (pure).
 * Drops: pure-# anchors, non-http(s), same-host links (www-insensitive,
 * port-aware), /members/ profile links, /post-N permalinks/share gadgets.
 */
export function filterLinks(hrefList, ownHost) {
  if (!Array.isArray(hrefList) || !ownHost) return [];
  const own = hostKey(ownHost);
  const out = [];
  for (const raw of hrefList) {
    if (typeof raw !== 'string' || raw === '') continue;
    if (raw.charAt(0) === '#') continue;
    if (!/^https?:\/\//i.test(raw)) continue;
    let u;
    try { u = new URL(raw); } catch (e) { continue; }
    if (u.pathname.indexOf('/members/') !== -1) continue;
    if (/\/post-\d+\/?$/.test(u.pathname)) continue;
    if (hostKey(u.host) === own) continue;
    out.push(u.href);
  }
  return out;
}

export function partitionLinks(hrefList) {
  const imageLinks = [];
  const videoLinks = [];
  const links = [];
  for (const raw of Array.isArray(hrefList) ? hrefList : []) {
    if (typeof raw !== 'string' || raw === '') continue;
    if (IMG_EXT_RE.test(raw)) imageLinks.push(raw);
    else if (VID_EXT_RE.test(raw)) videoLinks.push(raw);
    else links.push(raw);
  }
  return { imageLinks, videoLinks, links };
}

/** Hostname (www-stripped, lowercase, port kept) of a URL; '' when unparseable (pure). */
export function extractDomain(url) {
  if (typeof url !== 'string' || url === '') return '';
  try { return hostKey(new URL(url).host); } catch (e) { return ''; }
}

/**
 * Collapse consecutive same-post link items into one group per post (pure).
 * Items arrive in table order (record order, then link order), so a linear
 * scan is enough. Output: [{ r, pos, urls: [...] }, ...] — one per post.
 */
export function groupLinkItems(items) {
  const groups = [];
  for (const it of Array.isArray(items) ? items : []) {
    const lastG = groups[groups.length - 1];
    if (lastG && lastG.r.postId === it.r.postId) lastG.urls.push(it.url);
    else groups.push({ r: it.r, pos: it.pos, urls: [it.url] });
  }
  return groups;
}

/**
 * Links-tab search + column filters (pure).
 * query: case-insensitive substring of the URL OR the author name.
 * users/domains: Set of allowed values; null/undefined = no filtering.
 */
export function applyLinkFilters(items, opts) {
  const o = opts || {};
  const q = typeof o.query === 'string' ? o.query.trim().toLowerCase() : '';
  const users = o.users instanceof Set ? o.users : null;
  const domains = o.domains instanceof Set ? o.domains : null;
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (q && String(it.url).toLowerCase().indexOf(q) === -1
      && String(it.r.author || '').toLowerCase().indexOf(q) === -1) continue;
    if (users && !users.has(it.r.author || '')) continue;
    if (domains && !domains.has(extractDomain(it.url))) continue;
    out.push(it);
  }
  return out;
}

/**
 * Media grid filters (0.49.0, pure): search query matches URL, author, album
 * URL or poster URL (case-insensitive); users/hosts are Sets (null = no
 * filter). Preserves input order; input untouched.
 */
export function applyMediaFilters(items, opts) {
  const o = opts || {};
  const q = typeof o.query === 'string' ? o.query.trim().toLowerCase() : '';
  const users = o.users instanceof Set ? o.users : null;
  const hosts = o.hosts instanceof Set ? o.hosts : null;
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it) continue;
    const r = it.r || {};
    if (q) {
      const hay = [it.url, r.author, it.album, it.thumb].map((x) => String(x || '').toLowerCase()).join('\n');
      if (hay.indexOf(q) === -1) continue;
    }
    if (users && !users.has(r.author || '')) continue;
    if (hosts && !hosts.has(extractDomain(it.url))) continue;
    out.push(it);
  }
  return out;
}

/**
 * Sort post records: reactionCount desc, zero-reaction posts last,
 * ties keep thread (input) order. Returns a new array; input untouched.
 */
export function sortPosts(posts) {
  if (!Array.isArray(posts)) return [];
  const decorated = posts.map((p, i) => ({ p: p || {}, i }));
  decorated.sort((a, b) => {
    const ra = typeof a.p.reactionCount === 'number' && a.p.reactionCount > 0 ? a.p.reactionCount : 0;
    const rb = typeof b.p.reactionCount === 'number' && b.p.reactionCount > 0 ? b.p.reactionCount : 0;
    if (ra > 0 && rb > 0 && ra !== rb) return rb - ra;
    if (ra > 0 && rb <= 0) return -1;
    if (rb > 0 && ra <= 0) return 1;
    return a.i - b.i;
  });
  return decorated.map((d) => d.p);
}

/**
 * Persistence-cap gate (pure). Given a running byte total and a cap,
 * returns { totalBytes, capBytes, stopPersist } — stopPersist true means
 * the caller must stop writing to IndexedDB and keep data in memory.
 */
export function estimateSize(totalBytes, capBytes) {
  const cap = typeof capBytes === 'number' && capBytes > 0 ? capBytes : DEFAULT_CAP_BYTES;
  const total = typeof totalBytes === 'number' && isFinite(totalBytes) && totalBytes > 0 ? totalBytes : 0;
  return { totalBytes: total, capBytes: cap, stopPersist: total > cap };
}

// Post-byte accounting (pure): bytesByPost is a Map(postId -> bytes). Putting
// a record subtracts the previous size when overwriting; removing subtracts
// the recorded size. Totals never go negative.
export function usagePut(bytesByPost, total, postId, bytes) {
  const b = Math.max(0, Number(bytes) || 0);
  const prev = bytesByPost.has(postId) ? (bytesByPost.get(postId) || 0) : 0;
  bytesByPost.set(postId, b);
  return Math.max(0, (Number(total) || 0) - prev + b);
}
export function usageRemove(bytesByPost, total, postId) {
  if (!bytesByPost.has(postId)) return Math.max(0, Number(total) || 0);
  const prev = bytesByPost.get(postId) || 0;
  bytesByPost.delete(postId);
  return Math.max(0, (Number(total) || 0) - prev);
}

// Panel item ordering (0.23.0, modes 0.24.0): order the collected panel items
// items — media tiles and links rows share one item shape
// { r, url, pos, kind, ord } — by source-post page number or reaction
// count. Modes: 'default' (stream order — returns the SAME reference,
// allocation-free), 'latest' (newest first: pageN DESC, then pos DESC,
// then ord DESC — the exact reverse of the default walk), 'react'
// (reactionCount DESC). `r.pageN` (missing -> 1) and `r.reactionCount`
// (missing -> 0 — every item carries its post's count, zero-react posts
// included) come from the extraction record; react ties break by `pos`
// then `ord` so the sort is total and stable. Any other mode (undefined,
// or legacy 'page' stored 0.23.2–0.23.3, coerced at settings load)
// returns the same reference untouched.
export function orderItems(items, mode) {
  if (mode !== 'latest' && mode !== 'react') return items;
  const val = (it) => it && it.r || {};
  const tie = (a, b) => (a.pos - b.pos) || (a.ord - b.ord);
  const byLatest = (a, b) => ((val(b).pageN || 1) - (val(a).pageN || 1)) || ((b.pos - a.pos) || (b.ord - a.ord));
  const byReact = (a, b) => ((val(b).reactionCount || 0) - (val(a).reactionCount || 0)) || tie(a, b);
  return items.slice().sort(mode === 'react' ? byReact : byLatest);
}

// Auto-fetch page limit (pure): pageCount when maxPages <= 0 or pageCount <= 0,
// else the smaller of the two. 0/absent maxPages preserves full auto-fetch.
export function autoFetchPageLimit(pageCount, maxPages) {
  const pc = typeof pageCount === 'number' && isFinite(pageCount) ? pageCount : 0;
  const max = typeof maxPages === 'number' && isFinite(maxPages) ? maxPages : 0;
  if (max <= 0 || pc <= 0) return pc;
  return Math.min(pc, max);
}

// Page numbers a fetch run walks, in display-stable order (pure): default
// order ascends 1..limit; newestFirst (Sort: Latest) walks the newest `limit`
// pages downward (pageCount..pageCount-limit+1), skipping nothing — the
// runtime skips cached pages. Invalid/empty counts yield [].
export function fetchPageList(pageCount, maxPages, newestFirst) {
  const pc = typeof pageCount === 'number' && isFinite(pageCount) ? Math.floor(pageCount) : 0;
  if (pc <= 0) return [];
  const limit = autoFetchPageLimit(pc, maxPages);
  const out = [];
  for (let i = 0; i < limit; i++) out.push(newestFirst ? pc - i : i + 1);
  return out;
}
