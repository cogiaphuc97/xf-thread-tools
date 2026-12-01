// rt-chrome: Panel chrome updates: progress text, render scheduling, tab/subtab switching + counts, viewer open/close, jumpTo.
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    function updateProgressText() {
      const t = hub.progress.total ? (hub.progress.done + '/' + hub.progress.total) : '';
      const busy = !!hub.fetchRunning;
      if (progressEl) {
        // the bare '3/3' pair said nothing about WHAT was counted
        if (busy) progressEl.innerHTML = '<span class="xft-spinner" aria-hidden="true"></span>' + (t ? 'Page ' + t + '…' : '');
        else progressEl.textContent = t ? 'Pages ' + t : '–';
      }
      // while a fetch is in flight Refresh locks (no re-Refresh mid-run).
      // Stop ONLY works mid-fetch — abortRef halts the page walk into a
      // partial. Resume (0.26.2 user ask) only works on a partial state
      // (stopped run, cached-partial revisit, or an unfetched remainder
      // with autoFetch off — exactly the states the partial note
      // describes). Since 0.31 a button that cannot act is HIDDEN, not
      // disabled-and-greyed: an idle header shows Refresh / gear / close.
      if (panelCancelBtn) {
        panelCancelBtn.disabled = !busy;
        panelCancelBtn.hidden = !busy;
      }
      if (panelRefreshBtn) panelRefreshBtn.disabled = busy;
      if (panelResumeBtn) {
        const partial = hub.records.size > 0 && !hub.meta.complete;
        panelResumeBtn.hidden = busy || !partial;
        panelResumeBtn.disabled = !partial;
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
      if (tabFilesBtn) tabFilesBtn.classList.toggle('xft-tab-active', t === 'media');
      if (tabLinksBtn) tabLinksBtn.classList.toggle('xft-tab-active', t === 'links');
      if (tabAiBtn) tabAiBtn.classList.toggle('xft-tab-active', t === 'ai');
      if (subtabsEl) subtabsEl.hidden = t !== 'media';
      if (selWrapEl) selWrapEl.hidden = t !== 'media';
      if (panelOrdSel) panelOrdSel.hidden = t === 'ai'; // sorting orders nothing on the AI tab
      if (panelJumpsEl) panelJumpsEl.hidden = t === 'ai'; // AI chat keeps its own scroll
      if (linksBarEl) linksBarEl.hidden = t !== 'links';
      renderPanelBody();
    }

    function setSubTab(t) {
      saveViewScroll();
      panelSubTab = t;
      clearSelection(); // a different list: the old selection no longer maps to it
      paintSelection();
      clearVRows(); // different kind filter -> different item list
      for (const k of ['all', 'image', 'video', 'album']) {
        if (subTabBtns[k]) subTabBtns[k].classList.toggle('xft-tab-active', k === t);
      }
      // the group-by select has no effect on the Album sub-tab (grouping is
      // forced to album there) — hide it instead of leaving a dead control
      if (mediaGroupSel) mediaGroupSel.hidden = t === 'album';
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

    function updateSubTabCounts(c, itemCount) {
      // the ACTIVE sub-tab badge and the row count come from ONE number
      // (0.31): 'All 33' next to '30 items' read as a bug. itemCount =
      // tiles the active sub-tab renders; c.* = per-kind tallies for the
      // other badges and the download gate.
      const badge = (k, n) => {
        if (!subTabBtns[k]) return;
        subTabBtns[k].textContent = subTabLabel(k) + ' ' + n;
      };
      const exact = itemCount !== undefined ? itemCount : null;
      badge('all', panelSubTab === 'all' && exact !== null ? exact : c.all);
      badge('image', panelSubTab === 'image' && exact !== null ? exact : c.image);
      badge('video', panelSubTab === 'video' && exact !== null ? exact : c.video);
      if (subTabBtns.album) subTabBtns.album.textContent = 'Album ' + (c.albums || 0); // badge = album count, not child items (0.26.3)
      if (panelCountEl && exact !== null) {
        panelCountEl.textContent = panelSubTab === 'album'
          ? c.album + ' items in ' + (c.albums || 0) + ((c.albums || 0) === 1 ? ' album' : ' albums')
          : exact + ' items';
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
      if (!instant) {
        v.classList.add('xft-vclose');
        setTimeout(() => v.remove(), 160);
      } else v.remove();
    }

    function openViewerAt(i) {
      const nav = !!document.getElementById('xft-viewer');
      if (i < 0 || i >= viewerItems.length) return;
      viewerIndex = i;
      const it = viewerItems[i];
      closeViewer(true); // navigation swaps instantly — no close animation
      const v = document.createElement('div');
      v.id = 'xft-viewer';
      if (!nav) v.classList.add('xft-vwin'); // animate only a fresh open
      const media = buildMediaEl(it.kind, it.url, false, it.page || '', it.poster || '');
      // every viewer media sits in a FIXED-HEIGHT stage so paging next/prev
      // never shifts the bar/filmstrip; the slot inside is sized to the
      // image's own aspect once loaded (small images upscale to fill)
      let mediaBox = media;
      let stage = null;
      if (it.kind === 'image' || it.kind === 'video') {
        stage = document.createElement('div');
        stage.className = 'xft-vstage';
        mediaBox = document.createElement('div');
        // image slots shrink to the image's own aspect once loaded (no
        // black side gaps on vertical photos); video keeps the 16:9 box
        mediaBox.className = 'xft-vslot xft-loading' + (it.kind === 'image' ? ' xft-vimg' : '');
        mediaBox.appendChild(media);
        stage.appendChild(mediaBox);
      }
      const bar = document.createElement('div');
      bar.className = 'xft-viewer-bar';
      bar.title = 'Arrow keys to browse';
      const info = document.createElement('span');
      info.textContent = (viewerIndex + 1) + '/' + viewerItems.length + ' · [#' + it.pos + '] ' + (it.author || '?');
      const prev = mkBtn('Prev', () => openViewerAt(viewerIndex - 1), null, 'chevron-left');
      const next = mkBtn('Next', () => openViewerAt(viewerIndex + 1), null, 'chevron-right');
      prev.disabled = viewerIndex === 0;
      next.disabled = viewerIndex === viewerItems.length - 1;
      const go = mkBtn('Go to comment', () => { jumpTo(it.postId); }); // viewer stays open — user request
      // per-item actions (0.31): one-file download through the shared
      // engine + dashboard, the original in a new tab, natural-size toggle
      const full = gridItems.find((x) => x.url === it.url) || null; // job builder wants the record-backed item
      const dlOne = mkBtn('Download', () => { if (!dlRun.running && full) dlBegin(buildDlJobs([full]).jobs, null); });
      dlOne.disabled = !full || it.kind === 'album';
      dlOne.title = 'Download this file';
      const openOrig = mkBtn('Open original', () => { try { window.open(it.url, '_blank', 'noopener'); } catch (e) {} });
      openOrig.title = 'Open the file in a new tab';
      // the label names the CURRENT mode; aria-pressed carries the state
      const fit = mkBtn('Fit', () => {
        const on = v.classList.toggle('xft-vfit');
        fit.textContent = on ? '1:1' : 'Fit';
        fit.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      fit.setAttribute('aria-pressed', 'false');
      fit.title = 'Switch between fit-to-stage and natural size';
      fit.hidden = it.kind !== 'image'; // 1:1 has no meaning for an embed player
      const close = mkBtn('Close', closeViewer, null, 'x', true);
      bar.append(info, prev, next, go, dlOne, openOrig, fit, close);
      v.append(bar, stage || mediaBox);
      if (viewerItems.length > 1) {
        const strip = document.createElement('div');
        strip.className = 'xft-viewer-strip';
        const from = Math.max(0, viewerIndex - 15);
        const to = Math.min(viewerItems.length, viewerIndex + 16);
        for (let k = from; k < to; k++) {
          const t = viewerItems[k];
          const th = document.createElement('div');
          th.className = 'xft-vthumb' + (k === viewerIndex ? ' xft-vthumb-active' : '');
          if (k === viewerIndex) th.setAttribute('aria-current', 'true');
          th.appendChild(buildMediaEl(t.kind, t.url, true, '', t.poster || ''));
          const idx = k;
          th.addEventListener('click', () => openViewerAt(idx));
          strip.appendChild(th);
        }
        v.appendChild(strip);
        requestAnimationFrame(() => {
          const act = strip.querySelector('.xft-vthumb-active');
          if (act) act.scrollIntoView({ inline: 'center', block: 'nearest' });
        });
      }
      // close on any dead space: the backdrop AND the stage's letterbox — a
      // contain-upscaled image fills the whole stage and leaves no backdrop
      // to click. The image itself closes too; videos keep their native
      // controls (click = play/pause, not close).
      v.addEventListener('click', (e) => { if (e.target === v || e.target === stage) closeViewer(); });
      if (it.kind === 'image') media.addEventListener('click', () => closeViewer());
      document.body.appendChild(v);
      // cached-complete images never fire load — size their slot now
      if (it.kind === 'image' && media.complete && media.naturalWidth) {
        sizeVImgSlot(mediaBox, media);
        mediaBox.classList.remove('xft-loading');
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

