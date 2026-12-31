// Headless login-wall probe (SPEC-T4): fresh Chrome, built bundle, local fixture.
// Covers 5 scenarios: overlay dismissed + scroll restored + native media/panel
// intact; toggle off/on + observer stop; conservative selector spares non-login
// dialogs and #xft-*; /login inert; selector shapes/neutral fixture notes.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import { startTkFixture } from './tk-fixture.mjs';

const CHROME = process.env.CHROME || '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-tkwall-' + process.pid;
const PORT = 9575;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail !== undefined ? '  [' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) + ']' : ''));
}

const STUB = `
window.__errs = []; window.__warns = [];
window.addEventListener('error', function (e) { if (e && e.message) window.__errs.push(String(e.message)); }, true);
window.addEventListener('unhandledrejection', function (e) { window.__errs.push('rejection: ' + String((e && e.reason && e.reason.message) || (e && e.reason))); });
var __ow = console.warn; console.warn = function () { window.__warns.push(Array.prototype.slice.call(arguments).map(String).join(' ')); __ow.apply(console, arguments); };
var __oe = console.error; console.error = function () { window.__errs.push(Array.prototype.slice.call(arguments).map(String).join(' ')); __oe.apply(console, arguments); };
window.GM_getValue = function (k, d) {
  const v = localStorage.getItem('xft_' + k);
  return v === null ? d : JSON.parse(v);
};
window.GM_setValue = function (k, v) { localStorage.setItem('xft_' + k, JSON.stringify(v)); };
window.GM_deleteValue = function (k) { localStorage.removeItem('xft_' + k); };
window.GM_xmlhttpRequest = function (o) { return { abort: function () {} }; };
`;

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.addEventListener('open', () => resolve({
      send(method, params = {}) {
        return new Promise((res, rej) => {
          const mid = ++id;
          pending.set(mid, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result)));
          ws.send(JSON.stringify({ id: mid, method, params }));
        });
      },
      close() { try { ws.close(); } catch (e) {} }
    }));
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

const LOGIN_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>login fixture</title>
<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{"__DEFAULT_SCOPE__":{}}</script>
<script id="__FRONTITY_CONNECT_STATE__" type="application/json">{"source":{"data":{}}}</script>
<style>.tk-login-overlay{position:fixed;inset:0;z-index:5;background:rgba(0,0,0,.5)}</style>
</head><body style="overflow:hidden">
<div class="tk-login-overlay" data-xft-tk-login="1" role="dialog" aria-modal="true"><form class="tk-login-form"><input name="username" autocomplete="off"><button type="submit">Log in</button></form></div>
<main id="login-main">login route</main>
</body></html>`;

async function startLoginServer() {
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    res.on('error', () => {});
    const raw = (req.url || '/').split('?')[0];
    if (raw === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    const body = LOGIN_PAGE;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  return {
    origin: 'http://127.0.0.1:' + port,
    close: () => new Promise((r) => { for (const s of sockets) { try { s.destroy(); } catch (e) {} } server.close(r); })
  };
}

async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP + '/profile', { recursive: true });
  const bundle = readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8');
  const fx = await startTkFixture({ totalPosts: 6, pageSize: 2, ssrCount: 1, loginModal: true });
  const loginSrv = await startLoginServer();
  const origin = fx.url;

  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-features=Translate', '--window-size=1200,800',
    `--user-data-dir=${TMP}/profile`, '--remote-debugging-port=' + PORT,
    'about:blank'
  ], { stdio: 'ignore' });
  process.on('exit', () => { try { chrome.kill('SIGKILL'); } catch (e) {} });

  let cdp = null;
  try {
    let wsUrl = null;
    for (let i = 0; i < 100 && !wsUrl; i++) {
      try {
        const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
        const page = list.find((t) => t.type === 'page' && t.url === 'about:blank') || list.find((t) => t.type === 'page');
        if (page) wsUrl = page.webSocketDebuggerUrl;
      } catch (e) { /* not up yet */ }
      if (!wsUrl) await sleep(200);
    }
    if (!wsUrl) throw new Error('Chrome CDP endpoint not reachable');
    cdp = await connect(wsUrl);
    await cdp.send('Page.enable');

    const goto = async (url) => {
      await cdp.send('Page.navigate', { url });
      for (let i = 0; i < 160; i++) {
        let st = 'loading';
        try { st = await ev(cdp, 'document.readyState'); } catch (e) { /* navigating */ }
        if (st === 'complete') break;
        await sleep(30);
      }
      await sleep(80);
    };
    const inject = async () => {
      const r = await cdp.send('Runtime.evaluate', { expression: STUB + '\n' + bundle });
      if (r.exceptionDetails) throw new Error('inject: ' + JSON.stringify((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text || '').slice(0, 500));
      await sleep(180);
    };
    const prepareProfile = async (prep) => {
      fx.setMode({ loginModal: true, mode: 'ok', marker: true, domLinksCount: null, ssrItems: true, ssrMode: 'ok' });
      await goto(origin + '/@' + fx.handle);
      await ev(cdp, 'localStorage.clear()');
      await ev(cdp, 'localStorage.setItem("xft_xfThreadTools:tkSettings", JSON.stringify({ autoScan: 0, dismissLoginWall: 1, maxPosts: 0 }))');
      if (prep) await ev(cdp, prep);
      fx.reset();
      await inject();
    };
    const snap = () => ev(cdp, `(() => {
      const ov = document.querySelector('.tk-login-overlay');
      const html = document.documentElement;
      const body = document.body;
      const panel = document.getElementById('xft-panel');
      const edge = document.getElementById('xft-edge-btn');
      return {
        attr: html.getAttribute('data-xft-tk-nowall'),
        ov: ov ? { display: getComputedStyle(ov).display, inDom: document.body.contains(ov), hide: ov.getAttribute('data-xft-tk-hide') } : null,
        bodyOverflow: getComputedStyle(body).overflow,
        panel: panel ? { display: getComputedStyle(panel).display, hidden: panel.hidden } : null,
        edge: edge ? { display: getComputedStyle(edge).display, cls: edge.className } : null,
        shell: window.__XFT_TK_SHELL === true,
        hook: typeof window.__XFT_TK_UI_FOR_TESTS,
        xftStyles: [...document.querySelectorAll('style')].filter((s) => (s.textContent || '').includes('--xft-')).length
      };
    })()`);
    const errs = async () => ev(cdp, '({ errs: window.__errs || [], warns: window.__warns || [] })');
    const consoleIssues = [];
    const recordConsole = async (label) => {
      try {
        const c = await errs();
        if (c.errs.length || c.warns.length) consoleIssues.push({ scenario: label, errs: c.errs, warns: c.warns });
      } catch (e) { /* ignore */ }
    };

    // ---------------- 1) default dismissal + scroll restore + native video/panel intact ----------------
    {
      await prepareProfile('(() => { document.body.style.overflow = "hidden"; const v = document.createElement("video"); v.id = "tk-native-vid"; v.setAttribute("controls", ""); v.setAttribute("playsinline", ""); document.querySelector("main").appendChild(v); })()');
      await sleep(250);
      const s = await snap();
      const extra = await ev(cdp, `(() => {
        const v = document.getElementById('tk-native-vid');
        const vd = v ? getComputedStyle(v).display : null;
        return { vid: !!v, vdisp: vd, vidInMain: !!(v && v.closest('main')), overlayInDom: !!document.querySelector('.tk-login-overlay'), formInDom: !!document.querySelector('.tk-login-overlay form') };
      })()`);
      // open panel: still visible/not hidden by wall CSS
      await ev(cdp, 'document.getElementById("xft-edge-btn").click()');
      await sleep(220);
      const sOpen = await snap();
      check('1 default setting: login overlay hidden, body scroll restored, overlay/form kept in DOM, native video + #xft-panel unaffected',
        s.attr === '1' && s.ov && s.ov.display === 'none' && s.ov.inDom && s.ov.hide === '1'
          && s.bodyOverflow === 'auto'
          && s.panel && s.panel.display !== 'none' && s.panel.hidden === false && s.edge && s.edge.display !== 'none'
          && extra.vid && extra.vdisp !== 'none' && extra.vidInMain && extra.overlayInDom && extra.formInDom
          && sOpen.panel && sOpen.panel.display !== 'none' && sOpen.ov && sOpen.ov.display === 'none'
          && sOpen.edge && /xft-edge-hidden/.test(sOpen.edge.cls),
        { s, extra, open: sOpen });
      await recordConsole('1');
    }

    // ---------------- 2) toggle off/on + observer stop ----------------
    {
      await prepareProfile('(() => { document.body.style.overflow = "hidden"; })()');
      const s1 = await snap();
      await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.setSetting({ dismissLoginWall: 0 })');
      await sleep(180);
      const sOff = await snap();
      // re-insert a fresh overlay while disabled: observer must not hide it
      await ev(cdp, `(() => {
        const ov = document.querySelector('.tk-login-overlay');
        const clone = ov.cloneNode(true); clone.id = 'wall-clone';
        document.body.appendChild(clone);
      })()`);
      await sleep(250);
      const sRe = await ev(cdp, `(() => {
        const orig = document.querySelector('.tk-login-overlay');
        const clone = document.getElementById('wall-clone');
        return {
          attr: document.documentElement.getAttribute('data-xft-tk-nowall'),
          orig: orig ? getComputedStyle(orig).display : null,
          clone: clone ? getComputedStyle(clone).display : null,
          bodyOverflow: getComputedStyle(document.body).overflow
        };
      })()`);
      await ev(cdp, 'window.__XFT_TK_UI_FOR_TESTS.setSetting({ dismissLoginWall: 1 })');
      await sleep(260);
      const sOn = await ev(cdp, `(() => {
        const orig = document.querySelector('.tk-login-overlay');
        const clone = document.getElementById('wall-clone');
        return {
          attr: document.documentElement.getAttribute('data-xft-tk-nowall'),
          orig: orig ? getComputedStyle(orig).display : null,
          clone: clone ? getComputedStyle(clone).display : null,
          bodyOverflow: getComputedStyle(document.body).overflow
        };
      })()`);
      check('2 toggle off restores overlay visibility/scroll and stops observer; toggle on hides originals + re-inserted overlays again',
        s1.attr === '1' && s1.ov.display === 'none' && s1.bodyOverflow === 'auto'
          && sOff.attr === null && sOff.ov.display !== 'none' && sOff.bodyOverflow === 'hidden'
          && sRe.attr === null && sRe.orig !== 'none' && sRe.clone !== 'none' && sRe.bodyOverflow === 'hidden'
          && sOn.attr === '1' && sOn.orig === 'none' && sOn.clone === 'none' && sOn.bodyOverflow === 'auto',
        { on: s1, off: sOff, reinsert: sRe, reon: sOn });
      await recordConsole('2');
    }

    // ---------------- 3) conservative selector: non-login dialogs + #xft-* spared ----------------
    {
      await prepareProfile('');
      const s1 = await snap();
      await ev(cdp, `(() => {
        const d1 = document.createElement('div');
        d1.id = 'arb-dialog'; d1.setAttribute('role', 'dialog'); d1.setAttribute('aria-modal', 'true');
        d1.innerHTML = '<p>Notice</p><button type="button">OK</button>';
        const d2 = document.createElement('div');
        d2.id = 'challenge-modal'; d2.setAttribute('role', 'dialog'); d2.setAttribute('aria-modal', 'true');
        d2.innerHTML = '<p>Verify you are human</p><form><input name="code"><button type="button">Verify</button></form>';
        const d3 = document.createElement('div');
        d3.id = 'xft-fake-dialog'; d3.setAttribute('role', 'dialog'); d3.setAttribute('aria-modal', 'true');
        d3.innerHTML = '<form><input name="username"><input type="password"></form>';
        const d4 = document.createElement('div');
        d4.id = 'login-dialog'; d4.setAttribute('role', 'dialog'); d4.setAttribute('aria-modal', 'true');
        d4.innerHTML = '<form><input type="password"></form>';
        document.body.appendChild(d1); document.body.appendChild(d2); document.body.appendChild(d3); document.body.appendChild(d4);
      })()`);
      await sleep(320);
      const dom = await ev(cdp, `(() => {
        const g = (id) => { const e = document.getElementById(id); return e ? getComputedStyle(e).display : null; };
        const h = (id) => { const e = document.getElementById(id); return e ? e.getAttribute('data-xft-tk-hide') : null; };
        return { arb: g('arb-dialog'), challenge: g('challenge-modal'), xftFake: g('xft-fake-dialog'), loginDlg: g('login-dialog'), loginHide: h('login-dialog'), xftHide: h('xft-fake-dialog'), arbHide: h('arb-dialog'), challengeHide: h('challenge-modal'), ov: (() => { const o = document.querySelector('.tk-login-overlay'); return o ? getComputedStyle(o).display : null; })() };
      })()`);
      await ev(cdp, 'document.getElementById("xft-edge-btn").click()');
      await sleep(200);
      await ev(cdp, '(() => { const cell = document.querySelector("#xft-panel .xft-tk-cell"); if (cell) cell.click(); })()');
      await sleep(160);
      const opened = await ev(cdp, `({
        panel: (() => { const p = document.getElementById('xft-panel'); return p ? getComputedStyle(p).display : null; })(),
        viewer: (() => { const v = document.getElementById('xft-viewer'); return v ? getComputedStyle(v).display : null; })()
      })`);
      check('3 conservative selector: arbitrary + challenge dialogs and spoofed #xft-* dialog stay visible; login dialog marked+hidden for :has fallback; our panel/viewer never hidden',
        s1.attr === '1' && s1.ov.display === 'none'
          && dom.arb !== 'none' && dom.challenge !== 'none' && dom.xftFake !== 'none' && dom.ov === 'none'
          && dom.loginDlg === 'none' && dom.loginHide === '1'
          && dom.xftHide === null && dom.arbHide === null && dom.challengeHide === null
          && opened.panel && opened.panel !== 'none' && opened.viewer && opened.viewer !== 'none',
        { base: s1, dom, opened });
      await recordConsole('3');
    }

    // ---------------- 4) /login route inert ----------------
    {
      await goto(loginSrv.origin + '/login');
      await ev(cdp, 'localStorage.clear()');
      await inject();
      await sleep(300);
      const s = await snap();
      const extra = await ev(cdp, `({ panel: !!document.getElementById('xft-panel'), edge: !!document.getElementById('xft-edge-btn'), viewer: !!document.getElementById('xft-viewer'), loginMain: !!document.getElementById('login-main') })`);
      check('4 /login route inert: guard skips boot; no panel/hook/shell/styles, overlay + scroll untouched',
        s.attr === null && s.ov && s.ov.display !== 'none' && s.bodyOverflow === 'hidden'
          && !s.shell && s.hook === 'undefined' && s.xftStyles === 0
          && !extra.panel && !extra.edge && !extra.viewer && extra.loginMain
          && s.panel === null && s.edge === null,
        { s, extra });
      await recordConsole('4');
    }

    // ---------------- 5) selector shapes / neutral fixture / live-verify note ----------------
    {
      const uiSrc = readFileSync(new URL('../src/rt-tk-ui.js', import.meta.url), 'utf8');
      const cssSrc = readFileSync(new URL('../src/ui/rt-uicss.js', import.meta.url), 'utf8');
      const fxSrc = readFileSync(new URL('./tk-fixture.mjs', import.meta.url), 'utf8');
      const hosts = [...(uiSrc + cssSrc).matchAll(/(?:https?:)?\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?/gi)].map((m) => m[1]);
      const shapes = {
        neutralAttr: uiSrc.includes('[data-xft-tk-login="1"]'),
        passwordShape: uiSrc.includes('[role="dialog"][aria-modal="true"]:has(form input[type="password"])'),
        usernameShape: uiSrc.includes('[role="dialog"][aria-modal="true"]:has(form input[name="username"])'),
        wallCss: cssSrc.includes('html[data-xft-tk-nowall="1"] [data-xft-tk-login="1"]:not([id^="xft-"])')
          && cssSrc.includes('html[data-xft-tk-nowall="1"] [data-xft-tk-hide="1"]:not([id^="xft-"])')
          && cssSrc.includes('html[data-xft-tk-nowall="1"] body{overflow:auto!important}'),
        hasFallback: uiSrc.includes('tkWallMatchesLoginForm') && uiSrc.includes("setAttribute('data-xft-tk-hide', '1')") && uiSrc.includes('re-verified on a live logged-out page'),
        fixtureNeutral: fxSrc.includes('data-xft-tk-login="1"') && fxSrc.includes('role="dialog" aria-modal="true"'),
        observer: /new MutationObserver/.test(uiSrc) && /disconnect\(\)/.test(uiSrc),
        liveNote: /re-verified on a live logged-out page/.test(uiSrc),
        noHosts: hosts.length === 0
      };
      const detail = Object.assign({}, shapes, { liveVerification: 'PENDING — shape notes in rt-tk-ui.js comments; run live probe and record in .claude.local.md before release', hosts });
      check('5 login-wall shapes are conservative/parameterized with neutral fixture attributes and no hostnames (live selector verification still pending)',
        Object.values(shapes).every(Boolean), detail);
      if (consoleIssues.length) check('console clean across login-wall scenarios', false, consoleIssues);
      else check('console clean across login-wall scenarios', true, '0 errors/warnings');
    }

    const fails = results.filter((r) => !r.ok).length;
    console.log(fails ? '\n' + fails + ' FAIL' : '\nALL PASS');
    process.exitCode = fails ? 1 : 0;
  } finally {
    try { if (cdp) cdp.close(); } catch (e) {}
    try { chrome.kill('SIGKILL'); } catch (e) {}
    await sleep(100);
    await fx.close().catch(() => {});
    await loginSrv.close().catch(() => {});
    rmSync(TMP, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error('PROBE ERROR:', e && e.stack || e); process.exit(1); });
