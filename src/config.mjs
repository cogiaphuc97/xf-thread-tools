// config: Storage keys, default settings (delays, caps, AI opts), BASE_SEL selector defaults. No functions, no DOM. (split from the single-file userscript; see scripts/modules.json)
export const SETTINGS_KEY = 'xfThreadTools:settings';
// Bump when extractPost output fields/semantics change (e.g. imgPages, albums,
// posters, hide-merged records): cached thread pages carrying an older version
// are discarded at boot so stale records never hide new extraction shapes.
export const EXTRACT_VERSION = 1;
export function cacheMetaStale(meta, currentVersion) {
  if (!meta || typeof meta !== 'object') return true;
  return meta.extractVersion !== currentVersion;
}
export const AI_KEY = 'xfThreadTools:aiKey'; // API key: GM storage ONLY, never the localStorage fallback (page-readable)
export const DEFAULT_CAP_BYTES = 100 * 1024 * 1024; // 100 MB persistence cap
export const DEFAULT_SETTINGS = {
  delayMs: 350,                // politeness delay between page fetches
  chunkSize: 50,               // sorted-view render chunk
  rowCap: 500,                 // panel rows rendered before "show more" (Links tab)
  capBytes: DEFAULT_CAP_BYTES, // IndexedDB persistence cap
  autoFetch: 1,                // 1 = start fetching the thread when the panel/drawer is first opened
  autoFetchMaxPages: 0,        // 0 = auto-fetch all pages; >0 caps auto-fetch at this page count (Resume/Sort fetch the rest)
  sukebeiSearch: 1,            // 1 = a per-post torrent-search bar on posts whose text carries media codes
  basePath: '',                // '' = auto-detect the subpath the thread route sits under; '/forum' style override for exotic mounts
  forceAnimations: 0,          // 1 = run UI animations even under prefers-reduced-motion
  mediaGroup: 'flat',          // media grid grouping: flat | post | page | user
  mediaOrder: 'default',       // panel item order: default | latest | react (one control, media + links)
  albumHosts: ['gofile.io'],   // hosts whose /d/<id> links are ALBUMS (SPA file hosts with an api.<domain> content API); /d/ otherwise stays video-page routed. gofile default-on (public API); blank/absent adopts this default, 'none' opts out
  gofileSalt: '',              // override for the gofile X-Website-Token salt ('' = baked constant; gofile rotates it inside wt.obf.js)
  selectors: {},               // per-site selector overrides, merged over BASE_SEL
  aiProvider: 'ollama',        // AI tab provider preset (Ollama-only phase; engine stays provider-generic)
  aiBase: '',                  // '' = provider preset base URL
  aiModel: '',                 // selected chat model id
  aiLang: 'en',                // default-prompt language: en | vi
  aiCtxTokens: 0               // context window for chat: 0 = auto (min(model,16k))
};
export const BASE_SEL = {
  // message--post covers stock threads; message--article is the article-view
  // starter post (same data-content="post-<id>", no message--post class) — both
  // stay listed by the shape that matters (article.message with a post id)
  post: 'article.message[data-content^="post-"]',
  postBody: '.bbWrapper',
  author: '.message-name, .message-articleUserName .username',
  date: 'time[datetime]',
  reactionsBar: '.reactionsBar.js-reactionsList',
  reactionsLink: 'a.reactionsBar-link',
  repliesHost: '.message-main',
  image: 'img.bbImage',
  unfurlImage: 'img.bbCodeBlockUnfurl-image',
  unfurlTarget: '.bbCodeBlock--unfurl[data-url]', // link-preview card: data-url is the real target behind a redirect href
  attachment: 'a[href*="attachments"], a.file-preview', // file-preview: XF2 attachment anchors whose file URLs live outside any /attachments/ path (data/<type>/ mounts)
  quote: 'blockquote.bbCodeBlock--quote',
  signature: '.message-signature',
  pageNav: '.pageNav',
  pageNavPage: '.pageNav-page',
  toolbar: '.p-title-pageAction, .p-title .buttonGroup, .p-title',
  toolbarFallback: '.pageContent, .p-body'
};

