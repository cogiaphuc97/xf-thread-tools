// Headless TORRENT-SEARCH probe against the LOCAL fixture server (0.43.0).
//
//   node tests/sukebei-headless.mjs
//
// Drives the per-post torrent search end to end: a bar only on posts whose
// own text carries codes (several codes, quoted text skipped); clicking it
// searches the fixture's search route per code and renders one block per
// code (count + table / "No torrents"); toggling hides and shows without a
// refetch; a second post sharing a code costs no request; a 503 pauses the
// page for a minute ("Rate-limited", nothing queued behind it is requested); results land in GM storage; the setting off
// removes every bar. Requires Chrome (headless) + the BUILT bundle. Not
// part of npm test.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { startFixtureServer } from './fixture-server.mjs';

const CHROME = '/opt/google/chrome/chrome';
const TMP = '/tmp/xf-sukebei-' + process.pid;
const PORT = 9463;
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
  // 1 page x 3 posts. Post 1: two codes (one lowercase). Post 2: none (a
  // URL slug is not a code). Post 3: a quote carries a code (skipped), its
  // own text has a shared code, the rate-limited one and an FC2 code.
  const fx = await startFixtureServer({
    pages: 1, perPage: 3, imgUrl: (n) => '/img/' + n + '.png',
    richPosts: (n) => (n === 1
      ? '<p>Grab abc-123, DEF-456 and LONG-777 today</p>'
      : n === 2
        ? '<p>nothing here https://host.tld/some-ghj-321-clip</p>'
        : '<blockquote class="bbCodeBlock bbCodeBlock--quote"><div class="bbWrapper">QQQ-111</div></blockquote><p>ABC-123 again, LIM-001, FC2-PPV-1234567 and ZZZ-999</p>')
  });

  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-features=Translate', '--window-size=1400,900',
    `--user-data-dir=${TMP}/profile`, `--remote-debugging-port=${PORT}`,
    'about:blank'
  ], { stdio: 'ignore' });
  process.on('exit', () => { try { chrome.kill('SIGKILL'); } catch (e) {} });
  let fx2 = null;
  try {
    const cdp = await connect(await pageWs());
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: fx.url });
    await sleep(1500);

    const settings = { autoFetch: 0, delayMs: 120, rowCap: 500, chunkSize: 50, sukebeiSearch: 1 };
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify(${JSON.stringify(settings)})); true`);
    await ev(cdp, `window.__XFT_SUKEBEI_ORIGIN_FOR_TESTS = ${JSON.stringify('http://127.0.0.1:' + fx.albumPort)}; true`);
    const inject = STUB + '\n' + readFileSync(new URL('../xf-thread-tools.user.js', import.meta.url), 'utf8');
    writeFileSync(TMP + '/inject.js', inject);
    const inj = await cdp.send('Runtime.evaluate', { expression: inject });
    if (inj.exceptionDetails) console.log('INJECT EXCEPTION:', JSON.stringify((inj.exceptionDetails.exception || {}).description || '').slice(0, 600));
    await sleep(1500);

    const bars = () => ev(cdp, `[...document.querySelectorAll('.xft-sukbtn')].map((b) => ({ pid: (b.closest('article').getAttribute('data-content') || '').slice(5), label: b.querySelector('span:not(.xft-sr)') ? b.querySelector('span:not(.xft-sr)').textContent : b.textContent, title: b.getAttribute('title'), inMain: !!b.closest('.message-main'), afterReplies: !!(b.previousElementSibling && b.previousElementSibling.classList.contains('xft-rbtn')) }))`);
    let b = await bars();
    check('bar only on the two posts whose own text carries a code (first code + extra count)', b.length === 2 && b[0].pid === '1' && b[0].label === 'Torrents: ABC-123 +2' && b[1].pid === '3' && b[1].label === 'Torrents: ABC-123 +3', JSON.stringify(b));
    check('bars sit in the post main cell, right after the replies bar', b.every((x) => x.inMain && x.afterReplies), JSON.stringify(b.map((x) => [x.inMain, x.afterReplies])));
    check('bar tooltip lists every code', b[0].title === 'ABC-123, DEF-456, LONG-777' && b[1].title === 'ABC-123, LIM-001, FC2-PPV-1234567, ZZZ-999', JSON.stringify(b.map((x) => x.title)));

    const inheritOk = await ev(cdp, `[...document.querySelectorAll('.xft-sukbtn')].every((x) => getComputedStyle(x).color === getComputedStyle(x.parentElement).color)`);
    check('bar text color = inherited page color (theme-safe)', inheritOk === true, 'inherit=' + inheritOk);

    // no request before a click
    const before = await fx.stats();
    check('nothing is searched before a click', !Object.keys(before).some((k) => k.indexOf('suk:') === 0), JSON.stringify(before));

    const click = (pid) => ev(cdp, `[...document.querySelectorAll('.xft-sukbtn')].find((x) => (x.closest('article').getAttribute('data-content') || '') === 'post-${pid}').click(); true`);
    const strip = (pid) => ev(cdp, `(() => {
      const art = [...document.querySelectorAll('article.message--post')].find((a) => a.getAttribute('data-content') === 'post-${pid}');
      const w = art && art.querySelector('.message-main > .xft-suk');
      if (!w) return null;
      const vis = (el) => !!el && getComputedStyle(el).display !== 'none';
      return {
        visible: vis(w),
        blocks: [...w.querySelectorAll('.xft-suk-code')].map((blk) => ({
          code: (blk.querySelector('.xft-suk-q') || {}).textContent || '',
          q: (blk.querySelector('.xft-suk-q') || { getAttribute: () => '' }).getAttribute('href'),
          status: (blk.querySelector('.xft-suk-st') || {}).textContent || '',
          spinning: !!blk.querySelector('.xft-suk-h .xft-spinner'),
          rows: [...blk.querySelectorAll('.xft-rrow:not(.xft-rhead)')].map((r) => [...r.querySelectorAll('.xft-tcell')].map((c) => { const a = c.querySelector('a'); return a ? { t: c.textContent, h: a.getAttribute('href') } : c.textContent; }))
        }))
      };
    })()`);

    await click(1);
    let s1 = null;
    for (let i = 0; i < 40; i++) { s1 = await strip(1); if (s1 && s1.blocks.length === 3 && !s1.blocks.some((x) => x.spinning)) break; await sleep(250); }
    const O = 'http://127.0.0.1:' + fx.albumPort;
    const blk = (s, code) => s && s.blocks.find((x) => x.code === code);
    check('post 1: strip opens with one block per code', !!s1 && s1.visible && s1.blocks.length === 3 && blk(s1, 'ABC-123') && blk(s1, 'DEF-456') && blk(s1, 'LONG-777'), JSON.stringify(s1));
    const a = blk(s1 || { blocks: [] }, 'ABC-123') || {};
    check('ABC-123: "2 torrents", a 7-cell table sorted by completed desc', a.status === '2 torrents' && a.rows.length === 2 && a.rows.every((r) => r.length === 7) && /view-9001/.test(JSON.stringify(a.rows[0])) === false && a.rows[0][1].h === O + '/view/9001' && a.rows[1][1].h === O + '/view/9002', JSON.stringify(a));
    check('row cells: magnet, name, size, date from the timestamp, S / L / D (no magnet on the row that lacks one)',
      !!a.rows && a.rows[0][0].h === 'magnet:?xt=urn:btih:' + 'A'.repeat(40) + '&dn=x' && a.rows[0][2] === '4.2 GiB' && a.rows[0][3] === '2023-11-14' && a.rows[0][4] === '12' && a.rows[0][5] === '3' && a.rows[0][6] === '1234' && a.rows[1][0] === '',
      JSON.stringify(a.rows));
    // 0.43.1: the name is ONE line with an ellipsis, in a column capped near
    // half the table; the magnet column sits right after it
    const geo = await ev(cdp, `(() => { const t = document.querySelector('.xft-suk .xft-rtable'); if (!t) return null; const row = t.querySelector('.xft-rrow:not(.xft-rhead)'); const name = row.children[1].querySelector('a'); const mag = row.children[0].querySelector('a'); const r = name.getBoundingClientRect(); const cs = getComputedStyle(name); return { tableW: Math.round(t.getBoundingClientRect().width), nameW: Math.round(r.width), nameH: Math.round(r.height), fs: parseFloat(cs.fontSize), ws: cs.whiteSpace, ov: cs.overflow, ell: cs.textOverflow, title: name.getAttribute('title').length, magBeforeName: mag.getBoundingClientRect().left < name.getBoundingClientRect().left, gapToSize: Math.round(row.children[2].getBoundingClientRect().left - row.children[1].getBoundingClientRect().right), magLeft: Math.round(mag.getBoundingClientRect().left - row.getBoundingClientRect().left), numRight: Math.abs(row.children[6].getBoundingClientRect().right - row.getBoundingClientRect().right) < 40 }; })()`);
    check('0.43.2 magnet column first and left; name fills the width on one line with no gap before the numbers, which end at the right edge', !!geo && geo.ws === 'nowrap' && geo.ov === 'hidden' && geo.ell === 'ellipsis' && geo.nameH <= geo.fs * 1.6 && geo.nameW > geo.tableW / 2 && geo.magBeforeName && geo.magLeft <= 12 && geo.gapToSize <= 12 && geo.numRight, JSON.stringify(geo));
    check('DEF-456: "No torrents", no table', blk(s1 || { blocks: [] }, 'DEF-456').status === 'No torrents' && blk(s1 || { blocks: [] }, 'DEF-456').rows.length === 0, JSON.stringify(blk(s1 || { blocks: [] }, 'DEF-456')));
    check('the code itself links to its search page', blk(s1 || { blocks: [] }, 'ABC-123').q === O + '/?f=0&c=2_2&q=ABC-123', JSON.stringify(blk(s1 || { blocks: [] }, 'ABC-123').q));
    const st1 = await fx.stats();
    check('one request per code', st1['suk:ABC-123'] === 1 && st1['suk:DEF-456'] === 1 && st1['suk:LONG-777'] === 1, JSON.stringify(st1));

    // 0.43.1: a long table shows five data rows at most and scrolls inside;
    // a short one is not scrolled
    const hgt = await ev(cdp, `(() => { const blks = [...document.querySelectorAll('.xft-suk .xft-suk-code')]; const g = (code) => { const blk = blks.find((b) => b.querySelector('.xft-suk-q').textContent === code); const t = blk.querySelector('.xft-rtable'); const head = t.querySelector('.xft-rhead'); const r0 = t.querySelector('.xft-rrow:not(.xft-rhead)'); return { data: t.querySelectorAll('.xft-rrow:not(.xft-rhead)').length, clientH: t.clientHeight, scrollH: t.scrollHeight, oy: getComputedStyle(t).overflowY, rowH: Math.round(r0.getBoundingClientRect().height), headH: Math.round(head.getBoundingClientRect().height), sticky: getComputedStyle(head).position }; }; return { long: g('LONG-777'), short: g('ABC-123') }; })()`);
    check('0.43.1 a long table shows at most 5 data rows and scrolls; the head is sticky', !!hgt && hgt.long.data === 7 && hgt.long.oy === 'auto' && hgt.long.clientH <= hgt.long.headH + hgt.long.rowH * 5 + 1 && (hgt.long.clientH - hgt.long.headH) / hgt.long.rowH <= 5.01 && hgt.long.scrollH > hgt.long.clientH && hgt.long.sticky === 'sticky' && hgt.short.clientH === hgt.short.scrollH, JSON.stringify(hgt));
    // toggle: hide, show, no refetch
    await click(1); await sleep(200);
    let h = await strip(1);
    const hiddenOnce = !!h && !h.visible;
    await click(1); await sleep(300);
    h = await strip(1);
    const st2 = await fx.stats();
    check('toggle hides then shows the strip, no refetch', hiddenOnce && !!h && h.visible && st2['suk:ABC-123'] === 1 && st2['suk:DEF-456'] === 1, JSON.stringify({ hiddenOnce, visible: h && h.visible, abc: st2['suk:ABC-123'] }));

    // post 3: shared code from the cache, the limited code, then the stop
    await click(3);
    let s3 = null;
    for (let i = 0; i < 40; i++) { s3 = await strip(3); if (s3 && s3.blocks.length === 4 && !s3.blocks.some((x) => x.spinning)) break; await sleep(250); }
    const st3 = await fx.stats();
    check('post 3: a shared code costs no request', !!s3 && blk(s3, 'ABC-123').status === '2 torrents' && st3['suk:ABC-123'] === 1, JSON.stringify({ blocks: s3 && s3.blocks.map((x) => x.code + ':' + x.status), abc: st3['suk:ABC-123'] }));
    // the limited code answered its 503 at once; the FC2 search was already
    // in flight beside it (two wide) and resolved normally; the code queued
    // BEHIND them was never requested
    check('a rate-limit reply shows "Rate-limited" and pauses the page: a code queued behind it is not requested', !!s3 && blk(s3, 'LIM-001').status === 'Rate-limited — try again later' && blk(s3, 'FC2-PPV-1234567').status === 'No torrents' && blk(s3, 'ZZZ-999').status === 'Rate-limited — try again later' && st3['suk:LIM-001'] === 1 && st3['suk:FC2-PPV-1234567'] === 1 && st3['suk:ZZZ-999'] === undefined, JSON.stringify({ blocks: s3 && s3.blocks.map((x) => x.code + ':' + x.status), lim: st3['suk:LIM-001'], fc2: st3['suk:FC2-PPV-1234567'], zzz: st3['suk:ZZZ-999'] }));

    const stored = await ev(cdp, `(() => { const v = JSON.parse(localStorage.getItem('xft_xfThreadTools:sukebei') || 'null'); if (!v) return null; const h = v['jav:ABC-123'] || {}; return { hit: (h.t || []).length, none: ((v['jav:DEF-456'] || {}).t || []).length, lim: !!v['jav:LIM-001'] }; })()`);
    check('results persist in GM storage (hit + none; a rate limit is not stored)', !!stored && stored.hit === 2 && stored.none === 0 && stored.lim === false, JSON.stringify(stored));

    // the setting off: no bar anywhere
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify(Object.assign(${JSON.stringify(settings)}, { sukebeiSearch: 0 }))); true`);
    await cdp.send('Page.navigate', { url: fx.url + '?again' });
    await sleep(1200);
    await ev(cdp, `window.__XFT_SUKEBEI_ORIGIN_FOR_TESTS = ${JSON.stringify(O)}; true`);
    await cdp.send('Runtime.evaluate', { expression: inject });
    await sleep(1500);
    const off = await ev(cdp, `document.querySelectorAll('.xft-sukbtn, .xft-suk').length`);
    check('setting off: no torrent bar on any post', off === 0, 'els=' + off);

    // ---- phase 2 (M8): queued strip drain, stop pause, resume after cooldown ----
    fx2 = await startFixtureServer({
      pages: 1, perPage: 2, imgUrl: (n) => '/img/' + n + '.png',
      richPosts: (n) => (n === 1 ? '<p>QAA-001 QBB-002</p>' : '<p>LIM-001</p>')
    });
    const O2 = 'http://127.0.0.1:' + fx2.albumPort;
    await cdp.send('Page.navigate', { url: fx2.url });
    await sleep(1500);
    await ev(cdp, `localStorage.setItem('xft_xfThreadTools:settings', JSON.stringify(${JSON.stringify(settings)})); true`);
    await ev(cdp, `window.__XFT_SUKEBEI_ORIGIN_FOR_TESTS = ${JSON.stringify(O2)}; true`);
    await cdp.send('Runtime.evaluate', { expression: inject });
    await sleep(1500);
    // post 2's LIM self-limits at once; post 1's first code starts while the
    // second is queued behind it -> the queued block must render limited
    await ev(cdp, `(() => { const bs = [...document.querySelectorAll('.xft-sukbtn')]; const f = (pid) => bs.find((b) => (b.closest('article').getAttribute('data-content') || '') === 'post-' + pid); f(2).click(); f(1).click(); return true; })()`);
    let sp2 = null;
    for (let i = 0; i < 40; i++) {
      sp2 = await strip(1);
      if (sp2 && sp2.blocks.length === 2 && !sp2.blocks.some((x) => x.spinning)) break;
      await sleep(250);
    }
    const stP2 = await fx2.stats();
    const qaaP = sp2 && sp2.blocks.find((x) => x.code === 'QAA-001');
    const qbbP = sp2 && sp2.blocks.find((x) => x.code === 'QBB-002');
    check('M8 queued strip drains to "Rate-limited" (no spinner) when another code gets 503', !!qbbP && qbbP.status === 'Rate-limited — try again later' && !!qaaP && qaaP.status === 'No torrents' && (stP2['suk:LIM-001'] || 0) === 1 && (stP2['suk:QAA-001'] || 0) === 1 && stP2['suk:QBB-002'] === undefined, JSON.stringify({ blocks: sp2 && sp2.blocks.map((x) => [x.code, x.status, x.spinning]), lim: stP2['suk:LIM-001'], qaa: stP2['suk:QAA-001'], qbb: stP2['suk:QBB-002'] }));
    const sLimP = await strip(2);
    check('M8 rate-limit reply shows "Rate-limited" and pauses later searches', !!sLimP && sLimP.blocks.some((x) => x.code === 'LIM-001' && x.status === 'Rate-limited — try again later' && !x.spinning), JSON.stringify(sLimP && sLimP.blocks));
    // resume after the 60s cooldown: time-travel past it, then reopen the strip
    await ev(cdp, `(() => { const real = Date.now.bind(Date); Date.now = () => real() + 65000; return true; })()`);
    await click(1); await sleep(120);
    await click(1);
    let sResP = null;
    for (let i = 0; i < 40; i++) {
      sResP = await strip(1);
      if (sResP && sResP.blocks.length === 2 && !sResP.blocks.some((x) => x.spinning) && (sResP.blocks.find((x) => x.code === 'QBB-002') || {}).status === 'No torrents') break;
      await sleep(250);
    }
    const stResP = await fx2.stats();
    const resQbb = sResP && sResP.blocks.find((x) => x.code === 'QBB-002');
    check('M8 after cooldown, reopening retries the limited code once and keeps cached results', !!resQbb && resQbb.status === 'No torrents' && (stResP['suk:QBB-002'] || 0) === 1 && (stResP['suk:QAA-001'] || 0) === 1, JSON.stringify({ blocks: sResP && sResP.blocks.map((x) => [x.code, x.status]), qbb: stResP['suk:QBB-002'], qaa: stResP['suk:QAA-001'] }));
  } finally {
    try { chrome.kill('SIGKILL'); } catch (e) {}
    if (fx2) { try { await fx2.close(); } catch (e) {} }
    await fx.close();
    rmSync(TMP, { recursive: true, force: true });
  }
  const failed = results.filter((r) => !r.ok);
  console.log((failed.length ? 'FAILED — ' : 'ALL PASS — ') + results.length + ' checks, ' + failed.length + ' failed');
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.log('PROBE ERROR: ' + (e && e.stack || e)); process.exit(2); });
