// rt-viewstate: View state (tab/subtab/scroll memory per view), viewer state vars, render queue flag, mkBtn button helper.
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    let settingsView = null;
    let panelTab = 'files';
    let panelSubTab = 'all';        // media sub-tab: all | image | video | album
    // every view (tab × sub-tab × group) remembers its own scroll position —
    // switching views restores where the user left THAT list, it must not
    // inherit the scroll of the list being left
    const scrollMemory = {};
    let lastRenderedView = null;
    let lastUserScrollAt = 0; // ANY user scroll (wheel/drag/keys) — restores must not fight an active scroller
    let programmaticScrollAt = 0; // last time OUR code wrote the scroll position (apply/jump/normalizer)
    function viewKey() { return panelTab === 'links' ? 'links' : panelTab === 'ai' ? 'ai' : panelSubTab + ':' + settings.mediaGroup; }
    function saveViewScroll() { if (panelBodyEl) scrollMemory[viewKey()] = panelBodyEl.scrollTop; }
    // smooth for short hops, instant for long jumps (a smooth glide across
    // 50k px is a blur, not an animation). The bottom target re-asserts for
    // a couple of frames; renderSlice fires synchronously so a windowed
    // grid lands on RENDERED rows, never a blank frame.
    function jumpScroll(top) {
      if (!panelBodyEl) return;
      const apply = (n, smooth) => {
        if (!panelBodyEl || n < 0) return;
        const target = top ? 0 : panelBodyEl.scrollHeight - panelBodyEl.clientHeight;
        const far = Math.abs(target - panelBodyEl.scrollTop) > 4000;
        programmaticScrollAt = performance.now();
        panelBodyEl.scrollTo({ top: target, behavior: smooth && !far ? 'smooth' : 'auto' });
        renderSlice();
        if (!top) requestAnimationFrame(() => apply(n - 1, false));
      };
      apply(3, true);
    }
    let subtabsEl = null;
    let mediaGroupSel = null; // group-by select (hidden on the Album sub-tab — grouping is forced there)
    // tile selection (0.31): URLs of selected media items. Runtime only —
    // never persisted, never part of the render signature. State lives here
    // (not in the DOM) because the virtualizer recycles rows: a checkbox's
    // checked property dies the moment its row is pooled.
    let selectedUrls = new Set();
    let selAnchorUrl = '';          // URL of the last plain click (Shift+click range start). A URL, never an
                                   // index: viewerItems is rebuilt on every render and indexes shift.
    function clearSelection() { selectedUrls = new Set(); selAnchorUrl = ''; }
    function toggleSelected(url) { if (selectedUrls.has(url)) selectedUrls.delete(url); else selectedUrls.add(url); }
    let selWrapEl = null;     // tile-selection Select menu control (Media tab only)
    let panelOrdSel = null;   // sort select (no effect on the AI tab — hidden there)
    let subTabBtns = {};
    let linksBarEl = null;
    let linkSearchEl = null;
    let linkUserSel = null;         // Set of allowed authors; null = no filter
    let linkDomainSel = null;       // Set of allowed domains; null = no filter
    let viewerItems = [];           // media items the fullscreen viewer navigates
    let viewerIndex = -1;
    let viewerKeyHandler = null;
    let rowLimit = settings.rowCap;
    let renderQueued = false;

    // `icon` (optional Lucide name) goes before the label. `iconOnly` shows
    // the icon alone: the label becomes screen-reader text + the tooltip, but
    // textContent still carries it, so label-based lookups keep working.
    function mkBtn(label, fn, cls, icon, iconOnly) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls || 'xft-btn';
      if (iconOnly) {
        b.className += ' xft-btn-icon';
        b.title = label;
      }
      if (icon) b.appendChild(iconEl(icon, icon === 'play' || icon === 'square'));
      const t = document.createElement('span');
      if (iconOnly) t.className = 'xft-sr';
      t.textContent = label;
      b.appendChild(t);
      b.addEventListener('click', fn);
      return b;
    }

