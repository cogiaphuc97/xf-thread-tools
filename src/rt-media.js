// rt-media: Media loading helpers: tile poster attach (event-time cell resolve), loadSwapImg (referer policy + cache-bust retry), viewer video autoplay. The media element builder itself is uiMedia in src/ui/rt-ui.js (0.37.0).
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    // shared sticker-gate check for every media lane (thumb-cache cells,
    // direct fallback, viewer): 2..140px both axes = smilie/sticker (no URL
    // marker exists) — retire the item. Animate out first, then the
    // debounced rerender drops it in one batched pass.
    function checkTinyMedia(im, url) {
      if (im.naturalWidth > 1 && im.naturalWidth <= TINY_MEDIA_MAX
        && im.naturalHeight > 1 && im.naturalHeight <= TINY_MEDIA_MAX
        && !tinyMediaUrls.has(url)) {
        tinyMediaUrls.add(url);
        animateOutCells(url);
        scheduleBrokenRerender();
      }
    }

    // Fill a video-tile div with a poster <img> once the poster URL is
    // known (from a landing page's og:image). Shared by embed tiles and
    // page-backed video tiles. No isConnected gate: the row may be scrolled
    // out of the window (pooled, detached) when the poster arrives — filling
    // a detached tile is fine, the image loads and shows on re-insert.
    function attachTilePoster(tile, poster) {
      // resolve the cell at EVENT time, not call time: album-child tiles are
      // filled BEFORE cell.append() — a call-time closest() captures null and
      // the load handler then never clears .xft-loading (eternal shimmer on a
      // fully loaded image)
      const cellOf = () => tile.closest('.xft-cell');
      // the cell is a uiMediaFrame (0.37.0): its loading state is a patch
      if (!poster) { const c = cellOf(); if (c) c.ui({ state: 'ok' }); return; }
      if (tile.querySelector('img')) return;
      const im = uiEl({ tag: 'img', attrs: { alt: '', decoding: 'async' } });
      im.addEventListener('error', () => { im.remove(); const c = cellOf(); if (c) c.ui({ state: 'ok' }); }, { once: true });
      im.addEventListener('load', () => { im.classList.add('xft-ok'); const c = cellOf(); if (c) c.ui({ state: 'ok' }); }, { once: true });
      // posters ride the thumb cache too (same one-fetch/byte-bounded rule);
      // a failed poster fetch falls back to the direct URL — the error
      // listener above then drops it exactly as before
      const hit = thumbFor(poster, (u) => { im.src = u || poster; }, im);
      if (hit) im.src = hit; // sync hit: set before attach, no shimmer; miss keeps src empty until the cb
      tile.appendChild(im);
    }

    // Swap-image loader with an error-driven referer fallback. Referer rules
    // are CDN-specific and unknowable up front: the 2026-11 cuckcapital
    // hotlink wall serves originals ONLY with the forum referer (403
    // no-referer — verified live), while the older scdn-family CDNs 403
    // foreign referers and serve no-referer. Page-default policy (this page
    // IS the forum) goes first; one no-referrer retry on error or on a
    // loaded ≤1px block pixel; then cb(null). onload(el, noRef) reports the
    // policy that worked so the final src swap can copy it.
    function loadSwapImg(src, onload, onfail) {
      const el = new Image();
      el.decoding = 'async';
      let usedNoRef = false;
      let done = false;
      let tryUrl = src;
      // listeners must survive the block-pixel attempt: a `load` of a ≤1px
      // hotlink pixel is a FAILURE that retries with no-referrer — the
      // retry's real load then fires this same listener. The retry ALSO
      // cache-busts: the image cache is keyed by URL only, so re-requesting
      // the same src under a new referer policy replays the poisoned entry
      // without a network fetch
      const fail = () => {
        if (done) return;
        if (usedNoRef) { done = true; onfail(null); return; }
        usedNoRef = true;
        tryUrl = src + (src.indexOf('?') === -1 ? '?' : '&') + 'xftref=1';
        el.referrerPolicy = 'no-referrer';
        el.src = tryUrl;
      };
      el.addEventListener('load', () => {
        if (done) return;
        if (el.naturalWidth > 1) { done = true; onload(el, usedNoRef); return; }
        fail(); // hotlink block pixels "load" as ≤1px — treat as failure
      });
      el.addEventListener('error', fail);
      el.src = tryUrl;
      return el;
    }

    // Viewer videos must START, every time, once enough data has landed
    // (0.23.1). The `autoplay` attribute alone tries exactly once at
    // resource-load time and fails silently when the browser's sound policy
    // rejects it — common here because embeds resolve their src SECONDS
    // after the click gesture, and slow direct files fall outside the
    // activation window too. An explicit play() on the FIRST canplay (once:
    // — a later canplay after a user pause/seek must not force a restart)
    // with a muted retry covers every path: muted playback is always
    // allowed, and the visible controls carry the unmute.
    function armVideoAutoplay(v) {
      v.addEventListener('canplay', () => {
        const p = v.play();
        if (p && p.catch) p.catch(() => { v.muted = true; v.play().catch(() => {}); });
      }, { once: true });
    }

