// rt-tk-download: TikTok download/zip engine (SPEC-T5).
// Top-level declarations/state only; DOM is built in tkDlInit() and network
// work starts in tkDlStart(). Shares main() scope with the XenForo fragments:
// UI goes through ui* components, zip limits/naming through the pure helpers
// (zipStoreU8, zipLimitError, zipMaxEntrySize, partZipName, dlChunkPlan,
// dlFailClass, retryableJobIndexes, resetJobForRetry) and the anchor save
// through the existing dlSaveBlobAs (no second anchor createElement site).

const TK_DL_DEFAULTS = {
  partCap: 1024 * 1048576,
  chunkMin: 16 * 1048576,
  chunkParts: 4,
  retryMax: 2,
  ttfb: 30000,
  stall: 45000,
  read: 180000,
  watchdog: 480000,
  gap: 200,
  maxEntry: 0
};
const TK_DL_FILE_MAX = 6;
const TK_DL_FILE_ORIGIN = 4;
const TK_DL_CONN_MAX = 12;
const TK_DL_CONN_ORIGIN = 8;
const TK_DL_CFG_KEYS = ['partCap', 'chunkMin', 'chunkParts', 'retryMax', 'ttfb', 'stall', 'read', 'watchdog', 'gap', 'maxEntry'];

let tkDlTestCfg = {};
const tkDlRun = {
  phase: 'idle',
  running: false,
  cancel: false,
  total: 0,
  done: 0,
  fail: 0,
  bytes: 0,
  lastErr: '',
  zipName: '',
  onUpdate: null,
  zipBusy: false
};
const tkDlNet = {
  active: 0,
  conns: 0,
  queue: [],
  last: 0,
  waiters: [],
  originFiles: new Map(),
  originConns: new Map()
};
const tkDlTimers = new Set();
let tkDlSeq = 0;
let tkDlJobs = [];
let tkDlSaved = [];
let tkDlLastOpts = null;
let tkDlPartJobs = [];
let tkDlPartBytes = 0;
let tkDlPartNo = 0;
let tkDlSealQ = [];
let tkDlSealing = false;
let tkDlRunOver = false;
let tkDlFailPins = [];
let tkDlSpeedWin = [];
let tkDlDashAt = 0;
const tkDlUi = {
  inited: false,
  host: null,
  barHidden: true,
  barEl: null,
  nameEl: null,
  spdEl: null,
  retryFailedEl: null,
  retryRemEl: null,
  stopEl: null,
  closeEl: null,
  progEl: null,
  pctEl: null,
  statEls: [],
  listEl: null,
  emptyWrap: null,
  noteEl: null
};

function tkDlIsLocal() {
  return typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(String(location.hostname || ''));
}

function tkDlCfg() {
  const out = {};
  for (const k of Object.keys(TK_DL_DEFAULTS)) {
    const v = tkDlTestCfg[k];
    out[k] = (typeof v === 'number' && isFinite(v) && v >= 0) ? v : TK_DL_DEFAULTS[k];
  }
  return out;
}

function tkDlConfigPatch(patch) {
  if (patch && typeof patch === 'object') {
    for (const k of TK_DL_CFG_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(patch, k)) continue;
      if (patch[k] === null) { delete tkDlTestCfg[k]; continue; }
      const v = Number(patch[k]);
      if (Number.isFinite(v) && v >= 0) tkDlTestCfg[k] = v;
    }
  }
  return tkDlCfg();
}

function tkDlMB(n) {
  return ((Number(n) || 0) / 1048576).toFixed(1) + ' MB';
}

function tkDlCleanUrl(u) {
  if (typeof u !== 'string') return '';
  const s = u.trim();
  if (!s) return '';
  try {
    const p = new URL(s);
    if (p.protocol !== 'http:' && p.protocol !== 'https:') return '';
    if (p.username || p.password) return '';
    return s;
  } catch (e) {
    return '';
  }
}

function tkDlUrlOrigin(url) {
  try {
    const base = (typeof location !== 'undefined' && location && location.href) ? location.href : undefined;
    return new URL(String(url), base).origin;
  } catch (e) {
    return '*';
  }
}

function tkDlHeaderStr(h) {
  if (!h) return '';
  if (typeof h === 'string') return h;
  if (Array.isArray(h)) {
    return h.map((x) => {
      if (Array.isArray(x)) return String(x[0] || '') + ': ' + String(x[1] || '');
      return String((x && (x.name || x[0])) || '') + ': ' + String((x && (x.value || x[1])) || '');
    }).join('\r\n');
  }
  return String(h);
}

function tkDlHeader(h, name) {
  const s = tkDlHeaderStr(h);
  if (!s) return '';
  const esc = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp('(?:^|[\\r\\n])\\s*' + esc + '\\s*:\\s*([^\\r\\n]*)', 'i').exec(s);
  return m ? m[1].trim() : '';
}

function tkDlRetryAfter(h) {
  const v = tkDlHeader(h, 'retry-after');
  if (!v) return 0;
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function tkDlParseCR(h) {
  const v = tkDlHeader(h, 'content-range');
  if (!v) return null;
  const m = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(v);
  if (!m) return null;
  return { start: parseInt(m[1], 10), end: parseInt(m[2], 10), total: m[3] === '*' ? 0 : parseInt(m[3], 10) };
}

function tkDlSniffHeader(kind, contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (/text\/html|application\/xhtml|text\/xml|application\/xml/.test(ct)) return 'HTML response';
  if (kind === 'image' && /^video\//.test(ct)) return 'content mismatch';
  if (kind === 'video' && /^image\//.test(ct)) return 'content mismatch';
  return '';
}

function tkDlValidateBytes(u8) {
  if (!u8 || !u8.length) return 'empty response';
  const n = Math.min(u8.length, 64);
  let i = 0;
  if (u8.length >= 3 && u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) i = 3;
  while (i < n && (u8[i] === 0x20 || u8[i] === 0x09 || u8[i] === 0x0a || u8[i] === 0x0d)) i++;
  if (i < n && u8[i] === 0x3c) return 'HTML response';
  return '';
}

function tkDlBlobU8(blob) {
  if (blob instanceof Uint8Array) return Promise.resolve(blob);
  if (blob && typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer().then((ab) => new Uint8Array(ab));
  }
  return Promise.reject(new Error('no bytes'));
}

// ---- timers (all engine timers tracked so stop/error clears them) --------
function tkDlLater(fn, ms) {
  let id = 0;
  id = setTimeout(() => {
    tkDlTimers.delete(id);
    try { fn(); } catch (e) { /* ignore */ }
  }, ms);
  tkDlTimers.add(id);
  return id;
}

function tkDlUnsetTimer(id) {
  if (!id) return;
  try { clearTimeout(id); } catch (e) { /* ignore */ }
  tkDlTimers.delete(id);
}

function tkDlCancelAllTimers() {
  for (const id of Array.from(tkDlTimers)) {
    try { clearTimeout(id); } catch (e) { /* ignore */ }
  }
  tkDlTimers.clear();
}

function tkDlCtxLater(ctx, fn, ms) {
  let id = 0;
  id = setTimeout(() => {
    tkDlTimers.delete(id);
    ctx.timers.delete(id);
    try { fn(); } catch (e) { /* ignore */ }
  }, ms);
  tkDlTimers.add(id);
  ctx.timers.add(id);
  return id;
}

// ---- state snapshot ------------------------------------------------------
function tkDlState() {
  const jobs = tkDlJobs.map((j) => ({
    key: j.key,
    state: j.state,
    errWhy: j.errWhy || '',
    loaded: j.loaded || 0,
    total: j.total || 0
  }));
  let retainedBytes = 0;
  let held = 0;
  for (const j of tkDlJobs) {
    if (j.blob) {
      held++;
      retainedBytes += j.blob.byteLength || 0;
    }
  }
  return {
    phase: tkDlRun.phase,
    running: !!tkDlRun.running,
    total: tkDlRun.total,
    done: tkDlRun.done,
    fail: tkDlRun.fail,
    bytes: tkDlRun.bytes,
    parts: tkDlPartNo,
    jobs: jobs,
    lastErr: tkDlRun.lastErr || '',
    error: tkDlRun.lastErr || '',
    zipBusy: !!tkDlRun.zipBusy,
    seq: tkDlSeq,
    active: tkDlNet.active,
    conns: tkDlNet.conns,
    queue: tkDlNet.queue.length,
    waiters: tkDlNet.waiters.length,
    retainedBytes: retainedBytes,
    held: held,
    partJobs: tkDlPartJobs.length,
    partBytes: tkDlPartBytes,
    sealQ: tkDlSealQ.length,
    sealing: !!tkDlSealing,
    saved: tkDlSaved.slice(),
    originFiles: Array.from(tkDlNet.originFiles.entries())
  };
}

function tkDlNotify() {
  try {
    if (typeof tkDlRun.onUpdate === 'function') tkDlRun.onUpdate(tkDlState());
  } catch (e) { /* callback never breaks the run */ }
}

function tkDlRefresh() {
  tkDlRender();
  tkDlNotify();
}

function tkDlDashTick() {
  if (tkDlRun.phase !== 'fetch') return;
  const now = performance.now();
  if (now - tkDlDashAt < 120) return;
  tkDlDashAt = now;
  tkDlRefresh();
}

// ---- dashboard UI (ui* components only) ----------------------------------
function tkDlInit(hostEl) {
  if (typeof document === 'undefined' || !hostEl || typeof hostEl.appendChild !== 'function') return false;
  if (!tkDlUi.inited) {
    const nameEl = uiText({ className: 'xft-dlname' });
    const spdEl = uiText({ className: 'xft-dlspd' });
    const retryFailedEl = uiButton({
      label: 'Retry failed',
      className: 'xft-btn xft-dlretry',
      hidden: true,
      onClick: () => { tkDlRetry('failed'); }
    });
    const retryRemEl = uiButton({
      label: 'Retry remaining',
      className: 'xft-btn xft-dlretry',
      hidden: true,
      onClick: () => { tkDlRetry('remaining'); }
    });
    const stopEl = uiButton({
      label: 'Stop',
      className: 'xft-btn xft-dlstop',
      hidden: true,
      onClick: () => { tkDlStop(); }
    });
    const closeEl = uiButton({
      label: 'Close',
      icon: 'x',
      iconOnly: true,
      className: 'xft-btn xft-dlclose',
      hidden: true,
      onClick: () => { tkDlClose(); }
    });
    const top = uiLayout({ className: 'xft-dltop', children: [nameEl, spdEl, retryFailedEl, retryRemEl, stopEl, closeEl] });
    const progEl = uiProgress({ className: 'xft-dlprog' });
    const pctEl = uiText({ className: 'xft-dlpct' });
    const progRow = uiLayout({ className: 'xft-dlprogrow', children: [progEl, pctEl] });
    const s0 = uiText({});
    const s1 = uiText({});
    const s2 = uiText({});
    const statsEl = uiLayout({ className: 'xft-dlstats', children: [s0, s1, s2] });
    const emptyEl = uiEmpty({ message: 'No download jobs.' });
    const emptyWrap = uiEl({ tag: 'div', attrs: { hidden: true }, children: [emptyEl] });
    const listEl = uiEl({ tag: 'div', className: 'xft-dlrows', attrs: { hidden: true } });
    const noteEl = uiNote({ tone: 'error', hidden: true, children: '' });
    const barEl = uiEl({
      tag: 'div',
      className: 'xft-dlbar',
      attrs: { hidden: true },
      children: [top, progRow, statsEl, emptyWrap, listEl, noteEl]
    });
    tkDlUi.nameEl = nameEl;
    tkDlUi.spdEl = spdEl;
    tkDlUi.retryFailedEl = retryFailedEl;
    tkDlUi.retryRemEl = retryRemEl;
    tkDlUi.stopEl = stopEl;
    tkDlUi.closeEl = closeEl;
    tkDlUi.progEl = progEl;
    tkDlUi.pctEl = pctEl;
    tkDlUi.statEls = [s0, s1, s2];
    tkDlUi.listEl = listEl;
    tkDlUi.emptyWrap = emptyWrap;
    tkDlUi.noteEl = noteEl;
    tkDlUi.barEl = barEl;
    tkDlUi.inited = true;
  }
  if (tkDlUi.barEl && tkDlUi.barEl.parentNode !== hostEl) hostEl.appendChild(tkDlUi.barEl);
  tkDlUi.host = hostEl;
  tkDlRender();
  return true;
}

function tkDlClose() {
  if (!tkDlUi.inited) return false;
  if (tkDlRun.running || tkDlRun.phase === 'zip' || tkDlRun.zipBusy) return false;
  tkDlUi.barHidden = true;
  tkDlRender();
  return true;
}

function tkDlRowEl(job) {
  if (!job._rowEl) job._rowEl = uiProgressRow({});
  return job._rowEl;
}

function tkDlRenderRows() {
  const listEl = tkDlUi.listEl;
  if (!listEl) return;
  const want = [];
  for (const j of tkDlJobs) if (j.state === 'run') want.push(j);
  for (const j of tkDlFailPins) if (want.indexOf(j) < 0) want.push(j);
  for (const el of Array.from(listEl.children)) {
    const j = tkDlJobs.find((x) => x._rowEl === el);
    if (!j || want.indexOf(j) < 0) {
      el.remove();
      if (j) j._rowEl = null;
    }
  }
  let ref = null;
  for (let i = want.length - 1; i >= 0; i--) {
    const el = tkDlRowEl(want[i]);
    if (el.parentNode !== listEl || el.nextSibling !== ref) listEl.insertBefore(el, ref);
    ref = el;
  }
  for (const j of want) {
    const fail = j.state === 'fail';
    const p = j.total > 0 ? Math.min(100, Math.floor(((j.loaded || 0) / j.total) * 100)) : 0;
    tkDlRowEl(j).ui({
      label: j.name,
      title: j.name,
      value: fail ? 100 : p,
      max: 100,
      percent: fail ? null : (j.total > 0 ? p + '%' : '...'),
      icon: fail ? 'x' : null,
      meta: tkDlMB(j.loaded || 0),
      badge: fail ? (j.errWhy || 'failed') : (j.badge || null),
      tone: fail ? 'destructive' : null
    });
  }
}

function tkDlRender() {
  if (!tkDlUi.inited || !tkDlUi.barEl) return;
  const ph = tkDlRun.phase;
  const running = !!tkDlRun.running;
  const zipBusy = !!tkDlRun.zipBusy || ph === 'zip';
  const idleLike = !running && !zipBusy && ph !== 'fetch' && ph !== 'zip';
  const st = tkDlUi.statEls;
  const barCls = ph === 'zip' ? 'xft-dlbar xft-dlzip' : (running ? 'xft-dlbar xft-dl-run' : 'xft-dlbar');
  tkDlUi.barEl.ui({ className: barCls, attrs: { hidden: !!tkDlUi.barHidden } });
  tkDlUi.nameEl.ui({ value: tkDlRun.zipName || 'media.zip', title: tkDlRun.zipName || 'media.zip' });
  const emptyShow = tkDlRun.total === 0 && (ph === 'done' || ph === 'stopped') && !tkDlRun.lastErr;
  tkDlUi.emptyWrap.ui({ attrs: { hidden: !emptyShow } });
  if (ph === 'fetch') {
    const finished = tkDlRun.total ? tkDlRun.done + tkDlRun.fail : 0;
    const pct = tkDlRun.total ? Math.floor((finished / tkDlRun.total) * 100) : 0;
    tkDlUi.progEl.ui({ value: pct, max: 100, tone: null });
    tkDlUi.pctEl.ui({ value: pct + '%' });
    st[0].ui({ value: finished + '/' + tkDlRun.total + ' files | ' + tkDlMB(tkDlRun.bytes), icon: null, className: '' });
    st[1].ui({ value: tkDlRun.done ? String(tkDlRun.done) : '', icon: tkDlRun.done ? 'check' : null, className: tkDlRun.done ? 'xft-dl-ok' : '' });
    st[2].ui({ value: tkDlRun.fail ? String(tkDlRun.fail) : '', icon: tkDlRun.fail ? 'x' : null, className: tkDlRun.fail ? 'xft-dl-bad' : '' });
    tkDlUi.spdEl.ui({ value: tkDlMB(tkDlRun.bytes) });
    tkDlUi.listEl.ui({ attrs: { hidden: false } });
    tkDlRenderRows();
  } else if (ph === 'zip') {
    tkDlUi.progEl.ui({ value: 1, max: 1, tone: null });
    tkDlUi.pctEl.ui({ value: '100%' });
    st[0].ui({ value: 'Zipping ' + tkDlRun.done + ' files | ' + tkDlMB(tkDlRun.bytes), icon: null, className: '' });
    st[1].ui({ value: '', icon: null, className: '' });
    st[2].ui({ value: '', icon: null, className: '' });
    tkDlUi.spdEl.ui({ value: '' });
    tkDlUi.listEl.ui({ attrs: { hidden: true } });
  } else if (ph === 'done' || ph === 'stopped') {
    tkDlUi.progEl.ui({ value: ph === 'done' ? 1 : 0, max: 1, tone: null });
    tkDlUi.pctEl.ui({ value: ph === 'done' ? '100%' : '' });
    let sum = '';
    if (tkDlRun.lastErr) sum = tkDlRun.lastErr;
    else if (tkDlRun.total === 0) sum = 'Nothing to download.';
    else {
      sum = (ph === 'stopped' ? 'Stopped - ' : 'Saved ')
        + tkDlRun.done + '/' + tkDlRun.total + ' files'
        + (tkDlRun.fail ? ' | ' + tkDlRun.fail + ' failed' : '')
        + ' | ' + tkDlMB(tkDlRun.bytes);
    }
    st[0].ui({ value: sum, icon: null, className: '' });
    st[1].ui({ value: '', icon: null, className: '' });
    st[2].ui({ value: '', icon: null, className: '' });
    tkDlUi.spdEl.ui({ value: '' });
    const showRows = tkDlFailPins.length > 0 && !tkDlUi.barHidden;
    tkDlUi.listEl.ui({ attrs: { hidden: !showRows } });
    if (showRows) tkDlRenderRows();
  } else {
    tkDlUi.progEl.ui({ value: 0, max: 1, tone: null });
    tkDlUi.pctEl.ui({ value: '' });
    st[0].ui({ value: '', icon: null, className: '' });
    st[1].ui({ value: '', icon: null, className: '' });
    st[2].ui({ value: '', icon: null, className: '' });
    tkDlUi.spdEl.ui({ value: '' });
    tkDlUi.listEl.ui({ attrs: { hidden: true } });
  }
  const failCount = tkDlJobs.filter((j) => j && j.state === 'fail').length;
  const remaining = tkDlJobs.filter((j) => j && j.state !== 'done').length;
  tkDlUi.stopEl.ui({ hidden: !(running && ph === 'fetch') });
  tkDlUi.closeEl.ui({
    hidden: !(idleLike && ph !== 'idle' && ph !== 'fetch' && ph !== 'zip' && !tkDlUi.barHidden)
  });
  tkDlUi.retryFailedEl.ui({
    hidden: !(idleLike && ph !== 'idle' && !tkDlUi.barHidden && failCount > 0)
  });
  tkDlUi.retryRemEl.ui({
    hidden: !(ph === 'stopped' && idleLike && !tkDlUi.barHidden && remaining > 0)
  });
  tkDlUi.noteEl.ui({ hidden: !tkDlRun.lastErr, tone: 'error', children: tkDlRun.lastErr || '' });
}

function tkDlPinFail(job) {
  tkDlFailPins.push(job);
  if (tkDlFailPins.length > 4) tkDlFailPins.shift();
}

// ---- slot / connection pools --------------------------------------------
function tkDlSlotMoveOrigin(job, origin) {
  if (!job || !origin || job._slotSeq !== tkDlSeq || job._slotOrigin === origin) return;
  const old = job._slotOrigin || tkDlUrlOrigin(job.candidates && job.candidates[0]);
  if (old && old !== origin) tkDlNet.originFiles.set(old, Math.max(0, (tkDlNet.originFiles.get(old) || 0) - 1));
  tkDlNet.originFiles.set(origin, (tkDlNet.originFiles.get(origin) || 0) + 1);
  job._slotOrigin = origin;
}

function tkDlSlotRelease(job) {
  if (!job || job._slotSeq !== tkDlSeq) return;
  job._slotSeq = -1;
  tkDlNet.active = Math.max(0, tkDlNet.active - 1);
  const o = job._slotOrigin || tkDlUrlOrigin(job.candidates && job.candidates[0]);
  tkDlNet.originFiles.set(o, Math.max(0, (tkDlNet.originFiles.get(o) || 0) - 1));
  if (tkDlRun.running) tkDlPump();
}

function tkDlPump() {
  if (!tkDlRun.running) return;
  const gap = tkDlCfg().gap;
  while (tkDlNet.queue.length) {
    if (tkDlNet.active >= TK_DL_FILE_MAX) return;
    let idx = -1;
    for (let i = 0; i < tkDlNet.queue.length; i++) {
      const j = tkDlNet.queue[i];
      const o = tkDlUrlOrigin(j.candidates && j.candidates[0]);
      if ((tkDlNet.originFiles.get(o) || 0) < TK_DL_FILE_ORIGIN) { idx = i; break; }
    }
    if (idx < 0) return;
    const job = tkDlNet.queue.splice(idx, 1)[0];
    const origin = tkDlUrlOrigin(job.candidates && job.candidates[0]);
    job._slotSeq = tkDlSeq;
    job._slotOrigin = origin;
    tkDlNet.active++;
    tkDlNet.originFiles.set(origin, (tkDlNet.originFiles.get(origin) || 0) + 1);
    const now = Date.now();
    const wait = Math.max(0, tkDlNet.last + gap - now);
    tkDlNet.last = now + wait;
    const seq = tkDlSeq;
    tkDlLater(() => {
      if (!tkDlRun.running || seq !== tkDlSeq || job.state !== 'queue') {
        if (seq === tkDlSeq) tkDlSlotRelease(job);
        return;
      }
      tkDlRunJob(job, origin);
    }, wait);
  }
  if (tkDlNet.active === 0) tkDlFinishFetch();
}

function tkDlConnAcquire(ctx, origin, run) {
  if (!tkDlIsCurrent(ctx)) return;
  if (tkDlNet.conns < TK_DL_CONN_MAX && (tkDlNet.originConns.get(origin) || 0) < TK_DL_CONN_ORIGIN) {
    tkDlNet.conns++;
    tkDlNet.originConns.set(origin, (tkDlNet.originConns.get(origin) || 0) + 1);
    run({ run: tkDlSeq, origin: origin, released: false });
    return;
  }
  const w = { ctx: ctx, origin: origin, run: run };
  ctx.waits.push(w);
  tkDlNet.waiters.push(w);
}

function tkDlConnRelease(tok) {
  if (!tok || tok.released || tok.run !== tkDlSeq) return;
  tok.released = true;
  tkDlNet.conns = Math.max(0, tkDlNet.conns - 1);
  tkDlNet.originConns.set(tok.origin, Math.max(0, (tkDlNet.originConns.get(tok.origin) || 0) - 1));
  tkDlConnDrain();
}

function tkDlConnDrain() {
  for (let i = 0; i < tkDlNet.waiters.length;) {
    const w = tkDlNet.waiters[i];
    if (w.ctx.released || w.ctx.killed || w.ctx.runId !== tkDlSeq) { tkDlNet.waiters.splice(i, 1); continue; }
    if (tkDlNet.conns >= TK_DL_CONN_MAX || (tkDlNet.originConns.get(w.origin) || 0) >= TK_DL_CONN_ORIGIN) { i++; continue; }
    tkDlNet.waiters.splice(i, 1);
    const k = w.ctx.waits.indexOf(w);
    if (k >= 0) w.ctx.waits.splice(k, 1);
    tkDlNet.conns++;
    tkDlNet.originConns.set(w.origin, (tkDlNet.originConns.get(w.origin) || 0) + 1);
    w.run({ run: tkDlSeq, origin: w.origin, released: false });
  }
}

function tkDlCtxAbort(ctx) {
  if (!ctx) return;
  ctx.waits.length = 0;
  tkDlNet.waiters = tkDlNet.waiters.filter((w) => w.ctx !== ctx);
  for (const id of Array.from(ctx.timers)) {
    try { clearTimeout(id); } catch (e) { /* ignore */ }
    tkDlTimers.delete(id);
  }
  ctx.timers.clear();
  for (const h of Array.from(ctx.handles)) {
    try { h.abort(); } catch (e) { /* ignore */ }
  }
  ctx.handles.clear();
}

function tkDlConnFetch(ctx, origin, url, opts, cb) {
  tkDlConnAcquire(ctx, origin, (tok) => {
    if (ctx.released || ctx.killed || ctx.runId !== tkDlSeq || (opts && opts.isDead && opts.isDead())) {
      tkDlConnRelease(tok);
      cb({ why: 'cancel', status: 0, cls: 'trans' });
      return;
    }
    let h = null;
    let settled = false;
    const done = (r) => {
      if (settled) return;
      settled = true;
      tkDlConnRelease(tok);
      if (h) ctx.handles.delete(h);
      cb(r);
    };
    h = tkDlFetchX(url, opts || {}, done);
    if (h) ctx.handles.add(h);
  });
}

// ---- one HTTP GET (GM primary, fetch fallback) with leashes --------------
function tkDlFetchX(url, opts, cb) {
  const cfg = tkDlCfg();
  let settled = false;
  let firstByte = false;
  let ttfbT = 0;
  let stallT = 0;
  let readT = 0;
  let abortRq = null;
  const clearTimers = () => {
    tkDlUnsetTimer(ttfbT); ttfbT = 0;
    tkDlUnsetTimer(stallT); stallT = 0;
    tkDlUnsetTimer(readT); readT = 0;
  };
  const finish = (r) => {
    if (settled) return;
    settled = true;
    clearTimers();
    cb(r);
  };
  const failAbort = (r) => {
    if (settled) return;
    settled = true;
    clearTimers();
    if (abortRq) { try { abortRq(); } catch (e) { /* ignore */ } }
    cb(r);
  };
  const armStall = () => {
    tkDlUnsetTimer(stallT);
    stallT = tkDlLater(() => {
      if (!settled) failAbort({ why: 'stalled', status: 0, cls: 'trans' });
    }, cfg.stall);
  };
  const prog = (loaded, total) => {
    if (settled) return;
    if (!firstByte) {
      firstByte = true;
      tkDlUnsetTimer(ttfbT); ttfbT = 0;
    }
    armStall();
    if (opts.onProg) opts.onProg(loaded, total);
  };
  ttfbT = tkDlLater(() => {
    if (!settled && !firstByte) failAbort({ why: 'timeout', status: 0, cls: 'trans' });
  }, cfg.ttfb);
  if (typeof GM_xmlhttpRequest === 'function') {
    try {
      const hdrs = {};
      if (opts.range) hdrs.Range = 'bytes=' + opts.range[0] + '-' + opts.range[1];
      if (!opts.noRef && typeof location !== 'undefined' && location.origin) hdrs.Referer = location.origin + '/';
      const gmOpts = {
        method: 'GET',
        url: url,
        responseType: 'blob',
        timeout: cfg.read,
        headers: Object.keys(hdrs).length ? hdrs : undefined,
        onprogress: (r) => {
          if (r && r.loaded) prog(r.loaded, (r && r.total) | 0);
        },
        onload: (r) => {
          if (settled) return;
          const st = r && r.status !== undefined ? (r.status | 0) : 0;
          const hs = r && r.responseHeaders ? tkDlHeaderStr(r.responseHeaders) : '';
          if ((st === 200 || st === 206) && r && r.response) {
            finish({ blob: r.response, status: st, headers: hs, retryAfter: tkDlRetryAfter(hs) });
            return;
          }
          finish({ why: 'HTTP ' + st, status: st, retryAfter: tkDlRetryAfter(hs), cls: st === 0 ? 'trans' : dlFailClass(st) });
        },
        onerror: () => { finish({ why: 'network', status: 0, cls: 'trans' }); },
        ontimeout: () => { failAbort({ why: 'timeout', status: 0, cls: 'trans' }); }
      };
      const gmRq = GM_xmlhttpRequest(gmOpts);
      abortRq = () => { try { if (gmRq && gmRq.abort) gmRq.abort(); } catch (e) { /* ignore */ } };
      readT = tkDlLater(() => {
        if (!settled) failAbort({ why: 'timeout', status: 0, cls: 'trans' });
      }, cfg.read);
      return {
        abort: () => {
          if (settled) return;
          settled = true;
          clearTimers();
          try { if (abortRq) abortRq(); } catch (e) { /* ignore */ }
          cb({ why: 'cancel', status: 0, cls: 'trans' });
        }
      };
    } catch (e) {
      // unparseable URLs throw synchronously in some managers: fall through
      // to fetch, which fails cleanly and releases the slot
    }
  }
  const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  abortRq = () => { try { if (ctl) ctl.abort(); } catch (e) { /* ignore */ } };
  readT = tkDlLater(() => {
    if (!settled) failAbort({ why: 'timeout', status: 0, cls: 'trans' });
  }, cfg.read);
  const init = { method: 'GET', signal: ctl ? ctl.signal : undefined, credentials: 'omit' };
  if (opts.noRef) init.referrerPolicy = 'no-referrer';
  else if (typeof location !== 'undefined' && location.origin) init.referrer = location.origin + '/';
  fetch(url, init)
    .then(async (r) => {
      if (settled) return;
      if (!firstByte) { firstByte = true; tkDlUnsetTimer(ttfbT); ttfbT = 0; }
      const st = r.status | 0;
      const hs = Array.from(r.headers.entries()).map((x) => x[0] + ': ' + x[1]).join('\r\n');
      if (st !== 200 && st !== 206) {
        const ra = parseInt(r.headers.get('retry-after') || '0', 10) || 0;
        finish({ why: 'HTTP ' + st, status: st, retryAfter: ra, cls: dlFailClass(st) });
        return;
      }
      const cl = parseInt(r.headers.get('content-length') || '0', 10) || 0;
      if (r.body && r.body.getReader) {
        const reader = r.body.getReader();
        const chunks = [];
        let loaded = 0;
        armStall();
        for (;;) {
          const stp = await reader.read();
          if (settled) return;
          if (stp.done) break;
          chunks.push(stp.value);
          loaded += stp.value.length;
          armStall();
          prog(loaded, cl);
        }
        finish({ blob: new Blob(chunks), status: st, headers: hs, retryAfter: 0 });
        return;
      }
      const ab = await r.blob();
      finish({ blob: ab, status: st, headers: hs, retryAfter: 0 });
    })
    .catch(() => {
      if (settled) return;
      finish({ why: 'fetch failed', status: 0, cls: 'trans' });
    });
  return {
    abort: () => {
      if (settled) return;
      settled = true;
      clearTimers();
      try { if (abortRq) abortRq(); } catch (e) { /* ignore */ }
      cb({ why: 'cancel', status: 0, cls: 'trans' });
    }
  };
}

// ---- one file stream: probe, chunked parts, or single stream -------------
function tkDlStream(job, ctx, url, cb) {
  const seq = tkDlSeq;
  const origin = tkDlUrlOrigin(url);
  const cfg = tkDlCfg();
  const noRefMode = !!job.xftNoRef;
  const canChunk = !job.noChunk && typeof GM_xmlhttpRequest === 'function';
  const alive = () => tkDlIsCurrent(ctx, seq);
  let doneCalled = false;
  const done = (r) => {
    if (doneCalled) return;
    doneCalled = true;
    cb(r);
  };
  const progFor = (setTotal) => {
    let prev = 0;
    return (loaded, total) => {
      if (!alive()) return;
      if (setTotal && total > 0) job.total = total;
      const d = Math.max(0, loaded - prev);
      prev = loaded;
      const cur = job.loaded || 0;
      const cap = job.total > 0 ? job.total : Infinity;
      const next = Math.min(cap, cur + d);
      const add = Math.max(0, next - cur);
      if (add > 0) {
        job.loaded = next;
        tkDlSpeedWin.push({ t: performance.now(), b: add });
        tkDlDashTick();
      }
    };
  };
  const finishSuccess = (blob, headers, status) => {
    if (!alive()) { done({ why: 'cancel', status: 0, cls: 'trans' }); return; }
    const ct = tkDlHeader(headers, 'content-type');
    const bad = tkDlSniffHeader(job.kind, ct);
    if (bad) { done({ why: bad, status: status, cls: 'perm' }); return; }
    tkDlBlobU8(blob).then((u8) => {
      if (!alive()) { done({ why: 'cancel', status: 0, cls: 'trans' }); return; }
      const vbad = tkDlValidateBytes(u8);
      if (vbad) { done({ why: vbad, status: status, cls: 'perm' }); return; }
      done({ bytes: u8 });
    }).catch(() => {
      if (alive()) done({ why: 'blob read failed', status: 0, cls: 'trans' });
      else done({ why: 'cancel', status: 0, cls: 'trans' });
    });
  };
  const singleStream = (markNoChunk) => {
    if (!alive()) { done({ why: 'cancel', status: 0, cls: 'trans' }); return; }
    tkDlConnFetch(ctx, origin, url, { range: null, noRef: noRefMode, onProg: progFor(true) }, (r) => {
      if (!alive()) { done({ why: 'cancel', status: 0, cls: 'trans' }); return; }
      if (!r || !r.blob) { done(r || { why: 'network', status: 0, cls: 'trans' }); return; }
      if (r.status === 200) { finishSuccess(r.blob, r.headers, 200); return; }
      if (r.status === 206) {
        const cr = tkDlParseCR(r.headers);
        if (cr && cr.total > 0 && cr.start === 0 && cr.end === cr.total - 1 && r.blob.size === cr.total) {
          job.total = cr.total;
          finishSuccess(r.blob, r.headers, 206);
          return;
        }
        if (markNoChunk) job.noChunk = true;
        done({ why: 'partial without size', status: 0, cls: 'trans' });
        return;
      }
      done({ why: 'HTTP ' + r.status, status: r.status, cls: 'perm' });
    });
  };
  const probeOpts = { range: canChunk ? [0, cfg.chunkMin - 1] : null, noRef: noRefMode, onProg: progFor(!canChunk) };
  tkDlConnFetch(ctx, origin, url, probeOpts, (r) => {
    if (!alive()) { done({ why: 'cancel', status: 0, cls: 'trans' }); return; }
    if (!r || !r.blob) { done(r || { why: 'network', status: 0, cls: 'trans' }); return; }
    const st = r.status | 0;
    if (st === 200) { finishSuccess(r.blob, r.headers, 200); return; }
    if (st !== 206) { done({ why: 'HTTP ' + st, status: st, cls: dlFailClass(st) }); return; }
    if (!canChunk) {
      const cr = tkDlParseCR(r.headers);
      if (cr && cr.total > 0 && cr.start === 0 && cr.end === cr.total - 1 && r.blob.size === cr.total) {
        job.total = cr.total;
        finishSuccess(r.blob, r.headers, 206);
        return;
      }
      done({ why: 'partial without size', status: 0, cls: 'trans' });
      return;
    }
    const cr = tkDlParseCR(r.headers);
    if (!cr || !(cr.total > 0)) {
      job.noChunk = true;
      singleStream(true);
      return;
    }
    const total = cr.total;
    if (total < cfg.chunkMin) {
      if (r.blob.size === total) {
        job.total = total;
        finishSuccess(r.blob, r.headers, 206);
        return;
      }
      job.noChunk = true;
      singleStream(true);
      return;
    }
    const plan = dlChunkPlan(total, cfg.chunkParts, cfg.chunkMin);
    if (!plan.length) { done({ why: 'empty response', status: 0, cls: 'perm' }); return; }
    job.total = total;
    job.loaded = Math.min(job.loaded || 0, total);
    const probeBlob = r.blob;
    const probeLen = probeBlob ? probeBlob.size : 0;
    if (probeLen <= 0 || probeLen > total) {
      done({ why: 'part size mismatch', status: 0, cls: 'trans' });
      return;
    }
    if (probeLen === total) {
      finishSuccess(probeBlob, r.headers, 206);
      return;
    }
    // Reuse the probe body as the prefix of byte 0..total-1 and fetch only
    // the uncovered remainder of each planned part. This avoids discarding
    // the probe (part0 != chunkMin) and avoids re-requesting a whole single-
    // part file when chunkMin <= total <= 2*chunkMin.
    const need = [];
    for (let pi = 0; pi < plan.length; pi++) {
      let ps = plan[pi][0];
      const pe = plan[pi][1];
      if (pe < probeLen) continue;
      if (ps < probeLen) ps = probeLen;
      if (ps > pe) continue;
      need.push({ s: ps, e: pe });
    }
    if (!need.length) {
      finishSuccess(probeBlob, r.headers, 206);
      return;
    }
    const results = new Array(need.length);
    let left = need.length;
    let dead = false;
    const finishParts = (res) => {
      if (doneCalled) return;
      dead = true;
      done(res);
    };
    const killSiblings = () => {
      dead = true;
      for (const h of Array.from(ctx.handles)) {
        try { h.abort(); } catch (e) { /* ignore */ }
      }
    };
    const runSeg = (i) => {
      if (dead || !alive()) return;
      const s = need[i].s;
      const e = need[i].e;
      tkDlConnFetch(ctx, origin, url, {
        range: [s, e],
        noRef: noRefMode,
        onProg: progFor(false),
        isDead: () => dead
      }, (rr) => {
        if (dead) return;
        if (!alive()) { dead = true; return; }
        if (rr && rr.blob) {
          if (rr.status === 200) {
            if (rr.blob.size === total) {
              killSiblings();
              dead = true;
              finishSuccess(rr.blob, rr.headers, 200);
              return;
            }
            killSiblings();
            finishParts({ why: 'part size mismatch', status: 0, cls: 'trans' });
            return;
          }
          if (rr.status !== 206 || rr.blob.size !== e - s + 1) {
            killSiblings();
            finishParts({ why: 'part size mismatch', status: 0, cls: 'trans' });
            return;
          }
          const pcr = tkDlParseCR(rr.headers);
          if (pcr && pcr.total > 0 && (pcr.start !== s || pcr.end !== e || pcr.total !== total)) {
            killSiblings();
            finishParts({ why: 'part size mismatch', status: 0, cls: 'trans' });
            return;
          }
          results[i] = rr.blob;
          if (--left === 0) {
            dead = true;
            let sum = probeLen;
            let okAll = true;
            for (let k = 0; k < results.length; k++) {
              const b = results[k];
              if (!b) okAll = false;
              else sum += b.size;
            }
            if (!okAll || sum !== total) {
              finishParts({ why: 'part size mismatch', status: 0, cls: 'trans' });
              return;
            }
            finishSuccess(new Blob([probeBlob].concat(results)), r.headers, 206);
          }
          return;
        }
        killSiblings();
        finishParts(rr || { why: 'network', status: 0, cls: 'trans' });
      });
    };
    for (let i = 0; i < need.length; i++) runSeg(i);
  });
}

// ---- job attempt / candidates / retries ---------------------------------
function tkDlIsCurrent(ctx) {
  return !!ctx && !ctx.killed && !ctx.released && ctx.runId === tkDlSeq;
}

function tkDlAttempt(job, ci, tryN, rel, ctx) {
  const seq = tkDlSeq;
  if (!tkDlIsCurrent(ctx)) { rel(); return; }
  const url = job.candidates[ci];
  if (!url) { rel(); return; }
  if (tryN === 0) {
    job.noChunk = false;
    job.xftNoRef = false;
  }
  job.badge = '';
  job.loaded = 0;
  job.total = 0;
  job._curUrl = url;
  tkDlSlotMoveOrigin(job, tkDlUrlOrigin(url));
  const cfg = tkDlCfg();
  const failWith = (why, status, retryAfter, clsOverride) => {
    if (!tkDlIsCurrent(ctx) || seq !== tkDlSeq) { rel(); return; }
    const cls = clsOverride || dlFailClass(status);
    if (cls === 'trans' && tryN < cfg.retryMax) {
      const wait = retryAfter > 0 ? Math.min(30000, retryAfter * 1000) : (tryN === 0 ? 2000 : 6000);
      job.badge = 'retry ' + (tryN + 1) + '/' + cfg.retryMax;
      job.errWhy = why;
      tkDlRefresh();
      tkDlCtxLater(ctx, () => {
        if (!tkDlIsCurrent(ctx) || seq !== tkDlSeq) { rel(); return; }
        job.badge = '';
        tkDlAttempt(job, ci, tryN + 1, rel, ctx);
      }, wait);
      return;
    }
    if (ci + 1 < job.candidates.length) {
      job.badge = '';
      job.noChunk = false;
      job.xftNoRef = false;
      job.loaded = 0;
      job.total = 0;
      job.errWhy = '';
      tkDlAttempt(job, ci + 1, 0, rel, ctx);
      return;
    }
    job.state = 'fail';
    job.badge = '';
    job.errWhy = why || 'failed';
    tkDlRun.fail++;
    tkDlPinFail(job);
    tkDlRefresh();
    rel();
  };
  const stream = (u) => {
    if (!tkDlIsCurrent(ctx) || seq !== tkDlSeq) { rel(); return; }
    tkDlSlotMoveOrigin(job, tkDlUrlOrigin(u));
    tkDlStream(job, ctx, u, (r) => {
      if (!tkDlIsCurrent(ctx) || seq !== tkDlSeq) { rel(); return; }
      if (r && r.bytes) {
        const c = tkDlCfg();
        let cap = zipMaxEntrySize(job.entry);
        if (c.maxEntry > 0 && c.maxEntry < cap) cap = c.maxEntry;
        if (r.bytes.length > cap) { failWith('exceeds zip entry limit', 0, 0, 'perm'); return; }
        job.state = 'done';
        job.badge = '';
        job.errWhy = '';
        job.loaded = r.bytes.length;
        job.total = r.bytes.length;
        job.blob = r.bytes;
        tkDlRun.done++;
        tkDlRun.bytes += r.bytes.length;
        if (tkDlPartJobs.length >= ZIP_MAX_ENTRIES) tkDlSealPart();
        tkDlPartJobs.push(job);
        tkDlPartBytes += r.bytes.length;
        if (tkDlPartBytes >= tkDlCfg().partCap) tkDlSealPart();
        tkDlRefresh();
        rel();
        return;
      }
      if (r && /^HTTP 403$/.test(r.why || '') && !job.xftNoRef) {
        job.xftNoRef = true;
        job.badge = '...';
        tkDlRefresh();
        stream(u);
        return;
      }
      if (r && r.why) failWith(r.why, r.status | 0, r.retryAfter | 0, r.cls);
      else failWith('failed', 0, 0, 'trans');
    });
  };
  stream(url);
}

function tkDlRunJob(job, origin) {
  job.state = 'run';
  job.loaded = 0;
  job.total = 0;
  job.spd = 0;
  job.badge = '';
  job.errWhy = '';
  job.noChunk = false;
  job.xftNoRef = false;
  job._curUrl = job.candidates[0];
  const ctx = { released: false, killed: false, runId: tkDlSeq, origin: origin, waits: [], handles: new Set(), timers: new Set(), cancelRun: null };
  job._ctx = ctx;
  const cfg = tkDlCfg();
  let wd = 0;
  const rel = () => {
    if (ctx.released) return;
    ctx.released = true;
    if (wd) { tkDlUnsetTimer(wd); ctx.timers.delete(wd); wd = 0; }
    tkDlCtxAbort(ctx);
    tkDlSlotRelease(job);
  };
  ctx.cancelRun = rel;
  wd = tkDlCtxLater(ctx, () => {
    if (ctx.released || ctx.killed || ctx.runId !== tkDlSeq) return;
    ctx.killed = true;
    job.state = 'fail';
    job.badge = '';
    job.errWhy = 'watchdog';
    tkDlRun.fail++;
    tkDlPinFail(job);
    if (!tkDlRun.lastErr) tkDlRun.lastErr = 'stalled job (watchdog)';
    tkDlRefresh();
    rel();
  }, cfg.watchdog);
  tkDlRefresh();
  tkDlAttempt(job, 0, 0, rel, ctx);
}

// ---- zip build / save / part sealing ------------------------------------
function tkDlZipNameBase() {
  return tkDlRun.zipName || 'media.zip';
}

function tkDlBuildZip(jobs) {
  const files = jobs.map((j) => ({ name: j.entry, data: j.blob }));
  const limitErr = zipLimitError(files.map((f) => ({ name: f.name, size: f.data ? f.data.length : 0 })));
  if (limitErr) throw new Error(limitErr);
  const u8 = zipStoreU8(files);
  return new Blob([u8], { type: 'application/zip' });
}

function tkDlSaveZip(blob, fname) {
  const name = String(fname || 'media.zip');
  tkDlSaved.push(name);
  if (typeof dlSaveBlobAs === 'function') dlSaveBlobAs(blob, name);
}

function tkDlFreeAll() {
  for (const j of tkDlJobs) j.blob = null;
  for (const part of tkDlSealQ) for (const j of part) j.blob = null;
  for (const j of tkDlPartJobs) j.blob = null;
  tkDlSealQ = [];
  tkDlPartJobs = [];
  tkDlPartBytes = 0;
}

function tkDlSealPart() {
  if (!tkDlPartJobs.length) return;
  tkDlSealQ.push(tkDlPartJobs);
  tkDlPartJobs = [];
  tkDlPartBytes = 0;
  tkDlSealDrain();
}

function tkDlSealDrain() {
  if (tkDlSealing || !tkDlSealQ.length) {
    tkDlSealMaybeDone();
    return;
  }
  tkDlSealing = true;
  const seq = tkDlSeq;
  const jobs = tkDlSealQ.shift();
  tkDlLater(() => {
    if (seq !== tkDlSeq) { tkDlSealing = false; return; }
    let zip = null;
    let err = null;
    try { zip = tkDlBuildZip(jobs); } catch (e) { err = e; }
    if (seq !== tkDlSeq) {
      for (const j of jobs) j.blob = null;
      tkDlSealing = false;
      return;
    }
    if (err) {
      for (const j of jobs) j.blob = null;
      tkDlSealing = false;
      tkDlZipError(err);
      return;
    }
    tkDlPartNo++;
    const fname = partZipName(tkDlZipNameBase(), tkDlPartNo);
    tkDlSaveZip(zip, fname);
    for (const j of jobs) j.blob = null;
    tkDlSealing = false;
    if (tkDlRun.phase === 'fetch' && tkDlRun.running) tkDlRefresh();
    tkDlSealDrain();
  }, 0);
}

function tkDlSealMaybeDone() {
  if (tkDlRunOver && !tkDlSealing && !tkDlSealQ.length && !tkDlPartJobs.length && tkDlRun.phase === 'zip') {
    tkDlFreeAll();
    tkDlRun.phase = 'done';
    tkDlRun.running = false;
    tkDlRun.zipBusy = false;
    tkDlRunOver = false;
    tkDlRefresh();
  }
}

function tkDlZipError(err) {
  const msg = 'zip failed: ' + (err && err.message ? err.message : String(err));
  tkDlRun.cancel = true;
  tkDlRun.running = false;
  tkDlRun.zipBusy = false;
  tkDlRunOver = false;
  tkDlSeq++;
  tkDlCancelAllTimers();
  for (const j of tkDlJobs) {
    const c = j._ctx;
    if (c && !c.released) { c.killed = true; c.runId = -1; tkDlCtxAbort(c); c.released = true; }
    j._ctx = null;
    j._slotSeq = -1;
    j.blob = null;
    if (j.state === 'run') j.state = 'queue';
  }
  tkDlNet.queue.length = 0;
  tkDlNet.waiters.length = 0;
  tkDlNet.active = 0;
  tkDlNet.conns = 0;
  tkDlNet.originFiles.clear();
  tkDlNet.originConns.clear();
  for (const part of tkDlSealQ) for (const j of part) j.blob = null;
  for (const j of tkDlPartJobs) j.blob = null;
  tkDlPartJobs = [];
  tkDlPartBytes = 0;
  tkDlSealQ = [];
  tkDlSealing = false;
  tkDlRun.lastErr = msg;
  tkDlRun.phase = 'done';
  tkDlRun.cancel = false;
  tkDlRefresh();
}

function tkDlFinishFetch() {
  if (!tkDlRun.running || tkDlRun.cancel) return;
  tkDlRun.running = false;
  if (tkDlRun.done <= 0) {
    tkDlFreeAll();
    tkDlRun.phase = 'done';
    tkDlRun.zipBusy = false;
    tkDlRefresh();
    return;
  }
  const keep = tkDlJobs.filter((j) => j.state === 'done' && j.blob);
  const multi = tkDlPartNo > 0 || tkDlSealing || tkDlSealQ.length > 0;
  if (multi) {
    tkDlRun.phase = 'zip';
    tkDlRun.zipBusy = true;
    tkDlRunOver = true;
    if (tkDlPartJobs.length) tkDlSealPart();
    else tkDlSealMaybeDone();
    if (tkDlRun.phase !== 'done') tkDlRefresh();
    return;
  }
  tkDlRun.phase = 'zip';
  tkDlRun.zipBusy = true;
  tkDlRefresh();
  const seq = tkDlSeq;
  const fname = tkDlZipNameBase();
  tkDlLater(() => {
    if (seq !== tkDlSeq || tkDlRun.phase !== 'zip' || tkDlRun.cancel) return;
    let zip = null;
    let err = null;
    try { zip = tkDlBuildZip(keep); } catch (e) { err = e; }
    if (seq !== tkDlSeq || tkDlRun.phase !== 'zip' || tkDlRun.cancel) return;
    if (err) { tkDlZipError(err); return; }
    tkDlSaveZip(zip, fname);
    tkDlFreeAll();
    tkDlRun.phase = 'done';
    tkDlRun.zipBusy = false;
    tkDlRefresh();
  }, 0);
}

// ---- public lifecycle ----------------------------------------------------
function tkDlSafeEntry(rawEntry, postId, idx, kind, rawName) {
  const defaultName = String(idx + 1).padStart(2, '0') + (kind === 'video' ? '.mp4' : '.jpg');
  let name = sanitizeFileSeg(rawName || '');
  if (!name || name === '.' || name === '..') name = defaultName;
  const fallback = 'post_' + (sanitizeFileSeg(postId || 'post') || 'post') + '/' + name;
  if (typeof rawEntry !== 'string') return fallback;
  const raw = rawEntry.trim();
  if (!raw) return fallback;
  if (raw.charAt(0) === '/' || raw.indexOf('\\') >= 0 || /^[A-Za-z]:/.test(raw)) return fallback;
  const segs = raw.split('/');
  const out = [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (!seg || seg === '.' || seg === '..') return fallback;
    const safe = sanitizeFileSeg(seg);
    if (!safe || safe === '.' || safe === '..') return fallback;
    out.push(safe);
  }
  return out.join('/');
}

function tkDlZipNameFromOpts(o) {
  const raw = o && typeof o.zipName === 'string' ? o.zipName.trim() : '';
  return (raw ? safeOuterName(raw) : 'media.zip') || 'media.zip';
}

function tkDlBegin(jobs, opts) {
  if (tkDlRun.running || tkDlRun.phase === 'zip' || tkDlRun.zipBusy) return false;
  if (!Array.isArray(jobs)) return false;
  const o = (opts && typeof opts === 'object') ? opts : {};
  // release anything a previous finished run still held
  for (const j of tkDlJobs) j.blob = null;
  tkDlCancelAllTimers();
  tkDlSealQ = [];
  tkDlPartJobs = [];
  tkDlPartBytes = 0;
  tkDlPartNo = 0;
  tkDlSealing = false;
  tkDlRunOver = false;
  tkDlFailPins = [];
  tkDlSpeedWin = [];
  tkDlSaved = [];
  tkDlNet.queue.length = 0;
  tkDlNet.waiters.length = 0;
  tkDlNet.active = 0;
  tkDlNet.conns = 0;
  tkDlNet.last = 0;
  tkDlNet.originFiles.clear();
  tkDlNet.originConns.clear();
  const zipName = tkDlZipNameFromOpts(o);
  const onUpdate = typeof o.onUpdate === 'function' ? o.onUpdate : null;
  const out = [];
  const seen = new Set();
  for (const raw of jobs) {
    if (!raw || typeof raw !== 'object') continue;
    const key = raw.key !== undefined && raw.key !== null
      ? String(raw.key)
      : (String(raw.postId || '') + ':' + String(raw.index || 0));
    if (seen.has(key)) continue;
    seen.add(key);
    const kind = raw.kind === 'video' ? 'video' : 'image';
    const cands = [];
    const rawC = Array.isArray(raw.candidates) ? raw.candidates : [];
    for (const c of rawC) {
      let u = '';
      let flagged = false;
      if (typeof c === 'string') u = c;
      else if (c && typeof c === 'object') {
        if (c.watermarked === true) flagged = true;
        if (typeof c.source === 'string' && /watermark|download/i.test(c.source)) flagged = true;
        if (!flagged) u = typeof c.url === 'string' ? c.url : '';
      }
      u = tkDlCleanUrl(u);
      if (!u || flagged) continue;
      if (cands.indexOf(u) < 0) cands.push(u);
    }
    const idx = Number.isFinite(Number(raw.index)) ? Math.max(0, Math.floor(Number(raw.index))) : 0;
    const postId = raw.postId !== undefined && raw.postId !== null ? String(raw.postId) : '';
    const entry = tkDlSafeEntry(raw.entry, postId, idx, kind, raw.name ? String(raw.name) : '');
    const name = raw.name ? String(raw.name) : (entry.split('/').pop() || entry);
    const job = {
      key: key,
      kind: kind,
      postId: postId,
      index: idx,
      name: name,
      entry: entry,
      candidates: cands,
      error: '',
      state: 'queue',
      errWhy: '',
      loaded: 0,
      total: 0,
      blob: null,
      badge: ''
    };
    if (!cands.length) job.error = (typeof raw.error === 'string' && raw.error) ? raw.error : 'no clean source';
    out.push(job);
  }
  tkDlSeq++;
  tkDlRun.phase = 'fetch';
  tkDlRun.running = true;
  tkDlRun.cancel = false;
  tkDlRun.total = out.length;
  tkDlRun.done = 0;
  tkDlRun.fail = 0;
  tkDlRun.bytes = 0;
  tkDlRun.lastErr = '';
  tkDlRun.zipName = zipName;
  tkDlRun.onUpdate = onUpdate;
  tkDlRun.zipBusy = false;
  tkDlLastOpts = { zipName: zipName, onUpdate: onUpdate };
  tkDlJobs = out;
  tkDlUi.barHidden = false;
  for (const j of tkDlJobs) {
    if (!j.candidates.length) {
      j.state = 'fail';
      j.errWhy = j.error || 'no clean source';
      tkDlRun.fail++;
      tkDlPinFail(j);
    }
  }
  tkDlNet.queue = tkDlJobs.filter((j) => j.state === 'queue');
  if (!tkDlJobs.length) {
    tkDlRun.phase = 'done';
    tkDlRun.running = false;
    tkDlRefresh();
    return true;
  }
  tkDlRefresh();
  tkDlPump();
  return true;
}

function tkDlStart(jobs, opts) {
  try {
    return tkDlBegin(jobs, opts || {});
  } catch (e) {
    return false;
  }
}

function tkDlStop() {
  const active = tkDlRun.running || tkDlRun.phase === 'fetch' || tkDlRun.phase === 'zip' || tkDlRun.zipBusy;
  if (!active) return false;
  tkDlRun.cancel = true;
  tkDlRun.running = false;
  tkDlRun.zipBusy = false;
  tkDlRunOver = false;
  tkDlSeq++;
  tkDlCancelAllTimers();
  for (const j of tkDlJobs) {
    const c = j._ctx;
    if (c && !c.released) {
      c.killed = true;
      c.runId = -1;
      if (typeof c.cancelRun === 'function') { try { c.cancelRun(); } catch (e) { tkDlCtxAbort(c); } }
      else tkDlCtxAbort(c);
      c.released = true;
    }
    j._ctx = null;
    j._slotSeq = -1;
    j.blob = null;
    if (j.state === 'run' || j.state === 'queue') {
      j.state = 'queue';
      j.loaded = 0;
      j.total = 0;
      j.badge = '';
      j.errWhy = '';
    } else {
      j.badge = '';
    }
  }
  tkDlNet.queue.length = 0;
  tkDlNet.waiters.length = 0;
  tkDlNet.active = 0;
  tkDlNet.conns = 0;
  tkDlNet.last = 0;
  tkDlNet.originFiles.clear();
  tkDlNet.originConns.clear();
  tkDlPartJobs = [];
  tkDlPartBytes = 0;
  tkDlSealQ = [];
  tkDlSealing = false;
  tkDlRun.phase = 'stopped';
  tkDlRun.cancel = false;
  tkDlRefresh();
  return true;
}

function tkDlRetry(mode) {
  if (tkDlRun.running || tkDlRun.phase === 'zip' || tkDlRun.zipBusy) return false;
  if (!tkDlJobs.length) return false;
  const m = mode === 'remaining' ? 'remaining' : 'failed';
  const idx = retryableJobIndexes(tkDlJobs, m);
  if (!idx.length) return false;
  const retried = [];
  for (const i of idx) {
    const r = resetJobForRetry(tkDlJobs[i]);
    if (!Array.isArray(r.candidates)) r.candidates = [];
    if (!r.candidates.length) r.error = 'no clean source';
    else delete r.error;
    retried.push(r);
  }
  const last = tkDlLastOpts || {};
  return tkDlBegin(retried, {
    zipName: last.zipName || tkDlRun.zipName,
    onUpdate: typeof last.onUpdate === 'function' ? last.onUpdate : tkDlRun.onUpdate
  });
}

// ---- localhost-only test hook (read at call time) ------------------------
function tkDlInstallTestHook() {
  try {
    if (typeof window === 'undefined' || typeof location === 'undefined') return;
    if (typeof XFT_PAGE !== 'undefined' && XFT_PAGE !== 'tk') return;
    if (!tkDlIsLocal()) return;
    window.__XFT_TK_DL_FOR_TESTS = {
      init: function (host) {
        const el = host || (typeof document !== 'undefined' ? document.getElementById('xft-tk-dl') : null);
        return tkDlInit(el);
      },
      start: function (jobs, opts) { return tkDlStart(jobs, opts); },
      stop: function () { return tkDlStop(); },
      retry: function (mode) { return tkDlRetry(mode); },
      state: function () { return tkDlState(); },
      config: function (patch) { return tkDlConfigPatch(patch); }
    };
  } catch (e) { /* ignore */ }
}

tkDlInstallTestHook();
