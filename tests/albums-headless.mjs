// Headless ALBUMS probe against the LOCAL fixture server (0.26.0).
//
//   node tests/albums-headless.mjs
//
// US-001: an album whose expansion resolves to zero children VANISHES from
// the grid (no eternal "album…" tile) while a sibling album with children
// stays and expands. US-002: erome-shaped album pages expand into image +
// video children. US-003: gofile-shaped /d/ SPA albums expand via the
// content API when the host is listed in settings.albumHosts. Requires
// Chrome (headless) + the BUILT bundle. Not part of npm test.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import { startFixtureServer, GOFIX_SALT, tinyPng } from './fixture-server.mjs';

const CHROME = '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-albums-' + process.pid;
const PORT = 9431;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  [' + detail + ']' : ''));
}

const STUB = `
window.GM_getValue = function (k, d) {
  const v = localStorage.getItem('xft_' + k);
  return v === null ? d : JSON.parse(v);
};
window.GM_setValue = function (k, v) { localStorage.setItem('xft_' + k, JSON.stringify(v)); };
window.GM_deleteValue = function (k) { localStorage.removeItem('xft_' + k); };
window.GM_xmlhttpRequest = function (o) {
  const ctl = new AbortController();
  const t = o.timeout ? setTimeout(() => { try { ctl.abort(); } catch (e) {} if (o.ontimeout) o.ontimeout(); }, o.timeout) : 0;
  const hs = Object.assign({}, o.headers || {});
  const ref = hs.Referer; delete hs.Referer;
  if (ref) hs['X-Xft-Referer'] = ref; // simulate GM's privileged Referer header
  fetch(o.url, { method: o.method || 'GET', signal: ctl.signal, headers: hs, referrer: ref, credentials: 'omit' })
    .then(async (r) => {
      clearTimeout(t);
      const res = { status: r.status, responseHeaders: [...r.headers.entries()].map(([k2, v2]) => k2 + ': ' + v2).join('\\r\\n') };
      if (o.responseType === 'blob') res.response = await r.blob();
      else res.responseText = await r.text();
      if (o.onload) o.onload(res);
    })
    .catch(() => { clearTimeout(t); if (o.onerror) o.onerror(); });
  return { abort: () => { try { ctl.abort(); } catch (e) {} } };
};
`;

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.addEventListener('open', () => {
      resolve({
        send(method, params = {}) {
          return new Promise((res, rej) => {
            const mid = ++id;
            pending.set(mid, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result)));
            ws.send(JSON.stringify({ id: mid, method, params }));
          });
        }
      });
    });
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

async function pageWs() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
      const page = list.find((t) => t.type === 'page' && t.url === 'about:blank') || list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch (e) { /* endpoint not up yet */ }
    await sleep(250);
  }
  throw new Error('chrome devtools endpoint never came up');
}

async function cellUrls(cdp) {
  return ev(cdp, `[...document.querySelectorAll('.xft-cell')].map((c) => c.dataset.xftUrl || '')`);
}

async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP + '/profile', { recursive: true });
  const fx = await startFixtureServer({
    pages: 1, perPage: 2,
    imgUrl: (n) => (n === 1 ? ['/img/1.png'] : n === 2 ? ['/img/2.png'] : null),
    richPosts: (n, albumOrigin) => (n === 1
      ? '<a href="' + albumOrigin + '/a/ab12">album a</a><a href="' + albumOrigin + '/a/empty1">album b</a><a href="' + albumOrigin + '/a/netfail1">album c</a><a href="' + albumOrigin + '/a/bunk1">bunkr album</a>'
      : n === 2
        ? '<a href="' + albumOrigin + '/a/erome1">erome album</a><a href="' + albumOrigin + '/d/gf1">gofile album</a><a href="' + albumOrigin + '/a/cyb1">cyberdrop album</a>'
        : null),
    // 0.42.1: the album host chip must stay a small pill with a LOADED favicon
    albumFavicon: true
  });

  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-features=Translate', '--window-size=1400,900',
    `--user-data-dir=${TMP}/profile`, '--remote-debugging-port=' + PORT,
    'about:blank'
  ], { stdio: 'ignore' });
  process.on('exit', () => { try { chrome.kill('SIGKILL'); } catch (e) {} });
  let fx2 = null;
  let album2 = null;
  try {
    const cdp = await connect(await pageWs());
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: fx.url });
    await sleep(1500);

    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 0, delayMs: 120, rowCap: 500, chunkSize: 50, albumHosts: ['127.0.0.1'], gofileSalt: ${JSON.stringify(GOFIX_SALT)} })); true`);
    // gofile API origin override: localhost cannot host api.<domain> — the
    // runtime test hook stands in for the derived api.<registrable-domain>
    await ev(cdp, `window.__XFT_GOFILE_API_FOR_TESTS = 'http://127.0.0.1:${fx.albumPort}'; true`);
    const inject = STUB + '\n' + readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8');
    writeFileSync(TMP + '/inject.js', inject);
    const inj = await cdp.send('Runtime.evaluate', { expression: inject });
    if (inj.exceptionDetails) console.log('INJECT EXCEPTION:', JSON.stringify((inj.exceptionDetails.exception || {}).description || '').slice(0, 600));
    await sleep(1500);

    // album anchors ride the fixture (richPosts) — extraction classifies
    // them at boot like real post links
    // M6 observer: record when the empty-state / failure-state blocks become
    // visible during the tile's lifetime (empty tiles are later dropped)
    await ev(cdp, `(() => {
      window.__xftAlbumStates = { empty: [], fail: [] };
      const scan = () => {
        for (const el of document.querySelectorAll('.xft-album-empty')) {
          if (el.hidden) continue;
          const c = el.closest('.xft-cell'); const u = (c && c.dataset.xftUrl) || '';
          if (!window.__xftAlbumStates.empty.includes(u)) window.__xftAlbumStates.empty.push(u);
        }
        for (const el of document.querySelectorAll('.xft-album-fail')) {
          if (el.hidden) continue;
          const c = el.closest('.xft-cell'); const u = (c && c.dataset.xftUrl) || '';
          if (!window.__xftAlbumStates.fail.includes(u)) window.__xftAlbumStates.fail.push(u);
        }
      };
      new MutationObserver(scan).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
      window.__xftAlbumScan = scan;
      return true;
    })()`);
    await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`);
    await sleep(600);

    // ---- US-001: empty album vanishes, sibling stays + expands ----
    // localhost expansions resolve faster than any "before" DOM snapshot
    // could land, so the pre-state is asserted via the CLASSIFICATION
    // record instead: dual-listing keeps a Links row for every album
    // anchor, empty or not
    // switch to the Links tab for the classification assert, then back
    await ev(cdp, `[...document.querySelectorAll('.xft-tab')].find((b) => b.textContent === 'Links').click(); true`);
    await sleep(400);
    const linkRows = await ev(cdp, `[...document.querySelectorAll('.xft-lrow a')].map((a) => a.getAttribute('href') || '').filter((h) => /\\/a\\/ab12$|\\/a\\/empty1$/.test(h))`);
    check('US-001 both album anchors classified (Links rows kept)', linkRows.length >= 2, JSON.stringify(linkRows));
    await ev(cdp, `[...document.querySelectorAll('.xft-tab')].find((b) => b.textContent === 'Media').click(); true`);
    await sleep(400);
    // wait for the empty one to disappear
    let urls = await cellUrls(cdp);
    let gone = false, stayed = false;
    for (let i = 0; i < 60; i++) {
      urls = await cellUrls(cdp);
      gone = !urls.some((u) => /\/a\/empty1$/.test(u));
      stayed = urls.some((u) => /\/a\/ab12$/.test(u));
      if (gone && stayed) break;
      await sleep(400);
    }
    check('US-001 empty album tile removed from grid', gone, JSON.stringify(urls));
    check('US-001 sibling album tile stays', stayed, JSON.stringify(urls));
    // 0.26.1 regression: a NETWORK-level API failure (socket destroyed) is a
    // cooldown failure, not a resolved-empty album — the tile must SURVIVE
    let nfGone = true;
    for (let i = 0; i < 30; i++) {
      urls = await cellUrls(cdp);
      nfGone = !urls.some((u) => /\/a\/netfail1$/.test(u));
      if (!nfGone) break; // tile still there = pass; also give it a beat to (wrongly) drop
      await sleep(300);
    }
    check('US-001 network-failed album tile SURVIVES (cooldown, not empty)', !nfGone, JSON.stringify(urls));

    // ---- 0.42.0 album tile: host chip + real states (no "album…") ----
    const tileInfo = (re) => ev(cdp, `(() => {
      const c = [...document.querySelectorAll('#xft-panel .xft-cell.xft-album')].find((x) => ${new RegExp(re)}.test(x.dataset.xftUrl || ''));
      if (!c) return null;
      const q = (s) => c.querySelector(s);
      const vis = (el) => !!el && !el.hidden && el.getClientRects().length > 0;
      return {
        chip: q('.xft-album-host') ? q('.xft-album-host').textContent : null,
        count: q('.xft-album-count') ? q('.xft-album-count').textContent : '',
        countVisible: vis(q('.xft-album-count')),
        spinner: vis(q('.xft-album-tile > .xft-spinner')),
        fail: vis(q('.xft-album-fail')),
        failText: q('.xft-album-fail') ? q('.xft-album-fail').textContent : '',
        retry: !!q('.xft-album-fail button'),
        label: q('.xft-cell-label') ? q('.xft-cell-label').textContent : '',
        title: c.getAttribute('title')
      };
    })()`);
    let nf = null;
    // the reset connection only gives up at the 10s request timeout: allow for it
    for (let i = 0; i < 80; i++) { nf = await tileInfo('netfail1$'); if (nf && nf.fail) break; await sleep(300); }
    check(`0.42.0 failed album: Couldn't load + Retry, no spinner, no placeholder`, !!nf && nf.fail && /Couldn't load/.test(nf.failText) && nf.retry && !nf.spinner && !nf.countVisible && !/album…/.test(nf.count + nf.failText), JSON.stringify(nf));
    check('0.42.0 failed album names its host + slug (chip, caption, tooltip)', !!nf && /^[0-9A-Za-z]?127\.0\.0\.1:\d+$/.test(nf.chip) && /^#\d+ netfail1$/.test(nf.label) && /127\.0\.0\.1:\d+ · netfail1 — open$/.test(nf.title), JSON.stringify(nf));
    // 0.42.1: a LOADED favicon (the fixture album origin serves one) must stay
    // an icon inside the chip — the tile media rule sized it to the whole
    // tile on a real host and the chip covered the tile
    const geo = await ev(cdp, `(() => [...document.querySelectorAll('#xft-panel .xft-cell.xft-album')].map((c) => {
      const h = c.querySelector('.xft-album-host'); const img = h.querySelector('img'); const cr = c.getBoundingClientRect(); const hr = h.getBoundingClientRect();
      const ir = img ? img.getBoundingClientRect() : null;
      return { chipH: Math.round(hr.height), chipW: Math.round(hr.width), cellW: Math.round(cr.width), loaded: !!img && img.complete && img.naturalWidth > 0, imgW: ir ? Math.round(ir.width) : 0, imgH: ir ? Math.round(ir.height) : 0, top: Math.round(hr.top - cr.top), left: Math.round(hr.left - cr.left) };
    }))()`);
    const anyLoaded = geo.some((g) => g.loaded);
    const sane = geo.every((g) => g.chipH <= 22 && g.chipW <= g.cellW - 10 && g.top >= 0 && g.left >= 0 && (!g.loaded || (g.imgW <= 14 && g.imgH <= 14)));
    check('0.42.1 host chip is a small pill on every album tile (loaded favicon stays an icon)', geo.length >= 3 && anyLoaded && sane, JSON.stringify(geo));
    check('0.42.0 no tile anywhere still says "album…"', !/album…/.test(await ev(cdp, `document.getElementById('xft-panel').textContent`)));
    const stA = await fx.stats();
    const before = (stA['/api/albums/netfail1'] || 0);
    await ev(cdp, `(() => { const c = [...document.querySelectorAll('#xft-panel .xft-cell.xft-album')].find((x) => /netfail1$/.test(x.dataset.xftUrl || '')); c.querySelector('.xft-album-fail button').click(); return true; })()`);
    await sleep(150);
    const mid = await tileInfo('netfail1$');
    // a reset connection can fail within the first poll beat, so the mid sample may already be failed
    check('0.42.0 Retry: tile settles failed again (cooldown path)', !!mid && (mid.spinner || mid.fail), JSON.stringify(mid));
    let nf2 = null;
    for (let i = 0; i < 40; i++) { nf2 = await tileInfo('netfail1$'); if (nf2 && nf2.fail) break; await sleep(250); }
    const after = ((await fx.stats())['/api/albums/netfail1'] || 0);
        check('0.42.0 Retry refetches the album API', !!nf2 && nf2.fail && after > before, JSON.stringify({ before, after }));
    // the sibling expands: children cells (3 files) appear
    let nKids = 0;
    for (let i = 0; i < 60; i++) {
      urls = await cellUrls(cdp);
      nKids = urls.filter((u) => /\/f\/slug90[123]$/.test(u)).length;
      if (nKids === 3) break;
      await sleep(400);
    }
    check('US-001 sibling album expands to 3 children', nKids === 3, 'kids=' + nKids + ' ' + JSON.stringify(urls));
    const statesM6 = await ev(cdp, `(() => { if (window.__xftAlbumScan) window.__xftAlbumScan(); return window.__xftAlbumStates; })()`);
    check('M6 resolved-empty album paints empty state, never failure/Retry',
      statesM6.empty.some((u) => /\/a\/empty1$/.test(u)) && !statesM6.fail.some((u) => /\/a\/empty1$/.test(u)), JSON.stringify(statesM6));
    check('M6 failed album keeps failure/Retry state (not empty)',
      statesM6.fail.some((u) => /\/a\/netfail1$/.test(u)) && !statesM6.empty.some((u) => /\/a\/netfail1$/.test(u)), JSON.stringify(statesM6));

    // ---- US-002: bunkr albumFiles children render as poster tiles ----
    // 2 media children (mp4 + jpg; the zip is skipped) whose urls are /f/
    // LANDING PAGES with no album-page thumbs: styled tile + og:image poster
    // from the file page — never an <img>/<video> whose src is the page url
    let bKids = 0;
    for (let i = 0; i < 60; i++) {
      urls = await cellUrls(cdp);
      bKids = urls.filter((u) => /\/f\/slug91[12]$/.test(u)).length;
      if (bKids === 2) break;
      await sleep(400);
    }
    check('US-002 bunkr albumFiles album expands to 2 media children', bKids === 2, 'kids=' + bKids + ' ' + JSON.stringify(urls));
    const badSrc = await ev(cdp, `[...document.querySelectorAll('.xft-cell img, .xft-cell video')].filter((e) => /\\/f\\/slug/.test(e.currentSrc || e.src || '')).length`);
    check('US-002 no cell media element uses the /f/ page url as src', badSrc === 0, 'bad=' + badSrc);
    const broken = await ev(cdp, `document.querySelectorAll('.xft-cell.xft-broken, .xft-cell.xft-stalled').length`);
    check('US-002 page-shaped children never enter the broken/stalled path', broken === 0, 'broken=' + broken);
    // posters land async (2-concurrent poster queue + 350ms gaps) — poll
    let posters = 0;
    for (let i = 0; i < 40; i++) {
      posters = await ev(cdp, `[...document.querySelectorAll('.xft-cell')].filter((c) => /\\/f\\/slug91[12]$/.test(c.dataset.xftUrl || '') && c.querySelectorAll('.xft-vtile img').length).length`);
      if (posters === 2) break;
      await sleep(400);
    }
    check('US-002 child tiles show og:image posters', posters === 2, 'posters=' + posters);
    {
      let p911 = 0, p912 = 0;
      for (let i = 0; i < 40; i++) {
        const st = await fx.stats();
        p911 = st['/f/slug911'] || 0;
        p912 = st['/f/slug912'] || 0;
        if (p911 >= 1 && p912 >= 1) break;
        await sleep(400);
      }
      check('US-002 poster page fetched exactly once per child', p911 === 1 && p912 === 1, JSON.stringify({ p911: p911, p912: p912 }));
    }

    // ---- US-003 (0.27): cyberdrop anchors -> per-file info walk ----
    let cImgs = 0, cVid = 0;
    for (let i = 0; i < 60; i++) {
      urls = await cellUrls(cdp);
      cImgs = urls.filter((u) => /\/img\/c[12]\.png$/.test(u)).length;
      cVid = urls.filter((u) => /\/dl\/c3\.mp4/.test(u)).length;
      if (cImgs === 2 && cVid === 1) break;
      await sleep(400);
    }
    check('US-003 cyberdrop album expands to 2 image + 1 video direct children', cImgs === 2 && cVid === 1, 'imgs=' + cImgs + ' vid=' + cVid + ' ' + JSON.stringify(urls));
    // kinds: the images land on the Image sub-tab, the video on Video
    await ev(cdp, `[...document.querySelectorAll('.xft-subtab')].find((b) => /^Image/.test(b.textContent)).click(); true`);
    await sleep(400);
    const imgTabUrls = await cellUrls(cdp);
    const imgOk = imgTabUrls.filter((u) => /\/img\/c[12]\.png$/.test(u)).length === 2;
    await ev(cdp, `[...document.querySelectorAll('.xft-subtab')].find((b) => /^Video/.test(b.textContent)).click(); true`);
    await sleep(400);
    const vidTabUrls = await cellUrls(cdp);
    const vidOk = vidTabUrls.some((u) => /\/dl\/c3\.mp4/.test(u));
    await ev(cdp, `[...document.querySelectorAll('.xft-subtab')].find((b) => /^All/.test(b.textContent)).click(); true`);
    await sleep(400);
    check('US-003 children carry correct kinds (Image tab has both imgs, Video tab the clip)', imgOk && vidOk, 'imgOk=' + imgOk + ' vidOk=' + vidOk);
    {
      let ok3 = false, ladder = false, auth1 = false;
      for (let i = 0; i < 30; i++) {
        const st = await fx.stats();
        ok3 = ['c1', 'c2', 'c3'].every((id) => (st['infook|' + id] || 0) === 1);
        ladder = ['c1', 'c2', 'c3'].every((id) => (st['info403|' + id] || 0) >= 1);
        auth1 = ['c1', 'c2', 'c3'].every((id) => (st['auth|' + id] || 0) === 1);
        if (ok3 && ladder && auth1) break;
        await sleep(400);
      }
      check('US-003 referer ladder: info 403 (forum ref) then 200 (album ref), auth once each', ok3 && ladder && auth1, JSON.stringify(await fx.stats()));
    }

    // ---- US-002: erome-shaped album expands (2 images + highest-res video) ----
    let eImgs = 0, eVid = 0;
    for (let i = 0; i < 60; i++) {
      urls = await cellUrls(cdp);
      eImgs = urls.filter((u) => /\/img\/e[12]\.png$/.test(u)).length;
      eVid = urls.filter((u) => /\/vz\/e1_720p\.mp4$/.test(u)).length;
      if (eImgs === 2 && eVid === 1) break;
      await sleep(400);
    }
    check('US-002 erome album children: 2 images + 1 top-res video', eImgs === 2 && eVid === 1, 'imgs=' + eImgs + ' vid=' + eVid + ' ' + JSON.stringify(urls));
    const lowRes = urls.filter((u) => /e1_360p/.test(u)).length;
    check('US-002 low-res source not listed', lowRes === 0, JSON.stringify(urls));
    // Album sub-tab shows the children grouped (children-only filter)
    await ev(cdp, `[...document.querySelectorAll('.xft-subtab')].find((b) => /^Album/.test(b.textContent)).click(); true`);
    await sleep(500);
    const albumTabUrls = await cellUrls(cdp);
    const onAlbumTab = albumTabUrls.filter((u) => /\/img\/e[12]\.png$/.test(u) || /\/vz\/e1_720p\.mp4$/.test(u) || /\/f\/slug(90[123]|91[12])$/.test(u)).length;
    check('US-002 children visible on the Album sub-tab', onAlbumTab === 8, JSON.stringify(albumTabUrls));
    // 0.26.3: the Album badge counts ALBUMS (distinct containers), not
    // child items — 6 albums here (ab12, erome1, gf1, bunk1, cyb1 + the
    // unexpanded netfail tile) with 14 children. Poll BOTH (cyberdrop's
    // sequential walk may still be mid-flight), then re-snapshot the tab.
    let badge = '';
    let albumTabTotal = 0;
    for (let i = 0; i < 40; i++) {
      badge = await ev(cdp, `[...document.querySelectorAll('.xft-subtab')].find((b) => /^Album/.test(b.textContent)).textContent`);
      albumTabTotal = (await cellUrls(cdp)).length;
      if (badge === 'Album 6' && albumTabTotal === 14) break;
      await sleep(400);
    }
    check('0.26.3 Album badge = album count, not item count', /^Album 6$/.test(badge) && albumTabTotal === 14, 'badge=' + JSON.stringify(badge) + ' items=' + albumTabTotal);
    await ev(cdp, `[...document.querySelectorAll('.xft-subtab')].find((b) => /^All/.test(b.textContent)).click(); true`);
    await sleep(400);

    // ---- US-003: gofile SPA album expands via the content API ----
    let gImgs = 0, gVid = 0, gTile = false;
    for (let i = 0; i < 60; i++) {
      urls = await cellUrls(cdp);
      gImgs = urls.filter((u) => /\/img\/g[12]\.png$/.test(u)).length;
      gVid = urls.filter((u) => /\/vz\/gv\.mp4$/.test(u)).length;
      gTile = urls.some((u) => /\/d\/gf1$/.test(u));
      if (gImgs === 2 && gVid === 1 && gTile) break;
      await sleep(400);
    }
    check('US-003 gofile album expands: tile + 2 image children + 1 video child', gImgs === 2 && gVid === 1 && gTile, 'imgs=' + gImgs + ' vid=' + gVid + ' tile=' + gTile + ' ' + JSON.stringify(urls));
    const stats = await fx.stats();
    check('US-003 guest token POSTed once (session cache)', (stats['POST /accounts'] || 0) === 1, JSON.stringify(stats));
    check('US-003 contents fetched with the token', (stats['/contents/gf1'] || 0) >= 1, JSON.stringify(stats));
    check('US-003 contents call carries Bearer + X-Website-Token hash (0.29 header auth)', (stats['contents-hdr-ok'] || 0) >= 1 && !(stats['contents-hdr-bad'] > 0), JSON.stringify({ ok: stats['contents-hdr-ok'] || 0, bad: stats['contents-hdr-bad'] || 0 }));

    // ---- phase 2 (self-contained album server): N4 token refresh, M5 caps,
    // bounded API walk; fixture-server stays untouched ----
    const png2 = tinyPng();
    const a2hits = new Map();
    const a2Hit = (k) => a2hits.set(k, (a2hits.get(k) || 0) + 1);
    let accountsN = 0;
    const CYBCAP_N = 205;
    album2 = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      const send = (status, body, type) => {
        res.statusCode = status;
        res.setHeader('access-control-allow-origin', '*');
        if (type) res.setHeader('content-type', type);
        res.end(body);
      };
      if (req.method === 'OPTIONS') {
        res.setHeader('access-control-allow-origin', '*');
        res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
        res.setHeader('access-control-allow-headers', 'content-type,authorization,x-website-token,x-bl,referer,x-xft-referer');
        res.statusCode = 204; res.end(); return;
      }
      if (u.pathname === '/accounts' && req.method === 'POST') {
        accountsN++;
        send(200, JSON.stringify({ status: 'ok', data: { token: accountsN === 1 ? 'tok-dead' : 'tok-fresh' } }), 'application/json');
        return;
      }
      if (u.pathname === '/contents/gfx') {
        a2Hit('contents');
        if ((req.headers.authorization || '') !== 'Bearer tok-fresh') {
          send(401, JSON.stringify({ status: 'error-token', data: {} }), 'application/json');
          return;
        }
        send(200, JSON.stringify({ status: 'ok', data: { id: 'gfx', name: 'refresh album', type: 'folder', children: {
          a: { id: 'a', name: 'gfx1.png', type: 'file', mimetype: 'image/png', link: a2Origin + '/img/gfx1.png' }
        } } }), 'application/json');
        return;
      }
      if (u.pathname === '/d/gfx') {
        send(200, '<!doctype html><html><head><title>gf</title></head><body><div id="app"></div></body></html>', 'text/html; charset=utf-8');
        return;
      }
      if (u.pathname === '/a/cybcap') {
        a2Hit('page-cybcap');
        let a = '';
        for (let i = 0; i < CYBCAP_N; i++) a += '<a id="file" href="/f/cap' + i + '">f' + i + '</a>';
        send(200, '<!doctype html><html><head><title>cap album</title></head><body>' + a + '</body></html>', 'text/html; charset=utf-8');
        return;
      }
      let mm = u.pathname.match(/^\/api\/file\/info\/cap(\d+)$/);
      if (mm) { a2Hit('info'); a2Hit('info:cap' + mm[1]); send(200, JSON.stringify({ filename: 'cap' + mm[1] + '.jpg', auth_url: a2Origin + '/auth/cap' + mm[1] }), 'application/json'); return; }
      mm = u.pathname.match(/^\/auth\/cap(\d+)$/);
      if (mm) { a2Hit('auth'); a2Hit('auth:cap' + mm[1]); send(200, JSON.stringify({ url: a2Origin + '/img/cap' + mm[1] + '.png' }), 'application/json'); return; }
      if (/^\/img\/cap\d+\.png$/.test(u.pathname)) { send(200, png2, 'image/png'); return; }
      if (u.pathname === '/a/cyapi') {
        a2Hit('page-cyapi');
        send(200, '<!doctype html><html><head><title>api album</title></head><body></body></html>', 'text/html; charset=utf-8');
        return;
      }
      if (u.pathname === '/api/albums/cyapi') {
        const page = parseInt(u.searchParams.get('page') || '1', 10) || 1;
        a2Hit('api-page'); a2Hit('api-page:' + page);
        send(200, JSON.stringify({ name: 'api album', pagination: { current_page: page, last_page: 15 }, images: [
          { encoded_id: 'p' + page, mime: 'image/png', original_url: a2Origin + '/img/api' + page + '.png', thumb_url: '' }
        ] }), 'application/json');
        return;
      }
      send(404, 'nope', 'text/plain');
    });
    await new Promise((resolve) => album2.listen(0, '127.0.0.1', resolve));
    const a2Origin = 'http://127.0.0.1:' + album2.address().port;
    fx2 = await startFixtureServer({
      pages: 1, perPage: 2,
      imgUrl: (n) => (n === 1 ? '/img/1.png' : null),
      richPosts: (n) => (n === 1
        ? '<a href="' + a2Origin + '/d/gfx">refresh</a><a href="' + a2Origin + '/a/cybcap">cap</a><a href="' + a2Origin + '/a/cyapi">api</a>'
        : null)
    });
    await cdp.send('Page.navigate', { url: fx2.url });
    await sleep(1500);
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 0, delayMs: 120, rowCap: 500, chunkSize: 50, albumHosts: ['127.0.0.1'], gofileSalt: ${JSON.stringify(GOFIX_SALT)} })); true`);
    await ev(cdp, `window.__XFT_GOFILE_API_FOR_TESTS = ${JSON.stringify(a2Origin)}; true`);
    const inj2 = await cdp.send('Runtime.evaluate', { expression: inject });
    if (inj2.exceptionDetails) console.log('INJECT2 EXCEPTION:', JSON.stringify((inj2.exceptionDetails.exception || {}).description || '').slice(0, 600));
    await sleep(1500);
    await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`);
    await sleep(600);
    const tile2 = (re) => ev(cdp, `(() => {
      const c = [...document.querySelectorAll('#xft-panel .xft-cell.xft-album')].find((x) => ${new RegExp(re)}.test(x.dataset.xftUrl || ''));
      if (!c) return null;
      const cnt = c.querySelector('.xft-album-count');
      const fail = c.querySelector('.xft-album-fail');
      const spin = c.querySelector('.xft-album-tile > .xft-spinner');
      return {
        count: cnt ? cnt.textContent : '', countVisible: !!cnt && !cnt.hidden && cnt.getClientRects().length > 0,
        fail: !!fail && !fail.hidden, failText: fail ? fail.textContent : '', retry: !!c.querySelector('.xft-album-fail button'),
        spinner: !!spin && !spin.hidden
      };
    })()`);
    // N4: gofile 401 drops the cached token -> Retry re-authenticates and succeeds
    let gT = null;
    for (let i = 0; i < 80; i++) { gT = await tile2('\\/d\\/gfx$'); if (gT && gT.fail && gT.retry) break; await sleep(250); }
    check('N4 gofile 401 shows failure + Retry (token failure)', !!gT && gT.fail && gT.retry && !gT.spinner, JSON.stringify(gT));
    await ev(cdp, `(() => { const c = [...document.querySelectorAll('#xft-panel .xft-cell.xft-album')].find((x) => /\\/d\\/gfx$/.test(x.dataset.xftUrl || '')); if (c) c.querySelector('.xft-album-fail button').click(); return true; })()`);
    let gOk = null;
    for (let i = 0; i < 80; i++) { gOk = await tile2('\\/d\\/gfx$'); if (gOk && gOk.countVisible && /1 files/.test(gOk.count)) break; await sleep(250); }
    check('N4 Retry fetches a fresh token and expands (token cache dropped on 401)', !!gOk && /1 files/.test(gOk.count) && accountsN === 2 && (a2hits.get('contents') || 0) === 2, JSON.stringify({ gOk, accountsN, contents: a2hits.get('contents') || 0 }));
    // M5: cyberdrop walk capped at 200 ids / 400 logical requests; partial session-only
    let capT = null;
    for (let i = 0; i < 240; i++) {
      capT = await tile2('\\/a\\/cybcap$');
      if (capT && capT.countVisible && /200 files/.test(capT.count)) break;
      await sleep(250);
    }
    const capInfo = a2hits.get('info') || 0;
    const capAuth = a2hits.get('auth') || 0;
    const capUrls = await cellUrls(cdp);
    check('M5 cyberdrop cap: 200 ids/requests fetched, partial 200-file album renders', !!capT && /200 files/.test(capT.count) && capInfo === 200 && capAuth === 200 && !a2hits.has('info:cap200') && capUrls.some((u) => /\/img\/cap0\.png$/.test(u)), JSON.stringify({ capT, capInfo, capAuth, over: a2hits.has('info:cap200') }));
    // generic API walk capped at 10 pages, partial session-only
    let apiT = null;
    for (let i = 0; i < 120; i++) { apiT = await tile2('\\/a\\/cyapi$'); if (apiT && apiT.countVisible && /10 files/.test(apiT.count)) break; await sleep(250); }
    const apiPages = a2hits.get('api-page') || 0;
    check('M5 generic API walk capped at 10 pages and renders the partial set', !!apiT && /10 files/.test(apiT.count) && apiPages === 10 && !a2hits.has('api-page:11'), JSON.stringify({ apiT, apiPages, p11: a2hits.has('api-page:11') }));
    const persisted = await ev(cdp, `(() => { const raw = localStorage.getItem('xft_xfThreadTools:albumExpansions'); const o = raw ? JSON.parse(raw) : {}; const ks = Object.keys(o); return { gfx: ks.some((k) => /\\/d\\/gfx$/.test(k)), cap: ks.some((k) => /\\/a\\/cybcap$/.test(k)), api: ks.some((k) => /\\/a\\/cyapi$/.test(k)) }; })()`);
    check('M5 partial (capped) walks stay session-only; complete album persists', persisted.gfx === true && persisted.cap === false && persisted.api === false, JSON.stringify(persisted));

    const fails = results.filter((r) => !r.ok).length;
    console.log(fails ? '\n' + fails + ' FAIL' : '\nALL PASS');
    process.exitCode = fails ? 1 : 0;
  } finally {
    try { chrome.kill('SIGKILL'); } catch (e) {}
    rmSync(TMP, { recursive: true, force: true });
    if (album2) { try { await new Promise((r) => album2.close(r)); } catch (e) {} }
    if (fx2) { try { await fx2.close(); } catch (e) {} }
    await fx.close();
  }
}

main().catch((e) => { console.error('PROBE ERROR:', e); process.exit(1); });
