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

    async function hideReactPost(url) {
      const tok = hideCsrfToken();
      if (!tok || !url) return false;
      const body = new URLSearchParams();
      body.set('_xfToken', tok);
      body.set('_xfWithData', '1');
      body.set('_xfRequestUri', location.pathname + location.search);
      const res = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: body.toString()
      });
      return res.ok;
    }

    async function hideFetchUnlocked(ctl, postId) {
      const url = hideCheckHideUrl(ctl, postId);
      const res = await fetch(url, { credentials: 'include', headers: { 'X-Requested-With': 'XMLHttpRequest' } });
      if (!res.ok) return null;
      let html = await res.text();
      if (/^\s*\{/.test(html)) {
        try {
          const j = JSON.parse(html);
          if (j && typeof j.html === 'string') html = j.html;
        } catch (e) { /* raw HTML body */ }
      }
      if (!html) return null;
      const doc = new DOMParser().parseFromString(html, 'text/html');
      for (const a of doc.querySelectorAll(SEL.post)) {
        if (hidePostIdOf(a) === postId) return a;
      }
      return null;
    }

    // Switch through the required reactions for one article, merging every
    // unlocked state into `base`; always restores the original reaction.
    async function hideUnlockPost(art, pageN, seq, base, shouldStop) {
      const ctl = hideReactionCtl(art);
      if (!ctl || !hideCsrfToken() || !hideLockedBlocks(art).length) return null;
      const postId = hidePostIdOf(art);
      if (!postId) return null;
      const original = hideOriginalReaction(art);
      const tried = [];
      let cur = original;
      let artNow = art;
      let out = base;
      let changed = false;
      try {
        for (;;) {
          if (shouldStop && shouldStop()) break;
          const ids = hideRequiredIds(artNow);
          if (!ids.length) break;
          const rid = hiddenReactionPick(ids, original, tried);
          if (!rid) break;
          tried.push(rid);
          const url = hideReactionUrl(ctl, rid);
          if (!url) break;
          if (!(await hideReactPost(url))) break;
          cur = rid;
          changed = true;
          if (settings.delayMs > 0) await sleep(settings.delayMs);
          const nextArt = await hideFetchUnlocked(ctl, postId);
          if (!nextArt) break;
          artNow = nextArt;
          out = mergePostRecord(out, extractPost(nextArt, pageN, seq));
        }
      } finally {
        if (changed && cur !== original) {
          try {
            // original reaction known: switch back to it; none before: POST
            // the active reaction id again — XF toggles the same reaction off
            const back = hideReactionUrl(ctl, original != null ? original : cur);
            if (back) await hideReactPost(back);
          } catch (e) { /* restore failure stays visible on the user's account */ }
        }
      }
      return out !== base ? out : null;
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
          const merged = await hideUnlockPost(art, pageN, base.seq || 0, base, shouldStop);
          if (merged) {
            const i = recs.indexOf(base);
            if (i >= 0) recs[i] = merged;
            byId.set(pid, merged);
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
            const merged = await hideUnlockPost(art, page, base.seq || 0, base, null);
            if (merged) {
              hub.records.set(pid, merged);
              cachePutPosts([merged]);
              changed = true;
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
