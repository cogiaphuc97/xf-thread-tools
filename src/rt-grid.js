// rt-grid: Panel element handles, virtualizer (pool, sig rows, reconcile, renderSlice, mount, clearVRows), tiny/broken media state, pop suppress + broken-rerender debounce. NOTE: 'panel' here is the first `let panel` handle declaration; fragment spans through scheduleBrokenRerender.
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    // ---------- step 8: media panel ----------
    let panel = null;
    let progressEl = null;
    let progressSpinEl = null, progressTextEl = null; // the fetch indicator inside progressEl (a uiSpinner + a uiText, 0.38.0)
    let panelBodyEl = null;
    let panelJumpsHidden = false; // AI tab: both jump buttons hide (its chat keeps its own scroll)
    let panelJumpTopHide = true, panelJumpBottomHide = false; // 400px rule, as last computed on scroll
    let panelJumpTop = null;   // 'Go to top' — hidden until the body has scrolled
    let panelJumpBottom = null; // 'Go to bottom' — hidden within 400px of the list end
    let panelCountEl = null;
    let panelCancelBtn = null;
    let panelRefreshBtn = null;
    let panelResumeBtn = null;
    let noteEl = null;
    // Links-tab auto-load: sentinel div observed at the end of the list —
    // reaching it extends rowLimit, so there is no "Show more" button
    let linksSentinel = null;
    let linksObserver = null;
    // ---------- virtualized media grid (v0.8.0) ----------
    // Windowed rendering: a spacer (.xft-vrows) of EXACT computed height
    // carries only the entries near the viewport, absolutely positioned at
    // their math-derived y (layoutMetrics/windowRange, pure). Window
    // membership is derived SYNCHRONOUSLY from scrollTop in the scroll
    // handler — there is NO IntersectionObserver on the correctness path
    // (the pre-0.7.45 virtualizer's IO refills missed rows during flings:
    // the missing/vanished-preview bug class). Rows recycle through a
    // CONTENT-keyed pool: sig = first-url + len, so a pool hit IS the right
    // content (position never implies content — the wrong-preview class),
    // and rows re-chunked by a retirement wave recycle by URL overlap +
    // reconcileRowCells so surviving imgs never refetch (0.7.47 fix kept).
    const vPool = new Map();      // sig -> detached row el (insertion order = LRU)
    const vUrlIndex = new Map();  // cell url -> pool sig (URL-overlap recycle)
    const VPOOL_MAX = 360;        // detached rows kept: bounded DOM + decoded memory (thumbs are capped ≤512px since 0.20.0, so rows are cheap)
    const V_OVER_ABOVE = 900;     // px rendered above the viewport
    const V_OVER_BELOW = 1400;    // px rendered below (≈ the old IO margin)
    const V_GAP = 6;
    let vLayout = [];             // current entries, each stamped with .sig
    let vMetrics = null;          // layoutMetrics() of vLayout
    let vRowsEl = null;           // the spacer element (position:relative)
    let vAttached = [];           // [{sig, el}] — the rendered window, DOM order
    let vRange = { first: -1, last: -1, version: -1 };
    let vVersion = 0;             // bumped on every relayout
    let vRowH = 140;              // measured per mount (uniform for all rows)
    let vHeadH = 30, vSubH = 24;  // probed per mount (CSS-fixed)
    let gridItems = [];           // current render's item list
    let sliceQueued = false;
    function queueRenderSlice() {
      if (sliceQueued) return;
      sliceQueued = true;
      requestAnimationFrame(() => { sliceQueued = false; renderSlice(); });
    }
    function poolCleanUrls(sig, el) {
      if (!el.classList || !el.classList.contains('xft-vrow')) return;
      for (const c of el.children) {
        if (c.dataset && c.dataset.xftUrl && vUrlIndex.get(c.dataset.xftUrl) === sig) vUrlIndex.delete(c.dataset.xftUrl);
      }
    }
    function poolTake(sig) {
      const el = vPool.get(sig);
      if (!el) return null;
      vPool.delete(sig);
      poolCleanUrls(sig, el);
      return el;
    }
    function poolPut(sig, el) {
      vPool.delete(sig);
      vPool.set(sig, el); // (re)insert at the LRU end
      if (el.classList.contains('xft-vrow')) {
        for (const c of el.children) if (c.dataset && c.dataset.xftUrl) vUrlIndex.set(c.dataset.xftUrl, sig);
      }
      while (vPool.size > VPOOL_MAX) { // evict oldest
        const old = vPool.keys().next().value;
        const oldEl = vPool.get(old);
        poolCleanUrls(old, oldEl);
        oldEl.remove();
        vPool.delete(old);
      }
    }
    // one grid cell (media el + label + badge + click-to-view). Used by both
    // the lazy fill and the removal reconciler.
    function buildMediaCell(it) {
      // album tile identification (0.42.0): the host chip and the caption
      // (post number + album name) are built from the same facts as the
      // tooltip, so they are computed before the frame (attrs are creation-time)
      const isAlbumTile = it.kind === 'album';
      const host = isAlbumTile ? (extractDomain(it.url) || '?') : '';
      const albumName = isAlbumTile ? albumDisplayName(it.url, albumMeta.get(it.url)) : '';
      // the tile is a uiMediaFrame (0.37.0): its loading / stalled / broken
      // state is patched through ui(), the class stays on the cell itself
      const cell = uiMediaFrame({
        className: 'xft-cell' + (isAlbumTile ? ' xft-album' : ''),
        attrs: { 'data-xft-url': it.url, title: isAlbumTile
          ? '[#' + it.pos + '] ' + (it.r.author || '?') + ' — ' + host + ' · ' + albumName + ' — open'
          : '[#' + it.pos + '] ' + (it.r.author || '?') + ' — open' }
      });
      // album tile: the link itself, not a viewer item — click opens the
      // album page. The face always names the host (chip: favicon + host,
      // the letter when the favicon fails) and shows ONE real state instead
      // of the old eternal "album…": a spinner while the expansion runs,
      // "N files" once it lands, "Couldn't load" + Retry when it failed
      // (or is waiting out the retry cooldown). The caption is the album
      // (post number + name: page/API title, the URL slug until then); the
      // author lives in the tooltip.
      if (isAlbumTile) {
        const url0 = it.url;
        const chip = uiEl({ tag: 'div', className: 'xft-album-host', children: [
          uiIconBox({ src: faviconSrcFor(url0), fallback: hostLetterFor(url0), size: 12, className: 'xft-lico xft-iconbox' }),
          uiText({ value: host })
        ] });
        const cntText = uiText({ value: '' });
        const cnt = uiEl({ tag: 'div', className: 'xft-album-count', children: cntText, attrs: { hidden: '' } });
        const spin = uiSpinner({ label: 'Loading album' });
        const fail = uiEl({ tag: 'div', className: 'xft-album-fail', attrs: { hidden: '' }, children: [
          uiText({ value: "Couldn't load" }),
          uiButton({ label: 'Retry', icon: 'refresh-cw', variant: 'ghost', size: 'sm', title: 'Try this album again', onClick: (e) => {
            e.stopPropagation();
            paint('loading', 0);
            retryAlbum(url0);
            // re-register on the fresh inflight so a successful retry paints THIS tile
            ensureAlbum(url0, apply);
          } })
        ] });
        // resolved-empty is its own state: no error copy, no Retry button
        const empty = uiEl({ tag: 'div', className: 'xft-album-empty', attrs: { hidden: '' }, children: [
          uiText({ value: 'No files' })
        ] });
        const tile = uiEl({ tag: 'div', className: 'xft-vtile xft-album-tile', children: [chip, cnt, spin, fail, empty] });
        const label = uiText({ className: 'xft-cell-label', value: '#' + it.pos + ' ' + albumName });
        cell.append(tile, label);
        const paint = (st, n) => { // 'loading' | 'ok' | 'failed' | 'empty'
          spin.ui({ hidden: st !== 'loading' });
          cnt.ui({ attrs: { hidden: st === 'ok' ? null : '' } });
          if (st === 'ok' && cntText.ui().value !== n + ' files') cntText.ui({ value: n + ' files' });
          fail.ui({ attrs: { hidden: st === 'failed' ? null : '' } });
          empty.ui({ attrs: { hidden: st === 'empty' ? null : '' } });
        };
        const apply = (ch) => {
          const st = albumResultState(ch);
          paint(st, st === 'ok' ? ch.length : 0);
        };
        paint('loading');
        cell.addEventListener('click', () => { try { window.open(url0, '_blank', 'noopener'); } catch (e) {} });
        // the callback always fires (cache hit, cooldown and failure answer
        // synchronously; an expansion in flight queues it). No isConnected
        // guard: a cell is built BEFORE it is attached, so a synchronous
        // answer must paint a detached cell or it stays on the spinner for
        // good (the 0.42.0 probe caught exactly that). [] (resolved-empty)
        // paints the empty state; null (failure) keeps "Couldn't load" + Retry.
        ensureAlbum(url0, apply);
        return cell;
      }
      const isVideo = it.kind === 'video' || it.kind === 'embed';
      // album children with a known thumbnail display it directly — no per-
      // file page fetch for the tile (the album page already carried it)
      let thumb = null;
      if (it.album && it.thumb) {
        thumb = uiEl({ tag: 'div', className: 'xft-vtile' });
        attachTilePoster(thumb, it.thumb);
      } else if (it.album && !IMG_EXT_RE.test(it.url) && !VID_EXT_RE.test(it.url)) {
        // page-shaped album child with NO thumb (0.27 bunkr window.albumFiles
        // children: /f/<slug> landing pages, the album page no longer ships
        // thumbs): the url is a page, never media bytes — hand it to the same
        // styled-tile + og:image poster flow page-backed videos use, instead
        // of an <img> whose src is HTML (doomed thumb-cache fetch, error
        // dance, then a full-res swap). Viewer/downloads keep their own /f/
        // resolution paths.
        thumb = uiEl({ tag: 'div', className: 'xft-vtile' });
        ensureEmbedPoster(it.url, (p) => setTimeout(() => attachTilePoster(thumb, p), 0));
      } else {
        thumb = uiMedia({ kind: it.kind, url: it.url, thumb: true, pageUrl: (it.r.imgPages || {})[it.url] || '', poster: it.poster || '' });
      }
      // shimmer while the media loads (cached-complete images come back
      // already ok'd — no flash for them)
      let state0 = (it.kind === 'image' || it.kind === 'embed')
        && !(thumb.tagName === 'IMG' && thumb.classList.contains('xft-ok')) ? 'loading' : null;
      // a URL under stall-recheck starts life stalled: no src (a fresh fetch
      // would just error again), the ladder probe owns its recovery
      if (it.kind === 'image' && stallState.has(it.url)) {
        state0 = 'stalled';
        if (thumb.tagName === 'IMG') thumb.removeAttribute('src');
      }
      if (state0) cell.ui({ state: state0 });
      // caption: file name when the URL has a readable one, else '#<pos>';
      // the author moves to the tooltip. Album children read 'n / total'
      // (same file names recur across albums, the position does not).
      const kids = it.album ? albumChildren.get(it.album) : null;
      const k = kids ? kids.findIndex((c) => c && c.url === it.url) : -1;
      const label = uiText({ className: 'xft-cell-label', value: k >= 0 ? (k + 1) + ' / ' + kids.length : captionFor(it.url, it.pos) });
      cell.append(thumb, label);
      // selection checkbox: a bare input (a <label> wrapper would let the
      // first click bubble to the cell and open the viewer). State renders
      // from selectedUrls so a recycled or fresh cell is never stale.
      const box = uiCheckbox({ checked: selectedUrls.has(it.url), title: 'Select', tabIndex: -1, className: 'xft-selbox' });
      if (box.checked) cell.classList.add('xft-sel');
      box.addEventListener('click', (e) => { e.stopPropagation(); });
      box.addEventListener('change', () => { toggleSelected(it.url); selAnchorUrl = ''; paintSelection(); });
      cell.appendChild(box);
      if (isVideo) cell.appendChild(uiBadge({ icon: 'play', className: 'xft-cell-badge' }));
      // album children carry an A marker so they read as album members, not
      // direct post media (top-LEFT — the play badge owns top-right)
      if (it.album) cell.appendChild(uiBadge({ label: 'A', title: 'From an album', className: 'xft-cell-badge xft-badge-album' }));
      const url0 = it.url;
      // index resolved AT CLICK TIME: retirement waves and re-renders shift
      // indexes, a fill-time closure would open the wrong item. Same rule
      // for the range anchor (a URL, resolved here). Ctrl / Shift gestures
      // only change the selection and never open the viewer.
      cell.addEventListener('click', (e) => {
        const idx = viewerItems.findIndex((x) => x.url === url0);
        if (idx < 0) return;
        if (e.ctrlKey || e.metaKey) {
          toggleSelected(url0);
          selAnchorUrl = url0;
          paintSelection();
          return;
        }
        const aIdx = e.shiftKey && selAnchorUrl ? viewerItems.findIndex((x) => x.url === selAnchorUrl) : -1;
        if (aIdx >= 0) {
          const a = Math.min(aIdx, idx), b = Math.max(aIdx, idx);
          let allOn = true;
          for (let k = a; k <= b; k++) if (!selectedUrls.has(viewerItems[k].url)) { allOn = false; break; }
          for (let k = a; k <= b; k++) {
            const u2 = viewerItems[k].url;
            if (allOn) selectedUrls.delete(u2); else selectedUrls.add(u2);
          }
          paintSelection();
          return;
        }
        selAnchorUrl = url0;
        openViewerAt(idx);
      });
      return cell;
    }
    // write the selection onto every attached cell + refresh the count
    // labels. Never rebuilds rows (pooling, image identity and scroll stay
    // untouched) — it is a class and a checked property per cell.
    function paintSelection() {
      // nothing selected and nothing painted: the per-scroll-frame cost is one query
      if (!vRowsEl || (selectedUrls.size === 0 && !vRowsEl.querySelector('.xft-sel'))) { updateDlBtn(); return; }
      for (const c of vRowsEl.querySelectorAll('.xft-cell[data-xft-url]')) {
        const on = selectedUrls.has(c.dataset.xftUrl);
        c.classList.toggle('xft-sel', on);
        const cb = c.querySelector('.xft-selbox');
        if (cb) cb.ui({ checked: on });
      }
      updateDlBtn();
    }
    // build a fresh entry element (pool miss + no URL-overlap recycle):
    // a media row with its real cells (uniform height via aspect-ratio
    // cells — no shells), or a group header (uiGroupHeader, 0.37.0: the
    // favicon with its letter fallback is the header's uiIconBox)
    function buildRowElement(en) {
      if (en.idxs) {
        const rowEl = uiEl({ tag: 'div', className: 'xft-vrow' });
        for (const i of en.idxs) {
          const it = gridItems[i];
          if (it) rowEl.appendChild(buildMediaCell(it));
        }
        // a removal wave just animated cells out — fresh rows must not pop
        if (performance.now() < popSuppressUntil) rowEl.classList.add('xft-nopop');
        return rowEl;
      }
      const sub = en.hdr === 'sub';
      const jump = en.postId ? () => jumpTo(en.postId) : null;
      const title = en.postId ? en.label + ' — jump to post' : null;
      // album groups carry their identity and their own download (0.31):
      // host favicon (first letter when it fails to load), the album name
      // as a link to the album page, the file count, and a labelled button
      // that zips exactly this album (Pics/ + Videos/ inside)
      if (en.album) {
        // the layout hands down '<host> · <name>  ·  <n>' — split it back
        const parts = /^(.*?)\s+·\s+(\d+)$/.exec(en.label) || [null, en.label, '0'];
        const db = uiButton({ label: 'Download album', title: 'Download this album as a zip', className: 'xft-btn xft-dlhead', onClick: () => startAlbumDownload(en.album) });
        return uiGroupHeader({ icon: en.album, label: parts[1], href: en.album, title: title, count: parts[2], action: db, sub: sub, onJump: jump });
      }
      return uiGroupHeader({ label: en.label, title: title, sub: sub, onJump: jump });
    }
    // removal waves re-chunk rows (items re-flow into new 4-packs), so a
    // row's identity cannot survive by index OR by first-url. Instead:
    // reconcile CELL-BY-CELL by URL — surviving cells keep their img
    // elements (never re-created, never re-fetched), removed cells drop,
    // newcomers are built on the spot. A retirement wave then costs a few
    // string compares per row instead of discarding the whole grid.
    function reconcileRowCells(rowEl, want) {
      const byUrl = new Map();
      for (const c of Array.from(rowEl.children)) {
        if (c.dataset && c.dataset.xftUrl && !c.dataset.xftReused) byUrl.set(c.dataset.xftUrl, c);
      }
      const kids = [];
      const taken = new Set();
      for (const it of want) {
        const c = byUrl.get(it.url);
        if (c && !taken.has(it.url)) { taken.add(it.url); c.dataset.xftReused = '1'; kids.push(c); }
        else kids.push(buildMediaCell(it));
      }
      rowEl.textContent = '';
      for (const c of kids) { delete c.dataset.xftReused; rowEl.appendChild(c); }
    }
    // THE window render: derive [first,last] from scrollTop, attach the
    // wanted entries (reuse → pool → URL-recycle → build), pool the rest.
    // Runs rAF-coalesced on scroll and synchronously after programmatic
    // scroll writes — a viewport row cannot be unrendered while visible.
    function renderSlice() {
      if (!vRowsEl || !vMetrics || !panelBodyEl || panelTab !== 'media') return;
      const vh = panelBodyEl.clientHeight;
      if (vh <= 0) return; // hidden panel: nothing to render (ensure() re-runs on open)
      const st = panelBodyEl.scrollTop;
      const wr = windowRange(vMetrics.top, vMetrics.h, st - V_OVER_ABOVE, st + vh + V_OVER_BELOW);
      const first = wr[0], last = wr[1];
      // no-op scroll: window unchanged on this layout version
      if (first === vRange.first && last === vRange.last && vRange.version === vVersion) return;
      vRange = { first: first, last: last, version: vVersion };
      const have = new Map();
      for (const a of vAttached) have.set(a.sig, a.el);
      const next = [];
      const want = new Set();
      for (let e = first; e <= last; e++) {
        const en = vLayout[e];
        if (!en) continue;
        want.add(en.sig);
        let el = have.get(en.sig) || poolTake(en.sig);
        if (!el && en.idxs) {
          // retirement re-chunk shifted membership: recycle any pool row
          // sharing a URL and reconcile cell-by-cell — survivors keep imgs
          for (const i of en.idxs) {
            const it = gridItems[i];
            const s2 = it && vUrlIndex.get(it.url);
            if (s2) { const cand = poolTake(s2); if (cand) { el = cand; break; } }
          }
          if (el) reconcileRowCells(el, en.idxs.map((i) => gridItems[i]).filter(Boolean));
        }
        if (!el) el = buildRowElement(en);
        next.push({ sig: en.sig, el: el });
      }
      for (const a of vAttached) if (!want.has(a.sig)) { poolPut(a.sig, a.el); a.el.remove(); }
      // incremental DOM sync: touch ONLY new/moved elements. Transforms are
      // ABSOLUTE offsets, so a sliding window leaves unchanged rows' CSS
      // untouched — re-parenting the whole window every frame would restyle
      // ~60 imgs per scroll tick (the tail-cost trap)
      let ref = null;
      for (let i = next.length - 1; i >= 0; i--) {
        const el = next[i].el;
        if (ref === null) {
          if (el.parentNode !== vRowsEl || el.nextSibling) vRowsEl.appendChild(el);
        } else if (el.parentNode !== vRowsEl || el.nextSibling !== ref) {
          vRowsEl.insertBefore(el, ref);
        }
        const y = 'translateY(' + vMetrics.top[first + i] + 'px)';
        if (el.style.transform !== y) el.style.transform = y;
        ref = el;
      }
      vAttached = next;
      // pooled rows come back with the class they were stashed with —
      // re-sync so a recycled cell cannot show a stale check
      paintSelection();
    }
    // (re)mount the grid: stamp entry sigs, probe the uniform heights in
    // place, compute metrics, set the EXACT spacer height, restore the
    // anchor/target scroll, render the first slice. One synchronous pass —
    // nothing paints mid-way. Probed heights are CSS-fixed, so they cache
    // per resize GENERATION (0.20.0): a cache hit skips the probe append +
    // 3 forced-reflow getBoundingClientRect calls entirely — on a long host
    // page each forced reflow cost 10-100ms+, and rebuilds fire constantly
    // during background fetches.
    const vProbeCache = { rowH: 0, headH: 0, subH: 0, gen: 0 };
    let vProbeGen = 0;
    function mountVirtualGrid(vrows, entries, anchorInfo, scrollTarget) {
      vRowsEl = vrows;
      vLayout = entries;
      for (const en of entries) {
        // FULL membership in the sig: 'first-url:len' collides after a
        // retirement re-chunk (row keeps its first survivor + length while
        // membership changed) and a pooled row rides along stale cells —
        // the wrong-content bug class, caught by the hole probe
        en.sig = en.idxs
          ? 'r:' + en.idxs.map((i) => (gridItems[i] || {}).url || '').join('|')
          : 'h:' + en.hdr + ':' + en.label + ':' + (en.postId || '');
      }
      if (probeHeightsValid(vProbeCache, vProbeGen)) {
        vRowH = vProbeCache.rowH;
        vHeadH = vProbeCache.headH;
        vSubH = vProbeCache.subH;
      } else {
        // probe: one real row (4 aspect-1:1 cells) + one header of each kind,
        // appended, measured, removed in the same tick — heights must match
        // the CSS truth (borders, rounding), never a formula guess.
        // A fresh spacer has no height → the body drops its vertical scrollbar
        // → the probe row measures ~8px too wide → every offset drifts ~2.5px
        // and the scroll range overshoots the real content bottom by hundreds
        // of px. Force the scrollbar FIRST, then measure.
        vrows.style.height = (panelBodyEl.clientHeight + 1) + 'px';
        const probe = uiEl({ tag: 'div', className: 'xft-vrow' });
        for (let k = 0; k < 4; k++) {
          const c = uiEl({ tag: 'div', className: 'xft-cell' });
          probe.appendChild(c);
        }
        const ph = uiEl({ tag: 'div', className: 'xft-ghead' });
        const ps = uiEl({ tag: 'div', className: 'xft-ghead xft-gsub' });
        vrows.append(probe, ph, ps);
        vRowH = probe.getBoundingClientRect().height || 140;
        vHeadH = ph.getBoundingClientRect().height || 30;
        vSubH = ps.getBoundingClientRect().height || 24;
        probe.remove(); ph.remove(); ps.remove();
        vProbeCache.rowH = vRowH;
        vProbeCache.headH = vHeadH;
        vProbeCache.subH = vSubH;
        vProbeCache.gen = vProbeGen;
      }
      vMetrics = layoutMetrics(entries, vRowH, vHeadH, vSubH, V_GAP);
      vVersion++;
      vrows.style.height = vMetrics.total + 'px';
      vrows.dataset.xftRows = String(entries.length); // probe breadcrumb
      // scroll restore: content anchor (survives re-chunk + pooling) > view
      // switch target (scrollMemory / vScrollKeep) > proportional fallback
      let target = null;
      if (anchorInfo) {
        let eIdx = -1;
        for (let e = 0; e < entries.length; e++) {
          const en = entries[e];
          if (anchorInfo.url) {
            if (en.idxs && en.idxs.some((i) => gridItems[i] && gridItems[i].url === anchorInfo.url)) { eIdx = e; break; }
          } else if (en.sig === anchorInfo.headSig) { eIdx = e; break; }
        }
        if (eIdx >= 0) target = vMetrics.top[eIdx] + anchorInfo.rel;
        else if (anchorInfo.prevTotal > 0) target = anchorInfo.st * vMetrics.total / anchorInfo.prevTotal;
      }
      if (target === null) target = scrollTarget;
      if (target !== null && isFinite(target)) {
        programmaticScrollAt = performance.now();
        panelBodyEl.scrollTop = Math.max(0, Math.min(target, panelBodyEl.scrollHeight - panelBodyEl.clientHeight));
      }
      renderSlice();
    }
    // full grid reset (Refresh / poison clear): pooled contents are stale by
    // definition — detach + drop everything, reset the window state, blank
    // the signature so the next render cannot early-return empty
    function clearVRows() {
      // stash the scroll BEFORE tearing down: collapsing content clamps
      // scrollTop to 0 and the rebuild would "keep" the zero position
      if (panelBodyEl && vScrollKeep === null) vScrollKeep = panelBodyEl.scrollTop;
      vAttached = [];
      for (const el of vPool.values()) el.remove();
      vPool.clear();
      vUrlIndex.clear();
      vRange = { first: -1, last: -1, version: -1 };
      vRowsEl = null;
      vLayout = [];
      vMetrics = null;
      lastPanelSignature = '';
    }
    // Smilies/stickers rehosted on image hosts carry NO url/class marker —
    // only their size gives them away (measured: forum smilies 24px, imgur
    // stickers 50–129px incl. animated gifs, real photos 320px+). Detected at
    // render; the next panel pass drops them, so stale caches heal without a
    // Refresh. If a real photo ever gets eaten, lower this constant.
    const tinyMediaUrls = new Set();
    // 140, not 200: real content images at 180px (cdn.anh.moe) were being
    // retired — measured stickers top out at 129px, so 140 keeps them out
    // while real media survives
    const TINY_MEDIA_MAX = 140;
    // Media that errored at load: dropped from the grid on the next render.
    // Removals are debounced+batched so a wave of dead links collapses into
    // ONE layout pass instead of cells popping out one by one.
    const brokenMediaUrls = new Set();
    let brokenRerenderTimer = null;
    let vScrollKeep = null; // scroll stashed by clearVRows, consumed by the rebuild
    // while a removal wave animates out, rebuilt rows must NOT re-run the
    // pop-in (the whole grid would flash). Rows built inside this window
    // carry .xft-nopop.
    let popSuppressUntil = 0;
    // ---------- scroll-idle rebuild gate (0.20.0) ----------
    // While the user is actively scrolling, grid-affecting rebuilds are HELD:
    // scrolling always wins over data freshness. Held rebuilds apply on the
    // first idle moment (~150ms after the last scroll event). Panel chrome
    // (progress text, counts, note, buttons) bypasses the gate and stays
    // live. Replaces the old 80ms broken-rerender scroll-hold — one
    // mechanism, no double gating.
    const SCROLL_IDLE_MS = 150;
    let gridRebuildTimer = 0;
    function deferGridRebuild() {
      if (panelTab !== 'media' || !panelIsOpen() || !panelBodyEl) { renderPanelBody(); return; }
      clearTimeout(gridRebuildTimer);
      gridRebuildTimer = setTimeout(function apply() {
        if (scrollIdleHeld(lastUserScrollAt, performance.now(), SCROLL_IDLE_MS)) {
          gridRebuildTimer = setTimeout(apply, 60);
          return;
        }
        renderPanelBody();
      }, Math.max(30, SCROLL_IDLE_MS - (performance.now() - lastUserScrollAt)));
    }
    function scheduleBrokenRerender() {
      if (brokenRerenderTimer) return;
      brokenRerenderTimer = setTimeout(() => {
        brokenRerenderTimer = null;
        // no teardown: reset the signature and let the idle-gated rebuild
        // run — sig-matching rows are reused as-is (imgs never reload),
        // removed items' rows rebuild, and the row anchor keeps the viewport
        // steady. The 180ms debounce batches a wave of dead links into ONE
        // layout pass.
        lastPanelSignature = '';
        deferGridRebuild();
      }, 180);
    }
