// Headless SOFT STUDIO design-system probe against the LOCAL fixture server (0.44.0).
//
//   node tests/soft-studio-headless.mjs
//
// Verifies the design system actually lands in the built bundle: embedded
// Figtree / JetBrains Mono faces, the --xft-* token set in :root, the
// light/dark token switch (media query + data-theme), reduced-motion
// collapse and the xft-anim-force escape hatch, host-CSS defence rules,
// host-page isolation, and the Soft Studio surface styling on every corner
// of the app (panel, grid, menus, jump buttons, settings drawer, links,
// AI composer, viewer + filmstrip, download dashboard).
// Requires Chrome (headless) + the BUILT bundle. Not part of npm test.
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { startFixtureServer } from './fixture-server.mjs';

const CHROME = process.env.CHROME || '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-softstudio-' + process.pid;
const PORT = 9438;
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
    pages: 2, perPage: 8,
    imgUrl: (n) => '/img/' + n + '.png',
    richPosts: (n) => (n === 1
      ? Array.from({ length: 6 }, (_, i) => `<a href="https://ext.example/p${i}" class="link link--external">page ${i}</a>`).join('')
      : null)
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

    // host-page isolation probes, planted BEFORE the bundle injects
    await ev(cdp, `(() => {
      window.__ssErrs = [];
      window.addEventListener('error', (e) => window.__ssErrs.push(String(e.message || e.error || e)));
      const d = document.createElement('div'); d.id = 'ss-host-probe'; d.style.cssText = 'width:40px;height:20px;background:rgb(1, 2, 3);color:rgb(4, 5, 6)'; document.body.appendChild(d);
      const cv = document.createElement('canvas'); cv.id = 'ss-host-canvas'; document.body.appendChild(cv);
      return true;
    })()`);
    const hostBefore = await ev(cdp, `(() => { const d = getComputedStyle(document.getElementById('ss-host-probe')); const c = document.getElementById('ss-host-canvas').getContext('2d'); c.fillStyle = '#ff0000'; c.fillRect(0, 0, 1, 1); return { bg: d.backgroundColor, color: d.color, px: [...c.getImageData(0, 0, 1, 1).data].join(',') }; })()`);

    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 1, delayMs: 20, rowCap: 500, mediaGroup: 'flat' })); true`);
    const inj = await cdp.send('Runtime.evaluate', { expression: STUB + '\n' + readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8') });
    if (inj.exceptionDetails) console.log('INJECT EXCEPTION:', JSON.stringify((inj.exceptionDetails.exception || {}).description || '').slice(0, 600));
    await sleep(2200);
    await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`);
    await sleep(1200);
    // wait for the grid
    for (let i = 0; i < 60; i++) {
      if (await ev(cdp, `!!document.querySelector('#xft-panel .xft-cell')`)) break;
      await sleep(200);
    }

    // ---------- A. embedded fonts ----------
    await ev(cdp, `document.fonts.ready.then(() => true)`);
    const fonts = await ev(cdp, `(() => { const faces = [...document.fonts].map((f) => ({ family: f.family.replace(/["']/g, ''), weight: f.weight, status: f.status })); return { faces, fig: document.fonts.check('600 14px "XFT Figtree"'), mono: document.fonts.check('500 12px "XFT JetBrains Mono"') }; })()`);
    const figFaces = fonts.faces.filter((f) => f.family === 'XFT Figtree');
    const monoFaces = fonts.faces.filter((f) => f.family === 'XFT JetBrains Mono');
    check('embedded Figtree + JetBrains Mono faces registered (2 each, none errored)',
      figFaces.length === 2 && monoFaces.length === 2 && fonts.faces.every((f) => f.status !== 'error') && fonts.fig && fonts.mono,
      JSON.stringify(fonts));
    const sheet = readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8');
    check('fonts are data-URI woff2 only, no font CDN', /data:font\/woff2;base64,/.test(sheet) && !/fonts\.(googleapis|gstatic)\.com/.test(sheet), 'woff2=' + /data:font\/woff2;base64,/.test(sheet));

    // ---------- B. token set + host isolation ----------
    const tok = await ev(cdp, `(() => {
      const names = new Set();
      const walk = (rules) => { for (const r of rules) { if (r.style) for (const p of r.style) if (p.startsWith('--xft-')) names.add(p); if (r.cssRules) walk(r.cssRules); } };
      for (const sh of document.styleSheets) { try { walk(sh.cssRules); } catch (e) {} }
      const root = getComputedStyle(document.documentElement);
      const get = (k) => root.getPropertyValue(k).trim();
      return { count: names.size, has: ['--xft-c-ground', '--xft-c-surface-1', '--xft-c-accent', '--xft-c-line', '--xft-font-ui', '--xft-font-mono', '--xft-r-md', '--xft-elev-2', '--xft-dur-base', '--xft-ease-out'].map((k) => [k, !!get(k)]), fontUi: get('--xft-font-ui'), fontMono: get('--xft-font-mono'), rMd: get('--xft-r-md'), elev2: get('--xft-elev-2'), ground: get('--xft-c-ground'), accent: get('--xft-c-accent') };
    })()`);
    check('Soft Studio token set in :root (>= 110 --xft-* tokens, key groups present)',
      tok.count >= 110 && tok.has.every((h) => h[1]) && /XFT Figtree/.test(tok.fontUi) && /XFT JetBrains Mono/.test(tok.fontMono),
      JSON.stringify({ count: tok.count, missing: tok.has.filter((h) => !h[1]).map((h) => h[0]) }));
    const hostAfter = await ev(cdp, `(() => { const d = getComputedStyle(document.getElementById('ss-host-probe')); const c = document.getElementById('ss-host-canvas').getContext('2d'); return { bg: d.backgroundColor, color: d.color }; })()`);
    check('host page untouched by injected tokens/stylesheet',
      hostAfter.bg === hostBefore.bg && hostAfter.color === hostBefore.color && hostBefore.bg === 'rgb(1, 2, 3)',
      JSON.stringify({ before: hostBefore, after: hostAfter }));

    // ---------- C. panel / grid / surfaces use the tokens ----------
    const panelCss = await ev(cdp, `(() => {
      const root = getComputedStyle(document.documentElement);
      const p = document.getElementById('xft-panel');
      const ps = getComputedStyle(p);
      const btn = p.querySelector('.xft-head .xft-btn');
      const bs = getComputedStyle(btn);
      const cell = p.querySelector('.xft-cell');
      const cs = cell ? getComputedStyle(cell) : null;
      const radiusToken = root.getPropertyValue('--xft-r-xl').trim();
      const probe = document.createElement('div'); probe.style.borderRadius = radiusToken; document.body.appendChild(probe);
      const radiusPx = getComputedStyle(probe).borderRadius; probe.remove();
      return {
        width: Math.round(p.getBoundingClientRect().width),
        radius: ps.borderTopLeftRadius, radiusRight: ps.borderTopRightRadius, radiusPx,
        shadow: ps.boxShadow,
        bg: ps.backgroundColor,
        surface1: root.getPropertyValue('--xft-c-surface-1').trim(),
        btnFont: bs.fontFamily, btnRadius: bs.borderRadius, btnShadow: bs.boxShadow,
        cells: p.querySelectorAll('.xft-cell').length,
        radiusToken, btnTransition: bs.transitionDuration
      };
    })()`);
    check('panel: 560px, token radius, tinted multi-layer shadow, token background',
      panelCss.width === 560 && panelCss.radius === panelCss.radiusPx && panelCss.radiusRight === '0px' && parseFloat(panelCss.radius) > 0 && panelCss.shadow !== 'none' && panelCss.shadow.split('px').length >= 2 && panelCss.bg !== 'rgba(0, 0, 0, 0)',
      JSON.stringify(panelCss));
    check('panel button: Figtree + token radius', /XFT Figtree/.test(panelCss.btnFont) && parseFloat(panelCss.btnRadius) > 0, JSON.stringify({ font: panelCss.btnFont, radius: panelCss.btnRadius }));
    const tabMono = await ev(cdp, `(() => { const el = document.querySelector('#xft-panel .xft-tabs .xft-count, #xft-panel .xft-head .xft-progress, #xft-panel .xft-num'); return el ? { cls: el.className, font: getComputedStyle(el).fontFamily } : null; })()`);
    check('numeric/count text uses embedded JetBrains Mono', !!tabMono && /XFT JetBrains Mono/.test(tabMono.font), JSON.stringify(tabMono));

    // ---------- D. jump buttons ----------
    await ev(cdp, `(() => { const b = document.querySelector('#xft-panel .xft-body'); b.scrollTop = 1200; return true; })()`);
    await sleep(500);
    const jumps = await ev(cdp, `(() => {
      const panel = document.getElementById('xft-panel').getBoundingClientRect();
      const btns = [...document.querySelectorAll('#xft-panel .xft-jumpbtn')];
      return { n: btns.length, size: btns.map((b) => Math.round(b.getBoundingClientRect().width) + 'x' + Math.round(b.getBoundingClientRect().height)), shadow: btns.map((b) => getComputedStyle(b).boxShadow !== 'none'), radius: btns.map((b) => parseFloat(getComputedStyle(b).borderRadius) > 0), right: btns.map((b) => Math.round(panel.right - b.getBoundingClientRect().right)), disp: btns.map((b) => getComputedStyle(b).display), cw: btns.map((b) => getComputedStyle(b).width + '/' + getComputedStyle(b).boxSizing + '/' + getComputedStyle(b).flex + '/' + getComputedStyle(b).maxWidth + '/' + getComputedStyle(b).minWidth + '/' + getComputedStyle(b).transform) };
    })()`);
    const jumpVis = jumps.size.map((sz, i) => jumps.disp[i] === 'none' ? null : sz).filter(Boolean);
    const jumpRightVis = jumps.right.filter((r, i) => jumps.disp[i] !== 'none');
    check('jump buttons: 2 floating 32px buttons with shadow + radius, 14px inset', jumps.n === 2 && jumpVis.length >= 1 && jumpVis.every((s) => s === '32x32') && jumps.cw.every((c) => c.startsWith('32px')) && jumps.shadow.every(Boolean) && jumps.radius.every(Boolean) && jumpRightVis.length >= 1 && jumpRightVis.every((r) => r === 14), JSON.stringify(jumps));
    await ev(cdp, `(() => { const b = document.querySelector('#xft-panel .xft-body'); b.scrollTop = 0; return true; })()`);
    await sleep(300);

    // ---------- E. host-defence rules live (simulated hostile forum CSS) ----------
    const hostile = await ev(cdp, `(() => {
      const st = document.createElement('style'); st.id = 'ss-hostile';
      st.textContent = 'button{font-family:"Courier New",monospace !important} svg{fill:rgb(9, 9, 9) !important;stroke:none !important} [hidden]{display:flex !important}';
      document.head.appendChild(st);
      const btn = document.querySelector('#xft-panel .xft-head .xft-btn');
      const svg = document.querySelector('#xft-panel .xft-head .xft-btn svg.xft-i');
      const ss = svg ? getComputedStyle(svg) : null;
      const set = document.querySelector('#xft-panel .xft-settings');
      const hiddenDisp = set ? getComputedStyle(set).display : 'missing';
      return { font: getComputedStyle(btn).fontFamily, fill: ss ? ss.fill : '', stroke: ss ? ss.stroke : '', w: ss ? ss.width : '', h: ss ? ss.height : '', hiddenDisp, settingsHidden: set ? set.hidden : null };
    })()`);
    await ev(cdp, `document.getElementById('ss-hostile').remove(); true`);
    check('hostile host CSS: panel font inherited, icon stroke/fill/size defended, [hidden] stays hidden',
      /XFT Figtree/.test(hostile.font) && hostile.fill === 'none' && hostile.stroke !== 'none' && hostile.settingsHidden === true && hostile.hiddenDisp === 'none',
      JSON.stringify(hostile));

    // ---------- F. theme switch: light / dark media / data-theme ----------
    const theme = await ev(cdp, `(() => {
      const root = getComputedStyle(document.documentElement);
      const bg = getComputedStyle(document.getElementById('xft-panel')).backgroundColor;
      return { ground: root.getPropertyValue('--xft-c-ground').trim(), text: root.getPropertyValue('--xft-c-text').trim(), bg };
    })()`);
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await sleep(150);
    const themeDark = await ev(cdp, `(() => { const root = getComputedStyle(document.documentElement); const p = getComputedStyle(document.getElementById('xft-panel')); return { ground: root.getPropertyValue('--xft-c-ground').trim(), text: root.getPropertyValue('--xft-c-text').trim(), bg: p.backgroundColor, colorScheme: p.colorScheme }; })()`);
    check('dark media query switches tokens + panel background', themeDark.ground === '28 10% 7%' && themeDark.ground !== theme.ground && themeDark.bg !== theme.bg && themeDark.colorScheme === 'dark', JSON.stringify({ light: theme, dark: themeDark }));
    // data-theme=light override wins while OS is dark
    await ev(cdp, `document.documentElement.setAttribute('data-theme', 'light'); true`);
    await sleep(100);
    const lightOverride = await ev(cdp, `(() => { const root = getComputedStyle(document.documentElement); return { ground: root.getPropertyValue('--xft-c-ground').trim(), bg: getComputedStyle(document.getElementById('xft-panel')).backgroundColor }; })()`);
    check('data-theme="light" overrides dark OS preference', lightOverride.ground === theme.ground && lightOverride.bg === theme.bg, JSON.stringify(lightOverride));
    await ev(cdp, `document.documentElement.setAttribute('data-theme', 'dark'); true`);
    await sleep(100);
    const darkOverride = await ev(cdp, `(() => { const root = getComputedStyle(document.documentElement); return { ground: root.getPropertyValue('--xft-c-ground').trim(), bg: getComputedStyle(document.getElementById('xft-panel')).backgroundColor }; })()`);
    await ev(cdp, `document.documentElement.removeAttribute('data-theme'); true`);
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    await sleep(150);
    const backLight = await ev(cdp, `(() => { const root = getComputedStyle(document.documentElement); return { ground: root.getPropertyValue('--xft-c-ground').trim(), bg: getComputedStyle(document.getElementById('xft-panel')).backgroundColor }; })()`);
    check('data-theme="dark" applies dark tokens; removing it restores light', darkOverride.ground === '28 10% 7%' && darkOverride.bg === themeDark.bg && backLight.ground === theme.ground && backLight.bg === theme.bg, JSON.stringify({ darkOverride, backLight }));

    // ---------- G. reduced motion + force-animations escape hatch ----------
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await sleep(120);
    const motion = await ev(cdp, `(() => {
      const root = getComputedStyle(document.documentElement);
      const btn = document.querySelector('#xft-panel .xft-btn');
      return { durBase: root.getPropertyValue('--xft-dur-base').trim(), durFast: root.getPropertyValue('--xft-dur-fast').trim(), iter: root.getPropertyValue('--xft-anim-iter').trim(), btnTrans: getComputedStyle(btn).transitionDuration };
    })()`);
    check('prefers-reduced-motion collapses motion tokens + button transition',
      motion.durBase === '0.001ms' && motion.durFast === '0.001ms' && motion.iter === '1' && motion.btnTrans.split(',').every((d) => parseFloat(d) <= 0.001),
      JSON.stringify(motion));
    await ev(cdp, `document.documentElement.classList.add('xft-anim-force'); true`);
    await sleep(120);
    const forced = await ev(cdp, `(() => { const root = getComputedStyle(document.documentElement); return { durBase: root.getPropertyValue('--xft-dur-base').trim(), durFast: root.getPropertyValue('--xft-dur-fast').trim() }; })()`);
    await ev(cdp, `document.documentElement.classList.remove('xft-anim-force'); true`);
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    await sleep(120);
    check('xft-anim-force restores motion tokens under reduced motion', forced.durBase !== '0.001ms' && forced.durFast !== '0.001ms', JSON.stringify(forced));

    // ---------- H. every corner: menus, settings drawer, links, AI, viewer, dashboard ----------
    const menuLook = await ev(cdp, `(() => { const m = document.querySelector('#xft-panel .xft-menu'); const b = m ? m.querySelector('.xft-menu-btn') : null; return m ? { cls: m.className, btnFont: getComputedStyle(b).fontFamily, btnRadius: parseFloat(getComputedStyle(b).borderRadius) } : null; })()`);
    check('media toolbar menu is a uiMenu button with styled radius', !!menuLook && /xft-menu/.test(menuLook.cls) && /XFT Figtree/.test(menuLook.btnFont) && menuLook.btnRadius > 0, JSON.stringify(menuLook));

    // settings drawer
    await ev(cdp, `document.querySelector('#xft-panel .xft-head button[title="Settings"]').click(); true`);
    await sleep(600);
    const setLook = await ev(cdp, `(() => {
      const s = document.querySelector('#xft-panel .xft-settings');
      if (!s) return null;
      const ss = getComputedStyle(s);
      const rows = s.querySelectorAll('.xft-set-row');
      const checks = s.querySelectorAll('input[type="checkbox"]');
      const adv = s.querySelector('.xft-set-adv');
      const sw = s.querySelector('.xft-switch, .xft-set-row input');
      return { hidden: s.hidden, disp: ss.display, radius: ss.borderRadius, shadow: ss.boxShadow, bg: ss.backgroundColor, rows: rows.length, checks: checks.length, adv: !!adv, font: rows[0] ? getComputedStyle(rows[0]).fontFamily : '' };
    })()`);
    check('settings drawer: visible token surface, rows + checkboxes + advanced details, Figtree',
      !!setLook && !setLook.hidden && setLook.disp !== 'none' && parseFloat(setLook.radius) > 0 && setLook.shadow !== 'none' && setLook.bg !== 'rgba(0, 0, 0, 0)' && setLook.rows >= 5 && setLook.checks >= 3 && setLook.adv && /XFT Figtree/.test(setLook.font),
      JSON.stringify(setLook));
    await ev(cdp, `document.querySelector('#xft-panel .xft-head button[title="Settings"]').click(); true`);
    await sleep(500);

    // links tab
    await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-tab')].find((b) => b.textContent.startsWith('Links')).click(); true`);
    await sleep(1200);
    const linkLook = await ev(cdp, `(() => { const row = document.querySelector('#xft-panel .xft-lrow'); if (!row) return { rows: 0 }; const a = row.querySelector('.xft-lcell-link a'); const copy = row.querySelector('.xft-lcopy'); return { rows: document.querySelectorAll('#xft-panel .xft-lrow').length, aFont: a ? getComputedStyle(a).fontFamily : '', copyCls: copy ? copy.className : '', copyShadow: copy ? getComputedStyle(copy).boxShadow : '', rowRadius: getComputedStyle(row).borderRadius }; })()`);
    check('links corner: uiLinkRow with mono URL + styled Copy button', linkLook.rows >= 1 && /XFT JetBrains Mono/.test(linkLook.aFont) && /xft-lcopy/.test(linkLook.copyCls) && !!linkLook.copyShadow, JSON.stringify(linkLook));

    // AI tab
    await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-tab')].find((b) => b.textContent.startsWith('AI')).click(); true`);
    await sleep(700);
    const aiLook = await ev(cdp, `(() => { const bar = document.querySelector('#xft-panel .xft-ai-bar'); const ta = bar ? bar.querySelector('.xft-ai-input') : null; const send = bar ? bar.querySelector('.xft-ai-send') : null; return bar ? { bar: bar.className, ta: !!ta, taRadius: ta ? getComputedStyle(ta).borderRadius : '', send: send ? send.className : '', sendSvg: !!(send && send.querySelector('svg.xft-i')), sendSize: send ? Math.round(send.getBoundingClientRect().width) + 'x' + Math.round(send.getBoundingClientRect().height) : '', font: ta ? getComputedStyle(ta).fontFamily : '' } : null; })()`);
    check('AI corner: composer bar + textarea + icon-only send button', !!aiLook && /xft-ai-bar/.test(aiLook.bar) && aiLook.ta && parseFloat(aiLook.taRadius) > 0 && /xft-ai-send/.test(aiLook.send) && aiLook.sendSvg && /XFT Figtree/.test(aiLook.font), JSON.stringify(aiLook));

    // media + viewer
    await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-tab')].find((b) => b.textContent.startsWith('Media')).click(); true`);
    await sleep(900);
    await ev(cdp, `(() => { const c = document.querySelector('#xft-panel .xft-cell'); if (c) c.click(); return true; })()`);
    await sleep(800);
    const viewLook = await ev(cdp, `(() => {
      const v = document.getElementById('xft-viewer');
      if (!v) return null;
      const bar = v.querySelector('.xft-viewer-bar');
      const act = v.querySelector('.xft-vthumb-active');
      const after = act ? getComputedStyle(act, '::after') : null;
      const stage = v.querySelector('.xft-vstage');
      const backdrop = getComputedStyle(v);
      return {
        disp: getComputedStyle(v).display,
        rect: ((b) => ({ left: b.left, top: b.top, right: b.right, bottom: b.bottom, w: b.width, h: b.height }))(v.getBoundingClientRect()),
        vw: innerWidth, vh: innerHeight,
        backdropBg: backdrop.backgroundColor,
        barBtns: bar ? bar.querySelectorAll('button').length : 0,
        barFont: bar && bar.querySelector('button') ? getComputedStyle(bar.querySelector('button')).fontFamily : '',
        stageH: stage ? Math.round(stage.getBoundingClientRect().height) : 0,
        thumbs: v.querySelectorAll('.xft-vthumb').length,
        actRing: after ? after.borderTopWidth + ' ' + after.borderTopStyle + ' ' + after.borderColor : '',
        actRect: after ? after.inset : ''
      };
    })()`);
    check('viewer corner: bar buttons Figtree, stage, filmstrip active thumb ring (2px solid)',
      !!viewLook && viewLook.disp !== 'none' && viewLook.backdropBg !== 'rgba(0, 0, 0, 0)' && viewLook.barBtns >= 4 && /XFT Figtree/.test(viewLook.barFont) && viewLook.stageH > 0 && viewLook.thumbs >= 1 && /^2px solid/.test(viewLook.actRing),
      JSON.stringify(viewLook));
    await ev(cdp, `(() => { const bs = [...document.querySelectorAll('#xft-viewer .xft-viewer-bar button')]; const x = bs[bs.length - 1]; if (x) x.click(); return true; })()`);
    await sleep(500);

    // download dashboard (last: starts jobs against the fixture)
    const dlBtnOk = await ev(cdp, `(() => { const b = document.querySelector('#xft-panel .xft-dlbtn'); if (!b) return false; b.click(); return true; })()`);
    let dash = null;
    for (let i = 0; i < 40; i++) {
      dash = await ev(cdp, `(() => { const bar = document.querySelector('#xft-panel .xft-dlbar'); if (!bar) return null; const cs = getComputedStyle(bar); const rows = document.querySelectorAll('#xft-panel .xft-dlrow'); const row = rows[0]; const nm = row ? row.querySelector('.xft-dlname, .xft-dlrowname, .xft-dlpct, .xft-dlrowpct') : null; return { disp: cs.display, h: Math.round(bar.getBoundingClientRect().height), rows: rows.length, font: nm ? getComputedStyle(nm).fontFamily : '', rowDisp: row ? getComputedStyle(row).display : '', barCls: bar.className }; })()`);
      if (dash && dash.disp !== 'none' && dash.rows >= 1) break;
      await sleep(200);
    }
    const stopped = await ev(cdp, `(() => { const b = [...document.querySelectorAll('#xft-panel .xft-dlbar button')].find((x) => /Stop/.test(x.textContent)); if (b) { b.click(); return true; } return false; })()`);
    await sleep(300);
    check('download dashboard: dlbar visible below subtabs with job rows (mono), Stop reachable',
      dlBtnOk && !!dash && dash.disp !== 'none' && dash.rows >= 1 && /XFT JetBrains Mono/.test(dash.font),
      JSON.stringify({ dlBtnOk, dash, stopped }));

    // no script errors across the whole run
    const errs = await ev(cdp, `window.__ssErrs || []`);
    check('no uncaught errors during probe', Array.isArray(errs) && errs.length === 0, JSON.stringify(errs));

    const fails = results.filter((r) => !r.ok).length;
    console.log(fails ? '\n' + fails + ' FAIL' : '\nALL PASS');
    process.exitCode = fails ? 1 : 0;
  } finally {
    try { chrome.kill('SIGKILL'); } catch (e) {}
    rmSync(TMP, { recursive: true, force: true });
    await fx.close();
  }
}

main().catch((e) => { console.error('PROBE ERROR:', e); process.exit(1); });
