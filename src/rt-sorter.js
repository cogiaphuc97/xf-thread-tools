// rt-sorter: Sort button state, post clone builder, reaction sorter (reorder, chunked Show more, restore).
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    function notify() {
      updateProgressText();
      // fetch ticks keep chrome live but hold GRID rebuilds behind the
      // scroll-idle gate (0.20.0): progress + counts update every page, the
      // grid itself only rebuilds when the user is not actively scrolling
      scheduleCountsOnly();
      deferGridRebuild();
      maybeStartSorter();
    }

    // ---------- step 7: sorter (clone rendering, chunked) ----------
    function setSortBtn(label, busy, icon) {
      const b = document.getElementById('xft-sort-btn');
      if (!b) return;
      b.ui({ label, icon: icon || 'zap', disabled: !!busy });
    }

    // sanitize cached post body markup before cloning into the live DOM:
    // parse in an inert DOMParser document, drop script/active-content tags
    // and event-handler (on*) attributes, and javascript:/vbscript:/data:
    // URLs, keep safe markup/media and return a fragment built with
    // importNode (never raw innerHTML)
    function safeBodyFragment(html) {
      const out = document.createDocumentFragment();
      const src = String(html || '');
      if (!src) return out;
      const doc = new DOMParser().parseFromString('<div id="xft-clone-root">' + src + '</div>', 'text/html');
      const root = doc.getElementById('xft-clone-root');
      if (!root) return out;
      const badUrl = (v) => {
        const s = String(v || '').replace(/[\u0000-\u0020\u007f-\u009f]+/g, '').toLowerCase();
        return s.indexOf('javascript:') === 0 || s.indexOf('vbscript:') === 0 || s.indexOf('data:') === 0;
      };
      const dropTags = new Set(['script', 'iframe', 'object', 'embed', 'link', 'meta', 'style']);
      const urlAttrs = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'poster', 'background', 'data', 'cite', 'srcset']);
      const cleanEl = (el) => {
        for (const attr of Array.from(el.attributes)) {
          const name = attr.name.toLowerCase();
          if (name.indexOf('on') === 0) { el.removeAttribute(attr.name); continue; }
          if (name === 'srcdoc') { el.removeAttribute(attr.name); continue; }
          if (!urlAttrs.has(name)) continue;
          if (name === 'srcset') {
            const ok = String(attr.value || '').split(',').every((part) => !badUrl(part.trim().split(/\s+/)[0]));
            if (!ok) el.removeAttribute(attr.name);
          } else if (badUrl(attr.value)) {
            el.removeAttribute(attr.name);
          }
        }
      };
      const walk = (el) => {
        for (const child of Array.from(el.children)) {
          const tag = (child.tagName || '').toLowerCase();
          if (dropTags.has(tag)) { child.remove(); continue; }
          cleanEl(child);
          walk(child);
        }
      };
      walk(root);
      for (const node of Array.from(root.childNodes)) out.appendChild(document.importNode(node, true));
      return out;
    }

    function buildClone(rec) {
      const art = uiEl({ tag: 'article', className: 'message message--post xf-fetched' });
      // step 7: clones carry NO data-content / data-xf-init and no action bars,
      // so XF delegated handlers (quote/reply/react) never fire on them.
      art.setAttribute('data-post-id', rec.postId);
      const pos = posOf(rec.postId);
      const head = uiEl({ tag: 'div', className: 'xft-clone-head', children: '#' + (pos || rec.postId) + ' · ' + (rec.author || '?') + (rec.date ? ' · ' + rec.date : '') });
      const body = uiEl({ tag: 'div', className: 'bbWrapper' });
      body.appendChild(safeBodyFragment(rec.bodyHtml));
      body.querySelectorAll('img').forEach((im) => im.setAttribute('loading', 'lazy'));
      body.querySelectorAll('[data-xf-init]').forEach((el) => el.removeAttribute('data-xf-init'));
      art.append(head, body);
      return art;
    }

    const sorter = {
      active: false,
      container: null,
      originals: null,   // node references of the original articles (never destroyed)
      anchor: null,      // node right after the last original article at sort time
      marker: null,
      moreBtn: null,
      sorted: null,
      rendered: 0,
      observer: null,

      toggle() {
        if (this.active) { this.restore(); return; }
        if (sorterPending) {
          // second click while waiting for the fetch cancels it; partial data then sorts
          if (hub.abortRef) hub.abortRef.aborted = true;
          return;
        }
        sorterPending = true;
        // NOT disabled: a second click while pending cancels the fetch and
        // sorts the partial data (toggle's abort branch above)
        setSortBtn('…', false);
        updateProgressText();
        const p = ensureForSort();
        if (!hub.fetchRunning) {
          // data already complete: runFetch resolved synchronously-ish, or cached
          p.then(() => maybeStartSorter());
        }
        // otherwise notify() renders when the fetch run ends
      },

      start() {
        const first = document.querySelector(SEL.post);
        if (!first) { setSortBtn('Sort by Reactions', false); return; }
        this.container = first.parentElement;
        this.originals = Array.from(this.container.querySelectorAll(SEL.post));
        const last = this.originals[this.originals.length - 1];
        this.anchor = last ? last.nextSibling : null;
        this.marker = uiEl({ tag: 'div', className: 'xft-sort-marker' });
        this.container.insertBefore(this.marker, this.anchor);
        this.moreBtn = uiButton({ label: 'Show more', variant: 'host', className: 'button xft-show-more', onClick: () => this.renderChunk() });
        this.container.insertBefore(this.moreBtn, this.anchor);
        this.sorted = sortPosts(orderedRecords());
        this.rendered = 0;
        this.active = true;
        this.observer = new IntersectionObserver((entries) => {
          if (entries.some((en) => en.isIntersecting)) this.renderChunk();
        }, { rootMargin: '800px' });
        this.observer.observe(this.moreBtn);
        this.renderChunk();
        // label partial sorts: records exist but the thread is not fully fetched
        // (canceled fetch / HTTP stop / cache cap) — the view is a subset
        setSortBtn(hub.meta.complete ? 'Chronological' : 'Chronological (partial)', false, 'arrow-up-down');
      },

      renderChunk() {
        if (!this.active) return;
        const liveById = new Map(this.originals.map((el) => {
          const dc = el.getAttribute('data-content') || '';
          return [dc.indexOf('post-') === 0 ? dc.slice(5) : dc, el];
        }));
        const end = Math.min(this.rendered + settings.chunkSize, this.sorted.length);
        for (let i = this.rendered; i < end; i++) {
          const rec = this.sorted[i];
          let node = liveById.get(rec.postId);
          if (node && !node.classList.contains('xft-placed')) {
            node.classList.add('xft-placed'); // originals are moved, never destroyed
          } else {
            node = buildClone(rec);
          }
          this.container.insertBefore(node, this.marker);
        }
        this.rendered = end;
        if (end >= this.sorted.length) {
          if (this.observer) this.observer.disconnect();
          if (this.moreBtn) { this.moreBtn.remove(); this.moreBtn = null; }
          if (this.marker) { this.marker.remove(); this.marker = null; }
        } else if (this.moreBtn) {
          this.moreBtn.ui({ hidden: false });
        }
      },

      restore() {
        if (this.observer) this.observer.disconnect();
        if (this.moreBtn) { this.moreBtn.remove(); this.moreBtn = null; }
        if (this.marker) { this.marker.remove(); this.marker = null; }
        if (this.container) this.container.querySelectorAll('.xf-fetched').forEach((n) => n.remove());
        if (this.originals) {
          for (const el of this.originals) {
            el.classList.remove('xft-placed');
            this.container.insertBefore(el, this.anchor); // exact original order (AC1)
          }
        }
        this.active = false;
        this.container = null;
        this.originals = null;
        this.anchor = null;
        this.sorted = null;
        this.rendered = 0;
        this.observer = null;
        setSortBtn('Sort by Reactions', false);
      }
    };

