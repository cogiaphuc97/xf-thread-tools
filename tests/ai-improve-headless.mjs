// Headless AI improvements probe (0.52.0) against the LOCAL fixture server +
// a tiny local NDJSON chat endpoint.
//   node tests/ai-improve-headless.mjs
// Verifies: stable streaming text/caret without per-tick markdown rebuild,
// Enter during pending does not abort, trailer stripped + follow-up chips
// render/click, context meter/details UI, quick prompt row, history trimming.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { startFixtureServer } from './fixture-server.mjs';

const CHROME = '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-aiimp-' + process.pid;
const PORT = 9449;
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
  const auths = [];
  const tagReqs = [];
  const srv = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      auths.push({ url: req.url, method: req.method, auth: req.headers.authorization || '' });
      if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' }); res.end(); return; }
      if (req.url === '/api/tags') {
        tagReqs.push(req.url);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ models: [{ name: 'probe-model', details: { context_length: 8192 } }] }));
        return;
      }
      if (req.url === '/slow/api/tags') {
        tagReqs.push(req.url);
        res.setHeader('Content-Type', 'application/json');
        setTimeout(() => {
          res.end(JSON.stringify({ models: [
            { name: 'stale-model', details: { context_length: 65536 } },
            { name: 'stale-two', details: { context_length: 8192 } }
          ] }));
        }, 700);
        return;
      }
      if (req.url === '/api/chat' && req.method === 'POST') {
        let b = {};
        try { b = JSON.parse(body || '{}'); } catch (e) {}
        const msgs = b.messages || [];
        reqs.push({ messages: msgs, num_ctx: b.options && b.options.num_ctx });
        const last = String((msgs[msgs.length - 1] || {}).content || '');
        if (/^no newline$/.test(last)) {
          // final SSE-shaped data line arrives WITHOUT a trailing newline
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write('data: {"message":{"content":"Head "}}\n');
          res.end('data: {"message":{"content":"Tail"}}');
          return;
        }
        let parts = [];
        let interval = 70;
        if (/please slow/.test(last)) {
          parts = ['**Slow** ', ...Array.from({ length: 40 }, (_, i) => 'w' + i + ' ')];
          interval = 120;
        } else if (/fetch slow/.test(last)) {
          parts = ['Fetch ', ...Array.from({ length: 40 }, (_, i) => 'p' + i + ' ')];
          interval = 120;
        } else if (/^huge$/.test(last)) {
          parts = ['H'.repeat(6000)];
          interval = 10;
        } else if (/How do top posts compare/.test(last)) {
          parts = ['Chip ', 'answer.'];
          interval = 120;
        } else if (/What risks do posters mention/.test(last)) {
          parts = ['Risks ', 'answer.'];
          interval = 120;
        } else if (/^junk$/.test(last)) {
          parts = ['Real answer.\n', '<<<NEXT>>>\n', 'Nhãn ngắn: Câu hỏi tiếp theo đầy đủ?\n', 'Câu hỏi: Bạn muốn biết thêm gì?\n', 'Short label: Full follow-up question?\n'];
          interval = 10;
        } else {
          parts = ['## Answer\n', '**bold** ', 'body\n', 'line2\n', '<<<NE', 'XT>>>\n', 'Compare posts:', ' How do top posts compare?\n', 'Main risks:', ' What risks do posters mention?\n', 'More links:', ' Which links are useful?\n'];
        }
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        let i = 0;
        const t = setInterval(() => {
          i++;
          if (i <= parts.length) res.write(JSON.stringify({ message: { content: parts[i - 1] } }) + '\n');
          else { res.write(JSON.stringify({ done: true }) + '\n'); clearInterval(t); res.end(); }
        }, interval);
        res.on('close', () => clearInterval(t));
        return;
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { port: srv.address().port, reqs, auths, tagReqs, close: () => new Promise((r) => srv.close(() => r())) };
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
      await sleep(400);
    };
    const waitFor = async (expr, ms) => { const t0 = Date.now(); let v = null; for (;;) { v = await ev(cdp, expr); if (v) return v; if (Date.now() - t0 > (ms || 8000)) return v; await sleep(60); } };
    const type = (v) => ev(cdp, `(() => { const ta = document.querySelector('#xft-panel .xft-ai-input'); ta.ui({ value: ${JSON.stringify(v)} }); return true; })()`);
    const key = (shift) => ev(cdp, `(() => { const ta = document.querySelector('#xft-panel .xft-ai-input'); const e = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: ${shift ? 'true' : 'false'}, bubbles: true, cancelable: true }); ta.dispatchEvent(e); return e.defaultPrevented; })()`);
    const logInfo = () => ev(cdp, `(() => {
      const log = document.querySelector('#xft-panel .xft-ai-log');
      if (!log) return null;
      return {
        users: [...log.querySelectorAll('.xft-ai-user')].map((e) => e.textContent),
        assts: [...log.querySelectorAll('.xft-ai-asst')].map((e) => e.textContent),
        pend: !!log.querySelector('.xft-ai-pend'),
        pendText: (log.querySelector('.xft-ai-pend') || {}).textContent || '',
        pendKids: log.querySelector('.xft-ai-pend') ? log.querySelector('.xft-ai-pend').childNodes.length : 0,
        pendStrong: !!(log.querySelector('.xft-ai-pend') && log.querySelector('.xft-ai-pend').querySelector('strong')),
        pendCaret: !!log.querySelector('.xft-ai-pend .xft-ai-caret'),
        btn: (document.querySelector('#xft-panel .xft-ai-send') || {}).textContent || '',
        val: (document.querySelector('#xft-panel .xft-ai-input') || {}).value || ''
      };
    })()`);
    const waitIdle = async (count, ms) => {
      const t0 = Date.now();
      let st = null;
      for (;;) {
        st = await logInfo();
        if (st && !st.pend && st.assts.length >= count && st.btn === 'Send') return st;
        if (Date.now() - t0 > (ms || 8000)) return st;
        await sleep(70);
      }
    };
    const readStore = () => ev(cdp, `(() => { try { return localStorage.getItem('xft_xfThreadTools:aiChat') || ''; } catch (e) { return ''; } })()`);

    await cdp.send('Page.navigate', { url: fx.url });
    await sleep(1500);
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify(${JSON.stringify({ autoFetch: 0, rowCap: 500, mediaGroup: 'flat', aiModel: 'probe-model', aiBase: base, aiKey: 'legacy-probe-key' })})); localStorage.setItem('xft_xfThreadTools:aiKey', JSON.stringify('legacy-probe-key')); true`);
    await inject();
    await openAi();
    await waitFor(`!!document.querySelector('#xft-panel .xft-ai-log')`, 5000);

    // 1) quick prompts + context meter/details UI
    const quick = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-ai-quick button')].map((b) => ({ label: b.textContent, dis: b.disabled }))`);
    const meter = await ev(cdp, `!!document.querySelector('#xft-panel .xft-ai-meter')`);
    const infoBefore = await ev(cdp, `(() => { const e = document.querySelector('#xft-panel .xft-ai-ctxinfo'); return e ? { hidden: e.hasAttribute('hidden'), disp: getComputedStyle(e).display, text: e.textContent } : null; })()`);
    await ev(cdp, `document.querySelector('#xft-panel .xft-ai-ctxtoggle').click(); true`);
    await sleep(350);
    const infoOpen = await ev(cdp, `(() => { const e = document.querySelector('#xft-panel .xft-ai-ctxinfo'); return e ? { hidden: e.hasAttribute('hidden'), disp: getComputedStyle(e).display, lines: [...e.querySelectorAll('.xft-ai-ctxline')].map((x) => x.textContent) } : null; })()`);
    check('quick prompts: 5 EN chips (Summarize/Top posts/Debates/Links/Warnings)',
      JSON.stringify(quick.map((b) => b.label)) === JSON.stringify(['Summarize', 'Top posts', 'Debates', 'Links', 'Warnings']), JSON.stringify(quick));
    check('context UI: meter present, details hidden by default then toggle opens Thread/Chat history/Window lines',
      !!meter && !!infoBefore && infoBefore.hidden === true && infoBefore.disp === 'none' && !!infoOpen && infoOpen.hidden === false && infoOpen.disp !== 'none'
      && infoOpen.lines.length === 3 && /^Thread:/.test(infoOpen.lines[0]) && /^Chat history:/.test(infoOpen.lines[1]) && /^Window:/.test(infoOpen.lines[2]),
      JSON.stringify({ meter, infoBefore, infoOpen }));

    // 2) send via Enter; sample streaming pending node/caret stability + plain text
    await type('hello');
    const ent = await key(false);
    await waitFor(`(() => { const p = document.querySelector('#xft-panel .xft-ai-pend'); return !!p && !!p.querySelector('.xft-ai-caret') && p.textContent.replace('…', '').length > 0; })()`, 3000);
    const mid1 = await ev(cdp, `(() => { const p = document.querySelector('#xft-panel .xft-ai-pend'); if (!p) return null; window.__pend = p; window.__tn = p.firstChild; window.__caret = p.querySelector('.xft-ai-caret'); return { text: p.textContent, kids: p.childNodes.length, strong: !!p.querySelector('strong') }; })()`);
    // Enter while pending + draft: stream continues, draft kept
    await type('draft keep');
    await key(false);
    await sleep(200);
    const midEnter = await logInfo();
    const quickPending = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-ai-quick button')].map((b) => b.disabled)`);
    await sleep(250);
    const mid2 = await ev(cdp, `(() => { const p = document.querySelector('#xft-panel .xft-ai-pend'); if (!p) return null; const caret = p.querySelector('.xft-ai-caret'); return { text: p.textContent, kids: p.childNodes.length, strong: !!p.querySelector('strong'), samePend: p === window.__pend, sameTn: p.firstChild === window.__tn, sameCaret: caret === window.__caret, reqs: ${ai.reqs.length} }; })()`);
    await sleep(250);
    const mid3 = await ev(cdp, `(() => { const p = document.querySelector('#xft-panel .xft-ai-pend'); return p ? { text: p.textContent } : null; })()`);
    const done1 = await waitIdle(1, 8000);
    const quickAfter = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-ai-quick button')].map((b) => b.disabled)`);
    const followDisp = await ev(cdp, `(() => { const r = document.querySelector('#xft-panel .xft-ai-followups'); return r ? getComputedStyle(r).display : null; })()`);
    const chipInfo = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-ai-followups button')].map((b) => ({ label: b.textContent, title: b.title }))`);
    const store1 = await readStore();
    check('streaming: pending uses plain text (no markdown children) with one stable text node + caret; trailer hidden while streaming',
      !!mid1 && mid1.kids === 2 && mid1.strong === false && !!mid2 && mid2.samePend && mid2.sameTn && mid2.sameCaret && mid2.kids === 2 && mid2.strong === false
      && mid1.text.replace('…', '').length > 0 && mid2.text.length > mid1.text.length
      && !/<<<|Compare posts|Main risks/.test(mid2.text) && (!mid3 || !/<<<|Compare posts|Main risks/.test(mid3.text))
      && ent === true,
      JSON.stringify({ ent, mid1, mid2, mid3 }));
    check('Enter while pending: stream not aborted, quick prompts disabled, draft kept, request count unchanged',
      !!midEnter && midEnter.pend === true && midEnter.btn === 'Stop' && midEnter.val === 'draft keep' && !!mid2 && mid2.reqs === 1
      && Array.isArray(quickPending) && quickPending.length === 5 && quickPending.every(Boolean)
      && Array.isArray(quickAfter) && quickAfter.every((v) => v === false),
      JSON.stringify({ midEnter, quickPending, quickAfter, reqs: mid2 && mid2.reqs }));
    check('completed reply strips trailer; 3 short-label chips render with full-question titles; trailer not persisted',
      !!done1 && done1.assts.length === 1 && /Answer/.test(done1.assts[0]) && !/<<<NEXT|Compare posts|Main risks/.test(done1.assts[0])
      && followDisp !== 'none'
      && JSON.stringify(chipInfo.map((c) => c.label)) === JSON.stringify(['Compare posts', 'Main risks', 'More links'])
      && chipInfo.every((c) => c.label.length <= 22 && c.title.length > c.label.length)
      && chipInfo[1].title === 'What risks do posters mention?'
      && !store1.includes('<<<NEXT') && !store1.includes('Compare posts') && !store1.includes('Main risks'),
      JSON.stringify({ done1: done1 && done1.assts, followDisp, chipInfo, store1: store1.slice(0, 300) }));

    // 3) click a chip: sends full question, chips clear during pending, answer returns
    await ev(cdp, `(() => { const b = [...document.querySelectorAll('#xft-panel .xft-ai-followups button')].find((x) => x.textContent === 'Main risks'); b.click(); return true; })()`);
    await sleep(80);
    const chipPending = await logInfo();
    const chipCleared = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-ai-followups button')].length`);
    const chipRowDisp = await ev(cdp, `(() => { const r = document.querySelector('#xft-panel .xft-ai-followups'); return r ? getComputedStyle(r).display : null; })()`);
    const done2 = await waitIdle(2, 6000);
    const lastBody = ai.reqs[ai.reqs.length - 1];
    const lastUser = (lastBody.messages[lastBody.messages.length - 1] || {}).content;
    check('follow-up chip click sends full question (not label), clears chips during pending, renders answer',
      !!chipPending && chipPending.pend === true && chipCleared === 0 && chipRowDisp === 'none' && lastUser === 'What risks do posters mention?'
      && !!done2 && done2.assts.length === 2 && done2.assts[1] === 'Risks answer.',
      JSON.stringify({ chipPending, chipCleared, chipRowDisp, lastUser, done2: done2 && done2.assts }));

    // 4) Stop keeps partial, no chips
    await type('please slow');
    await key(false);
    await sleep(700);
    await ev(cdp, `document.querySelector('#xft-panel .xft-ai-send').click(); true`);
    const stopped = await waitIdle(3, 4000);
    const chipsAfterStop = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-ai-followups button')].length`);
    check('Stop keeps partial assistant reply and leaves no follow-up chips',
      !!stopped && stopped.pend === false && /Slow/.test(stopped.assts[2] || '') && stopped.btn === 'Send' && chipsAfterStop === 0,
      JSON.stringify({ stopped: stopped && { assts: stopped.assts, btn: stopped.btn }, chipsAfterStop }));

    // 5) huge reply then small reply: next request drops old history to budget;
    // slow stream after scrolling up stays put; Stop keeps partial; details show dropped count
    await type('huge');
    await key(false);
    const doneHuge = await waitIdle(4, 6000);
    await type('after huge');
    await key(false);
    const doneAfterHuge = await waitIdle(5, 6000);
    await type('please slow');
    await key(false);
    await sleep(350);
    await ev(cdp, `document.querySelector('#xft-panel .xft-ai-log').scrollTop = 0; true`);
    await sleep(400);
    const scrollMid = await ev(cdp, `(() => { const l = document.querySelector('#xft-panel .xft-ai-log'); const p = document.querySelector('#xft-panel .xft-ai-pend'); const b = [...document.querySelectorAll('#xft-panel .xft-ai-quick button')]; return { scrollTop: l.scrollTop, scrollHeight: l.scrollHeight, clientHeight: l.clientHeight, pend: !!p, quickDis: b.every((x) => x.disabled) }; })()`);
    await ev(cdp, `document.querySelector('#xft-panel .xft-ai-send').click(); true`);
    const stopped2 = await waitIdle(6, 4000);
    const req5 = ai.reqs[ai.reqs.length - 1];
    const histAssistants = (req5.messages || []).filter((m) => m.role === 'assistant');
    const longAssist = histAssistants.some((m) => String(m.content || '').length >= 6000);
    const ctxLineText = await ev(cdp, `(() => { const e = document.querySelector('#xft-panel .xft-ai-ctxinfo'); return e ? e.textContent : ''; })()`);
    check('old history trimmed to budget: huge reply dropped, request history small, context details show dropped count',
      !!doneHuge && !!doneAfterHuge && histAssistants.length >= 1 && !longAssist
      && histAssistants.length <= 2 && /older dropped/.test(ctxLineText) && /Thread:/.test(ctxLineText),
      JSON.stringify({ doneAfterHuge: !!doneAfterHuge, histAssistants: histAssistants.map((m) => String(m.content || '').length), ctxLineText }));
    check('scroll stick: scrolling up mid-stream is not forced to bottom; Stop keeps partial; quick prompts disabled',
      !!scrollMid && scrollMid.pend === true && scrollMid.scrollHeight > scrollMid.clientHeight && scrollMid.scrollTop === 0 && scrollMid.quickDis === true
      && !!stopped2 && stopped2.pend === false && /Slow/.test(stopped2.assts[5] || '') && stopped2.btn === 'Send',
      JSON.stringify({ scrollMid, stopped2: stopped2 && { assts: stopped2.assts, btn: stopped2.btn } }));

    // 6) placeholder/generic follow-ups are dropped entirely; chip row stays hidden
    await type('junk');
    await key(false);
    const doneJunk = await waitIdle(7, 5000);
    const junkChips = await ev(cdp, `(() => { const row = document.querySelector('#xft-panel .xft-ai-followups'); return { buttons: row ? row.querySelectorAll('button').length : -1, disp: row ? getComputedStyle(row).display : null }; })()`);
    check('placeholder/generic follow-up trailer produces no chips and hides the row',
      !!doneJunk && doneJunk.assts.length === 7 && doneJunk.assts[6] === 'Real answer.'
      && !/<<<NEXT|Nhãn ngắn|Câu hỏi|Short label/.test(doneJunk.assts[6])
      && junkChips.buttons === 0 && junkChips.disp === 'none',
      JSON.stringify({ doneJunk: doneJunk && doneJunk.assts.slice(-2), junkChips }));

    // 7) final stream line without a trailing newline is flushed into the answer
    await type('no newline');
    await key(false);
    const doneNoNl = await waitIdle(8, 5000);
    check('final SSE-shaped line without trailing newline still renders completely',
      !!doneNoNl && doneNoNl.assts.length === 8 && doneNoNl.assts[7] === 'Head Tail' && doneNoNl.btn === 'Send',
      JSON.stringify({ doneNoNl: doneNoNl && doneNoNl.assts.slice(-2) }));

    // 8) fetch fallback: Stop returns stopped (not network), keeps + persists partial
    await ev(cdp, `(() => { window.__gmXHR = window.GM_xmlhttpRequest; window.GM_xmlhttpRequest = undefined; return true; })()`);
    await type('fetch slow');
    await key(false);
    const fetchMid = await waitFor(`(() => { const p = document.querySelector('#xft-panel .xft-ai-pend'); return !!p && /Fetch/.test(p.textContent) ? p.textContent : ''; })()`, 4000);
    await sleep(200);
    await ev(cdp, `document.querySelector('#xft-panel .xft-ai-send').click(); true`);
    const doneFetch = await waitIdle(9, 4000);
    await ev(cdp, `window.GM_xmlhttpRequest = window.__gmXHR; true`);
    const storeFetch = await readStore();
    const fetchErrs = await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-ai-err')].map((e) => e.textContent)`);
    check('fetch-fallback Stop keeps and stores the partial answer (stopped, not network)',
      /Fetch/.test(fetchMid || '') && !!doneFetch && doneFetch.assts.length === 9 && doneFetch.assts[8].startsWith('Fetch')
      && doneFetch.btn === 'Send' && fetchErrs.length === 0
      && /"role":"assistant","content":"Fetch/.test(storeFetch) && !/AI: (network|stopped)/.test(storeFetch),
      JSON.stringify({ fetchMid, doneFetch: doneFetch && doneFetch.assts.slice(-2), fetchErrs, storeFetch: storeFetch.slice(-300) }));

    // 9) Test connection race: slow old-base response cannot overwrite the newer base
    const waitNode = async (pred, ms) => { const t0 = Date.now(); for (;;) { if (pred()) return true; if (Date.now() - t0 > (ms || 4000)) return false; await sleep(40); } };
    await ev(cdp, `[...document.querySelectorAll('#xft-panel .xft-ai-ctxrow button')].find((b) => /AI settings/.test(b.textContent)).click(); true`);
    await sleep(450);
    const setBase = (v) => ev(cdp, `(() => {
      const row = [...document.querySelectorAll('#xft-panel .xft-ai-cfg .xft-set-row')].find((r) => (r.querySelector('.xft-text') || {}).textContent === 'Base URL');
      const inp = row ? row.querySelector('input.xft-input') : null;
      if (!inp) return false;
      inp.value = ${JSON.stringify(v)};
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    const clickTest = () => ev(cdp, `(() => {
      const row = [...document.querySelectorAll('#xft-panel .xft-ai-cfg .xft-set-row')].find((r) => (r.querySelector('.xft-text') || {}).textContent === 'Base URL');
      const btn = row ? row.querySelector('button') : null;
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    const slowBase = base + '/slow';
    const setSlow = await setBase(slowBase);
    const clickedSlow = await clickTest();
    const slowSeen = await waitNode(() => ai.tagReqs.includes('/slow/api/tags'), 3000);
    const setFast = await setBase(base);
    const clickedFast = await clickTest();
    const raceFast = await waitFor(`(() => {
      const s = JSON.parse(localStorage.getItem('xft_xfThreadTools:settings') || '{}');
      const t = document.querySelector('#xft-panel .xft-ai-testmsg');
      return s.aiModel === 'probe-model' && !!t && /Connected — 1 models/.test(t.textContent);
    })()`, 4000);
    await sleep(950);
    await ev(cdp, `document.querySelector('#xft-panel .xft-ai-ctxtoggle').click(); true`);
    await sleep(200);
    const raceAfter = await ev(cdp, `(() => {
      const s = JSON.parse(localStorage.getItem('xft_xfThreadTools:settings') || '{}');
      const t = document.querySelector('#xft-panel .xft-ai-testmsg');
      const menu = document.querySelector('#xft-panel .xft-ai-cfg .xft-menu-btn');
      const cfg = document.querySelector('#xft-panel .xft-ai-cfg');
      const win = ([...document.querySelectorAll('#xft-panel .xft-ai-ctxline')].map((e) => e.textContent).find((x) => /^Window:/.test(x))) || '';
      return { model: s.aiModel, base: s.aiBase, test: t ? t.textContent : '', menu: menu ? menu.textContent : '', stale: cfg ? /stale-model|stale-two/.test(cfg.textContent) : null, win };
    })()`);
    check('Test race: stale old-base response cannot overwrite newer model/ctx/config',
      setSlow && clickedSlow && slowSeen && setFast && clickedFast && !!raceFast
      && raceAfter.model === 'probe-model' && raceAfter.base === base && raceAfter.test === 'Connected — 1 models'
      && !raceAfter.stale && raceAfter.menu.includes('probe-model') && /num_ctx 8192/.test(raceAfter.win),
      JSON.stringify({ setSlow, clickedSlow, slowSeen, setFast, clickedFast, raceFast, raceAfter, tagReqs: ai.tagReqs }));

    // 10) legacy stored AI key never reaches an Authorization header
    const authBad = ai.auths.filter((a) => a.auth);
    check('legacy AI key is never sent in an Authorization header',
      ai.auths.length > 0 && authBad.length === 0,
      JSON.stringify({ n: ai.auths.length, bad: authBad.slice(0, 3) }));

    const errs = await ev(cdp, `window.__uiJSErrors || []`);
    check('no uncaught page errors during probe', Array.isArray(errs) && errs.length === 0, JSON.stringify(errs && errs.slice(0, 3)));

    // 11) unconfigured Send opens AI settings and preserves the draft
    await cdp.send('Page.navigate', { url: fx.url });
    await sleep(1600);
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify(${JSON.stringify({ autoFetch: 0, rowCap: 500, mediaGroup: 'flat', aiBase: base })})); localStorage.removeItem('xft_xfThreadTools:aiChat'); true`);
    await inject();
    await openAi();
    await waitFor(`!!document.querySelector('#xft-panel .xft-ai-log')`, 5000);
    const reqsBeforeCfg = ai.reqs.length;
    await type('draft before config');
    await key(false);
    await sleep(350);
    const cfgFail = await ev(cdp, `(() => {
      const ta = document.querySelector('#xft-panel .xft-ai-input');
      const cfg = document.querySelector('#xft-panel .xft-ai-cfg');
      return {
        val: ta ? ta.value : null,
        cfgHidden: cfg ? cfg.hasAttribute('hidden') : null,
        cfgDisp: cfg ? getComputedStyle(cfg).display : null,
        users: document.querySelectorAll('#xft-panel .xft-ai-user').length,
        cfgText: cfg ? cfg.textContent.slice(0, 80) : ''
      };
    })()`);
    check('unconfigured Send opens AI settings and preserves the typed draft (no request)',
      cfgFail.val === 'draft before config' && cfgFail.cfgHidden === false && cfgFail.cfgDisp !== 'none'
      && cfgFail.users === 0 && ai.reqs.length === reqsBeforeCfg,
      JSON.stringify({ cfgFail, reqsBeforeCfg, after: ai.reqs.length }));
    const errs2 = await ev(cdp, `window.__uiJSErrors || []`);
    check('no uncaught page errors after unconfigured Send', Array.isArray(errs2) && errs2.length === 0, JSON.stringify(errs2 && errs2.slice(0, 3)));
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
