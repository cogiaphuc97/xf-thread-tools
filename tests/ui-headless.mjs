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
  fetch(o.url, Object.assign({ method: o.method || 'GET', signal: ctl.signal, headers: hs, credentials: 'omit' }, ref ? { referrer: ref } : { referrerPolicy: 'no-referrer' }))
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
// inject; the bundle reads them at boot.
async function boot(cdp, fx, settings) {
  await cdp.send('Page.enable');
  await cdp.send('Page.navigate', { url: fx.url });
  await sleep(1500);
  await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify(${JSON.stringify(settings)})); true`);
  // AC-9 (0.35.0): count the bundle's document CLICK listeners through a
  // wrapped addEventListener, installed before the inject
  await ev(cdp, `(() => { window.__docClickListeners = 0; const orig = Document.prototype.addEventListener; Document.prototype.addEventListener = function (t, ...r) { if (t === 'click' && this === document) window.__docClickListeners++; return orig.call(this, t, ...r); }; return true; })()`);
  const inj = await cdp.send('Runtime.evaluate', { expression: STUB + '\n' + readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8') });
  if (inj.exceptionDetails) throw new Error('inject: ' + JSON.stringify((inj.exceptionDetails.exception || {}).description || '').slice(0, 600));
  await sleep(2500);
  await ev(cdp, PAGE_HELPERS);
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
      if (!T.same || T.n !== 4 || T.labels !== 'A 30|B 4|C|T' || T.active !== 'false|true|false|false' || T.cls !== 'xft-tabs' || T.hidden || T.disp === 'none' || !/xft-btn xft-tab|xft-v-tab|xft-size-lg/.test(T.tabCls) || T.size !== '32px' || !T.trailLast || JSON.stringify(T.evs) !== '["a!","b!"]' || !T.ui) bad.push('uiTabs ' + JSON.stringify(T));
      if (M.text !== 'P: B2' || !/xft-btn xft-menu-btn/.test(M.cls) || !/xft-menu|xft-ctest-menu/.test(M.wrap) || /xft-grow/.test(M.wrap) || M.title !== 'T2' || M.hidden || M.disp === 'none' || !M.pop || M.items !== 'A2|B2|C2' || M.marked !== 'B2' || !M.popGone || M.text2 !== 'P: C2' || JSON.stringify(M.evs) !== '["SEL:c"]' || M.h !== '22px' || M.mw !== '' || !M.btnSame) bad.push('uiMenu select ' + JSON.stringify(M));
      if (FI.headLabels !== 'All|None' || FI.n !== 3 || FI.rowLabels !== 'u|v|(no name)' || !FI.activeLook || FI.rowTitle !== 'u' || // the old rule: the active look while NOT every value is checked (None included)
      FI.afterAll.active || !FI.afterAll.checked || !FI.afterNone.active || FI.afterNone.checked || JSON.stringify(FI.evs) !== '["v+","null",""]' || !FI.stillOpen) bad.push('uiMenu filter ' + JSON.stringify(FI));
      if (r.filterEmpty !== 'No values yet.') bad.push('uiMenu filter emptyText ' + JSON.stringify(r.filterEmpty));
      if (A.disp === 'none' || A.labels !== 'All|None' || JSON.stringify(A.evs) !== '["none"]' || !A.closed) bad.push('uiMenu action ' + JSON.stringify(A));
      if (E.tag !== 'BUTTON' || E.id !== 'xft-ctest-edge' || E.text !== 'L2' || E.sr !== 'xft-sr' || !E.spanSame || !E.icon || E.title !== 'T2' || E.hiddenCls || E.btn || JSON.stringify(E.evs) !== '[2]' || !E.hiddenAgain) bad.push('uiEdgeTab ' + JSON.stringify(E));
      return bad.length ? bad : true;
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
    // ---------- US-002 (0.35.0): the eight dropdowns are ONE control ----------
    await ac('AC-8', 'all eight dropdowns are uiMenu buttons with the same height, font and radius under the hostile host-font rule; no <select> in panel or viewer', async () => {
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
      return r.n === 8 && r.allBtn && r.selects === 0 && same('h') && same('f') && same('r') && r.styles[0].h === '22px' && r.styles[0].r === '6px' && r.styles[0].f.includes('XFT Inter') ? true : r;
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
      const cs = act ? getComputedStyle(act) : null;
      return { vh: innerHeight, vw: innerWidth, viewer: r(v), bar: r(v.querySelector('.xft-viewer-bar')), stage: r(v.querySelector('.xft-vstage')), strip: r(v.querySelector('.xft-viewer-strip')), act: r(act), aria: act ? act.getAttribute('aria-current') : null, ow: cs ? cs.outlineWidth : '', os: cs ? cs.outlineStyle : '', barTitle: v.querySelector('.xft-viewer-bar').title };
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
    await ac('AC-S1-10', 'active thumb has aria-current and a 2px outline', async () => {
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
      const r = await ev(cdp, `(() => { const f = (sel) => getComputedStyle(document.querySelector(sel)).fontFamily; return { btn: f('#xft-panel .xft-head .xft-btn'), subtab: f('#xft-panel .xft-subtab'), ordsel: f('#xft-panel .xft-ordsel .xft-menu-btn'), gsel: f('#xft-panel .xft-gsel .xft-menu-btn'), sel: f('#xft-panel .xft-selwrap .xft-menu-btn'), search: f('#xft-panel .xft-linksbar input[type=search]') }; })()`);
      await ev(cdp, `document.getElementById('hostfont').remove(); true`);
      for (const k of Object.keys(r)) if (!r[k].includes('XFT Inter')) return { k, got: r[k] };
      return true;
    });
    const gear = async (open) => { await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-head button')].find((b) => b.textContent.trim() === 'Settings').click(); true`); await sleep(350); };
    const setRow = (label) => `[...document.querySelectorAll('#xft-panel .xft-set-row')].find((r) => r.querySelector('span').textContent === ${JSON.stringify(label)})`;
    const stored = () => ev(cdp, `JSON.parse(localStorage.getItem('xft_xfThreadTools:settings'))`);
    await ac('AC-S2-6', 'a 0.30.0 settings object (numeric 1/0 flags) loads with every value preserved', async () => {
      await gear();
      const r = await ev(cdp, `({ delay: ${setRow('Fetch delay (ms)')}.querySelector('input').value, rows: ${setRow('Panel row cap (Links)')}.querySelector('input').value, auto: ${setRow('Auto fetch on load')}.querySelector('input').checked, group: ${setRow('Auto fetch on load')}.closest('.xft-settings') !== null, advOpen: document.querySelector('#xft-panel .xft-set-adv').open })`);
      return r.delay === '60' && r.rows === '500' && r.auto === true && r.advOpen === false ? true : r;
    });
    await ac('AC-S2-7', 'toggling a flag and saving stores the number 1 or 0', async () => {
      await ev(cdp, `${setRow('Auto fetch on load')}.querySelector('input').click(); true`);
      await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-set-foot button')].find((b) => b.textContent.trim() === 'Save').click(); true`); await sleep(400);
      const s1 = await stored();
      await gear();
      const shown = await ev(cdp, `${setRow('Auto fetch on load')}.querySelector('input').checked`);
      await ev(cdp, `${setRow('Auto fetch on load')}.querySelector('input').click(); true`);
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

    // ---------- US-002 (0.35.0): the three menus + the search box ----------
    await ac('AC-12b', 'Select offers All and None; User / Domain list checkboxes with an All and None pair; the filter button gets the active look', async () => {
      await ev(cdp, `window.__ui.tab('Links').click(); true`); await sleep(600);
      const r = await ev(cdp, `(() => {
        const sel = document.querySelector('#xft-panel .xft-selwrap');
        const selDisp = getComputedStyle(sel).display;
        const byLabel = (t) => [...document.querySelectorAll('#xft-panel .xft-linksbar .xft-filter')].find((m) => m.querySelector('.xft-menu-btn').textContent.trim() === t);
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
      const ph = await ev(cdp, `document.querySelector('#xft-panel .xft-linksbar input[type=search]').getAttribute('placeholder')`);
      const inp = `document.querySelector('#xft-panel .xft-linksbar input[type=search]')`;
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
    await ev(cdp, `window.__ui.subtab('all').click(); true`); await sleep(800);
    await scrollBody(cdp, 0, 500);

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
    // anchored where the old .xft-jumps wrapper sat: 10px in from the panel's
    // right edge; 14px up from its bottom for 'Go to bottom' and 14 + 32 + 6
    // (the wrapper's gap) for 'Go to top'
    await ac('AC-4', 'jump buttons: floating uiButtons in the panel (no wrapper), at their 0.33.1 corners', async () => {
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
        && t.disp !== 'none' && bo.disp !== 'none' && t.right === 10 && bo.right === 10 && bo.bottom === 14 && Math.abs(t.bottom - 52) <= 1 && t.w === 32 && t.h === 32 && bo.w === 32 && bo.h === 32 ? true : r;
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
      // axis): 14 + 40. The side inset stays 10px — see the report on the spec's
      // "both axes" wording, which cannot hold together with AC-4's 1px budget
      const ok = r.topStart.left === 10 && r.topStart.top === 14 && r.bottomEnd.right === 10 && r.bottomEnd.bottom === 14 && r.restored.right === 10 && r.restored.bottom === 14
        && r.withOffset.right === 10 && r.withOffset.bottom === 54;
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
  } finally {
    b.kill();
    await fx.close();
  }
}

rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });
await phaseMain();
await phaseStop();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
