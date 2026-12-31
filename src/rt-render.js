// rt-render: Panel data pipeline: render signature, panelData/collectMediaItems (dedup, album children, badges), renderPanelBody (all tabs, virtualized grid mount, links rows, scroll memory).
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    let lastPanelSignature = '';

    // ---------- media grouping (v0.7.31) ----------
    // layout = ordered render entries for the virtualizer: full-width group
    // headers ({hdr:'main'|'sub', label}) and media rows ({idxs:[item
    // indices]}). 'post' groups by post; 'page'/'user' add a '#pos - author'
    // sub-header per post inside each group. flat = media rows only.
    // Groups are built from the FILTERED item list, so sub-tab switches
    // (All/Image/Video) keep the grouping but drop empty groups.
    // shared preamble for the render pass AND bulk download: ordered records
    // (fetch-frontier filtered), post positions, boilerplate set. The
    // download list must match the grid exactly — one source of truth.
    function panelData() {
      // stale pageN>pageCount records (thread shrank) never render, even if
      // a caller raced a purge
      const pageCount = hub.meta.pageCount || 0;
      const ordered = pageCount > 0
        ? orderedRecords().filter((r) => (r.pageN || 1) <= pageCount)
        : orderedRecords();
      // while a fetch runs, media renders a contiguous page frontier from
      // the direction the sort displays: Default fills 1,2,3… from the top
      // (the live page is seeded instantly but must NOT appear until every
      // earlier page has landed); Sort: Latest fills newest → oldest from
      // the top, so arriving pages append BELOW instead of shifting rows
      let orderedShown = ordered;
      if (hub.fetchRunning) {
        const total = hub.meta.pageCount || 0;
        if (settings.mediaOrder === 'latest') {
          let f = total;
          while (f >= 1 && hub.pagesDone.has(f)) f -= 1;
          orderedShown = ordered.filter((r) => r.pageN > f);
        } else {
          let f = 0;
          while (hub.pagesDone.has(f + 1)) f += 1;
          orderedShown = ordered.filter((r) => r.pageN <= f);
        }
      }
      // hide-bbcode sites: panel content (media, links, downloads) comes from
      // the original post only — comments stay cached for the sorter
      if (hideSiteOpOnly(document)) orderedShown = orderedShown.filter(hideIsOpRecord);
      const posMap = new Map(ordered.map((r, i) => [r.postId, i + 1]));
      // signature/"sent via app" boilerplate: URLs recurring across >=3
      // distinct authors — filtered at render so stale caches heal without Refresh
      const boiler = boilerplateUrls(ordered, 3);
      return { ordered: ordered, orderedShown: orderedShown, posMap: posMap, boiler: boiler };
    }
    // media items for the active sub-tab + per-kind counts
    function collectMediaItems(d) {
      const all = [];
      // stale caches (pre-0.7.9) hold 1×1 data-URI placeholders alongside
      // their real URLs — dropped here so cached threads heal without a
      // Refresh; smilies and signature/footer boilerplate are filtered the
      // same way (all inside keep()).
      // ord = position in the RAW unfiltered stream (kept for diagnostics;
      // rows pack sequentially and reconcile by URL, so nothing keys on it).
      let raw = 0;
      const keep = (u) => {
        const s2 = String(u || '');
        return !!s2 && !/^(data|blob):/i.test(s2) && !isSmilieUrl(s2) && !d.boiler.has(s2)
          && !tinyMediaUrls.has(s2) && !brokenMediaUrls.has(s2);
      };
      for (const r of d.orderedShown) {
        const push = (list, kind) => {
          for (const url of (list || [])) {
            // inline attachment <video> tags carry no poster and no unfurl card — the
            // attachment server's sibling /data/attachments/ thumb (same id+hash) is
            // the only preview source; miss shapes return '' and tiles stay bare
            if (keep(url)) all.push({ r: r, url: String(url || ''), pos: d.posMap.get(r.postId) || 0, kind: kind, poster: kind === 'video' ? ((r.posters || {})[String(url)]) || derivedVideoPoster(String(url)) : '', ord: raw });
            raw++;
          }
        };
        push(r.images, 'image');
        push(r.videos, 'video');
        push(r.embeds, 'embed');
        // album links surface as their own tile (All tab); children join the
        // grid as normal items tagged with their album once expanded
        for (const a of (r.albums || [])) {
          // resolved-empty albums (0.26) drop out of the grid entirely —
          // the "album…" placeholder tile was eternal noise
          if (keep(a) && !albumEmpty(a)) all.push({ r: r, url: String(a || ''), pos: d.posMap.get(r.postId) || 0, kind: 'album', ord: raw });
          raw++;
        }
      }
      // expanded album children — appended AFTER the direct pass so a child
      // can be deduped against a direct link from ANY record, not just
      // earlier ones. Children carry the album's record (group + jump work)
      // and the album marker for the badge.
      const directUrls = new Set();
      const pageIds = new Set(); // item-page ids of embedded images (/img/<id> wrappers)
      for (const r of d.orderedShown) {
        for (const url of (r.images || []).concat(r.videos || []).concat(r.embeds || [])) directUrls.add(String(url || ''));
        for (const p of Object.values(r.imgPages || {})) {
          const m = String(p || '').match(/\/([A-Za-z0-9_-]{3,64})$/);
          if (m) pageIds.add(m[1]);
        }
      }
      const childSeen = new Set();
      for (const r of d.orderedShown) {
        for (const a of (r.albums || [])) {
          const kids = albumChildren.get(a);
          if (!kids) continue;
          for (const c of kids) {
            if (!c || !keep(c.url) || directUrls.has(c.url) || childSeen.has(c.url)) continue;
            // an embedded medium copy of the same image already holds this
            // slot (its landing page id matches the child's pageId) — the
            // existing item's HQ chain upgrades it to the original
            if (c.pageId && pageIds.has(c.pageId)) continue;
            childSeen.add(c.url);
            all.push({ r: r, url: String(c.url || ''), pos: d.posMap.get(r.postId) || 0, kind: c.kind === 'video' ? 'video' : 'image', album: String(a || ''), thumb: c.thumb || '', ord: raw });
            raw++;
          }
        }
      }
      // embeds are videos hosted elsewhere — they count under the Video tab
      const mediaCounts = { all: all.length, image: 0, video: 0, album: 0, albums: 0 };
      const albumContainers = new Set();
      for (const it of all) {
        if (it.kind === 'album') { albumContainers.add(it.url); continue; } // the album PAGE tile is navigation, not media
        mediaCounts[it.kind === 'embed' ? 'video' : it.kind] += 1;
        if (it.album) { mediaCounts.album += 1; albumContainers.add(it.album); } // expanded album children (Album sub-tab)
      }
      // badge shows ALBUM COUNT (0.26.3): distinct containers — a tile and
      // its expanded children share one number; `album` (children) still
      // feeds the Download-empty gate
      mediaCounts.albums = albumContainers.size;
      const items = panelSubTab === 'all' ? all
        : panelSubTab === 'album' ? all.filter((it) => it.album)
        : all.filter((it) => it.kind === panelSubTab || (panelSubTab === 'video' && it.kind === 'embed'));
      // user-facing order (default / latest / reaction count) applies to the filtered
      // list AFTER counting — ord still stamps the RAW stream position and
      // row identity reconciles by URL, so reordering breaks nothing. The
      // download list and viewer derive from this same list: one sort, one
      // source of truth. Group modes consume the sorted stream: groups keep
      // their own keying, ordered by first appearance in sorted order.
      return { all: all, items: orderItems(items, settings.mediaOrder), mediaCounts: mediaCounts };
    }

    // count-only fast path for fetch ticks while the grid rebuild is held:
    // the item counter + sub-tab counts climb live without touching grid DOM
    // (collectMediaItems is pure CPU ~1-2ms at 1500 items; the mount +
    // replaceChildren + cell-build work is what the gate exists to defer)
    let countsQueued = false;
    // clipboard write with a visible receipt: GM first (no permission
    // prompt), the async Clipboard API second. The button shows the result
    // for a moment, then returns to its label.
    function copyToClipboard(text, btn) {
      return () => {
        const done = (ok) => {
          const old = btn.ui().label; // the component's current label
          btn.ui({ label: ok ? 'Copied' : 'Copy failed', disabled: true });
          setTimeout(() => { btn.ui({ label: old, disabled: false }); }, 1200);
        };
        try {
          if (typeof GM_setClipboard === 'function') { GM_setClipboard(text, 'text'); done(true); return; }
        } catch (e) { /* fall through to the Clipboard API */ }
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(() => done(true), () => done(false));
            return;
          }
        } catch (e) { /* fall through */ }
        done(false);
      };
    }

    // empty-state sentence per sub-tab ('No alls in this thread' leaked the id)
    function emptyMediaText(sub) {
      const w = SUB_TAB_WORDS[sub];
      return w ? w.empty : 'Nothing found yet.';
    }

    function scheduleCountsOnly() {
      if (countsQueued || !panelIsOpen() || panelTab !== 'media') return;
      countsQueued = true;
      requestAnimationFrame(() => {
        countsQueued = false;
        if (!panelIsOpen() || panelTab !== 'media') return;
        const m = collectMediaItems(panelData());
        if (m.mediaCounts) updateSubTabCounts(m.mediaCounts, m.items.length); // null on the Links tab
      });
    }

    function currentLinksList() {
      const pd = panelData();
      const items = [];
      let lord = 0;
      for (const r of pd.orderedShown) {
        for (const url of r.links) {
          if (pd.boiler.has(url)) continue;
          items.push({ r: r, url: url, pos: pd.posMap.get(r.postId) || 0, kind: 'link', ord: lord++ });
        }
      }
      return applyLinkFilters(orderItems(items, settings.mediaOrder), {
        query: linkSearchEl ? linkSearchEl.value : '',
        users: linkUserSel,
        domains: linkDomainSel
      });
    }
    function currentMediaFilter() {
      return { query: mediaSearchEl ? mediaSearchEl.value : '', users: mediaUserSel, hosts: mediaHostSel };
    }
    function applyCurrentMediaFilters(items) {
      return applyMediaFilters(items, currentMediaFilter());
    }
    function mediaFilterNarrowed() {
      return !!((mediaSearchEl && mediaSearchEl.value.trim()) || mediaUserSel || mediaHostSel);
    }

    function renderPanelBody() {
      if (!panelIsOpen() || !panelBodyEl) return;
      if (panelTab === 'ai') { renderAiTab(); return; }
      const pd = panelData();
      const boiler = pd.boiler;
      let items = [];
      let filtered = [];
      let mediaCounts = null;
      if (panelTab === 'media') {
        const m = collectMediaItems(pd);
        mediaCounts = m.mediaCounts;
        // a retired or re-filtered item leaves the selection with its URL:
        // the count label and the job list never carry a stale one
        if (selectedUrls.size) {
          const live = new Set(m.all.map((it) => it.url));
          for (const u of Array.from(selectedUrls)) if (!live.has(u)) selectedUrls.delete(u);
        }
        const narrowed = mediaFilterNarrowed();
        items = narrowed ? applyCurrentMediaFilters(m.items) : m.items;
        mediaCounts._raw = m.items.length;
        // the Album tab lists CHILDREN — no album tile renders here to
        // trigger expansion, so ask directly (ensureAlbum's inflight and
        // cooldown guards make repeat renders free)
        if (panelSubTab === 'album') {
          for (const r of pd.orderedShown) for (const a of (r.albums || [])) ensureAlbum(String(a || ''));
        }
        // album tiles open the host page in a tab, not the viewer — the
        // viewer walks media only; children are ordinary viewer items
        updateSubTabCounts(mediaCounts, m.items.length, items.length); // count text needs the final item list
        viewerItems = items.filter((it) => it.kind !== 'album').map((it) => ({ kind: it.kind, url: it.url, postId: it.r.postId, pos: it.pos, author: it.r.author, page: (it.r.imgPages || {})[it.url] || '', album: it.album || '', thumb: it.thumb || '', poster: it.poster || '' }));
      } else {
        let lord = 0; // explicit raw-stream position: orderItems' tie-break stays total here too (no NaN→+0 reliance on sort stability)
        for (const r of pd.orderedShown) {
          for (const url of r.links) if (!boiler.has(url)) items.push({ r: r, url: url, pos: pd.posMap.get(r.postId) || 0, kind: 'link', ord: lord++ });
        }
        // ONE sort control governs both tabs: links rows follow the same
        // page / reaction order as the media grid (filters preserve order)
        filtered = applyLinkFilters(orderItems(items, settings.mediaOrder), {
          query: linkSearchEl ? linkSearchEl.value : '',
          users: linkUserSel,
          domains: linkDomainSel
        });
      }
      // skip rebuild when nothing changed — background fetch progress ticks
      // must not churn the grid or reset the user's scroll position
      // (sub-tab + search + filter selections are part of the signature; so
      // is the note line — a stop/complete transition must re-render it even
      // when the data signature itself did not change)
      const noteSig = (hub.hideReactionNote ? 'h' : '')
        + ((hub.capNotice || cache.stopPersist) ? 'k' : '')
        + ':' + (hub.partialNotice ? 'p:' + hub.partialWhy
        : (!hub.fetchRunning && !hub.meta.complete && hub.records.size > 0) ? 'i:' + hub.pagesDone.size + '/' + hub.meta.pageCount : 'c');
      const sig = panelTab + ':' + panelSubTab + ':' + settings.mediaGroup + ':' + rowLimit + ':' + noteSig + ':rv' + recordsVersion + ':' + JSON.stringify([
        linkSearchEl ? linkSearchEl.value : '',
        linkUserSel ? Array.from(linkUserSel).sort() : null,
        linkDomainSel ? Array.from(linkDomainSel).sort() : null,
        mediaSearchEl ? mediaSearchEl.value : '',
        mediaUserSel ? Array.from(mediaUserSel).sort() : null,
        mediaHostSel ? Array.from(mediaHostSel).sort() : null,
        items.length,
        panelTab === 'media' ? 0 : items.length ? items[items.length - 1].r.postId : 0
      ]);
      if (sig === lastPanelSignature) { if (mediaCounts) updateSubTabCounts(mediaCounts, mediaCounts._raw !== undefined ? mediaCounts._raw : items.length, items.length); return; }
      lastPanelSignature = sig;
      // clearVRows stashed the pre-collapse position — prefer it over the
      // now-clamped live scrollTop. A VIEW switch (tab/sub-tab/group) instead
      // restores the position the user left the NEW view at — each list owns
      // its own scroll; it must not inherit the outgoing view's offset.
      const keepScroll = vScrollKeep !== null ? vScrollKeep : panelBodyEl.scrollTop;
      vScrollKeep = null;
      const viewChanged = viewKey() !== lastRenderedView;
      lastRenderedView = viewKey();
      let scrollTarget = viewChanged ? (scrollMemory[viewKey()] || 0) : keepScroll;
      // removal rebuilds (retirement waves) drop entries above the viewport
      // and re-chunk everything under them — anchor the first VISIBLE entry
      // by CONTENT (row: first cell URL; header: sig) plus its pixel offset
      // from the viewport top. Content survives re-chunking and pooling;
      // elements do not.
      let anchorInfo = null;
      let pendingMount = null;
      if (!viewChanged && panelTab === 'media' && vMetrics && vLayout.length) {
        const st0 = panelBodyEl.scrollTop;
        const f0 = windowRange(vMetrics.top, vMetrics.h, st0, st0 + (panelBodyEl.clientHeight || 1))[0];
        const en0 = vLayout[f0];
        if (en0) {
          const rel = st0 - vMetrics.top[f0];
          if (en0.idxs) {
            const it0 = gridItems[en0.idxs[0]];
            anchorInfo = { url: it0 && it0.url, rel: rel, prevTotal: vMetrics.total, st: st0 };
          } else {
            anchorInfo = { headSig: en0.sig, rel: rel, prevTotal: vMetrics.total, st: st0 };
          }
        }
      }
      if (panelTab !== 'media') { // media count text is written by updateSubTabCounts (album wording)
        panelCountEl.ui({ value: panelTab === 'links' && filtered.length !== items.length
          ? filtered.length + '/' + items.length + ' items'
          : items.length + ' items' });
      }
      // build the new body OFF to the side — the old content must stay
      // mounted while building: wiping first (`textContent=''`) collapses the
      // height to 0 for a frame, the browser clamps scrollTop, and the
      // restore then fights the user's active scrolling. replaceChildren
      // swaps in ONE mutation and the scroll survives natively.
      const frag = document.createDocumentFragment();
      // stash the live media window into the pool BEFORE any body swap —
      // replaceChildren discards (and GCs) the attached rows and their
      // decoded imgs; pooled, the next mount re-attaches them as-is
      if (vAttached.length) {
        for (const a of vAttached) poolPut(a.sig, a.el);
        vAttached = [];
        vRange = { first: -1, last: -1, version: -1 };
      }
      if (panelTab === 'media') {
        gridItems = items;
        const vrows = uiEl({ tag: 'div', className: 'xft-vrows' });
        frag.appendChild(vrows);
        // the mount runs AFTER replaceChildren — the spacer must be in the
        // live DOM to probe real row/header heights (one synchronous pass)
        if (items.length) pendingMount = { vrows: vrows, layout: buildMediaLayout(items, panelSubTab === 'album' ? 'album' : settings.mediaGroup, albumLabelFor) };
      } else {
        // grouped rows: the post label ([#pos] author) renders once per post
        // in a fixed-width first column; the post's links stack beneath it
        const groups = groupLinkItems(filtered);
        const max = Math.min(filtered.length, rowLimit);
        let n = 0;
        for (const g of groups) {
          if (n >= max) break;
          for (let i = 0; i < g.urls.length && n < max; i++, n++) {
            // the first row of a post carries the post label cell (its click
            // jumps to the post); every row is a uiLinkRow (0.37.0): the
            // site's favicon (nothing when it fails — the row reads fine
            // without it) and a copy button whose handler needs the button
            // itself (the event's currentTarget)
            let note = null, spacer = true; // not the post's first row: an empty label cell keeps the grid's first column
            if (i === 0) {
              spacer = false;
              const labelText = '[#' + g.pos + '] ' + (g.r.author || '?');
              note = uiEl({ tag: 'div', className: 'xft-lcell-label', attrs: { title: labelText + ' — ' + g.urls.length + ' link(s) — jump to post' }, children: labelText });
              note.addEventListener('click', () => jumpTo(g.r.postId));
            }
            const href = g.urls[i];
            frag.appendChild(uiLinkRow({
              icon: faviconSrcFor(href), // null for an unparsable link
              href: href,
              label: href,
              note: note,
              spacer: spacer,
              title: href,
              onCopy: (e) => copyToClipboard(href, e.currentTarget)()
            }));
          }
        }
        if (!filtered.length && items.length) frag.appendChild(uiEmpty({ message: 'No links match your search or filters.' }));
      }
      if (!items.length) {
        const mediaNarrowedEmpty = panelTab === 'media' && mediaFilterNarrowed();
        frag.appendChild(uiEmpty({ busy: hub.fetchRunning, message: hub.fetchRunning
          ? 'Fetching…'
          : (mediaNarrowedEmpty ? 'No media match your search or filters.'
            : (mediaCounts && mediaCounts.all > 0 ? emptyMediaText(panelSubTab) : 'Nothing found yet.')) }));
      }
      panelBodyEl.replaceChildren(frag);
      if (pendingMount) {
        // spacer height is EXACT (computed from probed uniform heights), so
        // one direct scrollTop set restores the anchor / view target — no
        // estimate settling, no clamp fights
        mountVirtualGrid(pendingMount.vrows, pendingMount.layout, anchorInfo, scrollTarget);
      } else {
        vRowsEl = null;
        if (panelTab !== 'media' && scrollTarget) {
          programmaticScrollAt = performance.now();
          panelBodyEl.scrollTop = Math.min(scrollTarget, panelBodyEl.scrollHeight - panelBodyEl.clientHeight);
        }
      }
      // auto-load replaces the old Show-more button: a sentinel at the list
      // end extends rowLimit when scrolled into view (media grid renders
      // everything up front — capping is Links-only)
      if (linksObserver) linksObserver.disconnect();
      if (panelTab === 'links' && filtered.length > rowLimit) {
        if (!linksObserver) {
          linksObserver = new IntersectionObserver(() => {
            rowLimit += settings.rowCap;
            renderPanelBody();
          }, { root: panelBodyEl, rootMargin: '600px' });
        }
        if (!linksSentinel || !linksSentinel.isConnected) {
          linksSentinel = uiEl({ tag: 'div', className: 'xft-sentinel' });
        }
        panelBodyEl.appendChild(linksSentinel);
        linksObserver.observe(linksSentinel);
      }
      const notes = [];
      if (hub.hideReactionNote) notes.push('A required reaction was left active on a post (the site does not allow removing reactions).');
      if (hub.capNotice || cache.stopPersist) notes.push('Cache cap reached — new data kept in memory only (not persisted).');
      if (hub.partialNotice) notes.push('Fetch stopped early — list is partial' + (hub.partialWhy ? ' (' + hub.partialWhy + ')' : '') + '. Press Resume to continue from where it stopped.');
      // partialNotice is runtime-only; a REVISITED thread (cached partial from
      // an earlier session) must not look complete — meta.complete is
      // persisted, so derive the notice from it. Covers boot-with-cache (no
      // auto-refetch by design) and autoFetch-off browsing.
      else if (!hub.fetchRunning && !hub.meta.complete && hub.records.size > 0) {
        const have = hub.pagesDone.size || (hub.meta.pagesDone || []).length;
        notes.push('List is partial (' + have + '/' + hub.meta.pageCount + ' pages cached). Press Resume to fetch the rest.');
      }
      noteEl.ui({ hidden: !notes.length, children: notes.join(' ') });
    }

    // Invalidate any in-flight live hide-unlock cycle: bump the generation
    // (rt-hide checks it before every POST/cache/DOM write) and drop the run
    // handle so a new cycle can start cleanly after a reset.
    function invalidateLiveHideUnlock() {
      hideUnlockGen += 1;
      liveHiddenRun = null;
    }

    // Runtime-only reset used after a cache clear (SPEC-02): drop every
    // in-memory record/meta/notice, recycle the virtualized grid and scroll
    // state, allow the next drawer open to decide auto-fetch again, and
    // re-seed the live page so the panel immediately reflects the thread.
    function resetThreadRuntime() {
      // in-flight side effects must not repopulate the just-cleared cache or
      // race the fresh state: stop live hide-unlock + abort any active fetch
      invalidateLiveHideUnlock();
      if (hub.abortRef) {
        try { hub.abortRef.aborted = true; } catch (e) {}
      }
      hub.abortRef = null;
      hub.fetchRunning = false;
      currentRun = null;
      hub.records.clear();
      const pageCount = hideSiteOpOnly(document) ? 1 : getPageCount();
      hub.meta = { threadKey: threadKey, pageCount: pageCount, extractVersion: EXTRACT_VERSION, postIds: [], fetchedAt: 0, complete: false };
      hub.pagesDone = new Set();
      hub.progress = { done: 0, total: pageCount };
      hub.partialNotice = false;
      hub.partialWhy = '';
      hub.hideReactionNote = false;
      hub.capNotice = false;
      hub.orderRestart = false;
      hub.fetchNewestFirst = false;
      recordsVersion += 1;
      posMap = null;
      posMapVersion = -1;
      sorterPending = false;
      seededPage = -1;
      panelAutoFetchDone = false;
      hadSavedCache = false;
      cache.stopPersist = false;
      lastPanelSignature = '';
      clearVRows();
      vScrollKeep = null;
      for (const k of Object.keys(scrollMemory)) delete scrollMemory[k];
      lastRenderedView = null;
      lastUserScrollAt = 0;
      programmaticScrollAt = 0;
      if (panelBodyEl) panelBodyEl.scrollTop = 0;
      gridItems = [];
      viewerItems = [];
      clearSelection();
      // re-seed the live page in memory ONLY: the cache was just cleared, so
      // reset must not write the live records/meta back into IndexedDB
      seededPage = getCurrentPage();
      if (seededPage >= 1 && seededPage <= pageCount) {
        const liveRecs = extractPostsFromDoc(document, seededPage);
        for (const r of liveRecs) hub.records.set(r.postId, r);
        recordsVersion += 1;
        hub.pagesDone.add(seededPage);
      }
      if (pageCount === 1 && hub.pagesDone.has(1)) {
        hub.meta.complete = true;
        hub.meta.fetchedAt = Date.now();
        hub.meta.pagesDone = Array.from(hub.pagesDone);
        hub.meta.postIds = orderedRecords().map((r) => r.postId);
      }
      hub.progress = { done: hub.meta.complete ? hub.meta.pageCount : hub.pagesDone.size, total: hub.meta.pageCount };
      updateProgressText();
      renderPanelBody();
    }


