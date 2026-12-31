// rt-fetch: Sequential page fetch engine with retries/leash, partial resume set, ensure/ensureForSort paths.
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    // abort handle with a live link to the attempt's AbortController: setting
    // .aborted (Stop, order restart, sorter cancel) aborts the in-flight fetch
    // or body read immediately
    function makeAbortRef() {
      let aborted = false;
      let ctl = null;
      return {
        get aborted() { return aborted; },
        set aborted(v) {
          if (!v) return;
          aborted = true;
          if (ctl) {
            const c = ctl;
            ctl = null;
            try { c.abort(); } catch (e) {}
          }
        },
        link(c) { ctl = c; if (aborted) { try { c.abort(); } catch (e) {} } },
        unlink(c) { if (ctl === c) ctl = null; }
      };
    }

    // abort-aware sleep: resolves early (within ~25ms) when the run's
    // abortRef flips, so Stop and order-restart never wait out 3s/8s backoff
    function sleepAbortable(ms, ref) {
      return new Promise((resolve) => {
        if (!(ms > 0) || (ref && ref.aborted)) { resolve(); return; }
        let done = false;
        let timer = 0;
        let iv = 0;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          clearInterval(iv);
          resolve();
        };
        timer = setTimeout(finish, ms);
        iv = setInterval(() => { if (ref && ref.aborted) finish(); }, 25);
      });
    }

    // Retry-After header on 429: seconds or HTTP-date, capped at 30s;
    // -1 when absent/unparsable so the caller keeps the 3s/8s backoff
    function parseRetryAfterMs(value) {
      if (value == null) return -1;
      const s = String(value).trim();
      if (!s) return -1;
      if (/^\d+(?:\.\d+)?$/.test(s)) return Math.min(30000, Math.max(0, Math.round(parseFloat(s) * 1000)));
      const t = Date.parse(s);
      if (isFinite(t)) return Math.min(30000, Math.max(0, t - Date.now()));
      return -1;
    }

    async function runFetch(force, maxPages) {
      hub.fetchRunning = true;
      hub.fetchNewestFirst = settings.mediaOrder === 'latest';
      hub.orderRestart = false;
      const abortRef = makeAbortRef();
      hub.abortRef = abortRef;
      // resetThreadRuntime supersedes an active run by clearing/replacing
      // hub.abortRef: stop every loop/write and never clobber the reset or a
      // newer run that may have started since.
      const superseded = () => hub.abortRef !== abortRef;
      const runAborted = () => !!abortRef.aborted || superseded();
      hub.meta.complete = false;
      // paint the busy state AT START (spinner + Stop enabled): waiting for
      // the first page's notify left Stop disabled through a whole page
      updateProgressText();
      hub.partialNotice = false;
      hub.partialWhy = '';
      let warned = false;
      const warnOnce = (msg) => {
        if (warned) return;
        warned = true;
        hub.partialNotice = true;
        hub.partialWhy = msg.replace(/^fetch stopped: /, '');
        console.warn('[xf-thread-tools] ' + msg + ' — keeping partial data.');
      };
      try {
        if (force) {
          // refresh deletes old records first
          await cache.clearThread(threadKey);
          if (superseded()) return;
          hub.records.clear();
          hub.pagesDone.clear();
          hub.hideReactionNote = false;
          recordsVersion += 1;
          seededPage = -1;
          clearVRows(); // rebuilt records -> cached rows are stale
        }
        // hide-bbcode sites: only page 1 holds the original post — stop after it
        const total = hideSiteOpOnly(document) ? 1 : getPageCount();
        hub.meta.pageCount = total;
        // thread shrank: drop records / resume marks above the live pageCount
        const purged = purgeRecordsAbovePage(total);
        if (purged.length) clearVRows();
        for (const n of Array.from(hub.pagesDone)) if (!Number.isFinite(n) || n < 1 || n > total) hub.pagesDone.delete(n);
        seedLivePage(); // current page comes free from the live DOM
        if (seededPage > 0 && seededPage <= total) {
          hub.pagesDone.add(seededPage);
          // after a clear-cache reset the live page was seeded memory-only —
          // persist it alongside the rest when a run next walks the thread
          const liveRecs = orderedRecords().filter((r) => r.pageN === seededPage);
          if (liveRecs.length && liveRecs.some((r) => !cache.bytesByPost.has(postCacheKey(threadKey, r.postId)))) cachePutPosts(liveRecs);
        }
        const purgedLive = purgeRecordsAbovePage(total);
        if (purgedLive.length) clearVRows();
        // reaction-gated sections of the live page (Refresh reseeds -> re-run)
        await hideLiveUnlockStart(!!force);
        if (superseded()) return;
        // Sort: Latest walks the newest pages downward (pageCount → 1) so
        // arriving pages land BELOW the ones already on screen; default
        // ascends 1 → pageCount as before. fetchPageList carries the limit.
        const pages = fetchPageList(total, maxPages, hub.fetchNewestFirst);
        const fetchEnd = pages.length;
        hub.progress = { done: 0, total: total };
        // all pages in this run's range already cached: skip the loop/net
        // (a limited auto-fetch kick on a paused thread must not re-notify)
        if (!force) {
          let allCached = true;
          for (const n of pages) if (!hub.pagesDone.has(n)) { allCached = false; break; }
          if (allCached) {
            hub.progress.done = fetchEnd;
            if (fetchEnd < total) {
              hub.meta.complete = false;
              hub.partialNotice = true;
              hub.partialWhy = 'auto-fetch limit reached (' + fetchEnd + '/' + total + ' pages)';
            } else {
              hub.meta.complete = !cache.stopPersist && pagesCovered(hub.pagesDone, total);
              if (hub.meta.complete) { hub.partialNotice = false; hub.partialWhy = ''; }
            }
            hub.meta.fetchedAt = Date.now();
            hub.meta.postIds = orderedRecords().map((r) => r.postId);
            hub.meta.pagesDone = Array.from(hub.pagesDone);
            hub.meta.extractVersion = EXTRACT_VERSION;
            cache.putThreadMeta(hub.meta).catch(() => {});
            notify();
            return;
          }
        }
        notify();
        for (let i = 0; i < pages.length; i++) {
          const n = pages[i];
          if (runAborted()) break;
          if (n === seededPage) { hub.progress.done = i + 1; notify(); continue; }
          if (!force && hub.pagesDone.has(n)) { hub.progress.done = i + 1; notify(); continue; } // resume: page already cached
          let html = null;
          // transient challenges (403/429/5xx, network blips) mid-run used
          // to end the fetch PARTIAL ("Fetch stopped early") — retry with
          // backoff before declaring partial. 404/410 are permanent, no
          // retry. Abort still wins instantly.
          let partialWhy = '';
          for (let attempts = 0; html === null; attempts++) {
            if (runAborted()) break;
            let why = '';
            let retryAfter = -1;
            // one AbortController per attempt; the 15s leash covers BOTH the
            // response and its body read (res.text)
            const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
            if (ctl) abortRef.link(ctl);
            let timedOut = false;
            const leash = ctl ? setTimeout(() => { timedOut = true; try { ctl.abort(); } catch (e) {} }, 15000) : 0;
            try {
              const res = await fetch(threadUrl('/page-' + n), { credentials: 'include', signal: ctl ? ctl.signal : undefined });
              if (res.ok) {
                html = await res.text();
              } else {
                why = 'HTTP ' + res.status;
                if (res.status === 429) {
                  retryAfter = parseRetryAfterMs(res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null);
                }
                if (res.status !== 403 && res.status !== 429 && res.status < 500) { partialWhy = why; break; } // permanent, no retry
              }
            } catch (err) {
              why = timedOut ? 'network error (timeout)' : 'network error (' + ((err && err.message) || err) + ')';
            } finally {
              clearTimeout(leash);
              if (ctl) abortRef.unlink(ctl);
            }
            if (runAborted()) break;
            if (html !== null) break;
            if (attempts >= 2) { partialWhy = why; break; }
            let waitMs = attempts === 0 ? 3000 : 8000; // challenges clear in seconds
            if (retryAfter >= 0) waitMs = retryAfter; // honor Retry-After (capped 30s)
            await sleepAbortable(waitMs, abortRef);
            if (runAborted()) break;
          }
          if (runAborted()) break;
          if (html === null) { warnOnce('fetch stopped: ' + (partialWhy || 'aborted') + ' on page ' + n); break; }
          const doc = new DOMParser().parseFromString(html, 'text/html');
          const recs = extractPostsFromDoc(doc, n);
          await hideUnlockIntoDoc(doc, recs, n, () => runAborted());
          if (runAborted()) break;
          for (const r of recs) hub.records.set(r.postId, r);
          recordsVersion += 1;
          cachePutPosts(recs);
          hub.pagesDone.add(n);
          hub.progress.done = i + 1;
          notify();
          if (i < pages.length - 1 && !runAborted() && settings.delayMs > 0) {
            await sleepAbortable(settings.delayMs, abortRef);
            if (runAborted()) break;
          }
        }
        if (superseded()) return;
        const aborted = runAborted();
        const reachedEnd = fetchEnd >= total;
        let covered = true;
        for (let p = 1; p <= total; p++) if (!hub.pagesDone.has(p)) { covered = false; break; }
        const complete =
          (!aborted && !warned && !cache.stopPersist && reachedEnd && covered) ||
          (total === 1 && (seededPage === 1 || hub.pagesDone.has(1)));
        hub.meta.complete = complete;
        if (fetchEnd < total && !aborted && !warned) {
          hub.meta.complete = false;
          hub.partialNotice = true;
          hub.partialWhy = 'auto-fetch limit reached (' + fetchEnd + '/' + total + ' pages)';
        } else if (complete) { hub.partialNotice = false; hub.partialWhy = ''; } // a finished run clears the stale stop notice
        hub.meta.fetchedAt = Date.now();
        hub.meta.postIds = orderedRecords().map((r) => r.postId);
        hub.meta.pagesDone = Array.from(hub.pagesDone);
        hub.meta.extractVersion = EXTRACT_VERSION;
        cache.putThreadMeta(hub.meta).catch(() => {});
      } finally {
        if (!superseded()) {
          hub.fetchRunning = false;
          hub.abortRef = null;
          notify();
        }
      }
    }

    // sorter start gate: only after the FINAL fetch run settles — an aborted
    // partial walk or a queued order-restart must never start sorting
    function maybeStartSorter() {
      if (sorterPending && !hub.fetchRunning && !hub.orderRestart && !currentRun) {
        sorterPending = false;
        sorter.start();
      }
    }

    // Single launch path: the finishing run clears currentRun and, when the
    // sort flipped mid-walk, resumes the remaining pages in the new order.
    function startFetchRun(force, maxPages) {
      if (currentRun) return currentRun;
      const p = runFetch(force, maxPages).catch(() => {}).then(() => {
        if (currentRun !== p) return; // resetThreadRuntime superseded this run
        currentRun = null;
        if (hub.orderRestart) {
          hub.orderRestart = false;
          if (!hub.meta.complete) return startFetchRun(false);
        }
        maybeStartSorter();
      });
      currentRun = p;
      return currentRun;
    }

    // First drawer open: the ONLY automatic fetch trigger. Page load/seed
    // issues no script requests (avoids rate limits on threads the user never
    // inspects); later opens stay hands-off after a Stop/partial.
    // Only a FRESH thread (no saved cache loaded at boot) auto-fetches: a
    // persisted partial/stopped/limited cache needs explicit Resume/Refresh.
    function autoFetchOnPanelOpen() {
      if (panelAutoFetchDone) return;
      panelAutoFetchDone = true;
      if (!settings.autoFetch || hub.meta.complete || currentRun || hub.fetchRunning) return;
      if (hadSavedCache) return;
      // fetchPageList inside runFetch applies autoFetchMaxPages; when every
      // allowed page is already cached the all-cached branch skips the loop
      // and leaves the limited partial notice as before
      startFetchRun(false, settings.autoFetchMaxPages);
    }

    // Sort menu flip during a fetch: abort the current page walk and queue a
    // resume so cached pages skip and the remaining ones arrive newest-first
    // (or oldest-first when returning to Default/Reactions).
    function restartFetchForOrder() {
      if (!hub.fetchRunning || !hub.abortRef || hub.abortRef.aborted) return;
      const newestFirst = settings.mediaOrder === 'latest';
      if (!!hub.fetchNewestFirst === newestFirst) return;
      hub.orderRestart = true;
      hub.abortRef.aborted = true;
    }

    // Panel path: ensure(false) never initiates network (auto-fetch/limit is
    // the only automatic path; explicit Refresh forces). The SORTER uses
    // ensureForSort — it must not sort a subset silently.
    function ensure(force) {
      if (currentRun) return currentRun;
      if (!force) {
        if (!hub.progress || (!hub.progress.total && hub.meta.pageCount)) {
          hub.progress = { done: hub.meta.complete ? hub.meta.pageCount : hub.pagesDone.size, total: hub.meta.pageCount };
        }
        notify();
        return Promise.resolve();
      }
      return startFetchRun(true);
    }

    // Continue an incomplete fetch WITHOUT clearing anything: pagesDone pages
    // skip, the live page re-seeds, and each unfetched page gets a fresh
    // retry budget. This is the Resume path — the affordance for "Fetch
    // stopped early" (challenge blip, network drop) and for resuming a
    // user-stopped run on huge threads.
    function resumeFetch() {
      if (hub.fetchRunning || currentRun) return;
      return startFetchRun(false);
    }

    // Sort path: complete data or RESUME the fetch of missing pages (pagesDone
    // skips already-cached pages, so a canceled run never restarts from page 1).
    function ensureForSort() {
      if (hub.meta.complete) return Promise.resolve();
      if (currentRun) return currentRun;
      return startFetchRun(false);
    }
