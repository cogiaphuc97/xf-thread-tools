// rt-download: Download engine: run state, two-level net pools (files/connections), chunked transfers, retries/leashes/watchdog, zip assembly + save, dashboard UI, startBulkDownload.
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    // ---------- bulk download (media tab) ----------
    // Fetches every listed file (GM XHR — no CORS limits; fetch() fallback),
    // zips them STORE into ONE <thread title>.zip and saves it via a blob
    // anchor — no GM_download needed, no per-file download prompts. Player
    // embed tiles resolve to their direct stream. Balanced parallel profile
    // (user-approved 0.9.0): 6 files in flight, big files split into ≤4
    // ranged parts (GM path only — Range is CORS-unsafe on fetch), per-
    // origin caps stop one CDN monopolizing the pool, per-attempt retries
    // + layered leashes make every path settle; a second click stops.
    const dlRun = { running: false, cancel: false, phase: 'idle', total: 0, done: 0, fail: 0, bytes: 0, lastErr: '', entryPlan: null, zipBase: '' };
    const dlNet = { active: 0, queue: [], last: 0, conns: 0 };
    const DL_NET_MAX = 6;
    const DL_NET_GAP = 200;
    const DL_PER_ORIGIN_FILES = 4;
    const DL_PER_ORIGIN_CONNS = 8;
    const DL_CONN_MAX = 12;           // global connections (files + chunk parts)
    const DL_CHUNK_MIN = 16 * 1048576; // split only files ≥ 16 MB
    const DL_CHUNK_PARTS = 4;
    const DL_RETRY_MAX = 2;           // retries per candidate URL (3 tries)
    const DL_TTFB = 30000;            // no first byte in 30s = dead attempt
    const DL_STALL = 45000;           // no bytes for 45s mid-stream = dead attempt
    const DL_READ = 180000;           // per-attempt read ceiling
    const DL_WATCHDOG = 480000;       // absolute per job, retries included
    // Per-part cap: the moment a part's fetched bytes reach this, it is
    // sealed, saved, and freed while the rest of the list keeps fetching —
    // resident memory stays ~one part regardless of list size (700+ item
    // runs died on the old single-zip-everything-in-memory design). Zip
    // offsets are 32-bit, so 1 GB also keeps every part well under 4 GB.
    // Read per-call: the localhost test hook (IMG_PAGE_GAP convention)
    // lets the headless probe lower the cap between runs in one page.
    const DL_PART_CAP_DEFAULT = 1024 * 1048576;
    function dlPartCap() {
      return (/^(localhost|127\.)/.test(location.hostname) && typeof __XFT_DL_PART_CAP_FOR_TESTS === 'number')
        ? __XFT_DL_PART_CAP_FOR_TESTS
        : DL_PART_CAP_DEFAULT;
    }
    const dlOriginFiles = new Map(); // origin → jobs in flight
    const dlOriginConns = new Map(); // origin → open connections (files + parts)
    let dlConnWaiters = [];           // parked part-starters waiting on a connection
    let dlRunSeq = 0;                 // run identity — stale timers must not touch a new run
    let dlJobs = [];
    let dlBtnEl = null;
    let dlLastCounts = { all: 0, image: 0, video: 0, album: 0 }; // last per-subtab counts (Download disabled-state input)
    let dlBarEl = null, dlNameEl = null, dlFillEl = null, dlStatsEl = null, dlStopEl = null, dlCloseEl = null;
    let dlRetryEl = null;
    let dlRetryMode = 'failed';
    let dlLastOpts = null;
    let dlSpdEl = null, dlPctEl = null, dlListEl = null;
    let dlFailPins = [];              // last ≤4 failed jobs, pinned as rows
    let dlPartJobs = [];              // jobs assigned to the part being filled
    let dlPartBytes = 0;              // summed blob bytes in that part
    let dlPartNo = 0;                 // parts sealed so far
    let dlSealQ = [];                 // sealed parts waiting on the zip builder
    let dlSealing = false;            // one buildZipBlob at a time (peak memory)
    let dlZipSeq = -1;                // run whose single-zip finish build is pending/in flight
    let dlRunOver = false;            // fetch loop done; drain the seal queue
    let dlSpeedWin = []; // [{t, b}] byte deltas — rolling 3s window for the speed readout
    let dlDashAt = 0;    // dash repaint throttle stamp
    let dlStartedAt = 0; // ETA warm-up gate
    function threadTitleRaw() {
      const h = document.querySelector('h1.p-title-value');
      let t = '';
      if (h) {
        // thread prefixes/tags ride INSIDE the h1 (XF renders them as label
        // links) — clone and drop them so the tag is not part of the name
        const c = h.cloneNode(true);
        c.querySelectorAll('a,[class*="label"],[class*="prefix"]').forEach((n) => n.remove());
        t = c.textContent || '';
      }
      if (!t.trim()) t = document.title || '';
      return t;
    }
    function zipName(kind) {
      return zipFileName(siteTagFromHost(location.hostname), threadTitleRaw(), kind);
    }
    function updateDlBtn() {
      if (!dlBtnEl) return;
      const selN = selectedUrls.size;
      // every later write goes through the component's patch: the icon span
      // and the label node survive (the old textContent write flattened them)
      dlBtnEl.ui({
        label: dlRun.running ? 'Stop' : (selN ? 'Download (' + selN + ')' : 'Download'),
        active: !!dlRun.running, // xft-dl-run look while a zip is building
        // disabled when there is neither a selection nor an active-list item
        // to download; enabled while running (second click = stop)
        disabled: !dlRun.running && selN === 0 && !(dlLastCounts[panelSubTab] > 0),
        title: dlRun.running
        ? 'Stop the bulk download'
        : 'Download the ' + subTabLabel(panelSubTab) + ' list as a zip named after the thread. '
          + 'Mixed lists get Pics/ + Videos/ folders; single-type lists skip the folder '
          + 'and say (Images) or (Videos) in the zip name. Player embeds are resolved '
          + 'to their direct stream and included. Very large lists split into ~1 GB '
          + 'zip parts, each saved as it fills.'
      });
    }
    function dlSpeed() {
      const now = performance.now();
      dlSpeedWin = dlSpeedWin.filter((e) => now - e.t < 3000);
      let s = 0;
      for (const e of dlSpeedWin) s += e.b;
      return s / 3;
    }
    // ETA from smoothed speed vs estimated remaining bytes: active jobs at
    // (total − loaded), queued jobs at the average size of finished files.
    // Zero until 3s of samples — a fake ETA in the first second is worse
    // than none.
    function dlEtaSecs() {
      const spd = dlSpeed();
      if (spd < 1024 || performance.now() - dlStartedAt < 3000) return 0;
      let remaining = 0;
      let queued = 0;
      for (const j of dlJobs) {
        if (j.state === 'run' && j.total > 0) remaining += Math.max(0, j.total - (j.loaded || 0));
        else if (j.state === 'queue') queued++;
      }
      const avg = dlRun.done ? dlRun.bytes / dlRun.done : 0;
      remaining += queued * avg;
      return remaining > 0 ? remaining / spd : 0;
    }
    // the dashboard's single-line summary (Zipping / Saved / Stopped / the
    // error / nothing to download): written into the first stat span, the
    // other two blanked. They add no text, so the line reads exactly as one
    // string — and no node is ever rebuilt between phases (0.36.0)
    function dlStatsSummary(text) {
      const c = dlStatsEl.children;
      c[0].ui({ value: text, icon: null, className: '' });
      c[1].ui({ value: '', icon: null, className: '' });
      c[2].ui({ value: '', icon: null, className: '' });
    }
    // status dashboard: header (name/speed/ETA/stop), overall bar + counts,
    // and a live row per in-flight file plus pinned failures. Every write is
    // a component patch: the shell in buildPanel created the nodes once
    function updateDlDash() {
      if (!dlBarEl) return;
      const ph = dlRun.phase;
      dlBarEl.ui({ className: ph === 'zip' ? 'xft-dlbar xft-dlzip' : 'xft-dlbar' });
      const c = dlStatsEl.children;
      const finished = dlRun.total ? dlRun.done + dlRun.fail : 0;
      let retryN = 0;
      let retryLabel = 'Retry failed';
      if (ph === 'fetch') {
        const pct = dlRun.total ? Math.floor((finished / dlRun.total) * 100) : 0;
        dlFillEl.ui({ value: pct, max: 100 });
        dlPctEl.ui({ value: pct + '%' });
        c[0].ui({ value: finished + '/' + dlRun.total + ' files' });
        c[1].ui({ value: dlRun.done ? String(dlRun.done) : '', icon: 'check', className: dlRun.done ? 'xft-dl-ok' : '' });
        c[2].ui({ value: dlRun.fail ? String(dlRun.fail) : '', icon: 'x', className: dlRun.fail ? 'xft-dl-bad' : '' });
        const eta = fmtEta(dlEtaSecs());
        dlSpdEl.ui({ value: fmtSpeed(dlSpeed()) + (eta ? ' · ' + eta : '') });
        dlListEl.ui({ attrs: { hidden: false } });
        renderDlRows();
      } else if (ph === 'zip') {
        dlFillEl.ui({ value: 1, max: 1 });
        dlStatsSummary('Zipping ' + dlRun.done + ' files · ' + (dlRun.bytes / 1048576).toFixed(1) + ' MB');
        dlSpdEl.ui({ value: '' });
        dlListEl.ui({ attrs: { hidden: true } });
      } else if (ph === 'done' || ph === 'error') {
        dlFillEl.ui({ value: ph === 'done' ? 1 : 0, max: 1 });
        dlPctEl.ui({ value: ph === 'done' ? '100%' : '' });
        dlStatsSummary(ph === 'error'
          ? (dlRun.lastErr || 'zip error')
          : (dlRun.cancel ? 'Stopped — ' : 'Saved ')
            + dlRun.done + '/' + dlRun.total + ' files'
            + (dlRun.fail ? ' · ' + dlRun.fail + ' failed' : '')
            + ' · ' + (dlRun.bytes / 1048576).toFixed(1) + ' MB');
        dlSpdEl.ui({ value: '' });
        // failed rows stay pinned after the run ends so their reasons remain
        // visible; a stopped run exposes remaining jobs via the retry button
        const nonDone = dlJobs.filter((j) => j && j.state !== 'done').length;
        if (dlRun.cancel && nonDone > 0) { retryN = nonDone; retryLabel = 'Retry remaining (' + nonDone + ')'; dlRetryMode = 'remaining'; }
        else if (!dlRun.cancel && dlRun.fail > 0) { retryN = dlRun.fail; retryLabel = 'Retry failed (' + dlRun.fail + ')'; dlRetryMode = 'failed'; }
        dlListEl.ui({ attrs: { hidden: !(dlRun.fail > 0) } });
        if (dlRun.fail > 0) renderDlRows();
      }
      if (dlRetryEl) dlRetryEl.ui({ hidden: !retryN, label: retryN ? retryLabel : 'Retry failed',
        title: retryN ? (dlRetryMode === 'remaining' ? 'Download the remaining files in a new zip' : 'Download the failed files again in a new zip') : null });
      if (dlStopEl) dlStopEl.ui({ hidden: ph !== 'fetch' });
      if (dlCloseEl) dlCloseEl.ui({ hidden: ph === 'fetch' || ph === 'zip' });
    }
    // One list row per job: a uiProgressRow created lazily and reconciled in
    // place — the row's nodes never churn, only its props change. The job
    // caches its row element (`_rowEl`); name column flexes+ellipsizes so a
    // long filename can never shift the fixed bar/%/meta cluster
    function dlRowEl(job) {
      if (!job._rowEl) job._rowEl = uiProgressRow({});
      return job._rowEl;
    }
    function renderDlRows() {
      if (!dlListEl) return;
      const want = [];
      for (const j of dlJobs) if (j.state === 'run') want.push(j);
      for (const j of dlFailPins) if (want.indexOf(j) < 0) want.push(j);
      for (const el of Array.from(dlListEl.children)) {
        const j = dlJobs.find((x) => x._rowEl === el);
        if (!j || want.indexOf(j) < 0) {
          el.remove();
          if (j) j._rowEl = null;
        }
      }
      let ref = null;
      for (let i = want.length - 1; i >= 0; i--) {
        const el = dlRowEl(want[i]);
        if (el.parentNode !== dlListEl || el.nextSibling !== ref) dlListEl.insertBefore(el, ref);
        ref = el;
      }
      for (const j of want) {
        const fail = j.state === 'fail';
        const p = j.total > 0 ? Math.min(100, Math.floor(((j.loaded || 0) / j.total) * 100)) : 0;
        // a failed row: full bar in the destructive tone, the x icon in place
        // of the percent, the reason in place of the speed
        j._rowEl.ui({
          label: j.name, title: j.name,
          value: fail ? 100 : p, max: 100,
          percent: fail ? null : (j.total > 0 ? p + '%' : '…'),
          icon: fail ? 'x' : null,
          meta: fmtSpeed(j.spd || 0),
          badge: fail ? (j.errWhy || 'failed') : (j.badge || null),
          tone: fail ? 'destructive' : null
        });
      }
    }
    function dlPinFail(job) {
      dlFailPins.push(job);
      if (dlFailPins.length > 4) dlFailPins.shift();
      if (/^(localhost|127\.)/.test(location.hostname)) { // test ledger (see dlLedgerMark)
        const L = (window.__xftDlLedger = window.__xftDlLedger || { saves: [], released: 0, held: 0 });
        L.fails = (L.fails | 0) + 1;
      }
    }
    function dlDashTick() {
      if (dlRun.phase !== 'fetch') return;
      const now = performance.now();
      if (now - dlDashAt < 150) return;
      dlDashAt = now;
      updateDlDash();
    }
    function dlJobOrigin(job) {
      try { return new URL(job.cands[0]).origin; } catch (e) { return '*'; }
    }
    function dlURLOrigin(url) {
      try { return new URL(url).origin; } catch (e) { return '*'; }
    }
    // Run-identity guard: true only for the live, uncancelled run whose ctx
    // still owns the current sequence. Every callback after an await/timer
    // re-checks this before touching shared counters, parts or pools.
    function dlIsCurrent(ctx, seq) {
      return !!ctx && !dlRun.cancel && seq === dlRunSeq && ctx.runId === seq && !ctx.killed && !ctx.released;
    }
    // Charge the per-origin file slot to the origin actually being attempted
    // (candidate switches and resolved stream URLs can change hosts).
    function dlSlotOriginSet(job, origin) {
      if (!job || !origin || job._slotRun !== dlRunSeq || job._slotOrigin === origin) return;
      const old = job._slotOrigin || dlJobOrigin(job);
      if (old && old !== origin) dlOriginFiles.set(old, Math.max(0, (dlOriginFiles.get(old) || 0) - 1));
      dlOriginFiles.set(origin, (dlOriginFiles.get(origin) || 0) + 1);
      job._slotOrigin = origin;
    }
    function dlSlotRelease(job) {
      // a release from a stopped run must not touch the new run's counters
      if (!job || job._slotRun !== dlRunSeq) return;
      job._slotRun = -1;
      dlNet.active = Math.max(0, dlNet.active - 1);
      const o = job._slotOrigin || dlJobOrigin(job);
      dlOriginFiles.set(o, Math.max(0, (dlOriginFiles.get(o) || 0) - 1));
      dlPump();
    }
    // ---- connection pool: files AND chunk parts draw from per-origin +
    // global connection budgets; a part that cannot start yet parks in
    // dlConnWaiters and drains as connections free ----
    function dlConnAcquire(ctx, origin, run) {
      if (!dlIsCurrent(ctx, ctx.runId)) return;
      if (dlNet.conns < DL_CONN_MAX && (dlOriginConns.get(origin) || 0) < DL_PER_ORIGIN_CONNS) {
        dlNet.conns++;
        dlOriginConns.set(origin, (dlOriginConns.get(origin) || 0) + 1);
        run({ run: dlRunSeq, origin: origin, released: false });
        return;
      }
      const w = { ctx: ctx, origin: origin, run: run };
      ctx.waits.push(w);
      dlConnWaiters.push(w);
    }
    function dlConnRelease(tok) {
      // connection tokens are run-scoped: an abort/callback from a stopped
      // run (or a double settle) is a no-op against the current pool
      if (!tok || tok.released || tok.run !== dlRunSeq) return;
      tok.released = true;
      dlNet.conns = Math.max(0, dlNet.conns - 1);
      dlOriginConns.set(tok.origin, Math.max(0, (dlOriginConns.get(tok.origin) || 0) - 1));
      dlConnDrain();
    }
    function dlConnDrain() {
      for (let i = 0; i < dlConnWaiters.length; ) {
        const w = dlConnWaiters[i];
        if (w.ctx.released || w.ctx.killed || w.ctx.runId !== dlRunSeq) { dlConnWaiters.splice(i, 1); continue; }
        if (dlNet.conns >= DL_CONN_MAX || (dlOriginConns.get(w.origin) || 0) >= DL_PER_ORIGIN_CONNS) { i++; continue; }
        dlConnWaiters.splice(i, 1);
        const k = w.ctx.waits.indexOf(w);
        if (k >= 0) w.ctx.waits.splice(k, 1);
        dlNet.conns++;
        dlOriginConns.set(w.origin, (dlOriginConns.get(w.origin) || 0) + 1);
        w.run({ run: dlRunSeq, origin: w.origin, released: false });
      }
    }
    function dlConnFetch(ctx, origin, url, opts, cb) {
      dlConnAcquire(ctx, origin, (tok) => {
        if (ctx.released || ctx.killed || ctx.runId !== dlRunSeq || (opts.isDead && opts.isDead())) {
          dlConnRelease(tok);
          cb({ why: 'cancel', status: 0, cls: 'trans' });
          return;
        }
        let h = null;
        h = dlFetchX(url, opts, (r) => {
          dlConnRelease(tok);
          if (h) ctx.handles.delete(h);
          cb(r);
        });
        if (h) ctx.handles.add(h);
      });
    }
    function dlCtxAbort(ctx) {
      ctx.waits.length = 0;
      dlConnWaiters = dlConnWaiters.filter((w) => w.ctx !== ctx);
      for (const h of Array.from(ctx.handles)) { try { h.abort(); } catch (e) {} }
      ctx.handles.clear();
    }
    function dlPump() {
      if (!dlRun.running) return;
      while (dlNet.queue.length) {
        if (dlNet.active >= DL_NET_MAX) return;
        let idx = -1;
        for (let i = 0; i < dlNet.queue.length; i++) {
          if ((dlOriginFiles.get(dlJobOrigin(dlNet.queue[i])) || 0) < DL_PER_ORIGIN_FILES) { idx = i; break; }
        }
        if (idx < 0) return; // every queued job's origin is saturated — releases re-pump
        const job = dlNet.queue.splice(idx, 1)[0];
        job._slotRun = dlRunSeq;
        job._slotOrigin = dlJobOrigin(job);
        dlNet.active++;
        const origin = job._slotOrigin;
        dlOriginFiles.set(origin, (dlOriginFiles.get(origin) || 0) + 1);
        const now = Date.now();
        const wait = Math.max(0, dlNet.last + DL_NET_GAP - now);
        dlNet.last = now + wait;
        const seq = dlRunSeq; // a stop/restart before this timer fires must not start an old job inside the new run
        setTimeout(() => {
          if (!dlRun.running || seq !== dlRunSeq || job.state !== 'queue') {
            if (seq === dlRunSeq) dlSlotRelease(job);
            return;
          }
          dlRunJob(job, origin);
        }, wait);
      }
      if (dlNet.active === 0) dlFinish();
    }
    function dlRunJob(job, origin) {
      job.state = 'run';
      job.loaded = 0; job.total = 0; job.spd = 0; job.badge = ''; job.errWhy = ''; job.noChunk = false; job._lastP = 0;
      job.movedPage = false; job._movedSrc = null; job.xftNoRef = false;
      const runSeq = dlRunSeq;
      updateDlDash();
      // per-job context: idempotent release, abortable handles, and an
      // ABSOLUTE watchdog — any path that never settles must fail the job
      // and free the slot (0.8.3 contract; retries run INSIDE the watch-
      // dog). ctx.runId: a stale watchdog from a stopped run must not
      // poison the next one.
      const ctx = { released: false, killed: false, runId: dlRunSeq, origin: origin, waits: [], handles: new Set(), cancelRun: null };
      job._ctx = ctx;
      const rel = () => {
        if (ctx.released) return;
        ctx.released = true;
        clearTimeout(wd);
        dlCtxAbort(ctx);
        dlSlotRelease(job);
      };
      ctx.cancelRun = rel;
      const wd = setTimeout(() => {
        if (ctx.released || ctx.killed || ctx.runId !== dlRunSeq || runSeq !== dlRunSeq) return;
        ctx.killed = true;
        job.state = 'fail';
        job.errWhy = 'watchdog';
        dlRun.fail++;
        dlPinFail(job);
        if (!dlRun.lastErr) dlRun.lastErr = 'stalled job (watchdog)';
        rel();
        updateDlDash();
      }, DL_WATCHDOG);
      dlAttempt(job, 0, 0, rel, ctx);
    }
    function dlAfter(release) {
      updateDlDash();
      release();
    }
    function dlByte(b) {
      dlSpeedWin.push({ t: performance.now(), b: b });
      dlDashTick();
    }
    // One file attempt: walk candidates, retry transients (≤ DL_RETRY_MAX,
    // backoff 2s→6s, Retry-After honored up to 30s), perm failures burn the
    // URL and walk to the next candidate.
    function dlAttempt(job, ci, tryN, release, ctx) {
      const seq = dlRunSeq;
      if (!dlIsCurrent(ctx, seq)) { release(); return; }
      if (tryN === 0) { job.xftNoRef = false; job.movedPage = false; job._movedSrc = null; } // per-candidate state starts fresh
      job.loaded = 0; job.total = 0; job._lastP = 0;
      dlSlotOriginSet(job, dlURLOrigin(job._movedSrc || job.cands[ci] || ''));
      const failWith = (why, status, retryAfter, clsOverride) => {
        if (!dlIsCurrent(ctx, seq)) { release(); return; }
        const cls = clsOverride || dlFailClass(status);
        if (cls === 'trans' && tryN < DL_RETRY_MAX) {
          const wait = retryAfter > 0 ? Math.min(30000, retryAfter * 1000) : (tryN === 0 ? 2000 : 6000);
          job.badge = 'retry ' + (tryN + 1) + '/' + DL_RETRY_MAX;
          job.errWhy = why;
          updateDlDash();
          setTimeout(() => {
            if (!dlIsCurrent(ctx, seq)) { release(); return; }
            job.badge = '';
            dlAttempt(job, ci, tryN + 1, release, ctx);
          }, wait);
          return;
        }
        if (ci + 1 < job.cands.length) {
          job.badge = '';
          job.noChunk = false;
          job.xftNoRef = false;
          job.movedPage = false;
          job._movedSrc = null;
          dlAttempt(job, ci + 1, 0, release, ctx);
          return;
        }
        job.state = 'fail';
        job.badge = '';
        job.errWhy = why;
        dlRun.fail++;
        dlPinFail(job);
        dlAfter(release);
      };
      const stream = (url) => {
        if (!dlIsCurrent(ctx, seq)) { release(); return; }
        dlSlotOriginSet(job, dlURLOrigin(url));
        dlStream(job, ctx, url, (r) => {
          if (!dlIsCurrent(ctx, seq)) { release(); return; }
          if (r.blob) {
            // a "file" that is really an HTML page (direct URL 301'd to a
            // landing page, e.g. bunkr cdn -> /f/): re-resolve through the
            // page carrier ONCE instead of zipping HTML as media
            dlSniffHtml(r.blob).then(async (isHtml) => {
              if (!dlIsCurrent(ctx, seq)) { release(); return; }
              if (isHtml && !job.movedPage) {
                job.movedPage = true;
                job.badge = '…';
                resolveEmbedStream(job.cands[ci], (src) => {
                  if (!dlIsCurrent(ctx, seq)) { release(); return; }
                  job.badge = '';
                  // unresolved/HTML-again is permanent for this candidate —
                  // retrying the same URL just loops through the move again.
                  // A resolved URL keeps the remaining retry budget: a
                  // transient failure on the resolved stream retries it, not
                  // the original HTML page.
                  if (!src) { failWith('moved page unresolved', 0, 0, 'perm'); return; }
                  job._movedSrc = src;
                  stream(src);
                });
                return;
              }
              if (isHtml) { failWith('moved page unresolved', 0, 0, 'perm'); return; }
              // a single file beyond the 32-bit zip size limit (with header/
              // central-directory headroom) would wrap its sizes and corrupt
              // the part silently — fail it with a reason instead (0.20.0 at
              // least said "size cap reached"; per-part splitting cannot help
              // one huge file)
              if (r.blob.size > ZIP_MAX_FILE_BYTES) { failWith('file exceeds the 4 GB zip limit', 0, 0, 'perm'); return; }
              // 0.26.4: snapshot the bytes NOW. GM-bridged blobs (MV3
              // responseType blob) can go UNREADABLE minutes later when
              // their backing store is dropped — the seal-time
              // arrayBuffer() then rejects NotReadableError ("The
              // requested file could not be read...") and kills the whole
              // part. A heap Uint8Array cannot be invalidated. dlSniffHtml
              // already read this blob while it was young.
              let u8;
              try {
                u8 = new Uint8Array(await r.blob.arrayBuffer());
              } catch (e) {
                if (!dlIsCurrent(ctx, seq)) { release(); return; }
                failWith('blob read failed', 0, 0, 'trans');
                return;
              }
              // the await can span a stop/restart — a stale job must never
              // touch the new run's counters, parts or save path
              if (!dlIsCurrent(ctx, seq)) { release(); return; }
              job.state = 'done';
              job.badge = '';
              dlRun.done++;
              dlRun.bytes += u8.length;
              job.blob = u8;
              // assign to the part being filled; a full part (or the 16-bit
              // entry limit) seals+saves+frees immediately so memory never
              // grows with list size
              if (dlPartJobs.length >= ZIP_MAX_ENTRIES) dlSealPart();
              dlPartJobs.push(job);
              dlPartBytes += u8.length;
              if (dlPartBytes >= dlPartCap()) dlSealPart();
              dlAfter(release);
            });
            return;
          }
          // 0.26.4: referer walls cut both ways — some CDNs REQUIRE the
          // forum referer (the header above), the scdn family 403s ANY
          // referer and serves no-referer. Previews already ladder policies
          // (loadSwapImg); downloads sent the forum referer only, which is
          // why previews could show what downloads failed to fetch. ONE
          // no-referer retry on a plain 403 before the URL burns.
          if (/^HTTP 403$/.test(r.why || '') && !job.xftNoRef) {
            job.xftNoRef = true;
            job.badge = '…';
            stream(url);
            return;
          }
          failWith(r.why || 'failed', r.status | 0, r.retryAfter | 0, r.cls);
        });
      };
      if (job._movedSrc) {
        // retry the resolved stream URL directly instead of re-hitting the
        // original candidate (which answers HTML and would re-resolve/loop)
        stream(job._movedSrc);
        return;
      }
      if (job.page) {
        // landing-page HQ: resolve the original, fall back to the embedded
        job.badge = '…';
        resolveImagePage(job.page, job.cands[ci], (full) => {
          if (!dlIsCurrent(ctx, seq)) { release(); return; }
          job.badge = '';
          stream(full || job.cands[ci]);
        }, true); // user-initiated single — force past any failure cooldown
        return;
      }
      if (job.kind === 'embed' || isVideoPageUrl(job.cands[ci])) {
        // player tiles AND file-page URLs (sign endpoint, page carrier, or
        // POSTed token endpoint): resolve to the direct stream, then fetch
        // the bytes. Resolution shares the same job so the caps also throttle
        // sign hits. Raw page URLs would download landing-page HTML.
        job.badge = '…';
        resolveEmbedStream(job.cands[ci], (src) => {
          if (!dlIsCurrent(ctx, seq)) { release(); return; }
          job.badge = '';
          if (!src) { failWith('embed unresolved', 0, 0, 'trans'); return; }
          stream(src);
        });
        return;
      }
      stream(job.cands[ci]);
    }
    // HTML-page sniff for downloaded blobs: redirect-following fetches can
    // hand back a landing page where a media file was expected (moved CDNs).
    // Promise<boolean>; never throws.
    function dlSniffHtml(blob) {
      if (!blob || typeof blob.slice !== 'function' || blob.size === 0) return Promise.resolve(false);
      return blob.slice(0, 64).text().then((t) => /^\s*</.test(t)).catch(() => false);
    }

    // One file → bytes. GM path probes with a Range request: a 206 answer
    // with a Content-Range total ≥ DL_CHUNK_MIN switches to parallel ranged
    // parts (the probe body IS part 0); a 200 answer means the server
    // ignored Range and the response is already the whole file. The fetch
    // fallback never chunks — Range is CORS-unsafe there.
    function dlStream(job, ctx, url, cb) {
      const seq = dlRunSeq;
      const origin = dlURLOrigin(url);
      const canChunk = !job.noChunk && typeof GM_xmlhttpRequest === 'function';
      const noRefMode = !!job.xftNoRef;
      const mkProg = () => {
        let last = 0;
        return (loaded, total) => {
          if (!dlIsCurrent(ctx, seq)) return;
          if (total > 0 && !job.total) job.total = total;
          if (loaded > last) {
            const d = loaded - last;
            last = loaded;
            dlByte(d);
            job.loaded = (job.loaded || 0) + d;
            const t = performance.now();
            const dt = t - (job._lastP || t);
            job._lastP = t;
            if (dt > 0) job.spd = job.spd ? job.spd * 0.7 + ((d / dt) * 1000) * 0.3 : (d / dt) * 1000;
            dlDashTick();
          }
        };
      };
      dlConnFetch(ctx, origin, url, { range: canChunk ? [0, DL_CHUNK_MIN - 1] : null, onProg: mkProg(), noRef: noRefMode }, (r) => {
        if (!dlIsCurrent(ctx, seq)) { cb({ why: 'cancel', cls: 'trans' }); return; }
        if (!r.blob) { cb(r); return; }
        if (r.status === 206 && !r.total) {
          // 206 without Content-Range: the body may be partial — never save
          // it blind; restart this attempt single-stream
          job.noChunk = true;
          cb({ why: 'partial without size', status: 0, cls: 'trans' });
          return;
        }
        if (r.status !== 206 || r.total < DL_CHUNK_MIN) { cb({ blob: r.blob }); return; }
        if (r.blob.size !== DL_CHUNK_MIN) {
          job.noChunk = true;
          cb({ why: 'probe size mismatch', status: 0, cls: 'trans' });
          return;
        }
        const rest = dlChunkPlan(r.total - DL_CHUNK_MIN, DL_CHUNK_PARTS - 1);
        if (!rest.length) { cb({ blob: r.blob }); return; }
        const spans = rest.map((rg) => [rg[0] + DL_CHUNK_MIN, rg[1] + DL_CHUNK_MIN]);
        job.total = r.total;
        job.loaded = r.blob.size;
        job.badge = 'parts ' + (spans.length + 1);
        const blobs = [r.blob];
        let left = spans.length;
        let dead = false;
        let finished = false;
        const finishParts = (res) => {
          if (finished) return;
          finished = true;
          dead = true;
          job.badge = '';
          cb(res);
        };
        const killSiblings = () => {
          dead = true;
          for (const h of Array.from(ctx.handles)) { try { h.abort(); } catch (e) {} }
        };
        const runPart = (i, tryN) => {
          if (dead || !dlIsCurrent(ctx, seq)) return;
          const s = spans[i][0];
          const e = spans[i][1];
          dlConnFetch(ctx, origin, url, {
            range: [s, e],
            onProg: mkProg(),
            noRef: noRefMode,
            isDead: () => dead
          }, (rr) => {
            if (dead) return;
            if (!dlIsCurrent(ctx, seq)) { dead = true; return; }
            if (rr.blob) {
              if (rr.blob.size !== e - s + 1) {
                // server ignored Range mid-run (challenge page, HTML
                // error) — assembling would corrupt the file; restart
                // the attempt single-stream (dead first stops sync abort
                // callbacks from re-entering)
                job.noChunk = true;
                killSiblings();
                finishParts({ why: 'part size mismatch', status: 0, cls: 'trans' });
                return;
              }
              blobs[i + 1] = rr.blob;
              if (--left === 0) finishParts({ blob: new Blob(blobs) });
              return;
            }
            if (dlFailClass(rr.status | 0) === 'trans' && tryN < DL_RETRY_MAX) {
              const wait = rr.retryAfter > 0 ? Math.min(30000, rr.retryAfter * 1000) : (tryN === 0 ? 2000 : 6000);
              setTimeout(() => {
                if (dead || !dlIsCurrent(ctx, seq)) return;
                runPart(i, tryN + 1);
              }, wait);
              return;
            }
            killSiblings();
            finishParts({ why: rr.why || 'part failed', status: rr.status | 0, retryAfter: rr.retryAfter | 0 });
          });
        };
        for (let i = 0; i < spans.length; i++) runPart(i, 0);
      });
    }
    // One HTTP GET (GM XHR preferred, fetch fallback) with the full leash
    // set: TTFB, mid-stream stall, read ceiling. Range is GM-only. cb gets
    // {blob, status, total} on success or {why, status, retryAfter, cls}.
    function dlFetchX(url, opts, cb) {
      let settled = false;
      let firstByte = false;
      let ttfbT = 0;
      let stallT = 0;
      let leash = 0;
      let abortRq = null;
      const clearTimers = () => {
        clearTimeout(ttfbT);
        clearTimeout(stallT);
        clearTimeout(leash);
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
        if (abortRq) { try { abortRq(); } catch (e) {} }
        cb(r);
      };
      const prog = (loaded, total) => {
        if (settled) return;
        if (!firstByte) {
          firstByte = true;
          clearTimeout(ttfbT);
        }
        clearTimeout(stallT);
        stallT = setTimeout(() => failAbort({ why: 'stalled', status: 0, cls: 'trans' }), DL_STALL);
        if (opts.onProg) opts.onProg(loaded, total);
      };
      const retryAfterOf = (hs) => {
        const m = String(hs || '').match(/retry-after:\s*(\d+)/i);
        return m ? parseInt(m[1], 10) : 0;
      };
      // a stream that never opens must not hold a connection (GM's own
      // timeout only governs after the request is underway)
      ttfbT = setTimeout(() => { if (!settled && !firstByte) failAbort({ why: 'no first byte', status: 0, cls: 'trans' }); }, DL_TTFB);
      if (typeof GM_xmlhttpRequest === 'function') {
        try {
          // cross-host media CDNs split on referers: the 2026-11 cuckcapital
          // wall 403s no-referer downloads of originals; every known family
          // accepts the FORUM referer — send it (GM may set Referer, fetch
          // cannot). Range rides the same header set.
          const dlHdrs = Object.assign({}, opts.range ? { Range: 'bytes=' + opts.range[0] + '-' + opts.range[1] } : null);
          // noRef (0.26.4): the one-referer-policy retry — scdn-family CDNs
          // 403 ANY referer and serve no-referer, the mirror image of the
          // cuckcapital wall the forum referer exists for
          if (!opts.noRef && extractDomain(url) !== hostKey(location.host)) dlHdrs.Referer = location.origin + '/';
          const gmRq = GM_xmlhttpRequest({
            method: 'GET',
            url: url,
            responseType: 'blob',
            timeout: DL_READ,
            headers: Object.keys(dlHdrs).length ? dlHdrs : undefined,
            onprogress: (r) => { if (r && r.loaded) prog(r.loaded, (r && r.total) | 0); },
            onload: (r) => {
              const st = r ? (r.status | 0) : 0;
              if (r && (st === 200 || st === 206 || st === 0) && r.response) {
                let total = 0;
                if (st === 206) {
                  const m = String(r.responseHeaders || '').match(/content-range:\s*bytes\s+\d+-\d+\/(\d+)/i);
                  total = m ? parseInt(m[1], 10) : 0;
                }
                finish({ blob: r.response, status: st, total: total, retryAfter: retryAfterOf(r.responseHeaders) });
                return;
              }
              finish({ why: 'HTTP ' + st, status: st, retryAfter: r ? retryAfterOf(r.responseHeaders) : 0 });
            },
            onerror: () => finish({ why: 'network', status: 0, cls: 'trans' }),
            ontimeout: () => failAbort({ why: 'read timeout', status: 0, cls: 'trans' })
          });
          // timeout/stall paths must abort the orphan GM handle too — a
          // settled callback alone leaves the socket/request alive
          abortRq = () => { try { if (gmRq && gmRq.abort) gmRq.abort(); } catch (e) {} };
          return { abort: abortRq };
        } catch (e) {
          // TM throws SYNCHRONOUSLY on URLs it cannot parse (0.8.3) — fall
          // through to fetch, which fails cleanly instead of leaking the slot.
        }
      }
      const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      abortRq = () => { try { if (ctl) ctl.abort(); } catch (e) {} };
      leash = ctl ? setTimeout(() => failAbort({ why: 'read timeout', status: 0, cls: 'trans' }), DL_READ) : 0;
      // fetch cannot set the Referer header, but the spec-legal `referrer`
      // init option sends the forum origin — the policy cuckcapital requires.
      // noRef uses referrerPolicy, NOT the 'no-referrer' referrer TOKEN:
      // Chrome parses a non-URL referrer string as a RELATIVE URL, so the
      // token resolved to <page>/no-referrer and still sent a Referer
      // (probe-caught, 0.26.4).
      fetch(url, Object.assign({ signal: ctl ? ctl.signal : undefined },
        opts.noRef ? { referrerPolicy: 'no-referrer' } : { referrer: location.origin + '/' }))
        .then(async (r) => {
          if (settled) return;
          if (!r.ok) {
            const ra = parseInt(r.headers.get('retry-after') || '0', 10) || 0;
            finish({ why: 'HTTP ' + r.status, status: r.status, retryAfter: ra });
            return;
          }
          if (!r.body || !r.body.getReader) { finish({ blob: await r.blob(), status: r.status, total: 0 }); return; }
          const reader = r.body.getReader();
          const chunks = [];
          let loaded = 0;
          for (;;) {
            const st = await reader.read();
            if (settled) return;
            if (st.done) break;
            chunks.push(st.value);
            loaded += st.value.length;
            prog(loaded, 0);
          }
          finish({ blob: new Blob(chunks), status: r.status, total: 0 });
        })
        .catch(() => finish({ why: 'fetch failed', status: 0, cls: 'trans' }));
      return { abort: abortRq };
    }
    async function buildZipBlob(files) { // files: [{ name, blob }] — blob is a Uint8Array (bytes snapshotted at arrival, 0.26.4); a Blob still works for stray callers
      const enc = new TextEncoder();
      const dt = dosDateTime(new Date());
      const limitErr = zipLimitError(files.map((f) => ({
        name: f.name,
        size: f.blob instanceof Uint8Array ? f.blob.length : ((f.blob && f.blob.size) || 0)
      })));
      if (limitErr) throw new Error(limitErr);
      const parts = [];
      const cds = [];
      let off = 0;
      for (const f of files) {
        const buf = (f.blob instanceof Uint8Array) ? f.blob : new Uint8Array(await f.blob.arrayBuffer()); // one full read for the CRC
        const crc = crc32(buf);
        const nameU8 = enc.encode(f.name);
        const lh = zipLocalHeader(nameU8, crc, buf.length, dt);
        parts.push(lh, buf); // splice the byte array itself — no second copy
        cds.push(zipCentralEntry(nameU8, crc, buf.length, dt, off));
        off += lh.length + buf.length;
      }
      const cd = concatU8(cds);
      return new Blob(parts.concat([cd, zipEocd(files.length, cd.length, off)]), { type: 'application/zip' });
    }
    // one blob → one anchor-click save (legacy single zips and sealed parts
    // share it; the objectURL outlives the click by 60s so the download
    // manager can grab it)
    function dlSaveBlobAs(zip, fname) {
      const u = URL.createObjectURL(zip);
      const a = document.createElement('a');
      a.href = u;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 60000);
    }
    // Album runs (0.21): entry names come from per-job dirs (album folder +
    // Pics/Videos inside, or just Pics/Videos for a single-album zip) and
    // the zip name is the album label — the flat kind-tag/folder logic is
    // legacy-only so All/Image/Video behavior stays byte-identical.
    function dlEntryName(j, kind) {
      if (dlRun.entryPlan === 'albums') return (j.dir ? j.dir + '/' : '') + j.name;
      return kind ? j.name : (j.kind === 'video' || j.kind === 'embed' ? 'Videos/' : 'Pics/') + j.name;
    }
    function dlZipNameFor(kind) {
      if (dlRun.entryPlan === 'albums') return dlRun.zipBase || zipName('');
      return zipName(kind);
    }
    function albumDirFor(albumUrl) {
      return sanitizeFileSeg(extractDomain(albumUrl) + ' - ' + albumDisplayName(albumUrl, albumMeta.get(albumUrl)));
    }
    // ---- multi-part sealing (0.21.0) ----------------------------------
    // A part is sealed the MOMENT its bytes reach DL_PART_CAP: zipped,
    // saved via anchor click, and its job blobs released while the rest of
    // the list keeps fetching. dlFinish takes the legacy single-zip path
    // whenever nothing sealed early, so under-cap runs keep the exact
    // 0.20.0 filename and structure. Cancel semantics: parts already on
    // disk stay; blobs of an unsealed remainder are dropped (same
    // "stop = no zip for the tail" rule as 0.20.0). The only run that can
    // end up `…part1.zip` with no part 2 is one whose LAST byte crossed
    // the cap exactly — boundary case, harmless.
    // localhost test ledger (IMG_PAGE_GAP convention): the headless probe
    // reads saves/names/held to prove parts were really saved and freed.
    function dlLedgerMark(name, released, heldBefore) {
      if (!/^(localhost|127\.)/.test(location.hostname)) return;
      const L = (window.__xftDlLedger = window.__xftDlLedger || { saves: [], released: 0, held: 0, peak: 0 });
      if (name) L.saves.push(name);
      L.released += released | 0;
      L.held = dlJobs.filter((j) => j.blob).length;
      if ((heldBefore | 0) > (L.peak | 0)) L.peak = heldBefore | 0;
    }
    function dlFreeAll() {
      for (const j of dlJobs) j.blob = null;
      for (const part of dlSealQ) for (const j of part) j.blob = null;
      dlSealQ.length = 0;
      for (const j of dlPartJobs) j.blob = null;
      dlPartJobs = [];
      dlPartBytes = 0;
    }
    function dlSealPart() {
      if (!dlPartJobs.length) return;
      dlSealQ.push(dlPartJobs);
      dlPartJobs = [];
      dlPartBytes = 0;
      dlSealDrain();
    }
    function dlSealDrain() {
      if (dlSealing || !dlSealQ.length) {
        dlSealMaybeDone();
        return;
      }
      dlSealing = true;
      // seal identity: a stop/restart mid-build bumps dlRunSeq — the stale
      // build's .then must not save, free, or touch the NEW run's dashboard
      // (it would otherwise run two zip builds at once and append stale
      // part counts to the new header)
      const seq = dlRunSeq;
      const jobs = dlSealQ.shift();
      dlPartNo++;
      // per-part kind detection: parts are decided from what actually
      // DOWNLOADED into them (same rule the legacy finish path applies to
      // the whole run, scoped to the part)
      let hImg = false;
      let hVid = false;
      for (const j of jobs) {
        if (j.kind === 'video' || j.kind === 'embed') hVid = true;
        else hImg = true;
      }
      const kind = dlRun.entryPlan === 'albums' ? '' : zipKindTag(hImg, hVid);
      buildZipBlob(jobs.map((j) => ({
        name: dlEntryName(j, kind),
        blob: j.blob
      })))
        .then((z) => {
          if (seq !== dlRunSeq) return; // run changed under us — drop the stale build
          const fname = partZipName(dlZipNameFor(kind), dlPartNo);
          dlSaveBlobAs(z, fname);
          const heldBefore = dlJobs.filter((j) => j.blob).length; // includes this part — the memory peak a seal observes
          for (const j of jobs) j.blob = null; // free the part's bytes — the whole point
          dlLedgerMark(fname, jobs.length, heldBefore);
          if (dlNameEl && dlRun.phase === 'fetch') dlNameEl.ui({ value: dlNameEl.ui().title + ' · ' + dlPartNo + (dlPartNo > 1 ? ' parts' : ' part') });
          dlSealing = false;
          dlSealDrain();
        })
        .catch((e) => {
          if (seq !== dlRunSeq) return;
          for (const j of jobs) j.blob = null;
          dlRun.lastErr = 'zip failed: ' + (e && e.message ? e.message : e);
          dlSealing = false;
          dlRun.phase = 'error';
          updateDlDash();
        });
    }
    function dlSealMaybeDone() {
      if (dlRunOver && !dlSealing && !dlSealQ.length && !dlPartJobs.length && dlRun.phase !== 'done' && dlRun.phase !== 'error') {
        dlFreeAll(); // the last part's blobs were freed on seal; drop any stragglers
        dlRun.phase = 'done';
        updateDlDash();
      }
    }
    function dlFinish() {
      dlRun.running = false;
      updateDlBtn();
      if (dlRun.cancel || !dlRun.done) {
        dlFreeAll();
        dlRun.phase = 'done';
        updateDlDash();
        return;
      }
      if (dlPartNo > 0 || dlSealing || dlSealQ.length) {
        // multi-part run: the unfilled remainder is the final part; phase
        // stays 'zip' until the seal queue drains, then flips to done
        dlRunOver = true;
        if (dlPartJobs.length) dlSealPart();
        else dlSealMaybeDone();
        if (dlRun.phase !== 'done' && dlRun.phase !== 'error') {
          dlRun.phase = 'zip';
          updateDlDash();
        }
        return;
      }
      // Single-kind runs (user ask 0.9.0): drop the inner folder and tag
      // the zip name. Decided from what actually DOWNLOADED, not the list.
      const keep = dlJobs.filter((j) => j.blob);
      let hImg = false;
      let hVid = false;
      for (const j of keep) {
        if (j.kind === 'video' || j.kind === 'embed') hVid = true;
        else hImg = true;
      }
      const kind = zipKindTag(hImg, hVid);
      // zip assembly needs the main thread free for arrayBuffer reads — defer
      // a tick so the final stats paint first. The build is run-scoped: a
      // stale then/catch can neither save nor overwrite another run's state.
      dlRun.phase = 'zip';
      updateDlDash();
      const seq = dlRunSeq;
      dlZipSeq = seq;
      setTimeout(() => {
        if (seq !== dlRunSeq || dlRun.cancel || dlZipSeq !== seq) {
          if (dlZipSeq === seq) dlZipSeq = -1;
          return;
        }
        buildZipBlob(keep.map((j) => ({
          name: dlEntryName(j, kind),
          blob: j.blob
        })))
          .then((z) => {
            if (seq !== dlRunSeq) {
              if (dlZipSeq === seq) dlZipSeq = -1;
              for (const j of keep) j.blob = null;
              return;
            }
            if (dlZipSeq === seq) dlZipSeq = -1;
            dlSaveBlobAs(z, dlZipNameFor(kind));
            dlFreeAll();
            dlRun.phase = 'done';
            updateDlDash();
          })
          .catch((e) => {
            if (seq !== dlRunSeq) {
              if (dlZipSeq === seq) dlZipSeq = -1;
              for (const j of keep) j.blob = null;
              return;
            }
            if (dlZipSeq === seq) dlZipSeq = -1;
            dlFreeAll();
            dlRun.lastErr = 'zip failed: ' + (e && e.message ? e.message : e);
            dlRun.phase = 'error';
            updateDlDash();
          });
      }, 30);
    }
    // Resume action from the dashboard: rerun the failed jobs (normal end) or
    // every not-done job (after Stop). A fresh zip holds only the retried
    // files; parts already saved stay on disk untouched.
    function retryDlDownloads(mode) {
      if (dlRun.running) return;
      const m = mode === 'remaining' ? 'remaining' : 'failed';
      const idx = retryableJobIndexes(dlJobs, m);
      if (!idx.length) return;
      const retried = idx.map((i) => resetJobForRetry(dlJobs[i]));
      dlBegin(retried, dlLastOpts || null);
    }
    function startBulkDownload() {
      if (dlRun.phase === 'zip') return; // zip build owns the run until it settles
      if (dlRun.running) { // second click = stop affordance
        dlRun.cancel = true;
        dlRun.running = false;
        dlNet.queue.length = 0;
        dlRunSeq++; // stale watchdogs/timers from this run must not touch the next
        for (const j of dlJobs) {
          const c = j._ctx;
          if (c && !c.released) {
            c.killed = true;
            c.runId = -1;
            if (c.cancelRun) c.cancelRun();
            else dlCtxAbort(c);
          }
        }
        dlConnWaiters.length = 0;
        dlNet.conns = 0;
        dlNet.active = 0;
        dlOriginFiles.clear();
        dlOriginConns.clear();
        dlSealing = false;
        dlZipSeq = -1;
        dlFreeAll(); // stop = stop: queued-but-unbuilt parts and blobs are dropped
        dlFinish();
        return;
      }
      const pd = panelData();
      const col = collectMediaItems(pd);
      // media-tab filters narrow grid, viewer and download identically
      const filteredAll = applyCurrentMediaFilters(col.all);
      const filteredItems = applyCurrentMediaFilters(col.items);
      // a non-empty selection narrows the job list (list order kept, stale
      // URLs drop out by construction); an empty selection downloads the
      // whole active (filtered) list. The selection is intersected with
      // the CALLING tab's list on every branch (never the All-tab stream).
      const pick = (list) => selectedUrls.size
        ? list.filter((it) => selectedUrls.has(it.url) && it.kind !== 'album')
        : list;
      if (panelSubTab === 'album') {
        // Album-tab main download (user spec 0.21): ONE archive with a
        // folder per album, Pics/ + Videos/ inside each — never the flat
        // thread plan the All/Image/Video tabs use
        const items = pick(filteredItems.filter((it) => it.album && it.kind !== 'album'));
        if (!items.length) return; // a selection made elsewhere can leave nothing on this tab
        dlBegin(buildDlJobs(items).jobs, {
          entryPlan: 'albums',
          dirOf: (j) => albumDirFor(j.album) + '/' + (j.kind === 'video' || j.kind === 'embed' ? 'Videos' : 'Pics')
        });
        return;
      }
      const jobs = buildDlJobs(pick(filteredItems)).jobs;
      if (jobs.length) dlBegin(jobs, null); // a selection can retire down to nothing
    }
    // per-album header button: zips exactly that album (Pics/ + Videos/
    // inside), named from the readable '[host] - [name]' label
    function startAlbumDownload(url) {
      if (dlRun.running) return;
      const col = collectMediaItems(panelData());
      const items = col.all.filter((it) => it.album === url && it.kind !== 'album');
      if (!items.length) return;
      dlBegin(buildDlJobs(items).jobs, {
        entryPlan: 'albums',
        zipBase: safeOuterName(albumLabelFor(url)) + '.zip',
        dirOf: (j) => (j.kind === 'video' || j.kind === 'embed' ? 'Videos' : 'Pics')
      });
    }
    function dlBegin(jobs, opts) {
      if (dlRun.running || dlRun.phase === 'zip') return; // a zip build still owns the run
      const o = opts || {};
      dlJobs = jobs;
      for (const j of dlJobs) {
        j.state = 'queue';
        j.xftNoRef = false;
        j.movedPage = false;
        j._movedSrc = null;
        if (o.dirOf) j.dir = o.dirOf(j);
      }
      dlRunSeq++;
      dlRun.running = true;
      dlRun.cancel = false;
      dlRun.total = dlJobs.length;
      dlRun.done = 0;
      dlRun.fail = 0;
      dlRun.bytes = 0;
      dlRun.lastErr = '';
      dlRun.entryPlan = o.entryPlan || null;
      dlRun.zipBase = o.zipBase || '';
      dlLastOpts = { entryPlan: dlRun.entryPlan, zipBase: dlRun.zipBase, dirOf: o.dirOf || null };
      dlSpeedWin = [];
      dlFailPins = [];
      dlPartJobs = [];
      dlPartBytes = 0;
      dlPartNo = 0;
      dlSealQ = [];
      dlSealing = false;
      dlZipSeq = -1;
      dlRunOver = false;
      dlConnWaiters = [];
      dlNet.active = 0;
      dlNet.conns = 0;
      dlOriginFiles.clear();
      dlOriginConns.clear();
      dlStartedAt = performance.now();
      if (!dlJobs.length) {
        dlRun.running = false;
        dlRun.phase = 'idle';
        updateDlBtn();
        if (dlBarEl) {
          dlBarEl.ui({ className: 'xft-dlbar', attrs: { hidden: false } });
          dlFillEl.ui({ value: 0, max: 1 });
          dlPctEl.ui({ value: '' });
          dlListEl.ui({ attrs: { hidden: true } });
          if (dlStopEl) dlStopEl.ui({ hidden: true });
          if (dlRetryEl) dlRetryEl.ui({ hidden: true });
          if (dlCloseEl) dlCloseEl.ui({ hidden: false });
          dlSpdEl.ui({ value: '' });
          dlStatsSummary('Nothing to download on this tab.');
          setTimeout(() => { if (dlRun.phase === 'idle') dlBarEl.ui({ attrs: { hidden: true } }); }, 2500);
        }
        return;
      }
      dlNet.queue = dlJobs.slice();
      dlRun.phase = 'fetch';
      if (dlBarEl) {
        // header names the predicted kind (actual saved name is decided by
        // what downloads — a failed last video won't claim "(Videos)")
        let pImg = false;
        let pVid = false;
        for (const j of dlJobs) {
          if (j.kind === 'video' || j.kind === 'embed') pVid = true;
          else pImg = true;
        }
        const nm = dlRun.entryPlan === 'albums'
          ? (dlRun.zipBase || zipName(''))
          : zipName(zipKindTag(pImg, pVid));
        dlNameEl.ui({ value: nm, title: nm });
        dlBarEl.ui({ attrs: { hidden: false } });
      }
      updateDlBtn();
      updateDlDash();
      dlPump();
    }
    // localhost test hook (IMG_PAGE_GAP convention): read-at-call-time
    // snapshot of the run/pool/buffer state for the download state probe
    if (/^(localhost|127\.)/.test(location.hostname)) {
      window.__XFT_DL_FOR_TESTS = {
        // steering for the state probe: establish a cross-tab selection
        // (the engine must intersect it with the calling tab's list)
        select: (urls) => {
          if (typeof clearSelection === 'function') clearSelection();
          for (const u of (urls || [])) selectedUrls.add(u);
          if (typeof paintSelection === 'function') paintSelection();
          updateDlBtn();
        },
        selected: () => Array.from(selectedUrls),
        state: () => ({
          phase: dlRun.phase,
          running: dlRun.running,
          cancel: dlRun.cancel,
          total: dlRun.total,
          done: dlRun.done,
          fail: dlRun.fail,
          bytes: dlRun.bytes,
          lastErr: dlRun.lastErr,
          seq: dlRunSeq,
          zipBusy: dlZipSeq === dlRunSeq,
          netActive: dlNet.active,
          netConns: dlNet.conns,
          netQueue: dlNet.queue.length,
          originFiles: Array.from(dlOriginFiles.entries()),
          originConns: Array.from(dlOriginConns.entries()),
          partJobs: dlPartJobs.length,
          partBytes: dlPartBytes,
          partNo: dlPartNo,
          sealQ: dlSealQ.length,
          queuedBlobs: dlSealQ.reduce((n, part) => n + part.filter((j) => j.blob).length, 0),
          sealing: dlSealing,
          jobs: dlJobs.map((j) => ({
            name: j.name,
            state: j.state,
            hasBlob: !!j.blob,
            bytes: j.blob ? (j.blob.length || j.blob.size || 0) : 0,
            movedPage: !!j.movedPage,
            xftNoRef: !!j.xftNoRef,
            errWhy: j.errWhy || ''
          }))
        })
      };
    }

