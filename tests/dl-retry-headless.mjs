// Headless DOWNLOAD RETRY probe against the LOCAL fixture server (0.48.0).
//
//   node tests/dl-retry-headless.mjs
//
// Run 1: one download-range URL 404s once -> Saved 4/5, Retry failed (1)
// visible; clicking it saves a new zip containing exactly the retried file.
// Run 2: stop a slow run before files finish -> Retry remaining (N) visible;
// clicking it saves a zip containing the N remaining files. Requires Chrome
// (headless) + the BUILT bundle. Not part of npm test.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { startFixtureServer } from './fixture-server.mjs';

const CHROME = '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-dlretry-' + process.pid;
const PORT = 9444;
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
  // 5 posts: file 1 fails its first DL attempt; files 2-5 are 600ms slow
  const fx = await startFixtureServer({
    pages: 1, perPage: 5,
    imgUrl: (n) => n === 1 ? '/dlflip/c.jpg?b=3000' : '/img/' + n + '.png?d=600'
  });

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
    // capture saves + parse entry names at click time
    await ev(cdp, `(() => {
      window.__xftSaves = [];
      window.__xftZipNames = (ab) => {
        const u = new Uint8Array(ab), dv = new DataView(ab);
        let eocd = -1;
        for (let i = u.length - 22; i >= Math.max(0, u.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
        if (eocd < 0) throw new Error('no EOCD');
        const count = dv.getUint16(eocd + 10, true);
        let off = dv.getUint32(eocd + 16, true);
        const dec = new TextDecoder(), names = [];
        for (let i2 = 0; i2 < count; i2++) {
          if (dv.getUint32(off, true) !== 0x02014b50) throw new Error('bad CD');
          const nlen = dv.getUint16(off + 28, true), elen = dv.getUint16(off + 30, true), clen = dv.getUint16(off + 32, true);
          names.push(dec.decode(u.subarray(off + 46, off + 46 + nlen)));
          off += 46 + nlen + elen + clen;
        }
        return names;
      };
      HTMLAnchorElement.prototype.click = function () {
        if (!this.download) return;
        const rec = { name: this.download, entries: null };
        window.__xftSaves.push(rec);
        fetch(this.href).then((r) => r.arrayBuffer()).then((ab) => { try { rec.entries = window.__xftZipNames(ab); } catch (e) { rec.err = String(e); } }).catch(() => {});
      };
      return true;
    })()`);
    await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`);
    await sleep(800);
    let count = 0;
    for (let i = 0; i < 60; i++) {
      count = await ev(cdp, `parseInt(((document.querySelector('#xft-panel .xft-count')||{textContent:''}).textContent.match(/(\\d+)/)||[0,'0'])[1], 10)`);
      const busy = await ev(cdp, `!!document.querySelector('#xft-panel .xft-spinner')`);
      if (count >= 5 && !busy) break;
      await sleep(300);
    }
    check('fixture loaded 5 media items', count >= 5, 'count=' + count);

    const dash = () => ev(cdp, `(() => {
      const txt = (document.querySelector('#xft-panel .xft-dlstats') || { textContent: '' }).textContent;
      const b = document.querySelector('#xft-panel .xft-dlretry');
      const list = document.querySelector('#xft-panel .xft-dlrows');
      return { txt, retry: b ? { text: b.textContent.trim(), vis: getComputedStyle(b).display !== 'none' } : null,
        rows: list ? { vis: getComputedStyle(list).display !== 'none', n: list.querySelectorAll('.xft-dlrow').length } : null };
    })()`);
    const waitSaves = async (n, maxMs) => {
      for (let i = 0; i < (maxMs || 15000) / 200; i++) {
        const s = await ev(cdp, `window.__xftSaves.map((x) => ({ name: x.name, entries: x.entries, err: x.err || null }))`);
        if (s.length >= n && s[n - 1].entries) return s;
        await sleep(200);
      }
      return await ev(cdp, `window.__xftSaves.map((x) => ({ name: x.name, entries: x.entries, err: x.err || null }))`);
    };

    // ---- Run 1: one failed file -> Retry failed (1) ----
    await ev(cdp, `document.querySelector('.xft-dlbtn').click(); true`);
    let d1 = null;
    for (let i = 0; i < 80; i++) {
      d1 = await dash();
      if (/Saved 4\/5 files · 1 failed/.test(d1.txt)) break;
      await sleep(300);
    }
    check('run 1 ends Saved 4/5 · 1 failed with Retry failed (1) visible + failed row pinned',
      /Saved 4\/5 files · 1 failed/.test(d1.txt) && d1.retry && d1.retry.vis && d1.retry.text === 'Retry failed (1)' && d1.rows && d1.rows.vis && d1.rows.n >= 1,
      JSON.stringify(d1));
    const s1 = await waitSaves(1);
    check('run 1 zip holds the 4 good files only', s1.length >= 1 && s1[0].entries && s1[0].entries.length === 4 && !s1[0].entries.some((n) => /c\.jpg$/.test(n)),
      JSON.stringify(s1[0] && s1[0].entries));

    await ev(cdp, `(() => { const b = document.querySelector('#xft-panel .xft-dlretry'); if (b) b.click(); return true; })()`);
    let d2 = null;
    for (let i = 0; i < 80; i++) {
      d2 = await dash();
      if (/Saved 1\/1 files/.test(d2.txt)) break;
      await sleep(300);
    }
    const s2 = await waitSaves(2);
    check('Retry failed downloads exactly the failed file in a new zip',
      /Saved 1\/1 files/.test(d2.txt) && s2.length >= 2 && s2[1].entries && s2[1].entries.length === 1 && /c\.jpg$/.test(s2[1].entries[0]),
      JSON.stringify({ txt: d2.txt, entries: s2[1] && s2[1].entries }));
    check('retry button hidden after a clean retry run', d2.retry && d2.retry.vis === false, JSON.stringify(d2.retry));

    // ---- Run 2: Stop mid-run -> Retry remaining (N) ----
    await ev(cdp, `document.querySelector('.xft-dlbtn').click(); true`);
    await sleep(120);
    await ev(cdp, `document.querySelector('.xft-dlbtn').click(); true`); // stop affordance
    let d3 = null;
    for (let i = 0; i < 60; i++) {
      d3 = await dash();
      if (d3.retry && d3.retry.vis && /^Retry remaining \(\d+\)$/.test(d3.retry.text)) break;
      await sleep(200);
    }
    const m = d3 && d3.retry ? d3.retry.text.match(/^Retry remaining \((\d+)\)$/) : null;
    const remN = m ? parseInt(m[1], 10) : 0;
    check('stopped run exposes Retry remaining (N)', /Stopped/.test(d3.txt) && remN > 0 && d3.retry.vis, JSON.stringify(d3));

    await ev(cdp, `(() => { const b = document.querySelector('#xft-panel .xft-dlretry'); if (b) b.click(); return true; })()`);
    let d4 = null;
    for (let i = 0; i < 100; i++) {
      d4 = await dash();
      if (/Saved/.test(d4.txt)) break;
      await sleep(300);
    }
    const s3 = await waitSaves(3, 20000);
    check('Retry remaining saves a new zip with the N remaining files',
      d4 && /Saved/.test(d4.txt) && s3.length >= 3 && s3[2].entries && s3[2].entries.length === remN,
      JSON.stringify({ txt: d4 && d4.txt, remN, entries: s3[2] && s3[2].entries }));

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
