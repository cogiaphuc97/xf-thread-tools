// Headless AUTO-FETCH PAGE-LIMIT probe (0.50.2) against the LOCAL fixture server.
//   node tests/autofetch-headless.mjs
// Verifies: autoFetchMaxPages=1 stops after page 1 with a partial/limit note,
// reopening the paused thread starts no fetch loop, Resume fetches the rest,
// limit 0 fetches the whole thread, and hide-bbcode sites stay on page 1.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { startFixtureServer } from './fixture-server.mjs';
import { threadKeyFor } from '../src/parse.mjs';

const CHROME = process.env.CHROME || '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-autofetch-' + process.pid;
const PORT = 9446;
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
  const fxs = [
    await startFixtureServer({ pages: 3, perPage: 2, imgUrl: () => [] }),
    await startFixtureServer({ pages: 3, perPage: 2, imgUrl: () => [] }),
    await startFixtureServer({ pages: 3, perPage: 2, imgUrl: () => [] })
  ];
  const fxLimit = fxs[0], fxFull = fxs[1], fxHide = fxs[2];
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
    const inject = async () => {
      const r = await cdp.send('Runtime.evaluate', { expression: STUB + '\n' + bundle });
      if (r.exceptionDetails) throw new Error('inject: ' + JSON.stringify((r.exceptionDetails.exception || {}).description || '').slice(0, 500));
    };
    const openPanel = async () => {
      for (let i = 0; i < 200 && !(await ev(cdp, `!!document.getElementById('xft-edge-btn')`)); i++) await sleep(10);
      await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`);
      await sleep(350);
    };
    let activeKey = threadKeyFor(new URL(fxLimit.url).origin, '', 'threads', '777');
    const idbMeta = () => ev(cdp, `new Promise((resolve) => {
      try {
        const rq = indexedDB.open('xf-thread-tools');
        rq.onerror = () => resolve(null);
        rq.onsuccess = () => {
          const db = rq.result;
          try {
            if (!db.objectStoreNames.contains('threads')) { db.close(); resolve(null); return; }
            const g = db.transaction('threads', 'readonly').objectStore('threads').get(${JSON.stringify(activeKey)});
            g.onsuccess = () => { const m = g.result || null; db.close(); resolve(m ? { complete: !!m.complete, pageCount: m.pageCount, pagesDone: m.pagesDone || [], fetchedAt: m.fetchedAt || 0 } : null); };
            g.onerror = () => { db.close(); resolve(null); };
          } catch (e) { db.close(); resolve(null); }
        };
      } catch (e) { resolve(null); }
    })`);
    const waitMeta = async (pred, ms) => { let m = null; const t0 = Date.now(); for (;;) { m = await idbMeta(); if (m && pred(m)) return m; if (Date.now() - t0 > (ms || 6000)) return m; await sleep(80); } };
    const noteInfo = () => ev(cdp, `(() => { const n = document.querySelector('#xft-panel .xft-note'); return n ? { text: n.textContent, disp: getComputedStyle(n).display, hidden: n.hidden } : null; })()`);
    const resumeInfo = () => ev(cdp, `(() => { const b = [...document.querySelectorAll('#xft-panel .xft-head button')].find((x) => /Resume/.test(x.textContent)); return b ? { disp: getComputedStyle(b).display, disabled: b.disabled } : null; })()`);
    const progressText = () => ev(cdp, `(document.querySelector('#xft-panel .xft-progress') || { textContent: '' }).textContent.trim()`);
    const pageKey = (n) => n <= 1 ? '/threads/777/' : '/threads/777/page-' + n;
    const nav = async (url, settings, beforeInject, open) => {
      activeKey = threadKeyFor(new URL(url).origin, '', 'threads', '777');
      await cdp.send('Page.navigate', { url });
      await sleep(1500);
      await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify(${JSON.stringify(settings)})); true`);
      if (beforeInject) await ev(cdp, beforeInject);
      await inject();
      if (open !== false) await openPanel();
    };
    const base = { autoFetch: 1, delayMs: 20, rowCap: 500, mediaGroup: 'flat' };

    // 1) limit 1: only page 1 is present, partial note + Resume visible, meta incomplete
    // 0.52.3: opening the thread alone must not fetch; the first drawer open kicks it.
    await fxLimit.reset();
    await nav(fxLimit.url, Object.assign({}, base, { autoFetchMaxPages: 1 }), null, false);
    await sleep(900);
    const idleStats = await fxLimit.stats();
    const idleProg = await progressText();
    check('opening a thread alone requests no script pages (auto-fetch waits for first drawer open)',
      !idleStats[pageKey(2)] && !idleStats[pageKey(3)] && !/^Page /.test(idleProg),
      JSON.stringify({ stats: idleStats, prog: idleProg }));
    await openPanel();
    const meta1 = await waitMeta((m) => m.pagesDone.indexOf(1) >= 0 && m.fetchedAt > 0, 5000);
    await sleep(300);
    let st = await fxLimit.stats();
    let note = await noteInfo();
    let resume = await resumeInfo();
    check('limit=1 auto-fetch requests no page beyond page 1 and leaves meta incomplete',
      !st[pageKey(2)] && !st[pageKey(3)] && !!meta1 && meta1.complete === false && meta1.pageCount === 3 && meta1.pagesDone.indexOf(1) >= 0,
      JSON.stringify({ stats: st, meta1 }));
    check('limit=1 panel shows the auto-fetch limit partial note and Resume button',
      !!note && note.disp !== 'none' && /auto-fetch limit reached \(1\/3 pages\)/.test(note.text) && /Press Resume/.test(note.text) && !!resume && resume.disp !== 'none' && resume.disabled === false,
      JSON.stringify({ note, resume }));

    // 2) reopen the paused thread: no redundant fetch loop, partial notice persists
    await fxLimit.reset();
    await cdp.send('Page.navigate', { url: fxLimit.url });
    await sleep(1500);
    await fxLimit.reset();
    await inject();
    await openPanel();
    await sleep(900);
    st = await fxLimit.stats();
    note = await noteInfo();
    resume = await resumeInfo();
    check('reopening a paused limited thread makes no page requests and stays partial',
      !st[pageKey(1)] && !st[pageKey(2)] && !st[pageKey(3)] && !!note && note.disp !== 'none' && /List is partial \(1\/3 pages cached\)/.test(note.text) && /Press Resume/.test(note.text) && !!resume && resume.disp !== 'none',
      JSON.stringify({ stats: st, note, resume }));

    // 3) Resume fetches pages 2 and 3 and completes the thread
    await ev(cdp, `([...document.querySelectorAll('#xft-panel .xft-head button')].find((x) => /Resume/.test(x.textContent))).click(); true`);
    const meta2 = await waitMeta((m) => m.complete === true && m.pagesDone.length === 3, 8000);
    await sleep(200);
    st = await fxLimit.stats();
    note = await noteInfo();
    resume = await resumeInfo();
    const prog = await progressText();
    check('Resume fetches pages 2 and 3 once and marks the thread complete',
      st[pageKey(2)] === 1 && st[pageKey(3)] === 1 && !!meta2 && meta2.complete === true && meta2.pagesDone.slice().sort().join(',') === '1,2,3' && prog === 'Pages 3/3' && (!resume || resume.disp === 'none') && (!note || note.disp === 'none' || !/auto-fetch limit/.test(note.text)),
      JSON.stringify({ stats: st, meta2, note, resume, prog }));

    // 4) limit 0 fetches the whole thread automatically
    await fxFull.reset();
    await nav(fxFull.url, Object.assign({}, base, { autoFetchMaxPages: 0 }));
    const meta3 = await waitMeta((m) => m.complete === true && m.pagesDone.length === 3, 8000);
    await sleep(200);
    st = await fxFull.stats();
    note = await noteInfo();
    resume = await resumeInfo();
    check('limit=0 auto-fetches all pages and completes without a partial note',
      st[pageKey(2)] === 1 && st[pageKey(3)] === 1 && !!meta3 && meta3.complete === true && meta3.pagesDone.slice().sort().join(',') === '1,2,3' && (!note || note.disp === 'none' || !/partial|auto-fetch limit/.test(note.text)) && (!resume || resume.disp === 'none'),
      JSON.stringify({ stats: st, meta3, note, resume }));

    // 5) hide-bbcode article-style site still stops at page 1 (no page 2/3 request)
    await fxHide.reset();
    await nav(fxHide.url, Object.assign({}, base, { autoFetchMaxPages: 0 }), `(() => { const s = document.createElement('script'); s.src = '/js/xenconcept/hidebbcode/check-reaction.js'; document.head.appendChild(s); return true; })()`);
    const meta4 = await waitMeta((m) => m.fetchedAt > 0 && m.complete === true, 4000);
    await sleep(400);
    st = await fxHide.stats();
    check('hide-bbcode site still fetches only page 1 (no page 2/3 requests)',
      !st[pageKey(2)] && !st[pageKey(3)] && !!meta4 && meta4.complete === true && meta4.pageCount === 1,
      JSON.stringify({ stats: st, meta4 }));

    const fails = results.filter((r) => !r.ok).length;
    console.log(fails ? '\n' + fails + ' FAIL' : '\nALL PASS');
    process.exitCode = fails ? 1 : 0;
  } finally {
    try { if (cdp) cdp.close(); } catch (e) {}
    try { chrome.kill('SIGKILL'); } catch (e) {}
    await sleep(100);
    for (const fx of fxs) await fx.close();
  }
}
main().catch((e) => { console.error('PROBE ERROR:', e && e.stack || e); process.exit(1); });
