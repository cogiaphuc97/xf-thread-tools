// rt-settings: GM storage read/write, AI key storage (GM-only), settings load/merge, selector merge (SEL), sleep/route/threadId/threadKey helpers, page-number readers.
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    // ---------- settings (GM_setValue-backed; localStorage fallback) ----------
    function readStore(key, def) {
      try {
        if (typeof GM_getValue === 'function') {
          const v = GM_getValue(key);
          return v === undefined || v === null ? def : v;
        }
      } catch (e) { /* fall through */ }
      try {
        if (typeof localStorage !== 'undefined') {
          const v = localStorage.getItem(key);
          return v === null ? def : JSON.parse(v);
        }
      } catch (e) { /* fall through */ }
      return def;
    }
    function writeStore(key, val) {
      try {
        if (typeof GM_setValue === 'function') { GM_setValue(key, val); return; }
      } catch (e) { /* fall through */ }
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(key, JSON.stringify(val));
      } catch (e) { /* ignore */ }
    }

    // Legacy provider secret (AI_KEY): Ollama-only phase (SPEC-02 R7) — the
    // old GM-stored key is left untouched (never silently deleted), but it is
    // NOT loaded into runtime settings, so no request can send it. The
    // settings save also strips any aiKey field.
    let explicitBasePath = '';
    function saveSettings() {
      writeStore(SETTINGS_KEY, Object.assign({}, settings, { basePath: explicitBasePath, aiKey: undefined }));
    }

    const settings = Object.assign({}, DEFAULT_SETTINGS, readStore(SETTINGS_KEY, {}));
    settings.aiKey = '';
    // auto-fetch page limit: non-negative integer; invalid/negative/absent -> 0 (unlimited)
    const afm = Number(settings.autoFetchMaxPages);
    settings.autoFetchMaxPages = isFinite(afm) && afm > 0 ? Math.floor(afm) : 0;
    // albumHosts: central normalization (R5) — blank/absent adopts shipped
    // defaults, explicit 'none' (or a saved [] opt-out) yields [], otherwise
    // trimmed lowercase hosts. Same helper runs on load and Settings save.
    settings.albumHosts = normalizeAlbumHosts(settings.albumHosts);
    // gofile wt salt override: keep it a compact token shape when present
    if (typeof settings.gofileSalt !== 'string') settings.gofileSalt = '';
    settings.gofileSalt = settings.gofileSalt.trim().slice(0, 64);
    // Ollama-only phase: no provider picker — coerce stale stored presets and
    // drop bases that point at the old default so the UI shows one truth
    if (settings.aiProvider !== 'ollama') settings.aiProvider = 'ollama';
    if (settings.aiBase === 'https://api.openai.com/v1') settings.aiBase = '';
    // 0.24.0 order modes are default | latest | react — coerce anything
    // else (incl. 'page' stored 0.23.2–0.23.3) so the select never shows
    // a ghost option
    if (settings.mediaOrder !== 'default' && settings.mediaOrder !== 'latest' && settings.mediaOrder !== 'react') settings.mediaOrder = 'default';
    if (!settings.selectors || typeof settings.selectors !== 'object') settings.selectors = {};
    const SEL = Object.assign({}, BASE_SEL, settings.selectors);
    // SPEC-02 R2: stored basePath is the explicit user override only; the
    // route-inferred base is runtime-only and never saved back.
    explicitBasePath = typeof settings.basePath === 'string' ? settings.basePath.trim().replace(/\/+$/, '') : '';

    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    // ---------- step 3: thread meta ----------
    // XF ships two thread routes: /threads/{slug}.{id} and the short /t/{slug}.{id}.
    // Remember BOTH the prefix and the full slug segment: rebuilt URLs must
    // reuse the exact route the user is on (some sites' WAF/SEO rules 404 or
    // redirect slugless /threads/{id} shapes). Subpath installs
    // (/phpBB2/threads/…) are captured too: everything before the route
    // prefix becomes the default basePath (user-set basePath still wins).
    const foundRoute = (function () {
      const m = location.pathname.match(/^(.*?\/)?(threads|t)\/([^/?#]+)/);
      if (!m) return null;
      const seg = safeDecodeRouteSeg(m[3]);
      const dot = seg.lastIndexOf('.');
      const tail = dot >= 0 ? seg.slice(dot + 1) : seg;
      return { prefix: m[2], seg: seg, id: /^\d+$/.test(tail) ? tail : seg, base: m[1] ? m[1].replace(/\/+$/, '') : '' };
    })();
    // Non-XF pages (TikTok shell) boot the same main() scope: fall back to an
    // empty route instead of aborting, so no top-level XF code dereferences
    // null. On XF thread routes the inferred values are unchanged.
    const xfRouteOk = !!foundRoute;
    const route = foundRoute || { prefix: '', seg: '', id: '', base: '' };
    const threadId = route.id;
    // basePath '' = auto: page-walk URLs reuse the subpath the thread was
    // actually browsed under (root installs collapse to ''). An explicitly
    // stored basePath overrides (exotic mounts where fetching must target a
    // different base than browsing). Effective only — saveSettings persists
    // explicitBasePath, never the inferred base.
    settings.basePath = explicitBasePath || route.base;

    // R1: namespace every per-thread cache/chat key by origin + effective
    // base + route prefix + thread id so subpath forums and matched origins
    // with the same numeric thread id never collide.
    const threadKey = threadKeyFor(location.origin, settings.basePath, route.prefix, route.id);

    function getCurrentPage() {
      return pageFromPathname(location.pathname);
    }

    function getPageCount() {
      const nav = document.querySelector(SEL.pageNav);
      if (!nav) return 1;
      let max = 1;
      nav.querySelectorAll(SEL.pageNavPage).forEach((el) => {
        const t = (el.textContent || '').trim();
        if (/^\d+$/.test(t)) max = Math.max(max, parseInt(t, 10));
      });
      if (max === 1) {
        nav.querySelectorAll('a[href*="page-"]').forEach((a) => {
          const m = (a.getAttribute('href') || '').match(/page-(\d+)/);
          if (m) max = Math.max(max, parseInt(m[1], 10));
        });
      }
      return max;
    }

