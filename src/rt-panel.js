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
      if (edgeTabEl) edgeTabEl.ui({ hidden: open });
      panel.ui({ open });
      if (open) {
        rowLimit = settings.rowCap;
        autoFetchOnPanelOpen(); // lazy auto-fetch: fresh threads on first drawer open only
        renderPanelBody();
        ensure(false); // panel path never initiates network (auto-fetch is the only automatic path)
      }
    }

    // column filter: a uiMenu in filter mode (popup checkbox list built
    // from the current table values: distinct users / distinct link domains)
    function buildFilterControl(label, getValues, getSel, setSel) {
      return uiMenu({
        mode: 'filter', label, className: 'xft-filter', emptyText: 'No values yet.',
        // the list is read at open time; each box reflects the live selection
        // (a Set of allowed values, or null = everything)
        items: () => getValues().map((v) => ({ value: v, label: v === '' ? '(no name)' : v, checked: !getSel() || getSel().has(v) })),
        onChange: (s) => setSel(s)
      });
    }

    // Links-tab toolbar: search box (matches link URL or author) + the two
    // column filters. Sits below the tab row, always visible on Links.
    function buildLinksBar() {
      const bar = uiEl({ tag: 'div', className: 'xft-linksbar', attrs: { hidden: true } });
      let debounce = 0;
      linkSearchEl = uiTextInput({ type: 'search', placeholder: 'Search link or user…', onInput: () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => { rowLimit = settings.rowCap; clearVRows(); renderPanelBody(); }, 150);
      } });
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
      let copyAllEl = null;
      copyAllEl = uiButton({ label: 'Copy all', icon: 'copy', size: 'sm', className: 'xft-btn xft-lcopyall', title: 'Copy visible links', onClick: () => {
        const lines = currentLinksList().map((it) => it.url);
        copyToClipboard(lines.join('\n'), copyAllEl)();
      } });
      bar.appendChild(copyAllEl);
      const exportEl = uiButton({ label: 'Export', icon: 'download', size: 'sm', className: 'xft-btn xft-lexport', title: 'Export visible links as .txt', onClick: () => {
        const lines = currentLinksList().map((it) => it.url);
        if (!lines.length) return;
        const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/plain' });
        dlSaveBlobAs(blob, linksExportName(threadTitleRaw()));
      } });
      bar.appendChild(exportEl);
      return bar;
    }

    // Media-tab toolbar: search box (URL / author / album) + User and Host
    // column filters — the Links bar pattern, one shared applyMediaFilters
    // source for the grid, viewer, selection and download.
    function buildMediaBar() {
      const bar = uiEl({ tag: 'div', className: 'xft-linksbar xft-mediabar', attrs: { hidden: true } });
      let debounce = 0;
      mediaSearchEl = uiTextInput({ type: 'search', placeholder: 'Search media or user…', onInput: () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => { clearVRows(); renderPanelBody(); }, 150);
      } });
      bar.appendChild(mediaSearchEl);
      bar.appendChild(buildFilterControl('User', () => {
        const seen = new Set();
        const vals = [];
        for (const r of panelData().orderedShown) {
          const a = r.author || '';
          const has = (r.images || []).length || (r.videos || []).length || (r.embeds || []).length || (r.albums || []).length;
          if (has && !seen.has(a)) { seen.add(a); vals.push(a); }
        }
        return vals;
      }, () => mediaUserSel, (s2) => { mediaUserSel = s2; clearVRows(); renderPanelBody(); }));
      bar.appendChild(buildFilterControl('Host', () => {
        const seen = new Set();
        const vals = [];
        for (const it of collectMediaItems(panelData()).all) {
          const d = extractDomain(it.url);
          if (d && !seen.has(d)) { seen.add(d); vals.push(d); }
        }
        return vals;
      }, () => mediaHostSel, (s2) => { mediaHostSel = s2; clearVRows(); renderPanelBody(); }));
      return bar;
    }

    function buildEdgeButton() {
      // icon only: the label is screen-reader text + the tooltip. No
      // xft-btn class: the edge tab keeps its own chrome (#xft-edge-btn)
      edgeTabEl = uiEdgeTab({ label: 'Media', icon: 'images', title: 'Open media panel', attrs: { id: 'xft-edge-btn' }, onClick: () => setPanelOpen(true) });
      document.body.appendChild(edgeTabEl);
    }

    // settings drawer: slide/drop in on open, fade out on close (the plain
    // hidden flip is instant and reads as a glitch). A uiSurface (0.38.0)
    // owns the classes and the 160ms timer
    function toggleSettings() {
      if (!settingsView) return;
      refreshSettingsUsage();
      settingsView.ui({ open: settingsView.hidden });
    }

    function buildPanel() {
      // the shell is a uiSurface (0.38.0): #xft-panel.xft-panel, open =
      // the xft-open slide. The header's texts are uiText with their legacy
      // classes; the fetch indicator is a uiSpinner inside the progress
      // span (rt-chrome patches both, never innerHTML)
      panel = uiSurface({ kind: 'panel' });
      const head = uiEl({ tag: 'div', className: 'xft-head' });
      const title = uiText({ className: 'xft-title', value: 'xf-thread-tools' });
      progressSpinEl = uiSpinner({ hidden: true });
      progressEl = uiEl({ tag: 'span', className: 'xft-progress', children: [progressSpinEl, progressTextEl = uiText({ value: '–' })] });
      const cancelBtn = uiButton({ label: 'Stop', icon: 'square', onClick: () => { hub.orderRestart = false; if (hub.abortRef) hub.abortRef.aborted = true; } });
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
      head.ui({ children: [title, progressEl, cancelBtn, refreshBtn, resumeBtn, gearBtn, closeBtn] });

      const tabs = uiTabs({ items: [{ value: 'media', label: 'Media' }, { value: 'links', label: 'Links' }, { value: 'ai', label: 'AI' }], value: 'media', onChange: (v) => setTab(v) });
      tabsEl = tabs;
      panelCountEl = uiText({ className: 'xft-count', value: '0 items' });
      // item-order control (0.23.0): ONE control for every tab — media
      // (all sub-tabs, all group modes) and links. Sits right of the item
      // count in the tab row; the count owns margin-left:auto, so this
      // lands at the row's right end next to it. A uiMenu in select mode
      // (0.35.0): the button reads 'Sort: <value>'.
      // 0.24.0: Default (stream order) | Latest (newest page/post first,
      // the reverse walk) | Reactions — 'page' renamed into Default
      const ordMenu = uiMenu({
        mode: 'select', prefix: 'Sort: ', value: settings.mediaOrder, className: 'xft-ordsel', title: 'Order items by',
        options: [{ value: 'default', label: 'Default' }, { value: 'latest', label: 'Latest' }, { value: 'react', label: 'Reactions' }],
        onChange: (v) => {
          saveViewScroll();
          settings.mediaOrder = v;
          saveSettings();
          restartFetchForOrder(); // newest-first switch mid-fetch resumes newest-first
          clearSelection(); // a re-ordered list redefines every Shift+click range
          paintSelection();
          clearVRows(); // resets lastPanelSignature — the re-render fires even on identical data
          renderPanelBody();
        }
      });
      panelOrdSel = ordMenu;
      tabs.ui({ children: [panelCountEl, ordMenu] });

      // group-by picker lives in the sub-tab row: flat | post | page | user.
      // Persisted in settings, so switching All/Image/Video keeps the group.
      const groupMenu = uiMenu({
        mode: 'select', prefix: 'Group: ', value: settings.mediaGroup, className: 'xft-gsel', title: 'Group media by',
        minWidth: 95, // the 0.33.1 native select's footprint (its option font ran wider than the panel font)
        options: [{ value: 'flat', label: 'Flat' }, { value: 'post', label: 'Post' }, { value: 'page', label: 'Page' }, { value: 'user', label: 'User' }],
        onChange: (v) => {
          saveViewScroll();
          settings.mediaGroup = v;
          saveSettings();
          clearVRows();
          renderPanelBody();
        }
      });
      mediaGroupSel = groupMenu;
      // bulk download: zips the current list (Pics/ + Videos/) as one file.
      // Select + button sit in ONE right-anchored cluster (.xft-subr owns
      // margin-left:auto): the Album sub-tab hides the group select, and a
      // bare button would slide left and read as a fifth sub-tab.
      const dlBtn = uiButton({ label: 'Download', className: 'xft-btn xft-dlbtn', onClick: startBulkDownload });
      dlBtnEl = dlBtn;
      updateDlBtn();
      const subR = uiEl({ tag: 'div', className: 'xft-subr' });
      // tile selection menu: All / None over the current list (Ctrl+click
      // and Shift+click on tiles do the rest). Media tab only.
      selWrapEl = uiMenu({
        mode: 'action', label: 'Select', className: 'xft-filter xft-selwrap', hidden: true,
        items: [{ value: 'all', label: 'All' }, { value: 'none', label: 'None' }],
        onSelect: (v) => {
          if (v === 'all') { for (const x of viewerItems) selectedUrls.add(x.url); } else { clearSelection(); }
          paintSelection();
        }
      });
      subR.ui({ children: [groupMenu, selWrapEl, dlBtn] });
      // media sub-tabs (All / Image / Video / Album), below the main tab row
      subtabsEl = uiTabs({
        className: 'xft-subtabs', itemClassName: 'xft-btn xft-subtab', variant: 'subtab', value: 'all', hidden: true,
        items: [{ value: 'all', label: 'All' }, { value: 'image', label: 'Image' }, { value: 'video', label: 'Video' }, { value: 'album', label: 'Album' }],
        onChange: (v) => setSubTab(v), children: [subR]
      });

      // bulk download dashboard: header (name / speed / stop), overall bar +
      // counts, live rows for in-flight files (+ pinned fails). The shell is
      // components (0.36.0): the bars are uiLayout, the texts uiText (legacy
      // classes kept on them), the bar a uiProgress whose fill width is
      // written through ui(). The three stat spans are created ONCE here —
      // rt-download patches them, it never rebuilds them
      dlNameEl = uiText({ className: 'xft-dlname' });
      dlSpdEl = uiText({ className: 'xft-dlspd' });
      dlStopEl = uiButton({ label: 'Stop', className: 'xft-btn xft-dlstop', onClick: () => { if (dlRun.running) startBulkDownload(); } });
      dlCloseEl = uiButton({ label: 'Close', icon: 'x', iconOnly: true, className: 'xft-btn xft-dlclose', hidden: true, onClick: () => { if (dlBarEl) dlBarEl.ui({ attrs: { hidden: true } }); } });
      dlRetryEl = uiButton({ label: 'Retry failed', className: 'xft-btn xft-dlretry', hidden: true, onClick: () => retryDlDownloads(dlRetryMode) });
      const dlTop = uiLayout({ className: 'xft-dltop', children: [dlNameEl, dlSpdEl, dlRetryEl, dlStopEl, dlCloseEl] });
      dlFillEl = uiProgress({ className: 'xft-dlprog' });
      dlPctEl = uiText({ className: 'xft-dlpct' });
      const dlProgRow = uiLayout({ className: 'xft-dlprogrow', children: [dlFillEl, dlPctEl] });
      dlStatsEl = uiLayout({ className: 'xft-dlstats', children: [uiText({}), uiText({}), uiText({})] });
      dlListEl = uiEl({ tag: 'div', className: 'xft-dlrows', attrs: { hidden: true } });
      dlBarEl = uiEl({ tag: 'div', className: 'xft-dlbar', attrs: { hidden: true }, children: [dlTop, dlProgRow, dlStatsEl, dlListEl] });

      linksBarEl = buildLinksBar();
      mediaBarEl = buildMediaBar();

      settingsView = buildSettingsView();
      panelBodyEl = uiEl({ tag: 'div', className: 'xft-body' });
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
      // the panel's notice line: one uiNote in the warning tone; rt-render
      // patches its text and visibility (0.36.0)
      noteEl = uiNote({ tone: 'warning', hidden: true });

      panel.ui({ children: [head, tabs, subtabsEl, mediaBarEl, dlBarEl, linksBarEl, settingsView, panelBodyEl, jumpTop, jumpBottom, noteEl] });
      document.body.appendChild(panel);
      setTab('media');
      buildEdgeButton();
      installScrollWatch();
      installGridResizeWatch();
    }

