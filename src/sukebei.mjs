// sukebei: code detection in post text + torrent-search URL builder (pure).
// A post carries its codes in free text — filenames, comma lists, tags — so
// the detector is looser than a torrent-title one: a code may touch any
// punctuation on either side. It may NOT touch a letter, a digit or a
// slash, and nothing inside a URL counts (link text like
// https://host/some-title/mide-001-clip is a slug, not a code).
// Third-party constant rule: the search path was live-verified 2026-12-04
// (GET /?f=0&c=2_2&q=CODE -> 200, table rows tr.default / tr.success).

export const STOP_PREFIXES = [
  'HD', 'FHD', 'UHD', 'SD', 'DVD', 'BT', 'MP4', 'CD', 'PART',
  'X264', 'H264', 'X265', 'H265', // quality, codec and container spellings
  'EP', 'VOL', 'ID', 'NO', // ordinary words a number follows in post text
  'PPV' // follows the FC2 product prefix, never a code on its own
];

// prefix: 2-8 characters, a letter first, digits allowed after it (T28-123
// matches); a digit-first prefix (300MIUM-001, 1PONDO-…) never matches — a
// known miss. id: 2-6 digits and an optional letter. FC2 uses lookarounds
// on both sides so a slug/digit run cannot match a truncated id.
const JAV_RE = /(^|[^A-Za-z0-9/])([A-Za-z][A-Za-z0-9]{1,7}-\d{2,6}[A-Za-z]?)(?=$|[^A-Za-z0-9])/g;
const FC2_RE = /(?<![A-Za-z0-9/])FC2(?:[-_ ]?PPV)?[-_ ]?(\d{5,7})(?![A-Za-z0-9])/gi;

// true when the position sits inside a URL: the whitespace-delimited word
// it belongs to carries a scheme or "www." (leading punctuation like
// brackets/quotes before the scheme is tolerated; link text and autolinks)
function inUrl(text, at) {
  let start = at;
  while (start > 0 && !/\s/.test(text.charAt(start - 1))) start--;
  const word = text.slice(start);
  return /(?:^|[^A-Za-z0-9])(?:https?:\/\/|www\.)/i.test(word);
}

// Every code in `text`, first-appearance order, one per id. A kind is
// 'jav' ({ id: 'ABC-123' }) or 'fc2' ({ id: '1234567' }). Both families
// skip matches inside URL words, and JAV matches overlapping an FC2 span
// (e.g. the PPV-123456 tail of FC2-PPV-123456) are dropped.
export function findCodes(text) {
  const s = String(text || '');
  const found = [];
  const push = (at, kind, id) => found.push({ at, kind, id });
  const fc2Spans = [];
  for (const m of s.matchAll(FC2_RE)) {
    if (inUrl(s, m.index)) continue;
    fc2Spans.push({ at: m.index, end: m.index + m[0].length });
    push(m.index, 'fc2', m[1]);
  }
  for (const m of s.matchAll(JAV_RE)) {
    const id = m[2].toUpperCase();
    const prefix = id.slice(0, id.indexOf('-'));
    if (STOP_PREFIXES.indexOf(prefix) !== -1) continue;
    const at = m.index + m[1].length;
    if (inUrl(s, at)) continue; // a hyphenated slug inside a link text / URL
    const end = at + m[2].length;
    if (fc2Spans.some((f) => at < f.end && end > f.at)) continue; // inside an FC2 code
    push(at, 'jav', id);
  }
  found.sort((a, b) => a.at - b.at);
  const out = [];
  const seen = new Set();
  for (const c of found) {
    const k = codeKey(c);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ kind: c.kind, id: c.id });
  }
  return out;
}

export function codeKey(code) {
  return code.kind + ':' + code.id;
}

// The spelling shown on the button and typed into the search box.
export function codeLabel(code) {
  return code.kind === 'fc2' ? 'FC2-PPV-' + code.id : code.id;
}

export function sukebeiSearchUrl(code) {
  return 'https://sukebei.nyaa.si/?f=0&c=2_2&q=' + encodeURIComponent(codeLabel(code));
}
