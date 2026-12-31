// rt-hub: Shared thread state hub (meta, fetch progress) + record version/pos-map/sorter-pending state.
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    // ---------- shared state ----------
    const hub = {
      records: new Map(),            // postId -> record
      meta: { threadKey: threadKey, pageCount: getPageCount(), extractVersion: EXTRACT_VERSION, postIds: [], fetchedAt: 0, complete: false },
      progress: { done: 0, total: 0 },
      fetchRunning: false,
      fetchNewestFirst: false,       // active run's page walk direction (Sort: Latest)
      orderRestart: false,           // sort flipped mid-run: resume in the new order
      abortRef: null,                // { aborted: boolean }
      pagesDone: new Set(),          // fetched page numbers (resume support)
      capNotice: false,
      partialNotice: false,
      partialWhy: '',
      hideReactionNote: false
    };
    let recordsVersion = 0;          // bumped on every records mutation
    let posMap = null;
    let posMapVersion = -1;
    let sorterPending = false;
    let seededPage = -1;             // page number seeded from the live DOM
    let currentRun = null;
    let panelAutoFetchDone = false;  // first drawer open already decided the auto-fetch
    let hadSavedCache = false;       // boot restored a saved thread cache (no fresh-thread auto-fetch)

    // page coverage helper: complete only when every page 1..pageCount is in
    // the resume set (a saved complete flag must never hide missing pages)
    function pagesCovered(done, pageCount) {
      if (!(pageCount > 0)) return false;
      for (let p = 1; p <= pageCount; p++) if (!done.has(p)) return false;
      return true;
    }

    // drop records whose pageN is outside the live pageCount (thread shrank)
    // from hub + persisted cache; returns the removed post ids
    function purgeRecordsAbovePage(pageCount) {
      const drop = [];
      for (const [pid, r] of Array.from(hub.records.entries())) {
        if ((r.pageN || 1) > pageCount) { hub.records.delete(pid); drop.push(pid); }
      }
      if (drop.length) {
        recordsVersion += 1;
        cache.removePosts(drop, threadKey).catch(() => {});
      }
      return drop;
    }

