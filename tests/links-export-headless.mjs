// Headless LINKS EXPORT probe against the LOCAL fixture server (0.50.0).
//   node tests/links-export-headless.mjs
// Copy all copies the visible filtered links one per line; Export saves a
// .txt with the same lines. Requires Chrome (headless) + the BUILT bundle.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { startFixtureServer } from './fixture-server.mjs';

const CHROME = '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-lexport-' + process.pid;
const PORT = 9447;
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
  const hs = Object.assign({}, o.headers || {});
  const ref = hs.Referer; delete hs.Referer;
  fetch(o.url, { method: o.method || 'GET', signal: ctl.signal, headers: hs, referrer: ref, credentials: 'omit' })
    .then(async (r) => { const res = { status: r.status, responseHeaders: [...r.headers.entries()].map(([k2, v2]) => k2 + ': ' + v2).join('\\r\\n') }; if (o.responseType === 'blob') res.response = await r.blob(); else res.responseText = await r.text(); if (o.onload) o.onload(res); })
    .catch(() => { if (o.onerror) o.onerror(); });
  return { abort: () => { try { ctl.abort(); } catch (e) {} } };
};
`;
function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0; const pending = new Map();
    ws.addEventListener('open', () => resolve({ send(method, params = {}) { return new Promise((res, rej) => { const mid = ++id; pending.set(mid, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result))); ws.send(JSON.stringify({ id: mid, method, params })); }); } }));
    ws.addEventListener('error', () => reject(new Error('ws error')));
    ws.addEventListener('message', (ev) => { const msg = JSON.parse(ev.data); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } });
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
    } catch (e) {}
    await sleep(250);
  }
  throw new Error('chrome devtools endpoint never came up');
}
async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP + '/profile', { recursive: true });
  const fx = await startFixtureServer({ pages: 1, perPage: 2, imgUrl: (n) => ['/img/' + n + '.png', 'https://ext.example/a' + n] });
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-features=Translate', '--window-size=1400,900', `--user-data-dir=${TMP}/profile`, '--remote-debugging-port=' + PORT, 'about:blank'], { stdio: 'ignore' });
  process.on('exit', () => { try { chrome.kill('SIGKILL'); } catch (e) {} });
  try {
    const cdp = await connect(await pageWs());
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: fx.url });
    await sleep(1500);
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 1, delayMs: 20, rowCap: 500 })); true`);
    const inj = await cdp.send('Runtime.evaluate', { expression: STUB + '\n' + readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8') });
    if (inj.exceptionDetails) console.log('INJECT EXCEPTION:', JSON.stringify((inj.exceptionDetails.exception || {}).description || '').slice(0, 600));
    await sleep(1800);
    await ev(cdp, `(() => {
      window.__exports = [];
      HTMLAnchorElement.prototype.click = function () {
        if (!this.download) return;
        const rec = { name: this.download, text: null };
        window.__exports.push(rec);
        fetch(this.href).then((r) => r.text()).then((t) => { rec.text = t; }).catch(() => {});
      };
      return true;
    })()`);
    await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`);
    await sleep(500);
    await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-tab')].find((b) => /Links/.test(b.textContent)).click(); true`);
    let rows = [];
    for (let i = 0; i < 30; i++) {
      rows = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-lrow a')].map((a) => a.getAttribute('href') || '').filter(Boolean)`);
      if (rows.length >= 2) break;
      await sleep(250);
    }
    const extRows = rows.filter((u) => /ext\.example\/a[12]$/.test(u));
    check('links tab renders external rows', extRows.length === 2, JSON.stringify(rows));
    const setSearch = async (q) => { await ev(cdp, `(() => { const i = document.querySelector('#xft-panel .xft-linksbar:not(.xft-mediabar) input[type=search]'); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); await sleep(450); };
    await setSearch('ext.example/a1');
    const visible = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-lrow a')].map((a) => a.getAttribute('href') || '').filter(Boolean)`);
    await ev(cdp, `document.querySelector('#xft-panel .xft-lcopyall').click(); true`);
    await sleep(200);
    const clip = await ev(cdp, `window.__clip || ''`);
    check('Copy all copies exactly the visible filtered link(s), one per line',
      visible.length >= 1 && visible.every((u) => /ext\.example\/a1$/.test(u)) && clip === visible.join('\n'),
      JSON.stringify({ visible, clip }));
    await ev(cdp, `document.querySelector('#xft-panel .xft-lexport').click(); true`);
    let ex = null;
    for (let i = 0; i < 30; i++) {
      ex = await ev(cdp, `window.__exports.map((x) => ({ name: x.name, text: x.text }))`);
      if (ex.length && ex[0].text !== null) break;
      await sleep(200);
    }
    check('Export saves a .txt named from the thread with the same visible lines',
      !!ex && ex.length === 1 && /links\.txt$/.test(ex[0].name) && ex[0].text === visible.join('\n') + '\n',
      JSON.stringify(ex));
    await setSearch('');
    await sleep(1400); // Copy all re-enables after its 1.2s receipt
    await ev(cdp, `document.querySelector('#xft-panel .xft-lcopyall').click(); true`);
    await sleep(200);
    const clipAll = await ev(cdp, `window.__clip || ''`);
    const rowsAll = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-lrow a')].map((a) => a.getAttribute('href') || '').filter(Boolean)`);
    check('Copy all after clearing search copies every visible row', clipAll === rowsAll.join('\n') && rowsAll.length >= 2, JSON.stringify({ n: rowsAll.length, clipLines: clipAll.split('\n').length }));
    const fails = results.filter((r) => !r.ok).length;
    console.log(fails ? '\n' + fails + ' FAIL' : '\nALL PASS');
    process.exitCode = fails ? 1 : 0;
  } finally {
    try { chrome.kill('SIGKILL'); } catch (e) {}
    rmSync(TMP, { recursive: true, force: true });
    await fx.close().catch(() => {});
  }
}
main().catch((e) => { console.error('PROBE ERROR:', e); process.exit(1); });
