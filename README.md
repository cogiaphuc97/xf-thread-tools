# xf-thread-tools

Tampermonkey userscript for XenForo 2 forums and TikTok web pages. The same script changes in place on both platforms.

On XenForo 2 thread pages it adds two tools:

- **Sort by Reactions** — fetches every page of the thread (sequential, cached), then reorders posts by reaction count. Click again to restore the original order. While a fetch is running the button stays clickable as a cancel affordance; partial threads remain sortable.
- **Media panel** — a floating edge button opens a right-docked drawer with **Media**, **Links**, and **AI** tabs, plus an optional download dashboard and a settings drawer.

On TikTok web pages it adds a **TikTok web** media panel: profile bulk collection (every post and every carousel item), single post/short/embed viewing, clean-source downloads, and conservative login-wall overlay dismissal on public pages (see [TikTok web](#tiktok-web)).

Everything runs client-side. No admin access and no server are required.

## Features

### TikTok web

Works on public TikTok web pages while logged out; no account is required and no login is automated.

**Surfaces (URL shapes):**
- profile — `/@handle`
- video or photo post — `/@handle/video/<id>` and `/@handle/photo/<id>`
- short link — `/t/<token>`
- embed — `/embed/v2/<id>` (and `/embed/@handle/...`)

**Profile bulk view:**
- The profile scan starts on the first panel open when **Auto-scan profile when panel opens** is on (default), or when you press **Scan**; opening a page alone does not scan.
- Capture rides the native logged-out public page as you scroll: page `fetch`/XHR JSON responses are observed and passed through untouched, and initial embedded page data is parsed without evaluating page scripts.
- Collects **every post** and **every item of every post**: a video post contributes 1 item; a photo/carousel post contributes every slide, not just the cover.
- The grid defaults to a **Flat grid** (one 4-column virtualized grid of all filtered items across posts, no post headers). The toolbar **Grid layout** menu switches to **Group by post**, which recreates the per-post headers (`#postId · N items`) and rows. Both modes offer All / Videos / Photos filters, selection, and a fullscreen viewer with filmstrip.
- The store is session-only. Reloading rescans; media URLs expire and are never persisted.

**Viewing and login wall:**
- On public pages the login-wall overlay is dismissed when **Dismiss login wall** is on (default); body scroll is restored and native media playback is preserved.
- Dismissal is overlay-only and conservative: it never bypasses login-required, private, age/region-gated, or challenge gates, never fills credentials or cookies, and never solves captchas. Gated responses pause the scan with a visible notice and a manual **Rescan**.
- On `/login` the script stays inert. Its own `#xft-*` panel/edge nodes are never hidden by the overlay rules.

**Quality and download:**
- Videos use **clean playback streams only** (`bitrateInfo`/`playAddr` shapes); the watermarked download field is never a candidate and never a fallback. The best resolution/bitrate wins with H.264 preferred for playback; alternative clean candidates remain as a fallback ladder.
- Images pick the largest/original URL candidates (never thumbnails); each carousel slide is its own download item.
- Items whose only source is watermarked fail visibly as **no clean source**; nothing is silently skipped or substituted.
- Zip names are clean and derived from the current view only: `@handle - <postId> - TikTok.zip` when both are known, `@handle - TikTok.zip` for a profile, `<postId> - TikTok.zip` for a post id alone, or `TikTok.zip` otherwise. Captions and host-derived site tags are never included.
- Downloads use the TikTok engine with the same invariants as the XenForo downloader: the archive layout follows the current **Grid layout** mode at click time. **Flat** mode (default) writes top-level media-type folders as needed (`Videos/`, `Pics/`), with entries `Videos/post_<postId>_<NN>.mp4` and `Pics/post_<postId>_<NN>.jpg` (`NN` zero-padded) and no per-post folders. **Group by post** mode creates per-post folders with `post_<postId>/Videos/<NN>.mp4` and `post_<postId>/Pics/<NN>.jpg`. Both layouts keep the 1 GB split-part cap, 4 GB archive/entry ceilings and the same visible failure reasons. **Stop** cancels; **Retry failed** / **Retry remaining** resume after a stop or partial run.

**TikTok settings** (GM storage key `xfThreadTools:tkSettings`, separate from the XenForo `xfThreadTools:settings` object):

| Key | Default | Meaning |
|-----|---------|---------|
| `dismissLoginWall` | `1` | `1` = dismiss login-wall overlays on public pages; `0` = leave the page untouched. Never bypasses login/private/challenge/region gates. |
| `autoScan` | `1` | `1` = start the profile scan on the first panel open; `0` = wait for **Scan**. Never scans on page load. |
| `maxPosts` | `0` | Per-scan post cap; `0` = scan until the safety caps. Clamped to `0..TK_SCAN_MAX_POSTS`. |
| `groupByPost` | `0` | Grid display mode: `0` = flat grid across all posts (default); `1` = group by post with post headers and counts. Also controls bulk-download folder layout (`Videos/` + `Pics/` in flat mode, `post_<id>/Videos/` and `post_<id>/Pics/` in grouped mode) and is switchable from the toolbar **Grid layout** menu. |

Safety caps: `TK_SCAN_MAX_POSTS = 10000` posts, `TK_SCAN_MAX_ITEMS = 100000` items, `TK_SCAN_MAX_ITEMS_PER_POST = 100` items per post. Media and scan results are session-only; only the settings above persist in GM storage.

### Reaction sorter

- Collects posts across all thread pages with a polite delay between page requests, retrying transient failures and resuming already-cached pages.
- Sort uses parsed reaction counts across the cached thread; sorting an incomplete thread resumes the missing pages first rather than sorting a subset silently.
- Re-clicking restores the original post order. Per-thread cache lives in IndexedDB so revisits do not refetch pages until **Refresh**. Cached thread completeness is recomputed against the live thread's page count on each visit: a thread that grew resumes the missing pages, and a thread that shrank ignores/purges records beyond the last page.
- On reaction-gated sites (the hide-bbcode add-on shape), hidden sections are unlocked for the current user's reaction, merged into the cached record, and the original reaction is restored. On those sites the panel is OP-only and page 1 is the only page fetched. Coverage metadata prevents repeat reaction churn on revisit and reports when a required reaction could not be removed; fetched-page unlocks leaving a required reaction active surface the same user-visible note as the live-page path. A **Refresh** during an in-flight live unlock supersedes the older cycle, so it cannot write stale records or start duplicate reaction cycles.

### Media tab

- Four-column virtualized grid of images, videos, and embeds, with **All**, **Image**, **Video**, and **Album** sub-tabs and live counts.
- **Group** menu: `flat`, `post`, `page`, or `user`.
- **Sort** menu (Default / Latest / Reactions) governs media and links. Latest walks pages newest → oldest: the auto-fetch and Resume load the newest pages first and arriving pages append below the existing grid rows instead of shifting them; switching to Latest mid-fetch restarts the remaining pages newest-first.
- **Search media or user…** box plus **User** and **Host** filter menus; filters also apply to bulk downloads.
- Selection checkboxes, Shift-click ranges, and a fullscreen viewer with filmstrip.
- Preview thumbnails are fetched once, downscaled, and cached (memory LRU + IndexedDB LRU) with a loading gate and broken/stalled item handling.
- Album links expand lazily:
  - Cross-host `/a/<id>` album pages become album tiles and child media, deduped against direct thread media. The album slug/label fallback is derived from the pathname (query strings and trailing slashes ignored).
  - `/d/<id>` links on configured `albumHosts` expand through their content API; other `/d/` links stay video-file-page routed. A failed token auth drops the token so the next **Retry** re-authenticates; a failed expansion keeps **Retry**, while a resolved empty album renders an empty state instead of **Retry**.
  - Album walks are bounded: at most 200 ids and 400 requests per cyberdrop-style file walk, and 10 API pages per `/d/` album. A capped or interrupted walk stays session-only and is never persisted to the album cache.
- Landing-page images auto-upgrade to full resolution when the host exposes an original on the image page; downloaded candidate URLs preserve any signed query string.
- Bulk **Download** builds a zip: images, videos, embeds, and album children use the same item list as the grid (current search/filters included). On the **Album** tab the download list is the active album list, and any selection is intersected with it (items selected on other sub-tabs are ignored). The download dashboard shows progress and failed rows, supports **Retry failed** and **Retry remaining** after a stop/partial run, and seals split zip parts at the per-part size cap.
- Zip output is stored (no compression) and has no ZIP64: at most 65,535 entries per archive/part, a 4 GB archive ceiling including headers/central directory/EOCD, and a single-file ceiling of 4 GB minus 64 KiB headroom (plus the exact per-entry name overhead). Over-limit files/archives fail with a visible reason instead of writing a corrupt zip.
- Stop/finish clears per-job and part byte buffers; stale callbacks and zip builds from a stopped/superseded run are ignored and cannot touch a new run. For moved-page (HTML landing response) retries the resolved stream URL is carried into the retry, and an unresolved or repeated HTML response fails permanently for that candidate rather than looping.

### Links tab

- External links listed with per-post context, search, and **User** / **Domain** filter menus.
- **Copy all** copies the visible filtered link URLs, one per line; **Export** saves the same visible list as a `.txt` named after the thread. Single-row **Copy** remains available.

### AI tab

- Chat about the cached thread through a local Ollama endpoint (native `/api/chat` with `think: false`) using the OpenAI-compatible wire shape for model listing.
- Quick prompts (**Summarize**, **Top posts**, **Debates**, **Links**, **Warnings**; localized Vietnamese labels), streaming replies with a Stop button that keeps the partial answer (a stopped reply is saved as the partial assistant turn, never reported as a network error), and markdown rendered once on completion via DOM builders (no `innerHTML`; streaming updates one stable text node + caret, and Enter while streaming never aborts the reply). SSE and NDJSON streams are finalized before completion, flushing the last chunk/event even when the final line has no trailing newline.
- AI-generated **follow-up chips** after a completed answer: the model ends with a `<<<NEXT>>>` trailer of short `Label: full question` lines; the trailer is hidden while streaming, stripped from the saved/visible answer, and up to 3 chips appear below the log (short label, title = full question, click sends it). Placeholder/template labels or questions, generic prompts, and duplicate labels are dropped; if nothing useful remains, no chip row is shown. Chips are ephemeral and cleared on send, New chat, Stop, error, or SEARCH.
- A `SEARCH:` follow-up path searches the full cached thread once when the excerpt omits an answer (SEARCH replies never add follow-up chips).
- Context management: the transcript is rebuilt from the post cache each send, fenced as untrusted data, and budgeted against the context window with chat history (`aiHistoryBudget` reserves up to 35%, capped 4k–24k chars; `fitAiHistory` keeps a newest user-first suffix; transcript gets the remainder). Long posts matching the query keep a query-centered snippet. The context row shows a compact usage meter, and the **Context** toggle opens details (posts/transcript size, chat messages/dropped, estimated window usage and `num_ctx`). Post texts are sent to the configured AI endpoint.
- Configuration: Base URL, **Test** to load models, model select, prompt language (`English` / `Tiếng Việt`), and context window (`Auto` or fixed). Sending while unconfigured opens the AI configuration and keeps the typed draft; **Test** ignores stale responses so a slower old base cannot overwrite models/context for the new base.
- Legacy stored AI keys (`xfThreadTools:aiKey`) are left untouched in GM storage but are never loaded into runtime settings or sent with requests in this Ollama-only build.
- Per-thread chat history persists in GM storage only (`xfThreadTools:aiChat`), capped at 8 threads / 50 messages / 200k characters, sanitized to `role` + `content`, with completed messages saved on send/reply/Stop/SEARCH. Pending and streaming partials are never persisted. **New chat** clears the current thread's stored history. The API key (legacy in this Ollama-only build) lives in GM storage only, never localStorage or the DOM.
- Chat history and the thread cache are keyed by origin + effective base path + route prefix + thread id, so same-id threads on different origins or subfolder forums never collide. Restored messages render through the same markdown path on reload, while the live input draft is only stashed across in-session view rebuilds.

### Per-post widgets

- **View replies** bar under each post looks up replies on demand through the forum search route, following the effective forum base path (including subfolder forums), with a session cache and failure cooldown. Only successful responses are cached; network/HTTP errors and error/block HTML pages are retryable and never cached as an empty result, so the next click retries.
- Optional torrent-search bar under posts whose own text contains media codes (quotes and signatures skipped; nothing is requested before a click). Code detection is boundary-aware, filtering FC2/JAV false positives inside slugs, URLs, and trailing digits. Results show a compact table and cache in GM storage; a rate-limit response marks queued/in-flight searches as limited, pauses all further searches for a minute, and never caches the failure.
- Settings toggle **Torrent search on posts** adds or removes the bars live.

### Cache and auto-fetch controls

- IndexedDB cache has a configurable byte cap (100 MB default), accurate post/thumbnail usage accounting, and an Advanced settings row showing `Cache: … (posts … · thumbs …)` with a two-step **Clear cache** / **Confirm clear** action. Clearing the cache also resets the live runtime (hub state, virtualized grid, render signature, auto-fetch latch) and reseeds from the current live page in memory only; the cleared cache stays cleared until the next explicit fetch.
- Stale cache records from an older extraction version are discarded and refetched automatically.
- Thread pages are not fetched on page load. With **Auto fetch on panel open** enabled (default), only a fresh thread (no persisted partial/stopped/limited cache and not complete) auto-fetches on its first drawer open, in the active sort's order and within the page limit. A persisted partial, stopped, or limit-truncated cache never auto-resumes on reopen or reload; use **Resume** (or **Refresh** / **Sort**) explicitly. With the setting off, only **Refresh**, **Resume**, and **Sort** fetch.
- Settings has **Auto-fetch page limit (0 = all)**: `0` keeps the full fetch; a positive value limits automatic fetching to the first `N` pages in the active sort's fetch order (`1..N` for Default/Reactions, the newest `N` pages for Latest), leaves the thread marked partial with a limit notice, and does not loop on reopen. **Resume** and the sort path fetch the remaining pages without the limit.
- Thread cache records (posts and thread metadata) and AI chat history are namespaced by origin + effective base path + route prefix + thread id, so subfolder forums and different matched origins never overwrite each other. The auto-detected base path is runtime-only and never persisted; only an explicit **Base path** override is saved.
- Hide-bbcode sites always stay on page 1 regardless of the auto-fetch limit.

### Upgrade notes (0.53.0)

- Cache and chat keys now include origin, effective base path, route prefix, and thread id. Old 0.52.x records live under legacy keys and are not mixed with the new namespace; threads are re-fetched once under the new keys.
- Auto-detected base paths are runtime-only and never persisted. If 0.52.x saved a stale **Base path** override for you (older builds could persist the inferred value), clear the **Base path** field in Settings and leave it blank to auto-detect; explicit overrides still persist.

### Upgrade notes (0.55.1)

- **TikTok background scanning**: the profile scanner now dispatches synthetic scroll events on every scroll step, so its own scroll listeners still run and request the next page when the TikTok tab is in the background and native scroll events are suspended.
- **TikTok Rescan**: Rescan keeps already-captured media, scrolls the profile back to the top, forces a fresh walk/pagination pass, and merges results. Previously it cleared everything and could stop immediately when the page was already scrolled to the bottom.

### Upgrade notes (0.55.0)

- **TikTok grid default is now flat**: all filtered media render in one grid without per-post headers. The toolbar **Grid layout** menu switches to **Group by post** (the 0.54.0 layout). Setting `groupByPost` (`0` flat default, `1` grouped) persists in `xfThreadTools:tkSettings`.
- **Cleaner TikTok zip names and folders**: `[Tiktok] @handle - media.zip` is replaced by `@handle - TikTok.zip` (`@handle - <postId> - TikTok.zip` for a single post). Downloads follow the active grid mode: flat mode writes top-level `Videos/` and `Pics/` folders with `post_<postId>_<NN>.<ext>` files; Group by post mode writes `post_<postId>/Videos/` and `post_<postId>/Pics/`. XenForo behavior, caches and layout are unchanged.

### Upgrade notes (0.54.0)

- **Same script, same install/update URL and script name**; it updates in place. Version `0.54.0` adds TikTok web page support alongside XenForo 2 threads.
- **New permissions / matches:** generic hostless `@match` shapes for the TikTok surfaces above, `@grant unsafeWindow` (used only to observe the page's own fetch/XHR JSON responses, which pass through untouched; no page JS is evaluated), and the existing `@connect *` grant now also covers TikTok media CDNs.
- **XenForo behavior and caches are unchanged** in this release (extraction, cache keys, settings and layout are untouched). Existing XenForo settings and IndexedDB caches continue to work.
- **TikTok settings are separate** (`xfThreadTools:tkSettings`) from the XenForo settings object (`xfThreadTools:settings`) and use their own drawer. TikTok media/scan state is session-only and never written to IndexedDB or GM storage.
- Live verification caveats for this release: all local fixture probes pass; the env-gated live probe (`tests/tk-live-headless.mjs`) was **not run** in the 0.54.0 release gate because no live profile/post URL was provided, so real-site behavior (scan responses, overlay shape, clean-stream download) remains unverified live until run manually with `TK_LIVE_PROFILE` / `TK_LIVE_POST`. Fixture passes are not claimed as live verification.

## Install

Open <https://raw.githubusercontent.com/cogiaphuc97/xf-thread-tools/main/xf-thread-tools.user.js> — Tampermonkey intercepts the URL and offers to install. Updates arrive automatically on version bumps.

### Grants and network access

- `GM_setValue` / `GM_getValue` — settings, AI configuration/key, album/torrent caches, and AI chat history.
- `GM_setClipboard` — Copy buttons and Copy all links.
- `GM_xmlhttpRequest` — cross-host media, album, torrent-search, AI, and download requests that page `fetch` cannot make (for example referer-walled image hosts, API endpoints, and local Ollama).
- `unsafeWindow` — TikTok only: observe the page's own same-origin `fetch`/XHR JSON responses (item lists/detail/rehydration shapes) and pass every response/error through untouched. No page JS is evaluated and no request signatures are derived.
- `@match` — XenForo thread shapes plus generic hostless TikTok shapes: `*://*/@*`, `*://*/t/*`, `*://*/embed/v2/*`, `*://*/embed/@*`. Runtime hostnames come from `location` only; no target or CDN hostnames are baked into the script.
- `@connect *` — media hosts, CDNs, album hosts, and the configurable AI endpoint are arbitrary or rotate over time; restricting the connect list would break `GM_xmlhttpRequest` on hosts the script has not seen before. This also covers TikTok media CDNs. A named `@connect` grant is also declared for the public torrent-search host.
- Thread pages themselves are fetched same-origin with the browser's session cookies. The script only reads pages your logged-in session can already see. TikTok runs logged-out on public pages only and never sends credentials or bypasses login gates.

## Settings

Settings are one JSON object stored in Tampermonkey key `xfThreadTools:settings` (Dashboard → script → Storage, or the panel gear form). The table matches `DEFAULT_SETTINGS` in `src/config.mjs`.

| Key | Default | Meaning |
|-----|---------|---------|
| `delayMs` | `350` | Politeness delay in ms between sequential page fetches. |
| `chunkSize` | `50` | Sorted posts rendered per chunk. |
| `rowCap` | `500` | Panel rows rendered per step before "show more". |
| `capBytes` | `104857600` | IndexedDB persistence cap in bytes; past it, new data stays in memory only. |
| `autoFetch` | `1` | `1` = auto-fetch a fresh thread's first panel/drawer open; `0` = wait for Refresh/Resume/Sort. Persisted partial/stopped/limited caches always require explicit Resume. Opening a thread alone requests no thread pages. |
| `autoFetchMaxPages` | `0` | `0` = auto-fetch may fetch all pages; `>0` caps auto-fetch at that page count (the newest pages when `mediaOrder` is `latest`), leaves the thread partial/limited, and does not loop on reopen. Resume and Sort always fetch the rest. Non-negative integer; invalid/negative values load as `0`. |
| `sukebeiSearch` | `1` | `1` = show the per-post torrent-search bar on posts carrying media codes; `0` = off. |
| `basePath` | `""` | Explicit thread-route subpath override (`"/forum"` style) for exotic mounts; blank auto-detects from the current URL. Auto-detected base paths are runtime-only and never persisted; an explicit override persists. Clear a stale 0.52.x persisted value here if needed. |
| `forceAnimations` | `0` | `1` = run UI animations even under `prefers-reduced-motion`. |
| `mediaGroup` | `"flat"` | Media grid grouping: `flat` \| `post` \| `page` \| `user`. |
| `mediaOrder` | `"default"` | One ordering control for media and links: `default` (stream) \| `latest` (newest page/position first, fetch/Resume newest page first) \| `react` (reaction count). |
| `albumHosts` | `["gofile.io"]` | Hosts whose `/d/<id>` links are treated as albums. Blank/absent adopts the shipped default; explicit `none` opts out (saved as `[]`). Normalization applies immediately on save and on reload. |
| `gofileSalt` | `""` | Optional website-token salt override for the gofile-family album adapter; blank uses the baked, verified constant. |
| `selectors` | `{}` | Per-site selector overrides merged over `BASE_SEL` (below). |
| `aiProvider` | `"ollama"` | AI tab provider preset (Ollama-only build; unknown stored values coerce back to `ollama`, and a legacy stored AI key is never sent). |
| `aiBase` | `""` | AI endpoint base URL; blank uses the provider preset (`http://localhost:11434/v1` for Ollama). |
| `aiModel` | `""` | Selected chat model id (loaded from **Test** or persisted from the last choice). |
| `aiLang` | `"en"` | Default prompt language: `en` \| `vi`. |
| `aiCtxTokens` | `0` | Context-window token setting: `0` = auto (model window capped at 16k); positive values force the `num_ctx` size. |

Other GM storage keys: `xfThreadTools:aiKey` (legacy API key, GM-only; left untouched but not loaded or sent in this Ollama-only build), `xfThreadTools:aiChat` (per-thread chat history, GM-only, namespaced by thread identity), `xfThreadTools:albumExpansions` (album cache), `xfThreadTools:sukebei` (torrent-search cache), and `xfThreadTools:tkSettings` (TikTok-only settings described in [TikTok web](#tiktok-web); no media/scan data is persisted). Both caches are TTL-limited and pruned; partial/capped album walks are session-only.

### Selector overrides

Stock XenForo 2 markup works out of the box. If a style renames a class, override just that key:

```json
{ "selectors": { "toolbar": ".myCustomActions", "image": "img.myImageClass" } }
```

Defaults from `BASE_SEL` in `src/config.mjs`:

| Key | Default |
|-----|---------|
| `post` | `article.message[data-content^="post-"]` |
| `postBody` | `.bbWrapper` |
| `author` | `.message-name, .message-articleUserName .username` |
| `date` | `time[datetime]` |
| `reactionsBar` | `.reactionsBar.js-reactionsList` |
| `reactionsLink` | `a.reactionsBar-link` |
| `repliesHost` | `.message-main` |
| `image` | `img.bbImage` |
| `unfurlImage` | `img.bbCodeBlockUnfurl-image` |
| `unfurlTarget` | `.bbCodeBlock--unfurl[data-url]` |
| `attachment` | `a[href*="attachments"], a.file-preview` |
| `quote` | `blockquote.bbCodeBlock--quote` |
| `signature` | `.message-signature` |
| `pageNav` | `.pageNav` |
| `pageNavPage` | `.pageNav-page` |
| `toolbar` | `.p-title-pageAction, .p-title .buttonGroup, .p-title` |
| `toolbarFallback` | `.pageContent, .p-body` |

The `post` selector matches both stock posts and article-view starter posts (`article.message` carrying a `data-content="post-…"` id). Media/links inside quote blocks and signatures are skipped; attachment anchors are scanned across the whole post, with video extensions routed to videos.

## Politeness

Fetching a full thread means downloading every page. Opening a thread issues no thread-page requests; a fresh thread starts fetching when the drawer first opens (if auto-fetch is on), while persisted partial, stopped, or limit-truncated caches require an explicit **Resume**, and **Refresh** / **Sort** always start explicitly. Requests are strictly sequential with `delayMs` between pages, cancellable with **Stop**, bounded by retries with backoff, and cached per thread in IndexedDB. Revisits issue no page requests until **Refresh**; completeness is recomputed against the live page count so a thread that grew fetches missing pages on the next explicit fetch/Resume (and a shrunken thread ignores/purges records beyond its last page). Use a `delayMs` that respects the forum's terms and do not lower it on forums you do not operate.

## Development

Source lives under `src/`, split by function:

- **Pure ESM modules** (`src/config.mjs`, `parse.mjs`, `media.mjs`, `embed.mjs`, `zip.mjs`, `dlplan.mjs`, `layout.mjs`, `ai.mjs`, `imgnet.mjs`, `replies.mjs`, `sukebei.mjs`, `thumb.mjs`, `hide.mjs`, `tiktok.mjs`) — unit-tested directly and importable.
- **Runtime fragments** (`src/rt-*.js`) — order-preserving slices of the single runtime body, concatenated in manifest order.
- **UI layer** (`src/ui/rt-ui.js`, `src/ui/rt-uicss.js`) — the component library and the whole embedded stylesheet.
- `scripts/modules.json` is the module manifest. `scripts/build.mjs` assembles the single-file userscript.

Commands:

```bash
npm run build                          # src/ -> xf-thread-tools.user.js (syntax-checked)
npm test                               # node:test unit suites + bundle smoke
node --check xf-thread-tools.user.js   # syntax gate (build already runs it)
node tests/ui-layout-headless.mjs --check
```

Never edit `xf-thread-tools.user.js` directly — edit `src/` and run `npm run build`. The bundle is committed and CI verifies it matches `src/`.

### CI

`.github/workflows/ci.yml` runs on pushes and pull requests to `main` with Node 22 in two jobs:

- **test**: build the bundle, verify `git diff --exit-code -- xf-thread-tools.user.js` (committed bundle matches source), then `npm test`.
- **probes**: with Chrome available (resolved from `/usr/bin/google-chrome` / PATH and passed via `CHROME`), rebuild, verify the bundle, then run the fast deterministic headless subset: `latest-headless`, `autofetch-headless`, `order-headless`, `cache-headless`, `fetch-state-headless`, `routing-headless`, `dl-state-headless`, `replies-headless`, `sorter-headless`, `soft-studio-headless`, `ui-layout-headless --check`, plus the TikTok fixture probes `platform-headless`, `tkscan-headless`, `tk-ui-headless`, `tk-loginwall-headless`, and `tkdl-headless`. TikTok unit coverage (`tiktok.test.mjs`) runs in the `test` job via `npm test`. The live TikTok probe is manual only and never runs in CI. Longer probe runs (`dl-split-headless`, full UI phases, and the remaining probes above) stay in the release gate.

### Headless probes

`tests/*-headless.mjs` are local fixture probes (Chrome `--headless=new` + fresh profile + CDP; not part of `npm test`). Each needs the built bundle and prints PASS/FAIL lines. Grouped by focus:

- **Thread data, sorting, cache**: `live-headless.mjs`, `order-headless.mjs`, `latest-headless.mjs`, `sorter-headless.mjs`, `subpath-headless.mjs`, `routing-headless.mjs`, `cache-headless.mjs`, `autofetch-headless.mjs`, `fetch-state-headless.mjs`.
- **Media, thumbs, posters, embeds, albums**: `perf-headless.mjs`, `thumbs-headless.mjs`, `poster-headless.mjs`, `links-headless.mjs`, `media-filter-headless.mjs`, `links-export-headless.mjs`, `albums-headless.mjs`.
- **Downloads**: `dl-split-headless.mjs`, `dl-retry-headless.mjs`, `dl-state-headless.mjs`.
- **Reaction gates, replies, torrent search**: `hideunlock-headless.mjs`, `replies-headless.mjs`, `sukebei-headless.mjs`.
- **AI and UI system**: `ai-improve-headless.mjs`, `ai-history-headless.mjs`, `soft-studio-headless.mjs`, `ui-headless.mjs` (subsets via `UI_PHASES=main|stop|dash|empty|ai`), `ui-layout-headless.mjs`.
- **TikTok fixture probes** (local neutral fixture, no live requests): `platform-headless.mjs` (guard dispatch on XenForo/TikTok-shaped/hostile pages), `tkscan-headless.mjs` (capture + profile scan), `tk-ui-headless.mjs` (panel/grid/viewer/settings), `tk-loginwall-headless.mjs` (overlay dismissal), `tkdl-headless.mjs` (download/zip). Unit tests for the pure TikTok model run in `npm test` (`tiktok.test.mjs`).
- **TikTok live probe** (manual, env-gated, never in CI or `npm test`): `TK_LIVE_PROFILE=<public profile URL>` and/or `TK_LIVE_POST=<public post URL> node tests/tk-live-headless.mjs`. It skips and exits 0 when neither variable is set. Optional `TK_LIVE_VERIFY_STREAM=1` checks the first bytes of the top clean video candidate (HTTP 2xx/206, non-empty, not HTML). It reports structural counts/statuses only and never prints captions, author names, handles, or media URLs.

Probes accept a `CHROME` environment override (default `/opt/google/chrome/chrome`). The 0.53.0 release gate passes `albums-headless.mjs` too (its four earlier open FAILs are fixed); `live-headless.mjs` requires a real thread page and network and is not part of the fixture gate. The 0.54.0 TikTok live probe is unrun until a live URL is supplied; see the 0.54.0 upgrade notes.

### Layout baseline rule

`tests/ui-layout-headless.mjs` records the box, class list, and text of every visible element in the panel states and compares against the active baseline (`tests/baseline/ui-layout-<version>.json`, newest wins) under a 4px per-element budget.

- Gate changes with `node tests/ui-layout-headless.mjs --check`.
- Never overwrite an existing baseline. After an accepted intentional layout shift, roll a new file forward with `node tests/ui-layout-headless.mjs --roll <version>`, then re-run `--check` and commit the new baseline with the change.
