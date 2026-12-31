// Headless SORT: LATEST fetch-order probe (0.52.2) against the LOCAL fixture server.
//   node tests/latest-headless.mjs
// Verifies: Sort: Latest walks pages newest -> oldest, the media grid fills from
// the newest page and appends below (first cell stays page-newest), flipping
// the sort mid-fetch resumes the remaining pages newest-first, and the
// auto-fetch page limit takes the newest pages in latest order.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { startFixtureServer } from './fixture-server.mjs';

const CHROME = process.env.CHROME || '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-latest-' + process.pid;
const PORT = 9464;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  [' + detail + ']' : ''));
}
const STUB = `
window.GM_getValue = function (k, d) { const v = localStorage.getItem('xft_' + k); return v === null ? d : JSON.parse(v); };
window.GM_setValue = function (k, v) { localStorage.setItem('xft_' + k, JSON.stringify(v)); };
window.GM_deleteValue = function (k) { localStorage.removeItem('xft_' + k); };
window.GM_setClipboard = function (t) { window.__clip = t; };
window.GM_xmlhttpRequest = function (o) {
  const ctl = new AbortController();
  const t = o.timeout ? setTimeout(() => { try { ctl.abort(); } catch (e) {} if (o.ontimeout) o.ontimeout(o); }, o.timeout) : 0;
  const hs = Object.assign({}, o.headers || {});
  const ref = hs.Referer; delete hs.Referer;
  fetch(o.url, Object.assign({ method: o.method || 'GET', signal: ctl.signal, headers: hs, credentials: 'omit', body: o.data }, ref ? { referrer: ref } : { referrerPolicy: 'no-referrer' }))
    .then(async (r) => {
      clearTimeout(t);
      const res = { status: r.status, responseHeaders: [...r.headers.entries()].map(([k2, v2]) => k2 + ': ' + v2).join('\\r\\n') };
      if (o.responseType === 'stream' && r.body) {
        const [live, copy] = r.body.tee();
        if (o.onloadstart) o.onloadstart({ status: r.status, response: live });
        res.responseText = await new Response(copy).text();
      } else if (o.responseType === 'blob') res.response = await r.blob();
      else res.responseText = await r.text();
      if (o.onload) o.onload(res);
    })
    .catch(() => { clearTimeout(t); if (o.onerror) o.onerror(); });
  return { abort: () => { try { ctl.abort(); } catch (e) {} } };
};
`;
const REQ_LOG = `
window.__reqLog = [];
(() => {
  const orig = window.fetch.bind(window);
  window.fetch = function (u, o) {
    try {
      const s = String((u && u.url) || u);
      if (/\\/threads\\/777\\b/.test(s)) window.__reqLog.push(new URL(s, location.href).pathname);
    } catch (e) {}
    return orig(u, o);
  };
})();
`;
function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0; const pending = new Map();
    ws.addEventListener('open', () => resolve({ send(method, params = {}) { return new Promise((res, rej) => { const mid = ++id; pending.set(mid, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result))); ws.send(JSON.stringify({ id: mid, method, params })); }); }, close() { try { ws.close(); } catch (e) {} } }));
    ws.addEventListener('error', () => reject(new Error('ws error')));
    ws.addEventListener('message', (ev) => { const msg = JSON.parse(ev.data); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } });
  });
}
async function ev(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('page eval failed: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 500));
  return r.result.value;
}
async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP + '/profile', { recursive: true });
  const img = (n) => '/img/' + n + '.png';
  const fxLatest = await startFixtureServer({ pages: 4, perPage: 6, imgUrl: img });
  const fxFlip = await startFixtureServer({ pages: 4, perPage: 6, imgUrl: img });
  const fxLimit = await startFixtureServer({ pages: 5, perPage: 2, imgUrl: img });
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-features=Translate', '--window-size=1400,900', `--user-data-dir=${TMP}/profile`, '--remote-debugging-port=' + PORT, 'about:blank'], { stdio: 'ignore' });
  process.on('exit', () => { try { chrome.kill('SIGKILL'); } catch (e) {} });
  let cdp = null;
  try {
    let wsUrl = null;
    for (let i = 0; i < 80 && !wsUrl; i++) {
      try {
        const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
        const page = list.find((t) => t.type === 'page' && t.url === 'about:blank') || list.find((t) => t.type === 'page');
        if (page) wsUrl = page.webSocketDebuggerUrl;
      } catch (e) {}
      if (!wsUrl) await sleep(250);
    }
    cdp = await connect(wsUrl);
    await cdp.send('Page.enable');
    const bundle = readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8');
    const nav = async (url, settings, openEarly = true) => {
      await cdp.send('Page.navigate', { url });
      await sleep(1200);
      await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify(${JSON.stringify(settings)})); true`);
      const r = await cdp.send('Runtime.evaluate', { expression: STUB + '\n' + REQ_LOG + '\n' + bundle });
      if (r.exceptionDetails) throw new Error('inject: ' + JSON.stringify((r.exceptionDetails.exception || {}).description || '').slice(0, 500));
      if (openEarly) {
        for (let i = 0; i < 200 && !(await ev(cdp, `!!document.getElementById('xft-edge-btn')`)); i++) await sleep(10);
        await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`);
      }
    };
    const snap = () => ev(cdp, `(() => {
      const cells = [...document.querySelectorAll('#xft-panel .xft-cell')];
      const cnt = (document.querySelector('#xft-panel .xft-count') || { textContent: '' }).textContent;
      const prog = (document.querySelector('#xft-panel .xft-progress') || { textContent: '' }).textContent.trim();
      const note = document.querySelector('#xft-panel .xft-note');
      return {
        first: cells[0] ? cells[0].dataset.xftUrl || '' : '',
        n: parseInt((cnt.match(/(\\d+)/) || [0, 0])[1], 10) || 0,
        prog: prog,
        running: /^Page /.test(prog),
        note: note ? { text: note.textContent, disp: getComputedStyle(note).display } : null,
        log: (window.__reqLog || []).slice(),
        scrollTop: (document.querySelector('#xft-panel .xft-body') || {}).scrollTop || 0
      };
    })()`);
    const base = { autoFetch: 1, rowCap: 500, forceAnimations: 1, mediaGroup: 'flat' };

    // 1) Sort: Latest on a fresh thread: page 4 -> 3 -> 2 (page 1 is live),
    //    grid fills from page 4 and never shifts rows above it.
    await fxLatest.reset();
    await nav(fxLatest.url, Object.assign({}, base, { delayMs: 350, mediaOrder: 'latest' }));
    await sleep(120);
    const seen = [];
    let final1 = null;
    for (let i = 0; i < 220; i++) {
      const s = await snap();
      if (s.first) seen.push({ first: s.first, n: s.n, running: s.running, scrollTop: s.scrollTop });
      if (!s.running && s.n >= 24 && /^Pages 4\/4$/.test(s.prog)) { final1 = s; break; }
      await sleep(50);
    }
    const wantFirst = '/img/24.png';
    const stable = seen.length > 0 && seen.every((s) => s.first.endsWith(wantFirst));
    const grew = seen.some((s) => s.n > 0 && s.n < 24);
    check('latest sort fills the grid from the newest page and appends below (first cell stays page 4 post)',
      stable && grew && !!final1 && final1.first.endsWith(wantFirst),
      JSON.stringify({ seen: seen.slice(0, 8), stable, grew }));
    const wantLog = ['/threads/777/page-4', '/threads/777/page-3', '/threads/777/page-2'];
    check('latest sort requests thread pages newest -> oldest (page 1 comes from the live DOM)',
      !!final1 && JSON.stringify(final1.log) === JSON.stringify(wantLog),
      JSON.stringify(final1 && final1.log));
    check('latest sort keeps the grid at the top while pages arrive (no scroll jump)',
      seen.every((s) => s.scrollTop === 0),
      JSON.stringify(seen.map((s) => s.scrollTop).slice(0, 8)));

    // 2) Default fetch running, flip to Latest mid-run: remaining pages resume
    //    newest-first instead of continuing 3 -> 4.
    await fxFlip.reset();
    await nav(fxFlip.url, Object.assign({}, base, { delayMs: 500, mediaOrder: 'default' }));
    let before = null;
    for (let i = 0; i < 100; i++) {
      before = await snap();
      if (before.log.includes('/threads/777/page-2')) break;
      await sleep(20);
    }
    const atClick = (await snap()).log.length;
    check('default sort starts its walk at page 2 (oldest first)', atClick >= 1 && before.log[0] === '/threads/777/page-2', JSON.stringify(before && before.log));
    await ev(cdp, `(() => { const w = document.querySelector('#xft-panel .xft-ordsel'); if (!w.querySelector('.xft-fpop')) w.querySelector('button').click(); const it = [...w.querySelectorAll('.xft-fpop button')].find((b) => b.textContent.trim() === 'Latest'); if (!it) return false; it.click(); return true; })()`);
    let final2 = null;
    for (let i = 0; i < 220; i++) {
      const s = await snap();
      if (!s.running && s.n >= 24 && /^Pages 4\/4$/.test(s.prog)) { final2 = s; break; }
      await sleep(50);
    }
    const after = final2 ? final2.log.slice(atClick) : [];
    const flipOk = after.length >= 2 && after[0] === '/threads/777/page-4' && after.indexOf('/threads/777/page-3') > after.indexOf('/threads/777/page-4');
    check('flipping Sort to Latest mid-fetch restarts the remaining pages newest-first',
      flipOk && !!final2 && final2.first.endsWith(wantFirst) && final2.n >= 24,
      JSON.stringify({ before: before && before.log, atClick, after, final: final2 && { n: final2.n, first: final2.first, prog: final2.prog } }));

    // 3) Auto-fetch page limit with Latest: caps at the newest N pages.
    await fxLimit.reset();
    await nav(fxLimit.url, Object.assign({}, base, { delayMs: 30, autoFetchMaxPages: 2, mediaOrder: 'latest' }));
    let lim = null;
    for (let i = 0; i < 160; i++) {
      lim = await snap();
      if (!lim.running && lim.n > 0 && lim.note && lim.note.disp !== 'none') break;
      await sleep(50);
    }
    check('latest auto-fetch limit fetches the newest 2 pages (5,4), not pages 1,2',
      !!lim && JSON.stringify(lim.log) === JSON.stringify(['/threads/777/page-5', '/threads/777/page-4']),
      JSON.stringify(lim && lim.log));
    check('latest limit leaves the thread partial with the limit note and newest page first',
      !!lim && lim.note && /auto-fetch limit reached \(2\/5 pages\)/.test(lim.note.text) && lim.first.endsWith('/img/10.png'),
      JSON.stringify(lim && { note: lim.note, first: lim.first, n: lim.n }));

    const fails = results.filter((r) => !r.ok);
    console.log(fails.length ? '\n' + fails.length + ' FAILURES' : '\nALL PASS');
    process.exit(fails.length ? 1 : 0);
  } finally {
    try { chrome.kill('SIGKILL'); } catch (e) { /* already dead */ }
    await Promise.all([fxLatest.close(), fxFlip.close(), fxLimit.close()]);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
