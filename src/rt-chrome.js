// rt-chrome: Panel chrome updates: progress text, render scheduling, tab/subtab switching + counts, viewer open/close, jumpTo.
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    function updateProgressText() {
      const t = hub.progress.total ? (hub.progress.done + '/' + hub.progress.total) : '';
      const busy = !!hub.fetchRunning;
      if (progressEl) {
        // the bare '3/3' pair said nothing about WHAT was counted. The
        // spinner inside the progress span and its text are patched (0.38.0)
        progressSpinEl.ui({ hidden: !busy });
        progressTextEl.ui({ value: busy ? (t ? 'Page ' + t + '…' : '') : (t ? 'Pages ' + t : '–') });
      }
      // while a fetch is in flight Refresh locks (no re-Refresh mid-run).
      // Stop ONLY works mid-fetch — abortRef halts the page walk into a
      // partial. Resume (0.26.2 user ask) only works on a partial state
      // (stopped run, cached-partial revisit, or an unfetched remainder
      // with autoFetch off — exactly the states the partial note
      // describes). Since 0.31 a button that cannot act is HIDDEN, not
      // disabled-and-greyed: an idle header shows Refresh / gear / close.
      if (panelCancelBtn) panelCancelBtn.ui({ disabled: !busy, hidden: !busy });
      if (panelRefreshBtn) panelRefreshBtn.ui({ disabled: busy });
      if (panelResumeBtn) {
        const partial = hub.records.size > 0 && !hub.meta.complete;
        panelResumeBtn.ui({ hidden: busy || !partial, disabled: !partial });
      }
      // NOT disabled while pending: the second click cancels + sorts partial
      if (sorterPending) setSortBtn(t ? t + '…' : 'Sorting…', false, 'zap');
    }

    function schedulePanelRender() {
      if (!panelIsOpen() || renderQueued) return;
      renderQueued = true;
      requestAnimationFrame(() => {
        renderQueued = false;
        renderPanelBody();
      });
    }

    function setTab(t) {
      saveViewScroll();
      panelTab = t;
      rowLimit = settings.rowCap;
      clearVRows(); // row indices no longer map to the same items
      if (tabsEl) tabsEl.ui({ value: t });
      if (subtabsEl) subtabsEl.ui({ hidden: t !== 'media' });
      if (selWrapEl) selWrapEl.ui({ hidden: t !== 'media' });
      if (panelOrdSel) panelOrdSel.ui({ hidden: t === 'ai' }); // sorting orders nothing on the AI tab
      panelJumpsHidden = t === 'ai'; // AI chat keeps its own scroll
      paintJumpBtns();
      if (linksBarEl) linksBarEl.ui({ attrs: { hidden: t !== 'links' } });
      if (mediaBarEl) mediaBarEl.ui({ attrs: { hidden: t !== 'media' } });
      renderPanelBody();
    }

    function setSubTab(t) {
      saveViewScroll();
      panelSubTab = t;
      clearSelection(); // a different list: the old selection no longer maps to it
      paintSelection();
      clearVRows(); // different kind filter -> different item list
      if (subtabsEl) subtabsEl.ui({ value: t });
      // the group-by menu has no effect on the Album sub-tab (grouping is
      // forced to album there) — hide it instead of leaving a dead control
      if (mediaGroupSel) mediaGroupSel.ui({ hidden: t === 'album' });
      renderPanelBody();
    }

    // ONE table for every sentence that names a sub-tab ('the all list',
    // 'No alls in this thread' both leaked the raw id)
    const SUB_TAB_WORDS = {
      all: { label: 'All', empty: 'No media in this thread.' },
      image: { label: 'Image', empty: 'No images in this thread.' },
      video: { label: 'Video', empty: 'No videos in this thread.' },
      album: { label: 'Album', empty: 'No album items in this thread.' }
    };
    function subTabLabel(t) {
      return (SUB_TAB_WORDS[t] || {}).label || String(t || '');
    }

    function updateSubTabCounts(c, itemCount, displayedCount) {
      // the ACTIVE sub-tab badge and the row count come from ONE number
      // (0.31): 'All 33' next to '30 items' read as a bug. itemCount =
      // tiles the active sub-tab renders; c.* = per-kind tallies for the
      // other badges and the download gate. displayedCount (0.49.0, optional)
      // narrows ONLY the row count when media filters hide items.
      const exact = itemCount !== undefined ? itemCount : null;
      const shown = displayedCount !== undefined && displayedCount !== null ? displayedCount : exact;
      // the labels (with their live counts) go through ONE uiTabs patch:
      // each tab button is updated in place, never replaced
      const labels = {
        all: subTabLabel('all') + ' ' + (panelSubTab === 'all' && exact !== null ? exact : c.all),
        image: subTabLabel('image') + ' ' + (panelSubTab === 'image' && exact !== null ? exact : c.image),
        video: subTabLabel('video') + ' ' + (panelSubTab === 'video' && exact !== null ? exact : c.video),
        album: 'Album ' + (c.albums || 0) // badge = album count, not child items (0.26.3)
      };
      if (subtabsEl) subtabsEl.ui({ items: ['all', 'image', 'video', 'album'].map((k) => ({ value: k, label: labels[k] })) });
      if (panelCountEl && exact !== null) {
        const raw = panelSubTab === 'album' ? c.album : exact;
        const nTxt = shown + (shown !== raw ? '/' + raw : '') + ' items';
        panelCountEl.ui({ value: panelSubTab === 'album'
          ? nTxt + ' in ' + (c.albums || 0) + ((c.albums || 0) === 1 ? ' album' : ' albums')
          : nTxt });
      }
      // Download affordance re-evaluates with the counts (0.21): an empty
      // active list means nothing to zip. Mid-run the button IS the stop
      // control, so it stays enabled while running.
      dlLastCounts = c || { all: 0, image: 0, video: 0, album: 0 };
      updateDlBtn();
    }

    // fullscreen media viewer: prev/next, thumbnail filmstrip below the
    // preview (the media around the current item), keyboard arrows, Esc
    function closeViewer(instant) {
      const v = document.getElementById('xft-viewer');
      if (viewerKeyHandler) {
        document.removeEventListener('keydown', viewerKeyHandler);
        viewerKeyHandler = null;
      }
      if (!v) return;
      // the viewer is a uiSurface (0.38.0): a close runs the 160ms xft-vclose
      // animation and removes it; a navigation swap is instant
      v.ui({ open: instant ? 'instant' : false });
    }

    function openViewerAt(i) {
      const nav = !!document.getElementById('xft-viewer');
      if (i < 0 || i >= viewerItems.length) return;
      viewerIndex = i;
      const it = viewerItems[i];
      closeViewer(true); // navigation swaps instantly — no close animation
      const v = uiSurface({ kind: 'viewer' }); // opened below: xft-vwin only on a fresh open
      const media = uiMedia({ kind: it.kind, url: it.url, thumb: false, pageUrl: it.page || '', poster: it.poster || '' });
      // every viewer media sits in a FIXED-HEIGHT stage so paging next/prev
      // never shifts the bar/filmstrip; the slot inside is sized to the
      // image's own aspect once loaded (small images upscale to fill)
      let mediaBox = media;
      let stage = null;
      if (it.kind === 'image' || it.kind === 'video') {
        stage = uiEl({ tag: 'div', className: 'xft-vstage' });
        // image slots shrink to the image's own aspect once loaded (no
        // black side gaps on vertical photos); video keeps the 16:9 box;
        // the slot is a uiMediaFrame (0.37.0) — loading / broken are patches
        mediaBox = uiMediaFrame({ className: 'xft-vslot' + (it.kind === 'image' ? ' xft-vimg' : ''), state: 'loading', children: media });
        stage.appendChild(mediaBox);
      }
      const bar = uiEl({ tag: 'div', className: 'xft-viewer-bar', attrs: { title: 'Arrow keys to browse' } });
      const info = uiEl({ tag: 'span', children: (viewerIndex + 1) + '/' + viewerItems.length + ' · [#' + it.pos + '] ' + (it.author || '?') });
      const prev = uiButton({ label: 'Prev', icon: 'chevron-left', disabled: viewerIndex === 0, onClick: () => openViewerAt(viewerIndex - 1) });
      const next = uiButton({ label: 'Next', icon: 'chevron-right', disabled: viewerIndex === viewerItems.length - 1, onClick: () => openViewerAt(viewerIndex + 1) });
      const go = uiButton({ label: 'Go to comment', onClick: () => { jumpTo(it.postId); } }); // viewer stays open — user request
      // per-item actions (0.31): one-file download through the shared
      // engine + dashboard, the original in a new tab, natural-size toggle
      const full = gridItems.find((x) => x.url === it.url) || null; // job builder wants the record-backed item
      const dlOne = uiButton({ label: 'Download', title: 'Download this file', disabled: !full || it.kind === 'album', onClick: () => { if (!dlRun.running && full) dlBegin(buildDlJobs([full]).jobs, null); } });
      const openOrig = uiButton({ label: 'Open original', title: 'Open the file in a new tab', onClick: () => { try { window.open(it.url, '_blank', 'noopener'); } catch (e) {} } });
      // the label names the CURRENT mode; aria-pressed carries the state
      const fit = uiButton({ label: 'Fit', title: 'Switch between fit-to-stage and natural size', hidden: it.kind !== 'image', onClick: () => {
        v.ui({ fit: !v.ui().fit }); // the viewer surface owns xft-vfit
        const on = v.ui().fit;
        fit.ui({ label: on ? '1:1' : 'Fit' });
        fit.setAttribute('aria-pressed', on ? 'true' : 'false');
      } });
      fit.setAttribute('aria-pressed', 'false'); // 1:1 has no meaning for an embed player
      const close = uiButton({ label: 'Close', icon: 'x', iconOnly: true, onClick: closeViewer });
      bar.append(info, prev, next, go, dlOne, openOrig, fit, close);
      const kids = [bar, stage || mediaBox];
      if (viewerItems.length > 1) {
        const strip = uiEl({ tag: 'div', className: 'xft-viewer-strip' });
        const from = Math.max(0, viewerIndex - 15);
        const to = Math.min(viewerItems.length, viewerIndex + 16);
        for (let k = from; k < to; k++) {
          const t = viewerItems[k];
          // a filmstrip thumb is a uiMediaFrame (0.37.0): broken is a patch
          const th = uiMediaFrame({
            className: 'xft-vthumb' + (k === viewerIndex ? ' xft-vthumb-active' : ''),
            attrs: k === viewerIndex ? { 'aria-current': 'true' } : {},
            children: uiMedia({ kind: t.kind, url: t.url, thumb: true, poster: t.poster || '' })
          });
          const idx = k;
          th.addEventListener('click', () => openViewerAt(idx));
          strip.appendChild(th);
        }
        kids.push(strip);
        requestAnimationFrame(() => {
          const act = strip.querySelector('.xft-vthumb-active');
          if (act) act.scrollIntoView({ inline: 'center', block: 'nearest' });
        });
      }
      // close on any dead space: the backdrop, the stage's letterbox and the
      // slot's own background (mediaBox) — a contain-upscaled image fills the
      // whole stage and leaves no backdrop to click. The image itself closes
      // too; videos keep their native controls (click = play/pause, a click on
      // the <video> element must not close the viewer).
      v.addEventListener('click', (e) => { if (e.target === v || e.target === stage || e.target === mediaBox) closeViewer(); });
      if (it.kind === 'image') media.addEventListener('click', () => closeViewer());
      v.ui({ children: kids, open: !nav }); // animate only a fresh open
      document.body.appendChild(v);
      // cached-complete images never fire load — size their slot now
      if (it.kind === 'image' && media.complete && media.naturalWidth) {
        sizeVImgSlot(mediaBox, media);
        mediaBox.ui({ state: 'ok' });
      }
      viewerKeyHandler = (e) => {
        if (e.key === 'ArrowLeft') openViewerAt(viewerIndex - 1);
        else if (e.key === 'ArrowRight') openViewerAt(viewerIndex + 1);
        else if (e.key === 'Escape') closeViewer();
      };
      document.addEventListener('keydown', viewerKeyHandler);
    }

    function jumpTo(postId) {
      const el = document.querySelector(
        'article[data-content="post-' + postId + '"], article.xf-fetched[data-post-id="' + postId + '"]'
      );
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.remove('xft-pulse');
        void el.offsetWidth; // restart animation
        el.classList.add('xft-pulse');
        setTimeout(() => el.classList.remove('xft-pulse'), 3200);
      } else {
        window.open(threadUrl('/post-' + postId), '_blank');
      }
    }

