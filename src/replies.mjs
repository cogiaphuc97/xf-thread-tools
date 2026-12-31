// replies: pure helpers for the per-post replies lookup (0.25.0).
// "Who replied to this post?" has no local edge in XF2 — a quote is a
// rendered copy living in the REPLIER's body — so the forum's own search
// engine is the index: q=post-<id> scoped to the thread, date-sorted.
// The result page is parsed with regexes (no DOM) like parseImagePage.

// Generic XF2 search wire shape (works on stock search):
//   <origin><basePath>/search/1/?q=post-<postId>&t=post&c[thread]=<threadId>&o=date
// Callers pass location.origin + settings.basePath (SPEC-02 effective base)
// so subpath forums hit /forum/search/1/..., not the site root.
export function repliesSearchUrl(origin, postId, threadId) {
  const o = String(origin || '').replace(/\/+$/, '');
  return o + '/search/1/?q=post-' + encodeURIComponent(postId) +
    '&t=post&c[thread]=' + encodeURIComponent(threadId) + '&o=date';
}

// Full error/challenge page shapes. Bare keywords ("error", "not found",
// "challenge", "access denied") appear in valid landing titles and in
// zero-result pages ("No results found"), so only complete status/reason
// titles, known challenge phrases, or short access-denied bodies match.
const HTML_ERR_STATUS = '(?:400|401|403|404|405|408|410|429|500|501|502|503|504)';
const HTML_ERR_REASON = '(?:bad request|unauthorized|access denied|forbidden|page not found|not found|method not allowed|request timeout|gone|too many requests|internal server error|not implemented|bad gateway|service unavailable|gateway time-?out|error)';
const HTML_ERR_SEP = '(?:\\s*[-\\u2013\\u2014|\\u00b7]\\s*)';
const HTML_ERR_STATUS_RE = new RegExp(
  '^(?:http\\s+)?(?:error\\s+)?(?:status\\s+)?' + HTML_ERR_STATUS +
  '(?:(?:\\s*[:\\-\\u2013\\u2014|\\u00b7]\\s*|\\s+)(?:page\\s+)?' + HTML_ERR_REASON + '\\b|' + HTML_ERR_SEP + '.*)?$'
);
const HTML_ERR_PHRASE_RE = new RegExp(
  '^(?:access denied|forbidden|page not found|not found|internal server error|service unavailable|too many requests|bad gateway|gateway time-?out|bad request|unauthorized|just a moment|attention required|error)(?:' + HTML_ERR_SEP + '.*)?$'
);
const HTML_ERR_VIS_RE = new RegExp(
  '^(?:http\\s+)?(?:error\\s+)?' + HTML_ERR_STATUS + '\\s+(?:page\\s+)?' + HTML_ERR_REASON + '\\b'
);
const HTML_ERR_CF_VIS_RE = /\b(?:just a moment(?:\.{1,3})?|attention required!?)\b/;

function errHeadNormalize(raw) {
  return String(raw || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()
    .replace(/[!?]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\.+$/, '');
}
function errHeadMatch(raw) {
  const h = errHeadNormalize(raw);
  if (!h) return false;
  const parts = [h].concat(h.split(/\s+[|\u2013\u2014\u00b7-]\s+/).map((x) => x.trim()).filter(Boolean));
  return parts.some((x) => HTML_ERR_STATUS_RE.test(x) || HTML_ERR_PHRASE_RE.test(x));
}

// Shape-based rejection of 200-status HTML error/challenge pages that would
// otherwise parse a logo <img> as an HQ candidate and poison the session
// cache. Shared by the image landing-page resolver and the replies lookup.
export function looksLikeHtmlErrorPage(text) {
  const s = String(text || '');
  if (!/^\uFEFF?\s*</.test(s)) return false;
  const pick = (re) => { const m = s.match(re); return m ? m[1] : ''; };
  if (errHeadMatch(pick(/<title[^>]*>([\s\S]*?)<\/title>/i))) return true;
  if (errHeadMatch(pick(/<h1[^>]*>([\s\S]*?)<\/h1>/i))) return true;
  const visAll = s.replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  const vis = visAll.slice(0, 400);
  if (HTML_ERR_VIS_RE.test(vis)) return true;
  if (HTML_ERR_CF_VIS_RE.test(vis)) return true;
  if (visAll.length <= 400 && /^access denied(?:[.!?]|\s*[-–—|·]\s*|$)/.test(visAll)) return true;
  return false;
}

// Shape-based validity check for a search result response: a 200 HTML error
// or challenge page must be treated as a fetch failure, never cached as
// "No replies found." A valid result page carries the stock result shell or
// a themed equivalent (search_results template marker / post result links);
// a valid zero-result page keeps that shell without any error language.
export function isRepliesResultPage(html) {
  const s = String(html || '');
  if (!s) return false;
  if (looksLikeHtmlErrorPage(s)) return false;
  return /class="[^"]*\b(?:block-row--separated|contentRow-snippet|contentRow|block-body|block-container|searchResults|search-results|search_results)\b|data-template="[^"]*search[^"]*"|<a\b[^>]*href="[^"]*\/post-\d+/i.test(s);
}

const REPLY_ROW_RE = /<li\b[^>]*class="[^"]*\bblock-row--separated\b[^"]*"[^>]*>[\s\S]*?<\/li>/g;
const POST_LINK_RE = /<a\b[^>]*href="([^"]*\/post-(\d+)[^"]*)"/;
const TIME_TAG_RE = /<time\b([^>]*)>([\s\S]*?)<\/time>/;
const DATETIME_RE = /datetime="([^"]*)"/;
const SNIPPET_RE = /<div\b[^>]*class="[^"]*\bcontentRow-snippet\b[^"]*"[^>]*>([\s\S]*?)<\/div>/;
const PAGENAV_RE = /class="[^"]*\bpageNav\b[^"]*"/;

const REPLY_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeReplyEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      try { return String.fromCodePoint(parseInt(h, 16)); } catch (e) { return ''; }
    })
    .replace(/&#(\d+);/g, (_, d) => {
      try { return String.fromCodePoint(parseInt(d, 10)); } catch (e) { return ''; }
    })
    .replace(/&([a-z]+);/gi, (m, name) => (name.toLowerCase() in REPLY_ENTITIES ? REPLY_ENTITIES[name.toLowerCase()] : m));
}

// parseRepliesPage(html) -> { rows, more }
//   rows: [{ postId, href, date, dateIso, snippet }] in result order
//   (XF date sort = newest first). href stays as-written (usually relative);
//   the runtime absolutizes against the page origin. Rows whose post link
//   can't be found are skipped. `more` = a pager is present (we only ever
//   read page 1 — the footer links to the search for the rest).
export function parseRepliesPage(html) {
  const rows = [];
  const s = String(html || '');
  if (!s) return { rows, more: false };
  for (const m of s.matchAll(REPLY_ROW_RE)) {
    const chunk = m[0];
    const link = chunk.match(POST_LINK_RE);
    if (!link) continue;
    const time = chunk.match(TIME_TAG_RE);
    const dtm = time ? (time[1] || '').match(DATETIME_RE) : null;
    const snip = chunk.match(SNIPPET_RE);
    rows.push({
      postId: link[2],
      href: decodeReplyEntities(link[1]),
      date: time ? decodeReplyEntities(time[2].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim() : '',
      dateIso: dtm ? dtm[1] : '',
      snippet: snip ? decodeReplyEntities(snip[1].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim() : ''
    });
  }
  return { rows, more: PAGENAV_RE.test(s) };
}
