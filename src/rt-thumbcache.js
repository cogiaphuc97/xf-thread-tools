// rt-thumbcache: Preview thumb cache: memory objectURL layer (LRU, revoke on evict) over IDB thumbs/thumbsMeta stores (LRU at cap), GM blob fetch with the referer ladder through the shared imgPageNet queue, createImageBitmap downscale to THUMB_MAX_SIDE webp, animated-gif split (still thumb + original-bytes memory LRU for hover/viewer). Cells fetch a preview exactly once; re-entry after pool eviction is a memory hit.
// Order-preserving fragment of main()'s body — shares main() scope; no imports. Pure math lives in src/thumb.mjs.
    const thumbMem = new Map();      // key -> {url: objectURL, bytes}
    const thumbGifMem = new Map();   // key -> {url: objectURL, bytes} animated originals
    const thumbInflight = new Map(); // key -> [cbs] (coalesced fetches)
    const thumbGifInflight = new Map(); // key -> [cbs] original-gif fetches (coalesced)
    const thumbNeg = new Set();      // session negatives: never re-fetch, never persist
    const thumbIdbMeta = new Map();  // key -> {bytes, hits, ts} (mirror of thumbsMeta)
    let thumbMemTotal = 0;
    let thumbGifTotal = 0;
    let thumbIdbTotal = 0;
    let thumbIdbOk = true;           // false after quota/error -> memory-only thumbs
    let thumbScanned = false;
    let thumbScanP = null;
    let thumbPruneQueued = false;
    let thumbGen = 0;                // incremented by thumbClearAll; stale async work checks it

    function thumbIdbStores() {
      const db = cache.db;
      if (!db || cache.mode !== 'idb' || !thumbIdbOk) return null;
      if (!db.objectStoreNames.contains('thumbs') || !db.objectStoreNames.contains('thumbsMeta')) return null;
      return db;
    }
    function thumbUsageBytes() { return thumbIdbTotal; }
    // reset the memory layer and (unless clearDb === false, when the caller
    // clears the stores inside its own transaction) the persisted thumb stores
    function thumbClearAll(clearDb) {
      thumbGen++;
      for (const map of [thumbMem, thumbGifMem]) {
        for (const v of map.values()) { try { if (v && v.url) URL.revokeObjectURL(v.url); } catch (e) {} }
        map.clear();
      }
      thumbMemTotal = 0;
      thumbGifTotal = 0;
      thumbIdbMeta.clear();
      thumbIdbTotal = 0;
      thumbIdbOk = true;
      thumbScanP = null;
      thumbScanned = true;
      thumbPruneQueued = false;
      if (clearDb === false) return Promise.resolve();
      const db = thumbIdbStores();
      if (!db) return Promise.resolve();
      return new Promise((resolve) => {
        let tx;
        try { tx = db.transaction(['thumbs', 'thumbsMeta'], 'readwrite'); } catch (e) { resolve(); return; }
        try { tx.objectStore('thumbs').clear(); tx.objectStore('thumbsMeta').clear(); } catch (e) {}
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      });
    }
    // one-time meta scan (totals + LRU table). Gets never wait on it — a
    // direct key get is correct regardless of scan state; a put landing
    // mid-scan double-counts its bytes in the total until the next prune
    // reconciles (bounded, self-correcting).
    function thumbScan() {
      if (thumbScanned || thumbScanP) return thumbScanP;
      const db = thumbIdbStores();
      if (!db) { thumbScanned = true; return Promise.resolve(); }
      const gen = thumbGen;
      thumbScanP = new Promise((resolve) => {
        let tx;
        try { tx = db.transaction('thumbsMeta', 'readonly'); } catch (e) { thumbScanned = true; resolve(); return; }
        const req = tx.objectStore('thumbsMeta').openCursor();
        req.onsuccess = () => {
          if (gen !== thumbGen) return; // cleared mid-scan — drop stale rows
          const cur = req.result;
          if (!cur) return;
          const v = cur.value;
          if (v && v.key) { thumbIdbMeta.set(v.key, v); thumbIdbTotal += v.bytes | 0; }
          cur.continue();
        };
        req.onerror = () => {};
        tx.oncomplete = () => { if (gen === thumbGen) thumbScanned = true; resolve(); };
        tx.onerror = () => { if (gen === thumbGen) thumbScanned = true; resolve(); };
        tx.onabort = () => { if (gen === thumbGen) thumbScanned = true; resolve(); };
      });
      return thumbScanP;
    }
    function thumbDbPut(key, blob, bytes) {
      const db = thumbIdbStores();
      if (!db) return;
      const gen = thumbGen;
      const finish = () => {
        if (gen !== thumbGen) return; // clear-all happened — never repopulate metadata
        const prev = thumbIdbMeta.get(key);
        thumbIdbTotal += bytes - (prev ? prev.bytes : 0);
        thumbIdbMeta.set(key, { key: key, bytes: bytes, hits: prev ? prev.hits + 1 : 0, ts: Date.now() });
        if (thumbIdbTotal > THUMB_STORE_CAP && !thumbPruneQueued) {
          thumbPruneQueued = true;
          setTimeout(() => {
            thumbPruneQueued = false;
            if (gen !== thumbGen) return;
            thumbDbPrune();
          }, 2000);
        }
      };
      try {
        const tx = db.transaction(['thumbs', 'thumbsMeta'], 'readwrite');
        tx.objectStore('thumbs').put({ key: key, blob: blob });
        tx.objectStore('thumbsMeta').put({ key: key, bytes: bytes, hits: (thumbIdbMeta.get(key) || { hits: 0 }).hits, ts: Date.now() });
        tx.oncomplete = finish;
        tx.onerror = () => { if (gen === thumbGen && tx.error && /quota/i.test(String(tx.error && tx.error.name))) thumbIdbOk = false; };
        tx.onabort = () => { if (gen === thumbGen && tx.error && /quota/i.test(String(tx.error && tx.error.name))) thumbIdbOk = false; };
      } catch (e) { /* degraded mode — memory layer still serves */ }
    }
    function thumbDbPrune() {
      const db = thumbIdbStores();
      if (!db || !(thumbIdbTotal > THUMB_STORE_CAP)) return;
      const gen = thumbGen;
      const drop = prunePlan(thumbIdbTotal, THUMB_STORE_CAP, Array.from(thumbIdbMeta.values()));
      if (!drop.length) return;
      try {
        const tx = db.transaction(['thumbs', 'thumbsMeta'], 'readwrite');
        for (const k of drop) {
          tx.objectStore('thumbs').delete(k);
          tx.objectStore('thumbsMeta').delete(k);
        }
        tx.oncomplete = () => {
          if (gen !== thumbGen) return;
          for (const k of drop) {
            const m = thumbIdbMeta.get(k);
            if (m) { thumbIdbTotal -= m.bytes; thumbIdbMeta.delete(k); }
          }
        };
        tx.onerror = () => {};
      } catch (e) { /* keep serving; next put re-queues */ }
    }
    // ---- memory layers --------------------------------------------------
    function thumbMemPut(key, blob) {
      const url = URL.createObjectURL(blob);
      const bytes = blob.size || 0;
      const old = thumbMem.get(key);
      if (old) { thumbMemTotal -= old.bytes; URL.revokeObjectURL(old.url); }
      thumbMem.delete(key);
      thumbMem.set(key, { url: url, bytes: bytes });
      thumbMemTotal += bytes;
      if (thumbMemTotal > THUMB_MEM_CAP) {
        for (const k of prunePlan(thumbMemTotal, THUMB_MEM_CAP, Array.from(thumbMem.entries()).map(([k2, v]) => ({ key: k2, bytes: v.bytes, hits: 1, ts: 0 })))) {
          const e = thumbMem.get(k);
          if (e) { URL.revokeObjectURL(e.url); thumbMemTotal -= e.bytes; thumbMem.delete(k); }
        }
      }
      return url;
    }
    function gifMemPut(key, blob) {
      const bytes = blob.size || 0;
      if (bytes > GIF_MEM_CAP) return null; // one gif larger than the whole layer helps nobody
      const url = URL.createObjectURL(blob);
      const old = thumbGifMem.get(key);
      if (old) { thumbGifTotal -= old.bytes; URL.revokeObjectURL(old.url); }
      thumbGifMem.delete(key);
      thumbGifMem.set(key, { url: url, bytes: bytes });
      thumbGifTotal += bytes;
      while (thumbGifTotal > GIF_MEM_CAP && thumbGifMem.size > 1) {
        const [k, e] = thumbGifMem.entries().next().value; // insertion order = oldest use
        URL.revokeObjectURL(e.url);
        thumbGifTotal -= e.bytes;
        thumbGifMem.delete(k);
      }
      return url;
    }
    // ---- fetch + decode ---------------------------------------------------
    // GM blob GET with the 0.18.2 referer ladder: page-default policy is the
    // forum referer (GM may set it; the fetch fallback uses the spec-legal
    // referrer init), one no-referrer retry on transport/HTTP failure. No
    // cache-bust param needed: GM/fetch results never poison the byte cache
    // we build here — a ≤1px decode is discarded, not stored.
    function gmThumbBytes(url, noRef, cb) {
      let tmr = 0;
      let done = false;
      const finish = (b) => {
        if (done) return;
        done = true;
        if (tmr) clearTimeout(tmr);
        cb(b || null);
      };
      const ok = (b) => finish(b);
      const fail = () => finish(null);
      if (typeof GM_xmlhttpRequest === 'function') {
        try {
          const hdrs = {};
          if (!noRef && extractDomain(url) !== hostKey(location.host)) hdrs.Referer = location.origin + '/';
          GM_xmlhttpRequest({
            method: 'GET',
            url: url,
            responseType: 'blob',
            timeout: 12000,
            headers: Object.keys(hdrs).length ? hdrs : undefined,
            onload: (r) => {
              const st = r ? (r.status | 0) : 0;
              if (r && r.response && (st === 200 || st === 0)) ok(r.response);
              else fail();
            },
            onerror: fail,
            ontimeout: fail
          });
          return;
        } catch (e) { /* fall through to fetch */ }
      }
      const opts = { credentials: 'omit' };
      if (!noRef && extractDomain(url) !== hostKey(location.host)) opts.referrer = location.origin + '/';
      else if (noRef) opts.referrerPolicy = 'no-referrer';
      // a hung fetch would hold an imgPageNet slot (2 max) and leak the
      // inflight entry forever — same leash lesson as gmGetText (0.18 era)
      const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      if (ctl) {
        opts.signal = ctl.signal;
        tmr = setTimeout(() => { try { ctl.abort(); } catch (e) {} fail(); }, 12000);
      }
      fetch(url, opts).then((r) => (r.ok ? r.blob() : null)).then(ok, fail);
    }
    function thumbEncode(bmp, blob, forceStill) {
      // still-frame webp at the capped size; for already-small STATIC images
      // the original bytes are the thumb (no needless re-encode). Animated
      // sources always re-encode — the cell must hold frame 0, not the
      // animation, even when the source is already tiny.
      const t = downscaleTarget(bmp.width, bmp.height, THUMB_MAX_SIDE)
        || (forceStill ? { w: bmp.width, h: bmp.height } : null);
      if (!t) return Promise.resolve(blob);
      const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(t.w, t.h) : Object.assign(document.createElement('canvas'), { width: t.w, height: t.h });
      const ctx = cv.getContext('2d');
      ctx.drawImage(bmp, 0, 0, t.w, t.h);
      if (typeof cv.convertToBlob === 'function') return cv.convertToBlob({ type: 'image/webp', quality: 0.82 });
      return new Promise((res) => cv.toBlob((b) => res(b), 'image/webp', 0.82));
    }
    function thumbFetch(key, url, cbs, gen) {
      const G = typeof gen === 'number' ? gen : thumbGen;
      const notify = (u) => {
        for (const cb of cbs) { try { cb(u); } catch (e) {} }
      };
      const attempt = (noRef) => gmThumbBytes(url, noRef, (blob) => {
        if (G !== thumbGen) { notify(null); return; } // cache cleared mid-fetch — drop stale result
        if (blob === null) {
          if (!noRef) { attempt(true); return; }
          thumbNeg.add(key); imgNetPunish(url); // adaptive: this origin throttles to 2/350 for a window
          notify(null);
          return;
        }
        createImageBitmap(blob).then((bmp) => {
          if (G !== thumbGen) { bmp.close(); notify(null); return; }
          if (bmp.width <= 1 || bmp.height <= 1) { // hotlink block pixel: valid 1x1 bytes, dead preview
            bmp.close();
            if (!noRef) { attempt(true); return; }
            thumbNeg.add(key); imgNetPunish(url); // adaptive: this origin throttles to 2/350 for a window
            notify(null);
            return;
          }
          const animated = blob.type === 'image/gif' || isGifUrl(url);
          thumbEncode(bmp, blob, animated).then((thumb) => {
            bmp.close();
            if (G !== thumbGen) { notify(null); return; }
            if (animated) gifMemPut(key, blob); // hover/viewer play the original bytes
            const memUrl = thumbMemPut(key, thumb);
            thumbDbPut(key, thumb, thumb.size | 0);
            notify(memUrl);
          }, () => { bmp.close(); notify(null); }); // the bitmap outlives a failed encode — close it (≈48MB at 4000px)
        }, () => {
          // undecodable bytes (HTML challenge page mid-queue): not worth a
          // no-referrer retry ladder round — the cell fallback handles it
          if (G === thumbGen) { thumbNeg.add(key); imgNetPunish(url); } // adaptive: this origin throttles to 2/350 for a window
          notify(null);
        });
      });
      attempt(false);
    }
    // ---- public API --------------------------------------------------------
    // Sync return: the objectURL when the memory layer already holds the
    // thumb (cells set src before paint — no flash). Otherwise null; cb then
    // fires ASYNC exactly once with the objectURL (fetched/loaded) or null
    // (failed — caller falls back to the direct-URL img path and its failure
    // policy). data:/blob: URLs never enter the cache. `el` (optional, the
    // cell's img element) feeds the net's visible-first pick order: on-
    // screen cells' fetches start ahead of off-screen/buffer rows.
    function thumbFor(url, cb, el) {
      const s = String(url || '');
      if (!s || /^(data|blob):/i.test(s)) { if (cb) setTimeout(() => cb(null), 0); return null; }
      const key = thumbKey(s);
      const hit = thumbMem.get(key);
      if (hit) {
        thumbMem.delete(key); thumbMem.set(key, hit); // LRU touch
        return hit.url;
      }
      if (thumbNeg.has(key)) { if (cb) setTimeout(() => cb(null), 0); return null; }
      let cbs = thumbInflight.get(key);
      if (cbs) { if (cb) cbs.push(cb); return null; }
      cbs = cb ? [cb] : [];
      thumbInflight.set(key, cbs);
      const gen = thumbGen;
      const settle = (u) => {
        thumbInflight.delete(key);
        for (const fn of cbs) { try { fn(u); } catch (e) {} }
      };
      const runFetch = () => runImgPageNet((done) => thumbFetch(key, url, [(u) => { try { settle(u); } finally { done(); } }], gen), url, el);
      const db = thumbIdbStores();
      if (db) {
        try {
          const req = db.transaction('thumbs', 'readonly').objectStore('thumbs').get(key);
          req.onsuccess = () => {
            if (gen !== thumbGen) { settle(null); return; } // clear-all invalidated the read
            const rec = req.result;
            if (rec && rec.blob) {
              const m = thumbIdbMeta.get(key);
              if (m) { m.hits = (m.hits | 0) + 1; }
              settle(thumbMemPut(key, rec.blob));
            } else {
              runFetch();
            }
          };
          req.onerror = () => { runFetch(); };
          return null;
        } catch (e) { /* fall through to fetch */ }
      }
      runFetch();
      return null;
    }
    // Animated-original accessor for hover-play / viewer: sync hit when the
    // original bytes are still in the gif LRU, else async fetch (rare: only
    // after LRU eviction or an IDB-hydrated still). Uses the same queued net,
    // referer ladder and negative cache as thumbFetch so hovering cannot
    // launch unthrottled repeat requests. null = give up on anim.
    function gifOriginalUrl(url, cb) {
      const key = thumbKey(String(url || ''));
      const hit = thumbGifMem.get(key);
      if (hit) { thumbGifMem.delete(key); thumbGifMem.set(key, hit); return hit.url; }
      if (thumbNeg.has(key)) { if (cb) setTimeout(() => cb(null), 0); return null; }
      let cbs = thumbGifInflight.get(key);
      if (cbs) { if (cb) cbs.push(cb); return null; }
      cbs = cb ? [cb] : [];
      thumbGifInflight.set(key, cbs);
      const gen = thumbGen;
      const settle = (u) => {
        thumbGifInflight.delete(key);
        for (const fn of cbs) { try { fn(u); } catch (e) {} }
      };
      runImgPageNet((done) => {
        let finished = false;
        const finish = (u) => {
          if (finished) return; finished = true;
          try { settle(u); } finally { done(); }
        };
        const attempt = (noRef) => gmThumbBytes(url, noRef, (blob) => {
          if (gen !== thumbGen) { finish(null); return; }
          if (blob === null) {
            if (!noRef) { attempt(true); return; }
            thumbNeg.add(key); imgNetPunish(url);
            finish(null);
            return;
          }
          if (blob.type !== 'image/gif' && !isGifUrl(url)) {
            thumbNeg.add(key);
            finish(null);
            return;
          }
          finish(gifMemPut(key, blob));
        });
        attempt(false);
      }, url, null);
      return null;
    }
    // cell hint: is this URL an animated original we can hover-play?
    function thumbIsGif(url) { return thumbGifMem.has(thumbKey(String(url || ''))); }
    // NOTE: thumbScan() runs from the boot IIFE right after cache.init() —
    // calling it at fragment-init time would run before the DB opens and
    // permanently mark the scan done against a null handle.
