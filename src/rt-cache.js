// rt-cache: IndexedDB wrapper (posts/threads stores, cap handling, fallback), cachePutPosts, threadUrl builder.
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    // ---------- step 6: IndexedDB cache with 100 MB cap + memory fallback ----------
    // Posts are keyed by (threadKey, postId) everywhere in the cache: same-origin
    // subpath forums can reuse post ids, so bare postId would collide.
    function postCacheKey(tk, pid) {
      return (tk || '') + '\u0000' + pid;
    }
    function stripPostCacheKey(r) {
      if (!r || typeof r !== 'object' || !('cacheKey' in r)) return r;
      const c = Object.assign({}, r);
      delete c.cacheKey;
      return c;
    }
    const cache = {
      mode: 'none',
      db: null,
      memPosts: new Map(),
      memThreads: new Map(),
      stopPersist: false,
      totalBytes: 0,
      bytesByPost: new Map(),
      postThread: new Map(),

      open() {
        return new Promise((resolve, reject) => {
          let req;
          // v2 adds the preview-thumb stores (0.20.0); v3 keys posts by the
          // composite cacheKey so same-origin subpath forums never collide.
          // Older databases upgrade in place: v1/v2 posts are migrated with
          // their original postId intact.
          try { req = indexedDB.open('xf-thread-tools', 3); } catch (e) { reject(e); return; }
          // A pending open that never settles would hang boot forever with no
          // error anywhere — bail to the in-memory cache instead
          const bail = setTimeout(() => { try { req.transaction ? null : null; } catch (e) {} reject(new Error('open timeout')); }, 3000);
          req.onupgradeneeded = () => {
            const db = req.result;
            const tx = req.transaction;
            const createPosts = () => {
              const st = db.createObjectStore('posts', { keyPath: 'cacheKey' });
              st.createIndex('threadKey', 'threadKey');
            };
            if (!db.objectStoreNames.contains('posts')) {
              createPosts();
            } else {
              let old = null;
              try { old = tx.objectStore('posts'); } catch (e) { old = null; }
              if (old && old.keyPath !== 'cacheKey') {
                const getReq = old.getAll();
                getReq.onsuccess = () => {
                  const recs = getReq.result || [];
                  db.deleteObjectStore('posts');
                  createPosts();
                  const st = tx.objectStore('posts');
                  for (const r of recs) {
                    if (!r || r.postId == null) continue;
                    const tk = r.threadKey || '';
                    st.put(Object.assign({}, r, { threadKey: tk, cacheKey: postCacheKey(tk, r.postId) }));
                  }
                };
              }
            }
            if (!db.objectStoreNames.contains('threads')) {
              db.createObjectStore('threads', { keyPath: 'threadKey' });
            }
            if (!db.objectStoreNames.contains('thumbs')) {
              db.createObjectStore('thumbs', { keyPath: 'key' });
            }
            if (!db.objectStoreNames.contains('thumbsMeta')) {
              db.createObjectStore('thumbsMeta', { keyPath: 'key' });
            }
          };
          req.onblocked = () => { clearTimeout(bail); reject(new Error('blocked by another connection')); };
          req.onsuccess = () => { clearTimeout(bail); resolve(req.result); };
          req.onerror = () => { clearTimeout(bail); reject(req.error); };
        });
      },

      async init() {
        try {
          if (typeof indexedDB === 'undefined') throw new Error('IndexedDB unavailable');
          this.db = await this.open();
          this.mode = 'idb';
          await this.loadUsage();
        } catch (err) {
          this.mode = 'memory';
          console.warn('[xf-thread-tools] IndexedDB unavailable (' + ((err && err.message) || err) + ') — session-only in-memory cache.');
        }
      },

      // rebuild persisted post usage once per page load (the cap is global
      // across threads; a fresh in-memory counter would miss every cached post)
      loadUsage() {
        const self = this;
        if (this.mode !== 'idb' || !this.db) return Promise.resolve();
        return new Promise((resolve) => {
          let tx;
          try { tx = self.db.transaction('posts', 'readonly'); } catch (e) { resolve(); return; }
          let req;
          try { req = tx.objectStore('posts').openCursor(); } catch (e) { resolve(); return; }
          const bytes = new Map();
          const owners = new Map();
          let total = 0;
          req.onsuccess = () => {
            const cur = req.result;
            if (!cur) return;
            const r = cur.value;
            if (r && r.postId != null) {
              const tk = r.threadKey || '';
              const key = r.cacheKey || postCacheKey(tk, r.postId);
              const b = measure(r);
              bytes.set(key, b);
              owners.set(key, tk);
              total += b;
            }
            cur.continue();
          };
          tx.oncomplete = () => {
            self.bytesByPost = bytes;
            self.postThread = owners;
            self.totalBytes = total;
            const est = estimateSize(self.totalBytes, settings.capBytes);
            self.stopPersist = !!est.stopPersist;
            if (est.stopPersist) hub.capNotice = true;
            resolve();
          };
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        });
      },

      usageBytes() {
        const posts = Math.max(0, this.totalBytes | 0);
        const thumbs = typeof thumbUsageBytes === 'function' ? Math.max(0, thumbUsageBytes() | 0) : 0;
        return { posts: posts, thumbs: thumbs, total: posts + thumbs };
      },

      usageText() {
        const u = this.usageBytes();
        const mb = (b) => (Math.max(0, b || 0) / 1048576).toFixed(1);
        return 'Cache: ' + mb(u.total) + ' MB (posts ' + mb(u.posts) + ' MB · thumbs ' + mb(u.thumbs) + ' MB)';
      },

      degradeToMemory(err) {
        this.mode = 'memory';
        console.warn('[xf-thread-tools] IndexedDB failed (' + ((err && err.message) || err) + ') — falling back to in-memory cache.');
      },

      putPosts(recs) {
        const self = this;
        if (!recs.length) return Promise.resolve();
        const stored = [];
        for (const r of recs) {
          const tk = r.threadKey || '';
          const key = postCacheKey(tk, r.postId);
          const rec = Object.assign({}, r, { threadKey: tk, cacheKey: key });
          stored.push(rec);
          this.totalBytes = usagePut(this.bytesByPost, this.totalBytes, key, measure(rec));
          this.postThread.set(key, tk);
          this.memPosts.set(key, rec);
        }
        const est = estimateSize(this.totalBytes, settings.capBytes);
        if (est.stopPersist && !this.stopPersist) {
          this.stopPersist = true;
          hub.capNotice = true;
          console.warn('[xf-thread-tools] cache cap reached (' + Math.round(est.capBytes / 1048576) + ' MB) — further posts kept in memory only.');
          notify();
        }
        if (this.mode !== 'idb' || this.stopPersist) return Promise.resolve();
        return new Promise((resolve) => {
          let tx;
          try { tx = self.db.transaction('posts', 'readwrite'); } catch (err) { self.degradeToMemory(err); resolve(); return; }
          const st = tx.objectStore('posts');
          for (const r of stored) st.put(r); // keyPath cacheKey -> composite dedupe
          tx.oncomplete = () => resolve();
          tx.onerror = () => { self.degradeToMemory(tx.error); resolve(); };
          tx.onabort = () => { self.degradeToMemory(tx.error); resolve(); };
        });
      },

      getAllPosts(tk) {
        const self = this;
        if (this.mode === 'idb') {
          return new Promise((resolve) => {
            let req;
            try {
              const tx = self.db.transaction('posts', 'readonly');
              req = tx.objectStore('posts').index('threadKey').getAll(tk);
            } catch (err) { self.degradeToMemory(err); req = null; }
            if (!req) { resolve(self.memPostsFor(tk)); return; }
            req.onsuccess = () => resolve((req.result || []).map(stripPostCacheKey));
            req.onerror = () => { self.degradeToMemory(req.error); resolve(self.memPostsFor(tk)); };
          });
        }
        return Promise.resolve(this.memPostsFor(tk));
      },

      memPostsFor(tk) {
        const out = [];
        for (const r of this.memPosts.values()) {
          if ((r.threadKey || '') === tk) out.push(stripPostCacheKey(r));
        }
        return out;
      },

      getThreadMeta(tk) {
        const self = this;
        if (this.mode === 'idb') {
          return new Promise((resolve) => {
            let req;
            try { req = self.db.transaction('threads', 'readonly').objectStore('threads').get(tk); }
            catch (err) { self.degradeToMemory(err); req = null; }
            if (!req) { resolve(self.memThreads.get(tk) || null); return; }
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => { self.degradeToMemory(req.error); resolve(self.memThreads.get(tk) || null); };
          });
        }
        return Promise.resolve(this.memThreads.get(tk) || null);
      },

      putThreadMeta(meta) {
        const self = this;
        this.memThreads.set(meta.threadKey, meta);
        if (this.mode !== 'idb' || this.stopPersist) return Promise.resolve();
        return new Promise((resolve) => {
          let tx;
          try { tx = self.db.transaction('threads', 'readwrite'); } catch (err) { self.degradeToMemory(err); resolve(); return; }
          tx.objectStore('threads').put(meta);
          tx.oncomplete = () => resolve();
          tx.onerror = () => { self.degradeToMemory(tx.error); resolve(); };
          tx.onabort = () => { self.degradeToMemory(tx.error); resolve(); };
        });
      },

      // remove specific posts (thread shrink / out-of-range purge) with the
      // same once-per-post byte accounting as clearThread; ids are scoped to tk
      removePosts(ids, tk) {
        const self = this;
        const list = Array.isArray(ids) ? ids : [];
        if (!list.length) return Promise.resolve();
        const owner = tk || '';
        const keys = [];
        for (const pid of list) {
          const key = postCacheKey(owner, pid);
          keys.push(key);
          const r = this.memPosts.get(key);
          if (!this.bytesByPost.has(key) && r) this.totalBytes = Math.max(0, this.totalBytes - measure(r));
          else this.totalBytes = usageRemove(this.bytesByPost, this.totalBytes, key);
          this.postThread.delete(key);
          this.memPosts.delete(key);
        }
        if (this.stopPersist) {
          const est = estimateSize(this.totalBytes, settings.capBytes);
          if (!est.stopPersist) { this.stopPersist = false; hub.capNotice = false; }
        }
        if (this.mode !== 'idb') return Promise.resolve();
        return new Promise((resolve) => {
          let tx;
          try { tx = self.db.transaction('posts', 'readwrite'); } catch (err) { self.degradeToMemory(err); resolve(); return; }
          try {
            const st = tx.objectStore('posts');
            for (const key of keys) st.delete(key);
          } catch (err) { self.degradeToMemory(err); resolve(); return; }
          tx.oncomplete = () => resolve();
          tx.onerror = () => { self.degradeToMemory(tx.error); resolve(); };
          tx.onabort = () => { self.degradeToMemory(tx.error); resolve(); };
        });
      },

      clearThread(tk) {
        const self = this;
        // capture removed keys once: loop 2 must not subtract a post a second
        // time after loop 1 already removed its bytesByPost entry
        const removed = new Set();
        for (const [key, owner] of Array.from(this.postThread.entries())) {
          if (owner !== tk) continue;
          removed.add(key);
          this.totalBytes = usageRemove(this.bytesByPost, this.totalBytes, key);
          this.postThread.delete(key);
        }
        for (const [k, r] of Array.from(this.memPosts.entries())) {
          if ((r.threadKey || '') === tk) {
            if (!removed.has(k) && !this.bytesByPost.has(k)) this.totalBytes = Math.max(0, this.totalBytes - measure(r));
            this.memPosts.delete(k);
          }
        }
        this.memThreads.delete(tk);
        if (this.stopPersist) {
          const est = estimateSize(this.totalBytes, settings.capBytes);
          if (!est.stopPersist) { this.stopPersist = false; hub.capNotice = false; }
        }
        if (this.mode !== 'idb') return Promise.resolve();
        return new Promise((resolve) => {
          let tx;
          try { tx = self.db.transaction('posts', 'readwrite'); } catch (err) { self.degradeToMemory(err); resolve(); return; }
          const idx = tx.objectStore('posts').index('threadKey');
          let req;
          try { req = idx.openCursor(IDBKeyRange.only(tk)); } catch (err) { resolve(); return; }
          req.onsuccess = () => {
            const cur = req.result;
            if (cur) { cur.delete(); cur.continue(); }
          };
          tx.oncomplete = () => {
            const tx2 = (function () {
              try { return self.db.transaction('threads', 'readwrite'); } catch (err) { self.degradeToMemory(err); return null; }
            })();
            if (!tx2) { resolve(); return; }
            try { tx2.objectStore('threads').delete(tk); } catch (e) { /* already degraded */ }
            tx2.oncomplete = () => resolve();
            tx2.onerror = () => resolve();
          };
          tx.onerror = () => { self.degradeToMemory(tx.error); resolve(); };
          tx.onabort = () => { self.degradeToMemory(tx.error); resolve(); };
        });
      },

      clearAll() {
        const self = this;
        this.memPosts.clear();
        this.memThreads.clear();
        this.bytesByPost.clear();
        this.postThread.clear();
        this.totalBytes = 0;
        this.stopPersist = false;
        hub.capNotice = false;
        try { if (typeof thumbClearAll === 'function') thumbClearAll(false); } catch (e) {}
        if (this.mode !== 'idb' || !this.db) return Promise.resolve();
        return new Promise((resolve) => {
          let tx;
          try { tx = self.db.transaction(['posts', 'threads', 'thumbs', 'thumbsMeta'], 'readwrite'); }
          catch (err) { self.degradeToMemory(err); resolve(); return; }
          for (const name of ['posts', 'threads', 'thumbs', 'thumbsMeta']) {
            try { tx.objectStore(name).clear(); } catch (e) { /* missing store degrades gracefully */ }
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => { self.degradeToMemory(tx.error); resolve(); };
          tx.onabort = () => { self.degradeToMemory(tx.error); resolve(); };
        });
      }
    };

    function cachePutPosts(recs) { cache.putPosts(recs).catch(() => {}); }

    // ---------- step 4: sequential, abortable, stop-with-partial fetcher ----------
    function threadUrl(suffix) {
      return location.origin + settings.basePath + '/' + route.prefix + '/' + route.seg + suffix;
    }

