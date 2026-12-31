// rt-settingsview: Settings form (General + Advanced groups, checkboxes for 1/0 flags, Save / Reset to defaults).
// Order-preserving slice of main()'s scope — shares main() scope; no imports.
    let cacheUsageEl = null;
    let cacheClearEl = null;
    let cacheClearConfirmAt = 0;
    let cacheClearTimer = 0;

    function refreshSettingsUsage(msg) {
      if (!cacheUsageEl) return;
      const base = (typeof cache !== 'undefined' && typeof cache.usageText === 'function') ? cache.usageText() : 'Cache: unavailable';
      cacheUsageEl.ui({ value: msg ? base + ' — ' + msg : base });
    }
    function resetCacheClearBtn() {
      clearTimeout(cacheClearTimer);
      cacheClearConfirmAt = 0;
      if (cacheClearEl) cacheClearEl.ui({ label: 'Clear cache', title: 'Remove cached threads and thumbnails' });
    }
    function onCacheClearClick() {
      if (hub.fetchRunning || (typeof dlRun !== 'undefined' && dlRun && dlRun.running)) {
        resetCacheClearBtn();
        refreshSettingsUsage('Stop the active download/fetch first.');
        return;
      }
      if (cacheClearConfirmAt && Date.now() - cacheClearConfirmAt < 3000) {
        resetCacheClearBtn();
        // stop in-flight live unlock before clearing so it cannot write back
        // into the cache between clearAll() and resetThreadRuntime()
        if (typeof invalidateLiveHideUnlock === 'function') invalidateLiveHideUnlock();
        Promise.resolve(cache.clearAll()).then(() => {
          // SPEC-02 R6: clear live runtime too (ghost records, grid, auto-fetch
          // latch) via the SPEC-01 helper when built; fallback rerenders.
          if (typeof resetThreadRuntime === 'function') resetThreadRuntime();
          else if (panelIsOpen()) { lastPanelSignature = ''; renderPanelBody(); }
          refreshSettingsUsage('Cache cleared.');
        }, () => refreshSettingsUsage('Could not clear cache.'));
        return;
      }
      cacheClearConfirmAt = Date.now();
      cacheClearEl.ui({ label: 'Confirm clear', title: 'Click again within 3s to clear cached data' });
      refreshSettingsUsage('Click again to confirm.');
      cacheClearTimer = setTimeout(() => { resetCacheClearBtn(); refreshSettingsUsage(); }, 3000);
    }

    function buildSettingsView() {
      // the drawer is a uiSurface (0.38.0): xft-vwin / xft-vclose and the
      // 160ms close timer live in the component; Save hides it at once
      const wrap = uiSurface({ kind: 'settings' });
      // one row = a uiField (label span + control). `parent` lets the two
      // groups share it; the field is returned so Save / Reset can reach
      // its control (reads .value / .checked, writes through ui())
      // `parent` is an element or an array the collapsible renders later
      const mkRow = (parent, labelText, control) => {
        const row = uiField({ label: labelText, control });
        if (Array.isArray(parent)) parent.push(row); else parent.appendChild(row);
        return row;
      };
      const mkField = (parent, labelText, value) => {
        const inp = uiTextInput({ value: String(value) });
        return { row: mkRow(parent, labelText, inp), inp };
      };
      // 1/0 flags are checkboxes in the form and STAY numbers in storage:
      // saves from earlier versions hold 1 / 0, not booleans
      const mkCheck = (parent, labelText, on) => {
        const inp = uiCheckbox({ checked: !!on, className: 'xft-set-check' });
        return { row: mkRow(parent, labelText, inp), inp };
      };
      const general = uiEl({ tag: 'div', className: 'xft-set-group' });
      const advRows = [];

      const inAuto = mkCheck(general, 'Auto fetch on panel open', settings.autoFetch).inp;
      const inAutoMax = mkField(general, 'Auto-fetch page limit (0 = all)', settings.autoFetchMaxPages).inp;
      const inAnim = mkCheck(general, 'Force animations', settings.forceAnimations).inp;
      const inSuk = mkCheck(general, 'Torrent search on posts', settings.sukebeiSearch).inp;
      const inDelay = mkField(general, 'Fetch delay (ms)', settings.delayMs).inp;
      const inChunk = mkField(general, 'Render chunk', settings.chunkSize).inp;
      const inRows = mkField(general, 'Panel row cap (Links)', settings.rowCap).inp;
      const inBase = mkField(advRows, 'Base path override (auto-detected when blank)', explicitBasePath).inp;
      const inAlbumHosts = mkField(advRows, 'Album hosts (/d/ links, comma-separated; blank = defaults, none = off)', (settings.albumHosts && settings.albumHosts.length) ? settings.albumHosts.join(', ') : 'none').inp;
      const inGfileSalt = mkField(advRows, 'Gofile salt (website-token override)', settings.gofileSalt).inp;
      cacheUsageEl = uiText({ value: cache.usageText(), className: 'xft-set-cache' });
      cacheClearEl = uiButton({ label: 'Clear cache', title: 'Remove cached threads and thumbnails', variant: 'ghost', size: 'sm', onClick: onCacheClearClick });
      mkRow(advRows, 'Cache', [cacheUsageEl, cacheClearEl]);
      const advanced = uiCollapsible({ label: 'Advanced', children: advRows });

      const save = uiButton({ label: 'Save', onClick: () => {
        const num = (v, def) => {
          const n = parseInt(v, 10);
          return isFinite(n) && n > 0 ? n : def;
        };
        settings.autoFetch = inAuto.checked ? 1 : 0;
        const autoMax = parseInt(inAutoMax.value, 10);
        settings.autoFetchMaxPages = isFinite(autoMax) && autoMax > 0 ? autoMax : 0;
        settings.forceAnimations = inAnim.checked ? 1 : 0;
        settings.sukebeiSearch = inSuk.checked ? 1 : 0;
        settings.delayMs = num(inDelay.value, DEFAULT_SETTINGS.delayMs);
        settings.chunkSize = num(inChunk.value, DEFAULT_SETTINGS.chunkSize);
        settings.rowCap = num(inRows.value, DEFAULT_SETTINGS.rowCap);
        explicitBasePath = inBase.value.trim().replace(/\/+$/, '');
        settings.basePath = explicitBasePath || route.base;
        const hosts = normalizeAlbumHosts(inAlbumHosts.value);
        settings.albumHosts = hosts;
        inAlbumHosts.ui({ value: hosts.length ? hosts.join(', ') : 'none' });
        settings.gofileSalt = inGfileSalt.value.trim().slice(0, 64);
        applyAnimOverride();
        saveSettings();
        applySukebeiSetting();
        refreshSettingsUsage();
        wrap.ui({ open: 'instant' });
        setTab(panelTab);
      } });
      // Reset only fills the form with the defaults — nothing is stored
      // until Save, so it needs no confirmation dialog
      const reset = uiButton({ label: 'Reset to defaults', onClick: () => {
        inAuto.ui({ checked: !!DEFAULT_SETTINGS.autoFetch });
        inAutoMax.ui({ value: String(DEFAULT_SETTINGS.autoFetchMaxPages) });
        inAnim.ui({ checked: !!DEFAULT_SETTINGS.forceAnimations });
        inSuk.ui({ checked: !!DEFAULT_SETTINGS.sukebeiSearch });
        inDelay.ui({ value: String(DEFAULT_SETTINGS.delayMs) });
        inChunk.ui({ value: String(DEFAULT_SETTINGS.chunkSize) });
        inRows.ui({ value: String(DEFAULT_SETTINGS.rowCap) });
        inBase.ui({ value: DEFAULT_SETTINGS.basePath });
        inAlbumHosts.ui({ value: normalizeAlbumHosts(DEFAULT_SETTINGS.albumHosts).join(', ') });
        inGfileSalt.ui({ value: DEFAULT_SETTINGS.gofileSalt });
      } });
      const foot = uiEl({ tag: 'div', className: 'xft-set-foot', children: [save, reset] });
      wrap.ui({ children: [general, advanced, foot] });
      return wrap;
    }

