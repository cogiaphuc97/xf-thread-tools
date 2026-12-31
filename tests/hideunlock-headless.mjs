// Headless HIDE-UNLOCK probe against a local XF article-view fixture (0.45.0).
//
//   node tests/hideunlock-headless.mjs
//
// Drives reaction-gated hidden sections end to end: an article-view thread
// (data-template="thread_view_type_article", article.message--article starter
// post + standard replies, author .message-articleUserName) whose locked
// .bbCodeBlock--hide.hideBlock--hidden blocks list required reaction ids.
// The script must boot on the article template, read the unlocked check-hide
// fragment per reaction state, merge media from every state into the post
// record, and restore each post's original reaction (including toggling off a
// reaction that did not exist before). Requires Chrome (headless) + the BUILT
// bundle. Not part of npm test.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tinyPng } from './fixture-server.mjs';

const CHROME = '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-hideunlock-' + process.pid;
const PORT = 9441;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOKEN = 'fixture-csrf-token-0123456789';
const PNG = tinyPng();

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  [' + detail + ']' : ''));
}

const STUB = `
window.__xftErrs = [];
window.addEventListener('error', (e) => { window.__xftErrs.push(String((e && (e.message || e.error)) || e)); });
window.addEventListener('unhandledrejection', (e) => { window.__xftErrs.push('rejection: ' + String((e && e.reason) || e)); });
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

const POSTS = {
  101: { page: 1, kind: 'article', count: 7, initial: '6',
    blocks: [{ reqs: ['6'], media: ['hot-101.png'] }, { reqs: ['2'], media: ['love-101.png'] }, { reqs: ['1'], media: ['like-101.png'] }] },
  102: { page: 1, kind: 'post', count: 2, initial: null,
    blocks: [{ reqs: ['1'], media: ['like-102.png'] }] },
  103: { page: 2, kind: 'post', count: 5, initial: null,
    blocks: [{ reqs: ['1'], media: ['like-103.png'] }, { reqs: ['2'], media: ['love-103.png'] }] },
  104: { page: 2, kind: 'post', count: 1, initial: null, blocks: [], plain: ['normal-104.png'] }
};
// second scenario: OP with NO prior reaction (site refuses removal, DOM adopts unlocked state)
const POSTS2 = {
  201: { page: 1, kind: 'article', count: 3, initial: null, blocks: [{ reqs: ['1'], media: ['like-201.png'] }] }
};
// H2 scenario: live unlock whose check-hide responses are delayed and whose
// unlocked media changes between the first (stale) cycle and the refreshed one
let mediaRev = 1;
const POSTS3 = {
  301: { page: 1, kind: 'article', count: 4, initial: '6',
    blocks: [
      { reqs: ['6'], media: () => ['hot-301-base.png'] },
      { reqs: ['2'], media: () => ['love-301-r' + mediaRev + '.png'] },
      { reqs: ['1'], media: () => ['like-301-r' + mediaRev + '.png'] }
    ] }
};
// H1 scenario: the live page is page 2 (no live unlock); fetched page 1 holds
// the OP with NO prior reaction, so the fetched path leaves a reaction active
const POSTS4 = {
  401: { page: 1, kind: 'article', count: 3, initial: null, blocks: [{ reqs: ['1'], media: ['like-401.png'] }] },
  402: { page: 2, kind: 'post', count: 1, initial: null, blocks: [], plain: ['normal-402.png'] }
};
// Stop-safety scenarios: 8805 live unlock with an original reaction (client
// delay interrupted -> restored); 8806 fetched page-1 unlock with no original
// reaction (delayed check-hide interrupted -> note parity, no stale record)
const POSTS5 = {
  501: { page: 1, kind: 'article', count: 3, initial: '6',
    blocks: [{ reqs: ['6'], media: ['hot-501.png'] }, { reqs: ['2'], media: ['love-501.png'] }, { reqs: ['1'], media: ['like-501.png'] }] }
};
const POSTS6 = {
  601: { page: 1, kind: 'article', count: 3, initial: null, blocks: [{ reqs: ['1'], media: ['like-601.png'] }] },
  602: { page: 2, kind: 'post', count: 1, initial: null, blocks: [], plain: ['normal-602.png'] }
};
const THREAD_POSTS = { '8801': POSTS, '8802': POSTS2, '8803': POSTS3, '8804': POSTS4, '8805': POSTS5, '8806': POSTS6 };
const ALL_POSTS = Object.assign({}, POSTS, POSTS2, POSTS3, POSTS4, POSTS5, POSTS6);
const state = new Map(Object.entries(ALL_POSTS).map(([id, s]) => [id, s.initial]));
const log = []; // { m:'POST'|'GET', kind, id, rid?, tokOk?, xrwOk?, jsonOk?, error? }

function imgTag(name, cls) {
  return `<a href="/img/${name}" class="js-lbImage"><img src="/img/${name}" class="${cls || 'bbImage'}" data-url="/img/${name}" alt=""></a>`;
}

function postHtml(id) {
  const spec = ALL_POSTS[id];
  const st = state.get(id);
  const parts = [];
  for (const b of spec.blocks) {
    const bmedia = typeof b.media === 'function' ? b.media() : b.media;
    if (st && b.reqs.indexOf(st) >= 0) {
      parts.push(`<div class="bbCodeBlock bbCodeBlock--hide hideBlock--hide-hidereact hideBlock--visible bbCodeBlock--visible"><div class="bbCodeBlock-content"><div class="bbCodeBlock-expandContent">${bmedia.map((m) => imgTag(m)).join('')}</div></div></div>`);
    } else {
      const spans = b.reqs.map((r) => `<span class="reaction reaction--small has-reaction reaction--${r}" data-reaction-id="${r}"><img class="reaction-image reaction-image--emoji js-reaction" src="/img/emoji-${r}.png" alt="e${r}"></span>`).join('');
      parts.push(`<div class="bbCodeBlock bbCodeBlock--hide hideBlock--hide-hidereact hideBlock--hidden bbCodeBlock--hidden"><div class="bbCodeBlock-content"><div class="bbCodeBlock-expandContent">React to unlock ${spans}</div></div></div>`);
    }
  }
  for (const m of spec.plain || []) parts.push(imgTag(m));
  // reaction count differs in one unlocked state to prove scalar fields stay
  // those of the original state (mergePostRecord keeps base reactionCount)
  const count = id === '101' && st !== spec.initial ? 1 : spec.count;
  const reactionText = count === 1 ? 'u1' : count === 2 ? 'u1, u2' : 'u1, u2 and ' + (count - 2) + ' others';
  const author = spec.kind === 'article'
    ? `<h3 class="message-articleUserName"><a class="username" href="/members/u${id}/">u${id}</a></h3>`
    : `<h4 class="message-name"><a class="username" href="/members/u${id}/">u${id}</a></h4>`;
  const ctlCls = st ? `has-reaction reaction--${st}` : 'reaction--imageHidden reaction--1';
  return `<article class="message ${spec.kind === 'article' ? 'message--article' : 'message--post'} js-post js-inlineModContainer" id="js-post-${id}" data-content="post-${id}" data-author="u${id}">
    <div class="message-inner"><div class="message-cell"><div class="message-main js-quickEditTarget">
      <header>${author}</header>
      <div class="message-body"><div class="bbWrapper">${parts.join('')}</div></div>
      <footer>
        <div class="reactionsBar js-reactionsList is-active"><a class="reactionsBar-link">${reactionText}</a></div>
        <div class="actionBar"><a class="reaction reaction--small actionBar-action actionBar-action--reaction ${ctlCls}" data-xf-init="reaction" data-reaction-id="${st || '1'}" href="/posts/${id}/react?reaction_id=${st || '1'}"><span class="reaction-text js-reactionText">${st ? 'Reacted' : 'React'}</span></a></div>
      </footer>
    </div></div></div>
  </article>`;
}

function pageHtml(n, thread) {
  const threadNo = thread || '8801';
  const ids = Object.keys(ALL_POSTS).filter((id) => ALL_POSTS[id].page === n && THREAD_POSTS[threadNo] && THREAD_POSTS[threadNo][id]);
  const nav = `<nav class="pageNav"><div class="pageNav-inner"><span class="pageNav-page pageNav-page--current">1</span><a href="/threads/8801/page-2" class="pageNav-page">2</a></div></nav>`;
  // 8805 is a plain 2-page thread (no add-on script): page 1 stays a normal
  // multi-page thread so opening the panel starts a fetch while the live
  // unlock cycle is still sleeping in the client delay
  const plainThread = threadNo === '8805';
  const showNav = (threadNo === '8801' || plainThread) && n === 1;
  return `<!doctype html><html id="XF" data-template="thread_view_type_article" data-csrf="${TOKEN}" lang="en">
<head><meta charset="utf-8"><title>hide fixture</title></head>
<body><div class="p-body"><div class="p-body-inner">
<div class="p-title"><h1 class="p-title-value">hide fixture</h1></div>
${plainThread ? '' : '<script src="/js/xenconcept/hidebbcode/check-reaction.js"></script>'}
${showNav ? nav : ''}
<div class="block">${ids.map(postHtml).join('\n')}</div>
</div></div></body></html>`;
}

function startServer() {
  const pagesHit = [];
  let failCheckOnce = 0;
  let failCheckAll = false;
  let delayReactMs = 0;
  let delayCheckMs = 0;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const pm = u.pathname.match(/^\/threads\/(8801|8802|8803|8804|8805|8806)\/(?:page-(\d+))?\/?$/);
    if (req.method === 'GET' && pm) {
      pagesHit.push(pm[1] + ':' + Math.max(1, parseInt(pm[2] || '1', 10)));
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(pageHtml(Math.max(1, parseInt(pm[2] || '1', 10)), pm[1]));
      return;
    }
    const rm = u.pathname.match(/^\/posts\/(\d+)\/react$/);
    if (req.method === 'POST' && rm) {
      const id = rm[1];
      let raw = '';
      req.on('data', (d) => { raw += d; });
      req.on('end', () => {
        let body = null;
        try { body = JSON.parse(raw); } catch (e) { body = null; }
        const rid = u.searchParams.get('reaction_id') || '';
        const tokOk = !!(body && body._xfToken === TOKEN);
        const xrwOk = (req.headers['x-requested-with'] || '') === 'XMLHttpRequest';
        const jsonOk = /application\/json/.test(req.headers['content-type'] || '') && /application\/json/.test(req.headers['accept'] || '');
        let ok = false;
        let error = null;
        if (tokOk && xrwOk && jsonOk && ALL_POSTS[id]) {
          // site rule (verified live): the same reaction id cannot be removed
          if (state.get(id) === rid) error = 'You cannot remove your reaction';
          else { state.set(id, rid); ok = true; }
        }
        log.push({ m: 'POST', kind: 'react', id, rid, tokOk, xrwOk, jsonOk, ...(error ? { error } : {}), ...(ok ? {} : { rejected: true }) });
        const out = JSON.stringify(ok ? { status: 'ok', reactionId: Number(rid) } : { status: 'error', errors: [error || 'bad request'] });
        const send = () => { res.setHeader('content-type', 'application/json; charset=utf-8'); res.end(out); };
        if (delayReactMs > 0) setTimeout(send, delayReactMs); else send();
      });
      return;
    }
    if (req.method === 'GET' && u.pathname === '/index.php') {
      const cm = u.search.match(/^\?posts\/([^/]+)\/check-hide(?:&|$)/);
      if (cm) {
        const id = cm[1];
        log.push({ m: 'GET', kind: 'check', id });
        if (failCheckAll) { res.statusCode = 500; res.end('check failed'); return; }
        if (failCheckOnce > 0) { failCheckOnce--; res.statusCode = 500; res.end('check failed'); return; }
        const content = ALL_POSTS[id] ? postHtml(id) : '';
        const json = u.searchParams.get('_xfResponseType') === 'json' || /application\/json/.test(req.headers.accept || '');
        const delay = delayCheckMs;
        const send = () => {
          if (json) {
            res.setHeader('content-type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ status: 'ok', html: { content: `<div class="p-pageWrapper">${content}</div>`, css: '', js: [] } }));
          } else {
            res.setHeader('content-type', 'text/html; charset=utf-8');
            res.end(`<!doctype html><html><body><div class="p-pageWrapper">${content}</div></body></html>`);
          }
        };
        if (delay > 0) setTimeout(send, delay); else send();
        return;
      }
    }
    if (req.method === 'GET' && u.pathname.startsWith('/img/') && u.pathname.endsWith('.png')) {
      res.setHeader('content-type', 'image/png');
      res.end(PNG);
      return;
    }
    if (req.method === 'GET' && u.pathname.indexOf('/hidebbcode/') >= 0) {
      res.setHeader('content-type', 'application/javascript');
      res.end('');
      return;
    }
    res.statusCode = 404;
    res.end('nope');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, pagesHit,
    setFailCheckOnce(n) { failCheckOnce = n | 0; }, setFailCheckAll(v) { failCheckAll = !!v; },
    setDelayReact(ms) { delayReactMs = ms | 0; }, setDelayCheck(ms) { delayCheckMs = ms | 0; },
    setMediaRev(n) { mediaRev = n | 0; } })));
}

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

const READ_RECS = `(async () => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('xf-thread-tools'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const recs = await new Promise((res, rej) => { const rq = db.transaction('posts', 'readonly').objectStore('posts').getAll(); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); });
  return recs.map((r) => ({
    postId: r.postId, author: r.author, reactionCount: r.reactionCount,
    images: (r.images || []).map((u) => u.replace(/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\/img\\//, '')),
    videos: r.videos || [], embeds: r.embeds || [],
    hideUnlocked: r.hideUnlocked || null
  }));
})()`;

const EXPECT = {
  101: ['hot-101.png', 'love-101.png', 'like-101.png'],
  102: []
};

async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP + '/profile', { recursive: true });
  const { server, port, pagesHit, setFailCheckOnce, setFailCheckAll, setDelayReact, setDelayCheck, setMediaRev } = await startServer();

  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-features=Translate', '--window-size=1400,900',
    `--user-data-dir=${TMP}/profile`, '--remote-debugging-port=' + PORT,
    'about:blank'
  ], { stdio: 'ignore' });
  process.on('exit', () => { try { chrome.kill('SIGKILL'); } catch (e) {} });
  try {
    const cdp = await connect(await pageWs());
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/threads/8801/` });
    await sleep(1200);

    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 1, delayMs: 0, rowCap: 500, chunkSize: 50 })); true`);
    const inject = STUB + '\n' + readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8');
    writeFileSync(TMP + '/inject.js', inject);
    const inj = await cdp.send('Runtime.evaluate', { expression: inject });
    if (inj.exceptionDetails) console.log('INJECT EXCEPTION:', JSON.stringify((inj.exceptionDetails.exception || {}).description || '').slice(0, 600));

    // boot on thread_view_type_article (guard accepts the sufficed template)
    let edge = false;
    for (let i = 0; i < 40; i++) {
      edge = await ev(cdp, `!!document.getElementById('xft-edge-btn')`);
      if (edge) break;
      await sleep(200);
    }
    check('script boots on thread_view_type_article (edge button injected)', edge === true, 'edge=' + edge);
    await ev(cdp, `(() => { const b = document.getElementById('xft-edge-btn'); if (b) b.click(); return true; })()`); // 0.52.3: auto-fetch starts on first drawer open

    // wait for: article starter post seeded on live page, page 2 fetched,
    // every locked post unlocked + extracted + restored
    let recs = null;
    for (let i = 0; i < 80; i++) {
      try { recs = await ev(cdp, READ_RECS); } catch (e) { recs = null; }
      const byId = new Map((recs || []).map((r) => [String(r.postId), r]));
      const okAll = Object.keys(EXPECT).every((id) => {
        const r = byId.get(id);
        if (!r) return false;
        const got = r.images.map((x) => x.replace(/^.*\//, ''));
        return got.length === EXPECT[id].length && EXPECT[id].every((x, j) => got[j] === x);
      });
      const restored = Object.keys(POSTS).every((id) => state.get(id) === POSTS[id].initial);
      if (okAll && restored) break;
      await sleep(250);
    }
    const byId = new Map((recs || []).map((r) => [String(r.postId), r]));
    check('article starter post (message--article + .message-articleUserName) extracted with author', (byId.get('101') || {}).author === 'u101', JSON.stringify((byId.get('101') || {}).author));
    for (const id of Object.keys(EXPECT)) {
      const r = byId.get(id) || {};
      const got = (r.images || []).map((x) => x.replace(/^.*\//, ''));
      if (id === '101') check('original post images = original visible + every emoji-unlocked state (' + EXPECT[id].join(', ') + ')', got.length === EXPECT[id].length && EXPECT[id].every((x, j) => got[j] === x), JSON.stringify(got));
      else check('comment post ' + id + ' kept in cache with its own visible media only (' + (EXPECT[id].join(', ') || 'none') + ')', got.length === EXPECT[id].length && EXPECT[id].every((x, j) => got[j] === x), JSON.stringify(got));
    }
    check('reaction prompt emoji images are not extracted as media', (recs || []).every((r) => !(r.images || []).some((u) => /emoji-/.test(u))), JSON.stringify(recs));
    check('hide-bbcode site never fetches pages after page 1 (no page-2 request, no page-2 records)', !byId.get('103') && !byId.get('104') && !pagesHit.some((x) => x === '8801:2' || x === '8802:2'), JSON.stringify({ pagesHit, recs: (recs || []).map((r) => r.postId) }));
    check('merged post keeps the original reaction count (scalar not overwritten by unlocked state)', (byId.get('101') || {}).reactionCount === 7, 'rc=' + (byId.get('101') || {}).reactionCount);
    const hu1 = (byId.get('101') || {}).hideUnlocked || null;
    check('unlock coverage metadata persisted on the merged record (rids 2 + 1, fresh timestamp)', !!hu1 && Array.isArray(hu1.rids) && hu1.rids.includes('2') && hu1.rids.includes('1') && hu1.at > 0, JSON.stringify(hu1));

    // network shape: POST react (csrf + XRW), check-hide GET, restore last
    const reactLog = log.filter((l) => l.kind === 'react');
    check('every reaction POST is XF.ajax-shaped (JSON, _xfToken, Accept/Content-Type, X-Requested-With)', reactLog.length > 0 && reactLog.every((l) => l.tokOk && l.xrwOk && l.jsonOk && !l.error), JSON.stringify(reactLog));
    const ridsOf = (id) => reactLog.filter((l) => l.id === id).map((l) => l.rid);
    check('original post switches Love then Like, then restores Hot (Hot visible captured from page)', JSON.stringify(ridsOf('101')) === JSON.stringify(['2', '1', '6']), JSON.stringify(ridsOf('101')));
    check('comment posts get no reaction requests (not unlocked)', ridsOf('102').length === 0 && ridsOf('103').length === 0 && ridsOf('104').length === 0, JSON.stringify({ 102: ridsOf('102'), 103: ridsOf('103'), 104: ridsOf('104') }));
    const checkLog = log.filter((l) => l.kind === 'check').map((l) => l.id);
    check('check-hide fetched once per unlocked original-post reaction state', JSON.stringify(checkLog.slice().sort()) === JSON.stringify(['101', '101']), JSON.stringify(checkLog));
    check('server reaction state restored to initial for every post', Object.keys(POSTS).every((id) => state.get(id) === POSTS[id].initial), JSON.stringify(Object.fromEntries(state)));

    // panel opens and shows the original post's merged media only (3 images)
    await ev(cdp, `(() => { const b = document.getElementById('xft-edge-btn'); if (b) b.click(); return true; })()`);
    let cells = [];
    for (let i = 0; i < 40; i++) {
      cells = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-cell')].map((c) => c.dataset.xftUrl || (c.querySelector('img') ? c.querySelector('img').getAttribute('data-xft-url') || '' : '')).filter(Boolean)`);
      if (cells.length >= 3) break;
      await sleep(250);
    }
    check('panel renders original-post media only (3 cells, comments excluded)', cells.length === 3 && cells.every((u) => /(hot|love|like)-101\.png$/.test(u)), 'cells=' + cells.length + ' ' + JSON.stringify(cells.map((u) => (u.match(/[^/]+$/) || [''])[0])));
    check('restore to a pre-existing original reaction used a switch (no removal attempt)', reactLog.every((l) => !l.error), JSON.stringify(reactLog.filter((l) => l.error)));

    // ---- second scenario: OP had NO reaction; the site refuses removal ----
    // The script must not try to remove it; the reaction stays active and the
    // live thread post is replaced with the unlocked server-rendered HTML.
    log.length = 0;
    setFailCheckAll(true); // every check-hide 500s: exercise the page-refetch fallback
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/threads/8802/` });
    await sleep(1200);
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 1, delayMs: 0, rowCap: 500, chunkSize: 50 })); true`);
    const inj2 = await cdp.send('Runtime.evaluate', { expression: inject });
    if (inj2.exceptionDetails) console.log('INJECT2 EXCEPTION:', JSON.stringify((inj2.exceptionDetails.exception || {}).description || '').slice(0, 600));
    let dom2 = null;
    for (let i = 0; i < 60; i++) {
      dom2 = await ev(cdp, `(() => { const a = document.querySelector('article.message'); if (!a) return null; return { id: a.id, hidden: a.querySelectorAll('.hideBlock--hidden').length, visible: a.querySelectorAll('.hideBlock--visible').length, img: [...a.querySelectorAll('img.bbImage')].some((im) => /like-201\\.png$/.test(im.getAttribute('src') || '')) }; })()`);
      const rr = log.filter((l) => l.kind === 'react' && l.id === '201');
      if (dom2 && dom2.hidden === 0 && dom2.visible === 1 && dom2.img && rr.length >= 1) break;
      await sleep(250);
    }
    const react2 = log.filter((l) => l.kind === 'react' && l.id === '201');
    check('OP with no prior reaction: one react POST, no removal attempt, reaction left active', JSON.stringify(react2.map((l) => l.rid)) === JSON.stringify(['1']) && !react2.some((l) => l.error) && state.get('201') === '1', JSON.stringify({ react2, state: state.get('201') }));
    check('live thread post replaced with unlocked HTML (visible block + image)', !!dom2 && dom2.id === 'js-post-201' && dom2.hidden === 0 && dom2.visible === 1 && dom2.img === true, JSON.stringify(dom2));
    await ev(cdp, `(() => { const b = document.getElementById('xft-edge-btn'); if (b) b.click(); return true; })()`);
    let cells2 = [];
    for (let i = 0; i < 40; i++) {
      cells2 = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-cell')].map((c) => c.dataset.xftUrl || (c.querySelector('img') ? c.querySelector('img').getAttribute('data-xft-url') || '' : '')).filter(Boolean)`);
      if (cells2.length >= 1) break;
      await sleep(250);
    }
    check('panel shows the newly unlocked OP media (1 cell, like-201.png)', cells2.length === 1 && /like-201\.png$/.test(cells2[0]), JSON.stringify(cells2.map((u) => (u.match(/[^/]+$/) || [''])[0])));
    const ch2 = log.filter((l) => l.kind === 'check' && l.id === '201').length;
    check('check-hide failures retried, then page-refetch fallback still unlocked the live DOM', ch2 >= 4 && !!dom2 && dom2.visible === 1 && dom2.img === true, 'check-hide GETs=' + ch2);
    const note2 = await ev(cdp, `(() => { const n = document.querySelector('#xft-panel .xft-note'); return n ? { vis: getComputedStyle(n).display !== 'none', text: n.textContent } : null; })()`);
    check('panel shows the reaction-left-active note when the OP had no prior reaction', !!note2 && note2.vis && /required reaction was left active/.test(note2.text), JSON.stringify(note2));
    let hu201 = null;
    for (let i = 0; i < 20; i++) {
      const recsAfter = await ev(cdp, READ_RECS);
      hu201 = (recsAfter.find((r) => String(r.postId) === '201') || {}).hideUnlocked || null;
      if (hu201 && Array.isArray(hu201.rids) && hu201.rids.includes('1')) break;
      await sleep(150);
    }
    check('page-refetch fallback persists unlock coverage metadata for post 201', !!hu201 && Array.isArray(hu201.rids) && hu201.rids.includes('1'), JSON.stringify(hu201));

    // ---- H1: fetched-page unlock (live page 2, fetched page-1 OP) with no prior reaction ----
    setFailCheckAll(false);
    setDelayReact(0);
    setDelayCheck(0);
    state.set('401', null);
    state.set('402', null);
    log.length = 0;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/threads/8804/page-2/` });
    await sleep(1200);
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 1, delayMs: 0, rowCap: 500, chunkSize: 50 })); true`);
    const injF = await cdp.send('Runtime.evaluate', { expression: inject });
    if (injF.exceptionDetails) console.log('INJETF EXCEPTION:', JSON.stringify((injF.exceptionDetails.exception || {}).description || '').slice(0, 600));
    let edgeF = false;
    for (let i = 0; i < 40; i++) {
      edgeF = await ev(cdp, `!!document.getElementById('xft-edge-btn')`);
      if (edgeF) break;
      await sleep(200);
    }
    check('fetched-path scenario boots on page 2 (edge button injected)', edgeF === true, 'edge=' + edgeF);
    await ev(cdp, `(() => { const b = document.getElementById('xft-edge-btn'); if (b) b.click(); return true; })()`);
    let recsF = [];
    let noteF = null;
    for (let i = 0; i < 60; i++) {
      try { recsF = await ev(cdp, READ_RECS); } catch (e) { recsF = []; }
      noteF = await ev(cdp, `(() => { const n = document.querySelector('#xft-panel .xft-note'); return n ? { vis: getComputedStyle(n).display !== 'none', text: n.textContent } : null; })()`);
      const rf = recsF.find((r) => String(r.postId) === '401');
      const rids = rf && rf.hideUnlocked && Array.isArray(rf.hideUnlocked.rids) ? rf.hideUnlocked.rids : [];
      if (rf && rids.includes('1') && noteF && noteF.vis && /required reaction was left active/.test(noteF.text)) break;
      await sleep(250);
    }
    const r401 = recsF.find((r) => String(r.postId) === '401') || {};
    const r401imgs = (r401.images || []).map((u) => (u.replace(/^.*\//, '')));
    const reactF = log.filter((l) => l.kind === 'react' && l.id === '401');
    check('fetched unlock (no prior reaction): one react POST, reaction left active, no removal attempt',
      JSON.stringify(reactF.map((l) => l.rid)) === JSON.stringify(['1']) && !reactF.some((l) => l.error) && state.get('401') === '1',
      JSON.stringify({ reactF, state: state.get('401') }));
    check('fetched unlock merges unlocked OP media and persists coverage metadata',
      r401imgs.includes('like-401.png') && !!(r401.hideUnlocked && Array.isArray(r401.hideUnlocked.rids) && r401.hideUnlocked.rids.includes('1')),
      JSON.stringify({ imgs: r401imgs, hideUnlocked: r401.hideUnlocked || null }));
    check('fetched unlock with no original reaction surfaces the left-active note (live parity)',
      !!noteF && noteF.vis && /required reaction was left active/.test(noteF.text), JSON.stringify(noteF));

    // ---- H2: Refresh during an in-flight live unlock (delayed responses) ----
    state.set('301', '6');
    setMediaRev(1);
    log.length = 0;
    setDelayReact(150);
    setDelayCheck(400);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/threads/8803/` });
    await sleep(1200);
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 0, delayMs: 0, rowCap: 500, chunkSize: 50 })); true`);
    const injR = await cdp.send('Runtime.evaluate', { expression: inject });
    if (injR.exceptionDetails) console.log('INJECTR EXCEPTION:', JSON.stringify((injR.exceptionDetails.exception || {}).description || '').slice(0, 600));
    let edgeR = false;
    for (let i = 0; i < 40; i++) {
      edgeR = await ev(cdp, `!!document.getElementById('xft-edge-btn')`);
      if (edgeR) break;
      await sleep(200);
    }
    check('refresh scenario boots with live unlock in flight (edge button injected)', edgeR === true, 'edge=' + edgeR);
    await ev(cdp, `(() => { const b = document.getElementById('xft-edge-btn'); if (b) b.click(); return true; })()`);
    let sawCheck = false;
    for (let i = 0; i < 80; i++) {
      if (log.some((l) => l.kind === 'check' && l.id === '301')) { sawCheck = true; break; }
      await sleep(50);
    }
    check('live unlock reached a delayed check-hide before Refresh', sawCheck === true, JSON.stringify(log));
    setMediaRev(2);
    setDelayReact(0);
    setDelayCheck(0);
    const clicked = await ev(cdp, `(() => { const b = [...document.querySelectorAll('#xft-panel .xft-head button')].find((x) => x.textContent.includes('Refresh')); if (!b || b.disabled) return false; b.click(); return true; })()`);
    check('Refresh button was clickable during in-flight live unlock', clicked === true, 'clicked=' + clicked);
    let recsR = [];
    let cellsR = [];
    for (let i = 0; i < 80; i++) {
      try { recsR = await ev(cdp, READ_RECS); } catch (e) { recsR = []; }
      cellsR = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-cell')].map((c) => c.dataset.xftUrl || '').filter(Boolean)`);
      const rr = recsR.find((r) => String(r.postId) === '301');
      const imgs = rr ? (rr.images || []).map((u) => (u.match(/[^/]+$/) || [''])[0]) : [];
      const fresh = imgs.length === 3 && imgs.includes('hot-301-base.png') && imgs.includes('love-301-r2.png') && imgs.includes('like-301-r2.png') && !imgs.some((x) => /-r1\.png$/.test(x));
      if (fresh && state.get('301') === '6' && cellsR.some((u) => /love-301-r2\.png$/.test(u))) break;
      await sleep(250);
    }
    const r301 = recsR.find((r) => String(r.postId) === '301') || {};
    const imgs301 = (r301.images || []).map((u) => (u.match(/[^/]+$/) || [''])[0]);
    const reactR = log.filter((l) => l.kind === 'react' && l.id === '301');
    check('refresh during live unlock: no duplicate reaction POST sequence (one cycle: 2,1,6)',
      JSON.stringify(reactR.map((l) => l.rid)) === JSON.stringify(['2', '1', '6']) && !reactR.some((l) => l.error),
      JSON.stringify(reactR));
    check('refresh during live unlock: stale cycle did not overwrite fresh media (r2 only, no r1)',
      imgs301.length === 3 && imgs301.includes('hot-301-base.png') && imgs301.includes('love-301-r2.png') && imgs301.includes('like-301-r2.png') && !imgs301.some((x) => /-r1\.png$/.test(x)),
      JSON.stringify(imgs301));
    check('refresh during live unlock: panel renders fresh media and server reaction restored',
      cellsR.some((u) => /love-301-r2\.png$/.test(u)) && cellsR.some((u) => /like-301-r2\.png$/.test(u)) && cellsR.every((u) => !/-r1\.png$/.test(u)) && state.get('301') === '6',
      JSON.stringify({ cells: cellsR.map((u) => (u.match(/[^/]+$/) || [''])[0]), state: state.get('301') }));
    const hu301 = r301.hideUnlocked || null;
    check('refresh during live unlock: fresh unlock coverage persisted (rids 2 + 1)',
      !!hu301 && Array.isArray(hu301.rids) && hu301.rids.includes('2') && hu301.rids.includes('1'), JSON.stringify(hu301));
    const errsR = await ev(cdp, `window.__xftErrs || []`);
    check('refresh during live unlock: no uncaught page errors/rejections', Array.isArray(errsR) && errsR.length === 0, JSON.stringify(errsR));

    // ---- S1: Stop during a delayed live unlock (original reaction restored) ----
    state.set('501', '6');
    setFailCheckAll(false);
    setDelayReact(0);
    setDelayCheck(0);
    log.length = 0;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/threads/8805/` });
    await sleep(1200);
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 1, delayMs: 4000, rowCap: 500, chunkSize: 50 })); true`);
    const injS1 = await cdp.send('Runtime.evaluate', { expression: inject });
    if (injS1.exceptionDetails) console.log('INJECTS1 EXCEPTION:', JSON.stringify((injS1.exceptionDetails.exception || {}).description || '').slice(0, 600));
    let edgeS1 = false;
    for (let i = 0; i < 40; i++) {
      edgeS1 = await ev(cdp, `!!document.getElementById('xft-edge-btn')`);
      if (edgeS1) break;
      await sleep(200);
    }
    let ii = 0;
    for (let i = 0; i < 80; i++) {
      ii = log.filter((l) => l.kind === 'react' && l.id === '501' && l.rid === '2').length;
      if (ii >= 1) break;
      await sleep(50);
    }
    check('S1 live unlock switched reaction and is sleeping in the client delay', edgeS1 === true && ii === 1, JSON.stringify(log.filter((l) => l.id === '501')));
    await ev(cdp, `(() => { const b = document.getElementById('xft-edge-btn'); if (b) b.click(); return true; })()`);
    let stopReadyS1 = false;
    for (let i = 0; i < 120; i++) {
      stopReadyS1 = await ev(cdp, `(() => { const b = [...document.querySelectorAll('#xft-panel .xft-head button')].find((x) => x.textContent.trim() === 'Stop'); return !!(b && !b.disabled && getComputedStyle(b).display !== 'none'); })()`);
      if (stopReadyS1) break;
      await sleep(50);
    }
    check('S1 Stop button enabled while fetch waits on delayed live unlock', stopReadyS1 === true, 'ready=' + stopReadyS1);
    const tStopS1 = Date.now();
    await ev(cdp, `(() => { const b = [...document.querySelectorAll('#xft-panel .xft-head button')].find((x) => x.textContent.trim() === 'Stop'); if (b) b.click(); return true; })()`);
    let stopDoneS1 = false;
    for (let i = 0; i < 100; i++) {
      stopDoneS1 = await ev(cdp, `(() => { const b = [...document.querySelectorAll('#xft-panel .xft-head button')].find((x) => x.textContent.trim() === 'Stop'); return !b || b.disabled || getComputedStyle(b).display === 'none'; })()`);
      if (stopDoneS1 && state.get('501') === '6') break;
      await sleep(50);
    }
    const settleS1 = Date.now() - tStopS1;
    await sleep(250);
    const reactS1 = log.filter((l) => l.kind === 'react' && l.id === '501').map((l) => l.rid);
    const checkS1 = log.filter((l) => l.kind === 'check' && l.id === '501');
    const recsS1 = await ev(cdp, READ_RECS);
    const r501 = recsS1.find((r) => String(r.postId) === '501') || {};
    const imgs501 = (r501.images || []).map((u) => (u.match(/[^/]+$/) || [''])[0]);
    check('S1 Stop during delayed live unlock settles promptly, restores reaction, no stale writes',
      stopDoneS1 === true && settleS1 < 2500 && state.get('501') === '6'
        && JSON.stringify(reactS1) === JSON.stringify(['2', '6']) && checkS1.length === 0
        && !pagesHit.includes('8805:2')
        && !imgs501.some((x) => /love-501|like-501/.test(x)) && !r501.hideUnlocked
        && (await ev(cdp, `window.__xftErrs || []`)).length === 0,
      JSON.stringify({ settle: settleS1, state: state.get('501'), react: reactS1, checks: checkS1, pagesHit: pagesHit.filter((x) => /^8805/.test(x)), imgs: imgs501, hideUnlocked: r501.hideUnlocked || null }));

    // ---- S2: Stop during delayed fetched-page check-hide (no prior reaction) ----
    state.set('601', null);
    setFailCheckAll(false);
    setDelayReact(0);
    setDelayCheck(2500);
    log.length = 0;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/threads/8806/page-2/` });
    await sleep(1200);
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 1, delayMs: 0, rowCap: 500, chunkSize: 50 })); true`);
    const injS2 = await cdp.send('Runtime.evaluate', { expression: inject });
    if (injS2.exceptionDetails) console.log('INJECTS2 EXCEPTION:', JSON.stringify((injS2.exceptionDetails.exception || {}).description || '').slice(0, 600));
    let edgeS2 = false;
    for (let i = 0; i < 40; i++) {
      edgeS2 = await ev(cdp, `!!document.getElementById('xft-edge-btn')`);
      if (edgeS2) break;
      await sleep(200);
    }
    check('S2 fetched-unlock stop scenario boots on page 2', edgeS2 === true, 'edge=' + edgeS2);
    await ev(cdp, `(() => { const b = document.getElementById('xft-edge-btn'); if (b) b.click(); return true; })()`);
    let sawCheckS2 = false;
    for (let i = 0; i < 120; i++) {
      sawCheckS2 = log.some((l) => l.kind === 'check' && l.id === '601');
      if (sawCheckS2) break;
      await sleep(50);
    }
    let stopReadyS2 = false;
    for (let i = 0; i < 40; i++) {
      stopReadyS2 = await ev(cdp, `(() => { const b = [...document.querySelectorAll('#xft-panel .xft-head button')].find((x) => x.textContent.trim() === 'Stop'); return !!(b && !b.disabled && getComputedStyle(b).display !== 'none'); })()`);
      if (stopReadyS2) break;
      await sleep(50);
    }
    check('S2 fetched unlock reached delayed check-hide with Stop enabled', sawCheckS2 === true && stopReadyS2 === true, JSON.stringify({ sawCheck: sawCheckS2, ready: stopReadyS2, log: log }));
    const tStopS2 = Date.now();
    await ev(cdp, `(() => { const b = [...document.querySelectorAll('#xft-panel .xft-head button')].find((x) => x.textContent.trim() === 'Stop'); if (b) b.click(); return true; })()`);
    let stopDoneS2 = false;
    for (let i = 0; i < 100; i++) {
      stopDoneS2 = await ev(cdp, `(() => { const b = [...document.querySelectorAll('#xft-panel .xft-head button')].find((x) => x.textContent.trim() === 'Stop'); return !b || b.disabled || getComputedStyle(b).display === 'none'; })()`);
      if (stopDoneS2) break;
      await sleep(50);
    }
    const settleS2 = Date.now() - tStopS2;
    await sleep(300);
    const reactS2 = log.filter((l) => l.kind === 'react' && l.id === '601').map((l) => l.rid);
    const checkS2 = log.filter((l) => l.kind === 'check' && l.id === '601').length;
    const recsS2 = await ev(cdp, READ_RECS);
    const r601s = recsS2.filter((r) => String(r.postId) === '601');
    const leakedS2 = r601s.some((r) => (r.images || []).some((u) => /like-601\.png$/.test(u)));
    const noteS2 = await ev(cdp, `(() => { const n = document.querySelector('#xft-panel .xft-note'); return n ? { vis: getComputedStyle(n).display !== 'none', text: n.textContent } : null; })()`);
    check('S2 Stop during delayed fetched unlock settles promptly, sets left-active note, no stale writes',
      stopDoneS2 === true && settleS2 < 1800 && state.get('601') === '1'
        && JSON.stringify(reactS2) === JSON.stringify(['1']) && checkS2 === 1
        && !leakedS2 && r601s.length === 0
        && !!noteS2 && noteS2.vis && /required reaction was left active/.test(noteS2.text)
        && (await ev(cdp, `window.__xftErrs || []`)).length === 0,
      JSON.stringify({ settle: settleS2, state: state.get('601'), react: reactS2, checks: checkS2, r601: r601s, note: noteS2, errs: await ev(cdp, `window.__xftErrs || []`) }));
    setDelayCheck(0);

    // ---- revisit 8801: cached unlock coverage must skip reaction churn ----
    setFailCheckAll(false);
    log.length = 0;
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/threads/8801/` });
    await sleep(1200);
    const inj3 = await cdp.send('Runtime.evaluate', { expression: inject });
    if (inj3.exceptionDetails) console.log('INJECT3 EXCEPTION:', JSON.stringify((inj3.exceptionDetails.exception || {}).description || '').slice(0, 600));
    await sleep(1200);
    const revisitReact = log.filter((l) => l.kind === 'react' && l.id === '101');
    const revisitCheck = log.filter((l) => l.kind === 'check' && l.id === '101');
    check('revisit with fresh cached unlock coverage emits no reaction/check-hide churn', revisitReact.length === 0 && revisitCheck.length === 0, JSON.stringify({ react: revisitReact, check: revisitCheck }));
    await ev(cdp, `(() => { const b = document.getElementById('xft-edge-btn'); if (b) b.click(); return true; })()`);
    let cells3 = [];
    for (let i = 0; i < 40; i++) {
      cells3 = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-cell')].map((c) => c.dataset.xftUrl || (c.querySelector('img') ? c.querySelector('img').getAttribute('data-xft-url') || '' : '')).filter(Boolean)`);
      if (cells3.length >= 3) break;
      await sleep(250);
    }
    check('revisit still shows all 3 merged OP media from cache', cells3.length === 3 && cells3.every((u) => /(hot|love|like)-101\.png$/.test(u)), 'cells=' + cells3.length);

    const fails = results.filter((r) => !r.ok).length;
    console.log(fails ? '\n' + fails + ' FAIL' : '\nALL PASS');
    process.exitCode = fails ? 1 : 0;
  } finally {
    try { chrome.kill('SIGKILL'); } catch (e) {}
    rmSync(TMP, { recursive: true, force: true });
    server.close();
  }
}

main().catch((e) => { console.error('PROBE ERROR:', e); process.exit(1); });
