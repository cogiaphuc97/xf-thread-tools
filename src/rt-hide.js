// rt-hide: reaction-gated hidden sections (hide-bbcode add-on): unlock cycle during page fetch, merge unlocked media/links into the post record, then restore the user's original reaction.
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    // Sites running the hide-bbcode reaction add-on load its scripts on every
    // thread page (all templates). On those sites the panel shows content
    // from the ORIGINAL post only (page-1 first post): comments stay out of
    // Media/Links/downloads and are never reaction-unlocked; their records
    // remain cached for the reaction sorter.
    function hideSiteOpOnly(doc) {
      try { return !!((doc || document).querySelector('script[src*="hidebbcode"]')); } catch (e) { return false; }
    }

    function hideIsOpRecord(r) {
      return !!r && r.pageN === 1 && r.seq === 0;
    }

    // A locked section is a hide-bbcode block rendered as hideBlock--hidden with
    // the required reaction emoji(s) inside [data-reaction-id]. The unlocked
    // markup is server-rendered only for the user's CURRENT reaction on the post
    // (one reaction per post): switching reaction and reading the post's
    // check-hide fragment is the only way to see the other sections' content.
    function hideLockedBlocks(root) {
      return Array.from(root.querySelectorAll('.bbCodeBlock--hide.hideBlock--hidden')).filter((b) => {
        return !(b.closest(SEL.quote) || b.closest(SEL.signature));
      });
    }

    function hideRequiredIds(root) {
      const ids = [];
      for (const b of hideLockedBlocks(root)) {
        b.querySelectorAll('[data-reaction-id]').forEach((r) => {
          const rid = r.getAttribute('data-reaction-id');
          if (rid && rid !== '0') ids.push(rid);
        });
      }
      return ids;
    }

    function hideBlockReqLists(root) {
      return hideLockedBlocks(root).map((b) => {
        const ids = [];
        b.querySelectorAll('[data-reaction-id]').forEach((r) => {
          const rid = r.getAttribute('data-reaction-id');
          if (rid && rid !== '0') ids.push(rid);
        });
        return ids;
      });
    }

    function hidePostIdOf(art) {
      const dc = art.getAttribute('data-content') || '';
      return dc.indexOf('post-') === 0 ? dc.slice(5) : dc;
    }

    function hideReactionCtl(art) {
      return art.querySelector('a.actionBar-action--reaction[href]');
    }

    function hideOriginalReaction(art) {
      const ctl = hideReactionCtl(art);
      if (!ctl || !ctl.classList.contains('has-reaction')) return null;
      const rid = ctl.getAttribute('data-reaction-id');
      return rid && rid !== '0' ? rid : null;
    }

    function hideReactionUrl(ctl, rid) {
      const href = (ctl && ctl.getAttribute('href')) || '';
      if (!href) return '';
      if (/([?&])reaction_id=\d*/.test(href)) return href.replace(/([?&]reaction_id=)\d*/, '$1' + rid);
      return href + (href.indexOf('?') >= 0 ? '&' : '?') + 'reaction_id=' + rid;
    }

    function hideCheckHideUrl(ctl, postId) {
      const href = (ctl && ctl.getAttribute('href')) || '';
      const m = href.match(/^(.*?)\/?posts\/\d+\/react/);
      let base = m ? m[1] : '';
      if (!base && !/^https?:\/\//i.test(href)) base = settings.basePath || '';
      base = base.replace(/\/+$/, '');
      return base + '/index.php?posts/' + encodeURIComponent(postId) + '/check-hide';
    }

    function hideCsrfToken() {
      const tok = (document.documentElement && document.documentElement.getAttribute('data-csrf')) || '';
      if (tok) return tok;
      const input = document.querySelector('input[name="_xfToken"]');
      return input ? (input.value || '') : '';
    }

    // XF.ajax shape: POST JSON with _xfResponseType=json so the site answers
    // {status, reactionId|errors} instead of an HTML page. The site REFUSES
    // removing a reaction ("You cannot remove your reaction"), so a switch
    // can only ever move between reaction ids, never back to none.
    async function hideReactPost(ctl, rid) {
      const tok = hideCsrfToken();
      const url = hideReactionUrl(ctl, rid);
      if (!tok || !url) return { ok: false };
      const payload = {
        _xfResponseType: 'json',
        _xfWithData: 1,
        _xfRequestUri: location.pathname + location.search,
        _xfToken: tok
      };
      try {
        const res = await fetch(url, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest'
          },
          body: JSON.stringify(payload)
        });
        if (!res.ok) return { ok: false };
        let j = null;
        try { j = await res.json(); } catch (e) { j = null; }
        if (!j) return { ok: false };
        // the site refuses removing the active reaction — posting the id that
        // is already active means the desired reaction state is already in
        // effect (e.g. stale DOM / another tab reacted first): proceed
        if (Array.isArray(j.errors) && j.errors.some((m) => /cannot remove your reaction/i.test(String(m)))) return { ok: true };
        if (j.status === 'error' || j.errors || j.error) return { ok: false };
        return { ok: true };
      } catch (e) {
        return { ok: false };
      }
    }

    // check-hide in XF.ajax GET shape returns {status:'ok', html:{content,css,js}};
    // accept that, a JSON string html, or raw HTML. Retries once on an empty /
    // non-post body (transient challenge or render hiccup).
    async function hideFetchUnlocked(ctl, postId) {
      const baseUrl = hideCheckHideUrl(ctl, postId);
      const tok = hideCsrfToken();
      const qs = new URLSearchParams();
      qs.set('_xfResponseType', 'json');
      qs.set('_xfWithData', '1');
      qs.set('_xfRequestUri', location.pathname + location.search);
      if (tok) qs.set('_xfToken', tok);
      const url = baseUrl + '&' + qs.toString();
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await fetch(url, {
            credentials: 'include',
            headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
          });
          if (res.ok) {
            const txt = await res.text();
            let html = '';
            if (/^\s*\{/.test(txt)) {
              try {
                const j = JSON.parse(txt);
                if (j && !j.errors && !j.error && j.status !== 'error') {
                  const h = j.html;
                  if (typeof h === 'string') html = h;
                  else if (h && typeof h.content === 'string') html = h.content;
                }
              } catch (e) { html = ''; }
            } else {
              html = txt;
            }
            if (html) {
              const doc = new DOMParser().parseFromString(html, 'text/html');
              for (const a of doc.querySelectorAll(SEL.post)) {
                if (hidePostIdOf(a) === postId) return { art: a };
              }
            }
          }
        } catch (e) { /* retry once */ }
        if (attempt < 2) await sleep(attempt === 0 ? 400 : 1200);
      }
      return null;
    }

    // Replace the live post with the unlocked server-rendered article (what
    // the site's own add-on does after a manual reaction) so the thread shows
    // the unlocked content too, then re-attach our per-post widgets.
    function hideApplyLivePost(oldArt, newArt) {
      try {
        const parent = oldArt && oldArt.parentElement;
        if (!parent || !newArt) return false;
        // the sorter keeps references to the original article nodes; do not
        // swap one out from under an active sort view
        if (typeof sorter !== 'undefined' && sorter && sorter.active) return false;
        const el = oldArt.ownerDocument.importNode(newArt, true);
        oldArt.replaceWith(el);
        try { if (typeof XF !== 'undefined' && XF && typeof XF.activate === 'function') XF.activate(el); } catch (e) {}
        try { attachRepliesButtons(); } catch (e) {}
        try { applySukebeiSetting(); } catch (e) {}
        return true;
      } catch (e) { return false; }
    }

    // Switch through the required reactions for one article, merging every
    // unlocked state into `base`. When the post had a reaction before, switch
    // back to it; when it had none, the site forbids removal, so the last
    // unlocked reaction stays active and the live DOM adopts that state.
    async function hideUnlockPost(art, pageN, seq, base, shouldStop) {
      const ctl = hideReactionCtl(art);
      if (!ctl || !hideCsrfToken() || !hideLockedBlocks(art).length) return null;
      const postId = hidePostIdOf(art);
      if (!postId) return null;
      const original = hideOriginalReaction(art);
      const prior = base && base.hideUnlocked;
      if (prior && hideUnlockedFresh(prior, Date.now()) && hiddenBlocksCovered(hideBlockReqLists(art), prior.rids)) return null;
      const tried = [];
      const doneRids = [];
      let cur = original;
      let artNow = art;
      let finalArt = null;
      let out = base;
      let changed = false;
      let restoreOk = false;
      let mergedAny = false;
      try {
        for (;;) {
          if (shouldStop && shouldStop()) break;
          const ids = hideRequiredIds(artNow);
          if (!ids.length) break;
          const rid = hiddenReactionPick(ids, original, tried);
          if (!rid) break;
          tried.push(rid);
          const res = await hideReactPost(ctl, rid);
          if (!res || !res.ok) break;
          cur = rid;
          doneRids.push(rid);
          changed = true;
          if (settings.delayMs > 0) await sleep(settings.delayMs);
          const next = await hideFetchUnlocked(ctl, postId);
          if (!next) break;
          artNow = next.art;
          finalArt = next.art;
          out = mergePostRecord(out, extractPost(next.art, pageN, seq));
          mergedAny = true;
        }
        // a reaction switch without any unlocked fragment yet: one recovery
        // read while the required reaction is still active (before restore)
        if (changed && !finalArt && !(shouldStop && shouldStop())) {
          const rec2 = await hideFetchUnlocked(ctl, postId);
          if (rec2) {
            finalArt = rec2.art;
            artNow = rec2.art;
            out = mergePostRecord(out, extractPost(rec2.art, pageN, seq));
            mergedAny = true;
          }
        }
      } finally {
        if (changed && original != null && cur !== original) {
          try {
            const back = await hideReactPost(ctl, original);
            restoreOk = !!(back && back.ok);
          } catch (e) { restoreOk = false; }
        } else if (changed && original != null && cur === original) {
          restoreOk = true;
        }
      }
      let rec = out !== base ? out : null;
      if (rec && mergedAny) {
        const prevRids = base && base.hideUnlocked && Array.isArray(base.hideUnlocked.rids) ? base.hideUnlocked.rids : [];
        rec = Object.assign({}, rec, { hideUnlocked: { rids: Array.from(new Set(prevRids.concat(doneRids))), at: Date.now() } });
      }
      return { rec: rec, art: finalArt, cur: cur, original: original, changed: changed, restored: original == null ? false : restoreOk, unlockedRids: doneRids };
    }

    // Fetched page path: merge unlocked extras into the page's extracted recs.
    async function hideUnlockIntoDoc(doc, recs, pageN, shouldStop) {
      if (!recs || !recs.length) return;
      const opOnly = hideSiteOpOnly(doc);
      if (opOnly && pageN !== 1) return;
      const byId = new Map();
      for (const r of recs) byId.set(r.postId, r);
      let arts = Array.from(doc.querySelectorAll(SEL.post));
      if (opOnly) arts = arts.slice(0, 1); // original post only
      for (const art of arts) {
        if (shouldStop && shouldStop()) break;
        if (!hideLockedBlocks(art).length) continue;
        const pid = hidePostIdOf(art);
        const base = byId.get(pid);
        if (!base) continue;
        try {
          const res = await hideUnlockPost(art, pageN, base.seq || 0, base, shouldStop);
          if (res && res.rec) {
            const i = recs.indexOf(base);
            if (i >= 0) recs[i] = res.rec;
            byId.set(pid, res.rec);
          }
        } catch (e) { /* an unlock failure never fails the page fetch */ }
      }
    }

    // Live-page path: the current page comes from the DOM, not a fetch; its
    // locked sections get the same unlock cycle in the background. A Refresh
    // (force) reseeds the live page and must run it again.
    let liveHiddenPromise = null;
    function hideLiveUnlockStart(force) {
      if (force) liveHiddenPromise = null;
      if (liveHiddenPromise) return liveHiddenPromise;
      liveHiddenPromise = (async () => {
        const page = getCurrentPage();
        const opOnly = hideSiteOpOnly(document);
        if (opOnly && page !== 1) return;
        let changed = false;
        let arts = Array.from(document.querySelectorAll(SEL.post));
        if (opOnly) arts = arts.slice(0, 1); // original post only
        for (const art of arts) {
          if (!hideLockedBlocks(art).length) continue;
          const pid = hidePostIdOf(art);
          const base = hub.records.get(pid);
          if (!base) continue;
          try {
            const res = await hideUnlockPost(art, page, base.seq || 0, base, null);
            if (res && res.rec) {
              hub.records.set(pid, res.rec);
              cachePutPosts([res.rec]);
              changed = true;
            }
            if (res && res.changed && res.original == null) hub.hideReactionNote = true;
            // server keeps an unlocked reaction when none existed before (or
            // the restore failed): mirror that real state onto the live post
            if (res && res.changed && !res.restored && res.art) {
              hideApplyLivePost(art, res.art);
            } else if (res && res.changed && !res.art && (res.original == null || !res.restored)) {
              // no unlocked fragment arrived for the final server state:
              // refetch this thread page and adopt its server-rendered post,
              // merging its extracted media into the cached record too
              try {
                const r = await fetch(location.href, { credentials: 'include' });
                if (r.ok) {
                  const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
                  let found = null;
                  for (const a of doc.querySelectorAll(SEL.post)) {
                    if (hidePostIdOf(a) === pid) { found = a; break; }
                  }
                  if (found) {
                    const merged = mergePostRecord(base, extractPost(found, page, base.seq || 0));
                    const prevRids = base.hideUnlocked && Array.isArray(base.hideUnlocked.rids) ? base.hideUnlocked.rids : [];
                    merged.hideUnlocked = { rids: Array.from(new Set(prevRids.concat(res.unlockedRids || []))), at: Date.now() };
                    hub.records.set(pid, merged);
                    cachePutPosts([merged]);
                    changed = true;
                    hideApplyLivePost(art, found);
                  }
                }
              } catch (e) { /* single-post failure is non-fatal */ }
            }
          } catch (e) { /* single-post failure is non-fatal */ }
        }
        if (changed) {
          recordsVersion += 1;
          notify();
        }
      })().catch(() => {});
      return liveHiddenPromise;
    }
