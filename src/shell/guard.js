// Runtime guard: silent exit on non-XF / non-thread pages; under Node
// (tests) document is undefined and nothing below ever runs. Stock threads
// carry data-template="thread_view"; thread-view add-ons suffix it
// (thread_view_<type>, e.g. an article starter post).
  const rootEl = typeof document !== 'undefined' ? document.documentElement : null;
  const tpl = rootEl && rootEl.dataset ? rootEl.dataset.template : '';
  if (rootEl && rootEl.id === 'XF' && (tpl === 'thread_view' || tpl.indexOf('thread_view_') === 0)) {
    try {
      main();
    } catch (err) {
      console.warn('[xf-thread-tools] init failed: ' + ((err && err.message) || err));
    }
  }
