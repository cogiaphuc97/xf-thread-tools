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
      // Design system: shadcn/ui's token set (zinc palette, HSL custom
      // properties, --radius scale) ported to plain CSS. Everything is
      // scoped with the --xft-* prefix so the host page is untouched;
      // component classes consume tokens only — never raw colors. The rules
      // themselves live in src/ui/rt-uicss.js (uiCss(), spread: a nested array
      // would be joined with commas and corrupt the sheet).
      const st = document.createElement('style');
      st.textContent = [
        ':root{',
        '--xft-bg:0 0% 100%;--xft-fg:240 10% 3.9%;--xft-card:0 0% 100%;--xft-popover:0 0% 100%;',
        '--xft-muted:240 4.8% 95.9%;--xft-muted-fg:240 3.8% 46.1%;',
        '--xft-primary:240 5.9% 10%;--xft-primary-fg:0 0% 98%;',
        '--xft-secondary:240 4.8% 95.9%;--xft-secondary-fg:240 5.9% 10%;',
        '--xft-accent:240 4.8% 95.9%;--xft-accent-fg:240 5.9% 10%;',
        '--xft-destructive:0 84.2% 60.2%;--xft-border:240 5.9% 90%;--xft-input:240 5.9% 90%;--xft-ring:240 5.9% 10%;',
        '--xft-radius:0.5rem;--xft-font:' + XFT_FONT + ';',
        '}',
        XFT_FONT_FACE,
        '@media (prefers-color-scheme:dark){:root{',
        '--xft-bg:240 10% 3.9%;--xft-fg:0 0% 98%;--xft-card:240 10% 3.9%;--xft-popover:240 10% 3.9%;',
        '--xft-muted:240 3.7% 15.9%;--xft-muted-fg:240 5% 64.9%;',
        '--xft-primary:0 0% 98%;--xft-primary-fg:240 5.9% 10%;',
        '--xft-secondary:240 3.7% 15.9%;--xft-secondary-fg:0 0% 98%;',
        '--xft-accent:240 3.7% 15.9%;--xft-accent-fg:0 0% 98%;',
        '--xft-destructive:0 62.8% 50.6%;--xft-border:240 3.7% 15.9%;--xft-input:240 3.7% 15.9%;--xft-ring:240 4.9% 83.9%;',
        '}}',
        // Lucide icons for CSS pseudo-elements (mask + background = theme colour)
        ':root{--xft-i-refresh:' + iconMask('refresh-cw') + ';--xft-i-alert:' + iconMask('triangle-alert') + '}',
        ...uiCss()
      ].join('');
      document.head.appendChild(st);
    }

    // ---------- boot ----------
    (async function init() {
      injectStyles();
      await cache.init();
      thumbScan(); // warm the thumb-cache LRU table once the DB handle exists
      const savedMeta = await cache.getThreadMeta(threadKey);
      if (savedMeta) {
        // load complete AND partial caches — partial data stays usable (resume)
        const recs = await cache.getAllPosts(threadKey);
        for (const r of recs) hub.records.set(r.postId, r);
        recordsVersion += 1;
        hub.meta = Object.assign({ threadKey: threadKey, pageCount: getPageCount(), postIds: [], pagesDone: [], fetchedAt: 0, complete: false }, savedMeta);
        hub.meta.pageCount = Math.max(hub.meta.pageCount, getPageCount());
        hub.pagesDone = new Set(savedMeta.pagesDone || []);
        // always re-seed the live page: current-page records refresh with the
        // latest extractor (new media forms appear without a full Refresh)
        seedLivePage();
        if (seededPage > 0) hub.pagesDone.add(seededPage);
        hub.progress = { done: hub.meta.complete ? hub.meta.pageCount : hub.pagesDone.size, total: hub.meta.pageCount };
        if (hub.meta.pageCount === 1 && hub.pagesDone.has(1)) {
          hub.meta.complete = true;
          hub.meta.fetchedAt = Date.now();
          hub.meta.postIds = orderedRecords().map((r) => r.postId);
          hub.meta.pagesDone = Array.from(hub.pagesDone);
          cache.putThreadMeta(hub.meta).catch(() => {});
        }
      } else {
        seedLivePage();
        if (hub.meta.pageCount === 1 && seededPage === 1) {
          // whole single-page thread is already in the live DOM: no fetch needed
          hub.meta.complete = true;
          hub.meta.fetchedAt = Date.now();
          hub.meta.pagesDone = Array.from(hub.pagesDone);
          hub.meta.postIds = orderedRecords().map((r) => r.postId);
          cache.putThreadMeta(hub.meta).catch(() => {});
        }
      }
      injectToolbar();
      buildPanel();
      applyAnimOverride();
      updateProgressText();
      attachRepliesButtons();
      applySukebeiSetting();
      // background full-thread fetch: starts on page load, resumes partials,
      // never waits for the user to open the panel (setting: autoFetch)
      if (settings.autoFetch && !hub.meta.complete && !currentRun) {
        currentRun = runFetch(false).catch(() => {}).then(() => { currentRun = null; });
      }
    })();
