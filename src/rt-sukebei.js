// rt-sukebei: per-post torrent search (0.43.0). A host-styled bar under
// every post whose OWN text carries one or more media codes ("ABC-123",
// "FC2-PPV-1234567"); the thread title is not read (user decision
// 2026-12-04). Nothing is requested until the bar is clicked: the click
// searches a public torrent site per code, two requests at a time, and a
// strip under the post shows one block per code (count + table, "No
// torrents", a failure, or a rate limit). One rate-limit reply pauses every
// further search for a minute (queued codes show it at once). Results
// persist in GM storage —
// a hit for a day, "none" for an hour, failures not at all. Codes are
// found by the pure findCodes (src/sukebei.mjs). Quoted text and
// signatures are skipped, like the media extraction. Sorter clones (built
// from cached records) never carry the bar; sorter-moved ORIGINALS keep
// theirs, as with the replies bar.
const SUK_CACHE_KEY = 'xfThreadTools:sukebei';
const SUK_HIT_TTL_MS = 24 * 3600 * 1000;
const SUK_NONE_TTL_MS = 3600 * 1000;
const SUK_MAX_CACHED = 200;     // newest codes kept in storage
const SUK_CONCURRENCY = 2;      // searches in flight
const SUK_STOP_MS = 60000;      // how long one rate-limit reply pauses searches

const sukStore = (() => {
  const v = readStore(SUK_CACHE_KEY, null);
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
})();
const sukState = new Map();     // code key -> { state, torrents }
const sukQueue = [];
let sukInFlight = 0;
let sukStopUntil = 0;

function sukIsStopped() { return Date.now() < sukStopUntil; }

// the search host is a test seam: probes point it at the fixture (read at
// call time, never at boot)
function sukOrigin() {
  return (typeof window !== 'undefined' && window.__XFT_SUKEBEI_ORIGIN_FOR_TESTS) || 'https://sukebei.nyaa.si';
}

// Text of a post's own bodies: every .bbWrapper of the article that is not
// a quote or a signature, with quoted fragments inside them skipped too.
function sukPostText(art) {
  let out = '';
  for (const b of art.querySelectorAll(SEL.postBody)) {
    if (b.closest(SEL.quote) || b.closest(SEL.signature)) continue;
    const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT, null);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const p = n.parentElement;
      if (p && (p.closest(SEL.quote) || p.closest(SEL.signature))) continue;
      out += ' ' + n.nodeValue;
    }
  }
  return out;
}

// Result rows of a search page. The name cell (td[colspan="2"]) holds the
// /view/ link whose title is the torrent name; the row's last five cells
// are size, date, seeders, leechers, completed (a comments cell may sit
// before the name, so cells are read from the end). Hrefs are locked to
// the search origin; magnets to the btih scheme.
function sukParseRows(doc) {
  const origin = sukOrigin();
  const rows = [];
  const num = (el) => {
    const n = parseInt((el && el.textContent || '').replace(/,/g, ''), 10);
    return isFinite(n) ? n : 0;
  };
  for (const row of doc.querySelectorAll('tr.default, tr.success')) {
    const link = row.querySelector('td[colspan="2"] a[href^="/view/"]');
    if (!link) continue;
    let href = '';
    try { href = new URL(link.getAttribute('href'), origin).href; } catch (e) { continue; }
    if (href.indexOf(origin + '/') !== 0) continue;
    const magnetEl = row.querySelector('a[href^="magnet:"]');
    const magnet = magnetEl && /^magnet:\?xt=urn:btih:[A-Za-z0-9]+/i.test(magnetEl.getAttribute('href')) ? magnetEl.getAttribute('href') : '';
    const tds = row.querySelectorAll('td');
    const size = tds.length - 5;
    if (size < 0) continue;
    const dateEl = tds[size + 1];
    let date = (dateEl && dateEl.textContent || '').trim();
    const ts = parseInt(dateEl && dateEl.getAttribute('data-timestamp'), 10);
    if (isFinite(ts) && ts > 0) date = new Date(ts * 1000).toISOString().slice(0, 10);
    rows.push({
      name: link.getAttribute('title') || link.textContent.trim(),
      href: href,
      magnet: magnet,
      size: (tds[size].textContent || '').trim(),
      date: date,
      seeders: num(tds[size + 2]),
      leechers: num(tds[size + 3]),
      completed: num(tds[size + 4])
    });
  }
  // healthiest first
  rows.sort((a, b) => b.completed - a.completed);
  return rows;
}

function sukPrune() {
  const keys = Object.keys(sukStore);
  if (keys.length <= SUK_MAX_CACHED) return;
  keys.sort((a, b) => ((sukStore[a] && sukStore[a].at) || 0) - ((sukStore[b] && sukStore[b].at) || 0));
  for (const k of keys.slice(0, keys.length - SUK_MAX_CACHED)) delete sukStore[k];
}

// One GET with its HTTP status (GM first, fetch fallback with a 20s leash).
// cb({ status, text }) always; status 0 = the request itself failed.
function sukRequest(url, cb) {
  if (typeof GM_xmlhttpRequest === 'function') {
    try {
      GM_xmlhttpRequest({
        method: 'GET', url: url, timeout: 20000,
        onload: (r) => cb({ status: (r && r.status) || 0, text: (r && r.responseText) || '' }),
        onerror: () => cb({ status: 0, text: '' }),
        ontimeout: () => cb({ status: 0, text: '' }),
        onabort: () => cb({ status: 0, text: '' })
      });
      return;
    } catch (e) { /* fall through to fetch */ }
  }
  const ctl = new AbortController();
  const t = setTimeout(() => { try { ctl.abort(); } catch (e) {} }, 20000);
  let fired = false;
  const done = (res) => { if (fired) return; fired = true; clearTimeout(t); cb(res); };
  fetch(url, { signal: ctl.signal, credentials: 'omit' })
    .then(async (r) => done({ status: r.status, text: r.status >= 200 && r.status < 300 ? await r.text() : '' }))
    .catch(() => done({ status: 0, text: '' }));
}

function sukPump() {
  // a stop drains the WHOLE queue regardless of concurrency slots: queued
  // strips move straight to 'limited' (callers render once after this)
  if (sukIsStopped()) {
    while (sukQueue.length) {
      const job = sukQueue.shift();
      if (job.st.state !== 'limited') job.st.state = 'limited';
    }
    return;
  }
  while (sukInFlight < SUK_CONCURRENCY && sukQueue.length) {
    const job = sukQueue.shift();
    if (sukIsStopped()) { job.st.state = 'limited'; continue; }
    sukInFlight += 1;
    sukRequest(sukOrigin() + '/?f=0&c=2_2&q=' + encodeURIComponent(codeLabel(job.code)), (res) => {
      sukInFlight -= 1;
      const k = codeKey(job.code);
      if (res.status === 429 || res.status === 503) {
        sukStopUntil = Date.now() + SUK_STOP_MS;
        job.st.state = 'limited';
      } else if (res.status >= 200 && res.status < 300 && res.text) {
        const rows = sukParseRows(new DOMParser().parseFromString(res.text, 'text/html'));
        sukStore[k] = { t: rows, at: Date.now() };
        sukPrune();
        writeStore(SUK_CACHE_KEY, sukStore);
        job.st.state = rows.length ? 'ok' : 'none';
        job.st.torrents = rows;
      } else job.st.state = 'error';
      // drain the queue FIRST so the single render pass reflects every
      // queued strip that a 429/503 just flipped to 'limited'
      sukPump();
      sukRenderOpen();
    });
  }
}

// The state of one code, starting its search when it has none yet. A
// finished state (ok / none) is kept for the page; error states retry on
// the next ask; a limited state sticks while the stop window is active and
// retries once it has elapsed.
function sukLookup(code) {
  const k = codeKey(code);
  const cur = sukState.get(k);
  if (cur && cur.state !== 'error') {
    if (cur.state === 'limited' && !sukIsStopped()) { /* stop expired -> retry below */ }
    else return cur;
  }
  const cached = sukStore[k];
  if (cached && Array.isArray(cached.t)) {
    const ttl = cached.t.length ? SUK_HIT_TTL_MS : SUK_NONE_TTL_MS;
    if (Date.now() - (cached.at || 0) < ttl) {
      const hit = { state: cached.t.length ? 'ok' : 'none', torrents: cached.t };
      sukState.set(k, hit);
      return hit;
    }
  }
  if (sukIsStopped()) {
    const lim = { state: 'limited', torrents: [] };
    sukState.set(k, lim);
    return lim;
  }
  const st = { state: 'loading', torrents: [] };
  sukState.set(k, st);
  sukQueue.push({ code: code, st: st });
  sukPump();
  return st;
}

function sukStatusText(st) {
  if (st.state === 'ok') return st.torrents.length + (st.torrents.length === 1 ? ' torrent' : ' torrents');
  if (st.state === 'none') return 'No torrents';
  if (st.state === 'limited') return 'Rate-limited — try again later';
  if (st.state === 'error') return 'Could not load — click the code to search in a new tab';
  return '';
}

// One code's block: a header (the code as a search link + its status) and,
// when found, the torrent table.
function sukBlock(code) {
  const st = sukLookup(code);
  const head = uiEl({ tag: 'div', className: 'xft-suk-h', children: [
    uiEl({ tag: 'a', className: 'xft-suk-q', attrs: { href: sukOrigin() + '/?f=0&c=2_2&q=' + encodeURIComponent(codeLabel(code)), target: '_blank', rel: 'noopener noreferrer' }, children: codeLabel(code) }),
    st.state === 'loading' ? uiSpinner({ label: 'Searching' }) : uiText({ className: 'xft-suk-st', value: sukStatusText(st) })
  ] });
  const block = uiEl({ tag: 'div', className: 'xft-suk-code', children: head });
  if (st.state === 'ok') {
    block.appendChild(uiTable({
      columns: ['', 'Torrent', 'Size', 'Date', 'S', 'L', 'D'],
      // a node cell is used as is, so each gets its own structural cell span
      rows: st.torrents.map((t) => [
        t.magnet ? uiEl({ tag: 'span', className: 'xft-tcell', children: uiEl({ tag: 'a', className: 'xft-suk-mag', attrs: { href: t.magnet, title: 'Magnet link' }, children: uiIcon('magnet') }) }) : '',
        uiEl({ tag: 'span', className: 'xft-tcell', children: uiEl({ tag: 'a', className: 'xft-suk-t', attrs: { href: t.href, target: '_blank', rel: 'noopener noreferrer', title: t.name }, children: t.name }) }),
        uiEl({ tag: 'span', className: 'xft-tcell', attrs: { title: t.size }, children: t.size }),
        t.date,
        String(t.seeders), String(t.leechers), String(t.completed)
      ]),
      host: true
    }));
  }
  return block;
}

// The strip for one post: one block per code, in first-appearance order.
function sukRender(wrap, codes) {
  wrap.ui({ children: codes.map(sukBlock) });
}

// Every open strip re-renders when a search settles (state lives in the
// maps, the DOM is rebuilt from it).
function sukRenderOpen() {
  for (const wrap of document.querySelectorAll('.xft-suk:not([hidden])')) {
    const codes = sukCodesOf.get(wrap);
    if (codes) sukRender(wrap, codes);
  }
}
const sukCodesOf = new WeakMap(); // strip -> its code list

function onSukebeiToggle(btn, host, codes) {
  let wrap = host.querySelector('.xft-suk');
  if (wrap) {
    const hidden = wrap.hasAttribute('hidden');
    wrap.ui({ attrs: { hidden: hidden ? null : '' } });
    // reopening refreshes the strip from the state map: finished states stay
    // put, and an elapsed rate-limit window retries on demand
    if (hidden) sukRender(wrap, sukCodesOf.get(wrap) || codes);
    return;
  }
  wrap = uiEl({ tag: 'div', className: 'xft-rwrap xft-suk' });
  sukCodesOf.set(wrap, codes);
  host.appendChild(wrap);
  sukRender(wrap, codes);
}

function attachSukebeiButtons() {
  for (const art of document.querySelectorAll(SEL.post)) {
    const host = (SEL.repliesHost && art.querySelector(SEL.repliesHost)) || art;
    if (host.querySelector('.xft-sukbtn')) continue;
    const codes = findCodes(sukPostText(art));
    if (!codes.length) continue;
    // host-styled, like the replies bar. The handler needs the button, so
    // it is attached after creation
    const btn = uiButton({
      label: 'Torrents: ' + codeLabel(codes[0]) + (codes.length > 1 ? ' +' + (codes.length - 1) : ''),
      icon: 'magnet', variant: 'host', className: 'xft-rbtn xft-sukbtn',
      title: codes.map(codeLabel).join(', ')
    });
    btn.addEventListener('click', () => onSukebeiToggle(btn, host, codes));
    const replies = host.querySelector('.xft-rbtn');
    if (replies && replies.parentNode) replies.parentNode.insertBefore(btn, replies.nextSibling);
    else host.appendChild(btn);
  }
}

// test hook: the result parser against a real search page (read at call time)
if (typeof window !== 'undefined' && typeof XFT_PAGE !== 'undefined' && XFT_PAGE === 'xf') {
  window.__XFT_SUKEBEI_FOR_TESTS = { parse: (text) => sukParseRows(new DOMParser().parseFromString(text, 'text/html')) };
}

// Settings switch, applied live: off removes every bar and strip.
function applySukebeiSetting() {
  if (settings.sukebeiSearch) { attachSukebeiButtons(); return; }
  for (const el of document.querySelectorAll('.xft-sukbtn, .xft-suk')) el.remove();
}
