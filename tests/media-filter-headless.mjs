// Headless MEDIA FILTER probe against the LOCAL fixture server (0.49.0).
//
//   node tests/media-filter-headless.mjs
//
// Verifies the media toolbar search + User + Host filters narrow the grid,
// viewer, Select-all list and Download job list consistently while sub-tab
// badges stay full-list counts. Requires Chrome (headless) + the BUILT
// bundle. Not part of npm test.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { startFixtureServer } from './fixture-server.mjs';

const CHROME = '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-mfilter-' + process.pid;
const PORT = 9445;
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

async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP + '/profile', { recursive: true });
  const fx = await startFixtureServer({
    pages: 1, perPage: 4,
    imgUrl: (n, _p, albumOrigin) => n === 3 ? albumOrigin + '/ximg/a.png' : '/img/' + n + '.png'
  });
  const albumHost = '127.0.0.1:' + fx.albumPort;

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
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 1, delayMs: 20, rowCap: 900, mediaGroup: 'flat' })); true`);
    const inject = STUB + '\n' + readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8');
    const inj = await cdp.send('Runtime.evaluate', { expression: inject });
    if (inj.exceptionDetails) console.log('INJECT EXCEPTION:', JSON.stringify((inj.exceptionDetails.exception || {}).description || '').slice(0, 600));
    await sleep(2000);
    await ev(cdp, `(() => {
      window.__xftSaves = [];
      HTMLAnchorElement.prototype.click = function () {
        if (!this.download) return;
        const rec = { name: this.download, entries: null };
        window.__xftSaves.push(rec);
        fetch(this.href).then((r) => r.arrayBuffer()).then((ab) => {
          const u = new Uint8Array(ab), dv = new DataView(ab);
          let eocd = -1;
          for (let i = u.length - 22; i >= Math.max(0, u.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
          if (eocd < 0) return;
          const count = dv.getUint16(eocd + 10, true);
          let off = dv.getUint32(eocd + 16, true);
          const dec = new TextDecoder(), names = [];
          for (let i2 = 0; i2 < count; i2++) {
            const nlen = dv.getUint16(off + 28, true), elen = dv.getUint16(off + 30, true), clen = dv.getUint16(off + 32, true);
            names.push(dec.decode(u.subarray(off + 46, off + 46 + nlen)));
            off += 46 + nlen + elen + clen;
          }
          rec.entries = names;
        }).catch(() => {});
      };
      return true;
    })()`);
    await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`);
    await sleep(600);

    const state = () => ev(cdp, `(() => {
      const cells = [...document.querySelectorAll('#xft-panel .xft-cell')].map((c) => c.dataset.xftUrl || '').filter(Boolean);
      const count = (document.querySelector('#xft-panel .xft-count') || { textContent: '' }).textContent;
      const sub = [...document.querySelectorAll('#xft-panel .xft-subtab')].map((b) => b.textContent.trim());
      const empty = (document.querySelector('#xft-panel .xft-empty') || { textContent: '' }).textContent;
      const bar = document.querySelector('#xft-panel .xft-mediabar');
      return { cells, count, sub, empty, barVis: !!bar && getComputedStyle(bar).display !== 'none' };
    })()`);
    let st = null;
    for (let i = 0; i < 40; i++) {
      st = await state();
      if (st.cells.length >= 4) break;
      await sleep(300);
    }
    check('media toolbar visible on Media tab (search + User + Host)', st.barVis && st.cells.length === 4, JSON.stringify({ barVis: st.barVis, cells: st.cells.length }));

    const setSearch = async (q) => {
      await ev(cdp, `(() => { const i = document.querySelector('#xft-panel .xft-mediabar input[type=search]'); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await sleep(450);
    };
    const menuPick = async (label, action, value) => {
      await ev(cdp, `(() => {
        const menu = [...document.querySelectorAll('#xft-panel .xft-mediabar .xft-menu')].find((m) => (m.querySelector('.xft-menu-btn') || { textContent: '' }).textContent.indexOf(${JSON.stringify(label)}) >= 0);
        if (!menu) return false;
        menu.querySelector('.xft-menu-btn').click();
        const pop = menu.querySelector('.xft-fpop');
        if (!pop) return false;
        if (${JSON.stringify(action)} === 'all') {
          const b = [...pop.querySelectorAll('.xft-fpop-head button')].find((x) => x.textContent.trim() === 'All');
          if (b) b.click();
        } else {
          const none = [...pop.querySelectorAll('.xft-fpop-head button')].find((x) => x.textContent.trim() === 'None');
          if (none) none.click();
          const box = [...pop.querySelectorAll('label input[type=checkbox]')].find((x) => x.value === ${JSON.stringify(value || '')});
          if (box) box.click();
        }
        menu.querySelector('.xft-menu-btn').click();
        return true;
      })()`);
      await sleep(450);
    };

    await setSearch('4.png');
    st = await state();
    check('search narrows grid + count (1/4) while All subtab badge stays 4',
      st.cells.length === 1 && /4\.png$/.test(st.cells[0]) && st.count === '1/4 items' && st.sub.includes('All 4'),
      JSON.stringify({ cells: st.cells, count: st.count, sub: st.sub }));
    await ev(cdp, `(() => { const c = document.querySelector('#xft-panel .xft-cell'); if (c) c.click(); return true; })()`);
    await sleep(350);
    const viewerInfo = await ev(cdp, `(() => { const b = document.querySelector('#xft-viewer .xft-viewer-bar span'); return b ? b.textContent : ''; })()`);
    check('viewer is built from the filtered list (1/1)', /^1\/1 · /.test(viewerInfo), JSON.stringify(viewerInfo));
    await ev(cdp, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true`);
    await sleep(300);

    await setSearch('');
    st = await state();
    check('clearing search restores all 4 cells and raw count', st.cells.length === 4 && st.count === '4 items', JSON.stringify({ cells: st.cells.length, count: st.count }));

    await menuPick('User', 'one', 'u2');
    st = await state();
    check('User filter keeps only u2 media (1 cell, count 1/4)', st.cells.length === 1 && /\/img\/2\.png$/.test(st.cells[0]) && st.count === '1/4 items', JSON.stringify({ cells: st.cells, count: st.count }));

    await ev(cdp, `document.querySelector('#xft-panel .xft-dlbtn').click(); true`);
    let saved = null;
    for (let i = 0; i < 60; i++) {
      saved = await ev(cdp, `window.__xftSaves.map((x) => ({ entries: x.entries }))`);
      if (saved.length && saved[0].entries) break;
      await sleep(250);
    }
    check('Download job list honors the active media filter (zip holds only the 1 visible file)',
      saved && saved.length >= 1 && saved[0].entries && saved[0].entries.length === 1 && /2\.png$/.test(saved[0].entries[0]),
      JSON.stringify(saved && saved[0] && saved[0].entries));

    await menuPick('User', 'all');
    await menuPick('Host', 'one', albumHost);
    st = await state();
    check('Host filter keeps only media on the selected host (1 cell /ximg/a.png)', st.cells.length === 1 && /\/ximg\/a\.png$/.test(st.cells[0]) && st.count === '1/4 items', JSON.stringify({ cells: st.cells, count: st.count }));

    // combined query + host mismatch -> empty state line
    await setSearch('4.png');
    st = await state();
    check('search + host combine with AND semantics (no match -> empty state)', st.cells.length === 0 && /No media match your search or filters\./.test(st.empty), JSON.stringify({ cells: st.cells.length, empty: st.empty }));

    await setSearch('');
    await menuPick('Host', 'all');
    st = await state();
    check('clearing all filters restores the full grid', st.cells.length === 4 && st.count === '4 items', JSON.stringify({ cells: st.cells.length, count: st.count }));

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
