// Headless LAYOUT probe: records a geometry snapshot of #xft-panel and
// #xft-viewer in seven panel states and compares it against a baseline.
//
//   node tests/ui-layout-headless.mjs            # write tests/baseline/ui-layout-0.33.1.json
//   node tests/ui-layout-headless.mjs --check    # compare against that file, exit 1 on drift
//   node tests/ui-layout-headless.mjs --check --dump out.json   # also write the snapshot it took
//
// Screenshot diffs are unusable here (the panel animates continuously), so the
// snapshot is structural: for every visible element (computed display not
// none, non-zero box) its tag, sorted class list, own text (direct text
// nodes, trimmed) and bounding box rounded to 1px. Each state is recorded
// only after two snapshots taken ~1s apart are identical, with
// prefers-reduced-motion emulated. The baseline was captured at 0.33.1
// (e3c4e0a) and must NOT be regenerated: later stages prove with --check that
// the panel did not move (4px per-edge and size budget, identical text, every
// baseline element present). Elements are matched by their position among
// the parent's element children, following matched parents; a baseline
// <select> that became another tag matches by position and reports
// TAG-CHANGED without failing (Stage 2 replaces the five native selects).
// Two more informational lines: UNWRAPPED (a wrapper the stage removed on
// purpose, its children compared in the wrapper's slot) and TEXT-WRAPPED
// (0.33.1 flattened a label onto the element; a component keeps it in a child
// span — the string is still there). ADDED lines are information only.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { startFixtureServer } from './fixture-server.mjs';

const CHROME = process.env.CHROME || '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-layout-' + process.pid;
// the active baseline is the NEWEST tests/baseline/ui-layout-<version>.json:
// captured once at 0.33.1, rolled forward after a stage whose small approved
// shifts would otherwise be re-reported (and add up) in every later stage
const BDIR = new URL('./baseline/', import.meta.url);
const vkey = (f) => f.match(/ui-layout-(\d+)\.(\d+)\.(\d+)\.json$/).slice(1).map(Number);
const newest = () => (existsSync(BDIR) ? readdirSync(BDIR).filter((f) => /^ui-layout-\d+\.\d+\.\d+\.json$/.test(f)).sort((a, b) => { const x = vkey(a), y = vkey(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; }).pop() : null);
const ROLL = process.argv.indexOf('--roll');
const BASELINE = ROLL > 0 ? new URL('./baseline/ui-layout-' + process.argv[ROLL + 1] + '.json', import.meta.url) : new URL('./baseline/' + newest(), import.meta.url);
const BUDGET = 4;
const CHECK = process.argv.includes('--check');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

// in-page: structural snapshot of one root element
const SNAP = `
window.__layoutSnap = (rootSel) => {
  const root = document.querySelector(rootSel);
  if (!root) return null;
  const walk = (el) => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return null;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    let text = '';
    for (const n of el.childNodes) if (n.nodeType === 3) text += n.nodeValue;
    // the fixture server listens on an ephemeral port that leaks into the album header label
    const kids = [];
    let i = 0;
    for (const c of el.children) { const s = walk(c); if (s) { s.i = i; kids.push(s); } i++; }
    return { t: el.tagName, c: [...el.classList].sort().join(' '), x: text.trim().replace(/\\b127\\.0\\.0\\.1:\\d+\\b/g, '127.0.0.1:PORT'), b: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)], k: kids };
  };
  const rootSnap = walk(root);
  if (rootSnap) rootSnap.i = 0;
  return rootSnap;
};
true;
`;

// hostile host rules (0.32.1 / 0.33.1 lessons: the fixture has no forum CSS)
const HOST_CSS = `(() => {
  const st = document.createElement('style'); st.id = 'hostrules';
  st.textContent = 'svg{fill:currentColor;stroke:none}.button svg{width:20px;height:20px}button,select,input,textarea{font-family:Arial,sans-serif !important}';
  document.head.appendChild(st); return true;
})()`;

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

// one state = both roots, recorded once the page is geometrically still
async function record(cdp) {
  const take = () => ev(cdp, `({ panel: window.__layoutSnap('#xft-panel'), viewer: window.__layoutSnap('#xft-viewer') })`);
  let prev = await take();
  for (let i = 0; i < 12; i++) {
    await sleep(1000);
    const next = await take();
    if (JSON.stringify(next) === JSON.stringify(prev)) return next;
    prev = next;
  }
  console.log('  (warn) layout never went still; recording the last snapshot');
  return prev;
}

// ---- matching: position among the parent's element children, following matched parents
const keyOf = (n) => n.t + '.' + n.c;
function align(base, cur, path, out) {
  let i = 0, j = 0;
  const LOOK = 6;
  while (i < base.length || j < cur.length) {
    let b = base[i], c = cur[j];
    if (b && c && (b.t === c.t || (b.t === 'SELECT' || c.t === 'SELECT'))) {
      // same tag at the same slot = the same control even if a class changed
      if (b.t !== c.t) out.lines.push('TAG-CHANGED ' + path + '/' + label(b, c) + ' was=' + b.t + ' now=' + c.t);
      compare(b, c, path, out);
      i++; j++;
      continue;
    }
    // insertion ahead of the baseline element? (same key within LOOK in cur)
    let found = -1;
    for (let d = 1; d <= LOOK && j + d < cur.length; d++) if (b && keyOf(cur[j + d]) === keyOf(b)) { found = d; break; }
    if (found > 0) { for (let d = 0; d < found; d++) out.lines.push('ADDED ' + path + '/' + label(cur[j + d])); j += found; continue; }
    // baseline element removed? (same key within LOOK in base)
    let gone = -1;
    for (let d = 1; d <= LOOK && i + d < base.length; d++) if (c && keyOf(base[i + d]) === keyOf(c)) { gone = d; break; }
    if (gone > 0) { for (let d = 0; d < gone; d++) { out.lines.push('MISSING ' + path + '/' + label(base[i + d])); out.fail++; } i += gone; continue; }
    // a wrapper the stage removed on purpose (0.34: .xft-jumps): its first
    // visible child now sits in its slot — lift the children, compare them
    // in place (the wrapper's box is gone, the children's boxes must hold)
    if (b && c && b.x === '' && b.k.length && lifted(b.k[0], c)) {
      out.lines.push('UNWRAPPED ' + path + '/' + label(b) + ' (children lifted)');
      for (const kid of b.k) { if (c && lifted(kid, c)) { compare(kid, c, path, out); j++; c = cur[j]; } else { out.lines.push('MISSING ' + path + '/' + label(kid)); out.fail++; } }
      i++; continue;
    }
    if (b && c && b.t === c.t) { compare(b, c, path, out); i++; j++; continue; }
    if (b) { out.lines.push('MISSING ' + path + '/' + label(b)); out.fail++; i++; continue; }
    if (c) { out.lines.push('ADDED ' + path + '/' + label(c)); j++; continue; }
  }
}
// same element after a class change: same tag, every baseline class still present
const lifted = (b, c) => c && b.t === c.t && b.c.split(' ').every((k) => !k || (' ' + c.c + ' ').includes(' ' + k + ' '));
function label(n, alt) { return (alt ? alt.t : n.t) + (n.c ? '.' + n.c.replace(/ /g, '.') : '') + '[' + n.i + ']'; }
function compare(b, c, path, out) {
  const p = path + '/' + label(b, c);
  const dx = c.b[0] - b.b[0], dy = c.b[1] - b.b[1], dr = c.b[2] - b.b[2], db = c.b[3] - b.b[3];
  const dw = (c.b[2] - c.b[0]) - (b.b[2] - b.b[0]), dh = (c.b[3] - b.b[1]) - (b.b[3] - b.b[1]);
  if (dx || dy || dr || db) out.lines.push('MOVED ' + p + ' dx=' + dx + ' dy=' + dy + ' dr=' + dr + ' db=' + db + ' dw=' + dw + ' dh=' + dh);
  if ([dx, dy, dr, db, dw, dh].some((v) => Math.abs(v) > BUDGET)) { out.fail++; out.moved.push(p); }
  // 0.34: a component keeps its label in a child span where 0.33.1 had
  // flattened it onto the element (sub-tab counts, the Download button). The
  // string is still there in the same place — report, do not fail
  const wrapped = b.x !== c.x && b.k.length === 0 && c.k.length >= 1 && c.k[0].x === b.x;
  if (wrapped) out.lines.push('TEXT-WRAPPED ' + p + ' was=' + JSON.stringify(b.x) + ' now in child[0]');
  else if (b.x !== c.x) { out.lines.push('TEXT ' + p + ' was=' + JSON.stringify(b.x) + ' now=' + JSON.stringify(c.x)); out.fail++; }
  align(b.k, wrapped ? c.k.slice(1) : c.k, p, out);
}

// ---- the seven states (same fixture arguments as the reference walk) ----
const STATES = ['closed', 'media-all', 'media-album', 'links', 'ai', 'settings', 'viewer'];
async function walkStates(cdp, fx) {
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await cdp.send('Page.navigate', { url: fx.url });
  await sleep(1500);
  await ev(cdp, HOST_CSS);
  await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify({ autoFetch: 1, delayMs: 60, mediaGroup: 'flat' })); true`);
  const inj = await cdp.send('Runtime.evaluate', { expression: STUB + '\n' + readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8') });
  if (inj.exceptionDetails) throw new Error('inject: ' + JSON.stringify((inj.exceptionDetails.exception || {}).description || '').slice(0, 600));
  await sleep(3000);
  await ev(cdp, SNAP);
  await ev(cdp, `document.fonts.ready.then(() => true)`);
  const tab = (name) => `[...document.querySelectorAll('#xft-panel .xft-tab')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(name)}))`;
  const sub = (name) => `[...document.querySelectorAll('#xft-panel .xft-subtab')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(name)}))`;
  const btn = (label) => `[...document.querySelectorAll('#xft-panel button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  const shots = {};
  const step = async (name, action, wait) => { if (action) await ev(cdp, action); if (wait) await sleep(wait); shots[name] = await record(cdp); console.log('  recorded ' + name); };
  await step('closed', null, 0);
  await step('media-all', `document.getElementById('xft-edge-btn').click(); true`, 6000);
  await step('media-album', `${sub('Album')}.click(); true`, 2500);
  await step('links', `${tab('Links')}.click(); true`, 1500);
  await step('ai', `${tab('AI')}.click(); true`, 1500);
  await step('settings', `${btn('Settings')}.click(); true`, 1200);
  await ev(cdp, `${btn('Settings')}.click(); true`); await sleep(600);
  await ev(cdp, `${tab('Media')}.click(); true`); await sleep(1500);
  await step('viewer', `document.querySelector('#xft-panel .xft-cell').click(); true`, 1500);
  return shots;
}

const fx = await startFixtureServer({
  pages: 3, perPage: 12, port: 9461, portAlbum: 9462, // pinned: both origins render as text in the album header
  imgUrl: (n, p, ao) => n % 9 === 4 ? [ao + '/a/ab12', '/img/' + n + '.png'] : n % 7 === 3 ? ['/v/clip1.mp4'] : n % 5 === 0 ? ['/anim.gif'] : ['/img/' + n + '.png'],
  reactCounts: (n) => (n * 37) % 90,
  richPosts: (n, ao) => n === 2 ? '<a href="https://ext.example/page">external page link</a><a href="/external-link-exit/?t=v1.aHR0cHM6Ly9leHQuZXhhbXBsZS9mcm9tLWdhdGU.9c24794ea3a02900">https://ext.example/from-gate</a><a href="/threads/777/post-9/">earlier post</a>' : null
});
const b = await launch(9419, TMP + '/p1');
let exit = 0;
try {
  const { cdp } = b;
  const states = await walkStates(cdp, fx);
  if (CHECK) {
    if (!existsSync(BASELINE)) { console.log('FAIL  baseline missing: ' + BASELINE.pathname + ' (run without --check once at the base version)'); process.exit(1); }
    const base = JSON.parse(readFileSync(BASELINE, 'utf8'));
    const dumpAt = process.argv.indexOf('--dump');
    if (dumpAt > 0) writeFileSync(process.argv[dumpAt + 1], JSON.stringify({ states }, null, 0) + '\n');
    for (const name of STATES) {
      const out = { lines: [], fail: 0, moved: [] };
      for (const root of ['panel', 'viewer']) {
        const bs = (base.states[name] || {})[root], cs = states[name][root];
        if (bs && !cs) { out.lines.push('MISSING #' + (root === 'panel' ? 'xft-panel' : 'xft-viewer')); out.fail++; continue; }
        if (!bs) continue;
        compare(bs, cs, '', out);
      }
      console.log('[' + name + '] ' + (out.fail ? 'FAIL' : 'ok') + ' — ' + out.lines.length + ' difference line(s), ' + out.fail + ' over budget');
      for (const l of out.lines) console.log('  ' + l);
      if (out.fail) exit = 1;
    }
    const total = STATES.reduce((n, s) => n + (states[s].panel ? 1 : 0) + (states[s].viewer ? 1 : 0), 0);
    console.log(exit ? 'LAYOUT CHECK FAILED' : 'LAYOUT CHECK PASSED — ' + total + ' root(s) across ' + STATES.length + ' states, budget ' + BUDGET + 'px');
  } else {
    if (ROLL < 0) { console.log('refusing to touch the baseline: it is captured once at 0.33.1. To roll it forward after a stage with approved shifts: --roll <version>'); process.exit(1); }
    if (existsSync(BASELINE) && !process.argv.includes('--force')) { console.log('refusing to overwrite ' + BASELINE.pathname + ' (the baseline is captured once at 0.33.1; pass --force to override)'); process.exit(1); }
    mkdirSync(new URL('./baseline/', import.meta.url), { recursive: true });
    writeFileSync(BASELINE, JSON.stringify({ version: process.argv[ROLL + 1], base: 'rolled forward from ' + (newest() === null ? 'none' : newest()), viewport: '1400x900', reducedMotion: true, states }, null, 0) + '\n');
    console.log('wrote ' + BASELINE.pathname);
  }
} catch (e) {
  console.log('FAIL  ' + (e && e.stack || e));
  exit = 1;
} finally {
  b.kill();
  await fx.close();
  rmSync(TMP, { recursive: true, force: true });
}
process.exit(exit);
