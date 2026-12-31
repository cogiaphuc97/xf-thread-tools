// rt-fetch: Sequential page fetch engine with retries/leash, partial resume set, ensure/ensureForSort paths.
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    async function runFetch(force, maxPages) {
      hub.fetchRunning = true;
      hub.fetchNewestFirst = settings.mediaOrder === 'latest';
      hub.orderRestart = false;
      hub.abortRef = { aborted: false };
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
          hub.records.clear();
          hub.pagesDone.clear();
          hub.hideReactionNote = false;
          recordsVersion += 1;
          seededPage = -1;
          clearVRows(); // rebuilt records -> cached rows are stale
        }
        seedLivePage(); // current page comes free from the live DOM
        if (seededPage > 0) hub.pagesDone.add(seededPage);
        // reaction-gated sections of the live page (Refresh reseeds -> re-run)
        await hideLiveUnlockStart(!!force);
        // hide-bbcode sites: only page 1 holds the original post — stop after it
        const total = hideSiteOpOnly(document) ? 1 : hub.meta.pageCount;
        // Sort: Latest walks the newest pages downward (pageCount → 1) so
        // arriving pages land BELOW the ones already on screen; default
        // ascends 1 → pageCount as before. fetchPageList carries the limit.
        const pages = fetchPageList(total, maxPages, hub.fetchNewestFirst);
        const fetchEnd = pages.length;
        hub.meta.pageCount = total;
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
              hub.meta.complete = !cache.stopPersist;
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
          if (hub.abortRef.aborted) break;
          if (n === seededPage) { hub.progress.done = i + 1; notify(); continue; }
          if (!force && hub.pagesDone.has(n)) { hub.progress.done = i + 1; notify(); continue; } // resume: page already cached
          let html = null;
          // transient challenges (403/429/5xx, network blips) mid-run used
          // to end the fetch PARTIAL ("Fetch stopped early") — retry with
          // backoff before declaring partial. 404/410 are permanent, no
          // retry. Abort still wins instantly.
          let partialWhy = '';
          for (let attempts = 0; html === null; attempts++) {
            if (hub.abortRef.aborted) break;
            let why = '';
            try {
              const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
              const leash = ctl ? setTimeout(() => { try { ctl.abort(); } catch (e) {} }, 15000) : 0;
              const res = await fetch(threadUrl('/page-' + n), { credentials: 'include', signal: ctl ? ctl.signal : undefined });
              clearTimeout(leash);
              if (res.ok) { html = await res.text(); break; }
              why = 'HTTP ' + res.status;
              if (res.status !== 403 && res.status !== 429 && res.status < 500) { partialWhy = why; break; } // permanent, no retry
            } catch (err) { why = 'network error (' + ((err && err.message) || err) + ')'; }
            if (attempts >= 2) { partialWhy = why; break; }
            await sleep(attempts === 0 ? 3000 : 8000); // challenges clear in seconds
          }
          if (hub.abortRef.aborted) break;
          if (html === null) { warnOnce('fetch stopped: ' + (partialWhy || 'aborted') + ' on page ' + n); break; }
          const doc = new DOMParser().parseFromString(html, 'text/html');
          const recs = extractPostsFromDoc(doc, n);
          await hideUnlockIntoDoc(doc, recs, n, () => hub.abortRef.aborted);
          if (hub.abortRef.aborted) break;
          for (const r of recs) hub.records.set(r.postId, r);
          recordsVersion += 1;
          cachePutPosts(recs);
          hub.pagesDone.add(n);
          hub.progress.done = i + 1;
          notify();
          if (i < pages.length - 1 && !hub.abortRef.aborted && settings.delayMs > 0) await sleep(settings.delayMs);
        }
        const reachedEnd = fetchEnd >= total;
        const complete =
          (!hub.abortRef.aborted && !warned && !cache.stopPersist && reachedEnd) ||
          (total === 1 && (seededPage === 1 || hub.pagesDone.has(1)));
        hub.meta.complete = complete;
        if (fetchEnd < total && !hub.abortRef.aborted && !warned) {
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
        hub.fetchRunning = false;
        hub.abortRef = null;
        notify();
      }
    }

    // Single launch path: the finishing run clears currentRun and, when the
    // sort flipped mid-walk, resumes the remaining pages in the new order.
    function startFetchRun(force, maxPages) {
      if (currentRun) return currentRun;
      currentRun = runFetch(force, maxPages).catch(() => {}).then(() => {
        currentRun = null;
        if (hub.orderRestart) {
          hub.orderRestart = false;
          if (!hub.meta.complete) return startFetchRun(false);
        }
      });
      return currentRun;
    }

    // First drawer open: the ONLY automatic fetch trigger. Page load/seed
    // issues no script requests (avoids rate limits on threads the user never
    // inspects); later opens stay hands-off after a Stop/partial.
    function autoFetchOnPanelOpen() {
      if (panelAutoFetchDone) return;
      panelAutoFetchDone = true;
      if (!settings.autoFetch || hub.meta.complete || currentRun || hub.fetchRunning) return;
      const autoLimit = settings.autoFetchMaxPages || 0;
      let needsAuto = autoLimit === 0;
      if (autoLimit > 0) {
        const autoPages = fetchPageList(hub.meta.pageCount, autoLimit, settings.mediaOrder === 'latest');
        for (const n of autoPages) if (!hub.pagesDone.has(n)) { needsAuto = true; break; }
      }
      if (needsAuto) startFetchRun(false, settings.autoFetchMaxPages);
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

    function ensure(force) {
      if (currentRun) return currentRun;
      // Partial data is usable as-is for the PANEL: never auto-refetch after a
      // cancel or mid-run failure. Explicit refresh (force=true) is the only
      // refetch path. (The SORTER uses ensureForSort — it must not sort a
      // subset silently.)
      if (!force && (hub.meta.complete || hub.records.size > 0)) {
        if (!hub.progress || (!hub.progress.total && hub.meta.pageCount)) {
          hub.progress = { done: hub.meta.complete ? hub.meta.pageCount : hub.pagesDone.size, total: hub.meta.pageCount };
        }
        notify();
        return Promise.resolve();
      }
      return startFetchRun(force);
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

