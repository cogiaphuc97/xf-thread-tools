// Runtime guard: silent exit on non-XF / non-TikTok pages; under Node
// (tests) document is undefined and nothing below ever runs. Stock threads
// carry data-template="thread_view"; thread-view add-ons suffix it
// (thread_view_<type>, e.g. an article starter post).
  const rootEl = typeof document !== 'undefined' ? document.documentElement : null;
  const tpl = rootEl && rootEl.dataset ? rootEl.dataset.template : '';
  const xfPage = !!(rootEl && rootEl.id === 'XF' && (tpl === 'thread_view' || tpl.indexOf('thread_view_') === 0));
  function isTikTokPage() {
    if (rootEl === null || typeof location === 'undefined' || !location || typeof document === 'undefined') return false;
    const pathname = String(location.pathname || '');
    const kind = tkRouteKind(pathname);
    if (kind !== 'profile' && kind !== 'post' && kind !== 'short' && kind !== 'embed') return false;
    if (/^\/login(?:[/?#]|$)/.test(pathname.split(/[?#]/)[0])) return false;
    return !!document.querySelector('script#__UNIVERSAL_DATA_FOR_REHYDRATION__,script#__FRONTITY_CONNECT_STATE__');
  }
  const XFT_PAGE = xfPage ? 'xf' : (isTikTokPage() ? 'tk' : '');
  if (rootEl && XFT_PAGE) {
    try {
      main();
    } catch (err) {
      console.warn('[xf-thread-tools] init failed: ' + ((err && err.message) || err));
    }
  }
