// rt-tk-ui: TikTok panel/grid/viewer/login wall (SPEC-T4).
// Declarations and state only at fragment top level; DOM work starts when
// tkUiInit() is called from initTikTok() (rt-tk-boot.js). All elements come
// from the shared ui* components; no inline style writes, no innerHTML.

const TK_UI_LOCAL_RE = /^(localhost|127\.0\.0\.1)$/;
const TK_UI_GRID_GAP = 6;
const TK_UI_HEAD_H = 30;

// Login-wall shape selectors (conservative, no hostnames):
//  - neutral fixture/marker attribute data-xft-tk-login
//  - modal dialog (role=dialog + aria-modal) that actually carries a login
//    form (password field or username field) — arbitrary dialogs/menus and
//    verification/challenge modals (no credential form) never match.
// Shape notes must be re-verified on a live logged-out page before release;
// never hide any #xft-* node of ours.
const TK_WALL_SELECTORS = [
  '[data-xft-tk-login="1"]',
  '[role="dialog"][aria-modal="true"]:has(form input[type="password"])',
  '[role="dialog"][aria-modal="true"]:has(form input[name="username"])',
  '[role="dialog"][aria-modal="true"]:has(form input[autocomplete="username"])'
];

let tkUiInited = false;
let tkUiPanel = null;
let tkUiEdge = null;
let tkUiBody = null;
let tkUiGrid = null;
let tkUiTitleEl = null;
let tkUiCountEl = null;
let tkUiNoteEl = null;
let tkUiTabsEl = null;
let tkUiSettingsView = null;
let tkUiSettingsOpen = false;
let tkUiScanBtn = null;
let tkUiStopBtn = null;
let tkUiRescanBtn = null;
let tkUiGearBtn = null;
let tkUiCloseBtn = null;
let tkUiDlAllBtn = null;
let tkUiDlSelBtn = null;
let tkUiDlHostEl = null;
let tkUiGroupMenu = null;
let tkUiSetDismissEl = null;
let tkUiSetAutoEl = null;
let tkUiSetMaxEl = null;
let tkUiFilter = 'all';
let tkUiSelected = new Set();
let tkUiAutoScanLatch = false;
let tkUiPanelOpen = false;
let tkUiHasOpened = false;
let tkUiLocalNotice = '';
let tkUiLastDownload = null;

let tkUiViewer = null;
let tkUiViewerKey = '';
let tkUiViewerIndex = -1;
let tkUiViewerItems = [];
let tkUiViewerKeyHandler = null;
let tkUiViewerSig = '';
let tkUiViewerPreviewUrl = '';

let tkUiRouteKeyCur = '';
let tkUiRouteStarted = false;
let tkUiRouteTimer = 0;
let tkUiPopHandler = null;

let tkUiProbeRowH = 0;
let tkUiProbeWidth = -1;
let tkUiGridEntries = null;
let tkUiGridMetrics = null;
let tkUiGridItems = [];
let tkUiGridSig = '';
let tkUiTileRefs = new Map();

let tkWallObserver = null;
let tkWallTimer = 0;
let tkWallEnabled = false;

// ---- settings ---------------------------------------------------------------

function tkUiSettings() {
  return tkSettings(readStore(TK_SETTINGS_KEY, {}));
}

function tkUiSyncSettingControls(st) {
  const s = st || tkUiSettings();
  if (tkUiSetDismissEl) tkUiSetDismissEl.ui({ checked: s.dismissLoginWall === 1 });
  if (tkUiSetAutoEl) tkUiSetAutoEl.ui({ checked: s.autoScan === 1 });
  if (tkUiSetMaxEl) tkUiSetMaxEl.ui({ value: String(s.maxPosts) });
  if (tkUiGroupMenu) tkUiGroupMenu.ui({ value: s.groupByPost === 1 ? 'group' : 'flat' });
}

function tkUiApplyGridMode() {
  if (tkUiBody) tkUiBody.scrollTop = 0;
  tkUiGridSig = '';
  if (tkUiHasOpened) tkUiRender();
}

function tkUiSetGridMode(v) {
  const next = tkSettings(Object.assign({}, tkUiSettings(), { groupByPost: v ? 1 : 0 }));
  writeStore(TK_SETTINGS_KEY, next);
  tkUiSyncSettingControls(next);
  tkUiApplyGridMode();
}

function tkUiOnSettingChange() {
  const cur = tkUiSettings();
  const raw = {
    dismissLoginWall: tkUiSetDismissEl && tkUiSetDismissEl.checked ? 1 : 0,
    autoScan: tkUiSetAutoEl && tkUiSetAutoEl.checked ? 1 : 0,
    maxPosts: tkUiSetMaxEl && tkUiSetMaxEl.value !== undefined ? tkUiSetMaxEl.value : cur.maxPosts
  };
  const next = tkSettings(Object.assign({}, cur, raw));
  writeStore(TK_SETTINGS_KEY, next);
  tkUiSyncSettingControls(next);
  applyLoginWallSetting();
}

function tkUiSetSetting(obj) {
  const cur = tkUiSettings();
  const next = tkSettings(Object.assign({}, cur, obj && typeof obj === 'object' ? obj : {}));
  writeStore(TK_SETTINGS_KEY, next);
  tkUiSyncSettingControls(next);
  applyLoginWallSetting();
  if (next.groupByPost !== cur.groupByPost) tkUiApplyGridMode();
  return next;
}

// ---- login wall dismissal ---------------------------------------------------

function tkWallContainsXft(el) {
  try {
    if (!el) return false;
    if (el.id && el.id.indexOf('xft-') === 0) return true;
    if (el.closest && el.closest('#xft-panel,#xft-viewer,#xft-edge-btn,[id^="xft-"]')) return true;
  } catch (e) { /* ignore */ }
  return false;
}

function tkWallMatchesLoginForm(el) {
  if (!el || !el.getAttribute) return false;
  if (el.getAttribute('role') !== 'dialog' || el.getAttribute('aria-modal') !== 'true') return false;
  try {
    return !!(el.querySelector('form input[type="password"]')
      || el.querySelector('form input[name="username"]')
      || el.querySelector('form input[autocomplete="username"]'));
  } catch (e) { return false; }
}

function tkWallClearMarks() {
  if (typeof document === 'undefined' || !document.querySelectorAll) return;
  try {
    const old = document.querySelectorAll('[data-xft-tk-hide="1"]');
    for (let i = 0; i < old.length; i++) old[i].removeAttribute('data-xft-tk-hide');
  } catch (e) { /* ignore */ }
}

function tkWallSyncMarks(matched) {
  if (typeof document === 'undefined' || !document.querySelectorAll) return;
  const seen = matched || new Set();
  try {
    const old = document.querySelectorAll('[data-xft-tk-hide="1"]');
    for (let i = 0; i < old.length; i++) {
      if (!seen.has(old[i])) old[i].removeAttribute('data-xft-tk-hide');
    }
    seen.forEach(function (el) {
      if (el && el.getAttribute && el.getAttribute('data-xft-tk-hide') !== '1') el.setAttribute('data-xft-tk-hide', '1');
    });
  } catch (e) { /* ignore */ }
}

function tkWallFindOverlays() {
  if (typeof document === 'undefined' || !document.querySelectorAll) return false;
  const matched = new Set();
  const add = function (el) { if (el && !tkWallContainsXft(el)) matched.add(el); };
  for (let i = 0; i < TK_WALL_SELECTORS.length; i++) {
    let list;
    try { list = document.querySelectorAll(TK_WALL_SELECTORS[i]); } catch (e) { continue; }
    for (let j = 0; j < list.length; j++) add(list[j]);
  }
  // Fallback when :has() is unsupported: match the same conservative dialog
  // shape directly and mark it for the attribute-based CSS rule.
  try {
    const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
    for (let j = 0; j < dialogs.length; j++) {
      if (tkWallMatchesLoginForm(dialogs[j])) add(dialogs[j]);
    }
  } catch (e) { /* ignore */ }
  tkWallSyncMarks(matched);
  return matched.size > 0;
}

function tkWallSetAttr(on) {
  try {
    const html = document.documentElement;
    if (!html) return;
    if (on) {
      if (html.getAttribute('data-xft-tk-nowall') !== '1') html.setAttribute('data-xft-tk-nowall', '1');
    } else {
      if (html.hasAttribute('data-xft-tk-nowall')) html.removeAttribute('data-xft-tk-nowall');
      tkWallClearMarks();
    }
  } catch (e) { /* ignore */ }
}

function tkWallScan() {
  if (!tkWallEnabled) { tkWallSetAttr(false); return; }
  const kind = (tkHub.route && tkHub.route.kind) || '';
  if (kind === 'login') { tkWallSetAttr(false); return; }
  tkWallSetAttr(tkWallFindOverlays());
}

function tkWallObserveStart() {
  if (tkWallObserver) return;
  if (typeof MutationObserver !== 'function' || typeof document === 'undefined' || !document.documentElement) return;
  try {
    tkWallObserver = new MutationObserver(function () {
      if (!tkWallEnabled) return;
      if (tkWallTimer) return;
      tkWallTimer = setTimeout(function () {
        tkWallTimer = 0;
        tkWallScan();
      }, 100);
    });
    tkWallObserver.observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) { tkWallObserver = null; }
}

function tkWallObserveStop() {
  if (tkWallTimer) {
    try { clearTimeout(tkWallTimer); } catch (e) { /* ignore */ }
    tkWallTimer = 0;
  }
  if (tkWallObserver) {
    try { tkWallObserver.disconnect(); } catch (e) { /* ignore */ }
    tkWallObserver = null;
  }
}

function applyLoginWallSetting() {
  const st = tkUiSettings();
  const on = st.dismissLoginWall === 1;
  tkWallEnabled = on;
  if (on) {
    tkWallObserveStart();
    tkWallScan();
  } else {
    tkWallObserveStop();
    tkWallSetAttr(false);
  }
}

// ---- data helpers -----------------------------------------------------------

function tkUiHubPosts() {
  const out = [];
  for (let i = 0; i < tkHub.order.length; i++) {
    const p = tkHub.posts.get(tkHub.order[i]);
    if (p) out.push(p);
  }
  return out;
}

function tkUiFilterMatch(it) {
  if (!it) return false;
  if (tkUiFilter === 'video') return it.kind === 'video';
  if (tkUiFilter === 'image') return it.kind === 'image';
  return true;
}

function tkUiSortedItems(p) {
  const list = Array.isArray(p && p.items) ? p.items.slice() : [];
  list.sort(function (a, b) {
    return (Number(a && a.index) || 0) - (Number(b && b.index) || 0);
  });
  return list;
}

function tkUiCounts() {
  const c = { all: 0, video: 0, image: 0 };
  const posts = tkUiHubPosts();
  for (let i = 0; i < posts.length; i++) {
    const list = tkUiSortedItems(posts[i]);
    for (let j = 0; j < list.length; j++) {
      const it = list[j];
      c.all += 1;
      if (it.kind === 'video') c.video += 1;
      else if (it.kind === 'image') c.image += 1;
    }
  }
  return c;
}

function tkUiFilteredItems() {
  const items = [];
  const posts = tkUiHubPosts();
  for (let i = 0; i < posts.length; i++) {
    const list = tkUiSortedItems(posts[i]);
    for (let j = 0; j < list.length; j++) {
      if (tkUiFilterMatch(list[j])) items.push(list[j]);
    }
  }
  return items;
}

function tkUiBuildEntries() {
  const entries = [];
  const items = [];
  const posts = tkUiHubPosts();
  const grouped = tkUiSettings().groupByPost === 1;
  for (let i = 0; i < posts.length; i++) {
    const p = posts[i];
    const list = tkUiSortedItems(p);
    const shown = [];
    for (let j = 0; j < list.length; j++) {
      if (tkUiFilterMatch(list[j])) shown.push(list[j]);
    }
    if (!shown.length) continue;
    if (grouped) entries.push({ hdr: 'main', postId: String(p.id), count: shown.length });
    for (let j = 0; j < shown.length; j++) {
      if (grouped) {
        // grouped mode: one post's items never share a row with the next post
        if ((j % 4) === 0) {
          const chunk = shown.slice(j, j + 4);
          const idxs = [];
          for (let k = 0; k < chunk.length; k++) {
            idxs.push(items.length);
            items.push(chunk[k]);
          }
          entries.push({ row: chunk, idxs: idxs });
        }
      } else {
        items.push(shown[j]);
      }
    }
  }
  if (!grouped) {
    for (let j = 0; j < items.length; j += 4) {
      const chunk = items.slice(j, j + 4);
      const idxs = [];
      for (let k = 0; k < chunk.length; k++) idxs.push(j + k);
      entries.push({ row: chunk, idxs: idxs });
    }
  }
  return { entries: entries, items: items };
}

function tkUiSiteTag() {
  try {
    if (typeof siteTagFromHost === 'function' && typeof location !== 'undefined') return siteTagFromHost(location.hostname);
  } catch (e) { /* ignore */ }
  return 'Site';
}

function tkUiDetailUrl(it) {
  if (!it) return '';
  if (it.kind === 'video') {
    const pv = tkPickPreview(it);
    return pv && pv.url ? pv.url : '';
  }
  const bi = tkPickBestImage(it);
  return bi && bi.url ? bi.url : '';
}

// ---- grid -------------------------------------------------------------------

function tkUiEnsureProbeRow() {
  if (!tkUiGrid) return 100;
  const w = tkUiGrid.clientWidth;
  if (w > 0 && (tkUiProbeWidth < 0 || Math.abs(w - tkUiProbeWidth) >= 1 || !(tkUiProbeRowH > 0))) {
    const row = uiEl({
      tag: 'div',
      className: 'xft-vrow xft-tk-row xft-tk-probe',
      children: [
        uiEl({ tag: 'div', className: 'xft-cell xft-tk-cell' }),
        uiEl({ tag: 'div', className: 'xft-cell xft-tk-cell' }),
        uiEl({ tag: 'div', className: 'xft-cell xft-tk-cell' }),
        uiEl({ tag: 'div', className: 'xft-cell xft-tk-cell' })
      ]
    });
    tkUiGrid.appendChild(row);
    let h = 0;
    try { h = row.getBoundingClientRect().height; } catch (e) { h = 0; }
    try { row.remove(); } catch (e) { /* ignore */ }
    if (h > 0) {
      tkUiProbeRowH = h;
      tkUiProbeWidth = w;
    }
  }
  return tkUiProbeRowH > 0 ? tkUiProbeRowH : 100;
}

function tkUiEmptyMessage(counts) {
  const route = tkHub.route || {};
  const sc = tkHub.scan || {};
  if (sc.notice) return sc.notice;
  if (counts && counts.all > 0) {
    if (tkUiFilter === 'video') return 'No videos in this list.';
    if (tkUiFilter === 'image') return 'No photos in this list.';
  }
  if (route.kind === 'post' || route.kind === 'embed') return 'No media found for this post — try Rescan.';
  if (route.kind === 'short') return 'No media found for this link — try Rescan.';
  if (route.kind === 'profile') {
    if (sc.state === 'scanning') return 'Scanning profile…';
    if (sc.state === 'idle') return 'Click Scan to load this profile.';
    if (sc.state === 'stopped') return 'Scan stopped — click Resume to continue.';
    if (sc.state === 'paused' || sc.state === 'error') return 'Scan paused — try Rescan.';
    return 'No media items found.';
  }
  return 'No media items.';
}

function tkUiBuildTile(it) {
  const key = String(it.key);
  const selected = tkUiSelected.has(key);
  let frame = null;
  const children = [];
  let poster = '';
  if (it.kind === 'video') {
    const pv = tkPickPreview(it);
    poster = it.poster || (pv && pv.url) || '';
  } else {
    const bi = tkPickBestImage(it);
    poster = it.poster || (bi && bi.url) || '';
  }
  if (poster) {
    const im = uiEl({
      tag: 'img',
      className: 'xft-ok',
      attrs: { src: poster, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' }
    });
    im.addEventListener('error', function () {
      try { im.ui({ attrs: { src: null } }); } catch (e) { /* ignore */ }
      if (frame) frame.ui({ state: 'broken' });
    });
    children.push(im);
  } else {
    children.push(uiEl({ tag: 'span', className: 'xft-tk-ph', children: uiIcon(it.kind === 'video' ? 'play' : 'images') }));
  }
  if (it.kind === 'video') children.push(uiBadge({ label: '', icon: 'play', className: 'xft-cell-badge' }));
  children.push(uiText({ className: 'xft-cell-label', value: '#' + ((Number(it.index) || 0) + 1) }));
  const cb = uiCheckbox({
    className: 'xft-selbox',
    checked: selected,
    onChange: function () { tkUiToggleSelect(key); }
  });
  cb.addEventListener('click', function (e) { e.stopPropagation(); });
  children.push(cb);
  frame = uiMediaFrame({
    className: 'xft-cell xft-tk-cell' + (selected ? ' xft-sel' : ''),
    attrs: { 'data-tk-key': key, 'data-tk-kind': it.kind },
    children: children
  });
  frame.addEventListener('click', function (e) {
    if (e.target === cb) return;
    if (e.target && e.target.closest && e.target.closest('input.xft-selbox')) return;
    tkUiOpenViewerByKey(key);
  });
  tkUiTileRefs.set(key, { frame: frame, cb: cb });
  return frame;
}

function tkUiToggleSelect(key) {
  if (tkUiSelected.has(key)) tkUiSelected.delete(key);
  else tkUiSelected.add(key);
  const ref = tkUiTileRefs.get(key);
  if (ref) {
    const on = tkUiSelected.has(key);
    ref.cb.ui({ checked: on });
    ref.frame.ui({ className: 'xft-cell xft-tk-cell' + (on ? ' xft-sel' : '') });
  }
  tkUiUpdateDownloadButtons();
}

function tkUiRenderWindow(force) {
  if (!tkUiGrid || !tkUiBody || !tkUiGridEntries || !tkUiGridMetrics) return;
  const entries = tkUiGridEntries;
  const metrics = tkUiGridMetrics;
  if (!entries.length) return;
  const bodyRect = tkUiBody.getBoundingClientRect();
  const gridRect = tkUiGrid.getBoundingClientRect();
  const gridTop = gridRect.top - bodyRect.top + tkUiBody.scrollTop;
  const scrollTop = tkUiBody.scrollTop || 0;
  const viewH = tkUiBody.clientHeight || 600;
  const overscan = 700;
  const viewTop = scrollTop - gridTop - overscan;
  const viewBot = scrollTop - gridTop + viewH + overscan;
  const rng = windowRange(metrics.top, metrics.h, viewTop, viewBot);
  let first = rng[0];
  let last = rng[1];
  if (last < first || first < 0) {
    first = 0;
    last = Math.min(entries.length - 1, 4);
  }
  if (first > entries.length - 1) first = entries.length - 1;
  if (last < first) last = first;
  const total = metrics.total;
  const sig = [
    tkUiFilter, tkHub.version, first, last, entries.length,
    Math.round(total * 100) / 100, Math.round(tkUiProbeRowH * 100) / 100
  ].join('|');
  if (!force && sig === tkUiGridSig) return;
  tkUiGridSig = sig;

  const topH = metrics.top[first];
  const lastEnd = metrics.top[last] + metrics.h[last];
  const bottomH = Math.max(0, total - (lastEnd + TK_UI_GRID_GAP));
  const topSp = uiMediaFrame({ className: 'xft-tk-sp' });
  topSp.ui({ box: { w: 0, h: topH } });
  const botSp = uiMediaFrame({ className: 'xft-tk-sp' });
  botSp.ui({ box: { w: 0, h: bottomH } });

  tkUiTileRefs = new Map();
  const nodes = [topSp];
  for (let ei = first; ei <= last; ei++) {
    const en = entries[ei];
    if (!en) continue;
    if (en.hdr) {
      const hdr = uiGroupHeader({
        label: '#' + en.postId,
        count: String(en.count) + (en.count === 1 ? ' item' : ' items')
      });
      nodes.push(uiEl({ tag: 'div', className: 'xft-tk-hdr xft-tk-entry', children: [hdr] }));
    } else if (en.row) {
      const row = uiEl({ tag: 'div', className: 'xft-vrow xft-tk-row xft-tk-entry' });
      for (let k = 0; k < en.row.length; k++) row.appendChild(tkUiBuildTile(en.row[k]));
      nodes.push(row);
    }
  }
  nodes.push(botSp);
  const keepScroll = tkUiBody.scrollTop || 0;
  tkUiGrid.ui({ children: nodes });
  if (tkUiBody.scrollTop !== keepScroll) tkUiBody.scrollTop = keepScroll;
}

function tkUiRenderBody() {
  if (!tkUiGrid) return;
  const counts = tkUiCounts();
  const built = tkUiBuildEntries();
  tkUiGridItems = built.items;
  if (!built.items.length) {
    const msg = tkUiEmptyMessage(counts);
    const busy = (tkHub.scan && tkHub.scan.state === 'scanning') ? true : false;
    const sig = 'empty|' + msg + '|' + (busy ? '1' : '0');
    if (sig === tkUiGridSig) return;
    tkUiGridSig = sig;
    tkUiGridEntries = null;
    tkUiGridMetrics = null;
    tkUiTileRefs = new Map();
    tkUiGrid.ui({ children: [uiEmpty({ message: msg, busy: busy })] });
    return;
  }
  const rowH = tkUiEnsureProbeRow();
  const metrics = layoutMetrics(built.entries, rowH, TK_UI_HEAD_H, 24, TK_UI_GRID_GAP);
  tkUiGridEntries = built.entries;
  tkUiGridMetrics = metrics;
  tkUiRenderWindow(false);
}

// ---- viewer -----------------------------------------------------------------

function tkUiViewerSigFor(it, idx) {
  if (!it) return '';
  const cands = Array.isArray(it.candidates) ? it.candidates : [];
  let cs = '';
  for (let i = 0; i < cands.length; i++) {
    const c = cands[i];
    cs += (typeof c === 'string' ? c : (c && c.url ? c.url : '')) + ',';
  }
  return [idx, it.key, it.kind, it.poster || '', cs].join('#');
}

function tkUiCleanCandUrl(u) {
  if (typeof u !== 'string') return '';
  const s = u.trim();
  if (!s) return '';
  try {
    const p = new URL(s);
    if (p.protocol !== 'http:' && p.protocol !== 'https:') return '';
    if (p.username || p.password) return '';
    return s;
  } catch (e) {
    return '';
  }
}

function tkUiCandUsable(c) {
  if (!c) return false;
  if (typeof c === 'string') return !!tkUiCleanCandUrl(c);
  if (typeof c !== 'object') return false;
  if (!tkUiCleanCandUrl(c.url)) return false;
  if (c.watermarked === true) return false;
  if (c.invalid === true || c.unplayable === true) return false;
  if (c.valid === false || c.valid === 0 || c.playable === false || c.playable === 0) return false;
  const src = String(c.source || '').toLowerCase();
  if (src && /watermark|download/.test(src)) return false;
  return true;
}

function tkUiCandUrl(c) {
  if (typeof c === 'string') return tkUiCleanCandUrl(c);
  return c && typeof c === 'object' ? tkUiCleanCandUrl(c.url) : '';
}

function tkUiCloseViewer(instant) {
  if (tkUiViewerKeyHandler) {
    try { document.removeEventListener('keydown', tkUiViewerKeyHandler); } catch (e) { /* ignore */ }
    tkUiViewerKeyHandler = null;
  }
  const v = tkUiViewer;
  tkUiViewerKey = '';
  tkUiViewerIndex = -1;
  tkUiViewerSig = '';
  tkUiViewerPreviewUrl = '';
  if (!v) return;
  if (instant) {
    tkUiViewer = null;
    v.ui({ open: 'instant' });
  } else {
    v.ui({
      open: false,
      onClose: function () { if (tkUiViewer === v) tkUiViewer = null; }
    });
  }
}

function tkUiOpenViewerByKey(key) {
  const items = tkUiFilteredItems();
  let idx = -1;
  for (let i = 0; i < items.length; i++) {
    if (String(items[i].key) === String(key)) { idx = i; break; }
  }
  if (idx < 0) return;
  tkUiViewerItems = items;
  tkUiViewerKey = String(key);
  tkUiOpenViewerAt(idx);
}

function tkUiOpenViewerAt(i) {
  if (i < 0 || i >= tkUiViewerItems.length) return;
  const it = tkUiViewerItems[i];
  if (!it) return;
  const nav = !!tkUiViewer;
  tkUiCloseViewer(true);
  tkUiViewerIndex = i;
  tkUiViewerKey = String(it.key);
  tkUiViewerSig = tkUiViewerSigFor(it, i);

  const kind = it.kind === 'video' ? 'video' : 'image';
  const cands = [];
  let best = null;
  if (kind === 'video') best = tkPickPreview(it);
  else best = tkPickBestImage(it);
  const usable = [];
  const list = Array.isArray(it.candidates) ? it.candidates : [];
  for (let ci = 0; ci < list.length; ci++) {
    if (!tkUiCandUsable(list[ci])) continue;
    const u = tkUiCandUrl(list[ci]);
    if (u && usable.indexOf(u) < 0) usable.push(u);
  }
  let bestUrl = '';
  if (best && tkUiCandUsable(best)) bestUrl = tkUiCandUrl(best);
  if (bestUrl && cands.indexOf(bestUrl) < 0) cands.push(bestUrl);
  for (let ci = 0; ci < usable.length; ci++) {
    if (cands.indexOf(usable[ci]) < 0) cands.push(usable[ci]);
  }
  if (!cands.length && bestUrl) cands.push(bestUrl);
  tkUiViewerPreviewUrl = cands.length ? cands[0] : '';

  const v = uiSurface({ kind: 'viewer' });
  const mediaBox = uiMediaFrame({
    className: 'xft-vslot' + (kind === 'image' ? ' xft-vimg' : ''),
    state: 'loading'
  });
  const stage = uiEl({ tag: 'div', className: 'xft-vstage', children: [mediaBox] });
  let mediaEl = null;
  let candIdx = 0;
  const setSrc = function (u) {
    if (!mediaEl || !u) return;
    mediaEl.ui({ attrs: { src: u } });
  };
  const tryNext = function () {
    candIdx += 1;
    if (candIdx < cands.length) {
      try { mediaBox.ui({ state: 'loading' }); } catch (e) { /* ignore */ }
      setSrc(cands[candIdx]);
    } else if (mediaBox) {
      try { mediaBox.ui({ state: 'broken' }); } catch (e) { /* ignore */ }
    }
  };
  if (kind === 'image') {
    mediaEl = uiEl({
      tag: 'img',
      className: 'xft-ok',
      attrs: { alt: '', decoding: 'async', referrerpolicy: 'no-referrer' }
    });
    mediaEl.addEventListener('load', function () { if (mediaBox) mediaBox.ui({ state: 'ok' }); });
    mediaEl.addEventListener('error', tryNext);
    mediaEl.addEventListener('click', function () { tkUiCloseViewer(); });
  } else {
    const attrs = { controls: true, playsinline: true, preload: 'metadata', referrerpolicy: 'no-referrer' };
    if (it.poster) attrs.poster = it.poster;
    mediaEl = uiEl({ tag: 'video', attrs: attrs });
    mediaEl.addEventListener('loadeddata', function () { if (mediaBox) mediaBox.ui({ state: 'ok' }); });
    mediaEl.addEventListener('loadedmetadata', function () { if (mediaBox) mediaBox.ui({ state: 'ok' }); });
    mediaEl.addEventListener('error', tryNext);
  }
  mediaBox.ui({ children: [mediaEl] });
  if (cands.length) {
    setSrc(cands[0]);
  } else {
    mediaBox.ui({ state: 'broken' });
  }

  const pos = i + 1;
  const bar = uiEl({ tag: 'div', className: 'xft-viewer-bar', attrs: { title: 'Arrow keys to browse' } });
  const infoTxt = uiEl({ tag: 'span', className: 'xft-vpos', children: String(pos) + '/' + tkUiViewerItems.length + ' · #' + String(it.postId) + ' #' + ((Number(it.index) || 0) + 1) });
  const prev = uiButton({ label: 'Prev', icon: 'chevron-left', disabled: i === 0, onClick: function () { tkUiOpenViewerAt(i - 1); } });
  const next = uiButton({ label: 'Next', icon: 'chevron-right', disabled: i === tkUiViewerItems.length - 1, onClick: function () { tkUiOpenViewerAt(i + 1); } });
  const close = uiButton({ label: 'Close', icon: 'x', iconOnly: true, onClick: function () { tkUiCloseViewer(); } });
  bar.append(infoTxt, prev, next, close);

  const kids = [bar, stage];
  if (tkUiViewerItems.length > 1) {
    const strip = uiEl({ tag: 'div', className: 'xft-viewer-strip' });
    const from = Math.max(0, i - 15);
    const to = Math.min(tkUiViewerItems.length, i + 16);
    for (let k = from; k < to; k++) {
      const t = tkUiViewerItems[k];
      const isVideo = t.kind === 'video';
      const tUrl = t.poster || (isVideo ? '' : (tkUiDetailUrl(t) || ''));
      const thumbKids = [];
      if (tUrl) {
        thumbKids.push(uiEl({
          tag: 'img',
          className: 'xft-ok',
          attrs: { src: tUrl, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' }
        }));
      } else if (isVideo) {
        thumbKids.push(uiEl({ tag: 'span', className: 'xft-tk-ph', children: uiIcon('play') }));
      }
      const th = uiMediaFrame({
        className: 'xft-vthumb' + (k === i ? ' xft-vthumb-active' : ''),
        children: thumbKids
      });
      const stripIdx = k;
      th.addEventListener('click', function () { tkUiOpenViewerAt(stripIdx); });
      strip.appendChild(th);
    }
    kids.push(strip);
    requestAnimationFrame(function () {
      try {
        const act = strip.querySelector('.xft-vthumb-active');
        if (act && act.scrollIntoView) act.scrollIntoView({ inline: 'center', block: 'nearest' });
      } catch (e) { /* ignore */ }
    });
  }

  v.addEventListener('click', function (e) {
    if (e.target === v || e.target === stage || e.target === mediaBox) tkUiCloseViewer();
  });
  v.ui({ children: kids, open: !nav });
  document.body.appendChild(v);
  tkUiViewer = v;

  tkUiViewerKeyHandler = function (e) {
    if (e.key === 'ArrowLeft') tkUiOpenViewerAt(tkUiViewerIndex - 1);
    else if (e.key === 'ArrowRight') tkUiOpenViewerAt(tkUiViewerIndex + 1);
    else if (e.key === 'Escape') tkUiCloseViewer();
  };
  document.addEventListener('keydown', tkUiViewerKeyHandler);
}

function tkUiSyncViewer() {
  if (!tkUiViewer || tkUiViewerIndex < 0 || !tkUiViewerKey) return;
  const items = tkUiFilteredItems();
  let idx = -1;
  for (let i = 0; i < items.length; i++) {
    if (String(items[i].key) === tkUiViewerKey) { idx = i; break; }
  }
  if (idx < 0) { tkUiCloseViewer(true); return; }
  const sig = tkUiViewerSigFor(items[idx], idx);
  if (sig === tkUiViewerSig) {
    tkUiViewerItems = items;
    return;
  }
  tkUiViewerItems = items;
  tkUiOpenViewerAt(idx);
}

// ---- download handoff -------------------------------------------------------

function tkUiDlRunning() {
  try {
    if (typeof tkDlState === 'function') {
      const s = tkDlState();
      return !!(s && (s.running || s.active || s.zipBusy || s.phase === 'zip'));
    }
  } catch (e) { /* ignore */ }
  return false;
}

function tkUiUpdateDownloadButtons() {
  const filtered = tkUiFilteredItems();
  let visibleSel = 0;
  for (let i = 0; i < filtered.length; i++) if (tkUiSelected.has(String(filtered[i].key))) visibleSel += 1;
  const running = tkUiDlRunning();
  if (tkUiDlAllBtn) tkUiDlAllBtn.ui({ hidden: false, disabled: filtered.length === 0 || running });
  if (tkUiDlSelBtn) tkUiDlSelBtn.ui({ hidden: tkUiSelected.size === 0, disabled: visibleSel === 0 || running });
}

function tkUiDownload(scope) {
  const sc = scope === 'selected' ? 'selected' : 'all';
  const filtered = tkUiFilteredItems();
  let keys;
  if (sc === 'selected') {
    keys = [];
    for (let i = 0; i < filtered.length; i++) {
      const key = String(filtered[i].key);
      if (tkUiSelected.has(key)) keys.push(key);
    }
  } else {
    keys = filtered.map(function (it) { return String(it.key); });
  }
  if (!keys.length) return null;
  if (tkUiDlRunning()) {
    tkUiLocalNotice = 'Download already running';
    tkUiRenderNote();
    return null;
  }
  const route = tkHub.route || {};
  const handle = (tkHub.profile && tkHub.profile.handle) || route.handle || '';
  const postId = (route.kind === 'post' || route.kind === 'embed') ? (route.postId || '') : '';
  const siteTag = tkUiSiteTag();
  const plan = tkBuildDownloadJobs(tkUiHubPosts(), { keys: keys, handle: handle, siteTag: siteTag });
  const z = tkZipName({ handle: handle, postId: postId, siteTag: siteTag });
  const zipName = z && z.zipName ? z.zipName : 'media.zip';
  let called = false;
  let engine = '';
  if (TK_UI_LOCAL_RE.test(String(location.hostname || '')) && typeof window !== 'undefined'
      && window.__XFT_TK_DL_STUB_FOR_TESTS && typeof window.__XFT_TK_DL_STUB_FOR_TESTS.start === 'function') {
    const started = window.__XFT_TK_DL_STUB_FOR_TESTS.start(plan.jobs, { zipName: zipName });
    called = started !== false;
    engine = 'stub';
  } else if (typeof tkDlInit === 'function' && typeof tkDlStart === 'function') {
    const started = tkDlStart(plan.jobs, { zipName: zipName });
    called = started !== false;
    engine = 'engine';
  }
  const res = {
    scope: sc,
    keys: keys,
    jobs: plan.jobs,
    total: plan.total,
    zipName: zipName,
    called: called,
    engine: engine,
    error: called ? '' : 'Download could not start'
  };
  tkUiLastDownload = res;
  tkUiLocalNotice = called ? ('Queued ' + plan.total + ' file' + (plan.total === 1 ? '' : 's')) : 'Download could not start';
  tkUiRenderNote();
  tkUiUpdateDownloadButtons();
  return res;
}

// ---- render -----------------------------------------------------------------

function tkUiStatusInfo() {
  const sc = tkHub.scan || {};
  let text = '';
  let tone = 'info';
  if (tkUiLocalNotice) {
    text = tkUiLocalNotice;
    tone = tkUiLastDownload && !tkUiLastDownload.called ? 'warning' : 'info';
  } else if (sc.notice) {
    text = sc.notice;
    if (sc.errorKind === 'error' || sc.state === 'error') tone = 'error';
    else if (sc.errorKind || sc.state === 'paused' || sc.state === 'stopped') tone = 'warning';
    else tone = 'info';
  } else if (sc.state === 'scanning') {
    text = 'Scanning… ' + (sc.scannedPosts || 0) + ' posts · ' + (sc.scannedItems || 0) + ' items';
    tone = 'info';
  } else if (sc.state === 'stopped') {
    text = 'Stopped';
    tone = 'warning';
  } else if (sc.state === 'paused') {
    text = 'Paused';
    tone = 'warning';
  } else if (sc.state === 'error') {
    text = 'Response error — try again';
    tone = 'error';
  } else if (sc.state === 'done') {
    text = 'Done';
    tone = 'info';
  }
  return { text: text, tone: tone };
}

function tkUiRenderNote() {
  if (!tkUiNoteEl) return;
  const info = tkUiStatusInfo();
  tkUiNoteEl.ui({ hidden: !info.text, tone: info.tone, children: info.text });
}

function tkUiRender() {
  if (!tkUiInited) return;
  const route = tkHub.route || {};
  const handle = (tkHub.profile && tkHub.profile.handle) || route.handle || '';
  let title = 'TikTok';
  if (route.kind === 'profile') title = handle ? '@' + handle : 'TikTok';
  else if (route.kind === 'post' || route.kind === 'embed') title = route.postId ? '#' + route.postId : 'TikTok';
  else if (route.kind === 'short') title = route.token ? '#' + route.token : 'TikTok';
  if (tkUiTitleEl) tkUiTitleEl.ui({ value: title });
  const counts = tkUiCounts();
  if (tkUiCountEl) tkUiCountEl.ui({ value: String(tkHub.order.length) + ' posts · ' + counts.all + ' items' });
  if (tkUiTabsEl) {
    tkUiTabsEl.ui({
      items: [
        { value: 'all', label: 'All', count: counts.all },
        { value: 'video', label: 'Videos', count: counts.video },
        { value: 'image', label: 'Photos', count: counts.image }
      ],
      value: tkUiFilter
    });
  }
  const sc = tkHub.scan || {};
  const scanning = sc.state === 'scanning';
  if (tkUiScanBtn) {
    const isProfile = route.kind === 'profile';
    tkUiScanBtn.ui({
      hidden: !isProfile || scanning,
      label: (sc.state === 'stopped' || sc.state === 'paused' || sc.state === 'error') ? 'Resume' : 'Scan',
      icon: 'play'
    });
  }
  if (tkUiStopBtn) tkUiStopBtn.ui({ hidden: !scanning });
  if (tkUiRescanBtn) tkUiRescanBtn.ui({ hidden: false });
  tkUiRenderNote();
  tkUiUpdateDownloadButtons();
  if (tkUiHasOpened) tkUiRenderBody();
  tkUiSyncViewer();
}

// ---- panel open / route -----------------------------------------------------

function tkUiMaybeAutoScan() {
  if (tkUiAutoScanLatch) return;
  const route = tkHub.route || {};
  if (route.kind !== 'profile') return;
  if (!tkHub.scan || tkHub.scan.state !== 'idle') return;
  const st = tkUiSettings();
  if (st.autoScan !== 1) return;
  tkUiAutoScanLatch = true;
  tkScanStart({ manual: false });
}

function tkUiSetPanelOpen(open) {
  if (!tkUiPanel) return;
  tkUiPanelOpen = !!open;
  if (tkUiEdge) tkUiEdge.ui({ hidden: tkUiPanelOpen });
  tkUiPanel.ui({ open: tkUiPanelOpen });
  if (tkUiPanelOpen) {
    tkUiHasOpened = true;
    tkUiGridSig = '';
    tkUiRender();
    tkUiMaybeAutoScan();
  }
}

function tkUiOnScanClick() {
  if (tkHub.scan && tkHub.scan.state === 'scanning') return;
  tkUiLocalNotice = '';
  tkScanStart({ manual: true });
  tkUiRender();
}

function tkUiToggleSettings() {
  if (!tkUiSettingsView) return;
  tkUiSettingsOpen = !tkUiSettingsOpen;
  tkUiSettingsView.ui({ open: tkUiSettingsOpen });
  if (tkUiSettingsOpen) tkUiSyncSettingControls(tkUiSettings());
}

function tkUiRouteKey() {
  try {
    const r = tkRouteInfo(location);
    return [r.kind || '', r.handle || '', r.postId || '', r.mediaKind || '', r.token || ''].join('|');
  } catch (e) { return ''; }
}

function tkUiOnRouteChange() {
  if (!tkUiInited) return;
  const key = tkUiRouteKey();
  if (key === tkUiRouteKeyCur) return;
  tkUiRouteKeyCur = key;
  tkUiSelected = new Set();
  tkUiCloseViewer(true);
  tkUiFilter = 'all';
  tkUiAutoScanLatch = false;
  tkUiLocalNotice = '';
  tkUiLastDownload = null;
  if (tkUiTabsEl) tkUiTabsEl.ui({ value: 'all' });
  if (tkUiBody) tkUiBody.scrollTop = 0;
  tkUiGridSig = '';
  if (tkUiSettingsView) {
    tkUiSettingsOpen = false;
    tkUiSettingsView.ui({ open: false });
  }
  tkUiRender();
  applyLoginWallSetting();
  if (tkUiPanelOpen) tkUiMaybeAutoScan();
}

function tkUiStartRouteWatch() {
  if (tkUiRouteStarted || typeof window === 'undefined') return;
  tkUiRouteStarted = true;
  tkUiRouteKeyCur = tkUiRouteKey();
  tkUiPopHandler = function () { tkUiOnRouteChange(); };
  try { window.addEventListener('popstate', tkUiPopHandler); } catch (e) { /* ignore */ }
  const poll = function () {
    try { tkUiOnRouteChange(); } catch (e) { /* ignore */ }
    try { tkUiRouteTimer = setTimeout(poll, 400); } catch (e) { /* ignore */ }
  };
  try { tkUiRouteTimer = setTimeout(poll, 400); } catch (e) { /* ignore */ }
}

// ---- build UI ---------------------------------------------------------------

function tkUiBuildSettings() {
  const cur = tkUiSettings();
  tkUiSetDismissEl = uiCheckbox({
    className: 'xft-set-check',
    checked: cur.dismissLoginWall === 1,
    onChange: tkUiOnSettingChange
  });
  tkUiSetAutoEl = uiCheckbox({
    className: 'xft-set-check',
    checked: cur.autoScan === 1,
    onChange: tkUiOnSettingChange
  });
  tkUiSetMaxEl = uiTextInput({
    value: String(cur.maxPosts),
    type: 'text',
    onChange: tkUiOnSettingChange
  });
  const rows = [
    uiField({ label: 'Dismiss login wall', control: tkUiSetDismissEl }),
    uiField({ label: 'Auto-scan profile when panel opens', control: tkUiSetAutoEl }),
    uiField({ label: 'Max posts per scan (0 = all)', control: tkUiSetMaxEl })
  ];
  const wrap = uiSurface({ kind: 'settings' });
  wrap.ui({ children: [uiEl({ tag: 'div', className: 'xft-set-group', children: rows })] });
  return wrap;
}

function tkUiInit() {
  if (tkUiInited) return;
  tkUiInited = true;

  tkUiTitleEl = uiText({ className: 'xft-title', value: 'TikTok' });
  tkUiCountEl = uiText({ className: 'xft-count xft-tk-count', value: '0 posts · 0 items' });
  tkUiScanBtn = uiButton({ label: 'Scan', icon: 'play', onClick: tkUiOnScanClick });
  tkUiStopBtn = uiButton({ label: 'Stop', icon: 'square', hidden: true, onClick: function () { tkScanStop(); } });
  tkUiRescanBtn = uiButton({ label: 'Rescan', icon: 'refresh-cw', onClick: function () { tkScanRescan(); } });
  tkUiGearBtn = uiButton({ label: 'Settings', icon: 'settings', iconOnly: true, onClick: tkUiToggleSettings });
  tkUiCloseBtn = uiButton({ label: 'Close', icon: 'x', iconOnly: true, onClick: function () { tkUiSetPanelOpen(false); } });
  const head = uiEl({
    tag: 'div',
    className: 'xft-head xft-tk-head',
    children: [tkUiTitleEl, tkUiCountEl, tkUiScanBtn, tkUiStopBtn, tkUiRescanBtn, tkUiGearBtn, tkUiCloseBtn]
  });

  tkUiTabsEl = uiTabs({
    className: 'xft-subtabs xft-tk-filters',
    itemClassName: 'xft-btn xft-subtab',
    variant: 'subtab',
    value: 'all',
    items: [
      { value: 'all', label: 'All', count: 0 },
      { value: 'video', label: 'Videos', count: 0 },
      { value: 'image', label: 'Photos', count: 0 }
    ],
    onChange: function (v) {
      tkUiFilter = v;
      if (tkUiBody) tkUiBody.scrollTop = 0;
      tkUiGridSig = '';
      tkUiRender();
    }
  });

  tkUiDlAllBtn = uiButton({
    label: 'Download all',
    icon: 'arrow-down-to-line',
    className: 'xft-btn xft-dlbtn xft-tk-dlall',
    disabled: true,
    onClick: function () { tkUiDownload('all'); }
  });
  tkUiDlSelBtn = uiButton({
    label: 'Download selected',
    icon: 'arrow-down-to-line',
    className: 'xft-btn xft-dlbtn xft-tk-dlsel',
    hidden: true,
    disabled: true,
    onClick: function () { tkUiDownload('selected'); }
  });
  const curSet = tkUiSettings();
  tkUiGroupMenu = uiMenu({
    mode: 'select',
    prefix: '',
    value: curSet.groupByPost === 1 ? 'group' : 'flat',
    className: 'xft-tk-group',
    title: 'Grid layout',
    options: [{ value: 'flat', label: 'Flat' }, { value: 'group', label: 'Group by post' }],
    onChange: function (v) { tkUiSetGridMode(v === 'group' ? 1 : 0); }
  });
  const toolbar = uiEl({
    tag: 'div',
    className: 'xft-linksbar xft-tk-toolbar',
    children: [tkUiGroupMenu, tkUiDlAllBtn, tkUiDlSelBtn]
  });

  tkUiDlHostEl = uiEl({ tag: 'div', className: 'xft-tk-dl', attrs: { id: 'xft-tk-dl' } });
  tkUiSettingsView = tkUiBuildSettings();
  tkUiNoteEl = uiNote({ tone: 'info', hidden: true });
  tkUiBody = uiEl({ tag: 'div', className: 'xft-body xft-tk-body' });
  tkUiGrid = uiEl({ tag: 'div', className: 'xft-tk-grid' });
  tkUiBody.appendChild(tkUiGrid);
  tkUiBody.addEventListener('scroll', function () { tkUiRenderWindow(false); }, { passive: true });
  try {
    window.addEventListener('resize', function () {
      tkUiGridSig = '';
      tkUiRender();
    });
  } catch (e) { /* ignore */ }

  tkUiPanel = uiSurface({ kind: 'panel' });
  tkUiPanel.ui({
    children: [head, tkUiTabsEl, toolbar, tkUiDlHostEl, tkUiSettingsView, tkUiNoteEl, tkUiBody]
  });
  document.body.appendChild(tkUiPanel);

  tkUiEdge = uiEdgeTab({
    label: 'TikTok media',
    icon: 'images',
    title: 'TikTok media',
    attrs: { id: 'xft-edge-btn' },
    onClick: function () { tkUiSetPanelOpen(true); }
  });
  document.body.appendChild(tkUiEdge);

  tkUiInstallTestHook();
}

// ---- test hook --------------------------------------------------------------

function tkUiNormalizeSeedPosts(posts) {
  const normalized = [];
  if (!Array.isArray(posts)) return normalized;
  for (let i = 0; i < posts.length; i++) {
    const p = posts[i];
    if (!p || typeof p !== 'object') continue;
    let model = null;
    if (Array.isArray(p.items)) model = p;
    else model = tkNormalizeItemStruct(p);
    if (model && model.id !== undefined && model.id !== null) normalized.push(model);
  }
  return normalized;
}

function tkUiAppendPosts(posts) {
  const normalized = tkUiNormalizeSeedPosts(posts);
  if (!normalized.length) return false;
  for (let i = 0; i < normalized.length; i++) {
    const id = String(normalized[i].id);
    if (!tkHub.posts.has(id)) tkHub.order.push(id);
    tkHub.posts.set(id, normalized[i]);
  }
  try { tkScanSyncCounts(); } catch (e) { /* ignore */ }
  tkHubEmit();
  return true;
}

function tkUiSeed(posts) {
  if (!Array.isArray(posts)) return;
  const normalized = tkUiNormalizeSeedPosts(posts);
  tkHub.posts.clear();
  tkHub.order = [];
  for (let i = 0; i < normalized.length; i++) {
    const id = String(normalized[i].id);
    tkHub.posts.set(id, normalized[i]);
    tkHub.order.push(id);
  }
  tkHub.scan.state = 'done';
  tkHub.scan.notice = '';
  tkHub.scan.errorKind = '';
  try { tkScanSyncCounts(); } catch (e) { /* ignore */ }
  tkUiSelected = new Set();
  tkUiCloseViewer(true);
  tkUiFilter = 'all';
  tkUiAutoScanLatch = false;
  tkUiLocalNotice = '';
  tkUiGridSig = '';
  if (tkUiTabsEl) tkUiTabsEl.ui({ value: 'all' });
  if (tkUiBody) tkUiBody.scrollTop = 0;
  tkHubEmit();
  tkUiRender();
}

function tkUiState() {
  const counts = tkUiCounts();
  const filtered = tkUiFilteredItems();
  let viewer = { open: false, index: -1, key: '', total: 0, kind: '', previewUrl: '', poster: '' };
  if (tkUiViewer && tkUiViewerIndex >= 0) {
    const it = tkUiViewerItems[tkUiViewerIndex] || null;
    let pv = null;
    if (it) pv = it.kind === 'video' ? tkPickPreview(it) : tkPickBestImage(it);
    const pvUrl = pv && tkUiCandUsable(pv) ? tkUiCandUrl(pv) : '';
    viewer = {
      open: true,
      index: tkUiViewerIndex,
      key: tkUiViewerKey,
      total: tkUiViewerItems.length,
      kind: it ? it.kind : '',
      previewUrl: pvUrl || tkUiViewerPreviewUrl,
      poster: it ? (it.poster || '') : ''
    };
  }
  return {
    panelOpen: tkUiPanelOpen,
    edgePresent: !!(typeof document !== 'undefined' && document.getElementById('xft-edge-btn')),
    title: tkUiTitleEl ? tkUiTitleEl.ui().value : '',
    counts: counts,
    filter: tkUiFilter,
    postCount: tkHub.order.length,
    itemCount: counts.all,
    visibleCount: filtered.length,
    selected: Array.from(tkUiSelected),
    rowsAttached: tkUiGrid ? tkUiGrid.querySelectorAll('.xft-tk-row').length : 0,
    entriesAttached: tkUiGrid ? tkUiGrid.children.length : 0,
    cellsAttached: tkUiGrid ? tkUiGrid.querySelectorAll('.xft-tk-cell').length : 0,
    scanning: !!(tkHub.scan && tkHub.scan.state === 'scanning'),
    scan: Object.assign({}, tkHub.scan),
    viewer: viewer,
    settingsOpen: tkUiSettingsOpen,
    settings: tkUiSettings(),
    lastDownload: tkUiLastDownload,
    route: {
      kind: (tkHub.route && tkHub.route.kind) || '',
      handle: (tkHub.route && tkHub.route.handle) || '',
      postId: (tkHub.route && tkHub.route.postId) || ''
    }
  };
}

function tkUiInstallTestHook() {
  try {
    if (typeof window === 'undefined' || typeof location === 'undefined') return;
    if (typeof XFT_PAGE !== 'undefined' && XFT_PAGE !== 'tk') return;
    if (!TK_UI_LOCAL_RE.test(String(location.hostname || ''))) return;
    window.__XFT_TK_UI_FOR_TESTS = {
      open: function () { tkUiSetPanelOpen(true); },
      close: function () { tkUiSetPanelOpen(false); },
      state: function () { return tkUiState(); },
      seed: function (posts) { tkUiSeed(posts); },
      append: function (posts) { return tkUiAppendPosts(posts); },
      setSetting: function (obj) { return tkUiSetSetting(obj); },
      clickDownload: function (scope) { return tkUiDownload(scope || 'all'); }
    };
  } catch (e) { /* ignore */ }
}
