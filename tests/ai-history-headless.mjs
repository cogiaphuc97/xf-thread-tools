// Headless AI chat history persistence probe (0.50.1) against the LOCAL
// fixture server + a tiny local NDJSON chat endpoint.
//   node tests/ai-history-headless.mjs
// Verifies: completed messages persist to GM storage (no pending/streaming
// partial), reload restores them with the draft untouched, the API key never
// enters the persisted value/DOM, and New chat clears the stored thread.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { startFixtureServer } from './fixture-server.mjs';

const CHROME = '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-aihist-' + process.pid;
const PORT = 9448;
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
        reqs.push({ n: (b.messages || []).length, auth: req.headers.authorization || '' });
        const slow = /slow/.test(q);
        const parts = slow ? ['**Hello** ', ...Array.from({ length: 40 }, (_, i) => 'w' + i + ' ')] : ['## Head\n', '**bold** reply\n', 'end'];
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        let i = 0;
        const t = setInterval(() => {
          i++;
          if (i <= parts.length) res.write(JSON.stringify({ message: { content: parts[i - 1] } }) + '\n');
          else { res.write(JSON.stringify({ done: true }) + '\n'); clearInterval(t); res.end(); }
        }, slow ? 120 : 60);
        res.on('close', () => clearInterval(t));
        return;
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { port: srv.address().port, reqs, close: () => new Promise((r) => srv.close(() => r())) };
}
async function main() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP + '/profile', { recursive: true });
  const fx = await startFixtureServer({ pages: 1, perPage: 3, imgUrl: () => [] });
  const ai = await startAiServer();
  const base = 'http://127.0.0.1:' + ai.port;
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
    const openAi = async () => {
      for (let i = 0; i < 200 && !(await ev(cdp, `!!document.getElementById('xft-edge-btn')`)); i++) await sleep(10);
      await ev(cdp, `document.getElementById('xft-edge-btn').click(); true`);
      await sleep(400);
      await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-tab')].find((b) => /AI/.test(b.textContent)).click(); true`);
      await sleep(300);
    };
    const logInfo = () => ev(cdp, `(() => {
      const log = document.querySelector('#xft-panel .xft-ai-log');
      if (!log) return null;
      return {
        kids: log.childNodes.length,
        users: [...log.querySelectorAll('.xft-ai-user')].map((e) => e.textContent),
        assts: [...log.querySelectorAll('.xft-ai-asst')].map((e) => e.textContent),
        notes: [...log.querySelectorAll('.xft-ai-note')].map((e) => e.textContent),
        errs: [...log.querySelectorAll('.xft-ai-err')].map((e) => e.textContent),
        pend: !!log.querySelector('.xft-ai-pend'),
        empty: !!log.querySelector('.xft-ai-empty'),
        btn: (document.querySelector('#xft-panel .xft-ai-send') || {}).textContent || '',
        val: (document.querySelector('#xft-panel .xft-ai-input') || {}).value
      };
    })()`);
    const waitLog = async (pred, ms) => { let st = null; const t0 = Date.now(); for (;;) { st = await logInfo(); if (st && pred(st)) return st; if (Date.now() - t0 > (ms || 8000)) return st; await sleep(80); } };
    const readStore = () => ev(cdp, `(() => { const raw = localStorage.getItem('xft_xfThreadTools:aiChat'); if (raw === null) return { raw: null, store: null }; try { return { raw, store: JSON.parse(raw) }; } catch (e) { return { raw, store: null }; } })()`);
    const type = (v) => ev(cdp, `(() => { const ta = document.querySelector('#xft-panel .xft-ai-input'); ta.ui({ value: ${JSON.stringify(v)} }); return true; })()`);
    const clickSend = () => ev(cdp, `document.querySelector('#xft-panel .xft-ai-send').click(); true`);
    const msgOf = (store) => { const keys = Object.keys(store || {}); return keys.length === 1 ? store[keys[0]] : null; };

    await cdp.send('Page.navigate', { url: fx.url });
    await sleep(1500);
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify(${JSON.stringify({ autoFetch: 0, rowCap: 500, mediaGroup: 'flat', aiModel: 'probe-model', aiBase: base })})); localStorage.setItem('xft_xfThreadTools:aiKey', JSON.stringify('secret-probe-key')); true`);
    await inject();
    await openAi();
    await waitLog((s) => s.empty, 5000);

    // 1) quick question: completed user+assistant persist
    await type('first question');
    await clickSend();
    const firstDone = await waitLog((s) => s.users.length === 1 && s.assts.length === 1 && !s.pend, 8000);
    check('first reply renders user + assistant', firstDone && firstDone.users[0] === 'first question' && /Head/.test(firstDone.assts[0]) && /end/.test(firstDone.assts[0]), JSON.stringify(firstDone));
    const store1 = await readStore();
    const ent1 = msgOf(store1.store);
    const okRoles1 = !!ent1 && ent1.msgs.length === 2 && ent1.msgs.map((m) => m.role).join(',') === 'user,assistant';
    check('completed messages persist to GM storage key xfThreadTools:aiChat (sanitized role/content)',
      okRoles1 && ent1.msgs[0].content === 'first question' && /Head/.test(ent1.msgs[1].content) && ent1.msgs.every((m) => Object.keys(m).sort().join(',') === 'content,role'),
      JSON.stringify(store1));
    check('API key never appears in persisted chat value', store1.raw !== null && !store1.raw.includes('secret-probe-key'));

    // 2) slow reply: while pending no pending/streaming residue is stored; Stop persists the partial
    await type('please be slow');
    await clickSend();
    await sleep(800);
    const midDom = await logInfo();
    const midStore = await readStore();
    const midEnt = msgOf(midStore.store);
    check('mid-stream storage has no pending marker or streaming field',
      !!midDom && midDom.pend === true && !!midEnt && midEnt.msgs.every((m) => !('pending' in m) && !('streamText' in m) && m.role !== 'pending') && !/pending|streamText/i.test(midStore.raw || ''),
      JSON.stringify({ domPend: midDom && midDom.pend, raw: midStore.raw }));
    await clickSend(); // Stop
    const stopped = await waitLog((s) => s.assts.length === 2 && !s.pend && s.btn === 'Send', 4000);
    const store2 = await readStore();
    const ent2 = msgOf(store2.store);
    check('Stop keeps and persists the partial assistant reply (4 completed messages, no pend)',
      !!stopped && /Hello/.test(stopped.assts[1]) && !!ent2 && ent2.msgs.length === 4 && ent2.msgs.map((m) => m.role).join(',') === 'user,assistant,user,assistant' && /Hello/.test(ent2.msgs[3].content),
      JSON.stringify({ stopped, ent2 }));

    // 3) reload + re-inject with the same GM storage: history restores, draft works
    await cdp.send('Page.navigate', { url: fx.url });
    await sleep(1600);
    await inject();
    await openAi();
    const restored = await waitLog((s) => s.users.length === 2 && s.assts.length === 2 && !s.pend, 5000);
    check('reload restores this thread\'s persisted chat history in order',
      !!restored && restored.users[0] === 'first question' && restored.users[1] === 'please be slow' && /Head/.test(restored.assts[0]) && /Hello/.test(restored.assts[1]) && restored.empty === false && restored.val === '',
      JSON.stringify(restored));
    await type('keep this draft');
    await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-ai-ctxrow button')].find((b) => /AI settings/.test(b.textContent)).click(); true`);
    await sleep(500);
    const afterToggle = await logInfo();
    const keyInDom = await ev(cdp, `document.body.innerHTML.includes('secret-probe-key')`);
    check('restored history survives an AI view rebuild and the live draft is preserved; API key not in DOM',
      !!afterToggle && afterToggle.val === 'keep this draft' && afterToggle.users.length === 2 && afterToggle.assts.length === 2 && !keyInDom,
      JSON.stringify({ afterToggle, keyInDom }));

    // 4) New chat clears persisted history for the thread
    await ev(cdp, `document.querySelector('#xft-panel .xft-ai-clear').click(); true`);
    const cleared = await waitLog((s) => s.empty && s.users.length === 0 && s.assts.length === 0, 3000);
    const store3 = await readStore();
    check('New chat clears the log and removes the thread entry from GM storage',
      !!cleared && store3.store && Object.keys(store3.store).length === 0,
      JSON.stringify({ cleared, store3 }));
    await cdp.send('Page.navigate', { url: fx.url });
    await sleep(1600);
    await inject();
    await openAi();
    const emptyAfter = await waitLog((s) => s.empty && s.users.length === 0 && s.assts.length === 0, 5000);
    check('after New chat + reload the AI tab starts empty again', !!emptyAfter, JSON.stringify(emptyAfter));

    // 5) threadKey namespacing: same thread id under another subpath/origin is isolated
    await type('main scope question');
    await clickSend();
    const mainScoped = await waitLog((s) => s.users.length === 1 && s.assts.length === 1 && !s.pend, 8000);
    const scopedStore = await readStore();
    const scopedKeys = Object.keys(scopedStore.store || {});
    const mainKey = scopedKeys[0] || '';
    let mainParts = null;
    try { mainParts = JSON.parse(mainKey); } catch (e) {}
    check('chat history key is namespaced by origin + base + route + thread id',
      !!mainScoped && scopedKeys.length === 1 && Array.isArray(mainParts)
      && mainParts[0] === new URL(fx.url).origin && mainParts[1] === '' && mainParts[2] === 'threads' && mainParts[3] === '777',
      JSON.stringify({ scopedKeys, mainParts, flush: scopedStore.raw.slice(0, 120) }));
    // simulate the shared GM store also holding the same thread id on another origin
    const otherKey = JSON.stringify(['http://elsewhere.test', '', 'threads', '777']);
    await ev(cdp, `(() => {
      const raw = JSON.parse(localStorage.getItem('xft_xfThreadTools:aiChat') || '{}');
      raw[${JSON.stringify(otherKey)}] = { msgs: [{ role: 'user', content: 'other origin only' }], at: Date.now() + 5000 };
      localStorage.setItem('xft_xfThreadTools:aiChat', JSON.stringify(raw));
      return true;
    })()`);
    const subUrl = fx.url.replace('/threads/777/', '/phpBB2/threads/777/');
    await cdp.send('Page.navigate', { url: subUrl });
    await sleep(1600);
    await inject();
    await openAi();
    const subEmpty = await waitLog((s) => s.empty && s.users.length === 0 && s.assts.length === 0, 5000);
    check('same thread id under a different subpath does not restore the main forum history (nor another origin)',
      !!subEmpty && subEmpty.empty === true && subEmpty.users.length === 0 && subEmpty.assts.length === 0,
      JSON.stringify(subEmpty));
    await type('subpath question');
    await clickSend();
    const subScoped = await waitLog((s) => s.users.length === 1 && s.assts.length === 1 && !s.pend && s.users[0] === 'subpath question', 8000);
    const bothStore = await readStore();
    const keyList = Object.keys(bothStore.store || {});
    let subKey = '';
    let subParts = null;
    for (const k of keyList) {
      let p = null;
      try { p = JSON.parse(k); } catch (e) {}
      if (Array.isArray(p) && p[1] === '/phpBB2') { subKey = k; subParts = p; }
    }
    check('subpath thread stores under its own namespaced key and keeps main/origin entries separate',
      !!subScoped && !!subParts && subParts[0] === new URL(fx.url).origin && subParts[2] === 'threads' && subParts[3] === '777'
      && subKey !== mainKey && !!bothStore.store[mainKey] && bothStore.store[mainKey].msgs[0].content === 'main scope question'
      && bothStore.store[subKey].msgs[0].content === 'subpath question'
      && !JSON.stringify(bothStore.store[subKey].msgs).includes('main scope question')
      && !!bothStore.store[otherKey] && bothStore.store[otherKey].msgs[0].content === 'other origin only',
      JSON.stringify({ keyList, subParts, mainMsgs: bothStore.store[mainKey] && bothStore.store[mainKey].msgs, subMsgs: bothStore.store[subKey] && bothStore.store[subKey].msgs }));
    await cdp.send('Page.navigate', { url: fx.url });
    await sleep(1600);
    await inject();
    await openAi();
    const mainRestored = await waitLog((s) => s.users.length === 1 && s.assts.length === 1 && !s.pend, 5000);
    check('returning to the main thread restores only its own history',
      !!mainRestored && mainRestored.users[0] === 'main scope question' && mainRestored.users.length === 1
      && !mainRestored.users.includes('subpath question'),
      JSON.stringify(mainRestored));

    check('legacy AI key never sent in an Authorization header',
      ai.reqs.length > 0 && ai.reqs.every((r) => !r.auth),
      JSON.stringify({ n: ai.reqs.length, auths: ai.reqs.map((r) => r.auth).filter(Boolean) }));

    const src = readFileSync(new URL('../src/rt-aitab.js', import.meta.url), 'utf8');
    check('rt-aitab persistence uses GM storage only (no localStorage calls)', !/localStorage\s*\./.test(src));
    const fails = results.filter((r) => !r.ok).length;
    console.log(fails ? '\n' + fails + ' FAIL' : '\nALL PASS');
    process.exitCode = fails ? 1 : 0;
  } finally {
    try { if (cdp) cdp.close(); } catch (e) {}
    try { chrome.kill('SIGKILL'); } catch (e) {}
    await sleep(100);
    await fx.close();
    await ai.close();
  }
}
main().catch((e) => { console.error('PROBE ERROR:', e && e.stack || e); process.exit(1); });
