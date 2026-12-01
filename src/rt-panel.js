// rt-panel: Panel shell: anim override, open/close, count-only updates, scroll/resize watches, filter controls, links bar, edge button, settings toggle, buildPanel.
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    // prefers-reduced-motion kills every animation + the drawer transition.
    // With forceAnimations the <html> gains .xft-anim-force and the
    // reduce-motion rules (scoped to html:not(.xft-anim-force)) stop applying.
    function applyAnimOverride() {
      document.documentElement.classList.toggle('xft-anim-force', settings.forceAnimations === 1);
    }

    function panelIsOpen() {
      return !!(panel && panel.classList.contains('xft-open'));
    }

    // scrollbar drags / wheel / keyboard scrolling are all USER activity —
    // any scroll event not stamped as one of our own writes updates the
    // timestamp (holds removal rerenders while the user is mid-scroll).
    // The same listener drives the windowed grid (rAF-coalesced).
    function installScrollWatch() {
      panelBodyEl.addEventListener('scroll', () => {
        if (performance.now() - programmaticScrollAt > 40) lastUserScrollAt = performance.now();
        // 400px rule (0.31): at the top of a list 'go to top' is a dead button
        panelJumpTopHide = panelBodyEl.scrollTop < 400;
        // same 400px rule at the other end
        panelJumpBottomHide = panelBodyEl.scrollHeight - panelBodyEl.clientHeight - panelBodyEl.scrollTop < 400;
        paintJumpBtns();
        queueRenderSlice();
      }, { passive: true });
      // wheel/touch input is UNAMBIGUOUSLY the user: rebuilds restore scroll
      // positions (refreshing programmaticScrollAt), and a scroll event
      // landing inside that 40ms guard would otherwise read as programmatic
      // too — the idle gate would then apply rebuilds mid-fling (0.20.0)
      panelBodyEl.addEventListener('wheel', () => { lastUserScrollAt = performance.now(); }, { passive: true });
    }
    // go-to-top / go-to-bottom float on the panel body (0.34: each is its
    // own floating uiButton — no .xft-jumps wrapper). Two reasons to hide:
    // the 400px rule (as last computed on scroll) and the AI tab (its chat
    // keeps its own scroll)
    function paintJumpBtns() {
      if (panelJumpTop) panelJumpTop.ui({ hidden: panelJumpsHidden || panelJumpTopHide });
      if (panelJumpBottom) panelJumpBottom.ui({ hidden: panelJumpsHidden || panelJumpBottomHide });
    }

    // drawer/window resizes change the row width → the uniform row height
    // changes → every offset changes. Debounced re-mount of the metrics
    // with a proportional scroll restore (rows resize under the viewport
    // anyway — sub-row precision is lost by design on resize).
    function installGridResizeWatch() {
      if (typeof ResizeObserver === 'undefined' || !panelBodyEl) return;
      let lastW = panelBodyEl.clientWidth;
      let t = 0;
      new ResizeObserver((ents) => {
        const w = Math.round(ents[0].contentRect.width);
        if (Math.abs(w - lastW) < 2) return; // our spacer writes never change the BODY width
        lastW = w;
        clearTimeout(t);
        t = setTimeout(() => {
          if (panelTab !== 'media' || !vRowsEl || !vRowsEl.isConnected || !vMetrics) return;
          const st = panelBodyEl.scrollTop;
          vProbeGen++; // width changed -> row height changed -> re-probe once
          mountVirtualGrid(vRowsEl, vLayout, { prevTotal: vMetrics.total, st: st }, null);
        }, 150);
      }).observe(panelBodyEl);
    }

    function setPanelOpen(open) {
      if (!panel) return;
      panel.classList.toggle('xft-open', open);
      const edge = document.getElementById('xft-edge-btn');
      if (edge) edge.classList.toggle('xft-edge-hidden', open);
      if (open) {
        rowLimit = settings.rowCap;
        renderPanelBody();
        ensure(false);
      }
    }

    // column filter: button + popup checkbox list built from current table
    // values (distinct users / distinct link domains); click outside closes
    function buildFilterControl(label, getValues, getSel, setSel) {
      const wrap = document.createElement('div');
      wrap.className = 'xft-filter';
      let pop = null;
      const close = () => { if (pop) { pop.remove(); pop = null; } };
      const btn = uiButton({ label, trailingIcon: 'chevron-down', onClick: () => {
        if (pop) { close(); return; }
        const vals = getValues();
        const sel = getSel(); // Set of allowed values, or null = everything
        pop = document.createElement('div');
        pop.className = 'xft-fpop';
        const applyState = () => {
          const boxes = Array.from(pop.querySelectorAll('input[type=checkbox]'));
          const checked = new Set(boxes.filter((b) => b.checked).map((b) => b.value));
          setSel(checked.size === vals.length ? null : checked);
          btn.ui({ active: checked.size !== vals.length });
        };
        const head = document.createElement('div');
        head.className = 'xft-fpop-head';
        head.append(
          uiButton({ label: 'All', onClick: () => { pop.querySelectorAll('input[type=checkbox]').forEach((b) => { b.checked = true; }); applyState(); } }),
          uiButton({ label: 'None', onClick: () => { pop.querySelectorAll('input[type=checkbox]').forEach((b) => { b.checked = false; }); applyState(); } })
        );
        pop.appendChild(head);
        if (!vals.length) {
          const none = document.createElement('div');
          none.className = 'xft-empty';
          none.textContent = 'No values yet.';
          pop.appendChild(none);
        }
        for (const v of vals) {
          const lab = document.createElement('label');
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.value = v;
          cb.checked = !sel || sel.has(v);
          cb.addEventListener('change', applyState);
          const sp = document.createElement('span');
          sp.textContent = v === '' ? '(no name)' : v;
          sp.title = v;
          lab.append(cb, sp);
          pop.appendChild(lab);
        }
        wrap.appendChild(pop);
      } });
      document.addEventListener('click', (e) => { if (pop && !wrap.contains(e.target)) close(); });
      wrap.appendChild(btn);
      return wrap;
    }

    // Links-tab toolbar: search box (matches link URL or author) + the two
    // column filters. Sits below the tab row, always visible on Links.
    function buildLinksBar() {
      const bar = document.createElement('div');
      bar.className = 'xft-linksbar';
      linkSearchEl = document.createElement('input');
      linkSearchEl.type = 'search';
      linkSearchEl.placeholder = 'Search link or user…';
      let debounce = 0;
      linkSearchEl.addEventListener('input', () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => { rowLimit = settings.rowCap; clearVRows(); renderPanelBody(); }, 150);
      });
      bar.appendChild(linkSearchEl);
      // user column: one checkbox per author that has at least one link
      bar.appendChild(buildFilterControl('User', () => {
        const seen = new Set();
        const vals = [];
        for (const r of orderedRecords()) {
          const a = r.author || '';
          if ((r.links || []).length && !seen.has(a)) { seen.add(a); vals.push(a); }
        }
        return vals;
      }, () => linkUserSel, (s) => { linkUserSel = s; renderPanelBody(); }));
      // link column: one checkbox per distinct link domain
      bar.appendChild(buildFilterControl('Domain', () => {
        const seen = new Set();
        const vals = [];
        for (const r of orderedRecords()) {
          for (const u of (r.links || [])) {
            const d = extractDomain(u);
            if (d && !seen.has(d)) { seen.add(d); vals.push(d); }
          }
        }
        return vals;
      }, () => linkDomainSel, (s) => { linkDomainSel = s; renderPanelBody(); }));
      bar.hidden = true;
      return bar;
    }

    function buildEdgeButton() {
      // icon only: the label is screen-reader text + the tooltip. No
      // xft-btn class: the edge tab keeps its own chrome (#xft-edge-btn)
      const b = uiButton({ label: 'Media', icon: 'images', iconOnly: true, title: 'Open media panel', className: '', attrs: { id: 'xft-edge-btn' }, onClick: () => setPanelOpen(true) });
      document.body.appendChild(b);
    }

    // settings drawer: slide/drop in on open, fade out on close (the plain
    // hidden flip is instant and reads as a glitch)
    let settingsCloseTimer = null;
    function toggleSettings() {
      if (!settingsView) return;
      if (settingsCloseTimer) { clearTimeout(settingsCloseTimer); settingsCloseTimer = null; }
      if (settingsView.hidden) {
        settingsView.hidden = false;
        settingsView.classList.remove('xft-vclose');
        requestAnimationFrame(() => settingsView.classList.add('xft-vwin'));
      } else {
        settingsView.classList.remove('xft-vwin');
        settingsView.classList.add('xft-vclose');
        settingsCloseTimer = setTimeout(() => {
          settingsCloseTimer = null;
          settingsView.hidden = true;
          settingsView.classList.remove('xft-vclose');
        }, 160);
      }
    }

    function buildPanel() {
      panel = document.createElement('div');
      panel.id = 'xft-panel';
      panel.className = 'xft-panel';

      const head = document.createElement('div');
      head.className = 'xft-head';
      const title = document.createElement('span');
      title.className = 'xft-title';
      title.textContent = 'xf-thread-tools';
      progressEl = document.createElement('span');
      progressEl.className = 'xft-progress';
      progressEl.textContent = '–';
      const cancelBtn = uiButton({ label: 'Stop', icon: 'square', onClick: () => { if (hub.abortRef) hub.abortRef.aborted = true; } });
      const refreshBtn = uiButton({ label: 'Refresh', onClick: () => {
        // Refresh = re-check EVERYTHING. Session failure state (broken marks,
        // HQ stage memory, burned retries) is what made "reload the page" the
        // only cure for a poisoned grid — a Refresh must clear it too, or
        // items stay retired forever no matter how many times the data is
        // re-fetched. Rows rebuild so cells get fresh load attempts.
        brokenMediaUrls.clear();
        tinyMediaUrls.clear();
        hqStage.clear();
        hqTriedRetry.clear();
        thumbNeg.clear(); // session thumb-fetch negatives ride with the rest of the failure state; the BYTES survive
        clearStalls();
        clearSelection(); // Refresh == mini-reload for view state too
        paintSelection();
        clearVRows();
        ensure(true);
      }, icon: 'refresh-cw' });
      panelCancelBtn = cancelBtn;
      panelRefreshBtn = refreshBtn;
      const resumeBtn = uiButton({ label: 'Resume', icon: 'play', onClick: () => resumeFetch() });
      panelResumeBtn = resumeBtn;
      const gearBtn = uiButton({ label: 'Settings', icon: 'settings', iconOnly: true, onClick: () => toggleSettings() });
      const closeBtn = uiButton({ label: 'Close', icon: 'x', iconOnly: true, onClick: () => setPanelOpen(false) });
      head.append(title, progressEl, cancelBtn, refreshBtn, resumeBtn, gearBtn, closeBtn);

      const tabs = document.createElement('div');
      tabs.className = 'xft-tabs';
      tabFilesBtn = uiButton({ label: 'Media', variant: 'tab', className: 'xft-btn xft-tab', onClick: () => setTab('media') });
      tabLinksBtn = uiButton({ label: 'Links', variant: 'tab', className: 'xft-btn xft-tab', onClick: () => setTab('links') });
      tabAiBtn = uiButton({ label: 'AI', variant: 'tab', className: 'xft-btn xft-tab', onClick: () => setTab('ai') });
      panelCountEl = document.createElement('span');
      panelCountEl.className = 'xft-count';
      panelCountEl.textContent = '0 items';
      // item-order control (0.23.0): ONE control for every tab — media
      // (all sub-tabs, all group modes) and links. Sits right of the item
      // count in the tab row; the count owns margin-left:auto, so this
      // lands at the row's right end next to it.
      const ordSel = document.createElement('select');
      ordSel.className = 'xft-ordsel';
      ordSel.title = 'Order items by';
      ordSel.setAttribute('aria-label', 'Order items by');
      // 0.24.0: Default (stream order) | Latest (newest page/post first,
      // the reverse walk) | Reactions — 'page' renamed into Default
      for (const o of [['default', 'Sort: Default'], ['latest', 'Sort: Latest'], ['react', 'Sort: Reactions']]) {
        const op = document.createElement('option');
        op.value = o[0];
        op.textContent = o[1];
        ordSel.appendChild(op);
      }
      ordSel.value = settings.mediaOrder;
      panelOrdSel = ordSel;
      ordSel.addEventListener('change', () => {
        saveViewScroll();
        settings.mediaOrder = ordSel.value;
        saveSettings();
        clearSelection(); // a re-ordered list redefines every Shift+click range
        paintSelection();
        clearVRows(); // resets lastPanelSignature — the re-render fires even on identical data
        renderPanelBody();
      });
      tabs.append(tabFilesBtn, tabLinksBtn, tabAiBtn, panelCountEl, ordSel);

      // media sub-tabs (All / Image / Video), below the main tab row
      subtabsEl = document.createElement('div');
      subtabsEl.className = 'xft-subtabs';
      subtabsEl.hidden = true;
      subTabBtns.all = uiButton({ label: 'All', variant: 'subtab', className: 'xft-btn xft-subtab', active: true, onClick: () => setSubTab('all') });
      subTabBtns.image = uiButton({ label: 'Image', variant: 'subtab', className: 'xft-btn xft-subtab', onClick: () => setSubTab('image') });
      subTabBtns.video = uiButton({ label: 'Video', variant: 'subtab', className: 'xft-btn xft-subtab', onClick: () => setSubTab('video') });
      subTabBtns.album = uiButton({ label: 'Album', variant: 'subtab', className: 'xft-btn xft-subtab', onClick: () => setSubTab('album') });
      // group-by picker lives in the sub-tab row: flat | post | page | user.
      // Persisted in settings, so switching All/Image/Video keeps the group.
      const groupSel = document.createElement('select');
      groupSel.className = 'xft-gsel';
      groupSel.title = 'Group media by';
      groupSel.setAttribute('aria-label', 'Group media by');
      for (const g of [['flat', 'Flat'], ['post', 'Post'], ['page', 'Page'], ['user', 'User']]) {
        const o = document.createElement('option');
        o.value = g[0];
        o.textContent = 'Group: ' + g[1];
        groupSel.appendChild(o);
      }
      groupSel.value = settings.mediaGroup;
      mediaGroupSel = groupSel;
      groupSel.addEventListener('change', () => {
        saveViewScroll();
        settings.mediaGroup = groupSel.value;
        saveSettings();
        clearVRows();
        renderPanelBody();
      });
      // bulk download: zips the current list (Pics/ + Videos/) as one file.
      // Select + button sit in ONE right-anchored cluster (.xft-subr owns
      // margin-left:auto): the Album sub-tab hides the group select, and a
      // bare button would slide left and read as a fifth sub-tab.
      const dlBtn = uiButton({ label: 'Download', className: 'xft-btn xft-dlbtn', onClick: startBulkDownload });
      dlBtnEl = dlBtn;
      updateDlBtn();
      const subR = document.createElement('div');
      subR.className = 'xft-subr';
      // tile selection menu: All / None over the current list (Ctrl+click
      // and Shift+click on tiles do the rest). Media tab only.
      selWrapEl = document.createElement('div');
      selWrapEl.className = 'xft-filter xft-selwrap';
      let selPop = null;
      const selClose = () => { if (selPop) { selPop.remove(); selPop = null; } };
      const selBtn = uiButton({ label: 'Select', trailingIcon: 'chevron-down', onClick: () => {
        if (selPop) { selClose(); return; }
        selPop = document.createElement('div');
        selPop.className = 'xft-fpop';
        const selHead = document.createElement('div');
        selHead.className = 'xft-fpop-head';
        selHead.append(
          uiButton({ label: 'All', onClick: () => { for (const x of viewerItems) selectedUrls.add(x.url); selClose(); paintSelection(); } }),
          uiButton({ label: 'None', onClick: () => { clearSelection(); selClose(); paintSelection(); } })
        );
        selPop.appendChild(selHead);
        selWrapEl.appendChild(selPop);
      } });
      document.addEventListener('click', (e) => { if (selPop && !selWrapEl.contains(e.target)) selClose(); });
      selWrapEl.appendChild(selBtn);
      selWrapEl.hidden = true;
      subR.append(groupSel, selWrapEl, dlBtn);
      subtabsEl.append(subTabBtns.all, subTabBtns.image, subTabBtns.video, subTabBtns.album, subR);

      // bulk download dashboard: header (name / speed / ETA / stop),
      // overall bar + counts, live rows for in-flight files (+ pinned fails)
      dlBarEl = document.createElement('div');
      dlBarEl.className = 'xft-dlbar';
      dlBarEl.hidden = true;
      dlNameEl = document.createElement('span');
      dlNameEl.className = 'xft-dlname';
      dlSpdEl = document.createElement('span');
      dlSpdEl.className = 'xft-dlspd';
      dlStopEl = uiButton({ label: 'Stop', className: 'xft-btn xft-dlstop', onClick: () => { if (dlRun.running) startBulkDownload(); } });
      dlCloseEl = uiButton({ label: 'Close', icon: 'x', iconOnly: true, className: 'xft-btn xft-dlclose', hidden: true, onClick: () => { dlBarEl.hidden = true; } });
      const dlTop = document.createElement('div');
      dlTop.className = 'xft-dltop';
      dlTop.append(dlNameEl, dlSpdEl, dlStopEl, dlCloseEl);
      const dlProgRow = document.createElement('div');
      dlProgRow.className = 'xft-dlprogrow';
      const dlProg = document.createElement('div');
      dlProg.className = 'xft-dlprog';
      dlFillEl = document.createElement('i');
      dlProg.appendChild(dlFillEl);
      dlPctEl = document.createElement('span');
      dlPctEl.className = 'xft-dlpct';
      dlProgRow.append(dlProg, dlPctEl);
      dlStatsEl = document.createElement('div');
      dlStatsEl.className = 'xft-dlstats';
      dlListEl = document.createElement('div');
      dlListEl.className = 'xft-dlrows';
      dlListEl.hidden = true;
      dlBarEl.append(dlTop, dlProgRow, dlStatsEl, dlListEl);

      linksBarEl = buildLinksBar();

      settingsView = buildSettingsView();
      panelBodyEl = document.createElement('div');
      panelBodyEl.className = 'xft-body';
      // go-to-top / go-to-bottom shortcuts: each a floating uiButton (no
      // .xft-jumps wrapper). They are children of the PANEL, next to the
      // body, for two measured reasons: the body wipes its children on every
      // render (replaceChildren), and the body is not positioned — the
      // panel (transform) is the containing block, the same box the old
      // wrapper was anchored to, so the corners are unchanged: 10px in from
      // the right edge, 14px up from the bottom. 'Go to top' stacks above
      // 'Go to bottom' with the 6px gap the wrapper had: 32px button + 6px.
      const jumpTop = uiButton({ label: 'Go to top', icon: 'arrow-up-to-line', iconOnly: true, title: 'Go to top', className: 'xft-btn xft-jumpbtn', float: 'bottom-end', floatOffset: 38, hidden: true, onClick: () => jumpScroll(true) });
      const jumpBottom = uiButton({ label: 'Go to bottom', icon: 'arrow-down-to-line', iconOnly: true, title: 'Go to bottom', className: 'xft-btn xft-jumpbtn', float: 'bottom-end', onClick: () => jumpScroll(false) });
      panelJumpTop = jumpTop;
      panelJumpBottom = jumpBottom;
      noteEl = document.createElement('div');
      noteEl.className = 'xft-note';
      noteEl.hidden = true;

      panel.append(head, tabs, subtabsEl, dlBarEl, linksBarEl, settingsView, panelBodyEl, jumpTop, jumpBottom, noteEl);
      document.body.appendChild(panel);
      setTab('media');
      buildEdgeButton();
      installScrollWatch();
      installGridResizeWatch();
    }

