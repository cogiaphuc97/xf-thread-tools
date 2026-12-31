// rt-embednet: Embed stream cache, gmGetText/gmPostJson (GM XHR + fetch fallback), resolveEmbedStream (sign endpoint / view API / file-page carriers).
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    // Direct-stream resolver: for embed URLs whose host exposes a sign
    // endpoint, exchange the embed URL for a time-limited direct mp4 and
    // cache it until ~60s before its exp. Video clicks are single-shot, so
    // no queue — but a cached answer must never outlive its token.
    const EMBED_STREAMS_KEY = 'xfThreadTools:embedStreams';
    const embedStreams = readStore(EMBED_STREAMS_KEY, {}) || {};
    const embedStreamInflight = new Map();
    function saveEmbedStreams() {
      const keys = Object.keys(embedStreams);
      if (keys.length > 200) {
        for (const k of keys.slice(0, keys.length - 200)) delete embedStreams[k];
      }
      writeStore(EMBED_STREAMS_KEY, embedStreams);
    }
    // gif-host media resolver (redgifs-shaped, 0.30): /ifr/<id> embed ->
    // guest token (GET /v2/auth/temporary — POST 404s now) -> gif metadata
    // (Bearer) -> {src (hd>sd>silent), poster}. Token cached per API origin
    // (10 min, the documented temporary lifetime). Uses gofileJsonGet for
    // the headered GET (shared scope, defined in rt-albums).
    // Shared status/leash helpers: success is 2xx/3xx only, and every fetch
    // fallback gets an AbortController timeout leash cleared on settle so a
    // hung request can never strand a queue slot or inflight map entry.
    const NET_TEXT_TIMEOUT_MS = 10000;
    function netStatusOk(st) { const n = st | 0; return n >= 200 && n < 400; }
    function netFetchText(url, opts, onOk, onErr, timeoutMs) {
      const ms = timeoutMs > 0 ? timeoutMs : NET_TEXT_TIMEOUT_MS;
      const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      let settled = false;
      let timer = 0;
      const finishOk = (text, status) => {
        if (settled) return; settled = true;
        if (timer) clearTimeout(timer);
        try { onOk(text, status); } catch (e) { /* callback isolation */ }
      };
      const finishErr = (status, err) => {
        if (settled) return; settled = true;
        if (timer) clearTimeout(timer);
        try { onErr(status, err); } catch (e) { /* callback isolation */ }
      };
      timer = setTimeout(() => {
        if (ctl) { try { ctl.abort(); } catch (e) {} }
        finishErr(0, 'timeout');
      }, ms);
      let p;
      try {
        p = fetch(url, Object.assign({ credentials: 'omit' }, opts || {}, { signal: ctl ? ctl.signal : undefined }));
      } catch (e) { finishErr(0, e); return; }
      p.then((r) => {
        const st = (r && r.status) | 0;
        if (!netStatusOk(st)) {
          try { if (r && r.body && r.body.cancel) r.body.cancel(); } catch (e) {}
          finishErr(st, 'http ' + st);
          return;
        }
        return r.text().then((t) => finishOk(t, st));
      }).catch((e) => finishErr(0, e));
    }
    // GM-or-fetch GET with CUSTOM HEADERS and a status split (2xx-3xx ok,
    // anything else fails): auth-carrying JSON APIs (gofile contents,
    // gif-host media APIs). Same single-shot shape as gmGetText.
    // Contract for SPEC-06 callers (rt-albums gofile): onOk receives
    // (text, status); onFail receives (status, error) for non-2xx/3xx,
    // timeout (0, 'timeout') or network errors — a caller holding an auth
    // token must drop it on any onFail and re-authenticate after cooldown.
    function gmHeaderedJsonGet(u, headers, onOk, onFail) {
      if (typeof GM_xmlhttpRequest === 'function') {
        try {
          let settled = false;
          const ok = (t, s) => { if (settled) return; settled = true; try { onOk(t, s); } catch (e) {} };
          const err = (s, e) => { if (settled) return; settled = true; try { onFail(s, e); } catch (e2) {} };
          GM_xmlhttpRequest({
            method: 'GET', url: u, timeout: NET_TEXT_TIMEOUT_MS, headers: headers,
            onload: (r) => {
              const st = (r && r.status) | 0;
              if (netStatusOk(st)) ok((r && r.responseText) || '', st);
              else err(st);
            },
            onerror: () => err(0, 'network'),
            ontimeout: () => err(0, 'timeout')
          });
          return;
        } catch (e) { /* fall through to fetch */ }
      }
      netFetchText(u, { headers: headers }, onOk, onFail);
    }

    const redgifsTokens = new Map(); // apiOrigin -> {tok, exp}
    function redgifsResolve(url, cb) {
      const id = redgifsMediaId(url);
      if (!id) { cb(null); return; }
      const api = (typeof window !== 'undefined' && window.__XFT_REDGIFS_API_FOR_TESTS) || gofileApiOrigin(url);
      if (!api) { cb(null); return; }
      let pageOrigin = '';
      try { pageOrigin = new URL(url).origin; } catch (e) { /* keep '' */ }
      const withTok = (tok) => {
        gmHeaderedJsonGet(api + '/v2/gifs/' + encodeURIComponent(id), {
          'Authorization': 'Bearer ' + tok,
          'Accept': 'application/json, text/plain, */*',
          'Referer': pageOrigin + '/'
        }, (t) => {
          const g = parseRedgifsGif(t);
          if (!g) { redgifsTokens.delete(api); cb(null); return; } // token may be stale — drop for next round
          // poster pre-seed: tiles read it through the EMBED_POSTERS cache
          // without a second network path
          if (g.poster && !Object.prototype.hasOwnProperty.call(embedPosters, url)) {
            embedPosters[url] = g.poster;
            saveEmbedPosters();
          }
          cb(g);
        }, () => cb(null));
      };
      const c = redgifsTokens.get(api);
      const nowS = Math.floor(Date.now() / 1000);
      if (c && c.exp - nowS > 30) { withTok(c.tok); return; }
      gmHeaderedJsonGet(api + '/v2/auth/temporary', {
        'Accept': 'application/json, text/plain, */*',
        'Referer': pageOrigin + '/'
      }, (t) => {
        const tok = parseRedgifsToken(t);
        if (!tok) { cb(null); return; }
        redgifsTokens.set(api, { tok: tok, exp: nowS + 600 });
        withTok(tok);
      }, () => cb(null));
    }

    // GM-or-fetch GET returning responseText; single-shot, no queue (stream
    // resolution is click-driven, one URL at a time). Status-aware: onOk
    // fires only for 2xx/3xx and receives (text, status); HTTP errors,
    // network errors and timeouts go onErr(status, error). SPEC-06 callers
    // (e.g. token-backed APIs) treat any onErr as failure and drop tokens.
    function gmGetText(url, onOk, onErr) {
      if (typeof GM_xmlhttpRequest === 'function') {
        try {
          let settled = false;
          const ok = (t, s) => { if (settled) return; settled = true; try { onOk(t, s); } catch (e) {} };
          const err = (s, e) => { if (settled) return; settled = true; try { onErr(s, e); } catch (e2) {} };
          GM_xmlhttpRequest({
            method: 'GET',
            url: url,
            timeout: NET_TEXT_TIMEOUT_MS,
            onload: (r) => {
              const st = (r && r.status) | 0;
              if (netStatusOk(st)) ok((r && r.responseText) || '', st);
              else err(st);
            },
            onerror: () => err(0, 'network'),
            ontimeout: () => err(0, 'timeout')
          });
          return;
        } catch (e) { /* fall through to fetch */ }
      }
      // the fetch fallback needs its own leash: a hung connection would hold
      // an imgPageNet slot forever and starve every queued resolve after it
      netFetchText(url, {}, onOk, onErr);
    }
    // GM-or-fetch POST with a JSON body, same single-shot shape as gmGetText;
    // used by token endpoints that only accept POSTed {file_slug}-style bodies
    function gmPostJson(url, body, onOk, onErr) {
      const data = JSON.stringify(body || {});
      if (typeof GM_xmlhttpRequest === 'function') {
        try {
          let settled = false;
          const ok = (t, s) => { if (settled) return; settled = true; try { onOk(t, s); } catch (e) {} };
          const err = (s, e) => { if (settled) return; settled = true; try { onErr(s, e); } catch (e2) {} };
          GM_xmlhttpRequest({
            method: 'POST',
            url: url,
            timeout: NET_TEXT_TIMEOUT_MS,
            headers: { 'Content-Type': 'application/json' },
            data: data,
            onload: (r) => {
              const st = (r && r.status) | 0;
              if (netStatusOk(st)) ok((r && r.responseText) || '', st);
              else err(st);
            },
            onerror: () => err(0, 'network'),
            ontimeout: () => err(0, 'timeout')
          });
          return;
        } catch (e) { /* fall through to fetch */ }
      }
      netFetchText(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: data }, onOk, onErr);
    }
    function resolveEmbedStream(url, cb) {
      const now = Math.floor(Date.now() / 1000);
      const c = embedStreams[url];
      if (c && c.exp - now > 60) { cb(c.url); return; }
      const sign = embedSignUrl(url);
      const view = embedViewApiUrl(url);
      const directFile = VID_EXT_RE.test(url) || IMG_EXT_RE.test(url);
      const rgId = redgifsMediaId(url); // gif-host embed (/ifr/<id>): media API, not a page carrier
      if (!sign && !view && !isVideoPageUrl(url) && !directFile && !rgId) { cb(''); return; }
      if (embedStreamInflight.has(url)) { embedStreamInflight.get(url).push(cb); return; }
      const queue = [cb];
      embedStreamInflight.set(url, queue);
      let settled = false;
      const finish = (hit) => {
        if (settled) return;
        settled = true;
        // snapshot + delete BEFORE fan-out: one throwing consumer cannot
        // leak the inflight entry or block the remaining callbacks
        const cbs = queue.slice();
        embedStreamInflight.delete(url);
        if (hit) {
          embedStreams[url] = { url: hit.url, exp: hit.exp || (now + 600) };
          saveEmbedStreams();
        }
        const out = hit ? hit.url : '';
        for (const fn of cbs) { try { fn(out); } catch (e) {} }
      };
      // carrier -> direct stream: sign when the page says so (bunkr-style
      // {token, ex} appended by the caller), plain src otherwise
      const finishCarrier = (carrier) => {
        if (!carrier) { finish(null); return; }
        if (!carrier.sign) { finish({ url: carrier.src, exp: 0 }); return; }
        let path = '';
        try { path = new URL(carrier.src).pathname; } catch (e) { finish(null); return; }
        gmGetText(carrier.sign + '?path=' + encodeURIComponent(path), (st) => {
          const tok = parseSignToken(st);
          if (!tok) { finish(null); return; }
          finish({ url: carrier.src + (carrier.src.indexOf('?') === -1 ? '?' : '&')
            + 'token=' + encodeURIComponent(tok.token) + '&ex=' + tok.exp, exp: tok.exp });
        }, () => finish(null));
      };
      // route 2: file-page hosts (bunkr-style /v/ or /f/ pages) — fetch the
      // page, extract the carrier, sign it if the page says so
      const resolveViaPage = () => {
        gmGetText(url, (text) => finishCarrier(parseVideoPage(text)), () => finish(null));
      };
      const ok = (text) => finish(parseSignResponse(text));
      if (rgId && !sign && !view) {
        // gif-host route: direct mp4 from the metadata API (poster was
        // already seeded into EMBED_POSTERS by the tile's poster path)
        redgifsResolve(url, (g) => finish(g ? { url: g.src, exp: now + 600 } : null));
      } else if (sign) {
        gmGetText(sign, ok, () => finish(null));
      } else if (view) {
        // route 1b: short-slug file pages whose token endpoint wants a POSTed
        // {file_slug} (filester-style) — the answer already IS the signed
        // stream URL, no page fetch needed
        gmPostJson(view.url, { file_slug: view.slug },
          (t) => finish(parseViewApiResponse(t, now)), () => finish(null));
      } else if (directFile) {
        // route 3: DIRECT file URLs (video OR image) that 301 to an HTML page
        // (bunkr-family cdn/<file> -> /f/<file>): the media element gets HTML
        // and dies. Fetch, and if the answer parses as a file page, resolve
        // through it
        gmGetText(url, (text) => finishCarrier(parseVideoPage(text)), () => finish(null));
      } else {
        resolveViaPage();
      }
    }
    // test-only steering surface for network/media probes (read at call time);
    // localhost-only so mutable helpers never exist on real sites
    if (typeof window !== 'undefined' && typeof location !== 'undefined' && /^(localhost|127\.)/.test(location.hostname)) {
      window.__XFT_NET_FOR_TESTS = {
        gmGetText: gmGetText,
        gmPostJson: gmPostJson,
        gmHeaderedJsonGet: gmHeaderedJsonGet,
        imgPageGet: imgPageGet,
        resolveImagePage: resolveImagePage,
        resolveEmbedStream: resolveEmbedStream,
        fetchEmbedPoster: fetchEmbedPoster,
        ensureEmbedPoster: ensureEmbedPoster,
        thumbFor: thumbFor,
        gifOriginalUrl: gifOriginalUrl,
        thumbClearAll: thumbClearAll,
        thumbDbPut: thumbDbPut,
        enterStall: enterStall,
        stallHas: (u) => stallState.has(u),
        imgPageHas: (u) => imgPageCache.has(u),
        state: () => ({
          imgActive: imgPageNet.active,
          imgQueue: imgPageNet.queue.length,
          imgInflight: imgPageInflight.size,
          streamInflight: embedStreamInflight.size,
          posterInflight: embedPosterInflight.size,
          stalls: stallState.size,
          thumbMem: thumbMem.size,
          thumbGifMem: thumbGifMem.size,
          thumbIdbMeta: thumbIdbMeta.size,
          thumbIdbTotal: thumbIdbTotal
        })
      };
    }
