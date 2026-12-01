// rt-settingsview: Settings form (General + Advanced groups, checkboxes for 1/0 flags, Save / Reset to defaults).
// Order-preserving slice of main()'s scope — shares main() scope; no imports.
    function buildSettingsView() {
      const wrap = document.createElement('div');
      wrap.className = 'xft-settings';
      // one row = <label> span + input. `parent` lets the two groups share it.
      const mkRow = (parent, labelText, input) => {
        const row = document.createElement('label');
        row.className = 'xft-set-row';
        const t = document.createElement('span');
        t.textContent = labelText;
        row.append(t, input);
        parent.appendChild(row);
        return input;
      };
      const mkField = (parent, labelText, value) => {
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.value = String(value);
        return mkRow(parent, labelText, inp);
      };
      // 1/0 flags are checkboxes in the form and STAY numbers in storage:
      // saves from earlier versions hold 1 / 0, not booleans
      const mkCheck = (parent, labelText, on) => {
        const inp = document.createElement('input');
        inp.type = 'checkbox';
        inp.className = 'xft-set-check';
        inp.checked = !!on;
        return mkRow(parent, labelText, inp);
      };
      const general = document.createElement('div');
      general.className = 'xft-set-group';
      const advanced = document.createElement('details');
      advanced.className = 'xft-set-adv';
      const advSummary = document.createElement('summary');
      advSummary.textContent = 'Advanced';
      const advBody = document.createElement('div');
      advBody.className = 'xft-set-group';
      advanced.append(advSummary, advBody);

      const inAuto = mkCheck(general, 'Auto fetch on load', settings.autoFetch);
      const inAnim = mkCheck(general, 'Force animations', settings.forceAnimations);
      const inDelay = mkField(general, 'Fetch delay (ms)', settings.delayMs);
      const inChunk = mkField(general, 'Render chunk', settings.chunkSize);
      const inRows = mkField(general, 'Panel row cap (Links)', settings.rowCap);
      const inBase = mkField(advBody, 'Base path override (auto-detected when blank)', settings.basePath);
      const inAlbumHosts = mkField(advBody, 'Album hosts (/d/ links, comma-separated; blank = defaults, none = off)', (settings.albumHosts || []).join(', '));
      const inGfileSalt = mkField(advBody, 'Gofile salt (website-token override)', settings.gofileSalt);

      const save = uiButton({ label: 'Save', onClick: () => {
        const num = (v, def) => {
          const n = parseInt(v, 10);
          return isFinite(n) && n > 0 ? n : def;
        };
        settings.autoFetch = inAuto.checked ? 1 : 0;
        settings.forceAnimations = inAnim.checked ? 1 : 0;
        settings.delayMs = num(inDelay.value, DEFAULT_SETTINGS.delayMs);
        settings.chunkSize = num(inChunk.value, DEFAULT_SETTINGS.chunkSize);
        settings.rowCap = num(inRows.value, DEFAULT_SETTINGS.rowCap);
        settings.basePath = inBase.value.trim().replace(/\/+$/, '');
        settings.albumHosts = inAlbumHosts.value.split(',').map((h) => h.trim().toLowerCase().replace(/^[*.]+/, '')).filter((h) => h.length >= 3 && /^[a-z0-9.*-]+$/.test(h));
        settings.gofileSalt = inGfileSalt.value.trim().slice(0, 64);
        applyAnimOverride();
        saveSettings();
        wrap.hidden = true;
        setTab(panelTab);
      } });
      // Reset only fills the form with the defaults — nothing is stored
      // until Save, so it needs no confirmation dialog
      const reset = uiButton({ label: 'Reset to defaults', onClick: () => {
        inAuto.checked = !!DEFAULT_SETTINGS.autoFetch;
        inAnim.checked = !!DEFAULT_SETTINGS.forceAnimations;
        inDelay.value = String(DEFAULT_SETTINGS.delayMs);
        inChunk.value = String(DEFAULT_SETTINGS.chunkSize);
        inRows.value = String(DEFAULT_SETTINGS.rowCap);
        inBase.value = DEFAULT_SETTINGS.basePath;
        inAlbumHosts.value = (DEFAULT_SETTINGS.albumHosts || []).join(', ');
        inGfileSalt.value = DEFAULT_SETTINGS.gofileSalt;
      } });
      const foot = document.createElement('div');
      foot.className = 'xft-set-foot';
      foot.append(save, reset);
      wrap.append(general, advanced, foot);
      wrap.hidden = true;
      return wrap;
    }

