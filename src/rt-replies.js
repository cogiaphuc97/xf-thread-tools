// rt-replies: per-post replies table (0.25.0). A "View replies" bar under
// every post; first open asks the forum search (XF2 shape, q=post-<id>
// scoped to the thread) for posts quoting that post and renders a
// Post # / Date / Reply table. Session-cached per post id; failures cool
// down 30s. Shape-based: host selector in BASE_SEL, URL from
// location.origin at runtime. Sorter clones (built from scratch in
// buildClone) never carry the button; sorter-moved ORIGINALS keep theirs.
const repliesCache = new Map();   // postId -> rows[]
const repliesCool = new Map();    // postId -> ms of last failure
const REPLIES_COOL_MS = 30000;

function attachRepliesButtons() {
  for (const art of document.querySelectorAll(SEL.post)) {
    const host = (SEL.repliesHost && art.querySelector(SEL.repliesHost)) || art;
    if (host.querySelector('.xft-rbtn')) continue;
    const dc = art.getAttribute('data-content') || '';
    if (dc.indexOf('post-') !== 0) continue;
    const pid = dc.slice(5);
    // host-styled: inherits the forum's colours. The handler needs the button
    // itself, so it is attached after creation (a closure over `btn` inside
    // its own creation would hit the TDZ)
    const btn = uiButton({ label: 'View replies', variant: 'host', className: 'xft-rbtn', attrs: { 'data-xft-pid': pid } });
    btn.addEventListener('click', () => onRepliesToggle(btn, host, pid));
    host.appendChild(btn);
  }
}

function onRepliesToggle(btn, host, pid) {
  let wrap = host.querySelector('.xft-rwrap[data-xft-pid="' + pid + '"]');
  if (wrap) {
    const state = wrap.dataset.xftState || '';
    if (state === 'error') {
      // failed wrap stays retryable: an explicit click starts a fresh fetch
      // (clear the cooldown marker; the error was never cached as rows)
      repliesCool.delete(pid);
      wrap.ui({ attrs: { hidden: null } });
      btn.ui({ label: 'Hide replies' });
      loadReplies(wrap, pid);
      return;
    }
    if (state === 'loading') return;
    const hidden = wrap.hasAttribute('hidden');
    // the wrap is a uiEl: the attribute goes through ui() (attrs: null removes)
    wrap.ui({ attrs: { hidden: hidden ? null : '' } });
    btn.ui({ label: hidden ? 'Hide replies' : 'View replies' });
    return;
  }
  wrap = uiEl({ tag: 'div', className: 'xft-rwrap', attrs: { 'data-xft-pid': pid } });
  host.appendChild(wrap);
  btn.ui({ label: 'Hide replies' });
  if (repliesCache.has(pid)) { renderReplies(wrap, repliesCache.get(pid), false, ''); return; }
  if (Date.now() - (repliesCool.get(pid) || 0) < REPLIES_COOL_MS) { renderRepliesError(wrap); return; }
  loadReplies(wrap, pid);
}

function loadReplies(wrap, pid) {
  wrap.dataset.xftState = 'loading';
  wrap.replaceChildren(repliesLine('Loading replies…'));
  // effective forum base (SPEC-02): subpath installs search under /base/search/1/
  const url = repliesSearchUrl(location.origin + (settings.basePath || ''), pid, threadId);
  let settled = false;
  const done = (html) => {
    if (settled) return; settled = true;
    // 200 HTML error/challenge pages carry no result shell — failure, not empty
    if (!isRepliesResultPage(html)) { repliesCool.set(pid, Date.now()); renderRepliesError(wrap); return; }
    const parsed = parseRepliesPage(html);
    // a post matching its own reference is not a reply to itself
    const rows = parsed.rows.filter((r) => r.postId !== pid);
    repliesCache.set(pid, rows);
    renderReplies(wrap, rows, parsed.more, url);
  };
  const fail = () => {
    if (settled) return; settled = true;
    repliesCool.set(pid, Date.now());
    renderRepliesError(wrap);
  };
  gmGetText(url, done, fail);
}

// the loading / empty / error line: a uiText with the legacy class
// (0.37.0); `grow` keeps it a block, as the old div was
function repliesLine(text) {
  return uiText({ className: 'xft-rload', value: text, grow: true });
}

function renderReplies(wrap, rows, more, searchUrl) {
  wrap.dataset.xftState = 'ok';
  wrap.replaceChildren();
  if (!rows.length) {
    wrap.appendChild(repliesLine('No replies found.'));
    return;
  }
  // the table is a uiTable in host mode (0.37.0): no colours of its own,
  // the forum's text colour is inherited. Cells are plain structural spans
  const abs = (href) => { try { return new URL(href, location.origin).href; } catch (e) { return href; } };
  const table = uiTable({
    columns: ['Post #', 'Date', 'Reply'],
    rows: rows.map((r) => [
      uiEl({ tag: 'span', className: 'xft-rnum', children: uiEl({ tag: 'a', attrs: { href: abs(r.href), target: '_blank', rel: 'noopener noreferrer' }, children: '#' + r.postId }) }),
      uiEl({ tag: 'span', className: 'xft-rdate', attrs: r.dateIso ? { title: r.dateIso } : {}, children: r.date || '' }),
      snippetCell(r.snippet)
    ]),
    host: true
  });
  wrap.appendChild(table);
  if (more && searchUrl) {
    wrap.appendChild(uiEl({ tag: 'a', className: 'xft-rmore', attrs: { href: searchUrl, target: '_blank', rel: 'noopener noreferrer' }, children: 'Older replies may exist — open search' }));
  }
}

// a reply snippet cell: text with its http(s) links (appendLinkedText lives
// in the component folder)
function snippetCell(text) {
  const el = uiEl({ tag: 'span', className: 'xft-rsnip' });
  appendLinkedText(el, text);
  return el;
}

function renderRepliesError(wrap) {
  wrap.dataset.xftState = 'error';
  wrap.replaceChildren();
  wrap.appendChild(repliesLine('Replies unavailable — try again shortly.'));
}
