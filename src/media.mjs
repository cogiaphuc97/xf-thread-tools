// media: Pure media classification and resolution helpers: image/video extension gates, smilie + boilerplate fingerprint, image landing-page parse, HQ .md/.th candidate chain, album page/API parse. (split from the single-file userscript; see scripts/modules.json)
export const IMG_EXT_RE = /\.(jpe?g|png|gif|webp|avif|bmp)(?:[?#]|$)/i;
export const VID_EXT_RE = /\.(mp4|webm|mkv|mov|avi|m4v)(?:[?#]|$)/i;

/**
 * Partition post-body hrefs into media links (image/video file URLs, which
 * belong on the Files/Videos tabs, not Links) and page links (pure).
 */
// Boilerplate fingerprint: a URL that appears in the posts of N or more
// DISTINCT authors is signature/"sent via app" footer content, not something
// any one author posted. Catches both real signatures (flickr gear lists,
// proxy-wrapped banner images) and forum-injected footers that live inside
// the post body markup with no structural marker at all.
export function boilerplateUrls(records, minAuthors) {
  const min = minAuthors || 3;
  const authors = new Map();
  const add = (u, r) => {
    const u2 = String(u || '');
    if (!u2 || /^(data|blob):/i.test(u2)) return;
    if (!authors.has(u2)) authors.set(u2, new Set());
    authors.get(u2).add(String(r.author || ''));
  };
  for (const r of Array.isArray(records) ? records : []) {
    for (const u of (r.links || [])) add(u, r);
    for (const u of (r.images || [])) add(u, r);
  }
  const out = new Set();
  for (const [u, set] of authors) if (set.size >= min) out.add(u);
  return out;
}

// Smilie detector: raw OR decodeURIComponent'd URL — lazy-image themes wrap
// smilies in image proxies where the /smilies/ path only exists percent-
// encoded (proxy.php?image=https%3A%2F%2F…%2Fsmilies%2Fx.png), so testing the
// raw string alone lets them through both the extraction and render gates.
export function isSmilieUrl(u) {
  const s = String(u || '');
  if (!s) return false;
  let d = s;
  try { d = decodeURIComponent(s); } catch (e) { /* malformed escape — raw test still applies */ }
  return s.indexOf('/smilies/') !== -1 || s.indexOf('/smilie.') !== -1
    || d.indexOf('/smilies/') !== -1 || d.indexOf('/smilie.') !== -1;
}

// Image-page resolution: some hosts embed a RE-ENCODED copy (random uuid,
// /th/ directory, ...) while the original full-quality file is only linked
// from the image's own landing page (/img/<short-id>, no extension). The
// landing href is captured at extraction; the page is fetched and parsed
// for its direct-image carriers when quality matters (viewer, downloads).
export function imagePageHref(href) {
  try {
    const u = new URL(String(href || ''), 'https://x.invalid');
    if (!/^https?:$/.test(u.protocol)) return '';
    if (!/^\/img\/[A-Za-z0-9_-]{3,64}$/.test(u.pathname)) return '';
    return u.origin + u.pathname;
  } catch (e) { return ''; }
}
// Ordered direct-image candidates from a landing page's HTML, by carrier
// trust: meta-refresh redirect > og:image/twitter:image > <img src> > <a>
// links. Signed URLs (?s=…) keep their query verbatim.
export function parseImagePage(html) {
  const h = String(html || '');
  if (!h) return [];
  const out = [];
  const unesc = (s) => s.replace(/\\\//g, '/').replace(/&amp;/g, '&').replace(/&quot;/g, '"');
  const IMG_EXT = /\.(jpe?g|png|webp|gif|avif)([?#]|$)/i;
  const push = (s) => {
    const t = unesc(String(s || '')).trim();
    if (/^https?:\/\//i.test(t) && IMG_EXT.test(t) && out.indexOf(t) === -1) out.push(t);
  };
  const rf = h.match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"']+)["']/i)
    || h.match(/<meta[^>]+content=["'][^"']*url=([^"']+)["'][^>]+http-equiv=["']?refresh["']?/i);
  if (rf) push(rf[1]);
  const ogs = h.matchAll(/<meta[^>]+(?:property|name)=["'](?:og:image(?::secure_url)?|twitter:image(?::src)?)["'][^>]+content=["']([^"']+)["']/gi);
  for (const m of ogs) push(m[1]);
  const ogs2 = h.matchAll(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image(?::secure_url)?|twitter:image(?::src)?)["']/gi);
  for (const m of ogs2) push(m[1]);
  const imgs = h.matchAll(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/gi);
  for (const m of imgs) push(m[1]);
  const links = h.matchAll(/<a[^>]+href=["'](https?:\/\/[^"']+)["']/gi);
  for (const m of links) push(m[1]);
  return out;
}
// JSON data endpoint answer for image landing pages: {image:{original_url}}
// — the SPA's own API carries the direct, UNSIGNED original.
export function parseImageApiResponse(text) {
  try {
    const j = JSON.parse(String(text || ''));
    const im = j && j.image;
    const u = im && String(im.original_url || '');
    if (u && /^https?:\/\//.test(u)) return u;
  } catch (e) { /* not JSON — fall back to the page parser */ }
  return '';
}
// HQ image candidate chain: post-body images with a `.md`/`.th` marker
// before the extension are MEDIUM variants. Two shapes: marker-only
// `<uuid>.md.jpg` (full size = same path minus the marker) and
// dims-prefixed `<WxH>_<name>.md.jpg`. Shape-based only (no hostnames);
// hosts without the marker never enter the chain. Candidates walk
// drop-marker(+dims) → drop-marker → the post URL itself.
export const HQ_IMG_RE = /^(.*\/)(.+)\.(md|th)\.(jpe?g|png|webp|gif)$/i;
export function hqCandidates(url) {
  const s = String(url || '');
  // Match the marker chain on the URL PATHNAME only: a query string or hash
  // (signed CDN URLs) is split off first and copied verbatim onto every
  // derived candidate, so signature params survive and a `?x=.md.jpg` in a
  // query never triggers the chain.
  const q = s.search(/[?#]/);
  const head = q < 0 ? s : s.slice(0, q);
  const tail = q < 0 ? '' : s.slice(q);
  const slash = head.lastIndexOf('/');
  const dir = slash >= 0 ? head.slice(0, slash + 1) : '';
  const file = slash >= 0 ? head.slice(slash + 1) : head;
  const m = file.match(/^(.+)\.(md|th)\.(jpe?g|png|webp|gif)$/i);
  if (!m) return [url];
  const d = m[1].match(/^(\d+x\d+)_(.+)$/);
  const cands = [dir + (d ? d[2] : m[1]) + '.' + m[3] + tail]; // drop marker (+ dims if present)
  if (d) cands.push(dir + m[1] + '.' + m[3] + tail);           // drop marker, keep dims
  cands.push(url);
  return cands;
}
// Attachment servers that store video files under /data/video/<dir>/<id>-<hash>.mp4
// render a sibling thumb at /data/attachments/<dir>/<id>-<hash>.jpg — same
// id and hash, different family dir and extension. Inline <video> posts
// carry no poster and no unfurl card, so this sibling is the only preview
// source. Returns '' for any other URL shape (non-video dirs, foreign
// extensions, non-http).
export function derivedVideoPoster(u) {
  const m = String(u || '').match(/^(https?:\/\/[^?#]+?)\/data\/video\/(\d+)\/([A-Za-z0-9_-]+)\.mp4(?:[?#]|$)/);
  return m ? m[1] + '/data/attachments/' + m[2] + '/' + m[3] + '.jpg' : '';
}

// Forum "external link exit" gates: the href points back at the forum
// itself (an interstitial the addon serves) while the real target is the
// anchor's visible text (XF autolinks render the full URL) or a base64url
// token in a t=v1.<b64>.<sig> query param. Shape-based — no gate path or
// hostname is matched, so it works for any forum running such a gate.
// Returns the unwrapped absolute URL, or '' when nothing unwrap-safe was
// found (caller keeps the raw href).
export function unwrapExitLink(href, text, forumOrigin) {
  const h = String(href || '');
  const t = String(text || '').trim();
  let u = null;
  try { u = new URL(h, forumOrigin); } catch (e) { return ''; }
  if (u.origin !== forumOrigin) return ''; // only forum-internal hrefs are gates
  if (/^https?:\/\/\S+$/i.test(t)) {
    try { if (new URL(t).origin !== forumOrigin) return t; } catch (e) { /* text not a parseable URL */ }
  }
  const tok = u.searchParams.get('t') || '';
  const b = tok.match(/^v1\.([A-Za-z0-9_-]+)\./);
  if (b) {
    try {
      const pad = '='.repeat((4 - (b[1].length % 4)) % 4);
      const d = atob(b[1].replace(/-/g, '+').replace(/_/g, '/') + pad);
      if (/^https?:\/\//i.test(d)) return d;
    } catch (e) { /* malformed token */ }
  }
  // other redirect-gate families: plain absolute-URL query params
  for (const k of ['url', 'u', 'to', 'target', 'link']) {
    const v = u.searchParams.get(k) || '';
    if (/^https?:\/\//i.test(v)) {
      try { if (new URL(v).origin !== forumOrigin) return v; } catch (e) { /* skip */ }
    }
  }
  return '';
}

// Album pages (path /a/<id>): hosts that group many files behind one
// landing page. The id charset allows dots — XF-style keys are
// `<slug>.<id>` (e.g. /a/some-model-album-pics.3tkY1 — shape from a
// real-world miss), and a dot was what silently dropped such albums at
// CLASSIFICATION.
// Cross-host callers also guard against the forum's own /a/ routes (same
// test the /d/ reclassification uses).
export function isAlbumPageUrl(u) {
  const s = String(u || '');
  if (!/^https?:\/\//i.test(s)) return false;
  const path = s.replace(/^https?:\/\/[^/]+/i, '').split(/[?#]/)[0];
  return /^\/a\/[A-Za-z0-9_.-]{3,64}$/.test(path);
}

// Folder list pages: file hosts that group files behind a short list link
// (path /l/<id>) or an encrypted folder link (path /folder/<id>). Row only
// — no expansion parser exists for either family.
export function isListPageUrl(u) {
  const s = String(u || '');
  if (!/^https?:\/\//i.test(s)) return false;
  const path = s.replace(/^https?:\/\/[^/]+/i, '').split(/[?#]/)[0];
  return /^\/(?:l|folder)\/[A-Za-z0-9_-]{3,64}$/.test(path);
}

// Link-preview cards on forums that rewrite every external link to a
// forum-internal /goto/… redirect: the anchor text is the page title (not a
// URL), so the exit-gate text unwrap finds nothing, and the real target
// lives only on the card (data-url). Pure media shapes only — album pages,
// short-slug file pages and folder lists (user scope 0.41.0: a video page or
// a channel card is not listed). Returns the card URL, or '' when the href
// is not a forum-internal redirect, the card carries nothing usable, or the
// target is not a media shape (the caller keeps its own unwrap path).
export function unfurlCardTarget(href, cardUrl, forumOrigin) {
  const h = String(href || '');
  const c = String(cardUrl || '').trim();
  if (!/^(https?:\/\/|\/)/i.test(h) || !/^https?:\/\//i.test(c)) return ''; // a gate href is a rooted path
  let gu; try { gu = new URL(h, forumOrigin); } catch (e) { return ''; }
  if (gu.origin !== forumOrigin) return '';
  let cu; try { cu = new URL(c); } catch (e) { return ''; }
  if (cu.origin === forumOrigin) return '';
  if (isAlbumPageUrl(c) || isListPageUrl(c)) return cu.href;
  return /^\/d\/[A-Za-z0-9_-]{3,64}$/.test(cu.pathname) ? cu.href : '';
}

// Album display name from the album page HTML <title> (pure). Empty string
// when absent — callers fall back to the URL slug. The page is already
// fetched for child parsing, so this costs no extra request.
export function parseAlbumTitle(html) {
  const m = String(html || '').match(/<title[^>]*>([^<]{1,300})<\/title>/i);
  if (!m) return '';
  return m[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

// Album group display name (pure): parsed page/API title, else the last
// slug segment of the URL PATHNAME (query/hash stripped, trailing slash
// ignored). Never returns a raw URL as a label — '?' when no slug shape
// exists.
export function albumDisplayName(url, name) {
  const nm = String(name || '').trim();
  if (nm) return nm;
  const s = String(url || '');
  if (!s) return '?';
  let path = s;
  try { path = new URL(s, 'https://x.invalid').pathname || ''; } catch (e) { path = s.split(/[?#]/)[0]; }
  const segs = path.split('/').filter(Boolean);
  const last = segs[segs.length - 1] || '';
  return /^[A-Za-z0-9_.-]{3,64}$/.test(last) ? last : '?';
}

// Scan a balanced JS array literal starting at the `[` index while
// respecting quoted strings (single/double/backtick) and escapes. Returns
// { inner, end } or null when unterminated.
function scanJsArray(src, start) {
  if (String(src || '').charAt(start) !== '[') return null;
  let depth = 0;
  let quote = '';
  for (let i = start; i < src.length; i++) {
    const c = src.charAt(i);
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = '';
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '[') { depth++; continue; }
    if (c === ']') {
      depth--;
      if (depth === 0) return { inner: src.slice(start + 1, i), end: i + 1 };
    }
  }
  return null;
}

// Top-level `{ ... }` object literals inside an already-extracted array
// body, separator-agnostic (CRLF, compact `},{`, `}, {` all work) and
// quote-aware so braces inside strings never split an entry.
function splitJsObjects(body) {
  const out = [];
  const s = String(body || '');
  let depth = 0, quote = '', start = -1;
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = '';
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '{') { if (depth === 0) start = i; depth++; continue; }
    if (c === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start >= 0) { out.push(s.slice(start, i + 1)); start = -1; }
      }
    }
  }
  return out;
}

// Pure album result classification for the tile/callback contract:
// null = fetch failure (cooldown + Retry), [] = confirmed empty (empty
// state, never Retry), non-empty array = ok.
export function albumResultState(children) {
  if (children === null || children === undefined) return 'failed';
  return Array.isArray(children) && children.length ? 'ok' : 'empty';
}

// Bounded album walk helpers: cap ids and logical requests per album so a
// hostile/huge album page cannot trigger an unbounded sequential fetch
// chain. Every id costs at most two requests (info hop + auth hop).
export const ALBUM_WALK_MAX_IDS = 200;
export const ALBUM_WALK_MAX_REQUESTS = 400;
export const ALBUM_WALK_MAX_PAGES = 10;
export function boundAlbumWalk(ids, maxIds, maxRequests) {
  const src = Array.isArray(ids) ? ids : [];
  const maxI = Number.isFinite(maxIds) && maxIds >= 0 ? Math.floor(maxIds) : ALBUM_WALK_MAX_IDS;
  const maxR = Number.isFinite(maxRequests) && maxRequests >= 0 ? Math.floor(maxRequests) : ALBUM_WALK_MAX_REQUESTS;
  const byIds = src.slice(0, maxI);
  const byReq = byIds.slice(0, Math.floor(maxR / 2));
  return { ids: byReq, truncated: byReq.length < src.length };
}

// Server-rendered album page parser: each grid item block carries the
// filename in a title attr, a download href (/f/<slug>) and an absolute
// thumbnail img. Archive/other extensions are skipped — only playable
// media becomes a grid child. Relative hrefs resolve against the album
// page URL. Returns [{url, kind, thumb}].
export function parseAlbumPage(html, baseUrl) {
  const h = String(html || '');
  const out = [];
  if (!h) return out;
  const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  // ---- bunkr-shaped album pages (0.27): the server-rendered .theItem grid
  // is gone — the file list ships as a JS array assignment inside a script
  // tag (the visual grid hydrates from it client-side):
  //   window.albumFiles = [ { id: 1, name: "uuid.ext",
  //     original: 'Pretty Name.jpg', slug: 'abc123', size: 123 ,
  //     timestamp: "…" }, … ];
  // When the array carries media it IS the authoritative list — stray markup
  // elsewhere on the page cannot inject junk children (the old parser's
  // exactly-one-stray-match bug). Children point at the /f/<slug> file page
  // with thumb '' (styled tile + poster fetch at the cell; the /f/ resolver
  // carries the direct stream). Escaped \' inside names unescapes.
  const afStart = h.match(/window\.albumFiles\s*=\s*\[/);
  if (afStart) {
    // Brace-balanced array scan (quotes/escapes respected) so a `]` inside
    // a name never truncates the list; object splitting is separator-agnostic
    // (CRLF, compact `},{`, `}, {` all parse). A fallback line parser covers
    // an array whose object literals are too odd for the brace scan.
    const start = afStart.index + afStart[0].length - 1;
    const arr = scanJsArray(h, start);
    const jsUnesc = (s) => s.replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\//g, '/').replace(/\\\\/g, '\\');
    const parseBlocks = (blocks) => {
      for (const b of blocks) {
        const om = b.match(/(?:^|[,{\s])['"]?original['"]?\s*:\s*'((?:\\.|[^'])*)'/)
          || b.match(/(?:^|[,{\s])['"]?original['"]?\s*:\s*"((?:\\.|[^"])*)"/);
        const sm = b.match(/(?:^|[,{\s])['"]?slug['"]?\s*:\s*'([^']*)'/)
          || b.match(/(?:^|[,{\s])['"]?slug['"]?\s*:\s*"([^"]*)"/);
        if (!om || !sm || !sm[1]) continue;
        const name = jsUnesc(om[1]);
        const kind = VID_EXT_RE.test(name) ? 'video' : (IMG_EXT_RE.test(name) ? 'image' : '');
        if (!kind) continue; // archives / unknown — not grid media
        let url = '';
        try { url = new URL('/f/' + jsUnesc(sm[1]), baseUrl).href; } catch (e) { continue; }
        out.push({ url: url, kind: kind, thumb: '', name: name });
      }
    };
    if (arr) {
      const blocks = splitJsObjects(arr.inner);
      if (blocks.length) parseBlocks(blocks);
      else {
        const lines = arr.inner.split(/\r?\n/);
        let acc = '';
        for (const line of lines) {
          acc += line + '\n';
          if (/\bslug\s*:/.test(line)) { parseBlocks([acc]); acc = ''; }
        }
      }
    }
    if (out.length) return out;
  }
  // ---- turbo-shaped album shells (0.40.0): no item markup at all — the
  // grid hydrates client-side from a plain-JS array with unquoted keys and
  // JSON-escaped slashes:
  //   const FILES = [ { id:"abc", name:"clip.mov", size: 1 , thumb:"https:\/\/…", views: 1 }, … ];
  // A file's id doubles as its video id, so the child is the /embed/<id>
  // URL the generic stream resolver already turns into a direct stream (the
  // page's own /d/<id> links 404 without a same-site Referer, and carry no
  // server-rendered player).
  const tf = h.match(/\b(?:const|let|var)\s+FILES\s*=\s*(\[[\s\S]*?\])\s*[;\n]/);
  if (tf) {
    for (const b of tf[1].match(/\{[^{}]*\}/g) || []) {
      const im = b.match(/\bid:\s*"([A-Za-z0-9_-]{3,64})"/);
      const nm = b.match(/\bname:\s*"((?:[^"\\]|\\.)*)"/);
      if (!im || !nm) continue;
      const name = nm[1].replace(/\\\//g, '/');
      const kind = VID_EXT_RE.test(name) ? 'video' : (IMG_EXT_RE.test(name) ? 'image' : '');
      if (!kind) continue; // archives / unknown — not grid media
      let url = '';
      try { url = new URL('/embed/' + im[1], baseUrl).href; } catch (e) { continue; }
      const th = b.match(/\bthumb:\s*"((?:[^"\\]|\\.)*)"/);
      const thumb = th ? th[1].replace(/\\\//g, '/') : '';
      out.push({ url: url, kind: kind, thumb: /^https?:\/\//.test(thumb) ? thumb : '', name: name });
    }
    if (out.length) return out;
  }
  // split on the item-block class marker; each chunk is one item's markup
  const blocks = h.split(/class="[^"]*\btheItem\b/).slice(1);
  for (const b of blocks) {
    const t = b.match(/title="([^"]{1,300})"/);
    const name = t ? unesc(t[1]) : '';
    const href = b.match(/href="(\/f\/[A-Za-z0-9_-]{3,64})"/);
    if (!name || !href) continue;
    const kind = VID_EXT_RE.test(name) ? 'video' : (IMG_EXT_RE.test(name) ? 'image' : '');
    if (!kind) continue; // archives / unknown — not grid media
    let url = '';
    try { url = new URL(href[1], baseUrl).href; } catch (e) { continue; }
    const th = b.match(/src="(https?:\/\/[^"]+)"/); // icons are relative — absolute srcs only
    out.push({ url: url, kind: kind, thumb: th ? unesc(th[1]) : '' });
  }
  // ---- erome-shaped album pages (0.26 US-002): server-rendered lightbox
  // markup. Images: <div class="img" data-src="FULL"> (data-src is the
  // original; the inline img shares its URL — reuse it as the tile thumb,
  // the thumb-cache caps it). Videos: <video poster=...><source src=...
  // res='720'> — lightbox and inline players duplicate each video; dedupe
  // by src, keep the highest-res source.
  const seen = new Set(out.map((c) => c.url));
  for (const m of h.matchAll(/<div\b[^>]*class="img"[^>]*data-src="(https?:\/\/[^"]+)"/g)) {
    const u = unesc(m[1]);
    if (!u || seen.has(u) || !IMG_EXT_RE.test(u)) continue;
    seen.add(u);
    out.push({ url: u, kind: 'image', thumb: u });
  }
  for (const m of h.matchAll(/<video\b([^>]*)>([\s\S]*?)<\/video>/g)) {
    const attrs = m[1] || '';
    const body = m[2] || '';
    const pm = attrs.match(/poster="([^"]+)"/);
    let best = '', bestRes = -1;
    for (const s of body.matchAll(/<source\b[^>]*\ssrc="([^"]+)"[^>]*>/g)) {
      const rm = s[0].match(/res=["'](\d+)["']/);
      const res = rm ? parseInt(rm[1], 10) : 0;
      if (res > bestRes || (res === bestRes && !best)) { best = unesc(s[1]); bestRes = res; }
    }
    if (best && !seen.has(best) && VID_EXT_RE.test(best)) {
      seen.add(best);
      out.push({ url: best, kind: 'video', thumb: pm ? unesc(pm[1]) : '' });
    }
  }
  return out;
}

// JSON album API parser (SPA hosts whose /a/ page is an empty shell but
// expose <origin>/api/albums/<id>): images[] entries carry the DIRECT
// original url plus a thumb; kind comes from mime. pageId is the item's
// own landing-page id — used to dedup against the same image embedded in
// a post at medium quality. Returns {children, lastPage} | null.
export function parseAlbumApiResponse(text) {
  try {
    const j = JSON.parse(String(text || ''));
    if (!j || !Array.isArray(j.images)) return null;
    const children = [];
    for (const im of j.images) {
      if (!im || typeof im.original_url !== 'string' || !/^https?:\/\//.test(im.original_url)) continue;
      const mime = String(im.mime || '');
      const kind = mime.indexOf('video/') === 0 ? 'video' : (mime.indexOf('image/') === 0 ? 'image' : '');
      if (!kind) continue;
      children.push({
        url: im.original_url,
        kind: kind,
        thumb: typeof im.thumb_url === 'string' ? im.thumb_url : '',
        pageId: typeof im.encoded_id === 'string' ? im.encoded_id : ''
      });
    }
    const pag = j.pagination || {};
    const last = Math.max(1, parseInt(pag.last_page, 10) || 1);
    // album display name (SPA hosts): name or title field, else '' -> slug fallback
    const nm = typeof j.name === 'string' ? j.name : (typeof j.title === 'string' ? j.title : '');
    return { children: children, lastPage: last, name: nm };
  } catch (e) { return null; }
}


// pairUnfurlPosters (0.25.2): some hosts embed a video as a plain
// <video> tag preceded by XF's link-preview card, and the card's
// bbCodeBlockUnfurl-image IS the poster frame (the video file itself has
// no og:image to fetch). seq is a document-ordered flat walk of the post
// body — ['u', posterUrl, 'v', videoSrc, …] — collected by one combined
// querySelectorAll. A video pairs with the NEAREST PRECEDING unconsumed
// unfurl image (XF renders the card right before its video); an unfurl
// with no following video (image-host cards) is ignored, and a video with
// no preceding card stays posterless.
export function pairUnfurlPosters(seq) {
  const out = {};
  let pending = '';
  for (let i = 0; i + 1 < seq.length; i += 2) {
    if (seq[i] === 'u') pending = seq[i + 1];
    else if (seq[i] === 'v' && pending) { out[seq[i + 1]] = pending; pending = ''; }
  }
  return out;
}

// ---- gofile-shaped SPA albums (0.26 US-003) ----
// These hosts serve an empty app shell for /d/<id> and answer content from
// a JSON API at api.<registrable-domain> with a guest-account token. The
// /d/ path shape is shared with the file-page VIDEO adapter family, so
// album routing is gated by a HOST LIST (settings.albumHosts): gofile is
// default-on (public API, committed in DEFAULT_SETTINGS), anything else
// opts in via the settings field.
export function albumHostMatches(url, hosts) {
  let h = '';
  try { h = new URL(String(url || '')).hostname.toLowerCase(); } catch (e) { return false; }
  if (!h) return false;
  const list = Array.isArray(hosts) ? hosts : [];
  for (const raw of list) {
    const s = String(raw || '').trim().toLowerCase().replace(/^[*.]+/, '');
    if (s && (h === s || h.slice(-(s.length + 1)) === '.' + s)) return true;
  }
  return false;
}

// pageUrl -> API origin: keep the registrable domain (drop app subdomains)
// and prefix api. Multi-label public suffixes are handled with a small
// shape table: when the TLD is a 2-letter country code AND the label before
// it is a common second-level category (`co.uk`, `com.au`, …), the
// registrable domain keeps three labels (foo.co.uk, not api.co.uk). Anything
// else keeps the last two labels (app.example.io -> example.io). No port
// kept: the content API is a separate service, not the page origin.
const MULTI_LABEL_SUFFIXES = [
  'ac', 'biz', 'co', 'com', 'edu', 'firm', 'gen', 'go', 'gov', 'id', 'in', 'ind',
  'info', 'mil', 'ne', 'net', 'nom', 'or', 'org', 'sch', 'web'
];
export function gofileApiOrigin(pageUrl) {
  try {
    const u = new URL(String(pageUrl || ''));
    if (!/^https?:$/.test(u.protocol)) return '';
    const parts = u.hostname.toLowerCase().split('.').filter(Boolean);
    if (!parts.length) return '';
    let keep = parts.length;
    if (parts.length > 2) {
      const last = parts[parts.length - 1];
      const sld = parts[parts.length - 2];
      if (last.length === 2 && MULTI_LABEL_SUFFIXES.indexOf(sld) !== -1) keep = 3;
      else keep = 2;
    }
    const dom = parts.slice(-keep).join('.');
    return u.protocol + '//api.' + dom;
  } catch (e) { return ''; }
}

// Contents auth (0.29): the old ?wt=<guest token> query param is REJECTED
// (error-token). The SPA now sends header auth:
//   Authorization: Bearer <guest token>
//   X-Website-Token: sha256(UA::lang::token::floor(epoch/14400)::salt)
//   X-BL: <lang>   (+ gofile Origin/Referer)
// The salt lives inside the rotating wt.obf.js bundle — derivable only by
// eval-ing obfuscated code (rejected), so it ships BAKED here and can be
// overridden via the settings field when gofile rotates it again. NOTE:
// the live API accepts the OLDER salt (12af056dacea0b, verified
// 2026-11-26 with status:ok + children) and REJECTS gallery-dl master's
// newer 5d4f7g8sd45fsd with error-notPremium — a wrong salt reads as
// notPremium, not error-token. Do not "update" this constant from
// gallery-dl without live-verifying.
export const GOFILE_WT_SALT = '12af056dacea0b';

// compact sync SHA-256 -> hex (crypto.subtle is async and absent on
// insecure origins; vector-tested against node:crypto in media.test.mjs)
export function sha256Hex(str) {
  const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  const rr = (x, n) => (x >>> n) | (x << (32 - n));
  const msg = new TextEncoder().encode(String(str));
  const bitLen = msg.length * 8;
  const padded = new Uint8Array((((msg.length + 8) >> 6) + 1) << 6);
  padded.set(msg);
  padded[msg.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 4, bitLen >>> 0);
  dv.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000));
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rr(w[i - 15], 7) ^ rr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rr(w[i - 2], 17) ^ rr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rr(e, 6) ^ rr(e, 11) ^ rr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rr(a, 2) ^ rr(a, 13) ^ rr(a, 22);
      const mj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + mj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return H.map((x) => x.toString(16).padStart(8, '0')).join('');
}

// the X-Website-Token value: UA + lang must match what the request itself
// sends (hash the SAME navigator.userAgent the XHR carries, X-BL = lang)
export function gofileWebsiteToken(userAgent, lang, token, nowSec, salt) {
  const data = String(userAgent || '') + '::' + String(lang || '') + '::' + String(token || '')
    + '::' + Math.floor(Number(nowSec || 0) / 14400) + '::' + String(salt || '');
  return sha256Hex(data);
}

// ---- cyberdrop-shaped server-rendered albums (0.27) ----
// The /a/ page lists files as anchors <a id="file" href="/f/<id>"> (attr
// order varies); the direct url is NOT in the page — a public per-file
// info API carries it, with the final url one auth hop further:
//   GET <api-origin>/api/file/info/<id> -> {name|filename, auth_url}
//   GET <auth_url>                      -> {url}
export function parseCyberdropFileAnchors(html) {
  const h = String(html || '');
  const out = [];
  const seen = new Set();
  for (const m of h.matchAll(/<a\b([^>]*)>/g)) {
    const attrs = m[1] || '';
    if (!/(?:^|\s)id=["']file["'](?:\s|$)/.test(attrs)) continue;
    const href = attrs.match(/href=["']\/f\/([A-Za-z0-9_.-]{1,64})["']/);
    if (!href || seen.has(href[1])) continue;
    seen.add(href[1]);
    out.push(href[1]);
  }
  return out;
}

// info response -> {name, authUrl} | null (parse failure)
export function parseCyberdropFileinfo(text) {
  try {
    const j = JSON.parse(String(text || ''));
    if (!j || typeof j !== 'object') return null;
    const name = typeof j.filename === 'string' && j.filename ? j.filename : (typeof j.name === 'string' ? j.name : '');
    const authUrl = typeof j.auth_url === 'string' ? j.auth_url : '';
    if (!name || !/^https?:\/\//.test(authUrl)) return null;
    return { name: name, authUrl: authUrl };
  } catch (e) { return null; }
}

// auth response -> direct url | ''
export function parseCyberdropAuth(text) {
  try {
    const j = JSON.parse(String(text || ''));
    const u = j && typeof j.url === 'string' ? j.url : '';
    return /^https?:\/\//.test(u) ? u : '';
  } catch (e) { return ''; }
}

export function gofileAccountsUrl(apiOrigin) {
  return String(apiOrigin || '').replace(/\/+$/, '') + '/accounts';
}

export function gofileContentsUrl(apiOrigin, contentId) {
  return String(apiOrigin || '').replace(/\/+$/, '') + '/contents/' + encodeURIComponent(String(contentId || ''))
    + '?contentFilter=&page=1&pageSize=1000&sortField=name&sortDirection=1';
}

// POST /accounts response -> guest token ('' on any parse failure)
export function parseGofileAccounts(text) {
  try {
    const j = JSON.parse(String(text || ''));
    const tok = j && j.data && j.data.token;
    return typeof tok === 'string' && tok ? tok : '';
  } catch (e) { return ''; }
}

// GET /contents/<id> response -> {children:[{url,kind,thumb}], name} or
// null on parse failure (caller treats null as a FETCH FAILURE, [] as a
// resolved-empty album). Files only — folder children are skipped (nested
// folders are rare in shared media links; v1 stays flat).
export function parseGofileContents(text) {
  try {
    const j = JSON.parse(String(text || ''));
    // gofile answers 200-OK with a status field for soft errors (token,
    // premium-gated content, not-found) — surface the status so callers
    // can split permanent (gone) from retryable failures
    if (j && typeof j.status === 'string' && j.status !== 'ok') return { children: [], name: '', error: j.status };
    const d = j && j.data;
    if (!d || typeof d !== 'object' || !d.children || typeof d.children !== 'object') return null;
    const children = [];
    for (const c of Object.values(d.children)) {
      if (!c || c.type === 'folder') continue;
      const link = typeof c.link === 'string' ? c.link : '';
      if (!/^https?:\/\//.test(link)) continue;
      const name = typeof c.name === 'string' ? c.name : '';
      const mime = String(c.mimetype || c.mimeType || '');
      let kind = '';
      if (/^image\//i.test(mime)) kind = 'image';
      else if (/^video\//i.test(mime)) kind = 'video';
      else if (name) kind = VID_EXT_RE.test(name) ? 'video' : (IMG_EXT_RE.test(name) ? 'image' : '');
      if (!kind) continue;
      children.push({ url: link, kind: kind, thumb: '' });
    }
    return { children: children, name: typeof d.name === 'string' ? d.name : '' };
  } catch (e) { return null; }
}
