// rt-aitab: AI tab runtime: chat state (aiSeq rebuild guard), aiRequest (GM stream + fallback), send/dispatch (SEARCH protocol), test connection, markdown DOM renderer, renderAiTab.
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    // ---------- AI chat tab (v0.10.0) ----------
    // Chat about the cached thread posts. Providers speak OpenAI
    // chat-completions (Ollama ships that layer at <origin>/v1); transcript
    // is rebuilt from the post cache on every send, so context grows as the
    // crawl fills pages. History is session-only; config lives in settings.
    let aiViewEl = null;
    let aiLogEl = null;
    let aiCtxEl = null;
    let aiCtxMeterEl = null;
    let aiCtxInfoEl = null;
    let aiCtxToggleEl = null;
    let aiCtxLineEls = [];
    let aiQuickBtns = [];
    let aiInputEl = null;
    let aiComposerEl = null;
    let aiClearBtn = null;
    let aiFollowEl = null;
    let aiFollowKey = '';
    let aiLogEls = [];   // one uiMessage per aiChat.msgs entry — the SAME node across a reply (0.38.0)
    let aiPendEl = null; // the pending bubble, patched in place on every throttled stream paint
    let aiSeq = 0; // bump = rebuild the AI view (fetch ticks must not wipe drafts)
    let aiStick = true; // auto-scroll only while the log is near the bottom
    const aiChat = { msgs: [], pending: false, abort: null, models: [], modelsLoading: false, modelsReqSeq: 0, cfgOpen: false, streamText: '', ctxLens: {}, lastCtx: null, ctxOpen: false, followUps: [] };
    // Chat history persistence (0.50.1): GM storage ONLY — never the
    // localStorage fallback (that store is page-readable). Session memory
    // still works when GM is unavailable. Shape: { [threadKey]: { msgs, at } }.
    // threadKey is the SPEC-02 namespaced key (origin + base + route + id).
    const AI_CHAT_KEY = 'xfThreadTools:aiChat';
    function aiLoadStore() {
      try {
        if (typeof GM_getValue !== 'function') return {};
        return trimAiChatStore(GM_getValue(AI_CHAT_KEY));
      } catch (e) { return {}; }
    }
    function aiPersistChat() {
      try {
        if (typeof GM_getValue !== 'function' || typeof GM_setValue !== 'function') return;
        const store = aiLoadStore();
        if (aiChat.msgs.length) store[threadKey] = { msgs: trimAiHistory(aiChat.msgs), at: Date.now() };
        else delete store[threadKey];
        GM_setValue(AI_CHAT_KEY, trimAiChatStore(store));
      } catch (e) { /* GM storage unavailable: keep session memory */ }
    }
    if (typeof XFT_PAGE !== 'undefined' && XFT_PAGE === 'xf') {
      (function aiRestoreChat() {
        const store = aiLoadStore();
        if (Object.prototype.hasOwnProperty.call(store, threadKey) && store[threadKey] && Array.isArray(store[threadKey].msgs)) {
          aiChat.msgs = trimAiHistory(store[threadKey].msgs);
        }
      })();
    }

    function aiCfgReady() {
      return !!settings.aiModel && !(settings.aiProvider === 'openai' && !settings.aiKey);
    }
    // history messages before the current question; excludes SEARCH commands
    function aiHistorySource(msgs, question) {
      const arr = Array.isArray(msgs) ? msgs : [];
      let cut = arr.length;
      if (question !== null && question !== undefined) {
        for (let i = arr.length - 1; i >= 0; i--) {
          const m = arr[i];
          if (m && m.role === 'user' && m.content === question) { cut = i; break; }
        }
      } else if (arr.length && arr[arr.length - 1] && arr[arr.length - 1].role === 'user') {
        cut = arr.length - 1; // pending question has no answer yet
      }
      return arr.slice(0, cut).filter((m) => m && (m.role === 'user' || m.role === 'assistant')
        && typeof m.content === 'string' && m.content
        && !(m.role === 'assistant' && /^SEARCH:/i.test(m.content.trim())));
    }
    function aiCtxInfo() {
      const recs = orderedRecords();
      const numCtx = aiNumCtx(settings.aiCtxTokens, aiChat.ctxLens[settings.aiModel]);
      const lc = aiChat.lastCtx;
      if (lc && lc.posts === recs.length && lc.model === settings.aiModel && lc.ctxSetting === settings.aiCtxTokens && lc.numCtx === numCtx) return lc;
      let rawChars = 0;
      for (const r of recs) rawChars += String(r.bodyHtml || '').length;
      const totalBudget = aiTranscriptBudget(numCtx);
      const histBudget = aiHistoryBudget(numCtx);
      const fit = fitAiHistory(aiHistorySource(aiChat.msgs, null), histBudget);
      const transcriptBudget = Math.max(3000, totalBudget - fit.chars);
      const transcriptChars = Math.min(rawChars, transcriptBudget);
      const totalChars = transcriptChars + fit.chars;
      const model = settings.aiModel || '';
      return {
        posts: recs.length, rawChars: rawChars, transcriptChars: transcriptChars, totalChars: totalChars,
        transcriptBudget: transcriptBudget, histMsgs: fit.history.length, histDropped: fit.dropped,
        histChars: fit.chars, histBudget: histBudget, totalBudget: totalBudget, numCtx: numCtx,
        model: model, ctxSetting: settings.aiCtxTokens, stats: aiContextStats(totalChars, numCtx)
      };
    }
    function aiFmtK(n) { return (Math.round((n || 0) / 100) / 10) + 'k'; }
    function aiCtxText(info) {
      const p = info || aiCtxInfo();
      const m = p.model || 'No model selected';
      if (!p.posts) return 'No posts cached yet · ' + m;
      const usage = p.stats ? ' · ~' + p.stats.pct + '% of ' + p.stats.ctx + ' ctx' : '';
      const hist = p.histMsgs ? ' · ' + p.histMsgs + ' msgs' : '';
      return 'Context: ' + p.posts + ' posts · ~' + aiFmtK(p.totalChars) + ' chars' + hist + usage + ' · ' + m;
    }
    function aiCtxLines(info) {
      const p = info || aiCtxInfo();
      const win = p.stats
        ? 'Window: ~' + p.stats.est + ' tokens / ' + p.stats.ctx + ' (' + p.stats.pct + '%) · num_ctx ' + p.numCtx
        : 'Window: num_ctx ' + p.numCtx;
      return [
        'Thread: ' + p.posts + ' cached posts · transcript ~' + p.transcriptChars + ' chars (budget ' + p.transcriptBudget + ')',
        'Chat history: ' + p.histMsgs + ' msgs sent' + (p.histDropped ? ' · ' + p.histDropped + ' older dropped' : '') + ' (~' + p.histChars + ' chars, cap ' + p.histBudget + ')',
        win
      ];
    }
    function aiRefreshCtx() {
      const info = aiCtxInfo();
      if (aiCtxEl) aiCtxEl.ui({ value: aiCtxText(info) });
      if (aiCtxMeterEl) {
        const pct = info && info.stats ? info.stats.pct : 0;
        aiCtxMeterEl.ui({ value: pct, max: 100, tone: pct >= 85 ? 'destructive' : null });
      }
      if (aiCtxLineEls.length) {
        const lines = aiCtxLines(info);
        for (let i = 0; i < aiCtxLineEls.length; i++) aiCtxLineEls[i].ui({ value: lines[i] || '' });
      }
    }
    // one request shape for chat + model list; GM XHR (CORS-free — required
    // for api.openai.com and cross-origin Ollama) with a fetch fallback.
    // 120s timeout: local models are slow before the first token.
    // onChunk (optional) streams the body incrementally: TM's onprogress
    // reports the FULL responseText so far — normalized to deltas here.
    function aiRequest(method, url, bodyObj, cb, onChunk) {
      let fin = cb;
      let cleanup = null;
      const finish = (v) => {
        if (cleanup) { try { cleanup(); } catch (e) {} cleanup = null; }
        if (fin) { const f = fin; fin = null; f(v); }
      };
      const headers = { 'Content-Type': 'application/json' };
      // Ollama-only phase: no provider API key is supported, so a stored
      // legacy key (settings.aiKey) must never ride along to any base.
      const onJson = (status, text) => {
        let v = null;
        try { v = JSON.parse(text); } catch (e) { /* non-JSON body */ }
        if (status >= 200 && status < 300) finish({ ok: true, json: v, text: String(text || '') });
        else finish({ error: (v && v.error && typeof v.error.message === 'string') ? v.error.message : 'HTTP ' + status });
      };
      if (typeof GM_xmlhttpRequest === 'function') {
        let seen = 0;
        let streamLive = false; // reader path produced chunks -> the single MV3 onprogress event is redundant
        let streamed = '';
        let reader = null;
        let readerDone = null;
        try {
          const rq = GM_xmlhttpRequest({
            method: method, url: url, headers: headers, timeout: 120000,
            data: bodyObj ? JSON.stringify(bodyObj) : undefined,
            responseType: onChunk ? 'stream' : undefined,
            // Tampermonkey MV3 fires ONLY ONE progress event per request
            // (changelog 5.3.6222): with responseType 'stream' the stream
            // object arrives at onloadstart and must be read via a reader.
            onloadstart: (r) => {
              const st = r && r.response;
              if (!onChunk || !st || typeof st.getReader !== 'function') return;
              reader = st.getReader();
              const dec = new TextDecoder();
              readerDone = (async () => {
                try {
                  for (;;) {
                    const st2 = await reader.read();
                    if (st2.done) break;
                    if (!fin) break;
                    const piece = dec.decode(st2.value, { stream: true });
                    if (piece) { streamed += piece; streamLive = true; onChunk(piece); }
                  }
                  if (!fin) return;
                  const tail = dec.decode();
                  if (tail) { streamed += tail; streamLive = true; onChunk(tail); }
                } catch (e) { /* stream teardown; onload/onerror settles the request */ }
              })();
            },
            onprogress: (r) => {
              if (!onChunk || streamLive || !r || typeof r.responseText !== 'string') return;
              if (r.responseText.length > seen) { onChunk(r.responseText.slice(seen)); seen = r.responseText.length; }
            },
            onload: (r) => {
              // wait for the reader loop before finalizing: an onload before
              // the last chunk would otherwise drop the tail of the reply
              const doneLoad = () => {
                if (!fin) return;
                const text = streamLive ? streamed : (r ? String(r.responseText || '') : '');
                onJson(r ? r.status | 0 : 0, text);
              };
              if (readerDone) readerDone.then(doneLoad, doneLoad);
              else doneLoad();
            },
            onerror: () => finish({ error: 'network' }),
            ontimeout: () => finish({ error: 'timeout' })
          });
          return { abort: () => { try { if (reader && reader.cancel) reader.cancel(); } catch (e) {} try { if (rq && rq.abort) rq.abort(); } catch (e) {} finish({ error: 'stopped' }); } };
        } catch (e) { /* fall through to fetch */ }
      }
      const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      const timer = setTimeout(() => {
        try { if (ctl) ctl.abort(); } catch (e) {}
        finish({ error: 'timeout' });
      }, 120000);
      cleanup = () => clearTimeout(timer);
      let p;
      try {
        p = fetch(url, {
          method: method, headers: headers, credentials: 'omit',
          signal: ctl ? ctl.signal : undefined,
          body: bodyObj ? JSON.stringify(bodyObj) : undefined
        });
      } catch (e) {
        finish({ error: 'network' });
        return { abort: () => { finish({ error: 'stopped' }); } };
      }
      p.then(async (r) => {
        if (!fin) return;
        if (!onChunk || !r.body || !r.body.getReader) {
          const text = await r.text();
          if (!fin) return;
          onJson(r.status, text);
          return;
        }
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        let full = '';
        for (;;) {
          const st = await reader.read();
          if (st.done) break;
          if (!fin) break;
          const piece = dec.decode(st.value, { stream: true });
          if (piece) { full += piece; onChunk(piece); }
        }
        if (!fin) return;
        const tail = dec.decode();
        if (tail) { full += tail; onChunk(tail); }
        onJson(r.status, full);
      }).catch(() => {
        if (fin) finish({ error: 'network' });
      });
      return { abort: () => { try { if (ctl) ctl.abort(); } catch (e) {} finish({ error: 'stopped' }); } };
    }
    function aiSend(q) {
      const question = String(q || '').trim();
      if (!question || aiChat.pending) return false;
      if (!aiCfgReady()) { aiChat.cfgOpen = true; aiSeq++; renderAiTab(true); return false; }
      aiChat.msgs.push({ role: 'user', content: question });
      aiChat.pending = true;
      aiChat.streamText = '';
      aiChat.followUps = [];
      aiStick = true;
      aiPersistChat();
      aiPaintChat(); // the log + the composer patch in place: the user bubble keeps its node
      dispatchAi(question, null);
      return true;
    }
    // follow = { kw, posts } for the SEARCH re-ask; null for a fresh question.
    // The follow-up fences the SEARCH hits and re-asks the original question —
    // one user action, up to two requests.
    function dispatchAi(question, follow) {
      const ep = aiEndpoint(settings);
      const native = settings.aiProvider === 'ollama';
      const pmode = native ? 'ollama' : 'openai';
      const allPosts = orderedRecords().map((r) => ({ author: r.author, pageN: r.pageN, reactionCount: r.reactionCount, text: htmlToText(r.bodyHtml) }));
      const posts = follow ? follow.posts : allPosts;
      const numCtx = aiNumCtx(settings.aiCtxTokens, aiChat.ctxLens[settings.aiModel]);
      const totalBudget = aiTranscriptBudget(numCtx);
      const histBudget = aiHistoryBudget(numCtx);
      // history = messages before the current question, minus SEARCH commands
      const histRaw = aiHistorySource(aiChat.msgs, question);
      const fit = fitAiHistory(histRaw, histBudget);
      const transcriptBudget = Math.max(3000, totalBudget - fit.chars);
      const transcript = buildAiTranscript(posts, { budget: transcriptBudget, query: follow ? follow.kw : question });
      const finalQ = follow
        ? 'Thread search results for "' + follow.kw + '" are fenced above. Using them, answer the user\'s question: ' + question
        : question;
      const msgs = aiMessages(transcript, finalQ, fit.history, settings.aiLang);
      const totalChars = transcript.length + fit.chars + question.length;
      aiChat.lastCtx = {
        posts: allPosts.length, transcriptChars: transcript.length, totalChars: totalChars,
        transcriptBudget: transcriptBudget, histMsgs: fit.history.length, histDropped: fit.dropped,
        histChars: fit.chars, histBudget: histBudget, totalBudget: totalBudget, numCtx: numCtx,
        model: settings.aiModel, ctxSetting: settings.aiCtxTokens, stats: aiContextStats(totalChars, numCtx), follow: !!follow
      };
      aiRefreshCtx();
      // Ollama native /api/chat carries think:false (instant answers — the
      // OpenAI-compat /v1 endpoint ignores the field and thinking models burn
      // the whole budget on hidden reasoning first). num_ctx opens the usable
      // window (auto = model max capped at 16k; the Context setting overrides)
      // — without it Ollama silently runs 4096 and truncates the transcript
      // from the front.
      const body = native
        ? { model: settings.aiModel, messages: msgs, stream: true, think: false, options: { num_ctx: numCtx } }
        : { model: settings.aiModel, messages: msgs, stream: true };
      const sse = aiSseParser(pmode);
      let acc = '';
      let lastPaint = 0;
      const onChunk = (piece) => {
        for (const d of sse.push(piece)) acc += d;
        if (!acc) return;
        aiChat.streamText = acc;
        const now = Date.now();
        if (now - lastPaint >= 150) { lastPaint = now; aiPaintStream(); } // throttled live bubble: only the pending text/caret changes
      };
      aiChat.abort = aiRequest('POST', native ? aiNativeChatUrl(ep.base) : ep.chat, body, (resIn) => {
        let res = resIn;
        aiChat.pending = false;
        aiChat.abort = null;
        let fin = null;
        // flush the parser tail: a final data:/NDJSON line may arrive with
        // no trailing newline and would otherwise be lost on finalize
        for (const d of sse.flush()) acc += d;
        if (res && res.ok) {
          const streamErr = sse.getError ? sse.getError() : '';
          if (!acc && res.text) { // no onprogress events: parse the full stream body in one shot
            const whole = aiSseParser(pmode);
            for (const d of whole.push(res.text)) acc += d;
            for (const d of whole.flush()) acc += d;
            const wholeErr = whole.getError ? whole.getError() : '';
            if (!acc && wholeErr) res = { ok: false, error: wholeErr };
          }
          if (res.ok && !acc && streamErr) res = { ok: false, error: streamErr };
          if (res.ok) {
            if (acc) fin = { text: acc };
            else {
              const p = parseAiReply(res.json !== null && res.json !== undefined ? res.json : res.text);
              if (p.text) fin = p; // server ignored stream:true and answered plain JSON
              else if (p.error) res = { ok: false, error: p.error };
            }
          }
        }
        // SEARCH protocol: the model says the answer is in the omitted posts —
        // search the FULL cached thread and re-ask. One follow-up max (never
        // when this already IS the follow-up). Keywords come from model output
        // but only feed the local lexical scorer — nothing is executed.
        const rawText = fin ? fin.text : '';
        const parsed = fin ? splitAiFollowUps(rawText) : { body: '', followUps: [] };
        const answerBody = fin ? parsed.body : '';
        const sm = (!follow && answerBody && answerBody.trim().length <= 160) ? /^SEARCH:[ \t]*(.+)$/m.exec(answerBody.trim()) : null;
        if (sm) {
          const kw = sm[1].trim().slice(0, 200);
          const found = aiSearchPosts(allPosts, kw, 60);
          aiChat.msgs.push({ role: 'assistant', content: answerBody });
          aiChat.msgs.push({ role: 'note', content: found.length
            ? '⟳ searching the full thread for "' + kw + '" — ' + found.length + ' posts found, asking again…'
            : '⟳ searched the full thread for "' + kw + '" — no cached posts match; the answer may be on uncrawled pages' });
          aiChat.streamText = '';
          aiChat.followUps = [];
          aiPersistChat();
          if (found.length) {
            aiChat.pending = true; // one user action, two requests — the pend bubble stays
            aiPaintChat();
            dispatchAi(question, { kw: kw, posts: found });
            return;
          }
          aiPaintChat();
          return;
        }
        if (fin) {
          aiChat.msgs.push({ role: 'assistant', content: answerBody });
          aiChat.followUps = parsed.body ? parsed.followUps : [];
        } else if (acc && res && res.error === 'stopped') {
          aiChat.msgs.push({ role: 'assistant', content: aiVisibleAnswer(acc) || acc }); // keep the partial on Stop
          aiChat.followUps = [];
        } else {
          aiChat.msgs.push({ role: 'error', content: 'AI: ' + ((res && res.error) || 'failed') });
          aiChat.followUps = [];
        }
        aiChat.streamText = '';
        aiPersistChat();
        aiPaintChat();
      }, onChunk);
    }
    function aiTestConn(base) {
      const OLLAMA_DEFAULT_BASE = aiEndpoint({ provider: 'ollama' }).base;
      const curBase = () => String(settings.aiBase || '').trim().replace(/\/+$/, '') || OLLAMA_DEFAULT_BASE;
      const requested = String(base || '').trim().replace(/\/+$/, '') || OLLAMA_DEFAULT_BASE;
      const reqSeq = ++aiChat.modelsReqSeq;
      aiChat.modelsLoading = true;
      aiChat.testMsg = '…connecting';
      aiChat.testBad = false;
      aiSeq++;
      renderAiTab(true);
      aiRequest('GET', aiOllamaOrigin(requested) + '/api/tags', null, (res) => {
        // ignore superseded responses (a newer Test click) or a response for
        // a base the settings already moved away from
        if (reqSeq !== aiChat.modelsReqSeq) return;
        if (requested !== curBase()) {
          aiChat.modelsLoading = false;
          aiChat.testMsg = '';
          aiChat.testBad = false;
          aiSeq++;
          renderAiTab(true);
          return;
        }
        aiChat.modelsLoading = false;
        if (res && res.ok) {
          aiChat.models = parseAiModels(res.json !== null && res.json !== undefined ? res.json : res.text);
          aiChat.ctxLens = {};
          const arr = res.json && Array.isArray(res.json.models) ? res.json.models : [];
          for (const mo of arr) if (mo && mo.name && mo.details && mo.details.context_length) aiChat.ctxLens[mo.name] = mo.details.context_length;
          if (aiChat.models.length && aiChat.models.indexOf(settings.aiModel) < 0) settings.aiModel = aiChat.models[0];
          aiChat.testMsg = 'Connected — ' + aiChat.models.length + ' models';
          aiChat.testBad = false;
          saveSettings();
        } else {
          aiChat.testMsg = (res && res.error) || 'failed';
          aiChat.testBad = true;
        }
        aiSeq++;
        renderAiTab(true);
      });
    }
    // assistant markdown -> DOM: uiRichText in rt-ui.js (0.38.0; the
    // renderer moved there) — tokens built by the pure mdParse, elements
    // and text nodes only, no innerHTML anywhere on this path

    // seqKey drives view rebuilds — provider/base/model/cfg affect the UI,
    // the KEY does not (Save bumps aiSeq) and must never appear in the DOM
    function aiSeqKey() {
      return aiSeq + ':' + settings.aiProvider + ':' + settings.aiModel + ':' + settings.aiBase + ':' + (aiChat.testMsg || '') + ':' + (aiChat.cfgOpen ? 'c' : '-');
    }
    // A scroll-top change can be painted before its scroll event fires; check
    // the live geometry BEFORE mutating the log so an arriving chunk never
    // snaps a reader who scrolled up back to the bottom.
    function aiKeepStick() {
      if (!aiStick || !aiLogEl) return;
      if (aiLogEl.scrollHeight - aiLogEl.scrollTop - aiLogEl.clientHeight > 32) aiStick = false;
    }
    // reconcile the log with aiChat.msgs + the pending flag WITHOUT a view
    // rebuild (0.38.0): every message keeps its node (the probe holds the
    // user bubble across a reply), the pending bubble is one node whose
    // content is replaced on each throttled paint, and the finished reply
    // takes over that node. Falls back to a full rebuild when the view on
    // screen is not the current one
    function aiPaintChat() {
      if (!aiViewEl || !aiViewEl.isConnected || aiViewEl.dataset.seq !== aiSeqKey() || !aiLogEl) { aiSeq++; renderAiTab(true); return; }
      aiKeepStick();
      const msgs = aiChat.msgs;
      // the empty-state line goes the moment the first message lands
      if (!aiLogEls.length && !aiPendEl && aiLogEl.firstChild) aiLogEl.replaceChildren();
      for (let i = aiLogEls.length; i < msgs.length; i++) {
        const m = msgs[i];
        let d = null;
        // the finished streamed reply reuses the pending bubble's node
        if (aiPendEl && m.role === 'assistant') { d = aiPendEl; aiPendEl = null; }
        else d = uiMessage({ role: m.role });
        if (d.parentNode !== aiLogEl) aiLogEl.insertBefore(d, aiPendEl);
        aiLogEls.push(d);
        d.ui({ role: m.role, children: m.role === 'assistant' ? uiRichText(null, mdParse(m.content)) : m.content });
      }
      if (aiChat.pending) {
        if (!aiPendEl) { aiPendEl = uiMessage({ role: 'pending', children: '…', caret: true }); aiLogEl.appendChild(aiPendEl); }
        aiPendEl.ui({ children: aiVisibleAnswer(aiChat.streamText) || '…', caret: true });
        aiLogEl.appendChild(aiPendEl); // a SEARCH re-ask: the new note + reply sit before it
      } else if (aiPendEl) { aiPendEl.remove(); aiPendEl = null; }
      aiPaintFollowUps();
      for (const b of aiQuickBtns) b.ui({ disabled: !!aiChat.pending });
      if (aiClearBtn) aiClearBtn.ui({ disabled: aiChat.pending });
      if (aiComposerEl) aiComposerEl.ui({ disabled: !!aiChat.pending, sendLabel: aiChat.pending ? 'Stop' : 'Send', sendIcon: aiChat.pending ? 'square' : 'send', sendTitle: aiChat.pending ? 'Stop' : 'Send' });
      if (aiStick) aiLogEl.scrollTop = aiLogEl.scrollHeight;
    }
    function aiFollowKeyOf(list) {
      return (list || []).map((f) => f.label + '\u0001' + f.question).join('\u0002');
    }
    function aiFollowButtons(list) {
      return (list || []).map((f) => uiButton({ label: f.label, title: f.question, className: 'xft-btn', onClick: () => aiSend(f.question) }));
    }
    function aiPaintFollowUps() {
      if (!aiFollowEl) return;
      const list = aiChat.pending ? [] : (aiChat.followUps || []);
      const key = aiFollowKeyOf(list);
      if (key === aiFollowKey) return;
      aiFollowKey = key;
      aiFollowEl.ui({ children: aiFollowButtons(list) });
    }
    // Streaming paint: keep the pending bubble's text node + caret stable;
    // markdown renders once when the reply completes (no per-tick DOM rebuild).
    function aiPaintStream() {
      if (!aiViewEl || !aiViewEl.isConnected || aiViewEl.dataset.seq !== aiSeqKey() || !aiLogEl) { aiSeq++; renderAiTab(true); return; }
      if (!aiPendEl) { aiPaintChat(); return; }
      aiKeepStick();
      aiPendEl.ui({ children: aiVisibleAnswer(aiChat.streamText) || '…', caret: true });
      if (aiStick) aiLogEl.scrollTop = aiLogEl.scrollHeight;
    }

    function renderAiTab(force) {
      if (!panelBodyEl) return;
      if (panelCountEl) panelCountEl.ui({ value: 'AI' });
      const seqKey = aiSeqKey();
      if (!force && aiViewEl && aiViewEl.isConnected && aiViewEl.dataset.seq === seqKey) {
        aiRefreshCtx(); // post count grows while crawling
        return;
      }
      // stash the live media window BEFORE the swap (same contract as the
      // media/links body swap — replaceChildren would GC the rows + imgs)
      if (vAttached.length) {
        for (const a of vAttached) poolPut(a.sig, a.el);
        vAttached = [];
        vRange = { first: -1, last: -1, version: -1 };
      }
      vRowsEl = null;
      const draft = aiInputEl && aiInputEl.isConnected ? aiInputEl.value : null; // live-rebuild safe
      // the view is components (0.38.0): structural boxes are uiEl, the
      // context line a uiText, bubbles uiMessage, the input bar a uiComposer
      const wrap = uiEl({ tag: 'div', className: 'xft-ai', attrs: { 'data-seq': seqKey } });

      // config strip (collapsible) — Ollama-only phase: base URL + Test + model.
      // Everything commits the moment it changes: a rebuild (Test round-trip)
      // must never revert a control to a stale stored value.
      const cfg = uiEl({ tag: 'div', className: 'xft-ai-cfg', attrs: { hidden: !aiChat.cfgOpen } });
      const OLLAMA_BASE = aiEndpoint({ provider: 'ollama' }).base;
      // the rows are uiFields; the dropdowns are uiMenus in select mode (0.35.0)
      const cfgKids = [];
      const mkRow = (labelText, control) => {
        const row = uiField({ label: labelText, control });
        cfgKids.push(row);
        return row;
      };
      const baseInp = uiTextInput({ value: settings.aiBase || OLLAMA_BASE, placeholder: OLLAMA_BASE }); // autofilled, editable
      const testBtn = uiButton({ label: aiChat.modelsLoading ? '…' : 'Test', onClick: () => {
        const b = baseInp.value.trim() || OLLAMA_BASE;
        baseInp.ui({ value: b });
        settings.aiBase = b === OLLAMA_BASE ? '' : b; // '' = preset default
        saveSettings();
        aiTestConn(b); // success also loads + commits the model list
      } });
      mkRow('Base URL', [baseInp, testBtn]);
      const list = aiChat.models.length ? aiChat.models : (settings.aiModel ? [settings.aiModel] : []);
      const modelSel = uiMenu({
        mode: 'select', value: settings.aiModel || list[0] || '', grow: true,
        options: list.length ? list.map((id) => ({ value: id, label: id })) : [{ value: '', label: '(press Test)' }],
        onChange: (v) => {
          settings.aiModel = v || '';
          saveSettings();
          // no rebuild — the base input may hold uncommitted edits
          aiRefreshCtx();
        }
      });
      mkRow('Model', modelSel);
      const langSel = uiMenu({
        mode: 'select', value: settings.aiLang === 'vi' ? 'vi' : 'en', grow: true,
        options: [{ value: 'en', label: 'English' }, { value: 'vi', label: 'Tiếng Việt' }],
        onChange: (v) => {
          settings.aiLang = v;
          saveSettings();
          aiSeq++;
          renderAiTab(true); // relabels the quick prompts (input draft is stashed+restored)
        }
      });
      mkRow('Prompt language', langSel);
      const ctxSel = uiMenu({
        mode: 'select', value: String(settings.aiCtxTokens > 0 ? settings.aiCtxTokens | 0 : 0), grow: true,
        options: [[0, 'Auto'], [8192, '8k'], [16384, '16k'], [32768, '32k'], [65536, '64k'], [131072, '128k']].map((c) => ({ value: String(c[0]), label: c[1] })),
        onChange: (v) => {
          settings.aiCtxTokens = parseInt(v, 10) || 0;
          saveSettings();
          aiRefreshCtx(); // bigger window = bigger slice, no rebuild needed
        }
      });
      mkRow('Context', ctxSel);
      if (aiChat.testMsg) {
        cfgKids.push(uiEl({ tag: 'div', className: 'xft-ai-testmsg' + (aiChat.testBad ? ' xft-ai-testbad' : ''), children: [uiIcon(aiChat.testBad ? 'x' : 'check'), aiChat.testMsg] }));
      }
      cfgKids.push(uiEl({ tag: 'div', className: 'xft-ai-hint', children: 'Ollama only for now — the model list and chat run against the Base URL above. Post texts are sent to that endpoint. Chat uses Ollama\'s native API with thinking off (think:false) — gemma4/qwen3.5 answer instantly.' }));
      cfg.ui({ children: cfgKids });

      // context status + config toggle
      const ctxInfo = aiCtxInfo();
      aiCtxEl = uiText({ className: 'xft-ai-ctx', value: aiCtxText(ctxInfo) });
      const ctxPct = ctxInfo && ctxInfo.stats ? ctxInfo.stats.pct : 0;
      aiCtxMeterEl = uiProgress({ className: 'xft-ai-meter', value: ctxPct, max: 100, tone: ctxPct >= 85 ? 'destructive' : null });
      aiCtxLineEls = [];
      const ctxLines = aiCtxLines(ctxInfo);
      for (let i = 0; i < ctxLines.length; i++) aiCtxLineEls.push(uiText({ className: 'xft-ai-ctxline', value: ctxLines[i] }));
      aiCtxInfoEl = uiEl({ tag: 'div', className: 'xft-ai-ctxinfo', attrs: { hidden: !aiChat.ctxOpen }, children: aiCtxLineEls.concat([
        uiText({ className: 'xft-ai-ctxhint', value: 'Older chat and low-priority posts trim automatically; query-relevant posts stay.' })
      ]) });
      aiCtxToggleEl = uiButton({ iconOnly: true, icon: aiChat.ctxOpen ? 'chevron-down' : 'chevron-right', label: 'Context', title: 'Context details', className: 'xft-btn xft-ai-ctxtoggle', onClick: () => {
        aiChat.ctxOpen = !aiChat.ctxOpen;
        if (aiCtxInfoEl) aiCtxInfoEl.ui({ attrs: { hidden: !aiChat.ctxOpen } });
        if (aiCtxToggleEl) aiCtxToggleEl.ui({ icon: aiChat.ctxOpen ? 'chevron-down' : 'chevron-right' });
      } });
      const ctxRow = uiEl({ tag: 'div', className: 'xft-ai-ctxrow', children: [
        aiCtxEl,
        aiCtxMeterEl,
        aiCtxToggleEl,
        aiClearBtn = uiButton({ label: 'New chat', icon: 'plus', className: 'xft-btn xft-ai-clear', title: 'New chat', disabled: aiChat.pending, onClick: () => {
          if (aiChat.pending) return; // Stop first — never drop a live stream
          aiChat.msgs = [];
          aiChat.streamText = '';
          aiChat.lastCtx = null;
          aiChat.followUps = [];
          aiPersistChat();
          aiSeq++;
          renderAiTab(true);
        } }),
        uiButton({ label: 'AI settings', icon: 'settings', onClick: () => { aiChat.cfgOpen = !aiChat.cfgOpen; aiSeq++; renderAiTab(true); } })
      ] });

      // message log (session history; roles user/assistant/error/note) —
      // one uiMessage per entry; an assistant reply is markdown, the rest
      // stay literal
      const logs = [];
      aiLogEls = [];
      aiPendEl = null;
      if (!aiChat.msgs.length && !aiChat.pending) {
        logs.push(uiEmpty({
          className: 'xft-ai-empty',
          message: aiCfgReady()
            ? 'Ask anything about this thread — it summarizes, finds posts, explains comments.'
            : 'Set the Base URL and press Test (AI settings) to load your Ollama models.'
        }));
      }
      for (const m of aiChat.msgs) {
        const d = uiMessage({ role: m.role }); // user input + notes + errors stay literal; an assistant reply is markdown
        d.ui({ children: m.role === 'assistant' ? uiRichText(null, mdParse(m.content)) : m.content });
        aiLogEls.push(d);
        logs.push(d);
      }
      if (aiChat.pending) {
        // live-streamed reply: plain text + stable caret while streaming;
        // markdown renders once when the reply completes
        aiPendEl = uiMessage({ role: 'pending', children: '…', caret: true });
        aiPendEl.ui({ children: aiVisibleAnswer(aiChat.streamText) || '…', caret: true });
        logs.push(aiPendEl);
      }
      aiLogEl = uiEl({ tag: 'div', className: 'xft-ai-log', children: logs });
      aiLogEl.addEventListener('scroll', () => {
        const gap = aiLogEl.scrollHeight - aiLogEl.scrollTop - aiLogEl.clientHeight;
        aiStick = gap <= 32;
      });

      // follow-up chips (persistent row, patched in place when a reply lands)
      const followList = aiChat.pending ? [] : (aiChat.followUps || []);
      aiFollowKey = aiFollowKeyOf(followList);
      aiFollowEl = uiEl({ tag: 'div', className: 'xft-ai-followups', children: aiFollowButtons(followList) });

      // quick prompts + input bar
      const quickDefs = AI_QUICK_PROMPTS[settings.aiLang === 'vi' ? 'vi' : 'en'];
      aiQuickBtns = quickDefs.map((d) => uiButton({ label: d[0], disabled: aiChat.pending, onClick: () => aiSend(d[1]) }));
      const quick = uiEl({ tag: 'div', className: 'xft-ai-quick', children: aiQuickBtns });
      const sendNow = () => {
        if (aiChat.pending) return; // Enter while streaming must not abort the reply
        const v = aiInputEl.value;
        if (aiSend(v) && aiComposerEl) aiComposerEl.ui({ value: '' }); // clear only once accepted
      };
      const stopNow = () => { if (aiChat.pending && aiChat.abort) aiChat.abort.abort(); };
      // the AI view is rebuilt on every state change, so the icon / label
      // swap happens through a fresh build; a later in-place swap would patch
      aiComposerEl = uiComposer({
        value: '', placeholder: 'Ask about this thread… (Enter = send, Shift+Enter = newline)',
        sendLabel: aiChat.pending ? 'Stop' : 'Send', sendIcon: aiChat.pending ? 'square' : 'send', sendTitle: aiChat.pending ? 'Stop' : 'Send',
        disabled: !!aiChat.pending, onSend: sendNow, onStop: stopNow
      });
      aiInputEl = aiComposerEl.querySelector('textarea'); // read-only handle on the draft (.value)

      wrap.ui({ children: [cfg, ctxRow, aiCtxInfoEl, aiLogEl, aiFollowEl, quick, aiComposerEl] });
      panelBodyEl.replaceChildren(wrap);
      aiViewEl = wrap;
      if (draft !== null && aiInputEl) aiComposerEl.ui({ value: draft });
      aiStick = true;
      aiLogEl.scrollTop = aiLogEl.scrollHeight;
      panelBodyEl.scrollTop = scrollMemory[viewKey()] || 0;
    }

