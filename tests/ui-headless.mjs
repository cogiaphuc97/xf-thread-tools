// Headless UI probe for the 0.31 polish pass against the LOCAL fixture server.
//
//   node tests/ui-headless.mjs
//
// One PASS/FAIL line per acceptance criterion (id first), exits non-zero on
// any FAIL. Two phases, each on its own Chrome + fresh profile:
//   main  — selection (US-001), header / sort / counts (US-003), then the
//           later stories as they land
//   stop  — header state across a mid-fetch Stop (needs a slow, long fetch)
// Requires Chrome (headless) + the BUILT bundle. Not part of npm test.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { startFixtureServer } from './fixture-server.mjs';

const CHROME = '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-ui-' + process.pid;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL')  + '  ' + name + (detail ? '  [' + detail + ']' : ''));
}
// one criterion = one line, even when its probe throws
async function ac(id, name, fn) {
  try {
    const d = await fn();
    const ok = d === undefined || d === true;
    check(id + ': ' + name, ok, ok ? '' : JSON.stringify(d).slice(0, 200));
    if (!ok) console.log('  (full) ' + JSON.stringify(d).slice(0, 1600));
  } catch (e) {
    check(id + ': ' + name, false, 'threw ' + String(e && e.message || e).slice(0, 200));
    console.log('  (full) ' + String(e && e.stack || e).slice(0, 1500));
  }
}

// ---- GM stub (same surface as the other probes; one copy per probe on purpose)
const STUB = `
window.GM_getValue = function (k, d) {
  const v = localStorage.getItem('xft_' + k);
  return v === null ? d : JSON.parse(v);
};
window.GM_setValue = function (k, v) { localStorage.setItem('xft_' + k, JSON.stringify(v)); };
window.GM_deleteValue = function (k) { localStorage.removeItem('xft_' + k); };
window.GM_setClipboard = function (txt) { (window.__uiCopied = window.__uiCopied || []).push(String(txt)); };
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
        // 0.38.0: a text stream (the AI chat) is handed over like Tampermonkey's
        // responseType 'stream': the reader on onloadstart sees each chunk as it
        // arrives, and onload still receives the whole text
        const [live, copy] = r.body.tee();
        if (o.onloadstart) o.onloadstart({ status: r.status, response: live });
        res.responseText = await new Response(copy).text();
      } else if (o.responseType === 'blob' && o.onprogress && r.body) {
        // 0.36.0: stream progress events (the download speed / ETA readout is
        // fed by onprogress; a plain r.blob() never fires one, so the dashboard
        // always read 0 B/s under the stub)
        const reader = r.body.getReader(); const chunks = []; let got = 0;
        const total = parseInt(r.headers.get('content-length') || '0', 10) | 0;
        for (;;) { const step = await reader.read(); if (step.done) break; chunks.push(step.value); got += step.value.length; o.onprogress({ loaded: got, total: total || got, lengthComputable: !!total }); }
        res.response = new Blob(chunks);
      } else if (o.responseType === 'blob') res.response = await r.blob();
      else res.responseText = await r.text();
      if (o.onload) o.onload(res);
    })
    .catch(() => { clearTimeout(t); if (o.onerror) o.onerror(); });
  return { abort: () => { try { ctl.abort(); } catch (e) {} } };
};
`;

// in-page helpers installed after inject (kept out of the bundle)
const PAGE_HELPERS = `
window.__ui = {
  disp: (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).display : null; },
  headBtn: (label) => [...document.querySelectorAll('#xft-panel .xft-head button')].find((b) => b.textContent.trim().startsWith(label)) || null,
  tab: (name) => [...document.querySelectorAll('#xft-panel .xft-tab')].find((b) => b.textContent.trim().toLowerCase().startsWith(name.toLowerCase())) || null,
  subtab: (name) => [...document.querySelectorAll('#xft-panel .xft-subtab')].find((b) => b.textContent.trim().toLowerCase().startsWith(name)) || null,
  cells: () => [...document.querySelectorAll('#xft-panel .xft-cell[data-xft-url]')],
  mediaCells: () => [...document.querySelectorAll('#xft-panel .xft-cell[data-xft-url]:not(.xft-album)')],
  selUrls: () => [...document.querySelectorAll('#xft-panel .xft-cell.xft-sel')].map((c) => c.dataset.xftUrl),
  click: (el, mods) => el.dispatchEvent(new MouseEvent('click', Object.assign({ bubbles: true, cancelable: true }, mods || {}))),
  // every [hidden] element inside the panel must compute to display:none
  hiddenLeaks: () => [...document.querySelectorAll('#xft-panel [hidden], #xft-panel [class*="xft-"][hidden]')]
    .filter((el) => getComputedStyle(el).display !== 'none').map((el) => el.className || el.id),
  // zip entry names from a saved blob (central directory walk — no base64 export)
  zipNames: (ab) => {
    const u = new Uint8Array(ab); const dv = new DataView(ab);
    let eocd = -1;
    for (let i = u.length - 22; i >= Math.max(0, u.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('no EOCD');
    const count = dv.getUint16(eocd + 10, true);
    let off = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder(); const names = [];
    for (let i2 = 0; i2 < count; i2++) {
      if (dv.getUint32(off, true) !== 0x02014b50) throw new Error('bad CD sig at ' + off);
      const nlen = dv.getUint16(off + 28, true), elen = dv.getUint16(off + 30, true), clen = dv.getUint16(off + 32, true);
      names.push(dec.decode(u.subarray(off + 46, off + 46 + nlen)));
      off += 46 + nlen + elen + clen;
    }
    return names;
  }
};
window.__uiJSErrors = [];
window.addEventListener('error', (e) => { if (e && e.error) window.__uiJSErrors.push(String((e.error && e.error.message) || e.message)); }, true);
// capture anchor-click saves: snapshot the blob bytes AT CLICK TIME (the
// engine revokes objectURLs 60s later)
window.__uiSaves = [];
HTMLAnchorElement.prototype.click = function () {
  if (!this.download) return;
  const nm = this.download;
  fetch(this.href).then((r) => r.arrayBuffer()).then((ab) => { window.__uiSaves.push({ name: nm, entries: window.__ui.zipNames(ab) }); }).catch(() => {});
};
true;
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
        },
        close() { ws.close(); }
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

async function launch(port, profileDir) {
  rmSync(profileDir, { recursive: true, force: true });
  mkdirSync(profileDir, { recursive: true });
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-features=Translate', '--window-size=1400,900',
    `--user-data-dir=${profileDir}`, `--remote-debugging-port=${port}`,
    'about:blank'
  ], { stdio: 'ignore' });
  let wsUrl = null;
  for (let i = 0; i < 80 && !wsUrl; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page' && t.url === 'about:blank') || list.find((t) => t.type === 'page');
      if (page) wsUrl = page.webSocketDebuggerUrl;
    } catch (e) { /* endpoint not up yet */ }
    if (!wsUrl) await sleep(250);
  }
  if (!wsUrl) { chrome.kill('SIGKILL'); throw new Error('chrome devtools endpoint never came up'); }
  const cdp = await connect(wsUrl);
  return { cdp, kill: () => { try { cdp.close(); } catch (e) {} try { chrome.kill('SIGKILL'); } catch (e) {} } };
}

// nav -> settings -> stub + bundle. Probe order rule: settings BEFORE the
// inject; the bundle reads them at boot. `opts.early` opens the panel in the
// same eval as the inject (the first render, before any page lands);
// `opts.dlSameEval` also clicks Download there (jobs lock before async grid
// errors can retire dead files — the 0.26 probe rule); `opts.afterInject`
// is page JS evaluated right after the inject, before the panel exists (a
// body-level recorder, installed before the first paint)
async function boot(cdp, fx, settings, opts) {
  const o = opts || {};
  await cdp.send('Page.enable');
  await cdp.send('Page.navigate', { url: fx.url });
  await sleep(1500);
  await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify(${JSON.stringify(settings)})); true`);
  // AC-9 (0.35.0): count the bundle's document CLICK listeners through a
  // wrapped addEventListener, installed before the inject
  await ev(cdp, `(() => { window.__docClickListeners = 0; const orig = Document.prototype.addEventListener; Document.prototype.addEventListener = function (t, ...r) { if (t === 'click' && this === document) window.__docClickListeners++; return orig.call(this, t, ...r); }; return true; })()`);
  const inj = await cdp.send('Runtime.evaluate', { expression: STUB + '\n' + readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8') });
  if (inj.exceptionDetails) throw new Error('inject: ' + JSON.stringify((inj.exceptionDetails.exception || {}).description || '').slice(0, 600));
  await ev(cdp, PAGE_HELPERS);
  if (o.afterInject) await ev(cdp, o.afterInject);
  // the panel builds once the boot's cache read resolves (a tick or two
  // after the inject): open it the moment the edge button exists, before any
  // fixture page has landed; with dlSameEval, click Download as soon as it
  // is enabled — still inside the broken-cell retire debounce (~300ms)
  if (o.early) {
    const has = (sel) => ev(cdp, `!!document.querySelector('${sel}')`);
    for (let i = 0; i < 200 && !(await has('#xft-edge-btn')); i++) await sleep(10);
    await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`);
    if (o.dlSameEval) {
      const ready = () => ev(cdp, `(() => { const b = document.querySelector('#xft-panel .xft-dlbtn'); return !!b && !b.disabled; })()`);
      for (let i = 0; i < 100 && !(await ready()); i++) await sleep(10);
      await ev(cdp, `document.querySelector('#xft-panel .xft-dlbtn').click(); true`);
    }
    await sleep(100);
    return;
  }
  await sleep(2500);
  await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`);
  await sleep(800);
}

// wait until the thread fetch finished: count stable and no spinner
async function waitFetched(cdp, minItems = 1, maxTicks = 150) {
  let items = -1, stable = 0;
  for (let i = 0; i < maxTicks; i++) {
    const s = await ev(cdp, `(() => { const m = ((document.querySelector('#xft-panel .xft-count')||{textContent:''}).textContent.match(/(\\d+)/)||[0,'0'])[1]; return { n: parseInt(m, 10), busy: !!document.querySelector('#xft-panel .xft-spinner') }; })()`);
    if (s.n === items && !s.busy && s.n >= minItems) stable++; else stable = 0;
    items = s.n;
    if (stable >= 3) break;
    await sleep(400);
  }
  return items;
}
const selCount = (cdp) => ev(cdp, `document.querySelectorAll('#xft-panel .xft-cell.xft-sel').length`);
const dlLabel = (cdp) => ev(cdp, `(document.querySelector('#xft-panel .xft-dlbtn')||{textContent:''}).textContent.trim()`);
const scrollBody = async (cdp, pos, settle = 700) => { await ev(cdp, `(() => { const b = document.querySelector('#xft-panel .xft-body'); b.scrollTop = ${pos === 'end' ? 'b.scrollHeight' : pos}; return true; })()`); await sleep(settle); };

async function phaseMain() {
  const PAGES = 14, PER = 50; // 700 posts -> ~176 rows: past VPOOL_MAX (120)
  const fx = await startFixtureServer({
    pages: PAGES, perPage: PER,
    imgUrl: (n, p, ao) => n === 1 ? [ao + '/a/ab12', '/img/' + n + '.png']
      : n === 2 ? ['/v/clip1.mp4']
      : n % 7 === 0 ? ['/anim.gif']
      : ['/img/' + n + '.png'],
    richPosts: (n) => (n === 3 ? Array.from({ length: 100 }, (_, i) => `<a href="https://ext.example/p${i}" class="link link--external">page ${i}</a>`).join('') : null)
  });
  const b = await launch(9417, TMP + '/p1');
  const { cdp } = b;
  try {
    await boot(cdp, fx, { autoFetch: 1, delayMs: 60, rowCap: 500, mediaGroup: 'flat' });
    const items = await waitFetched(cdp, 600);

    // ---------- US-001 (0.34): the component contract ----------
    // every primitive: created with its full prop set, then patched with a
    // different value for EVERY prop. Child nodes created at creation must
    // still be attached afterwards (nothing rebuilt) and the new values
    // must be live in the DOM.
    await ac('AC-0b', 'component contract: create with props, patch every prop — same child nodes, new values live', async () => {
      const r = await ev(cdp, `(() => {
        const U = window.__XFT_UI_FOR_TESTS;
        if (!U) return { missing: true };
        const host = document.createElement('div'); host.id = 'xft-ctest'; document.body.appendChild(host);
        const same = (a, b) => a.length === b.length && a.every((n, i) => n === b[i]);
        const kids = (el) => [...el.childNodes];
        const out = {};
        // uiButton
        let clicks = [];
        const b = U.uiButton({ label: 'B0', icon: 'zap', onClick: () => clicks.push(1) }); host.appendChild(b);
        const k0 = kids(b), lead = b.firstChild, span = b.lastChild, tn = span.firstChild;
        b.click();
        b.ui({ label: 'B1', icon: 'refresh-cw', trailingIcon: 'chevron-down', iconOnly: true, variant: 'primary', size: 'lg', title: 'T1', disabled: true, hidden: true, active: true, float: 'top-start', floatOffset: 40, className: 'xft-btn xft-ctest', onClick: () => clicks.push(2) });
        const cs = getComputedStyle(b);
        out.button = {
          kidsSame: kids(b).slice(0, 2).every((n, i) => n === k0[i]) && b.firstChild === lead && b.lastChild.previousSibling === span && span.firstChild === tn,
          trailing: b.lastChild.tagName === 'svg' && b.lastChild !== lead, trail: b.lastChild,
          leadRepathed: lead.innerHTML === U.uiIcon('refresh-cw').innerHTML,
          text: tn.nodeValue, textContent: b.textContent, sr: span.className,
          cls: b.className, title: b.title, disabled: b.disabled, hidden: b.hidden, disp: cs.display,
          float: b.getAttribute('data-xft-float'), off: b.style.getPropertyValue('--xft-float-off'),
          clicks: clicks.slice()
        };
        const trail = out.button.trail;
        b.ui({ disabled: false, hidden: false }); b.click();
        b.ui({ float: 'bottom-end', floatOffset: 10, iconOnly: false, title: null, size: 'sm', active: false });
        out.button2 = { float: b.getAttribute('data-xft-float'), off: b.style.getPropertyValue('--xft-float-off'), sr: span.className, title: b.getAttribute('title'), disp: getComputedStyle(b).display, size: /(^| )xft-size-sm( |$)/.test(b.className), active: /xft-tab-active/.test(b.className), kidsSame: b.firstChild === lead && b.lastChild === trail && b.lastChild.previousSibling === span, clicks: clicks.slice() };
        b.ui({ float: null });
        out.button3 = { float: b.getAttribute('data-xft-float'), off: b.style.getPropertyValue('--xft-float-off'), cls: b.className };
        out.read = b.ui().label;
        // uiText
        const t = U.uiText({ value: 'v0', icon: 'zap', tone: 'muted', size: 'sm', weight: 'bold', numeric: true, truncate: true, align: 'right', title: 'tt', grow: true }); host.appendChild(t);
        const tLead = t.firstChild, tTn = t.lastChild;
        t.ui({ value: 'v1', icon: 'check', tone: 'destructive', size: 'xl', weight: 'normal', numeric: false, truncate: false, align: 'left', title: 'tt2', grow: false });
        out.text = { kidsSame: t.firstChild === tLead && t.lastChild === tTn, text: tTn.nodeValue, textContent: t.textContent, lead: tLead.tagName === 'svg' && tLead.innerHTML === U.uiIcon('check').innerHTML, cls: t.className, title: t.title };
        t.ui({ icon: null });
        out.text2 = { kids: t.childNodes.length, text: t.textContent };
        // uiBadge
        const g = U.uiBadge({ label: '3', icon: 'play', tone: 'primary', size: 'md', title: 'g', corner: 'end' }); host.appendChild(g);
        const gTn = g.lastChild, gLead = g.firstChild;
        g.ui({ label: '4', icon: 'check', tone: 'inverse', size: 'lg', title: 'g2', corner: 'center' });
        out.badge = { kidsSame: g.firstChild === gLead && g.lastChild === gTn, text: gTn.nodeValue, textContent: g.textContent, lead: gLead.innerHTML === U.uiIcon('check').innerHTML, cls: g.className, title: g.title };
        // uiSpinner
        const sp = U.uiSpinner({ label: 'Loading', hidden: true }); host.appendChild(sp);
        sp.ui({ label: 'Busier', hidden: false });
        out.spinner = { cls: sp.className, title: sp.title, hidden: sp.hidden, disp: getComputedStyle(sp).display };
        // uiIcon
        const ic = U.uiIcon('zap'); host.appendChild(ic);
        ic.ui({ name: 'x', size: 20 });
        out.icon = { node: ic.tagName === 'svg' && ic.classList.contains('xft-i'), inner: ic.innerHTML === U.uiIcon('x').innerHTML, w: ic.style.width, h: ic.style.height };
        ic.ui({ size: null });
        out.icon2 = { w: ic.style.width };
        // uiLayout
        const l = U.uiLayout({ direction: 'row', align: 'center', gap: 8, grow: true, scroll: true, className: 'xft-ctest-l', children: ['a', U.uiEl({ tag: 'b', children: 'c' }), null, [U.uiEl({ tag: 'i' }), 'd']] }); host.appendChild(l);
        const lKids = kids(l);
        l.ui({ direction: 'column', align: 'end', gap: 12, grow: false, scroll: false, className: 'xft-ctest-m' });
        out.layout = { kidsSame: same(kids(l), lKids), n: lKids.length, texts: [...lKids].map((n) => n.nodeType === 3 ? n.nodeValue : n.tagName).join('|'), cls: l.className, gap: l.style.gap, dir: getComputedStyle(l).flexDirection };
        // uiEl
        const e = U.uiEl({ tag: 'section', className: 'xft-ctest-e', attrs: { id: 'xft-ctest-id', 'data-a': '1' }, children: ['x'] });
        e.ui({ className: 'xft-ctest-f', attrs: { 'data-a': null, 'data-b': '2' }, children: ['y', U.uiEl({ tag: 'em' })] });
        out.el = { tag: e.tagName, cls: e.className, id: e.id, a: e.getAttribute('data-a'), b: e.getAttribute('data-b'), n: e.childNodes.length };
        host.remove();
        return out;
      })()`);
      const b1 = r.button || {}, b2 = r.button2 || {}, b3 = r.button3 || {}, t1 = r.text || {}, t2 = r.text2 || {}, g1 = r.badge || {}, sp = r.spinner || {}, i1 = r.icon || {}, l1 = r.layout || {}, e1 = r.el || {};
      const bad = [];
      if (!r.button) return r;
      if (!b1.kidsSame || !b1.trailing || !b1.leadRepathed) bad.push('button kids');
      if (b1.text !== 'B1' || b1.textContent !== 'B1' || b1.sr !== 'xft-sr') bad.push('button label');
      if (!/xft-v-primary|xft-size-lg|xft-btn-icon|xft-tab-active|xft-float|xft-ctest/.test(b1.cls) || b1.title !== 'T1' || !b1.disabled || !b1.hidden || b1.disp !== 'none') bad.push('button props ' + b1.cls);
      if (b1.float !== 'top-start' || b1.off !== '40px' || JSON.stringify(b1.clicks) !== '[1]') bad.push('button float/onClick');
      if (b2.float !== 'bottom-end' || b2.off !== '10px' || b2.sr !== '' || b2.title !== null || b2.disp === 'none' || !b2.size || b2.active || b2.kidsSame !== true || JSON.stringify(b2.clicks) !== '[1,2]') bad.push('button patch 2 ' + JSON.stringify(b2));
      if (b3.float !== null || b3.off !== '' || /xft-float/.test(b3.cls)) bad.push('button float removed');
      if (r.read !== 'B1') bad.push('ui() read');
      if (!t1.kidsSame || t1.text !== 'v1' || t1.textContent !== 'v1' || !t1.lead || !/xft-tone-destructive|xft-size-xl|xft-w-normal|xft-align-left/.test(t1.cls) || /xft-num|xft-truncate|xft-grow/.test(t1.cls) || t1.title !== 'tt2') bad.push('uiText ' + t1.cls);
      if (t2.kids !== 1 || t2.text !== 'v1') bad.push('uiText icon removed');
      if (!g1.kidsSame || g1.text !== '4' || g1.textContent !== '4' || !g1.lead || !/xft-tone-inverse|xft-size-lg|xft-corner-center/.test(g1.cls) || /xft-corner-end/.test(g1.cls) || g1.title !== 'g2') bad.push('uiBadge ' + g1.cls);
      if (sp.cls !== 'xft-spinner' || sp.title !== 'Busier' || sp.hidden || sp.disp === 'none') bad.push('uiSpinner ' + JSON.stringify(sp));
      if (!i1.node || !i1.inner || i1.w !== '20px' || i1.h !== '20px' || r.icon2.w !== '') bad.push('uiIcon ' + JSON.stringify(i1) + JSON.stringify(r.icon2));
      if (!l1.kidsSame || l1.n !== 4 || l1.texts !== 'a|B|I|d' || !/xft-layout|xft-col|xft-align-end|xft-ctest-m/.test(l1.cls) || /xft-grow|xft-scroll|xft-ctest-l( |$)/.test(l1.cls) || l1.gap !== '12px' || l1.dir !== 'column') bad.push('uiLayout ' + JSON.stringify(l1));
      if (e1.tag !== 'SECTION' || e1.cls !== 'xft-ctest-f' || e1.id !== 'xft-ctest-id' || e1.a !== null || e1.b !== '2' || e1.n !== 2) bad.push('uiEl ' + JSON.stringify(e1));
      return bad.length ? bad : true;
    });

    // ---------- US-002 (0.35.0): the form + navigation components ----------
    // same contract as AC-0b: created with every prop, patched with a new
    // value for EVERY prop; child nodes created at creation stay attached
    await ac('AC-0d', 'component contract (forms + navigation): create with props, patch every prop — same child nodes, new values live', async () => {
      const r = await ev(cdp, `(() => {
        const U = window.__XFT_UI_FOR_TESTS;
        const host = document.createElement('div'); host.id = 'xft-ctest2'; document.body.appendChild(host);
        const kids = (el) => [...el.childNodes];
        const out = {};
        // uiTextInput
        let evs = [];
        const ti = U.uiTextInput({ value: 'a', placeholder: 'p', type: 'search', size: 'sm', grow: true, title: 't', onInput: () => evs.push('in'), onChange: () => evs.push('ch') }); host.appendChild(ti);
        ti.ui({ value: 'b', placeholder: 'q', type: 'text', size: 'lg', grow: false, title: 't2', onInput: () => evs.push('IN'), onChange: () => evs.push('CH') });
        ti.dispatchEvent(new Event('input')); ti.dispatchEvent(new Event('change'));
        out.input = { value: ti.value, ph: ti.getAttribute('placeholder'), type: ti.type, cls: ti.className, title: ti.title, evs: evs.slice(), n: ti.childNodes.length };
        // uiTextArea
        evs = [];
        const ta = U.uiTextArea({ value: 'x', placeholder: 'pp', rows: 2, grow: true, onInput: () => evs.push('in'), onKeydown: () => evs.push('key') }); host.appendChild(ta);
        ta.ui({ value: 'y', placeholder: 'qq', rows: 3, grow: false, onInput: () => evs.push('IN'), onKeydown: () => evs.push('KEY') });
        ta.dispatchEvent(new Event('input')); ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        out.textarea = { value: ta.value, ph: ta.getAttribute('placeholder'), rows: ta.getAttribute('rows'), cls: ta.className, evs: evs.slice() };
        // uiCheckbox
        evs = [];
        const cb = U.uiCheckbox({ checked: true, label: 'l', title: 't', tabIndex: -1, value: 'v', onChange: () => evs.push(1), className: 'xft-ctest-cb' }); host.appendChild(cb);
        cb.ui({ checked: false, label: 'l2', title: 't2', tabIndex: 0, value: 'w', onChange: () => evs.push(2), className: 'xft-ctest-cb2' });
        cb.dispatchEvent(new Event('change'));
        const cb2 = U.uiCheckbox({ checked: false, label: 'only-label' });
        out.checkbox = { checked: cb.checked, title: cb.title, ti: cb.getAttribute('tabindex'), value: cb.value, cls: cb.className, evs: evs.slice(), root: cb.tagName, title2: cb2.title };
        // uiField
        const lab0 = U.uiTextInput({ value: '1' });
        const f = U.uiField({ label: 'L', control: lab0, hint: 'h' }); host.appendChild(f);
        const span0 = f.firstChild, ctrl0 = f.children[1], hint0 = f.lastChild;
        f.ui({ label: 'L2', control: [lab0, U.uiButton({ label: 'B' })], hint: 'h2' });
        out.field = { tag: f.tagName, cls: f.className, spanSame: f.firstChild === span0, text: span0.textContent, ctrlSame: f.children[1] === ctrl0, order: [...f.children].map((c) => c.tagName).join('|'), hintSame: f.lastChild === hint0, hint: f.lastChild.textContent };
        // uiCollapsible
        const c1 = U.uiText({ value: 'one' }), c2 = U.uiText({ value: 'two' });
        const co = U.uiCollapsible({ label: 'A', open: false, children: [c1] }); host.appendChild(co);
        const sum = co.firstChild, body = co.lastChild;
        co.ui({ label: 'B', open: true, children: [c1, c2] });
        out.collapsible = { tag: co.tagName, cls: co.className, sumSame: co.firstChild === sum, bodySame: co.lastChild === body, label: sum.textContent, open: co.open, n: body.childNodes.length };
        // uiTabs
        evs = [];
        const trail = U.uiText({ value: 'T' });
        const tb = U.uiTabs({ items: [{ value: 'a', label: 'A', count: 1 }, { value: 'b', label: 'B' }], value: 'a', size: 'sm', hidden: true, onChange: (v) => evs.push(v), className: 'xft-subtabs', itemClassName: 'xft-btn xft-subtab', variant: 'subtab', children: [trail] }); host.appendChild(tb);
        const tA = tb.children[0], tB = tb.children[1];
        tb.ui({ items: [{ value: 'a', label: 'A', count: 30 }, { value: 'b', label: 'B', count: 4 }, { value: 'c', label: 'C' }], value: 'b', size: 'lg', hidden: false, onChange: (v) => evs.push('' + v + '!'), className: 'xft-tabs', itemClassName: 'xft-btn xft-tab', variant: 'tab', children: [trail] });
        tA.click(); tB.click();
        out.tabs = { same: tb.children[0] === tA && tb.children[1] === tB, n: tb.children.length, labels: [...tb.children].map((b) => b.textContent).join('|'), active: [...tb.children].map((b) => b.classList.contains('xft-tab-active')).join('|'), cls: tb.className, hidden: tb.hidden, disp: getComputedStyle(tb).display, tabCls: tA.className, size: getComputedStyle(tA).height, trailLast: tb.lastChild === trail, evs: evs.slice(), ui: typeof tA.ui === 'function' };
        // uiMenu (select mode)
        evs = [];
        const mn = U.uiMenu({ mode: 'select', label: 'x', prefix: 'P: ', value: 'a', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], items: [], emptyText: 'e', active: false, hidden: true, title: 'T', className: 'xft-ctest-menu', grow: true, minWidth: 80, onChange: (v) => evs.push('sel:' + v), onSelect: (v) => evs.push('act:' + v) }); host.appendChild(mn);
        const mbtn = mn.querySelector('button');
        mn.ui({ value: 'b', options: [{ value: 'a', label: 'A2' }, { value: 'b', label: 'B2' }, { value: 'c', label: 'C2' }], active: true, hidden: false, title: 'T2', grow: false, minWidth: null, onChange: (v) => evs.push('SEL:' + v) });
        const h0 = getComputedStyle(mbtn).height;
        const text0 = mbtn.textContent; // 'P: b' after the patch, before the pick
        mbtn.click();
        const pop = mn.querySelector('.xft-fpop');
        const items = pop ? [...pop.querySelectorAll('.xft-menu-item')] : [];
        const marked = items.filter((b) => b.querySelector('svg.xft-i')).map((b) => b.textContent);
        items[2].click();
        out.menu = { text: text0, cls: mbtn.className, wrap: mn.className, title: mbtn.title, hidden: mn.hidden, disp: getComputedStyle(mn).display, pop: !!pop, items: items.map((b) => b.textContent).join('|'), marked: marked.join('|'), popGone: !mn.querySelector('.xft-fpop'), text2: mbtn.textContent, evs: evs.slice(), h: h0, mw: mn.style.minWidth, btnSame: mn.querySelector('button') === mbtn };
        // uiMenu (filter mode): checkbox list, All / None head, active look, emptyText
        evs = [];
        let vals = [{ value: 'u', label: 'u' }, { value: 'v', label: 'v' }, { value: '', label: '(no name)' }];
        const fm = U.uiMenu({ mode: 'filter', label: 'User', items: () => vals, emptyText: 'No values yet.', onChange: (s) => evs.push(s ? [...s].join('+') : 'null') }); host.appendChild(fm);
        fm.querySelector('button').click();
        let fpop = fm.querySelector('.xft-fpop');
        const headLabels = [...fpop.querySelectorAll('.xft-fpop-head button')].map((b) => b.textContent).join('|');
        const boxes0 = [...fpop.querySelectorAll('input[type=checkbox]')];
        const rowLabels = [...fpop.querySelectorAll('label')].map((l) => l.textContent).join('|');
        boxes0[0].checked = false; boxes0[0].dispatchEvent(new Event('change'));
        const activeLook = fm.querySelector('button').classList.contains('xft-tab-active');
        const rowTitle = fpop.querySelector('label span').getAttribute('title');
        fpop.querySelectorAll('.xft-fpop-head button')[0].click(); // All
        const afterAll = { active: fm.querySelector('button').classList.contains('xft-tab-active'), checked: [...fm.querySelectorAll('input[type=checkbox]')].every((b) => b.checked) };
        fm.querySelectorAll('.xft-fpop-head button')[1].click(); // None
        const afterNone = { active: fm.querySelector('button').classList.contains('xft-tab-active'), checked: [...fm.querySelectorAll('input[type=checkbox]')].some((b) => b.checked) };
        out.filter = { headLabels, n: boxes0.length, rowLabels, activeLook, rowTitle, afterAll, afterNone, evs: evs.slice(), stillOpen: !!fm.querySelector('.xft-fpop') };
        const fe = U.uiMenu({ mode: 'filter', label: 'Domain', items: [], emptyText: 'No values yet.' }); host.appendChild(fe);
        fe.querySelector('button').click();
        out.filterEmpty = (fe.querySelector('.xft-empty') || {}).textContent;
        // uiMenu (action mode)
        evs = [];
        const am = U.uiMenu({ mode: 'action', label: 'Select', items: [{ value: 'all', label: 'All' }, { value: 'none', label: 'None' }], onSelect: (v) => evs.push(v), hidden: true }); host.appendChild(am);
        am.ui({ hidden: false });
        am.querySelector('button').click();
        const ahead = [...am.querySelectorAll('.xft-fpop-head button')];
        ahead[1].click();
        out.action = { disp: getComputedStyle(am).display, labels: ahead.map((b) => b.textContent).join('|'), evs: evs.slice(), closed: !am.querySelector('.xft-fpop') };
        // uiEdgeTab
        evs = [];
        const ed = U.uiEdgeTab({ icon: 'images', label: 'Media', title: 'T', hidden: true, onClick: () => evs.push(1), attrs: { id: 'xft-ctest-edge' } }); host.appendChild(ed);
        const eSpan = ed.lastChild;
        ed.ui({ icon: 'x', label: 'L2', title: 'T2', hidden: false, onClick: () => evs.push(2) });
        ed.click();
        out.edge = { id: ed.id, text: ed.textContent, sr: eSpan.className, spanSame: ed.lastChild === eSpan, icon: ed.firstChild.innerHTML === U.uiIcon('x').innerHTML, title: ed.title, hiddenCls: ed.classList.contains('xft-edge-hidden'), btn: ed.classList.contains('xft-btn'), evs: evs.slice(), tag: ed.tagName };
        ed.ui({ hidden: true });
        out.edge.hiddenAgain = ed.classList.contains('xft-edge-hidden');
        host.remove();
        return out;
      })()`);
      const bad = [];
      const I = r.input || {}, TA = r.textarea || {}, C = r.checkbox || {}, F = r.field || {}, CO = r.collapsible || {}, T = r.tabs || {}, M = r.menu || {}, FI = r.filter || {}, A = r.action || {}, E = r.edge || {};
      if (!r.input) return r;
      if (I.value !== 'b' || I.ph !== 'q' || I.type !== 'text' || !/xft-input|xft-size-lg/.test(I.cls) || /xft-grow/.test(I.cls) || I.title !== 't2' || JSON.stringify(I.evs) !== '["IN","CH"]' || I.n !== 0) bad.push('uiTextInput ' + JSON.stringify(I));
      if (TA.value !== 'y' || TA.ph !== 'qq' || TA.rows !== '3' || TA.cls !== 'xft-ai-input' || JSON.stringify(TA.evs) !== '["IN","KEY"]') bad.push('uiTextArea ' + JSON.stringify(TA));
      if (C.root !== 'INPUT' || C.checked !== false || C.title !== 't2' || C.ti !== '0' || C.value !== 'w' || C.cls !== 'xft-ctest-cb2' || JSON.stringify(C.evs) !== '[2]' || C.title2 !== 'only-label') bad.push('uiCheckbox ' + JSON.stringify(C));
      if (F.tag !== 'LABEL' || F.cls !== 'xft-set-row' || !F.spanSame || F.text !== 'L2' || !F.ctrlSame || F.order !== 'SPAN|INPUT|BUTTON|SPAN' || !F.hintSame || F.hint !== 'h2') bad.push('uiField ' + JSON.stringify(F));
      if (CO.tag !== 'DETAILS' || CO.cls !== 'xft-set-adv' || !CO.sumSame || !CO.bodySame || CO.label !== 'B' || !CO.open || CO.n !== 2) bad.push('uiCollapsible ' + JSON.stringify(CO));
      if (!T.same || T.n !== 4 || T.labels !== 'A 30|B 4|C|T' || T.active !== 'false|true|false|false' || T.cls !== 'xft-tabs' || T.hidden || T.disp === 'none' || !/xft-btn xft-tab|xft-v-tab|xft-size-lg/.test(T.tabCls) || T.size !== '40px' || !T.trailLast || JSON.stringify(T.evs) !== '["a!","b!"]' || !T.ui) bad.push('uiTabs ' + JSON.stringify(T));
      if (M.text !== 'P: B2' || !/xft-btn xft-menu-btn/.test(M.cls) || !/xft-menu|xft-ctest-menu/.test(M.wrap) || /xft-grow/.test(M.wrap) || M.title !== 'T2' || M.hidden || M.disp === 'none' || !M.pop || M.items !== 'A2|B2|C2' || M.marked !== 'B2' || !M.popGone || M.text2 !== 'P: C2' || JSON.stringify(M.evs) !== '["SEL:c"]' || M.h !== '24px' || M.mw !== '' || !M.btnSame) bad.push('uiMenu select ' + JSON.stringify(M));
      if (FI.headLabels !== 'All|None' || FI.n !== 3 || FI.rowLabels !== 'u|v|(no name)' || !FI.activeLook || FI.rowTitle !== 'u' || // the old rule: the active look while NOT every value is checked (None included)
      FI.afterAll.active || !FI.afterAll.checked || !FI.afterNone.active || FI.afterNone.checked || JSON.stringify(FI.evs) !== '["v+","null",""]' || !FI.stillOpen) bad.push('uiMenu filter ' + JSON.stringify(FI));
      if (r.filterEmpty !== 'No values yet.') bad.push('uiMenu filter emptyText ' + JSON.stringify(r.filterEmpty));
      if (A.disp === 'none' || A.labels !== 'All|None' || JSON.stringify(A.evs) !== '["none"]' || !A.closed) bad.push('uiMenu action ' + JSON.stringify(A));
      if (E.tag !== 'BUTTON' || E.id !== 'xft-ctest-edge' || E.text !== 'L2' || E.sr !== 'xft-sr' || !E.spanSame || !E.icon || E.title !== 'T2' || E.hiddenCls || E.btn || JSON.stringify(E.evs) !== '[2]' || !E.hiddenAgain) bad.push('uiEdgeTab ' + JSON.stringify(E));
      return bad.length ? bad : true;
    });

    // ---------- US-003 (0.36.0): the feedback components ----------
    // same contract: created with every prop, patched with a new value for
    // EVERY prop; child nodes created at creation stay attached
    await ac('AC-0f', 'component contract (feedback): create with props, patch every prop — same child nodes, new values live', async () => {
      const r = await ev(cdp, `(() => {
        const U = window.__XFT_UI_FOR_TESTS;
        const host = document.createElement('div'); host.id = 'xft-ctest3'; document.body.appendChild(host);
        const kids = (el) => [...el.childNodes];
        const out = {};
        // uiProgress
        const pg = U.uiProgress({ value: 1, max: 4, tone: null, className: 'xft-dlprog', fillTag: 'b' }); host.appendChild(pg);
        const pgFill = pg.firstChild;
        pg.ui({ value: 3, max: 4, tone: 'destructive', className: 'xft-ctest-pg' });
        out.progress = { kidsSame: kids(pg).length === 1 && pg.firstChild === pgFill, fillTag: pgFill.tagName, fillCls: pgFill.className, w: pgFill.style.width, cls: pg.className };
        pg.ui({ value: 9, max: 4 }); const over = pgFill.style.width; pg.ui({ value: -1, max: 4 }); const under = pgFill.style.width; pg.ui({ value: 1, max: 0 }); const noMax = pgFill.style.width;
        out.progressClamp = { over, under, noMax, read: pg.ui().value };
        // uiProgressRow
        const xInner = U.uiIcon('x').innerHTML, chkInner = U.uiIcon('check').innerHTML;
        const rw = U.uiProgressRow({ label: 'L0', title: 'T0', value: 1, max: 2, percent: '50%', icon: null, meta: '1 MB/s', badge: null, tone: null }); host.appendChild(rw);
        const nm = rw.children[0], bar = rw.children[1], pc = rw.children[2], mt = rw.children[3], fill0 = bar.firstChild, pcTn = pc.lastChild;
        rw.ui({ label: 'L1', title: 'T1', value: 2, max: 2, percent: '100%', icon: 'check', meta: '2 MB/s', badge: 'parts 3', tone: 'destructive' });
        out.row = { same: kids(rw).length === 4 && rw.children[0] === nm && rw.children[1] === bar && rw.children[2] === pc && rw.children[3] === mt && bar.firstChild === fill0, name: nm.textContent, nameTitle: nm.title, barW: fill0.style.width, barTag: fill0.tagName, barTone: bar.className, pctText: pc.textContent, pctIcon: pc.firstChild.tagName === 'svg' && pc.firstChild.innerHTML === chkInner, meta: mt.textContent, cls: rw.className, parts: [nm.className, bar.className, pc.className, mt.className].join('|') };
        rw.ui({ percent: null, icon: 'x', badge: null, meta: 'failed why', tone: null });
        out.rowFail = { pctText: pc.textContent, pctIconOnly: pc.firstChild.tagName === 'svg' && pc.firstChild.innerHTML === xInner && pc.lastChild === pcTn && pcTn.nodeValue === '', pctKidsSame: pc.lastChild === pcTn && pc.firstChild !== pcTn, meta: mt.textContent, cls: rw.className, barW: fill0.style.width, barTone: bar.className };
        rw.ui({ badge: 'retry 1/2' }); out.rowBadge = mt.textContent;
        rw.ui({ tone: 'muted' }); out.rowTone = rw.className; rw.ui({ tone: null });
        out.rowRead = rw.ui().label;
        // uiNote
        const nt = U.uiNote({ tone: 'warning', hidden: true, children: 'note 0' }); host.appendChild(nt);
        const ntTn = nt.firstChild;
        out.noteHidden = { hidden: nt.hidden, disp: getComputedStyle(nt).display, cls: nt.className };
        nt.ui({ tone: 'error', hidden: false, children: 'note 1' });
        out.note = { tnSame: nt.firstChild === ntTn && nt.childNodes.length === 1, text: ntTn.nodeValue, textContent: nt.textContent, cls: nt.className, hidden: nt.hidden, disp: getComputedStyle(nt).display, color: getComputedStyle(nt).color, bg: getComputedStyle(nt).backgroundColor };
        const inner = U.uiText({ value: 'n2' }); nt.ui({ tone: 'info', children: [inner] });
        out.note2 = { n: nt.childNodes.length, same: nt.firstChild === inner, cls: nt.className, color: getComputedStyle(nt).color, bg: getComputedStyle(nt).backgroundColor };
        nt.ui({ tone: 'warning', children: 'note 3' }); out.note3 = { n: nt.childNodes.length, text: nt.textContent, cls: nt.className, color: getComputedStyle(nt).color, bg: getComputedStyle(nt).backgroundColor };
        // uiEmpty
        const em = U.uiEmpty({ message: 'm0', busy: false, className: 'xft-ai-empty' }); host.appendChild(em);
        const emSpan = em.firstChild, emTn = emSpan.firstChild;
        em.ui({ message: 'm1', busy: true, className: '' });
        out.empty = { same: em.firstChild === emSpan && emSpan.firstChild === emTn, text: em.textContent, cls: em.className, tag: em.tagName, spanCls: emSpan.className };
        em.ui({ className: 'xft-ctest-e2', busy: false }); out.empty2 = { cls: em.className, read: em.ui().message };
        host.remove();
        return out;
      })()`);
      const bad = [];
      if (!r.progress) return r;
      const P = r.progress, PC = r.progressClamp, R = r.row, F = r.rowFail, N = r.note, N2 = r.note2, N3 = r.note3, E = r.empty, E2 = r.empty2;
      if (!P.kidsSame || P.fillTag !== 'B' || P.fillCls !== 'xft-progress-fill' || P.w !== '75%' || !/^xft-progress xft-tone-destructive xft-ctest-pg$/.test(P.cls)) bad.push('uiProgress ' + JSON.stringify(P));
      if (PC.over !== '100%' || PC.under !== '0%' || PC.noMax !== '0%' || PC.read !== 1) bad.push('uiProgress clamp ' + JSON.stringify(PC));
      if (!R.same || R.name !== 'L1' || R.nameTitle !== 'T1' || R.barW !== '100%' || R.barTag !== 'B' || !/xft-tone-destructive/.test(R.barTone) || R.pctText !== '100%' || !R.pctIcon || R.meta !== 'parts 3' || !/^xft-progress-row xft-dlrow xft-dlrow-bad$/.test(R.cls) || R.parts !== 'xft-dlrowname xft-text|xft-progress xft-tone-destructive xft-dlrowbar|xft-dlrowpct xft-text|xft-dlrowmeta xft-text') bad.push('uiProgressRow ' + JSON.stringify(R));
      if (F.pctText !== '' || !F.pctIconOnly || !F.pctKidsSame || F.meta !== 'failed why' || F.cls !== 'xft-progress-row xft-dlrow' || F.barW !== '100%' || /xft-tone-destructive/.test(F.barTone)) bad.push('uiProgressRow failed ' + JSON.stringify(F));
      if (r.rowBadge !== 'retry 1/2') bad.push('uiProgressRow badge ' + r.rowBadge);
      if (!/^xft-progress-row xft-dlrow$/.test(r.rowTone) || r.rowRead !== 'L1') bad.push('uiProgressRow tone/read ' + r.rowTone + ' ' + r.rowRead);
      if (r.noteHidden.hidden !== true || r.noteHidden.disp !== 'none' || !/^xft-note xft-tone-warning$/.test(r.noteHidden.cls)) bad.push('uiNote hidden ' + JSON.stringify(r.noteHidden));
      if (!N.tnSame || N.text !== 'note 1' || N.textContent !== 'note 1' || N.cls !== 'xft-note xft-tone-error' || N.hidden || N.disp === 'none') bad.push('uiNote ' + JSON.stringify(N));
      if (N2.n !== 1 || !N2.same || N2.cls !== 'xft-note xft-tone-info') bad.push('uiNote nodes ' + JSON.stringify(N2));
      if (N3.n !== 1 || N3.text !== 'note 3' || N3.cls !== 'xft-note xft-tone-warning') bad.push('uiNote back to string ' + JSON.stringify(N3));
      // the three tones are three distinct colours from the stylesheet
      if (N.color === N2.color || N.color === N3.color || N2.color === N3.color || N.bg === N2.bg || N.bg === N3.bg || N2.bg === N3.bg) bad.push('uiNote tones share a colour ' + JSON.stringify([N, N2, N3]));
      if (!E.same || E.text !== 'm1' || E.cls !== 'xft-empty xft-busy' || E.tag !== 'DIV' || !/xft-text/.test(E.spanCls)) bad.push('uiEmpty ' + JSON.stringify(E));
      if (E2.cls !== 'xft-empty xft-ctest-e2' || E2.read !== 'm1') bad.push('uiEmpty patch 2 ' + JSON.stringify(E2));
      return bad.length ? bad : true;
    });

    // ---------- US-004 (0.37.0): the content components ----------
    // same contract: created with every prop, patched with a new value for
    // EVERY prop; child nodes created at creation stay attached
    await ac('AC-0g', 'component contract (content): create with props, patch every prop — same child nodes, new values live', async () => {
      const r = await ev(cdp, `(async () => {
        const U = window.__XFT_UI_FOR_TESTS;
        const host = document.createElement('div'); host.id = 'xft-ctest4'; document.body.prepend(host); window.scrollTo(0, 0);
        const out = {};
        // uiIconBox: the root is the img; a failed load replaces it by the fallback letter
        const ib = U.uiIconBox({ src: '/nope.ico', fallback: 'E', size: 16, title: 'T', className: 'xft-ctest-ib' }); host.appendChild(ib);
        ib.ui({ src: '/nope2.ico', fallback: 'F', size: 20, title: 'T2', className: 'xft-ctest-ib2' });
        out.iconbox = { tag: ib.tagName, w: ib.getAttribute('width'), h: ib.getAttribute('height'), title: ib.getAttribute('title'), cls: ib.className, src: ib.getAttribute('src'), ref: ib.getAttribute('referrerpolicy'), read: ib.ui().fallback };
        await new Promise((res) => { const t = setTimeout(res, 4000); ib.addEventListener('error', () => { clearTimeout(t); res(); }); });
        out.iconboxFallback = { attached: ib.isConnected, text: host.lastChild === ib ? null : host.lastChild.nodeValue, hostText: host.textContent, n: host.childNodes.length };
        ib.ui({ src: '/nope3.ico' });
        out.iconboxBack = { attached: ib.isConnected, last: host.lastChild === ib, src: ib.getAttribute('src') };
        const ib2 = U.uiIconBox({ src: '/nope.ico', fallback: null, size: 14 }); host.appendChild(ib2);
        await new Promise((res) => { const t = setTimeout(res, 4000); ib2.addEventListener('error', () => { clearTimeout(t); res(); }); });
        out.iconboxRemoved = !ib2.isConnected;
        // uiGroupHeader
        let jumps = [];
        const act0 = U.uiButton({ label: 'A0' }), act1 = U.uiButton({ label: 'A1' });
        const gh = U.uiGroupHeader({ icon: 'https://example.test/a/abc', label: 'L0', href: 'https://example.test/a/abc', title: 'T0', count: '3', action: act0, sub: false, onJump: () => jumps.push(0) }); host.appendChild(gh);
        const gLabel = gh.querySelector('.xft-glabel'), gIcon = gh.querySelector('.xft-gicon'), gCount = gh.querySelector('.xft-gcount'), gLine = gh.querySelector('.xft-gline');
        gh.ui({ icon: 'https://other.test/a/def', label: 'L1', href: 'https://other.test/a/def', title: 'T1', count: '4', action: act1, sub: true, onJump: () => jumps.push(1) });
        gh.click();
        out.header = { labelSame: gh.querySelector('.xft-glabel') === gLabel, label: gLabel.textContent, href: gLabel.getAttribute('href'), linkTitle: gLabel.getAttribute('title'), target: gLabel.target, title: gh.getAttribute('title'), countSame: gh.querySelector('.xft-gcount') === gCount, count: gCount.textContent, action: gh.lastChild === act1 && act0.isConnected === false, iconSame: gh.querySelector('.xft-gicon') === gIcon, iconSrc: (gIcon.querySelector('img') || {}).getAttribute ? gIcon.querySelector('img').getAttribute('src') : null, order: [...gh.children].map((c) => c.className.split(' ')[0]).join('|'), cls: gh.className, jumps: jumps.slice(), read: gh.ui().label };
        gh.ui({ count: null, action: null, onJump: null, sub: false }); gh.click();
        out.header2 = { countGone: !gh.querySelector('.xft-gcount'), actionGone: gh.lastChild === gLine, cls: gh.className, jumps: jumps.slice() };
        const gh2 = U.uiGroupHeader({ label: 'plain' }); host.appendChild(gh2);
        out.headerPlain = { kids: gh2.childNodes.length, tag: gh2.firstChild.tagName, cls: gh2.className, text: gh2.textContent };
        // uiLinkRow
        let copies = [];
        const lr = U.uiLinkRow({ icon: '/fav1.ico', href: 'https://example.test/1', label: 'https://example.test/1', note: 'n0', title: 't0', onCopy: (e) => copies.push(e.currentTarget.textContent + ':' + e.currentTarget.tagName) }); host.appendChild(lr);
        const lNote = lr.firstChild, lImg = lr.querySelector('.xft-lico'), lA = lr.querySelector('a'), lBtn = lr.querySelector('button');
        lr.ui({ icon: '/fav2.ico', href: 'https://example.test/2', label: 'https://example.test/2', note: 'n1', title: 't2', onCopy: (e) => copies.push('2:' + e.currentTarget.className) });
        lBtn.click(); lBtn.click();
        out.linkrow = { noteSame: lr.firstChild === lNote, note: lNote.textContent, noteTag: lNote.tagName, noteCls: lNote.className, imgSame: lr.querySelector('.xft-lico') === lImg, imgSrc: lImg.getAttribute('src'), imgSize: lImg.getAttribute('width'), aSame: lr.querySelector('a') === lA, text: lA.textContent, href: lA.getAttribute('href'), title: lA.getAttribute('title'), rel: lA.getAttribute('rel'), btnLabel: lBtn.textContent, btnCls: lBtn.className, cls: lr.className, order: [...lr.querySelector('.xft-lcell-link').children].map((c) => c.tagName).join('|'), copies: copies.slice(), read: lr.ui().href };
        const noteNode = U.uiEl({ tag: 'div', children: 'node note' });
        lr.ui({ note: noteNode }); out.linkrow2 = { first: lr.firstChild === noteNode, cls: lr.className };
        lr.ui({ note: null, icon: null }); out.linkrow3 = { kids: lr.childNodes.length, imgGone: !lr.querySelector('.xft-lico'), cls: lr.className };
        // uiMedia: the element is the img / video / tile itself; url and poster are live writes
        const im = U.uiMedia({ kind: 'image', url: '/img/1.png', thumb: false, poster: '', pageUrl: '' }); host.appendChild(im);
        im.ui({ url: '/img/2.png', poster: '/p.jpg', pageUrl: '/img/xyz', kind: 'video', thumb: true });
        out.mediaImg = { tag: im.tagName, src: im.getAttribute('src'), read: [im.ui().kind, im.ui().thumb, im.ui().pageUrl, im.ui().poster].join('|'), cls: im.className };
        const vt = U.uiMedia({ kind: 'video', url: '/v/clip.mp4', thumb: true, poster: '' });
        const et = U.uiMedia({ kind: 'embed', url: '/ifr/rgtest1', thumb: true, poster: '' });
        out.mediaTiles = [vt.tagName, vt.className, et.tagName, et.className].join('|');
        // uiMediaFrame: the overlay is created on stalled / broken, removed on ok
        const a = U.uiEl({ tag: 'i', children: 'a' }), b = U.uiEl({ tag: 'b', children: 'b' });
        const fr = U.uiMediaFrame({ state: 'loading', className: 'xft-cell', attrs: { 'data-xft-url': 'u' }, children: [a, b] }); host.appendChild(fr);
        const k0 = [...fr.childNodes];
        fr.ui({ state: 'stalled' });
        const note1 = fr.lastChild;
        out.frameStalled = { kids: [...fr.childNodes].slice(0, 2).every((n, i) => n === k0[i]), n: fr.childNodes.length, cls: fr.className, note: note1.className, text: note1.textContent, tn: note1.firstChild.firstChild.nodeType, fit: fr.classList.contains('xft-vfit'), url: fr.dataset.xftUrl };
        fr.ui({ state: 'broken' });
        out.frameBroken = { same: fr.lastChild === note1, text: note1.textContent, cls: fr.className };
        fr.ui({ state: 'ok' });
        out.frameOk = { n: fr.childNodes.length, kidsSame: [...fr.childNodes].every((n, i) => n === k0[i]), cls: fr.className, read: fr.ui().state };
        const c2 = U.uiEl({ tag: 'i', children: 'c2' });
        fr.ui({ children: [c2] }); out.frameChildren = [fr.childNodes.length, fr.firstChild === c2].join('|');
        // uiTable
        const cellNode = U.uiEl({ tag: 'b', children: 'N' });
        const tb = U.uiTable({ columns: ['A', 'B'], rows: [['1', '2']], emptyText: 'none', host: false }); host.appendChild(tb);
        tb.ui({ columns: ['X'], rows: [[cellNode], ['3']], emptyText: 'e2', host: true });
        const rows = tb.querySelectorAll('.xft-rrow:not(.xft-rhead)');
        out.table = { head: (tb.querySelector('.xft-rhead') || {}).textContent, n: rows.length, first: rows[0] ? rows[0].firstChild === cellNode : null, second: rows[1] ? rows[1].textContent : null, cls: tb.className, read: [tb.ui().host, tb.ui().emptyText].join('|') };
        tb.ui({ rows: [] });
        out.tableEmpty = { text: tb.textContent, head: !!tb.querySelector('.xft-rhead'), rows: tb.querySelectorAll('.xft-rrow').length };
        host.remove();
        return out;
      })()`);
      const bad = [];
      const IB = r.iconbox || {}, IBF = r.iconboxFallback, IBB = r.iconboxBack, IBR = r.iconboxRemoved, H = r.header || {}, H2 = r.header2 || {}, HP = r.headerPlain, L = r.linkrow || {}, L2 = r.linkrow2, L3 = r.linkrow3, MI = r.mediaImg || {}, MT = r.mediaTiles, FS = r.frameStalled || {}, FB = r.frameBroken || {}, FO = r.frameOk || {}, FC = r.frameChildren, T = r.table || {}, TE = r.tableEmpty;
      if (!r.iconbox) return r;
      if (IB.tag !== 'IMG' || IB.w !== '20' || IB.h !== '20' || IB.title !== 'T2' || IB.cls !== 'xft-ctest-ib2' || IB.src !== '/nope2.ico' || IB.ref !== 'no-referrer' || IB.read !== 'F') bad.push('uiIconBox ' + JSON.stringify(IB));
      if (!IBF || IBF.attached || IBF.text !== 'F' || IBF.n !== 1) bad.push('uiIconBox fallback ' + JSON.stringify(IBF));
      if (!IBB || !IBB.attached || !IBB.last || IBB.src !== '/nope3.ico') bad.push('uiIconBox back ' + JSON.stringify(IBB));
      if (!IBR) bad.push('uiIconBox without fallback must remove the img');
      if (!H.labelSame || H.label !== 'L1' || H.href !== 'https://other.test/a/def' || H.linkTitle !== 'Open the album page' || H.target !== '_blank' || H.title !== 'T1' || !H.countSame || H.count !== '4' || !H.action || !H.iconSame || H.iconSrc !== 'https://other.test/favicon.ico' || H.order !== 'xft-gicon|xft-glabel|xft-gcount|xft-gline|xft-btn' || !/^xft-ghead xft-gsub xft-galbum xft-gjump$/.test(H.cls) || JSON.stringify(H.jumps) !== '[1]' || H.read !== 'L1') bad.push('uiGroupHeader ' + JSON.stringify(H));
      if (!H2.countGone || !H2.actionGone || H2.cls !== 'xft-ghead xft-galbum' || JSON.stringify(H2.jumps) !== '[1]') bad.push('uiGroupHeader cleared ' + JSON.stringify(H2));
      if (!HP || HP.kids !== 2 || HP.tag !== 'SPAN' || HP.cls !== 'xft-ghead' || HP.text !== 'plain') bad.push('uiGroupHeader plain ' + JSON.stringify(HP));
      if (!L.noteSame || L.note !== 'n1' || L.noteTag !== 'DIV' || L.noteCls !== 'xft-lcell-label' || !L.imgSame || L.imgSrc !== '/fav2.ico' || L.imgSize !== '14' || !L.aSame || L.text !== 'https://example.test/2' || L.href !== 'https://example.test/2' || L.title !== 't2' || L.rel !== 'noopener noreferrer' || L.btnLabel !== 'Copy' || L.btnCls !== 'xft-btn xft-lcopy' || L.cls !== 'xft-lrow xft-lrow-first' || L.order !== 'IMG|A|BUTTON' || JSON.stringify(L.copies) !== '["2:xft-btn xft-lcopy","2:xft-btn xft-lcopy"]' || L.read !== 'https://example.test/2') bad.push('uiLinkRow ' + JSON.stringify(L));
      if (!L2 || !L2.first || L2.cls !== 'xft-lrow xft-lrow-first') bad.push('uiLinkRow note node ' + JSON.stringify(L2));
      if (!L3 || L3.kids !== 1 || !L3.imgGone || L3.cls !== 'xft-lrow') bad.push('uiLinkRow cleared ' + JSON.stringify(L3));
      if (MI.tag !== 'IMG' || MI.src !== '/img/2.png' || MI.read !== 'video|true|/img/xyz|/p.jpg' || MI.cls !== '') bad.push('uiMedia ' + JSON.stringify(MI));
      if (MT !== 'DIV|xft-vtile|DIV|xft-vtile') bad.push('uiMedia tiles ' + MT);
      if (!FS.kids || FS.n !== 3 || FS.cls !== 'xft-cell xft-frame xft-stalled' || FS.note !== 'xft-frame-note' || FS.text !== 'retrying' || FS.tn !== 3 || FS.url !== 'u') bad.push('uiMediaFrame stalled ' + JSON.stringify(FS));
      if (!FB.same || FB.text !== 'broken link' || FB.cls !== 'xft-cell xft-frame xft-broken') bad.push('uiMediaFrame broken ' + JSON.stringify(FB));
      if (!FO || FO.n !== 2 || !FO.kidsSame || FO.cls !== 'xft-cell xft-frame' || FO.read !== null) bad.push('uiMediaFrame ok ' + JSON.stringify(FO));
      if (FC !== '1|true') bad.push('uiMediaFrame children ' + FC);
      if (T.head !== 'X' || T.n !== 2 || !T.first || T.second !== '3' || T.cls !== 'xft-rtable xft-table xft-table-host' || T.read !== 'true|e2') bad.push('uiTable ' + JSON.stringify(T));
      if (!TE || TE.text !== 'e2' || TE.head || TE.rows !== 0) bad.push('uiTable empty ' + JSON.stringify(TE));
      return bad.length ? bad : true;
    });

    // ---------- 0.38.0 (US-005): surfaces and chat — the contract ----------
    await ac('AC-0h', 'component contract (surfaces + chat): create with props, patch every prop — same child nodes, new values live', async () => {
      const r = await ev(cdp, `(async () => {
        const U = window.__XFT_UI_FOR_TESTS;
        const host = document.createElement('div'); host.id = 'xft-ctest5'; document.body.prepend(host); window.scrollTo(0, 0);
        const out = {};
        const tick = (ms) => new Promise((res) => setTimeout(res, ms || 0));
        const frame = () => new Promise((res) => requestAnimationFrame(() => res()));
        // uiSurface, settings kind: hidden at creation; open drops it in (xft-vwin), close animates (xft-vclose) then hides
        let closed = 0;
        const s1 = U.uiEl({ tag: 'b', children: 'one' }), s2 = U.uiEl({ tag: 'i', children: 'two' });
        const sf = U.uiSurface({ kind: 'settings', open: false, onClose: () => closed++, children: [s1] }); host.appendChild(sf);
        out.settings0 = { hidden: sf.hidden, cls: sf.className, kids: sf.childNodes.length, first: sf.firstChild === s1 };
        sf.ui({ open: true, children: [s1, s2] }); await frame(); await frame();
        out.settings1 = { hidden: sf.hidden, cls: sf.className, kids: sf.childNodes.length, same: [sf.childNodes[0] === s1, sf.childNodes[1] === s2], read: sf.ui().open };
        sf.ui({ open: false });
        out.settings2 = { cls: sf.className, hidden: sf.hidden };
        await tick(220);
        out.settings3 = { hidden: sf.hidden, cls: sf.className, closed };
        // the viewer kind: #xft-viewer, removed from its parent after the close animation; 'instant' removes at once
        const vw = U.uiSurface({ kind: 'viewer', open: true, onClose: () => closed++ }); host.appendChild(vw); await frame(); await frame();
        // fit belongs to the surface (0.39.1): the viewer's 1:1 toggle is xft-vfit on the viewer itself
        vw.ui({ fit: true }); const fitOn = vw.classList.contains('xft-vfit'); vw.ui({ fit: false }); out.viewerFit = fitOn && !vw.classList.contains('xft-vfit') && vw.ui().fit === false;
        out.viewer1 = { id: vw.id, cls: vw.className, hidden: vw.hidden, attached: vw.isConnected };
        vw.ui({ open: false }); out.viewer2 = { cls: vw.className, attached: vw.isConnected }; await tick(60); out.viewer2.attached60 = vw.isConnected; await tick(200);
        out.viewer3 = { attached: vw.isConnected, closed };
        const vw2 = U.uiSurface({ kind: 'viewer' }); host.appendChild(vw2); vw2.ui({ open: 'instant' }); out.viewer4 = { attached: vw2.isConnected };
        // the panel kind: #xft-panel.xft-panel; open toggles xft-open only (no hidden, no removal)
        const pn = U.uiSurface({ kind: 'panel', open: true, children: 'x' }); host.appendChild(pn);
        out.panel1 = { id: pn.id, cls: pn.className, hidden: pn.hidden, text: pn.textContent };
        pn.ui({ open: false, onClose: () => {} }); out.panel2 = { cls: pn.className, attached: pn.isConnected, hidden: pn.hidden };
        // uiMessage: role classes on one node; a string is written in place; nodes replace; pending + nodes = a caret
        const m = U.uiMessage({ role: 'user', children: 'hi' }); host.appendChild(m);
        const tn = m.firstChild;
        m.ui({ role: 'note', children: 'n2' });
        out.msg1 = { cls: m.className, text: m.textContent, same: m.firstChild === tn, kids: m.childNodes.length };
        const n1 = U.uiEl({ tag: 'b', children: 'n1' });
        m.ui({ role: 'assistant', children: [n1] });
        out.msg2 = { cls: m.className, kids: m.childNodes.length, same: m.firstChild === n1 };
        const n2 = U.uiEl({ tag: 'i', children: 'n2' });
        m.ui({ role: 'pending', children: [n2] });
        out.msg3 = { cls: m.className, kids: m.childNodes.length, same: m.firstChild === n2, caret: m.lastChild.className, caretTag: m.lastChild.tagName };
        m.ui({ role: 'pending', children: '…' });
        out.msg4 = { cls: m.className, kids: m.childNodes.length, text: m.textContent, caretGone: !m.querySelector('.xft-ai-caret') };
        m.ui({ role: 'error', children: 'e' }); m.ui({ role: 'pending', children: 'p' });
        out.msg5 = { cls: m.className, kids: m.childNodes.length, caretGone: !m.querySelector('.xft-ai-caret') };
        // uiRichText: a fragment without a target, a cleared target with one; the tag set is the base set
        const blocks = [{ t: 'h', level: 1, segs: [{ c: 'text', s: 'H' }] }, { t: 'h', level: 3, segs: [{ c: 'text', s: 'H' }] }, { t: 'h', level: 5, segs: [{ c: 'text', s: 'H' }] }, { t: 'p', segs: [{ c: 'text', s: 'a\\nb' }, { c: 'strong', s: 'x' }, { c: 'em', s: 'y' }, { c: 'code', s: 'z' }, { c: 'link', s: 'l', href: 'https://example.test/' }] }, { t: 'ul', items: [[{ c: 'text', s: 'i' }]] }, { t: 'ol', items: [[{ c: 'text', s: 'j' }]] }, { t: 'quote', segs: [{ c: 'text', s: 'q' }] }, { t: 'code', text: 'pre' }, { t: 'hr' }];
        const frag = U.uiRichText(null, blocks);
        out.rich1 = { n: frag.nodeType, kids: frag.childNodes.length, tags: [...frag.querySelectorAll('*')].map((e) => e.tagName).sort().join(',') };
        const tgt = U.uiEl({ tag: 'div', children: 'stale' }); U.uiRichText(tgt, blocks);
        out.rich2 = { kids: tgt.childNodes.length, first: tgt.firstChild.tagName, tags: [...tgt.querySelectorAll('*')].map((e) => e.tagName).sort().join(',') === out.rich1.tags, href: tgt.querySelector('a').getAttribute('href'), icode: tgt.querySelector('code').className };
        // uiCaret
        const ct = U.uiCaret(); out.caret = { tag: ct.tagName, cls: ct.className, ui: typeof ct.ui };
        // uiComposer: textarea + one icon-only send button; Enter sends, a click sends, disabled = Stop
        const evs = [];
        const co = U.uiComposer({ placeholder: 'ph', value: 'v', sendLabel: 'Send', sendIcon: 'send', sendTitle: 'Send here', disabled: false, onSend: () => evs.push('send1'), onStop: () => evs.push('stop1') }); host.appendChild(co);
        const ta = co.querySelector('textarea'), bt = co.querySelector('button');
        out.comp1 = { cls: co.className, kids: co.childNodes.length, taCls: ta.className, ph: ta.placeholder, val: ta.value, label: bt.textContent, title: bt.title, iconOnly: bt.classList.contains('xft-btn-icon'), sendCls: bt.className, svg: bt.querySelector('svg') && bt.querySelector('svg').innerHTML === U.uiIcon('send').innerHTML, disp: getComputedStyle(bt).display };
        ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
        ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true }));
        bt.click();
        out.compKeys = evs.slice();
        co.ui({ placeholder: 'ph2', value: 'v2', sendLabel: 'Stop', sendIcon: 'square', sendTitle: 'Stop now', disabled: true, onSend: () => evs.push('send2'), onStop: () => evs.push('stop2') });
        bt.click();
        ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        out.comp2 = { taSame: co.querySelector('textarea') === ta, btnSame: co.querySelector('button') === bt, ph: ta.placeholder, val: ta.value, label: bt.textContent, title: bt.title, svg: bt.querySelector('svg').innerHTML === U.uiIcon('square').innerHTML, evs: evs.slice(), read: co.ui().sendLabel + '|' + co.ui().disabled };
        host.remove(); // its #xft-panel / #xft-viewer must not shadow the real ones
        const bad = [];
        if (out.settings0.hidden !== true || out.settings0.cls !== 'xft-settings' || out.settings0.kids !== 1 || !out.settings0.first) bad.push('uiSurface settings0 ' + JSON.stringify(out.settings0));
        if (out.settings1.hidden !== false || !/xft-vwin/.test(out.settings1.cls) || /xft-vclose/.test(out.settings1.cls) || out.settings1.kids !== 2 || out.settings1.same.join() !== 'true,true' || out.settings1.read !== true) bad.push('uiSurface settings1 ' + JSON.stringify(out.settings1));
        if (!/xft-vclose/.test(out.settings2.cls) || /xft-vwin/.test(out.settings2.cls) || out.settings2.hidden !== false) bad.push('uiSurface settings2 ' + JSON.stringify(out.settings2));
        if (out.settings3.hidden !== true || out.settings3.cls !== 'xft-settings' || out.settings3.closed !== 1) bad.push('uiSurface settings3 ' + JSON.stringify(out.settings3));
        if (out.viewer1.id !== 'xft-viewer' || out.viewer1.cls !== 'xft-vwin' || out.viewer1.hidden !== false || !out.viewer1.attached) bad.push('uiSurface viewer1 ' + JSON.stringify(out.viewer1));
        if (out.viewer2.cls !== 'xft-vclose' || !out.viewer2.attached || !out.viewer2.attached60) bad.push('uiSurface viewer2 ' + JSON.stringify(out.viewer2));
        if (out.viewer3.attached || out.viewer3.closed !== 2 || out.viewer4.attached) bad.push('uiSurface viewer3 ' + JSON.stringify(out.viewer3) + JSON.stringify(out.viewer4));
        if (out.viewerFit !== true) bad.push('uiSurface fit toggle ' + out.viewerFit);
        if (out.panel1.id !== 'xft-panel' || out.panel1.cls !== 'xft-panel xft-open' || out.panel1.hidden !== false || out.panel1.text !== 'x' || out.panel2.cls !== 'xft-panel' || !out.panel2.attached) bad.push('uiSurface panel ' + JSON.stringify(out.panel1) + JSON.stringify(out.panel2));
        if (out.msg1.cls !== 'xft-ai-m xft-ai-note' || out.msg1.text !== 'n2' || !out.msg1.same || out.msg1.kids !== 1) bad.push('uiMessage 1 ' + JSON.stringify(out.msg1));
        if (out.msg2.cls !== 'xft-ai-m xft-ai-asst' || out.msg2.kids !== 1 || !out.msg2.same) bad.push('uiMessage 2 ' + JSON.stringify(out.msg2));
        if (out.msg3.cls !== 'xft-ai-m xft-ai-asst xft-ai-pend' || out.msg3.kids !== 2 || !out.msg3.same || out.msg3.caret !== 'xft-ai-caret' || out.msg3.caretTag !== 'SPAN') bad.push('uiMessage 3 ' + JSON.stringify(out.msg3));
        if (out.msg4.cls !== 'xft-ai-m xft-ai-asst xft-ai-pend' || out.msg4.kids !== 1 || out.msg4.text !== '…' || !out.msg4.caretGone) bad.push('uiMessage 4 ' + JSON.stringify(out.msg4));
        if (out.msg5.cls !== 'xft-ai-m xft-ai-asst xft-ai-pend' || out.msg5.kids !== 1 || !out.msg5.caretGone) bad.push('uiMessage 5 ' + JSON.stringify(out.msg5));
        if (out.rich1.n !== 11 || out.rich1.kids !== 9 || out.rich1.tags !== 'A,BLOCKQUOTE,BR,CODE,CODE,EM,H2,H3,H4,HR,LI,LI,OL,P,PRE,STRONG,UL') bad.push('uiRichText 1 ' + JSON.stringify(out.rich1));
        if (out.rich2.kids !== 9 || out.rich2.first !== 'H2' || !out.rich2.tags || out.rich2.href !== 'https://example.test/' || out.rich2.icode !== 'xft-ai-icode') bad.push('uiRichText 2 ' + JSON.stringify(out.rich2));
        if (out.caret.tag !== 'SPAN' || out.caret.cls !== 'xft-ai-caret' || out.caret.ui !== 'function') bad.push('uiCaret ' + JSON.stringify(out.caret));
        if (out.comp1.cls !== 'xft-ai-bar' || out.comp1.kids !== 2 || out.comp1.taCls !== 'xft-ai-input' || out.comp1.ph !== 'ph' || out.comp1.val !== 'v' || out.comp1.label !== 'Send' || out.comp1.title !== 'Send here' || !out.comp1.iconOnly || out.comp1.sendCls !== 'xft-btn xft-ai-send xft-btn-icon' || !out.comp1.svg) bad.push('uiComposer 1 ' + JSON.stringify(out.comp1));
        if (JSON.stringify(out.compKeys) !== '["send1","send1"]') bad.push('uiComposer keys ' + JSON.stringify(out.compKeys));
        if (!out.comp2.taSame || !out.comp2.btnSame || out.comp2.ph !== 'ph2' || out.comp2.val !== 'v2' || out.comp2.label !== 'Stop' || out.comp2.title !== 'Stop now' || !out.comp2.svg || JSON.stringify(out.comp2.evs) !== '["send1","send1","stop2","send2"]' || out.comp2.read !== 'Stop|true') bad.push('uiComposer 2 ' + JSON.stringify(out.comp2));
        return bad.length ? bad : true;
      })()`);
      return r;
    });

    // ---------- US-003: header state while idle + complete ----------
    await ac('AC-S1-1', 'Stop hidden while idle', async () => {
      const d = await ev(cdp, `(() => { const s = window.__ui.headBtn('Stop'); return s ? getComputedStyle(s).display : 'missing'; })()`);
      return d === 'none' ? true : 'display=' + d;
    });
    await ac('AC-S1-2', 'Resume hidden on a complete list', async () => {
      const d = await ev(cdp, `(() => { const s = window.__ui.headBtn('Resume'); return s ? getComputedStyle(s).display : 'missing'; })()`);
      return d === 'none' ? true : 'display=' + d;
    });
    await ac('AC-S1-3', 'progress reads Pages <done>/<total> when complete', async () => {
      const t = await ev(cdp, `document.querySelector('#xft-panel .xft-progress').textContent.trim()`);
      return t === 'Pages ' + PAGES + '/' + PAGES ? true : t;
    });
    await ac('AC-S1-4', 'after Refresh both idle buttons are hidden again', async () => {
      await ev(cdp, `window.__ui.headBtn('Refresh').click(); true`);
      await waitFetched(cdp, 600);
      const r = await ev(cdp, `({ stop: getComputedStyle(window.__ui.headBtn('Stop')).display, res: getComputedStyle(window.__ui.headBtn('Resume')).display })`);
      return r.stop === 'none' && r.res === 'none' ? true : r;
    });

    // a menu pick = click the menu button, click the item by its label text
    const pick = (wrapSel, label) => ev(cdp, `(() => { const w = document.querySelector('${wrapSel}'); if (!w.querySelector('.xft-fpop')) w.querySelector('.xft-menu-btn').click(); const it = [...w.querySelectorAll('.xft-fpop button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)}); if (!it) return false; it.click(); return !w.querySelector('.xft-fpop'); })()`);
    // ---------- US-003: sort menu + counts ----------
    await ac('AC-S1-5', 'sort menu hidden on AI, visible on Media and Links', async () => {
      const d = async (tab) => { await ev(cdp, `window.__ui.tab(${JSON.stringify(tab)}).click(); true`); await sleep(400); return ev(cdp, `window.__ui.disp('#xft-panel .xft-ordsel')`); };
      const ai = await d('AI'), links = await d('Links'), media = await d('Media');
      return ai === 'none' && links !== 'none' && media !== 'none' ? true : { ai, links, media };
    });
    // ---------- US-002 (0.35.0): the dropdowns are ONE control ----------
    // 10 menus today: 7 panel menus (sort, group, select, 2 media filters,
    // 2 links filters) + 3 AI config menus (model, prompt language, context).
    await ac('AC-8', 'all ten dropdowns are uiMenu buttons with the same height, font and radius under the hostile host-font rule; no <select> in panel or viewer', async () => {
      await ev(cdp, `(() => { const st = document.getElementById('hostfont'); if (!st) { const x = document.createElement('style'); x.id = 'hostfont'; x.textContent = 'button,select,input,textarea{font-family:Arial,sans-serif !important}'; document.head.append(x); } return true; })()`);
      await sleep(200);
      await ev(cdp, `window.__ui.tab('AI').click(); true`); await sleep(500); // the three AI menus live in the AI config strip
      const r = await ev(cdp, `(() => {
        const btns = [...document.querySelectorAll('#xft-panel .xft-menu-btn')];
        const cs = (b) => { const s = getComputedStyle(b); return { h: s.height, f: s.fontFamily, r: s.borderRadius, fs: s.fontSize }; };
        return { n: btns.length, texts: btns.map((b) => b.textContent.trim()), allBtn: btns.every((b) => b.tagName === 'BUTTON' && typeof b.ui === 'function' && b.parentElement.classList.contains('xft-menu')), styles: btns.map(cs), selects: document.querySelectorAll('#xft-panel select, #xft-viewer select').length };
      })()`);
      const same = (k) => r.styles.every((s) => s[k] === r.styles[0][k]);
      await ev(cdp, `window.__ui.tab('Media').click(); true`); await sleep(400);
      return r.n === 10 && r.allBtn && r.selects === 0 && same('h') && same('f') && same('r') && r.styles[0].h === '24px' && r.styles[0].r === '8px' && r.styles[0].f.includes('XFT Figtree') ? true : r;
    });
    await ac('AC-9', 'exactly one document click listener serves all menus (counted through a wrapped addEventListener)', async () => {
      const before = await ev(cdp, `window.__docClickListeners`);
      // open and close every menu on the current (AI) tab and on Media / Links
      const openAll = async () => { await ev(cdp, `(() => { for (const m of document.querySelectorAll('#xft-panel .xft-menu')) { const b = m.querySelector('.xft-menu-btn'); if (getComputedStyle(m).display !== 'none' && !m.querySelector('.xft-fpop')) b.click(); } return document.querySelectorAll('#xft-panel .xft-fpop').length; })()`); };
      await openAll();
      await ev(cdp, `window.__ui.tab('Media').click(); true`); await sleep(400);
      await openAll();
      await ev(cdp, `window.__ui.tab('Links').click(); true`); await sleep(400);
      await openAll();
      // an outside click closes them all; the one listener did it
      await ev(cdp, `document.body.click(); true`); await sleep(100);
      const left = await ev(cdp, `document.querySelectorAll('#xft-panel .xft-fpop').length`);
      const after = await ev(cdp, `window.__docClickListeners`);
      await ev(cdp, `window.__ui.tab('Media').click(); true`); await sleep(400);
      return before === 1 && after === 1 && left === 0 ? true : { before, after, left };
    });

    await ac('AC-S1-6', 'row count equals the active sub-tab badge number', async () => {
      const pair = async (sub) => {
        await ev(cdp, `window.__ui.subtab(${JSON.stringify(sub)}).click(); true`); await sleep(sub === 'album' ? 1500 : 500);
        return ev(cdp, `({ badge: parseInt((window.__ui.subtab(${JSON.stringify(sub)}).textContent.match(/(\\d+)/)||[0,'x'])[1], 10), row: document.querySelector('#xft-panel .xft-count').textContent.trim() })`);
      };
      const all = await pair('all');
      if (all.badge !== items || all.row !== items + ' items') return { all, items };
      const vid = await pair('video');
      if (vid.badge !== parseInt(vid.row, 10)) return { vid };
      await sleep(1500); // album expansion lands async
      await pair('album'); // switches to the Album sub-tab and waits for the expansion
      const alb2 = await ev(cdp, `({ badge: window.__ui.subtab('album').textContent.trim(), row: document.querySelector('#xft-panel .xft-count').textContent.trim() })`);
      if (!/^\d+ items in \d+ albums?$/.test(alb2.row)) return { alb2 };
      await pair('all');
      return true;
    });
    await ac('AC-S1-7', 'Album badge keeps the album count', async () => {
      await ev(cdp, `window.__ui.subtab('album').click(); true`); await sleep(600);
      const t = await ev(cdp, `window.__ui.subtab('album').textContent.trim()`);
      await ev(cdp, `window.__ui.subtab('all').click(); true`); await sleep(600);
      return t === 'Album 1' ? true : t;
    });

    // ---------- US-002: viewer layout + filmstrip ----------
    const closeViewer = async () => { await ev(cdp, `[...document.querySelectorAll('#xft-viewer .xft-viewer-bar button')].pop().click(); true`); await sleep(400); };
    const vRects = () => ev(cdp, `(() => {
      const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, h: b.height, w: b.width }; };
      const v = document.getElementById('xft-viewer');
      const act = v.querySelector('.xft-vthumb-active');
      const cs = act ? getComputedStyle(act, '::after') : null;
      return { vh: innerHeight, vw: innerWidth, viewer: r(v), bar: r(v.querySelector('.xft-viewer-bar')), stage: r(v.querySelector('.xft-vstage')), strip: r(v.querySelector('.xft-viewer-strip')), act: r(act), aria: act ? act.getAttribute('aria-current') : null, ow: cs ? cs.borderTopWidth : '', os: cs ? cs.borderTopStyle : '', barTitle: v.querySelector('.xft-viewer-bar').title };
    })()`);
    await ac('AC-S1-8', 'bar / stage / filmstrip never intersect; stage height fixed while paging', async () => {
      await scrollBody(cdp, 0, 500);
      await ev(cdp, `window.__ui.click(window.__ui.mediaCells()[0]); true`); await sleep(700);
      const a1 = await vRects();
      await ev(cdp, `[...document.querySelectorAll('#xft-viewer .xft-viewer-bar button')].find((b) => b.textContent.startsWith('Next')).click(); true`); await sleep(700);
      const a2 = await vRects();
      await closeViewer();
      const ok = a1.bar.bottom <= a1.stage.top && a1.stage.bottom <= a1.strip.top && a1.strip.bottom <= a1.vh && a1.stage.h > 0 && Math.abs(a1.stage.h - a2.stage.h) < 0.5 && Math.abs(a1.bar.top - a2.bar.top) < 0.5;
      return ok ? true : { s1: a1.stage, s2: a2.stage, b1: a1.bar, b2: a2.bar, strip: a1.strip, vh: a1.vh };
    });
    await ac('AC-S1-9', 'one backdrop covers the viewport; beside the bar only the viewer itself', async () => {
      await ev(cdp, `window.__ui.click(window.__ui.mediaCells()[0]); true`); await sleep(500);
      const r = await ev(cdp, `(() => { const v = document.getElementById('xft-viewer'); const b = v.getBoundingClientRect(); const bar = v.querySelector('.xft-viewer-bar').getBoundingClientRect(); const probe = document.elementFromPoint(Math.min(innerWidth - 5, bar.right + 40), bar.top + bar.height / 2); return { full: b.left === 0 && b.top === 0 && b.right === innerWidth && b.bottom === innerHeight, beside: probe ? (probe.id || probe.className) : null, bg: getComputedStyle(v).backgroundColor }; })()`);
      await closeViewer();
      return r.full && r.beside === 'xft-viewer' ? true : r;
    });
    await ac('AC-S1-10', 'active thumb has aria-current and a 2px solid ring', async () => {
      await ev(cdp, `window.__ui.click(window.__ui.mediaCells()[0]); true`); await sleep(500);
      const r = await vRects();
      await closeViewer();
      return r.aria === 'true' && r.ow === '2px' && r.os === 'solid' ? true : r;
    });
    await ac('AC-S1-11', 'opening item 30 centres its thumb in the strip', async () => {
      await ev(cdp, `window.__ui.click(window.__ui.mediaCells()[0]); true`); await sleep(400);
      await ev(cdp, `(() => { const nx = [...document.querySelectorAll('#xft-viewer .xft-viewer-bar button')].find((b) => b.textContent.startsWith('Next')); for (let i = 0; i < 29; i++) nx.click(); return true; })()`); await sleep(900);
      const r = await vRects();
      await closeViewer();
      const off = Math.abs((r.act.left + r.act.right) / 2 - (r.strip.left + r.strip.right) / 2);
      return r.aria === 'true' && off < r.act.w ? true : { off, act: r.act, strip: r.strip };
    });

    // ---------- US-001: tile selection ----------
    await scrollBody(cdp, 0, 500);
    const ctrl = (i) => ev(cdp, `window.__ui.click(window.__ui.mediaCells()[${i}], { ctrlKey: true }); true`);
    const plain = async (i) => { await ev(cdp, `window.__ui.click(window.__ui.mediaCells()[${i}]); true`); await sleep(300); };

    // 0.35.0 (AC-11): sub-tab labels carry their live counts through ui()
    // patches on the SAME tab buttons across a count change (a Refresh)
    await ac('AC-11', 'sub-tab labels keep their live counts through ui() patches without replacing the tab nodes', async () => {
      await ev(cdp, `(() => { window.__allTab = window.__ui.subtab('all'); window.__albTab = window.__ui.subtab('album'); return true; })()`);
      const t0 = await ev(cdp, `({ all: window.__allTab.textContent, alb: window.__albTab.textContent })`);
      await ev(cdp, `window.__ui.headBtn('Refresh').click(); true`);
      await waitFetched(cdp, 600);
      await sleep(1500); // album expansion lands async: the Album badge updates
      const r = await ev(cdp, `({ same: window.__ui.subtab('all') === window.__allTab && window.__ui.subtab('album') === window.__albTab, all: window.__allTab.textContent, alb: window.__albTab.textContent, all2: window.__ui.subtab('all').textContent, n: document.querySelectorAll('#xft-panel .xft-subtab').length, ui: typeof window.__allTab.ui === 'function', row: document.querySelector('#xft-panel .xft-count').textContent.trim() })`);
      return r.same && r.ui && r.n === 4 && r.all === 'All ' + items && r.all2 === r.all && /^Album \d+$/.test(r.alb) && r.row === items + ' items' ? true : { t0, r, items };
    });
    await ac('AC-S2-5', 'a plain click opens the viewer; the checkbox click does not', async () => {
      await plain(5);
      const opened = await ev(cdp, `!!document.getElementById('xft-viewer')`);
      await ev(cdp, `[...document.querySelectorAll('#xft-viewer .xft-viewer-bar button')].pop().click(); true`); await sleep(400);
      await ev(cdp, `(() => { const cb = window.__ui.mediaCells()[5].querySelector('.xft-selbox'); cb.click(); return true; })()`); await sleep(400);
      const opened2 = await ev(cdp, `!!document.getElementById('xft-viewer')`);
      const one = await selCount(cdp);
      await ev(cdp, `(() => { const cb = window.__ui.mediaCells()[5].querySelector('.xft-selbox'); cb.click(); return true; })()`); await sleep(300);
      return opened && !opened2 && one === 1 ? true : { opened, opened2, one };
    });
    await ac('Download label', 'label reads Download (n) and gates on selection', async () => {
      await ctrl(0); await ctrl(1); await ctrl(2); await sleep(200);
      const n = await selCount(cdp), lab = await dlLabel(cdp);
      const dis = await ev(cdp, `document.querySelector('#xft-panel .xft-dlbtn').disabled`);
      return n === 3 && lab === 'Download (3)' && dis === false ? true : { n, lab, dis };
    });
    // 0.34: the Download button is a uiButton; its label writes go through
    // ui() and keep the icon/label structure the old textContent write destroyed
    await ac('AC-5', 'Download button: label changes go through ui(), inner structure intact after three changes', async () => {
      const shape = `(() => { const b = document.querySelector('#xft-panel .xft-dlbtn'); const k = [...b.childNodes]; return { label: b.textContent, kids: k.map((n) => n.nodeType === 3 ? '#text' : n.tagName + (n.className ? '.' + n.className : '')).join('|'), n: k.length, span: k.length === 1 && k[0].tagName === 'SPAN' && k[0].childNodes.length === 1 && k[0].firstChild.nodeType === 3, same: k[0] === window.__dlSpan, ui: typeof b.ui === 'function' }; })()`;
      const mark = () => ev(cdp, `(() => { window.__dlSpan = document.querySelector('#xft-panel .xft-dlbtn').firstChild; return true; })()`);
      await scrollBody(cdp, 0, 500);
      await mark();
      const s0 = await ev(cdp, shape);
      await ev(cdp, `(() => { const w = document.querySelector('#xft-panel .xft-selwrap'); w.querySelector('button').click(); [...w.querySelectorAll('.xft-fpop-head button')][0].click(); return true; })()`); await sleep(300);
      const s1 = await ev(cdp, shape); // Download (n)
      await ev(cdp, `(() => { const w = document.querySelector('#xft-panel .xft-selwrap'); w.querySelector('button').click(); [...w.querySelectorAll('.xft-fpop-head button')].pop().click(); return true; })()`); await sleep(300);
      const s2 = await ev(cdp, shape); // Download
      await ctrl(0); await sleep(200);
      const s3 = await ev(cdp, shape); // Download (1)
      await ctrl(0); await sleep(200);
      const s4 = await ev(cdp, shape); // Download
      const ok = (s, lab) => s.label === lab && s.ui && s.same && s.span && s.n === 1 && s.kids === 'SPAN';
      return ok(s0, 'Download (3)') && /^Download \(\d+\)$/.test(s1.label) && s1.span && s1.same && ok(s2, 'Download') && ok(s3, 'Download (1)') && ok(s4, 'Download') ? true : { s0, s1, s2, s3, s4 };
    });
    await ac('AC-5b', 'icon-only buttons keep textContent === label (and title) so label lookups still work', async () => {
      const r = await ev(cdp, `(() => {
        const one = (el, label) => el ? { text: el.textContent, title: el.title, sr: !!el.querySelector(':scope > span.xft-sr'), icon: !!el.querySelector(':scope > svg.xft-i'), label } : { missing: label };
        return {
          settings: one(window.__ui.headBtn('Settings'), 'Settings'), close: one(window.__ui.headBtn('Close'), 'Close'),
          edge: one(document.getElementById('xft-edge-btn'), 'Media'),
          jumps: [...document.querySelectorAll('#xft-panel .xft-jumpbtn')].map((b) => one(b, b.title)),
          noBtnIconOnEdge: document.getElementById('xft-edge-btn').classList.contains('xft-btn')
        };
      })()`);
      const all = [r.settings, r.close, r.edge, ...r.jumps];
      const bad = all.filter((x) => x.missing || x.text !== x.label || !x.sr || !x.icon);
      // the edge tab is not a .xft-btn (its chrome is #xft-edge-btn)
      const titled = [r.settings, r.close, ...r.jumps].filter((x) => x.title !== x.label);
      return bad.length === 0 && titled.length === 0 && r.noBtnIconOnEdge === false && r.edge.title === 'Open media panel' ? true : r;
    });
    await ac('AC-S2-3b', 'Shift+click selects the range from the last plain click', async () => {
      await ev(cdp, `(() => { const b = window.__ui.subtab('all'); const w = document.querySelector('#xft-panel .xft-selwrap'); w.querySelector('button').click(); [...w.querySelectorAll('.xft-fpop-head button')].pop().click(); return true; })()`); await sleep(200);
      const none = await selCount(cdp);
      await plain(4); // plain click = range anchor (opens the viewer)
      await ev(cdp, `[...document.querySelectorAll('#xft-viewer .xft-viewer-bar button')].pop().click(); true`); await sleep(400);
      await ev(cdp, `window.__ui.click(window.__ui.mediaCells()[7], { shiftKey: true }); true`); await sleep(200);
      const got = await selCount(cdp);
      const want = await ev(cdp, `[4,5,6,7].map((i) => window.__ui.mediaCells()[i].dataset.xftUrl)`);
      const urls = await ev(cdp, `window.__ui.selUrls()`);
      // Shift+click with no earlier plain click (after None) behaves like a plain click
      await ev(cdp, `(() => { const w = document.querySelector('#xft-panel .xft-selwrap'); w.querySelector('button').click(); [...w.querySelectorAll('.xft-fpop-head button')].pop().click(); return true; })()`); await sleep(200);
      await ev(cdp, `window.__ui.click(window.__ui.mediaCells()[9], { shiftKey: true }); true`); await sleep(300);
      const noAnchor = { sel: await selCount(cdp), viewer: await ev(cdp, `!!document.getElementById('xft-viewer')`) };
      await ev(cdp, `[...document.querySelectorAll('#xft-viewer .xft-viewer-bar button')].pop().click(); true`); await sleep(300);
      return none === 0 && got === 4 && JSON.stringify(urls) === JSON.stringify(want) && noAnchor.sel === 0 && noAnchor.viewer ? true : { none, got, urls, want, noAnchor };
    });
    await ac('AC-S2-3', 'album tiles cannot be selected; album children can', async () => {
      await ev(cdp, `window.__ui.click(document.querySelector('#xft-panel .xft-cell.xft-album'), { ctrlKey: true }); true`); await sleep(200);
      const albumSel = await selCount(cdp);
      await ev(cdp, `window.__ui.subtab('album').click(); true`); await sleep(1200);
      await ev(cdp, `window.__ui.click(window.__ui.mediaCells()[0], { ctrlKey: true }); true`); await sleep(200);
      const childSel = await selCount(cdp);
      await ev(cdp, `window.__ui.subtab('all').click(); true`); await sleep(600);
      return albumSel === 0 && childSel === 1 ? true : { albumSel, childSel };
    });
    await ac('AC-S2-2', 'selection survives deep scroll + tab switch; clears on sub-tab / sort / Refresh', async () => {
      await ctrl(0); await ctrl(1); await ctrl(2); await sleep(200);
      await scrollBody(cdp, 'end', 1500);
      const rowsSeen = await ev(cdp, `document.querySelectorAll('#xft-panel .xft-vrow').length`);
      await scrollBody(cdp, 0, 1200);
      const kept = await selCount(cdp);
      await ev(cdp, `window.__ui.tab('Links').click(); true`); await sleep(500);
      await ev(cdp, `window.__ui.tab('Media').click(); true`); await sleep(800);
      const afterTab = await selCount(cdp), labTab = await dlLabel(cdp);
      await ev(cdp, `window.__ui.subtab('image').click(); true`); await sleep(600);
      const afterSub = await selCount(cdp);
      await ev(cdp, `window.__ui.subtab('all').click(); true`); await sleep(600);
      await ctrl(0); await ctrl(1);
      await pick('#xft-panel .xft-ordsel', 'Latest'); await sleep(800);
      const afterSort = await selCount(cdp);
      await pick('#xft-panel .xft-ordsel', 'Default'); await sleep(800);
      await ctrl(0); await ctrl(1);
      await ev(cdp, `window.__ui.headBtn('Refresh').click(); true`);
      const afterRefresh = await selCount(cdp), labRefresh = await dlLabel(cdp);
      await waitFetched(cdp, 600);
      return kept === 3 && afterTab === 3 && labTab === 'Download (3)' && afterSub === 0 && afterSort === 0 && afterRefresh === 0 && labRefresh === 'Download' ? true : { rowsSeen, kept, afterTab, labTab, afterSub, afterSort, afterRefresh, labRefresh };
    });
    await ac('Select menu', 'Select menu: All selects the whole list, None clears it', async () => {
      const menu = async (k) => { await ev(cdp, `(() => { const w = document.querySelector('#xft-panel .xft-selwrap'); w.querySelector('button').click(); [...w.querySelectorAll('.xft-fpop-head button')][${k}].click(); return true; })()`); await sleep(300); };
      await menu(0);
      const lab = await dlLabel(cdp); // viewerItems = every tile except the album tile
      const topSel = await selCount(cdp);
      await scrollBody(cdp, 'end', 1200);
      const deepSel = await selCount(cdp);
      await scrollBody(cdp, 0, 1000);
      await menu(1);
      const zero = await selCount(cdp), popLeft = await ev(cdp, `!!document.querySelector('#xft-panel .xft-selwrap .xft-fpop')`);
      return lab === 'Download (' + (items - 1) + ')' && topSel > 0 && topSel < items && deepSel > 0 && deepSel < items && zero === 0 && !popLeft ? true : { lab, items, topSel, deepSel, zero, popLeft };
    });
    await ac('AC-S2-4', 'every [hidden] element in the panel computes to display:none', async () => {
      await ev(cdp, `window.__ui.tab('Links').click(); true`); await sleep(400);
      const a = await ev(cdp, `({ leaks: window.__ui.hiddenLeaks(), sel: window.__ui.disp('#xft-panel .xft-selwrap') })`);
      await ev(cdp, `window.__ui.tab('Media').click(); true`); await sleep(400);
      const b2 = await ev(cdp, `({ leaks: window.__ui.hiddenLeaks(), sel: window.__ui.disp('#xft-panel .xft-selwrap') })`);
      return a.leaks.length === 0 && b2.leaks.length === 0 && a.sel === 'none' && b2.sel !== 'none' ? true : { a, b2 };
    });
    // ---------- US-004: settings ----------
    // 0.33.1: a host rule that sets the font on form controls (stock XenForo has one) must not win
    await ac('AC-S4-1', 'buttons and selects keep the embedded font under a hostile `button,select,input{font-family}` host rule', async () => {
      await ev(cdp, `(() => { const st = document.createElement('style'); st.id = 'hostfont'; st.textContent = 'button,select,input,textarea{font-family:Arial,sans-serif !important}'; document.head.append(st); return true; })()`);
      await sleep(200);
      const r = await ev(cdp, `(() => { const f = (sel) => getComputedStyle(document.querySelector(sel)).fontFamily; return { btn: f('#xft-panel .xft-head .xft-btn'), subtab: f('#xft-panel .xft-subtab'), ordsel: f('#xft-panel .xft-ordsel .xft-menu-btn'), gsel: f('#xft-panel .xft-gsel .xft-menu-btn'), sel: f('#xft-panel .xft-selwrap .xft-menu-btn'), search: f('#xft-panel .xft-linksbar:not(.xft-mediabar) input[type=search]') }; })()`);
      await ev(cdp, `document.getElementById('hostfont').remove(); true`);
      for (const k of Object.keys(r)) if (!r[k].includes('XFT Figtree')) return { k, got: r[k] };
      return true;
    });
    const gear = async (open) => { await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-head button')].find((b) => b.textContent.trim() === 'Settings').click(); true`); await sleep(350); };
    const setRow = (label) => `[...document.querySelectorAll('#xft-panel .xft-set-row')].find((r) => r.querySelector('span').textContent === ${JSON.stringify(label)})`;
    const stored = () => ev(cdp, `JSON.parse(localStorage.getItem('xft_xfThreadTools:settings'))`);
    await ac('AC-S2-6', 'a 0.30.0 settings object (numeric 1/0 flags) loads with every value preserved', async () => {
      await gear();
      const r = await ev(cdp, `({ delay: ${setRow('Fetch delay (ms)')}.querySelector('input').value, rows: ${setRow('Panel row cap (Links)')}.querySelector('input').value, auto: ${setRow('Auto fetch on panel open')}.querySelector('input').checked, group: ${setRow('Auto fetch on panel open')}.closest('.xft-settings') !== null, advOpen: document.querySelector('#xft-panel .xft-set-adv').open })`);
      return r.delay === '60' && r.rows === '500' && r.auto === true && r.advOpen === false ? true : r;
    });
    await ac('AC-S2-7', 'toggling a flag and saving stores the number 1 or 0', async () => {
      await ev(cdp, `${setRow('Auto fetch on panel open')}.querySelector('input').click(); true`);
      await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-set-foot button')].find((b) => b.textContent.trim() === 'Save').click(); true`); await sleep(400);
      const s1 = await stored();
      await gear();
      const shown = await ev(cdp, `${setRow('Auto fetch on panel open')}.querySelector('input').checked`);
      await ev(cdp, `${setRow('Auto fetch on panel open')}.querySelector('input').click(); true`);
      await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-set-foot button')].find((b) => b.textContent.trim() === 'Save').click(); true`); await sleep(400);
      const s2 = await stored();
      return s1.autoFetch === 0 && shown === false && s2.autoFetch === 1 ? true : { s1: s1.autoFetch, shown, s2: s2.autoFetch };
    });
    await ac('Reset to defaults', 'Reset fills the form with defaults and writes nothing to storage', async () => {
      await gear();
      await ev(cdp, `(() => { ${setRow('Fetch delay (ms)')}.querySelector('input').value = '999'; [...document.querySelectorAll('#xft-panel .xft-set-foot button')].find((b) => b.textContent.trim() === 'Reset to defaults').click(); return true; })()`); await sleep(200);
      const r = await ev(cdp, `({ delay: ${setRow('Fetch delay (ms)')}.querySelector('input').value, stored: JSON.parse(localStorage.getItem('xft_xfThreadTools:settings')).delayMs })`);
      await gear(); // close without saving
      return r.delay === '350' && r.stored === 60 ? true : r;
    });
    await ac('AC-S2-8', 'at 480px panel width General labels are one line and no label exceeds two lines', async () => {
      await ev(cdp, `document.getElementById('xft-panel').style.width = '480px'; true`); await sleep(200);
      await gear();
      await ev(cdp, `document.querySelector('#xft-panel .xft-set-adv').open = true; true`); await sleep(200);
      const r = await ev(cdp, `({ w: document.getElementById('xft-panel').getBoundingClientRect().width, lines: [...document.querySelectorAll('#xft-panel .xft-set-row span')].map((s) => [s.textContent, s.getClientRects().length, s.scrollWidth <= s.clientWidth + 1]) })`);
      await gear();
      await ev(cdp, `document.getElementById('xft-panel').style.width = ''; true`);
      const bad = r.lines.filter(([, n]) => n > 2);
      const generalBad = r.lines.slice(0, 5).filter(([, n]) => n !== 1);
      return Math.abs(r.w - 480) <= 2 && bad.length === 0 && generalBad.length === 0 ? true : r;
    });

    // 0.38.0 (AC-25): the open / close animations keep their classes and
    // durations — the settings drawer (xft-vwin in, xft-vclose 160ms out,
    // hidden after), Save hides it at once, the viewer removes itself after
    // its close animation, the panel slides on xft-open
    await ac('AC-25', 'open / close animations: xft-open on the panel, xft-vwin / xft-vclose on Settings with a 160ms hide, the viewer gone 160ms after close, Settings hidden after Save', async () => {
      const sv = () => ev(cdp, `(() => { const el = document.querySelector('#xft-panel .xft-settings'); return el ? { hidden: el.hidden, disp: getComputedStyle(el).display, cls: el.className, ui: typeof el.ui } : null; })()`);
      await ev(cdp, `window.__ui.headBtn('Close').click(); true`); await sleep(400);
      const closed = await ev(cdp, `(() => { const p = document.getElementById('xft-panel'); return { open: p.classList.contains('xft-open'), ui: typeof p.ui, disp: getComputedStyle(p).display }; })()`);
      await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`); await sleep(60);
      const opening = await ev(cdp, `document.getElementById('xft-panel').classList.contains('xft-open')`);
      await sleep(500);
      const s0 = await sv();
      await gear();
      await sleep(40);
      const s1 = await sv();
      await sleep(300);
      const s1b = await sv();
      // close: xft-vclose at once, hidden ~160ms later. Not gear(): its own 350ms wait would land after the hide
      await ev(cdp, `window.__ui.headBtn('Settings').click(); true`);
      await sleep(40);
      const s2 = await sv();
      await sleep(400);
      const s3 = await sv();
      await gear(); await sleep(300);
      await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-set-foot button')].find((b) => b.textContent.trim() === 'Save').click(); true`);
      const s4 = await sv(); // Save hides at once (no animation), as at base
      await sleep(400);
      const s5 = await sv();
      // the viewer: Close adds xft-vclose, the node is still there at 60ms, gone by 400ms
      await scrollBody(cdp, 0, 500);
      await ev(cdp, `window.__ui.click(window.__ui.mediaCells()[0]); true`); await sleep(500);
      const v0 = await ev(cdp, `(() => { const v = document.getElementById('xft-viewer'); return { ui: typeof v.ui, cls: v.className, win: v.classList.contains('xft-vwin') }; })()`);
      // Escape is the animated close (the Close button passes its click event
      // to closeViewer, which reads as `instant` — as at base)
      await ev(cdp, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true`); await sleep(30);
      const v1 = await ev(cdp, `(() => { const v = document.getElementById('xft-viewer'); return v ? { cls: v.className, close: v.classList.contains('xft-vclose') } : null; })()`);
      await sleep(60);
      const v2 = await ev(cdp, `!!document.getElementById('xft-viewer')`);
      await sleep(400);
      const v3 = await ev(cdp, `!!document.getElementById('xft-viewer')`);
      // the Close button: removed either way by 400ms (base: instant)
      await ev(cdp, `window.__ui.click(window.__ui.mediaCells()[0]); true`); await sleep(500);
      await ev(cdp, `[...document.querySelectorAll('#xft-viewer .xft-viewer-bar button')].pop().click(); true`); await sleep(400);
      const v4 = await ev(cdp, `!!document.getElementById('xft-viewer')`);
      const css = await ev(cdp, `[...document.styleSheets].flatMap((sh) => { try { return [...sh.cssRules]; } catch (e) { return []; } }).map((r) => r.cssText).filter((t) => /xft-vclose|xft-vwin|panel\\.xft-open/.test(t)).join(' | ')`);
      const bad = [];
      if (closed.open !== false || closed.ui !== 'function' || closed.disp === 'none') bad.push('panel closed ' + JSON.stringify(closed));
      if (opening !== true) bad.push('panel did not open on xft-open');
      if (!s0 || s0.hidden !== true || s0.disp !== 'none' || s0.ui !== 'function') bad.push('settings idle ' + JSON.stringify(s0));
      if (!s1 || s1.hidden !== false || s1.disp === 'none' || !/xft-vwin/.test(s1.cls) || /xft-vclose/.test(s1.cls)) bad.push('settings open ' + JSON.stringify(s1));
      if (!s1b || s1b.disp === 'none' || !/xft-vwin/.test(s1b.cls)) bad.push('settings open settled ' + JSON.stringify(s1b));
      if (!s2 || /xft-vwin/.test(s2.cls) || !/xft-vclose/.test(s2.cls) || s2.hidden !== false) bad.push('settings closing ' + JSON.stringify(s2));
      if (!s3 || s3.hidden !== true || s3.disp !== 'none' || s3.cls !== 'xft-settings') bad.push('settings closed ' + JSON.stringify(s3));
      if (!s4 || s4.hidden !== true || s4.disp !== 'none') bad.push('settings after Save ' + JSON.stringify(s4));
      if (!s5 || s5.hidden !== true || s5.disp !== 'none') bad.push('settings after Save settled ' + JSON.stringify(s5));
      if (!v0 || v0.ui !== 'function' || v0.win !== true) bad.push('viewer open ' + JSON.stringify(v0));
      if (!v1 || !v1.close || /xft-vwin/.test(v1.cls)) bad.push('viewer closing ' + JSON.stringify(v1));
      if (v2 !== true || v3 !== false || v4 !== false) bad.push('viewer removal timing: at 90ms ' + v2 + ', at 490ms ' + v3 + ', after the Close button ' + v4);
            if (!/#xft-viewer\.xft-vclose\s*\{[^}]*(?:xft-out[^}]*(?:(?:\.|0\.)16s|var\(--xft-dur-fast\))|(?:(?:\.|0\.)16s|var\(--xft-dur-fast\))[^}]*xft-out)/.test(css) || !/#xft-viewer\.xft-vwin\s*\{[^}]*(?:xft-pop[^}]*(?:(?:\.|0\.)2s|var\(--xft-dur-base\))|(?:(?:\.|0\.)2s|var\(--xft-dur-base\))[^}]*xft-pop)/.test(css) || !/#xft-panel\.xft-open\s*\{\s*transform:\s*translateX\(0(?:px)?\)/.test(css)) bad.push('animation rules: ' + css);
      return bad.length ? bad : true;
    });

    // ---------- US-002 (0.35.0): the three menus + the search box ----------
    await ac('AC-12b', 'Select offers All and None; User / Domain list checkboxes with an All and None pair; the filter button gets the active look', async () => {
      await ev(cdp, `window.__ui.tab('Links').click(); true`); await sleep(600);
      const r = await ev(cdp, `(() => {
        const sel = document.querySelector('#xft-panel .xft-selwrap');
        const selDisp = getComputedStyle(sel).display;
        const byLabel = (t) => [...document.querySelectorAll('#xft-panel .xft-linksbar:not(.xft-mediabar) .xft-filter')].find((m) => m.querySelector('.xft-menu-btn').textContent.trim() === t);
        const user = byLabel('User'), dom = byLabel('Domain');
        const userBtn = user.querySelector('.xft-menu-btn');
        userBtn.click();
        const pop = user.querySelector('.xft-fpop');
        const head = [...pop.querySelectorAll('.xft-fpop-head button')].map((b) => b.textContent);
        const boxes = [...pop.querySelectorAll('label input[type=checkbox]')];
        const rows = [...pop.querySelectorAll('label')].map((l) => l.querySelector('span').textContent + '=' + l.querySelector('span').title);
        const allChecked = boxes.every((b) => b.checked);
        const activeBefore = userBtn.classList.contains('xft-tab-active');
        boxes[0].click();
        const activeAfter = userBtn.classList.contains('xft-tab-active');
        const rowsNow = document.querySelectorAll('#xft-panel .xft-lrow').length;
        pop.querySelectorAll('.xft-fpop-head button')[0].click(); // All
        const activeBack = userBtn.classList.contains('xft-tab-active');
        const headLabels2 = [...pop.querySelectorAll('.xft-fpop-head button')].map((b) => b.textContent);
        pop.querySelectorAll('.xft-fpop-head button')[1].click(); // None
        const rowsNone = document.querySelectorAll('#xft-panel .xft-lrow').length;
        pop.querySelectorAll('.xft-fpop-head button')[0].click(); // back to All
        const rowsAll = document.querySelectorAll('#xft-panel .xft-lrow').length;
        const domBtn = dom.querySelector('.xft-menu-btn');
        domBtn.click();
        const domPop = dom.querySelector('.xft-fpop');
        const domHead = [...domPop.querySelectorAll('.xft-fpop-head button')].map((b) => b.textContent);
        const domBoxes = domPop.querySelectorAll('label input[type=checkbox]').length;
        const selPopBefore = !!sel.querySelector('.xft-fpop');
        return { selDisp, head, headLabels2, n: boxes.length, allChecked, activeBefore, activeAfter, rowsNow, activeBack, rowsNone, rowsAll, domHead, domBoxes, twoOpen: !!user.querySelector('.xft-fpop') && !!dom.querySelector('.xft-fpop'), selPopBefore };
      })()`);
      return r.selDisp === 'none' && JSON.stringify(r.head) === '["All","None"]' && JSON.stringify(r.domHead) === '["All","None"]' && r.n > 1 && r.domBoxes >= 1 && r.allChecked && !r.activeBefore && r.activeAfter && r.rowsNow < r.rowsAll && !r.activeBack && r.rowsNone === 0 && r.rowsAll > 0 && r.twoOpen === false && r.selPopBefore === false ? true : r;
    });
    await ac('AC-12c', 'links search box keeps its placeholder and 150ms debounce; model, language and context menus save on change', async () => {
      const ph = await ev(cdp, `document.querySelector('#xft-panel .xft-linksbar:not(.xft-mediabar) input[type=search]').getAttribute('placeholder')`);
      const inp = `document.querySelector('#xft-panel .xft-linksbar:not(.xft-mediabar) input[type=search]')`;
      const rows0 = await ev(cdp, `document.querySelectorAll('#xft-panel .xft-lrow').length`);
      // type a query: no render inside the debounce window, one render after it
      await ev(cdp, `(() => { ${inp}.value = 'ext.example/p1'; ${inp}.dispatchEvent(new Event('input')); window.__renderAt = null; window.__mo = new MutationObserver(() => { if (window.__renderAt === null) window.__renderAt = performance.now(); }); window.__mo.observe(document.querySelector('#xft-panel .xft-body'), { childList: true }); window.__t0 = performance.now(); return true; })()`);
      const early = await ev(cdp, `(async () => { await new Promise((r) => setTimeout(r, 60)); return document.querySelectorAll('#xft-panel .xft-lrow').length; })()`);
      await sleep(600);
      const r = await ev(cdp, `({ at: window.__renderAt === null ? null : Math.round(window.__renderAt - window.__t0), rows: document.querySelectorAll('#xft-panel .xft-lrow').length, urls: [...document.querySelectorAll('#xft-panel .xft-lrow .xft-lcell-link a')].map((a) => a.getAttribute('href')) })`);
      await ev(cdp, `(() => { ${inp}.value = ''; ${inp}.dispatchEvent(new Event('input')); return true; })()`);
      await sleep(600);
      const rowsBack = await ev(cdp, `document.querySelectorAll('#xft-panel .xft-lrow').length`);
      // the AI configuration menus: every pick is saved at once
      await ev(cdp, `window.__ui.tab('AI').click(); true`); await sleep(500);
      await ev(cdp, `[...document.querySelectorAll('#xft-panel button')].find((b) => b.textContent.trim() === 'AI settings').click(); true`); await sleep(500);
      const before = await ev(cdp, `JSON.parse(localStorage.getItem('xft_xfThreadTools:settings'))`);
      const texts0 = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-ai-cfg .xft-menu-btn')].map((b) => b.textContent.trim())`);
      // a language pick saves AND rebuilds the view (the draft is stashed); the config stays open
      const pickRow = (label, item) => ev(cdp, `(() => { const row = [...document.querySelectorAll('#xft-panel .xft-set-row')].find((r) => r.querySelector('span').textContent === ${JSON.stringify(label)}); const w = row.querySelector('.xft-menu'); w.querySelector('.xft-menu-btn').click(); const it = [...w.querySelectorAll('.xft-fpop button')].find((b) => b.textContent.trim() === ${JSON.stringify(item)}); if (!it) return false; it.click(); return !w.querySelector('.xft-fpop'); })()`);
      const p1 = await pickRow('Prompt language', 'Tiếng Việt');
      const s1 = await stored();
      const p2 = await pickRow('Context', '16k');
      const s2 = await stored();
      await ev(cdp, `window.__ui.tab('Media').click(); true`); await sleep(500);
      return ph === 'Search link or user…' && early === rows0 && r.at !== null && r.at >= 140 && r.rows < rows0 && r.urls.every((u) => /ext\.example\/p1/.test(u)) && rowsBack === rows0 && p1 && s1.aiLang === 'vi' && p2 && s2.aiCtxTokens === 16384 ? true : { ph, early, rows0, r, rowsBack, texts0, p1, s1: s1.aiLang, p2, s2: s2.aiCtxTokens };
    });

    await ac('AC-S2-1', 'zip holds exactly the selected items in list order', async () => {
      await ev(cdp, `(() => { window.__uiSaves.length = 0; const w = document.querySelector('#xft-panel .xft-selwrap'); w.querySelector('button').click(); [...w.querySelectorAll('.xft-fpop-head button')].pop().click(); return true; })()`); await sleep(200);
      await scrollBody(cdp, 0, 500);
      await ctrl(2); await ctrl(0); await ctrl(5); // clicked out of order on purpose
      const want = await ev(cdp, `[0,2,5].map((i) => window.__ui.mediaCells()[i].dataset.xftUrl.split('/').pop())`);
      await ev(cdp, `document.querySelector('#xft-panel .xft-dlbtn').click(); true`);
      let saves = [];
      for (let i = 0; i < 100; i++) { saves = await ev(cdp, `window.__uiSaves`); if (saves.length) break; await sleep(300); }
      // entry names carry a zero-padded list index ('001_<file>') — compare the file part
      const names = saves.length ? saves[0].entries.map((n) => n.split('/').pop().replace(/^\d+_/, '')) : [];
      return names.length === 3 && JSON.stringify(names) === JSON.stringify(want) ? true : { want, names };
    });
    // ---------- US-003 (0.36.0): dashboard strings + empty states ----------
    // the dashboard is recorded at every DOM mutation of the bar, so a
    // transient phase (the Zipping line) is captured however brief
    const dashRecord = () => ev(cdp, `(() => {
      window.__dashFrames = [];
      const q = (s) => document.querySelector('#xft-panel ' + s);
      const t = (el) => el ? el.textContent : null;
      const snap = () => window.__dashFrames.push({
        zip: q('.xft-dlbar').classList.contains('xft-dlzip'),
        name: t(q('.xft-dlname')), spd: t(q('.xft-dlspd')), pct: t(q('.xft-dlpct')), fill: q('.xft-dlprog > i').style.width,
        stats: [...document.querySelectorAll('#xft-panel .xft-dlstats > span')].map((s) => s.textContent + (s.querySelector('svg') ? '+' : '') + (s.className !== 'xft-text' ? '[' + s.className + ']' : '')),
        statsText: t(q('.xft-dlstats')), statsN: document.querySelectorAll('#xft-panel .xft-dlstats > span').length,
        rows: [...document.querySelectorAll('#xft-panel .xft-dlrow')].map((r) => [t(r.querySelector('.xft-dlrowname')), t(r.querySelector('.xft-dlrowpct')), r.querySelector('.xft-dlrowpct svg') ? 'svg' : '', t(r.querySelector('.xft-dlrowmeta')), r.classList.contains('xft-dlrow-bad') ? 'bad' : ''].join('|'))
      });
      window.__dashObs = new MutationObserver(snap);
      window.__dashObs.observe(q('.xft-dlbar'), { subtree: true, childList: true, characterData: true, attributes: true });
      snap();
      return true;
    })()`);
    const dashFrames = async () => { const f = await ev(cdp, `window.__dashFrames`); await ev(cdp, `window.__dashObs.disconnect(); true`); return f; };
    const dashText = () => ev(cdp, `(document.querySelector('#xft-panel .xft-dlstats')||{textContent:''}).textContent`);
    const dashClick = () => ev(cdp, `document.querySelector('#xft-panel .xft-dlbtn').click(); true`);
    await ac('AC-17b', 'bulk download: the dashboard shows the base strings (N/M files, icon counts, speed + ETA, Stopped —, Zipping, Saved)', async () => {
      // Select > None first: a live selection would narrow the run to it
      await ev(cdp, `(() => { const w = document.querySelector('#xft-panel .xft-selwrap'); w.querySelector('button').click(); [...w.querySelectorAll('.xft-fpop-head button')].pop().click(); return true; })()`); await sleep(300);
      await ev(cdp, `window.__uiSaves.length = 0; true`);
      // throttle the stub's plain fetch so the run lasts past the 3s ETA warm-up
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: 400 * 1024, uploadThroughput: 400 * 1024 });
      await dashRecord();
      // run 1: stopped mid-run -> 'Stopped — N/M files · X MB'
      await dashClick();
      await sleep(1500);
      await dashClick(); // the Download button IS the stop control while a run is live
      let st = '';
      for (let i = 0; i < 100; i++) { st = await dashText(); if (/^Stopped/.test(st)) break; await sleep(200); }
      // run 2: the full list to completion -> Zipping + Saved
      await dashClick();
      let fin = '';
      for (let i = 0; i < 400; i++) { fin = await dashText(); if (/^Saved/.test(fin)) break; await sleep(500); }
      await sleep(800);
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      const frames = await dashFrames();
      const some = (re, k) => frames.some((f) => re.test(f[k]));
      const stats = frames.flatMap((f) => f.stats);
      const rows = frames.flatMap((f) => f.rows);
      const got = {
        stopped: some(/^Stopped — \d+\/\d+ files( · \d+ failed)? · [\d.]+ MB$/, 'statsText'), zipping: some(/^Zipping \d+ files · [\d.]+ MB$/, 'statsText'), saved: some(/^Saved \d+\/\d+ files( · \d+ failed)? · [\d.]+ MB$/, 'statsText'),
        files: stats.some((s) => /^\d+\/\d+ files$/.test(s)), okIcon: stats.some((s) => /^\d+\+\[xft-dl-ok xft-text\]$/.test(s)), xIcon: stats.includes('+'),
        speed: some(/^[\d.]+ [KMGT]?B\/s/, 'spd'), eta: some(/ [KMGT]?B\/s · /, 'spd'), pct: some(/^\d+%$/, 'pct') && frames[frames.length - 1].pct === '100%',
        fill: frames.some((f) => f.fill !== '' && f.fill !== '0%') && frames[frames.length - 1].fill === '100%', zipCls: frames.some((f) => f.zip), statsN: frames.every((f) => f.statsN === 3),
        name: some(/\.zip$/, 'name'), rows: rows.some((r) => /\|(…|\d+%)\|.*\|[\d.]+ [KMGT]?B\/s( \d+s| \d+m \d+s)?\|?$/.test(r)), rowsDot: rows.some((r) => /\|…\|/), saves: (await ev(cdp, `window.__uiSaves.length`)) > 0
      };
      return Object.values(got).every(Boolean) ? true : { got, st, fin, n: frames.length, spds: [...new Set(frames.map((f) => f.spd))].slice(0, 12), sample: frames.slice(-3), rows: rows.slice(0, 6) };
    });
    await ac('AC-17c', 'empty states read as at base: the Links filter miss and the AI tab', async () => {
      await ev(cdp, `window.__ui.tab('Links').click(); true`); await sleep(400);
      const rows0 = await ev(cdp, `document.querySelectorAll('#xft-panel .xft-lrow').length`);
      const typeSearch = (v) => ev(cdp, `(() => { const i = document.querySelector('#xft-panel .xft-linksbar:not(.xft-mediabar) input[type=search]'); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await typeSearch('zzzz-no-such-link');
      await sleep(500);
      const a = await ev(cdp, `(() => { const e = document.querySelector('#xft-panel .xft-body .xft-empty'); return e ? { text: e.textContent, own: [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join(''), cls: e.className, kids: e.childNodes.length, tag: e.tagName, span: e.firstChild.className } : null; })()`);
      await typeSearch('');
      await sleep(500);
      const rows1 = await ev(cdp, `document.querySelectorAll('#xft-panel .xft-lrow').length`);
      await ev(cdp, `window.__ui.tab('AI').click(); true`); await sleep(500);
      const b = await ev(cdp, `(() => { const e = document.querySelector('#xft-panel .xft-ai-empty'); return e ? { text: e.textContent, cls: e.className, tag: e.tagName, kids: e.childNodes.length } : null; })()`);
      await ev(cdp, `window.__ui.tab('Media').click(); true`); await sleep(500);
      return rows0 > 0 && a && a.text === 'No links match your search or filters.' && a.own === '' && a.cls === 'xft-empty' && a.kids === 1 && a.tag === 'DIV' && /xft-text/.test(a.span) && rows1 === rows0
        && b && b.text === 'Set the Base URL and press Test (AI settings) to load your Ollama models.' && b.cls === 'xft-empty xft-ai-empty' && b.tag === 'DIV' && b.kids === 1 ? true : { rows0, a, rows1, b };
    });
    // ---------- US-005: album header identity ----------
    await ev(cdp, `window.__uiErrors = window.__uiJSErrors.length; true`);
    await ev(cdp, `window.__ui.subtab('album').click(); true`); await sleep(1500);
    await ac('AC-S2-9', 'album header renders with the letter fallback when the favicon fails', async () => {
      const jsErrs = await ev(cdp, `window.__uiJSErrors.length`);
      const r = await ev(cdp, `(() => { const h = document.querySelector('#xft-panel .xft-ghead.xft-galbum'); if (!h) return { missing: true, heads: [...document.querySelectorAll('#xft-panel .xft-ghead')].map((x) => x.className) }; const ic = h.querySelector('.xft-gicon'), a = h.querySelector('a.xft-glabel'); return { iconText: ic.textContent, iconImgs: ic.querySelectorAll('img').length, href: a.getAttribute('href'), target: a.target, name: a.textContent, count: (h.querySelector('.xft-gcount')||{}).textContent, btn: (h.querySelector('.xft-dlhead')||{}).textContent, errors: window.__uiErrors }; })()`);
      return r.iconText === '1' && r.iconImgs === 0 && r.target === '_blank' && /^127\.0\.0\.1:\d+ · album$/.test(r.name) && r.count === '3' && r.btn === 'Download album' && r.errors === jsErrs ? true : { r, jsErrs };
    });
    await ac('album-child caption', 'album children read n / total', async () => {
      const labs = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-cell-label')].map((e) => e.textContent)`);
      return JSON.stringify(labs) === JSON.stringify(['1 / 3', '2 / 3', '3 / 3']) ? true : labs;
    });
    await ac('AC-S2-10', 'album header button zips exactly that album with one argument', async () => {
      await ev(cdp, `window.__uiSaves.length = 0; document.querySelector('#xft-panel .xft-dlhead').click(); true`);
      let saves = [];
      for (let i = 0; i < 120 && !saves.length; i++) { saves = await ev(cdp, `window.__uiSaves`); if (!saves.length) await sleep(300); }
      const s = saves[0] || {};
      return /^127\.0\.0\.1_\d+ · album\.zip$/.test(s.name || '') && (s.entries || []).length === 3 ? true : s;
    });
    // ---------- US-004 (0.37.0): the tile is a uiMediaFrame (AC-21) ----------
    // a healthy tile keeps exactly the base child count; the stalled and
    // broken captions are real text nodes in an overlay that comes and goes
    // with the state, and their look is the one the CSS ::after had
    const cellShape = (cdp, re) => ev(cdp, `(() => { const c = [...document.querySelectorAll('#xft-panel .xft-cell[data-xft-url]')].find((x) => ${re}.test(x.dataset.xftUrl)); return c ? { n: c.childNodes.length, kids: [...c.childNodes].map((k) => k.nodeType === 3 ? '#text' : k.tagName + (k.className ? '.' + k.className.split(' ').slice(0, 2).join('.') : '')).join('|'), frame: typeof c.ui === 'function', state: c.ui ? c.ui().state : null, cls: c.className, row: c.parentNode.className.split(' ')[0] } : null; })()`);
    await ac('album-child tile', 'an album child is a frame with exactly the base child nodes (4: thumb, caption, checkbox, A badge) and no wrapper', async () => {
      const r = await cellShape(cdp, '/\\/f\\/slug901$/');
      return r && r.n === 4 && r.frame && r.state === null && r.row === 'xft-vrow' && r.kids === 'DIV.xft-vtile|SPAN.xft-cell-label.xft-text|INPUT.xft-selbox|SPAN.xft-cell-badge.xft-badge-album' ? true : r;
    });
    await scrollBody(cdp, 0, 500);
    await ac('AC-22', 'the album header is a uiGroupHeader and its favicon box a uiIconBox with the letter fallback', async () => {
      const h = await ev(cdp, `(() => { const h = document.querySelector('#xft-panel .xft-ghead.xft-galbum'); if (!h || typeof h.ui !== 'function') return { missing: true, heads: [...document.querySelectorAll('#xft-panel .xft-ghead')].map((x) => x.className) }; const ic = h.querySelector('.xft-gicon'); return { href: h.ui().href, label: h.querySelector('.xft-glabel').textContent, count: h.ui().count, icon: h.ui().icon, sub: h.ui().sub, fallback: ic.textContent, imgs: ic.querySelectorAll('img').length, jump: typeof h.ui().onJump === 'function', title: h.getAttribute('title'), btn: (h.querySelector('.xft-dlhead') || {}).textContent }; })()`);
      return typeof h === 'object' && !h.missing && /^http.+\/a\/ab12$/.test(h.href) && h.icon === h.href && /· album$/.test(h.label) && h.count === '3' && h.sub === false && h.fallback === '1' && h.imgs === 0 && h.jump === false && h.title === null && h.btn === 'Download album' ? true : h;
    });
    await ev(cdp, `window.__ui.subtab('all').click(); true`); await sleep(800);
    await scrollBody(cdp, 0, 500);

    // ---------- US-004 (0.37.0): the tile is a uiMediaFrame (AC-21) ----------
    // a healthy tile keeps exactly the base child count; the stalled and
    // broken captions are real text nodes in an overlay that comes and goes
    // with the state, and their look is the one the CSS ::after had
    const overlayLook = (cdp, sel) => ev(cdp, `(() => {
      const c = [...document.querySelectorAll('#xft-panel .xft-cell[data-xft-url]')].find((x) => ${sel}.test(x.dataset.xftUrl));
      const note = c.querySelector('.xft-frame-note'); if (!note) return { note: null, n: c.childNodes.length };
      const span = note.firstChild, cs = getComputedStyle(note), ss = getComputedStyle(span);
      const cr = c.getBoundingClientRect(), nr = note.getBoundingClientRect();
      return { text: note.textContent, tn: span.firstChild.nodeType, ownText: [...note.childNodes].filter((k) => k.nodeType === 3).length, n: c.childNodes.length, bg: cs.backgroundColor, color: ss.color, size: ss.fontSize, weight: ss.fontWeight, dx: Math.round((nr.left + nr.width / 2) - (cr.left + cr.width / 2)), dy: Math.round((nr.top + nr.height / 2) - (cr.top + cr.height / 2)), last: c.lastChild === note, disp: cs.display, cls: c.className, state: c.ui().state };
    })()`);
    await ac('AC-21a', 'healthy tiles keep the base child count (0.36.0: image 3, video 4) — no wrapper, frame on the cell', async () => {
      const img = await cellShape(cdp, '/\\.png$/');
      const vid = await cellShape(cdp, '/clip1\\.mp4$/');
      const okImg = img && img.n === 3 && img.frame && img.state === null && img.row === 'xft-vrow' && img.kids === 'IMG.xft-ok|SPAN.xft-cell-label.xft-text|INPUT.xft-selbox';
      const okVid = vid && vid.n === 4 && vid.frame && vid.row === 'xft-vrow' && vid.kids === 'DIV.xft-vtile|SPAN.xft-cell-label.xft-text|INPUT.xft-selbox|SPAN.xft-cell-badge.xft-badge';
      return okImg && okVid ? true : { img, vid };
    });
    await ac('AC-21b', 'stalled and broken captions are text nodes in the frame overlay (not CSS content), look as the ::after did, and leave on recovery', async () => {
      const sel = '/\\.png$/';
      await ev(cdp, `(() => { const c = [...document.querySelectorAll('#xft-panel .xft-cell[data-xft-url]')].find((x) => ${sel}.test(x.dataset.xftUrl)); c.ui({ state: 'stalled' }); return true; })()`); await sleep(100);
      const s = await overlayLook(cdp, sel);
      await ev(cdp, `(() => { const c = [...document.querySelectorAll('#xft-panel .xft-cell[data-xft-url]')].find((x) => ${sel}.test(x.dataset.xftUrl)); c.ui({ state: 'broken' }); return true; })()`); await sleep(100);
      const b = await overlayLook(cdp, sel);
      await ev(cdp, `(() => { const c = [...document.querySelectorAll('#xft-panel .xft-cell[data-xft-url]')].find((x) => ${sel}.test(x.dataset.xftUrl)); c.ui({ state: 'ok' }); return true; })()`); await sleep(100);
      const back = await cellShape(cdp, sel);
      const bad = [];
      if (!s.text) return { s, b, back };
      for (const [o, text] of [[s, 'retrying'], [b, 'broken link']]) {
        if (o.text !== text || o.tn !== 3 || o.ownText !== 0 || o.n !== 4 || o.bg === 'rgba(0, 0, 0, 0)' || o.size !== '11px' || o.weight !== '600' || o.disp !== 'flex' || !o.last || Math.abs(o.dx) > 1 || Math.abs(o.dy) > 1) bad.push(JSON.stringify(o));
      }
      if (s.bg === b.bg) bad.push('stalled and broken overlays must differ in tone');
      if (!/xft-stalled/.test(s.cls) || !/xft-broken/.test(b.cls) || /xft-stalled/.test(b.cls) || s.state !== 'stalled' || b.state !== 'broken') bad.push('state classes ' + s.cls + ' / ' + b.cls);
      if (!back || back.n !== 3 || back.state !== null || back.cls !== 'xft-cell xft-frame') bad.push('recovery ' + JSON.stringify(back));
      return bad.length ? bad : true;
    });
    await ac('AC-21c', 'a video tile too: the broken overlay sits over the play badge and leaves no node', async () => {
      const sel = '/clip1\\.mp4$/';
      await ev(cdp, `(() => { const c = [...document.querySelectorAll('#xft-panel .xft-cell[data-xft-url]')].find((x) => ${sel}.test(x.dataset.xftUrl)); c.ui({ state: 'broken' }); return true; })()`); await sleep(100);
      const b = await overlayLook(cdp, sel);
      await ev(cdp, `(() => { const c = [...document.querySelectorAll('#xft-panel .xft-cell[data-xft-url]')].find((x) => ${sel}.test(x.dataset.xftUrl)); c.ui({ state: 'ok' }); return true; })()`); await sleep(100);
      const back = await cellShape(cdp, sel);
      return b.text === 'broken link' && b.n === 5 && b.last && b.bg !== 'rgba(0, 0, 0, 0)' && back.n === 4 && back.cls === 'xft-cell xft-frame' ? true : { b, back };
    });
    // (SPEC-07) the stalled/broken frame note must be readable on every frame
    // host, not only the grid tile: viewer slot, filmstrip thumb, embed host
    const noteLook = (expr) => ev(cdp, `(() => {
      const f = ${expr}; if (!f) return { missing: true };
      const n = f.querySelector('.xft-frame-note');
      if (!n) return { missingNote: true, cls: f.className, kids: f.childNodes.length };
      const cs = getComputedStyle(n), fr = f.getBoundingClientRect(), nr = n.getBoundingClientRect();
      const span = n.firstChild;
      const ss = span ? getComputedStyle(span) : null;
      return { text: n.textContent, disp: cs.display, pos: cs.position, z: cs.zIndex, bg: cs.backgroundColor, color: ss ? ss.color : cs.color, size: ss ? ss.fontSize : '', weight: ss ? ss.fontWeight : '', w: Math.round(nr.width), h: Math.round(nr.height), within: nr.width > 0 && nr.height > 0 && nr.left >= fr.left - 1 && nr.right <= fr.right + 1 && nr.top >= fr.top - 1 && nr.bottom <= fr.bottom + 1, dx: Math.round((nr.left + nr.width / 2) - (fr.left + fr.width / 2)), dy: Math.round((nr.top + nr.height / 2) - (fr.top + fr.height / 2)), fop: getComputedStyle(f).opacity, cls: f.className, kids: f.childNodes.length, last: f.lastChild === n };
    })()`);
    await ac('AC-21d', 'frame notes render readably inside viewer slot, filmstrip thumb and embed host (stalled / broken), and leave no node when healthy', async () => {
      const bad = [];
      const valid = (o, text, label) => {
        if (!o || o.missing || o.missingNote) { bad.push(label + ' missing note ' + JSON.stringify(o)); return; }
        if (o.text !== text) bad.push(label + ' text ' + o.text);
        if (o.disp !== 'flex' || o.pos !== 'absolute') bad.push(label + ' layout ' + o.disp + '/' + o.pos);
        if (!o.within || Math.abs(o.dx) > 1 || Math.abs(o.dy) > 1) bad.push(label + ' box ' + JSON.stringify({ within: o.within, dx: o.dx, dy: o.dy, w: o.w, h: o.h }));
        if (o.bg === 'rgba(0, 0, 0, 0)') bad.push(label + ' transparent bg');
        if (!o.last || o.kids < 1) bad.push(label + ' note not last ' + o.kids);
        if (o.fop !== '1') bad.push(label + ' frame dimmed ' + o.fop);
      };
      await scrollBody(cdp, 0, 500);
      await ev(cdp, `window.__ui.click(window.__ui.mediaCells()[0]); true`); await sleep(700);
      const healthy = await ev(cdp, `(() => { const v = document.getElementById('xft-viewer'); const slot = v && v.querySelector('.xft-vslot'); const th = v && v.querySelector('.xft-vthumb'); return { viewer: !!v, slotKids: slot ? slot.childNodes.length : -1, thKids: th ? th.childNodes.length : -1, thumbs: v ? v.querySelectorAll('.xft-vthumb').length : 0, notes: v ? v.querySelectorAll('.xft-frame-note').length : -1 }; })()`);
      if (!healthy.viewer || healthy.slotKids < 1 || healthy.thumbs < 1 || healthy.notes !== 0) bad.push('healthy viewer note state ' + JSON.stringify(healthy));
      // filmstrip thumb: broken, stalled, then back to ok
      await ev(cdp, `(() => { document.querySelector('#xft-viewer .xft-vthumb').ui({ state: 'broken' }); return true; })()`); await sleep(120);
      valid(await noteLook(`document.querySelector('#xft-viewer .xft-vthumb')`), 'broken link', 'thumb broken');
      await ev(cdp, `(() => { document.querySelector('#xft-viewer .xft-vthumb').ui({ state: 'stalled' }); return true; })()`); await sleep(120);
      const thStalled = await noteLook(`document.querySelector('#xft-viewer .xft-vthumb')`);
      valid(thStalled, 'retrying', 'thumb stalled');
      await ev(cdp, `(() => { document.querySelector('#xft-viewer .xft-vthumb').ui({ state: 'ok' }); return true; })()`); await sleep(120);
      const thBack = await ev(cdp, `(() => { const th = document.querySelector('#xft-viewer .xft-vthumb'); return { kids: th.childNodes.length, notes: th.querySelectorAll('.xft-frame-note').length, cls: th.className }; })()`);
      if (thBack.kids !== healthy.thKids || thBack.notes !== 0 || /xft-(stalled|broken)/.test(thBack.cls)) bad.push('thumb recovery ' + JSON.stringify(thBack));
      // viewer slot: broken, stalled, then back to ok
      await ev(cdp, `(() => { document.querySelector('#xft-viewer .xft-vslot').ui({ state: 'broken' }); return true; })()`); await sleep(120);
      valid(await noteLook(`document.querySelector('#xft-viewer .xft-vslot')`), 'broken link', 'slot broken');
      await ev(cdp, `(() => { document.querySelector('#xft-viewer .xft-vslot').ui({ state: 'stalled' }); return true; })()`); await sleep(120);
      valid(await noteLook(`document.querySelector('#xft-viewer .xft-vslot')`), 'retrying', 'slot stalled');
      await ev(cdp, `(() => { document.querySelector('#xft-viewer .xft-vslot').ui({ state: 'ok' }); return true; })()`); await sleep(120);
      const slBack = await ev(cdp, `(() => { const sl = document.querySelector('#xft-viewer .xft-vslot'); return { kids: sl.childNodes.length, notes: sl.querySelectorAll('.xft-frame-note').length, cls: sl.className }; })()`);
      if (slBack.kids !== healthy.slotKids || slBack.notes !== 0 || /xft-(stalled|broken)/.test(slBack.cls)) bad.push('slot recovery ' + JSON.stringify(slBack));
      // embed host: a frame in the viewer
      await ev(cdp, `(() => { const U = window.__XFT_UI_FOR_TESTS; const em = U.uiMediaFrame({ className: 'xft-embed-host', state: 'stalled' }); window.__em = em; document.getElementById('xft-viewer').appendChild(em); return true; })()`); await sleep(120);
      const emStalled = await noteLook(`window.__em`);
      valid(emStalled, 'retrying', 'embed stalled');
      await ev(cdp, `(() => { window.__em.ui({ state: 'broken' }); return true; })()`); await sleep(120);
      const emBroken = await noteLook(`window.__em`);
      valid(emBroken, 'broken link', 'embed broken');
      if (emStalled.bg === emBroken.bg) bad.push('embed stalled/broken note tones equal');
      await ev(cdp, `(() => { window.__em.ui({ state: 'ok' }); return true; })()`); await sleep(100);
      const emBack = await ev(cdp, `(() => { const em = window.__em; const r = { kids: em.childNodes.length, notes: em.querySelectorAll('.xft-frame-note').length, cls: em.className }; em.remove(); return r; })()`);
      if (emBack.kids !== 0 || emBack.notes !== 0 || /xft-(stalled|broken)/.test(emBack.cls)) bad.push('embed recovery ' + JSON.stringify(emBack));
      await ev(cdp, `(() => { const bs = [...document.querySelectorAll('#xft-viewer .xft-viewer-bar button')]; bs[bs.length - 1].click(); return true; })()`); await sleep(450);
      return bad.length ? bad : true;
    });
    await ac('AC-21e', 'viewer closes on backdrop, stage letterbox and slot background; image clicks close; video clicks keep controls; bar, thumb and Esc behave', async () => {
      const bad = [];
      const gone = async () => { await sleep(450); return !(await ev(cdp, `!!document.getElementById('xft-viewer')`)); };
      const openImage = async () => { await ev(cdp, `window.__ui.click(window.__ui.mediaCells()[0]); true`); await sleep(600); };
      await scrollBody(cdp, 0, 400);
      // backdrop: a real point beside the bar (the viewer itself)
      await openImage();
      const bd = await ev(cdp, `(() => { const v = document.getElementById('xft-viewer'); const bar = v.querySelector('.xft-viewer-bar').getBoundingClientRect(); const el = document.elementFromPoint(Math.min(innerWidth - 5, bar.right + 40), bar.top + bar.height / 2); return { isViewer: el === v, cls: el ? el.className : null }; })()`);
      if (!bd.isViewer) bad.push('backdrop probe ' + JSON.stringify(bd));
      await ev(cdp, `(() => { const v = document.getElementById('xft-viewer'); const bar = v.querySelector('.xft-viewer-bar').getBoundingClientRect(); const el = document.elementFromPoint(Math.min(innerWidth - 5, bar.right + 40), bar.top + bar.height / 2); window.__ui.click(el); return true; })()`);
      if (!(await gone())) bad.push('backdrop click did not close');
      // stage letterbox: a real point inside the stage but outside the slot
      await openImage();
      const lb = await ev(cdp, `(() => { const v = document.getElementById('xft-viewer'); const stage = v.querySelector('.xft-vstage'); const slot = v.querySelector('.xft-vslot'); if (!stage || !slot) return { missing: true }; const sr = stage.getBoundingClientRect(), lr = slot.getBoundingClientRect(); const x = Math.max(1, lr.left - 12), y = sr.top + sr.height / 2; const el = document.elementFromPoint(x, y); return { isStage: el === stage, cls: el ? el.className : null, gap: Math.round(lr.left - sr.left) }; })()`);
      if (!lb.isStage) bad.push('stage letterbox probe ' + JSON.stringify(lb));
      await ev(cdp, `(() => { window.__ui.click(document.querySelector('#xft-viewer .xft-vstage')); return true; })()`);
      if (!(await gone())) bad.push('stage letterbox click did not close');
      // slot background (image viewer)
      await openImage();
      await ev(cdp, `(() => { window.__ui.click(document.querySelector('#xft-viewer .xft-vslot')); return true; })()`);
      if (!(await gone())) bad.push('slot background click did not close');
      // the image itself still closes
      await openImage();
      const imgOk = await ev(cdp, `(() => { const im = document.querySelector('#xft-viewer .xft-vslot img'); if (!im) return false; window.__ui.click(im); return true; })()`);
      if (!imgOk || !(await gone())) bad.push('image click did not close');
      // bar and filmstrip thumb clicks do not close
      await openImage();
      await ev(cdp, `(() => { window.__ui.click(document.querySelector('#xft-viewer .xft-viewer-bar')); return true; })()`); await sleep(350);
      if (!(await ev(cdp, `!!document.getElementById('xft-viewer')`))) bad.push('bar click closed the viewer');
      const thOk = await ev(cdp, `(() => { const th = document.querySelector('#xft-viewer .xft-vthumb-active'); if (!th) return false; window.__ui.click(th); return true; })()`); await sleep(500);
      if (!thOk || !(await ev(cdp, `!!document.getElementById('xft-viewer')`))) bad.push('thumb click closed the viewer');
      await ev(cdp, `(() => { const bs = [...document.querySelectorAll('#xft-viewer .xft-viewer-bar button')]; bs[bs.length - 1].click(); return true; })()`); await sleep(450);
      // video: clicks on the <video> keep the viewer open (native controls); slot background closes
      await scrollBody(cdp, 0, 400);
      const vidOpen = await ev(cdp, `(() => { const c = [...document.querySelectorAll('#xft-panel .xft-cell[data-xft-url]')].find((x) => /clip1\\.mp4$/.test(x.dataset.xftUrl)); if (!c) return false; window.__ui.click(c); return true; })()`);
      if (!vidOpen) bad.push('no video tile to open');
      else {
        await sleep(800);
        const vs = await ev(cdp, `(() => { const v = document.getElementById('xft-viewer'); if (!v) return null; const vid = v.querySelector('.xft-vslot video'); return { video: !!vid, controls: !!(vid && vid.controls), slot: !!v.querySelector('.xft-vslot') }; })()`);
        if (!vs || !vs.video || !vs.controls || !vs.slot) bad.push('video viewer shape ' + JSON.stringify(vs));
        else {
          await ev(cdp, `(() => { window.__ui.click(document.querySelector('#xft-viewer .xft-vslot video')); return true; })()`); await sleep(350);
          if (!(await ev(cdp, `!!document.getElementById('xft-viewer')`))) bad.push('video click closed the viewer');
          await ev(cdp, `(() => { window.__ui.click(document.querySelector('#xft-viewer .xft-vslot')); return true; })()`);
          if (!(await gone())) bad.push('video slot background click did not close');
        }
      }
      // Esc still closes
      await openImage();
      await ev(cdp, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
      if (!(await gone())) bad.push('Esc did not close');
      // opening the video item's viewer probes its page URL and marks the
      // fixture item broken for the session; Refresh clears that state so the
      // later hover/filter checks still see the video tile
      await ev(cdp, `window.__ui.headBtn('Refresh').click(); true`);
      await waitFetched(cdp, 600);
      return bad.length ? bad : true;
    });
    await ac('AC-22b', 'link rows are uiLinkRow: the anchor, its tooltip and the favicon slot come from the row; only a post\'s first row carries the label cell', async () => {
      await ev(cdp, `window.__ui.tab('Links').click(); true`); await sleep(900);
      const l = await ev(cdp, `(() => { const rows = [...document.querySelectorAll('#xft-panel .xft-lrow')]; const r = rows[0], a = r.querySelector('.xft-lcell-link a'); const li = r.querySelector('.xft-lico'); const anyImg = rows.map((x) => x.querySelector('.xft-lico')).find(Boolean); return { rows: rows.length, frames: rows.filter((x) => typeof x.ui === 'function').length, href: r.ui().href, label: r.ui().label, icon: r.ui().icon, aText: a.textContent, aHref: a.getAttribute('href'), title: a.getAttribute('title'), lico: li ? li.className + '|' + li.getAttribute('width') : null, anyImg: anyImg ? anyImg.className + '|' + anyImg.getAttribute('width') : null, note: r.firstChild.className, first: r.className, firstRows: rows.filter((x) => x.classList.contains('xft-lrow-first')).length, others: rows.filter((x) => !x.classList.contains('xft-lrow-first')), bad: rows.filter((x) => { const f = x.classList.contains('xft-lrow-first'); return f ? x.childNodes.length !== 2 || x.firstChild.className !== 'xft-lcell-label' || !x.ui().note || x.firstChild.getAttribute('title').indexOf('jump to post') < 0 : !/^xft-lrow( |$)/.test(x.className) || /xft-lrow-first/.test(x.className) || x.childNodes.length !== 2 || x.firstChild.className !== '' || x.firstChild.childNodes.length !== 0 || x.ui().note !== null || x.ui().spacer !== true; }).length }; })()`);
      await ev(cdp, `window.__ui.tab('Media').click(); true`); await sleep(900);
      await scrollBody(cdp, 0, 500);
      return l.rows > 0 && l.frames === l.rows && l.bad === 0 && l.firstRows > 0 && l.href === l.aHref && l.label === l.aText && l.title === l.href && l.icon === new URL('/favicon.ico', l.aHref).href && (l.lico === null || l.lico === 'xft-lico xft-iconbox|14') && l.note === 'xft-lcell-label' && l.first === 'xft-lrow xft-lrow-first' && (l.anyImg === null || l.anyImg === 'xft-lico xft-iconbox|14') ? true : l;
    });

    // ---------- US-006: readability ----------
    const contrast = async () => {
      const calc = `(() => {
        // resolve computed colours through a 1x1 canvas: computed strings
        // come back in several notations (rgb(), color(srgb)), pixels do not
        const cv = document.createElement('canvas'); cv.width = cv.height = 1;
        const cx = cv.getContext('2d', { willReadFrequently: true });
        const px = (css) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = css; cx.fillRect(0, 0, 1, 1); return [...cx.getImageData(0, 0, 1, 1).data]; };
        const lum = (r, g, b) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
        const el = document.querySelector('#xft-panel .xft-cell-label');
        const fg = px(getComputedStyle(el).color), bg = px(getComputedStyle(el).backgroundColor);
        const a = bg[3] / 255;
        // worst case: the strip sits over a pure-white image
        const over = bg.slice(0, 3).map((c) => c * a + 255 * (1 - a));
        const l1 = lum(...fg.slice(0, 3)), l2 = lum(...over);
        return { ratio: Math.round((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05) * 100) / 100, alpha: a };
      })()`;
      const light = await ev(cdp, calc);
      await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }); await sleep(300);
      const dark = await ev(cdp, calc);
      await cdp.send('Emulation.setEmulatedMedia', { features: [] }); await sleep(300);
      return { light, dark };
    };
    await ac('AC-S3-1', 'tile caption contrast >= 4.5:1 over a white image, light and dark', async () => {
      const r = await contrast();
      return r.light.ratio >= 4.5 && r.dark.ratio >= 4.5 ? true : r;
    });
    await ac('tile caption text', 'caption shows the file name when readable, else #pos', async () => {
      const labs = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-cell:not(.xft-album)')].slice(0, 12).map((c) => [c.dataset.xftUrl.split('/').pop(), (c.querySelector('.xft-cell-label')||{}).textContent])`);
      const want = (u) => (/^(\d+)\.png$/.test(u) ? '#' : /^anim\.gif$/.test(u) ? 'anim' : /^clip1\.mp4$/.test(u) ? 'clip1' : '??');
      const bad = labs.filter(([u, l]) => !l || !l.startsWith(want(u)));
      return labs.length === 12 && bad.length === 0 ? true : { labs, bad };
    });
    await ac('AC-S3-2', 'hovering a video tile issues zero new requests', async () => {
      const pos = await ev(cdp, `(() => { const c = [...document.querySelectorAll('#xft-panel .xft-cell')].find((x) => /clip1\.mp4$/.test(x.dataset.xftUrl)); if (!c) return null; c.scrollIntoView({ block: 'center' }); const r = c.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, badge: getComputedStyle(c.querySelector('.xft-cell-badge')).width }; })()`);
      if (!pos) return 'no video tile rendered';
      await sleep(900);
      await fx.reset();
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y });
      await sleep(1500);
      const s = await fx.stats();
      const bad = Object.entries(s).filter(([u]) => /clip1|\/v\//.test(u));
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
      return Object.keys(s).length === 0 && pos.badge === '32px' ? true : { hits: s, badge: pos.badge };
    });
    await ac('AC-S3-3', 'links rows: every row has a copy button (+favicon when the site has one); Copy shows Copied', async () => {
      // favicons are lazy: how many have been REQUESTED after a fixed wait is
      // timing-dependent (measured at 0.33.1 and 0.34.0 alike: 66 requested and
      // removed after their error, 35 still pending), so a later count proves
      // nothing. Counted at INSERTION time instead: every row must arrive with
      // its favicon element (what happens to it afterwards is the site's call).
      const favSeen = () => ev(cdp, `window.__uiFavSeen || 0`);
      await ev(cdp, `(() => { window.__uiFavSeen = 0; const mo = new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) { if (n.nodeType !== 1) continue; const rows = n.matches('.xft-lrow') ? [n] : [...n.querySelectorAll('.xft-lrow')]; for (const r of rows) if (r.querySelector('.xft-lico')) window.__uiFavSeen++; } }); mo.observe(document.querySelector('#xft-panel .xft-body'), { childList: true, subtree: true }); return true; })()`);
      await ev(cdp, `window.__ui.tab('Links').click(); true`); await sleep(900);
      const r = await ev(cdp, `({ rows: document.querySelectorAll('#xft-panel .xft-lrow').length, copy: document.querySelectorAll('#xft-panel .xft-lrow .xft-lcopy').length })`);
      if (r.copy === 0) return r;
      await ev(cdp, `document.querySelector('#xft-panel .xft-lrow .xft-lcopy').click(); true`); await sleep(150);
      const shown = await ev(cdp, `document.querySelector('#xft-panel .xft-lrow .xft-lcopy').textContent`);
      const copied = await ev(cdp, `(window.__uiCopied || [])[0]`);
      const firstHref = await ev(cdp, `document.querySelector('#xft-panel .xft-lrow .xft-lcell-link a').getAttribute('href')`);
      await sleep(1400);
      const back = await ev(cdp, `document.querySelector('#xft-panel .xft-lrow .xft-lcopy').textContent`);
      await ev(cdp, `window.__ui.tab('Media').click(); true`); await sleep(900);
      const fav = await favSeen();
      // 101 rows = the 100 post links + the dual-listed album link; each arrives with a favicon element
      return r.rows === 101 && r.copy === 101 && fav === 101 && shown === 'Copied' && copied === firstHref && back === 'Copy' ? true : { r, fav, shown, copied, firstHref, back };
    });
    await ac('AC-S3-4', 'jump buttons: each hidden within 400px of its end of the list', async () => {
      const disp = (i) => ev(cdp, `getComputedStyle(document.querySelectorAll('#xft-panel .xft-jumpbtn')[${i}]).display`);
      await scrollBody(cdp, 0, 400);
      const top0 = await disp(0), bot0 = await disp(1);
      await scrollBody(cdp, 1000, 500);
      const top1 = await disp(0), bot1 = await disp(1);
      const size = await ev(cdp, `document.querySelectorAll('#xft-panel .xft-jumpbtn')[1].getBoundingClientRect().width`);
      await ev(cdp, `(() => { const b = document.querySelector('#xft-panel .xft-body'); b.scrollTop = b.scrollHeight; return true; })()`); await sleep(500);
      const topEnd = await disp(0), botEnd = await disp(1);
      await scrollBody(cdp, 0, 500);
      return top0 === 'none' && bot0 !== 'none' && top1 !== 'none' && bot1 !== 'none' && topEnd !== 'none' && botEnd === 'none' && size === 32 ? true : { top0, bot0, top1, bot1, topEnd, botEnd, size };
    });
    // 0.34 (AC-4): the jump buttons are floating uiButtons, children of the
    // panel next to the body (the body wipes its children on every render),
    // anchored 14px in from the panel's right edge; 14px up from its bottom
    // for 'Go to bottom' and 14 + 38 (floatOffset) for 'Go to top'
    await ac('AC-4', 'jump buttons: floating uiButtons in the panel (no wrapper), at their Soft Studio corners', async () => {
      await scrollBody(cdp, 1000, 500);
      const r = await ev(cdp, `(() => {
        const panel = document.getElementById('xft-panel').getBoundingClientRect();
        const btns = [...document.querySelectorAll('#xft-panel .xft-jumpbtn')];
        const body = document.querySelector('#xft-panel .xft-body');
        const panelEl = document.getElementById('xft-panel');
        const box = (b) => { const r = b.getBoundingClientRect(); return { right: Math.round(panel.right - r.right), bottom: Math.round(panel.bottom - r.bottom), w: Math.round(r.width), h: Math.round(r.height), disp: getComputedStyle(b).display }; };
        const byTitle = (t) => btns.find((b) => b.title === t);
        return {
          wrapper: !!document.querySelector('.xft-jumps'),
          n: btns.length,
          parent: btns.map((b) => b.parentElement === panelEl && !body.contains(b)),
          floats: btns.map((b) => b.getAttribute('data-xft-float')),
          pos: getComputedStyle(btns[0]).position,
          top: box(byTitle('Go to top')), bottom: box(byTitle('Go to bottom')),
          visibleText: btns.map((b) => [...b.childNodes].filter((n) => n.nodeType === 1 && n.tagName === 'SPAN' && n.className !== 'xft-sr').length),
          ui: btns.every((b) => typeof b.ui === 'function')
        };
      })()`);
      await scrollBody(cdp, 0, 500);
      const t = r.top, bo = r.bottom;
      return r.wrapper === false && r.n === 2 && r.parent.every(Boolean) && r.floats.every((f) => f === 'bottom-end') && r.pos === 'absolute' && r.ui && r.visibleText.every((n) => n === 0)
        && t.disp !== 'none' && bo.disp !== 'none' && t.right === 14 && bo.right === 14 && bo.bottom === 14 && Math.abs(t.bottom - 52) <= 1 && t.w === 32 && t.h === 32 && bo.w === 32 && bo.h === 32 ? true : r;
    });
    await ac('AC-4b', 'float: top-start lands in a container\'s top-left corner; floatOffset moves a bottom-end button toward the centre', async () => {
      const r = await ev(cdp, `(() => {
        const U = window.__XFT_UI_FOR_TESTS;
        const c = document.createElement('div'); c.id = 'xft-float-ctest'; c.style.cssText = 'position:relative;width:300px;height:300px;margin:20px'; document.body.appendChild(c);
        const box = (b) => { const r = b.getBoundingClientRect(), cr = c.getBoundingClientRect(); return { left: Math.round(r.left - cr.left), top: Math.round(r.top - cr.top), right: Math.round(cr.right - r.right), bottom: Math.round(cr.bottom - r.bottom) }; };
        const tl = U.uiButton({ label: 'TL', icon: 'zap', iconOnly: true, float: 'top-start' }); c.appendChild(tl);
        const be = U.uiButton({ label: 'BE', icon: 'zap', iconOnly: true, float: 'bottom-end' }); c.appendChild(be);
        const a = box(be); be.ui({ floatOffset: 40 }); const b2 = box(be); be.ui({ floatOffset: 0 }); const a2 = box(be);
        const res = { topStart: box(tl), bottomEnd: a, withOffset: b2, restored: a2, inset: { left: box(tl).left, top: box(tl).top } };
        c.remove(); return res;
      })()`);
      // floatOffset moves the button away from its anchored edge (the stacking
      // axis): 14 + 40. The side inset stays 14px
      const ok = r.topStart.left === 14 && r.topStart.top === 14 && r.bottomEnd.right === 14 && r.bottomEnd.bottom === 14 && r.restored.right === 14 && r.restored.bottom === 14
        && r.withOffset.right === 14 && r.withOffset.bottom === 54;
      return ok ? true : r;
    });
    await ac('AC-S3-5', 'viewer Download saves exactly one file through the shared engine', async () => {
      await ev(cdp, `window.__uiSaves.length = 0; window.__ui.click(window.__ui.mediaCells()[2]); true`); await sleep(600);
      const bar = await ev(cdp, `[...document.querySelectorAll('#xft-viewer .xft-viewer-bar button')].map((b) => b.textContent.trim())`);
      const fitA = await ev(cdp, `(() => { const b = [...document.querySelectorAll('#xft-viewer .xft-viewer-bar button')].find((x) => x.textContent === 'Fit'); b.click(); return [b.textContent, b.getAttribute('aria-pressed'), document.getElementById('xft-viewer').classList.contains('xft-vfit')]; })()`);
      await ev(cdp, `(() => { const b = [...document.querySelectorAll('#xft-viewer .xft-viewer-bar button')].find((x) => x.textContent === 'Download'); b.click(); return true; })()`);
      let saves = [];
      for (let i = 0; i < 120 && !saves.length; i++) { saves = await ev(cdp, `window.__uiSaves`); if (!saves.length) await sleep(300); }
      const dash = await ev(cdp, `!!document.querySelector('#xft-panel .xft-dlbar') && getComputedStyle(document.querySelector('#xft-panel .xft-dlbar')).display`);
      await closeViewer();
      return bar.includes('Download') && bar.includes('Open original') && fitA[0] === '1:1' && fitA[1] === 'true' && fitA[2] === true && (saves[0] || {}).entries && saves[0].entries.length === 1 ? true : { bar, fitA, saves, dash };
    });
    await ac('anchor cleared on sub-tab change', 'Shift+click after a sub-tab change is a plain click (the change clears the range anchor)', async () => {
      await ev(cdp, `(() => { const w = document.querySelector('#xft-panel .xft-selwrap'); w.querySelector('button').click(); [...w.querySelectorAll('.xft-fpop-head button')].pop().click(); return true; })()`); await sleep(200);
      await scrollBody(cdp, 0, 500);
      await plain(1); // anchor
      await ev(cdp, `[...document.querySelectorAll('#xft-viewer .xft-viewer-bar button')].pop().click(); true`); await sleep(400);
      // the sub-tab change clears the selection AND its range anchor
      await ev(cdp, `window.__ui.subtab('image').click(); true`); await sleep(600);
      await ev(cdp, `window.__ui.click(window.__ui.mediaCells()[4], { shiftKey: true }); true`); await sleep(300);
      const r = { sel: await selCount(cdp), viewer: await ev(cdp, `!!document.getElementById('xft-viewer')`) };
      if (r.viewer) { await ev(cdp, `[...document.querySelectorAll('#xft-viewer .xft-viewer-bar button')].pop().click(); true`); await sleep(300); }
      await ev(cdp, `window.__ui.subtab('all').click(); true`); await sleep(600);
      return r.sel === 0 && r.viewer ? true : r;
    });
    await ac('no uncaught errors', 'zero script errors across the whole main phase (Links tab included)', async () => {
      const errs = await ev(cdp, `window.__uiJSErrors`);
      return errs.length === 0 ? true : errs.slice(0, 5);
    });
  } finally {
    b.kill();
    await fx.close();
  }
}

// slow, long fetch: Stop mid-run must flip the header within one render
async function phaseStop() {
  const fx = await startFixtureServer({ pages: 80, perPage: 2, imgUrl: (n) => '/img/' + n + '.png' });
  const b = await launch(9418, TMP + '/p2');
  const { cdp } = b;
  try {
    // stored order / group ride the settings: after a reload the two menu
    // buttons show them and the open list marks the chosen item (AC-10)
    await boot(cdp, fx, { autoFetch: 1, delayMs: 400, mediaOrder: 'latest', mediaGroup: 'post' });
    await ac('AC-10', 'order and group buttons show the stored value after a reload; the chosen item is marked in the open list', async () => {
      const r = await ev(cdp, `(() => {
        const open = (sel) => { const w = document.querySelector(sel); w.querySelector('.xft-menu-btn').click(); const pop = w.querySelector('.xft-fpop'); const marked = [...pop.querySelectorAll('.xft-menu-item')].filter((b) => b.querySelector('svg.xft-i')).map((b) => b.textContent.trim()); w.querySelector('.xft-menu-btn').click(); return marked; };
        return { ord: document.querySelector('#xft-panel .xft-ordsel .xft-menu-btn').textContent.trim(), grp: document.querySelector('#xft-panel .xft-gsel .xft-menu-btn').textContent.trim(), ordMarked: open('#xft-panel .xft-ordsel'), grpMarked: open('#xft-panel .xft-gsel'), stored: JSON.parse(localStorage.getItem('xft_xfThreadTools:settings')) };
      })()`);
      return r.ord === 'Sort: Latest' && r.grp === 'Group: Post' && JSON.stringify(r.ordMarked) === '["Latest"]' && JSON.stringify(r.grpMarked) === '["Post"]' && r.stored.mediaOrder === 'latest' && r.stored.mediaGroup === 'post' ? true : r;
    });
    let running = null;
    for (let i = 0; i < 60 && !running; i++) {
      running = await ev(cdp, `(() => { const s = window.__ui.headBtn('Stop'); const busy = !!document.querySelector('#xft-panel .xft-spinner'); return busy && s ? { stop: getComputedStyle(s).display, res: getComputedStyle(window.__ui.headBtn('Resume')).display, text: document.querySelector('#xft-panel .xft-progress').textContent } : null; })()`);
      if (!running) await sleep(200);
    }
    await ac('AC-S1-1', 'Stop visible while a fetch runs', () => running && running.stop !== 'none' ? true : running);
    await ac('AC-S1-3', 'progress reads Page <n>/<total>… with a spinner while running', () => running && /^Page \d+\/\d+…$/.test(running.text) ? true : running && running.text);
    await ac('AC-S1-2', 'Resume hidden while a fetch runs', () => running && running.res === 'none' ? true : running);
    const t0 = Date.now();
    await ev(cdp, `window.__ui.headBtn('Stop').click(); true`);
    let after = null;
    for (let i = 0; i < 80 && !(after && after.stop === 'none' && after.res !== 'none' && !after.resDis); i++) {
      after = await ev(cdp, `(() => { const s = window.__ui.headBtn('Stop'), r = window.__ui.headBtn('Resume'); return { stop: getComputedStyle(s).display, res: getComputedStyle(r).display, resDis: r.disabled, text: document.querySelector('#xft-panel .xft-progress').textContent }; })()`);
      if (!(after.stop === 'none' && after.res !== 'none' && !after.resDis)) await sleep(100);
    }
    const ms = Date.now() - t0;
    await ac('AC-S1-4', 'Stop hides and Resume appears + enables right after a Stop', () =>
      after && after.stop === 'none' && after.res !== 'none' && after.resDis === false && /^Pages \d+\/\d+$/.test(after.text) ? true : { ms, after });
    // Resume restarts the walk: Stop is back
    await ev(cdp, `window.__ui.headBtn('Resume').click(); true`);
    await sleep(600);
    const again = await ev(cdp, `(() => { const s = window.__ui.headBtn('Stop'); return { stop: getComputedStyle(s).display, busy: !!document.querySelector('#xft-panel .xft-spinner') }; })()`);
    await ac('AC-S1-4', 'Resume brings Stop back', () => again.stop !== 'none' && again.busy ? true : again);
    // ---------- US-003 (0.36.0): the note bar is a uiNote (warning tone) ----------
    // the three sentences the panel can show, each driven live: a Stop
    // mid-fetch, a revisited partial thread (cached, autoFetch off), and
    // the cache cap (a tiny cap setting trips it on the first stored page).
    // Since 0.53.0 auto-fetch only starts on a fresh thread and notes are
    // additive (cap + derived partial may share the bar), so clear the
    // thread stores first and accept the optional derived partial suffix.
    await ac('AC-17', 'uiNote: the panel notes render in the warning tone with identical text', async () => {
      const note = () => ev(cdp, `(() => { const n = document.querySelector('#xft-panel .xft-note'); return n ? { text: n.textContent, cls: n.className, disp: getComputedStyle(n).display, color: getComputedStyle(n).color, kids: n.childNodes.length, hidden: n.hidden } : null; })()`);
      await ev(cdp, `new Promise((res) => {
        const q = indexedDB.open('xf-thread-tools');
        q.onerror = () => res(false);
        q.onsuccess = () => {
          try {
            const db = q.result;
            const tx = db.transaction(['posts', 'threads'], 'readwrite');
            tx.objectStore('posts').clear(); tx.objectStore('threads').clear();
            tx.oncomplete = () => { db.close(); res(true); };
            tx.onerror = () => { db.close(); res(false); };
          } catch (e) { res(false); }
        };
      })`);
      // a page that fails at the network level (blocked here) ends the run
      // partial after its retries: 'Fetch stopped early — list is partial
      // (network error (...) on page N). Press Resume …' (a plain Stop only
      // breaks the loop and shows the derived sentence instead)
      await cdp.send('Network.enable');
      await cdp.send('Network.setBlockedURLs', { urls: ['*/page-3'] });
      await boot(cdp, fx, { autoFetch: 1, delayMs: 400, mediaOrder: 'latest', mediaGroup: 'post' });
      let a = null;
      for (let i = 0; i < 150; i++) { a = await note(); if (a && a.disp !== 'none' && /Fetch stopped early/.test(a.text)) break; await sleep(200); }
      await cdp.send('Network.setBlockedURLs', { urls: [] });
      await boot(cdp, fx, { autoFetch: 0, delayMs: 400, mediaOrder: 'latest', mediaGroup: 'post' });
      let b = null;
      for (let i = 0; i < 20; i++) { b = await note(); if (b && b.disp !== 'none') break; await sleep(300); }
      await boot(cdp, fx, { autoFetch: 1, delayMs: 400, mediaOrder: 'latest', mediaGroup: 'post', capBytes: 1000 });
      let c = null;
      for (let i = 0; i < 80; i++) { c = await note(); if (c && c.disp !== 'none' && /Cache cap reached/.test(c.text)) break; await sleep(200); }
      const warn = 'xft-note xft-tone-warning';
      const okA = a && /^Fetch stopped early — list is partial( \(.*\))?\. Press Resume to continue from where it stopped\.$/.test(a.text) && a.cls === warn && a.kids === 1;
      const okB = b && /^List is partial \(\d+\/\d+ pages cached\)\. Press Resume to fetch the rest\.$/.test(b.text) && b.cls === warn && b.kids === 1;
      const okC = c && /^Cache cap reached — new data kept in memory only \(not persisted\)\.(?: List is partial \(\d+\/\d+ pages cached\)\. Press Resume to fetch the rest\.)?$/.test(c.text) && c.cls === warn && c.kids === 1;
      return okA && okB && okC && a.color === b.color && b.color === c.color ? true : { a, b, c };
    });
  } finally {
    b.kill();
    await fx.close();
  }
}

// 0.36.0 (US-003): the job rows of a run with dead files — a failed row
// shows the x icon in place of its percent and the reason in place of the
// speed; the transient retry badge shows while a 5xx is being retried
async function phaseDash() {
  const fx = await startFixtureServer({
    pages: 1, perPage: 12,
    imgUrl: (n) => n === 1 ? '/dldead/dead404.jpg' : n === 2 ? '/dldead/dead500.jpg' : n === 3 ? '/anim.gif' : n === 4 ? '/dlref/wall.jpg?b=1500' : '/dl/' + n + '.jpg?b=2000'
  });
  const b = await launch(9420, TMP + '/p3');
  const { cdp } = b;
  try {
    // the row recorder, installed right after the inject: every mutation
    // under the dashboard is a frame
    const ROW_RECORDER = `(() => {
      window.__dashRows = [];
      const q = (s) => document.querySelector('#xft-panel ' + s);
      const t = (el) => el ? el.textContent : null;
      const snap = () => window.__dashRows.push({
        stats: [...document.querySelectorAll('#xft-panel .xft-dlstats > span')].map((s) => s.textContent + (s.querySelector('svg') ? '+' : '') + '[' + s.className + ']'),
        rows: [...document.querySelectorAll('#xft-panel .xft-dlrow')].map((r) => ({ name: t(r.querySelector('.xft-dlrowname')), pct: t(r.querySelector('.xft-dlrowpct')), svg: !!r.querySelector('.xft-dlrowpct svg'), svgIsX: (r.querySelector('.xft-dlrowpct svg') || {innerHTML:''}).innerHTML === window.__XFT_UI_FOR_TESTS.uiIcon('x').innerHTML, pctText: t(r.querySelector('.xft-dlrowpct')), meta: t(r.querySelector('.xft-dlrowmeta')), bad: r.classList.contains('xft-dlrow-bad'), bar: r.querySelector('.xft-dlrowbar b').style.width, row: r.className, ui: typeof r.ui === 'function' }))
      });
      window.__dashRowObs = new MutationObserver((ms) => { if (ms.some((m) => m.target.nodeType === 1 && m.target.closest && m.target.closest('#xft-panel .xft-dlbar'))) snap(); });
      window.__dashRowObs.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
      return true;
    })()`;
    await boot(cdp, fx, { autoFetch: 1, delayMs: 60, rowCap: 500, mediaGroup: 'flat' }, { early: true, dlSameEval: true, afterInject: ROW_RECORDER });
    await ac('AC-15', 'failed job rows: x icon in place of the percent, reason in place of the speed; the retry badge shows while a 5xx is retried', async () => {
      // the recorder was installed before the panel existed and the run is
      // the one boot started (a second Download click would STOP it)
      let fin = '';
      for (let i = 0; i < 120; i++) { fin = await ev(cdp, `(document.querySelector('#xft-panel .xft-dlstats')||{textContent:''}).textContent`); if (/^Saved/.test(fin)) break; await sleep(500); }
      await sleep(600);
      const frames = await ev(cdp, `window.__dashRows`);
      await ev(cdp, `window.__dashRowObs.disconnect(); true`);
      const rows = frames.flatMap((f) => f.rows);
      const stats = frames.flatMap((f) => f.stats);
      const failed = rows.filter((r) => r.bad);
      const retried = rows.filter((r) => /^retry \d\/2$/.test(r.meta));
      const got = {
        failedRows: failed.length > 0,
        xIcon: failed.length > 0 && failed.every((r) => r.svg && r.svgIsX && r.pct === ''),
        reason: failed.some((r) => r.meta && !/^[\d.]+ [KMGT]?B\/s$/.test(r.meta)),
        fullBar: failed.length > 0 && failed.every((r) => r.bar === '100%'),
        rowClass: failed.length > 0 && failed.every((r) => r.row === 'xft-progress-row xft-dlrow xft-dlrow-bad'),
        ui: rows.length > 0 && rows.every((r) => r.ui),
        retryBadge: retried.length > 0,
        notBadWhileRetrying: retried.every((r) => !r.bad),
        failStat: stats.some((s) => /^[12]\+\[xft-dl-bad xft-text\]$/.test(s)),
        saved: /^Saved \d+\/\d+ files · 2 failed · [\d.]+ MB$/.test(fin)
      };
      return Object.values(got).every(Boolean) ? true : { got, fin, failed: failed.slice(0, 3), retried: retried.slice(0, 3), stats: stats.slice(-3) };
    });
    await ac('no uncaught errors', 'zero script errors across the dashboard phase', async () => {
      const errs = await ev(cdp, `window.__uiJSErrors`);
      return errs.length === 0 ? true : errs.slice(0, 5);
    });
  } finally {
    b.kill();
    await fx.close();
  }
}

// 0.36.0 (US-003): the remaining empty states on their own fixtures — a
// thread without media (Nothing found yet. / Fetching…) and a thread whose
// only media are images (the Video / Album sub-tab sentences); the AI tab
// once a model is configured
async function phaseEmpty() {
  const fxNone = await startFixtureServer({ pages: 2, perPage: 3, imgUrl: () => [] });
  const fxImg = await startFixtureServer({ pages: 2, perPage: 4, imgUrl: (n) => (n <= 4 ? ['/img/' + n + '.png'] : []) });
  const b = await launch(9421, TMP + '/p4');
  const { cdp } = b;
  const empty = (sel) => ev(cdp, `(() => { const e = document.querySelector('${sel}'); return e ? { text: e.textContent, cls: e.className, tag: e.tagName, kids: e.childNodes.length, span: e.firstChild.className, textContent: e.textContent } : null; })()`);
  try {
    // Fetching… is the body's text while a fetch runs and no item is on the
    // list yet: a thread whose page 1 carries no media, opened while its
    // later pages are still in flight
    await boot(cdp, fxNone, { autoFetch: 1, delayMs: 300, rowCap: 500, mediaGroup: 'flat' }, { early: true });
    let busy = null;
    for (let i = 0; i < 100 && !(busy && busy.text === 'Fetching…'); i++) { busy = await empty('#xft-panel .xft-body .xft-empty'); await sleep(40); }
    await boot(cdp, fxImg, { autoFetch: 1, delayMs: 60, rowCap: 500, mediaGroup: 'flat', aiModel: 'probe-model' });
    await waitFetched(cdp, 4);
    await sleep(600);
    await ev(cdp, `window.__ui.subtab('video').click(); true`); await sleep(500);
    const vid = await empty('#xft-panel .xft-body .xft-empty');
    await ev(cdp, `window.__ui.subtab('album').click(); true`); await sleep(500);
    const alb = await empty('#xft-panel .xft-body .xft-empty');
    await ev(cdp, `window.__ui.subtab('all').click(); true`); await sleep(500);
    const img = await empty('#xft-panel .xft-body .xft-empty');
    await ev(cdp, `window.__ui.tab('ai').click(); true`); await sleep(500);
    const ai = await empty('#xft-panel .xft-ai-empty');
    await ev(cdp, `window.__ui.tab('media').click(); true`); await sleep(300);
    // a thread without any media, opened after its fetch: Nothing found yet.
    await boot(cdp, fxNone, { autoFetch: 1, delayMs: 60, rowCap: 500, mediaGroup: 'flat' });
    await waitFetched(cdp, 0);
    await sleep(600);
    const none = await empty('#xft-panel .xft-body .xft-empty');
    const bad = [];
    if (!none || none.text !== 'Nothing found yet.' || none.cls !== 'xft-empty' || none.tag !== 'DIV' || none.kids !== 1) bad.push('nothing found yet: ' + JSON.stringify(none));
    if (!busy || busy.text !== 'Fetching…' || busy.cls !== 'xft-empty xft-busy') bad.push('fetching: ' + JSON.stringify(busy));
    if (!vid || vid.text !== 'No videos in this thread.' || vid.cls !== 'xft-empty') bad.push('video: ' + JSON.stringify(vid));
    if (!alb || alb.text !== 'No album items in this thread.' || alb.cls !== 'xft-empty') bad.push('album: ' + JSON.stringify(alb));
    if (img !== null) bad.push('image tab shows an empty state: ' + JSON.stringify(img));
    if (!ai || ai.text !== 'Ask anything about this thread — it summarizes, finds posts, explains comments.' || ai.cls !== 'xft-empty xft-ai-empty' || ai.kids !== 1) bad.push('ai ready: ' + JSON.stringify(ai));
    check('AC-17c: empty states read as at base: Fetching… (busy), Nothing found yet., the Video / Album sub-tab sentences, the configured AI tab', bad.length === 0, bad.join(' ; '));
    const errs = await ev(cdp, `window.__uiJSErrors`);
    check('no uncaught errors (empty-state phase)', errs.length === 0, errs.slice(0, 5).join(' ; '));
  } finally {
    b.kill();
    await fxNone.close();
    await fxImg.close();
  }
}

// 0.38.0 (US-005): the AI tab against a tiny local chat endpoint (the
// native NDJSON wire shape, no external service): the streaming cadence and
// the caret, the bubble identity across a reply, the renderer's tag set, the
// composer. `slow` in a question makes the stream long enough to Stop
async function startAiServer() {
  const reqs = [];
  const srv = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' }); res.end(); return; }
      if (req.url === '/api/tags') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ models: [{ name: 'probe-model', details: { context_length: 8192 } }] })); return; }
      if (req.url === '/api/chat' && req.method === 'POST') {
        let b = {};
        try { b = JSON.parse(body || '{}'); } catch (e) {}
        const q = (b.messages || []).map((m) => String(m.content || '')).join('\n');
        reqs.push({ stream: b.stream, think: b.think, model: b.model, n: (b.messages || []).length, thinkOff: 'think' in b });
        const slow = /slow/.test(q);
        const parts = slow ? ['**Hello** ', ...Array.from({ length: 40 }, (_, i) => 'w' + i + ' ')] : ['## Head\n', '**bold** *em* [link](https://example.test/x) `code`\n', 'line two\n\n', '- a\n- b\n\n1. c\n\n', '> quote\n\n', '```\npre\n```\n\n', '---\n', '### Sub\n\n#### Deep4\n\n##### Deep5\n\n', 'end'];
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        let i = 0;
        const t = setInterval(() => {
          i++;
          if (i <= parts.length) res.write(JSON.stringify({ message: { content: parts[i - 1] } }) + '\n');
          else { res.write(JSON.stringify({ done: true }) + '\n'); clearInterval(t); res.end(); }
        }, slow ? 120 : 70);
        res.on('close', () => clearInterval(t)); // the client went away (Stop)
        return;
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { port: srv.address().port, reqs, close: () => new Promise((r) => srv.close(() => r())) };
}

async function phaseAi() {
  const fx = await startFixtureServer({ pages: 1, perPage: 3, imgUrl: () => [] });
  const ai = await startAiServer();
  const base = 'http://127.0.0.1:' + ai.port;
  const b = await launch(9433, TMP + '/p5');
  const { cdp } = b;
  const logState = () => ev(cdp, `(() => { const log = document.querySelector('#xft-panel .xft-ai-log'); if (!log) return null; const pend = log.querySelector('.xft-ai-pend'); const btn = document.querySelector('#xft-panel .xft-ai-send'); return { kids: log.childNodes.length, roles: [...log.children].map((c) => c.classList.contains('xft-ai-pend') ? 'pend' : (c.className.match(/xft-ai-(user|asst|note|err)/) || ['', '?'])[1]).join(','), pend: pend ? pend.textContent : null, caret: pend ? !!pend.querySelector('.xft-ai-caret') : null, btn: btn.textContent, btnTitle: btn.title, disabled: document.querySelector('#xft-panel .xft-ai-clear').disabled, val: document.querySelector('#xft-panel .xft-ai-input').value }; })()`);
  const type = (v) => ev(cdp, `(() => { const ta = document.querySelector('#xft-panel .xft-ai-input'); ta.ui({ value: ${JSON.stringify(v)} }); return true; })()`);
  const key = (shift) => ev(cdp, `(() => { const ta = document.querySelector('#xft-panel .xft-ai-input'); const e = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: ${shift ? 'true' : 'false'}, bubbles: true, cancelable: true }); ta.dispatchEvent(e); return e.defaultPrevented; })()`);
  const waitDone = async (maxMs) => { let st = null; const t0 = Date.now(); for (; Date.now() - t0 < (maxMs || 8000); st = await logState(), await sleep(60)) { st = await logState(); if (st && !/pend/.test(st.roles) && st.kids > 0) break; } return st; };
  try {
    await boot(cdp, fx, { autoFetch: 0, rowCap: 500, mediaGroup: 'flat', aiModel: 'probe-model', aiBase: base }, { early: true });
    await ev(cdp, `window.__ui.tab('ai').click(); true`); await sleep(500);
    const sendSel = '#xft-panel .xft-ai-send';
    const idle = await ev(cdp, `(() => { const ta = document.querySelector('#xft-panel .xft-ai-input'), btn = document.querySelector('${sendSel}'), bar = document.querySelector('#xft-panel .xft-ai-bar'); return { barCls: bar.className, barUi: typeof bar.ui, kids: bar.childNodes.length, taCls: ta.className, ph: ta.placeholder, btnText: btn.textContent, btnTitle: btn.title, btnUi: typeof btn.ui, icon: btn.querySelector('svg') && btn.querySelector('svg').innerHTML === window.__XFT_UI_FOR_TESTS.uiIcon('send').innerHTML, clearDis: document.querySelector('#xft-panel .xft-ai-clear').disabled }; })()`);
    const PH = 'Ask about this thread… (Enter = send, Shift+Enter = newline)';
    const bad = [];
    if (idle.barCls !== 'xft-ai-bar' || idle.barUi !== 'function' || idle.kids !== 2 || idle.taCls !== 'xft-ai-input' || idle.ph !== PH || idle.btnText !== 'Send' || idle.btnTitle !== 'Send' || idle.btnUi !== 'function' || !idle.icon || idle.clearDis !== false) bad.push('composer idle ' + JSON.stringify(idle));
    // Shift+Enter inserts a newline (not cancelled), Enter is cancelled = send
    await type('line one');
    const shiftPrevented = await key(true);
    const ime = await ev(cdp, `(() => {
      const ta = document.querySelector('#xft-panel .xft-ai-input');
      const fire = (init, kc) => { const e = new KeyboardEvent('keydown', Object.assign({ key: 'Enter', bubbles: true, cancelable: true }, init)); if (kc) Object.defineProperty(e, 'keyCode', { value: kc }); ta.dispatchEvent(e); return e.defaultPrevented; };
      return { composing: fire({ isComposing: true }), kc229: fire({}, 229), both: fire({ isComposing: true }, 229), val: ta.value };
    })()`);
    await sleep(300);
    const n0 = ai.reqs.length;
    // the observer records every log mutation: the pending text and the caret
    await ev(cdp, `(() => { window.__aiPaints = []; const log = document.querySelector('#xft-panel .xft-ai-log'); new MutationObserver(() => { const pend = log.querySelector('.xft-ai-pend'); window.__aiPaints.push({ t: performance.now(), pend: pend ? pend.textContent : null, caret: pend ? !!pend.querySelector('.xft-ai-caret') : null, userSame: !window.__aiUser || log.querySelector('.xft-ai-user') === window.__aiUser }); }).observe(log, { childList: true, subtree: true, characterData: true }); window.__aiT0 = performance.now(); return true; })()`);
    const enterPrevented = await key(false);
    await ev(cdp, `window.__aiUser = document.querySelector('#xft-panel .xft-ai-user'); window.__aiPend = document.querySelector('#xft-panel .xft-ai-pend'); true`);
    const justSent = await logState();
    const running = await ev(cdp, `(() => { const btn = document.querySelector('${sendSel}'); return { btn: btn.textContent, title: btn.title, icon: btn.querySelector('svg').innerHTML === window.__XFT_UI_FOR_TESTS.uiIcon('square').innerHTML, clearDis: document.querySelector('#xft-panel .xft-ai-clear').disabled }; })()`);
    const done = await waitDone();
    const reqsFirst = ai.reqs.length; // read before the Stop and button sends below add their own
    await sleep(200);
    const paints = await ev(cdp, `window.__aiPaints`);
    const final = await ev(cdp, `(() => { const log = document.querySelector('#xft-panel .xft-ai-log'); const asst = log.querySelector('.xft-ai-asst'); const tags = new Set(); for (const e of log.querySelectorAll('*')) tags.add(e.tagName); return { userSame: log.querySelector('.xft-ai-user') === window.__aiUser, userText: window.__aiUser.textContent, asstSame: asst === window.__aiPend, tags: [...tags].sort().join(','), strong: asst.querySelector('strong') && asst.querySelector('strong').textContent, h2: asst.querySelector('h2') && asst.querySelector('h2').textContent, h3: !!asst.querySelector('h3'), h4: !!asst.querySelector('h4'), noH5: !asst.querySelector('h5'), li: asst.querySelectorAll('li').length, a: asst.querySelector('a') && [asst.querySelector('a').getAttribute('href'), asst.querySelector('a').target, asst.querySelector('a').rel].join(' '), pre: asst.querySelector('pre code') && asst.querySelector('pre code').textContent, hr: !!asst.querySelector('hr'), quote: !!asst.querySelector('blockquote'), icode: asst.querySelector('code.xft-ai-icode') && asst.querySelector('code.xft-ai-icode').textContent, html: log.innerHTML.includes('<script') || log.innerHTML.includes('<img'), caretGone: !log.querySelector('.xft-ai-caret'), val: document.querySelector('#xft-panel .xft-ai-input').value, reqs: null }; })()`);
    // Stop: a long stream, Stop keeps the partial and the button flips back to Send
    await type('please be slow');
    await key(false);
    await sleep(1000); // 40 chunks at 120ms: still streaming, well past the first throttled paint
    const mid = await logState();
    await ev(cdp, `document.querySelector('${sendSel}').click(); true`);
    await sleep(300);
    const stopped = await logState();
    const stoppedInfo = await ev(cdp, `(() => { const log = document.querySelector('#xft-panel .xft-ai-log'); const asst = [...log.querySelectorAll('.xft-ai-asst')].pop(); return { btn: document.querySelector('${sendSel}').textContent, title: document.querySelector('${sendSel}').title, starts: asst.textContent.slice(0, 8), kids: log.childNodes.length, pend: !!log.querySelector('.xft-ai-pend'), userSame: log.querySelector('.xft-ai-user') === window.__aiUser }; })()`);
    // the button sends too (a click with a draft)
    await type('via button'); await ev(cdp, `document.querySelector('${sendSel}').click(); true`); await sleep(100);
    const viaBtn = await logState();
    await waitDone();
    // the caret span exists only while a reply is pending; after it lands the log holds no span
    const BASE_TAGS = 'A,BLOCKQUOTE,BR,CODE,DIV,EM,H2,H3,H4,HR,LI,OL,P,PRE,STRONG,UL';
    const pendPaints = paints.filter((p) => p.pend && p.pend !== '…');
    const gaps = pendPaints.slice(1).map((p, i) => Math.round(p.t - pendPaints[i].t));
    const sent = ai.reqs[0] || {};
    // the three criteria read the same run
    await ac('AC-27', 'streaming keeps the 150ms cadence and the caret; the user bubble is the same node before and after the reply; the pending bubble becomes the answer', async () => {
      const b2 = [];
      if (!done || done.roles !== 'user,asst' || done.kids !== 2) b2.push('after the reply ' + JSON.stringify(done));
      if (!justSent || justSent.roles !== 'user,pend') b2.push('right after send ' + JSON.stringify(justSent));
      if (!sent.stream || reqsFirst !== 1) b2.push('request shape ' + JSON.stringify(ai.reqs.slice(0, 1)) + ' count ' + reqsFirst);
      // one paint per ~150ms at most (chunks arrive every 70ms), never one per chunk
      if (pendPaints.length < 2 || gaps.some((g) => g < 100)) b2.push('cadence ' + JSON.stringify({ n: pendPaints.length, gaps }));
      if (pendPaints.some((p) => p.caret !== true)) b2.push('caret ' + JSON.stringify(pendPaints.map((p) => p.caret)));
      if (paints.some((p) => p.userSame === false)) b2.push('the user bubble node changed during the reply: ' + paints.filter((p) => !p.userSame).length + ' paints');
      if (!final.userSame || final.userText !== 'line one' || !final.asstSame) b2.push('node identity ' + JSON.stringify({ userSame: final.userSame, userText: final.userText, asstSame: final.asstSame }));
      if (!final.caretGone || final.val !== '') b2.push('after the reply ' + JSON.stringify({ caretGone: final.caretGone, val: final.val }));
      return b2.length ? b2 : true;
    });
    await ac('AC-28', 'the markdown renderer goes through uiEl only: the base tag set, links locked to http(s) with target/rel, no innerHTML', async () => {
      const b2 = [];
      if (final.tags !== BASE_TAGS) b2.push('tags ' + final.tags);
      if (final.strong !== 'bold' || final.h2 !== 'Head' || !final.h3 || !final.h4 || !final.noH5 || final.li !== 3 || final.a !== 'https://example.test/x _blank noopener noreferrer' || final.pre !== 'pre' || !final.hr || !final.quote || final.icode !== 'code') b2.push('render ' + JSON.stringify(final));
      if (final.html) b2.push('raw html in the log');
      const src = readFileSync(new URL('../src/rt-aitab.js', import.meta.url), 'utf8');
      if (/document\.createElement|\.innerHTML\s*=/.test(src)) b2.push('rt-aitab.js still creates elements or writes innerHTML');
      return b2.length ? b2 : true;
    });
    await ac('AC-28c', 'IME composition Enter (isComposing or keyCode 229) neither sends nor cancels; the draft survives until a plain Enter sends', async () => {
      const b2 = [];
      if (ime.composing !== false || ime.kc229 !== false || ime.both !== false) b2.push('composition Enter was cancelled ' + JSON.stringify(ime));
      if (ime.val !== 'line one') b2.push('composition Enter changed the draft to ' + JSON.stringify(ime.val));
      if (n0 !== 0) b2.push('a composition Enter sent ' + n0 + ' request(s)');
      return b2.length ? b2 : true;
    });
    await ac('AC-28b', 'the composer keeps its placeholder; Enter sends, Shift+Enter is a newline (not cancelled), the button sends, and Send / Stop flip with the request', async () => {
      const b2 = bad.slice();
      if (n0 !== 0) b2.push('Shift+Enter sent a request');
      if (enterPrevented !== true) b2.push('Enter was not cancelled (defaultPrevented ' + enterPrevented + ')');
      if (sent.stream !== true || sent.think !== false || sent.model !== 'probe-model') b2.push('wire shape ' + JSON.stringify(ai.reqs));
      if (!running || running.btn !== 'Stop' || running.title !== 'Stop' || !running.icon || running.clearDis !== true) b2.push('while running ' + JSON.stringify(running));
      if (!done || done.btn !== 'Send' || done.btnTitle !== 'Send' || done.disabled !== false) b2.push('after the reply ' + JSON.stringify(done));
      if (!mid || !/pend/.test(mid.roles) || !/^(\*\*Hello\*\*|Hello)/.test((mid.pend || '').replace(/\*/g, '')) || mid.btn !== 'Stop') b2.push('mid-stream ' + JSON.stringify(mid));
      if (stoppedInfo.btn !== 'Send' || stoppedInfo.title !== 'Send' || !stoppedInfo.starts.startsWith('Hello') || stoppedInfo.pend || stoppedInfo.kids !== 4 || !stoppedInfo.userSame) b2.push('after Stop ' + JSON.stringify(stoppedInfo));
      if (!viaBtn || !/user,pend/.test(viaBtn.roles) || ai.reqs.length < 3) b2.push('send by click ' + JSON.stringify(viaBtn) + ' reqs ' + ai.reqs.length);
      return b2.length ? b2 : true;
    });
    const errs = await ev(cdp, `window.__uiJSErrors`);
    check('no uncaught errors (AI phase)', errs.length === 0, errs.slice(0, 5).join(' ; '));
  } finally {
    b.kill();
    await fx.close();
    await ai.close();
  }
}

rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });
// UI_PHASES=main,stop,dash,empty,ai (comma list) runs a subset — for iterating on one phase
const only = process.env.UI_PHASES ? process.env.UI_PHASES.split(',').map((s) => s.trim()) : null;
const phase = (name, fn) => (!only || only.includes(name)) ? fn() : null;
await phase('main', phaseMain);
await phase('stop', phaseStop);
await phase('dash', phaseDash);
await phase('empty', phaseEmpty);
await phase('ai', phaseAi);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
