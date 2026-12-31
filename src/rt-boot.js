// rt-boot: Toolbar injection, embedded CSS (token system), boot IIFE (progress init, autoFetch kick).
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    // ---------- step 9: toolbar injection ----------
    function injectToolbar() {
      const host = document.querySelector(SEL.toolbar) || document.querySelector(SEL.toolbarFallback)
        || document.querySelector('.p-body') || document.querySelector('.p-title');
      if (!host) {
        console.warn('[xf-thread-tools] toolbar anchor not found — buttons not injected.');
        return;
      }
      // host variant: keeps the forum's button classes and inherits its colours
      const sortBtn = uiButton({ label: 'Sort by Reactions', icon: 'zap', variant: 'host', className: 'button button--link', attrs: { id: 'xft-sort-btn' }, onClick: () => sorter.toggle() });
      host.append(sortBtn);
    }

    function injectStyles() {
      // Soft Studio design tokens + embedded Figtree / JetBrains Mono font faces
      // + component CSS (src/ui/rt-uicss.js). Everything is scoped with the
      // --xft-* prefix so the host page is untouched; component rules consume
      // tokens only — never raw colors.
      const st = document.createElement('style');
      st.textContent = [
        `:root {
  --xft-font-ui: "XFT Figtree", Figtree, "Segoe UI Variable Text", "Segoe UI", ui-rounded, system-ui, -apple-system, "Helvetica Neue", sans-serif;
  --xft-font-mono: "XFT JetBrains Mono", "JetBrains Mono", "Cascadia Mono", "SFMono-Regular", Consolas, ui-monospace, monospace;
  --xft-fs-2xs: 11px;
  --xft-fs-xs: 12px;
  --xft-fs-sm: 13px;
  --xft-fs-md: 14px;
  --xft-fs-lg: 16px;
  --xft-fs-xl: 20px;
  --xft-fs-2xl: 26px;
  --xft-fs-3xl: 32px;
  --xft-fw-regular: 400;
  --xft-fw-medium: 500;
  --xft-fw-semibold: 600;
  --xft-fw-bold: 700;
  --xft-lh-tight: 1.2;
  --xft-lh-snug: 1.35;
  --xft-lh-body: 1.5;
  --xft-tr-caps: 0.06em;
  --xft-tr-tight: -0.01em;
  --xft-sp-0: 0px;
  --xft-sp-1: 2px;
  --xft-sp-2: 4px;
  --xft-sp-3: 6px;
  --xft-sp-4: 8px;
  --xft-sp-5: 12px;
  --xft-sp-6: 16px;
  --xft-sp-7: 20px;
  --xft-sp-8: 24px;
  --xft-sp-9: 32px;
  --xft-sp-10: 40px;
  --xft-r-xs: 4px;
  --xft-r-sm: 8px;
  --xft-r-md: 10px;
  --xft-r-lg: 12px;
  --xft-r-xl: 16px;
  --xft-r-2xl: 20px;
  --xft-r-pill: 999px;
  --xft-size-xs: 20px;
  --xft-size-sm: 24px;
  --xft-size-md: 28px;
  --xft-size-lg: 34px;
  --xft-size-xl: 44px;
  --xft-size-ghead: 30px;
  --xft-size-subhead: 24px;
  --xft-size-dl-area: 132px;
  --xft-size-panel: 560px;
  --xft-size-edge-w: 22px;
  --xft-size-edge-h: 56px;
  --xft-size-thumb: 72px;
  --xft-size-float: 32px;
  --xft-float-off: 14px;
  --xft-float-off-2: 38px;
  --xft-grid-cols: 4;
  --xft-grid-gap: 6px;
  --xft-icon-xs: 12px;
  --xft-icon-sm: 14px;
  --xft-icon-md: 16px;
  --xft-icon-lg: 20px;
  --xft-stroke-icon: 2px;
  --xft-z-base: 1;
  --xft-z-sticky: 5;
  --xft-z-float: 20;
  --xft-z-popover: 40;
  --xft-z-sheet: 60;
  --xft-z-modal: 80;
  --xft-z-toast: 100;
  --xft-dur-instant: 90ms;
  --xft-dur-fast: 150ms;
  --xft-dur-base: 220ms;
  --xft-dur-slow: 340ms;
  --xft-dur-spring: 420ms;
  --xft-dur-sheen: 1600ms;
  --xft-dur-shimmer: 1400ms;
  --xft-dur-spin: 900ms;
  --xft-dur-caret: 1060ms;
  --xft-ease-out: cubic-bezier(0.2, 0.8, 0.2, 1);
  --xft-ease-in: cubic-bezier(0.4, 0, 1, 1);
  --xft-ease-inout: cubic-bezier(0.65, 0, 0.35, 1);
  --xft-ease-spring: cubic-bezier(0.34, 1.4, 0.5, 1);
  --xft-anim-iter: infinite;
}
@media (prefers-reduced-motion: reduce) {
  :root:not(.xft-anim-force) {
    --xft-dur-instant: 0.001ms;
    --xft-dur-fast: 0.001ms;
    --xft-dur-base: 0.001ms;
    --xft-dur-slow: 0.001ms;
    --xft-dur-spring: 0.001ms;
    --xft-dur-sheen: 0.001ms;
    --xft-dur-shimmer: 0.001ms;
    --xft-dur-spin: 0.001ms;
    --xft-dur-caret: 0.001ms;
    --xft-ease-spring: linear;
    --xft-anim-iter: 1;
  }
}
:root[data-motion="reduced"]:not(.xft-anim-force) {
  --xft-dur-instant: 0.001ms;
  --xft-dur-fast: 0.001ms;
  --xft-dur-base: 0.001ms;
  --xft-dur-slow: 0.001ms;
  --xft-dur-spring: 0.001ms;
  --xft-dur-sheen: 0.001ms;
  --xft-dur-shimmer: 0.001ms;
  --xft-dur-spin: 0.001ms;
  --xft-dur-caret: 0.001ms;
  --xft-ease-spring: linear;
  --xft-anim-iter: 1;
}
:root,
[data-theme="light"] {
  color-scheme: light;
  --xft-c-ground: 36 24% 96%;
  --xft-c-surface-1: 36 30% 99%;
  --xft-c-surface-2: 36 20% 93%;
  --xft-c-surface-3: 36 16% 89%;
  --xft-c-overlay: 36 30% 99%;
  --xft-c-scrim: 28 20% 10%;
  --xft-c-line: 34 14% 85%;
  --xft-c-line-strong: 34 12% 72%;
  --xft-c-text: 28 12% 12%;
  --xft-c-text-2: 28 8% 32%;
  --xft-c-text-3: 28 6% 40%;
  --xft-c-accent: 232 78% 52%;
  --xft-c-accent-hover: 232 78% 45%;
  --xft-c-accent-soft: 232 80% 95%;
  --xft-c-accent-line: 232 60% 82%;
  --xft-c-on-accent: 0 0% 100%;
  --xft-c-success: 152 55% 28%;
  --xft-c-success-soft: 152 60% 93%;
  --xft-c-warning: 30 90% 32%;
  --xft-c-warning-soft: 40 95% 92%;
  --xft-c-destructive: 356 72% 42%;
  --xft-c-destructive-soft: 356 85% 95%;
  --xft-c-on-destructive: 0 0% 100%;
  --xft-c-skel: 34 16% 89%;
  --xft-c-skel-hi: 36 30% 97%;
  --xft-c-ph-a: 222 30% 86%;
  --xft-c-ph-b: 16 40% 86%;
  --xft-c-ph-ink: 28 10% 36%;
  --xft-c-hi: 0 0% 100%;
  --xft-c-on-scrim: 0 0% 100%;
  --xft-shadow-ink: 30 30% 20%;
  --xft-elev-0: none;
  --xft-elev-1:
    inset 0 1px 0 hsl(var(--xft-c-hi)/.6),
    0 1px 1px hsl(var(--xft-shadow-ink)/.05),
    0 1px 2px hsl(var(--xft-shadow-ink)/.05);
  --xft-elev-2:
    inset 0 1px 0 hsl(var(--xft-c-hi)/.7),
    0 1px 2px hsl(var(--xft-shadow-ink)/.06),
    0 4px 10px -2px hsl(var(--xft-shadow-ink)/.08),
    0 10px 22px -10px hsl(var(--xft-shadow-ink)/.10);
  --xft-elev-3:
    inset 0 1px 0 hsl(var(--xft-c-hi)/.7),
    0 2px 4px hsl(var(--xft-shadow-ink)/.05),
    0 10px 24px -6px hsl(var(--xft-shadow-ink)/.14),
    0 22px 44px -18px hsl(var(--xft-shadow-ink)/.18);
  --xft-elev-4:
    inset 0 1px 0 hsl(var(--xft-c-hi)/.7),
    0 4px 8px hsl(var(--xft-shadow-ink)/.06),
    0 24px 56px -12px hsl(var(--xft-shadow-ink)/.28),
    0 48px 90px -30px hsl(var(--xft-shadow-ink)/.35);
  --xft-elev-inset:
    inset 0 1px 2px hsl(var(--xft-shadow-ink)/.10),
    inset 0 0 0 1px hsl(var(--xft-c-line)/.6);
  --xft-elev-tile-hover:
    0 8px 18px -8px hsl(var(--xft-shadow-ink)/.30),
    0 2px 4px hsl(var(--xft-shadow-ink)/.08);
  --xft-elev-accent:
    inset 0 1px 0 hsl(var(--xft-c-hi)/.25),
    0 6px 14px -6px hsl(var(--xft-c-accent)/.55);
  --xft-focus-ring:
    0 0 0 2px hsl(var(--xft-c-surface-1)),
    0 0 0 4px hsl(var(--xft-c-accent)/.85);
  --xft-focus-soft: 0 0 0 3px hsl(var(--xft-c-accent)/.18);
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    color-scheme: dark;
    --xft-c-ground: 28 10% 7%;
    --xft-c-surface-1: 28 8% 10%;
    --xft-c-surface-2: 28 7% 13%;
    --xft-c-surface-3: 28 7% 17%;
    --xft-c-overlay: 28 8% 12%;
    --xft-c-scrim: 0 0% 0%;
    --xft-c-line: 28 6% 21%;
    --xft-c-line-strong: 28 6% 30%;
    --xft-c-text: 36 18% 93%;
    --xft-c-text-2: 30 10% 72%;
    --xft-c-text-3: 30 6% 58%;
    --xft-c-accent: 226 90% 68%;
    --xft-c-accent-hover: 226 90% 74%;
    --xft-c-accent-soft: 228 42% 18%;
    --xft-c-accent-line: 228 50% 34%;
    --xft-c-on-accent: 232 60% 10%;
    --xft-c-success: 150 55% 60%;
    --xft-c-success-soft: 150 30% 14%;
    --xft-c-warning: 40 92% 64%;
    --xft-c-warning-soft: 38 40% 15%;
    --xft-c-destructive: 354 85% 68%;
    --xft-c-destructive-soft: 354 40% 16%;
    --xft-c-on-destructive: 356 60% 10%;
    --xft-c-skel: 28 7% 15%;
    --xft-c-skel-hi: 28 7% 22%;
    --xft-c-ph-a: 226 28% 22%;
    --xft-c-ph-b: 14 30% 22%;
    --xft-c-ph-ink: 30 10% 70%;
    --xft-c-hi: 0 0% 100%;
    --xft-c-on-scrim: 0 0% 100%;
    --xft-shadow-ink: 0 0% 0%;
    --xft-elev-0: none;
    --xft-elev-1:
      inset 0 1px 0 hsl(var(--xft-c-hi)/.05),
      0 1px 1px hsl(var(--xft-shadow-ink)/.30),
      0 1px 2px hsl(var(--xft-shadow-ink)/.25);
    --xft-elev-2:
      inset 0 1px 0 hsl(var(--xft-c-hi)/.07),
      0 1px 2px hsl(var(--xft-shadow-ink)/.30),
      0 4px 10px -2px hsl(var(--xft-shadow-ink)/.35),
      0 10px 22px -10px hsl(var(--xft-shadow-ink)/.45);
    --xft-elev-3:
      inset 0 1px 0 hsl(var(--xft-c-hi)/.08),
      0 2px 4px hsl(var(--xft-shadow-ink)/.30),
      0 10px 24px -6px hsl(var(--xft-shadow-ink)/.45),
      0 22px 44px -18px hsl(var(--xft-shadow-ink)/.55);
    --xft-elev-4:
      inset 0 1px 0 hsl(var(--xft-c-hi)/.08),
      0 4px 8px hsl(var(--xft-shadow-ink)/.35),
      0 24px 56px -12px hsl(var(--xft-shadow-ink)/.55),
      0 48px 90px -30px hsl(var(--xft-shadow-ink)/.65);
    --xft-elev-inset:
      inset 0 1px 2px hsl(var(--xft-shadow-ink)/.40),
      inset 0 0 0 1px hsl(var(--xft-c-line)/.8);
    --xft-elev-tile-hover:
      0 8px 18px -8px hsl(var(--xft-shadow-ink)/.60),
      0 2px 4px hsl(var(--xft-shadow-ink)/.30);
    --xft-elev-accent:
      inset 0 1px 0 hsl(var(--xft-c-hi)/.30),
      0 6px 14px -6px hsl(var(--xft-c-accent)/.45);
    --xft-focus-ring:
      0 0 0 2px hsl(var(--xft-c-surface-1)),
      0 0 0 4px hsl(var(--xft-c-accent)/.85);
    --xft-focus-soft: 0 0 0 3px hsl(var(--xft-c-accent)/.25);
  }
}
[data-theme="dark"] {
  color-scheme: dark;
  --xft-c-ground: 28 10% 7%;
  --xft-c-surface-1: 28 8% 10%;
  --xft-c-surface-2: 28 7% 13%;
  --xft-c-surface-3: 28 7% 17%;
  --xft-c-overlay: 28 8% 12%;
  --xft-c-scrim: 0 0% 0%;
  --xft-c-line: 28 6% 21%;
  --xft-c-line-strong: 28 6% 30%;
  --xft-c-text: 36 18% 93%;
  --xft-c-text-2: 30 10% 72%;
  --xft-c-text-3: 30 6% 58%;
  --xft-c-accent: 226 90% 68%;
  --xft-c-accent-hover: 226 90% 74%;
  --xft-c-accent-soft: 228 42% 18%;
  --xft-c-accent-line: 228 50% 34%;
  --xft-c-on-accent: 232 60% 10%;
  --xft-c-success: 150 55% 60%;
  --xft-c-success-soft: 150 30% 14%;
  --xft-c-warning: 40 92% 64%;
  --xft-c-warning-soft: 38 40% 15%;
  --xft-c-destructive: 354 85% 68%;
  --xft-c-destructive-soft: 354 40% 16%;
  --xft-c-on-destructive: 356 60% 10%;
  --xft-c-skel: 28 7% 15%;
  --xft-c-skel-hi: 28 7% 22%;
  --xft-c-ph-a: 226 28% 22%;
  --xft-c-ph-b: 14 30% 22%;
  --xft-c-ph-ink: 30 10% 70%;
  --xft-c-hi: 0 0% 100%;
  --xft-c-on-scrim: 0 0% 100%;
  --xft-shadow-ink: 0 0% 0%;
  --xft-elev-0: none;
  --xft-elev-1:
    inset 0 1px 0 hsl(var(--xft-c-hi)/.05),
    0 1px 1px hsl(var(--xft-shadow-ink)/.30),
    0 1px 2px hsl(var(--xft-shadow-ink)/.25);
  --xft-elev-2:
    inset 0 1px 0 hsl(var(--xft-c-hi)/.07),
    0 1px 2px hsl(var(--xft-shadow-ink)/.30),
    0 4px 10px -2px hsl(var(--xft-shadow-ink)/.35),
    0 10px 22px -10px hsl(var(--xft-shadow-ink)/.45);
  --xft-elev-3:
    inset 0 1px 0 hsl(var(--xft-c-hi)/.08),
    0 2px 4px hsl(var(--xft-shadow-ink)/.30),
    0 10px 24px -6px hsl(var(--xft-shadow-ink)/.45),
    0 22px 44px -18px hsl(var(--xft-shadow-ink)/.55);
  --xft-elev-4:
    inset 0 1px 0 hsl(var(--xft-c-hi)/.08),
    0 4px 8px hsl(var(--xft-shadow-ink)/.35),
    0 24px 56px -12px hsl(var(--xft-shadow-ink)/.55),
    0 48px 90px -30px hsl(var(--xft-shadow-ink)/.65);
  --xft-elev-inset:
    inset 0 1px 2px hsl(var(--xft-shadow-ink)/.40),
    inset 0 0 0 1px hsl(var(--xft-c-line)/.8);
  --xft-elev-tile-hover:
    0 8px 18px -8px hsl(var(--xft-shadow-ink)/.60),
    0 2px 4px hsl(var(--xft-shadow-ink)/.30);
  --xft-elev-accent:
    inset 0 1px 0 hsl(var(--xft-c-hi)/.30),
    0 6px 14px -6px hsl(var(--xft-c-accent)/.45);
  --xft-focus-ring:
    0 0 0 2px hsl(var(--xft-c-surface-1)),
    0 0 0 4px hsl(var(--xft-c-accent)/.85);
  --xft-focus-soft: 0 0 0 3px hsl(var(--xft-c-accent)/.25);
}`,
        XFT_FONT_FACE,
        // Lucide icons for CSS pseudo-elements (mask + background = theme colour)
        ':root{--xft-i-refresh:' + iconMask('refresh-cw') + ';--xft-i-alert:' + iconMask('triangle-alert') + '}',
        ...uiCss()
      ].join('');
      document.head.appendChild(st);
    }

    // ---------- boot ----------
    (async function init() {
      if (XFT_PAGE === 'tk') {
        try {
          if (typeof initTikTok === 'function') await initTikTok();
        } catch (err) {
          console.warn('[xf-thread-tools] TikTok init failed: ' + ((err && err.message) || err));
        }
        return;
      }
      if (XFT_PAGE !== 'xf') return;
      injectStyles();
      await cache.init();
      thumbScan(); // warm the thumb-cache LRU table once the DB handle exists
      let savedMeta = await cache.getThreadMeta(threadKey);
      if (savedMeta && cacheMetaStale(savedMeta, EXTRACT_VERSION)) {
        console.warn('[xf-thread-tools] stale cache (' + (savedMeta.extractVersion || 'pre-version') + ' -> ' + EXTRACT_VERSION + ') — refetching thread.');
        await cache.clearThread(threadKey);
        savedMeta = null;
      }
      // hide-bbcode sites: panel content is the OP on page 1 only — never
      // fetch or walk pages 2..N (only page 1 can ever contribute)
      const opOnlySite = hideSiteOpOnly(document);
      const pageCount = opOnlySite ? 1 : getPageCount();
      if (savedMeta) {
        // load complete AND partial caches — partial data stays usable (resume)
        hadSavedCache = true;
        const recs = await cache.getAllPosts(threadKey);
        // thread shrank: records above the live pageCount do not belong to
        // this thread any more — drop them from hub + persisted cache
        const keptRecs = [];
        const droppedRecs = [];
        for (const r of recs) {
          if ((r.pageN || 1) > pageCount) droppedRecs.push(r.postId);
          else keptRecs.push(r);
        }
        for (const r of keptRecs) hub.records.set(r.postId, r);
        if (droppedRecs.length) await cache.removePosts(droppedRecs, threadKey);
        recordsVersion += 1;
        hub.meta = Object.assign({ threadKey: threadKey, pageCount: pageCount, postIds: [], pagesDone: [], fetchedAt: 0, complete: false }, savedMeta);
        hub.meta.threadKey = threadKey;
        hub.meta.pageCount = pageCount;
        hub.meta.extractVersion = EXTRACT_VERSION;
        hub.pagesDone = new Set((savedMeta.pagesDone || []).filter((n) => Number.isFinite(n) && n >= 1 && n <= pageCount));
        // always re-seed the live page: current-page records refresh with the
        // latest extractor (new media forms appear without a full Refresh)
        seedLivePage();
        if (seededPage > 0 && seededPage <= pageCount) hub.pagesDone.add(seededPage);
        const droppedLive = purgeRecordsAbovePage(pageCount);
        // recompute completeness against live pageCount: a saved complete
        // flag must never hide missing pages (thread grew / pagesDone gap)
        const complete = pagesCovered(hub.pagesDone, pageCount);
        hub.meta.complete = complete;
        hub.meta.pagesDone = Array.from(hub.pagesDone).sort((a, b) => a - b);
        hub.meta.postIds = orderedRecords().map((r) => r.postId);
        if (complete && (pageCount === 1 || !hub.meta.fetchedAt)) hub.meta.fetchedAt = Date.now();
        hub.progress = { done: complete ? pageCount : hub.pagesDone.size, total: pageCount };
        const savedPages = (savedMeta.pagesDone || []).slice().sort((a, b) => a - b);
        const changed = savedMeta.pageCount !== pageCount || !!savedMeta.complete !== complete
          || JSON.stringify(savedPages) !== JSON.stringify(hub.meta.pagesDone)
          || droppedRecs.length > 0 || droppedLive.length > 0;
        if (changed || (pageCount === 1 && hub.pagesDone.has(1))) cache.putThreadMeta(hub.meta).catch(() => {});
      } else {
        hadSavedCache = false;
        hub.meta.pageCount = pageCount;
        seedLivePage();
        if (seededPage > 0 && seededPage <= pageCount) hub.pagesDone.add(seededPage);
        purgeRecordsAbovePage(pageCount);
        if (hub.meta.pageCount === 1 && hub.pagesDone.has(1)) {
          // whole single-page thread is already in the live DOM: no fetch needed
          hub.meta.complete = true;
          hub.meta.fetchedAt = Date.now();
          hub.meta.pagesDone = Array.from(hub.pagesDone);
          hub.meta.postIds = orderedRecords().map((r) => r.postId);
          hub.meta.extractVersion = EXTRACT_VERSION;
          cache.putThreadMeta(hub.meta).catch(() => {});
        }
      }
      injectToolbar();
      buildPanel();
      // test-only steering surface (same localhost gate as __XFT_DL_FOR_TESTS)
      if (/^(localhost|127\.)/.test(location.hostname)) {
        window.__XFT_FETCH_FOR_TESTS = {
          hub: hub,
          cache: cache,
          resetThreadRuntime: resetThreadRuntime,
          renderPanelBody: renderPanelBody,
          bumpRecords: () => { recordsVersion += 1; },
          state: () => ({
            recordsVersion: recordsVersion,
            panelAutoFetchDone: panelAutoFetchDone,
            hadSavedCache: hadSavedCache,
            sorterPending: sorterPending,
            currentRun: !!currentRun,
            lastPanelSignature: lastPanelSignature
          })
        };
      }
      applyAnimOverride();
      updateProgressText();
      attachRepliesButtons();
      applySukebeiSetting();
      hideLiveUnlockStart(); // reaction-gated hidden sections on the current page
      // Full-thread auto-fetch is deferred until the panel is first opened
      // (setPanelOpen -> autoFetchOnPanelOpen): visiting a thread issues no
      // script page requests and cannot trip rate limits unless the user
      // actually opens the media drawer.
    })();
