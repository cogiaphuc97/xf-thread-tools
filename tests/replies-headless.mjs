// Headless REPLIES probe against the LOCAL fixture server (0.25.0).
//
//   node tests/replies-headless.mjs
//
// Drives the per-post replies feature end to end: every post on the page
// gets a "View replies" bar; clicking post 1's bar fetches the XF-shaped
// search page (q=post-1) and renders the Post # / Date / Reply table with
// linkified snippet; toggling hides/shows without refetching (session
// cache); the last post gets "No replies found." Requires Chrome
// (headless) + the BUILT bundle. Not part of npm test.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import { startFixtureServer } from './fixture-server.mjs';

const CHROME = process.env.CHROME || '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-replies-' + process.pid;
const PORT = 9423;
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

// second fixture: subpath forum (effective basePath /forum), search responses
// driven by post id — post 1 ok, post 2 fails once (500) then succeeds, post 3
// hangs (timeout). Read-only use: self-contained, fixture-server untouched.
function startRepliesSubpathServer() {
  const hits = { subpath: 0, root: 0, per: {}, slow: 0, paths: [] };
  const row = (id) => `<li class="block-row block-row--separated js-inlineModContainer" data-author="u${id}">
    <div class="contentRow"><div class="contentRow-main">
      <h3 class="contentRow-title"><a href="/forum/threads/777/post-${id}/">thread</a></h3>
      <div class="contentRow-minor"><time class="u-dt" datetime="2026-01-0${id % 9 + 1}T01:02:03+00:00">Jan ${id % 9 + 1}, 2026</time></div>
      <div class="contentRow-snippet">reply ${id}</div>
    </div></div></li>`;
  const searchPage = (ids) => `<!doctype html><html><head><title>Search</title></head><body>` +
    `<div class="block"><div class="block-container"><ol class="block-body">${ids.map(row).join('')}</ol></div></div></body></html>`;
  const threadHtml = `<!doctype html><html id="XF" data-template="thread_view"><head><meta charset="utf-8"><title>subpath thread</title></head><body>` +
    `<h1 class="p-title-value">subpath thread</h1>` +
    [1, 2, 3].map((n) => `<article class="message message--post" data-content="post-${n}">` +
      `<div class="message-inner"><div class="message-cell"><div class="message-main js-quickEditTarget">` +
      `<header><a class="username message-name">u${n}</a></header>` +
      `<div class="message-body"><div class="bbWrapper">post ${n}</div></div>` +
      `</div></div></div></article>`).join('') + `</body></html>`;
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    hits.paths.push(u.pathname);
    if (u.pathname === '/forum/threads/777/') {
      res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(threadHtml); return;
    }
    if (u.pathname === '/threads/777/') {
      res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(threadHtml); return;
    }
    if (u.pathname === '/forum/search/1/' || u.pathname === '/search/1/') {
      if (u.pathname === '/forum/search/1/') hits.subpath++; else hits.root++;
      const q = (u.searchParams.get('q') || '').match(/^post-(\d+)$/);
      const k = q ? q[1] : '';
      hits.per[k] = (hits.per[k] || 0) + 1;
      if (k === '3') { hits.slow++; return; } // never answer -> GM timeout
      if (k === '2' && hits.per[k] === 1) {
        res.statusCode = 500;
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end('<!doctype html><html><head><title>500 Internal Server Error</title></head><body>err</body></html>');
        return;
      }
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(k === '2' ? searchPage([3]) : searchPage([2]));
      return;
    }
    res.statusCode = 404; res.end('nope');
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () =>
    resolve({ server: srv, port: srv.address().port, hits })));
}

async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP + '/profile', { recursive: true });
  // 1 page x 4 posts: replies(post K) = K+1, K+2 while they exist —
  // post 1 -> rows for 2 and 3; post 4 -> none
  const fx = await startFixtureServer({ pages: 1, perPage: 4, imgUrl: (n) => '/img/' + n + '.png' });
  const sub = await startRepliesSubpathServer();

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
    await cdp.send('Page.navigate', { url: fx.url });
    await sleep(1500);

    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 0, delayMs: 120, rowCap: 500, chunkSize: 50 })); true`);
    const inject = STUB + '\n' + readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8');
    writeFileSync(TMP + '/inject.js', inject);
    const inj = await cdp.send('Runtime.evaluate', { expression: inject });
    if (inj.exceptionDetails) console.log('INJECT EXCEPTION:', JSON.stringify((inj.exceptionDetails.exception || {}).description || '').slice(0, 600));
    await sleep(1500);

    // every post gets a bar inside .message-main (host selector shape)
    const nBtns = await ev(cdp, `document.querySelectorAll('.xft-rbtn').length`);
    const inHost = await ev(cdp, `[...document.querySelectorAll('.xft-rbtn')].every((b) => !!b.closest('.message-main'))`);
    check('view-replies bar under every post (4)', nBtns === 4 && inHost, 'btns=' + nBtns);

    // host-surface theme guard: button text derives from the PAGE's text
    // color (currentColor), never a --xft-* palette token — token-keyed text
    // vanished on hover on dark sites (0.25.0 bug, fixed 0.25.1)
    const inheritOk = await ev(cdp, `[...document.querySelectorAll('.xft-rbtn')].every((b) => getComputedStyle(b).color === getComputedStyle(b.parentElement).color)`);
    check('button text color = inherited page color (theme-safe)', inheritOk, 'inherit=' + inheritOk);

    // click post 1's bar -> fetch + table
    await ev(cdp, `[...document.querySelectorAll('.xft-rbtn')].find((b) => b.dataset.xftPid === '1').click(); true`);
    let rows = null;
    for (let i = 0; i < 40; i++) {
      rows = await ev(cdp, `(() => { const w = document.querySelector('.xft-rwrap[data-xft-pid="1"]'); if (!w || !w.querySelector('.xft-rtable')) return null; return [...w.querySelectorAll('.xft-rrow:not(.xft-rhead)')].map((r) => ({ num: r.querySelector('.xft-rnum a') ? r.querySelector('.xft-rnum a').getAttribute('href') : '', txt: r.querySelector('.xft-rnum a') ? r.querySelector('.xft-rnum a').textContent : '', link: r.querySelector('.xft-rsnip a') ? r.querySelector('.xft-rsnip a').getAttribute('href') : '' })); })()`);
      if (rows) break;
      await sleep(250);
    }
    check('post 1 table renders 2 reply rows (posts 2, 3)', !!rows && rows.length === 2, JSON.stringify(rows));
    const fxOrigin = new URL(fx.url).origin;
    check('row links absolutized to /threads/777/post-N/', !!rows && rows[0].num === fxOrigin + '/threads/777/post-2/' && rows[1].num.indexOf('/post-3/') !== -1 && rows[0].txt === '#2', JSON.stringify(rows));
    check('snippet URL linkified (DOM-safe)', !!rows && rows[0].link === 'https://example.net/x' && rows[1].link === '', JSON.stringify(rows));

    // 0.37.0 (AC-23): the table is a uiTable in host mode — the table, its
    // rows and cells compute to the colour they inherit (no palette of
    // their own), the head row and cell classes are the legacy ones
    const hostColours = await ev(cdp, `(() => { const w = document.querySelector('.xft-rwrap[data-xft-pid="1"]'); const t = w.querySelector('.xft-rtable'); if (!t) return null; const inc = getComputedStyle(w).color; const parts = [...t.querySelectorAll('.xft-rrow, .xft-rrow > span')]; /* the post link keeps the page's link colour, as before */ return { inc, table: getComputedStyle(t).color, bad: parts.filter((e) => getComputedStyle(e).color !== inc).map((e) => e.className), cls: t.className, head: (t.querySelector('.xft-rhead') || {}).className, headText: [...t.querySelectorAll('.xft-rhead span')].map((s) => s.textContent).join('|'), rowKids: [...t.querySelectorAll('.xft-rrow:not(.xft-rhead)')].every((r) => r.children.length === 3 && r.children[0].className === 'xft-rnum' && r.children[1].className === 'xft-rdate' && r.children[2].className === 'xft-rsnip') }; })()`);
    check('table is a host uiTable: colour inherited by table, rows, cells (AC-23)', !!hostColours && hostColours.table === hostColours.inc && hostColours.bad.length === 0 && hostColours.cls === 'xft-rtable xft-table xft-table-host' && /xft-rrow xft-rhead/.test(hostColours.head) && hostColours.headText === 'Post #|Date|Reply' && hostColours.rowKids, JSON.stringify(hostColours));

    // exactly ONE search hit so far
    check('one search fetch', fx.searchHits() === 1, 'hits=' + fx.searchHits());

    // toggle: hide then show — label flips, no refetch
    const btn1 = `[...document.querySelectorAll('.xft-rbtn')].find((b) => b.dataset.xftPid === '1')`;
    await ev(cdp, btn1 + '.click(); true');
    const hiddenState = await ev(cdp, `(() => { const w = document.querySelector('.xft-rwrap[data-xft-pid="1"]'); return { h: w.hasAttribute('hidden'), lbl: (${btn1}).textContent }; })()`);
    await ev(cdp, btn1 + '.click(); true');
    await sleep(300);
    const shownState = await ev(cdp, `(() => { const w = document.querySelector('.xft-rwrap[data-xft-pid="1"]'); return { h: w.hasAttribute('hidden'), lbl: (${btn1}).textContent, rows: w.querySelectorAll('.xft-rrow:not(.xft-rhead)').length }; })()`);
    check('toggle hides/shows + flips label', hiddenState.h === true && /View replies/.test(hiddenState.lbl) && shownState.h === false && /Hide replies/.test(shownState.lbl) && shownState.rows === 2, JSON.stringify({ hiddenState, shownState }));
    check('cached reopen does not refetch', fx.searchHits() === 1, 'hits=' + fx.searchHits());

    // last post: no replies
    await ev(cdp, `[...document.querySelectorAll('.xft-rbtn')].find((b) => b.dataset.xftPid === '4').click(); true`);
    let empty = '';
    for (let i = 0; i < 40; i++) {
      empty = await ev(cdp, `(() => { const w = document.querySelector('.xft-rwrap[data-xft-pid="4"]'); return w ? w.textContent : ''; })()`);
      if (empty && empty.indexOf('Loading') === -1) break;
      await sleep(250);
    }
    check('post 4 shows "No replies found."', empty.indexOf('No replies found.') !== -1, JSON.stringify(empty));

    // ---- subpath forum: search URL carries effective basePath; 500 error is
    // not cached empty and the next click retries; hung request times out ----
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${sub.port}/forum/threads/777/` });
    await sleep(1400);
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 0, delayMs: 120, rowCap: 500, chunkSize: 50 })); true`);
    const inj2 = await cdp.send('Runtime.evaluate', { expression: inject });
    if (inj2.exceptionDetails) console.log('INJECT 2 EXCEPTION:', JSON.stringify((inj2.exceptionDetails.exception || {}).description || '').slice(0, 600));
    await sleep(1400);

    const btnSel = (pid) => `[...document.querySelectorAll('.xft-rbtn')].find((b) => b.dataset.xftPid === '${pid}')`;
    const wrapText = (pid) => `(() => { const w = document.querySelector('.xft-rwrap[data-xft-pid="${pid}"]'); return w ? { text: w.textContent, state: w.dataset.xftState || '', rows: w.querySelectorAll('.xft-rrow:not(.xft-rhead)').length, nums: [...w.querySelectorAll('.xft-rrow:not(.xft-rhead) .xft-rnum a')].map((a) => a.textContent) } : null; })()`;

    await ev(cdp, btnSel('1') + '.click(); true');
    let st1 = null;
    for (let i = 0; i < 40; i++) {
      st1 = await ev(cdp, wrapText('1'));
      if (st1 && st1.rows >= 1) break;
      await sleep(200);
    }
    check('subpath search hits /forum/search/1/ (not root /search/1/)', sub.hits.subpath >= 1 && sub.hits.root === 0,
      JSON.stringify({ subpath: sub.hits.subpath, root: sub.hits.root, paths: sub.hits.paths }));
    check('subpath forum renders reply rows', !!st1 && st1.rows === 1 && st1.nums[0] === '#2', JSON.stringify(st1));

    await ev(cdp, btnSel('2') + '.click(); true');
    let st2 = null;
    for (let i = 0; i < 40; i++) {
      st2 = await ev(cdp, wrapText('2'));
      if (st2 && st2.state === 'error') break;
      await sleep(200);
    }
    check('HTTP 500 shows error (not cached empty rows)', !!st2 && st2.state === 'error' && st2.rows === 0 && /Replies unavailable/.test(st2.text), JSON.stringify(st2));
    // next click on the failed wrap retries immediately -> second request succeeds
    await ev(cdp, btnSel('2') + '.click(); true');
    let st2b = null;
    for (let i = 0; i < 40; i++) {
      st2b = await ev(cdp, wrapText('2'));
      if (st2b && st2b.rows === 1) break;
      await sleep(200);
    }
    check('failed wrap retry after error fetches again and renders', !!st2b && st2b.rows === 1 && st2b.nums[0] === '#3' && sub.hits.per['2'] === 2,
      JSON.stringify({ st2b, per2: sub.hits.per['2'] }));

    await ev(cdp, btnSel('3') + '.click(); true');
    let st3 = null;
    const tTimeout = Date.now();
    for (let i = 0; i < 80; i++) {
      st3 = await ev(cdp, wrapText('3'));
      if (st3 && st3.state === 'error') break;
      await sleep(250);
    }
    check('hung request resolves to error on timeout', !!st3 && st3.state === 'error' && /Replies unavailable/.test(st3.text) && sub.hits.slow >= 1 && (Date.now() - tTimeout) >= 9000,
      JSON.stringify({ st3, slow: sub.hits.slow, ms: Date.now() - tTimeout }));

    const fails = results.filter((r) => !r.ok).length;
    console.log(fails ? '\n' + fails + ' FAIL' : '\nALL PASS');
    process.exitCode = fails ? 1 : 0;
  } finally {
    try { chrome.kill('SIGKILL'); } catch (e) {}
    rmSync(TMP, { recursive: true, force: true });
    try { sub.server.closeAllConnections && sub.server.closeAllConnections(); sub.server.close(); } catch (e) {}
    await fx.close();
  }
}

main().catch((e) => { console.error('PROBE ERROR:', e); process.exit(1); });
