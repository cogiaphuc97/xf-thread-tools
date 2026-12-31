# xf-thread-tools

Tampermonkey userscript for XenForo 2 forums. It adds two tools to thread pages:

- **Sort by Reactions** — fetches every page of the thread (sequential, cached), then reorders posts by reaction count. Click again to restore the original order. While a fetch is running the button stays clickable as a cancel affordance; partial threads remain sortable.
- **Media panel** — a floating edge button opens a right-docked drawer with **Media**, **Links**, and **AI** tabs, plus an optional download dashboard and a settings drawer.

Everything runs client-side. No admin access and no server are required.

## Features

### Reaction sorter

- Collects posts across all thread pages with a polite delay between page requests, retrying transient failures and resuming already-cached pages.
- Sort uses parsed reaction counts across the cached thread; sorting an incomplete thread resumes the missing pages first rather than sorting a subset silently.
- Re-clicking restores the original post order. Per-thread cache lives in IndexedDB so revisits do not refetch pages until **Refresh**.
- On reaction-gated sites (the hide-bbcode add-on shape), hidden sections are unlocked for the current user's reaction, merged into the cached record, and the original reaction is restored. On those sites the panel is OP-only and page 1 is the only page fetched. Coverage metadata prevents repeat reaction churn on revisit and reports when a required reaction could not be removed.

### Media tab

- Four-column virtualized grid of images, videos, and embeds, with **All**, **Image**, **Video**, and **Album** sub-tabs and live counts.
- **Group** menu: `flat`, `post`, `page`, or `user`.
- **Sort** menu (Default / Latest / Reactions) governs media and links. Latest walks pages newest → oldest: the auto-fetch and Resume load the newest pages first and arriving pages append below the existing grid rows instead of shifting them; switching to Latest mid-fetch restarts the remaining pages newest-first.
- **Search media or user…** box plus **User** and **Host** filter menus; filters also apply to bulk downloads.
- Selection checkboxes, Shift-click ranges, and a fullscreen viewer with filmstrip.
- Preview thumbnails are fetched once, downscaled, and cached (memory LRU + IndexedDB LRU) with a loading gate and broken/stalled item handling.
- Album links expand lazily:
  - Cross-host `/a/<id>` album pages become album tiles and child media, deduped against direct thread media.
  - `/d/<id>` links on configured `albumHosts` expand through their content API; other `/d/` links stay video-file-page routed.
- Landing-page images auto-upgrade to full resolution when the host exposes an original on the image page.
- Bulk **Download** builds a zip: images, videos, embeds, and album children use the same item list as the grid (current search/filters included). The download dashboard shows progress and failed rows, supports **Retry failed** and **Retry remaining** after a stop/partial run, and seals split zip parts at the per-part size cap.

### Links tab

- External links listed with per-post context, search, and **User** / **Domain** filter menus.
- **Copy all** copies the visible filtered link URLs, one per line; **Export** saves the same visible list as a `.txt` named after the thread. Single-row **Copy** remains available.

### AI tab

- Chat about the cached thread through a local Ollama endpoint (native `/api/chat` with `think: false`) using the OpenAI-compatible wire shape for model listing.
- Quick prompts (**Summarize**, **Top posts**, **Debates**, **Links**, **Warnings**; localized Vietnamese labels), streaming replies with a Stop button that keeps the partial answer, and markdown rendered once on completion via DOM builders (no `innerHTML`; streaming updates one stable text node + caret, and Enter while streaming never aborts the reply).
- AI-generated **follow-up chips** after a completed answer: the model ends with a `<<<NEXT>>>` trailer of short `Label: full question` lines; the trailer is hidden while streaming, stripped from the saved/visible answer, and up to 3 chips appear below the log (short label, title = full question, click sends it). Placeholder/template labels or questions, generic prompts, and duplicate labels are dropped; if nothing useful remains, no chip row is shown. Chips are ephemeral and cleared on send, New chat, Stop, error, or SEARCH.
- A `SEARCH:` follow-up path searches the full cached thread once when the excerpt omits an answer (SEARCH replies never add follow-up chips).
- Context management: the transcript is rebuilt from the post cache each send, fenced as untrusted data, and budgeted against the context window with chat history (`aiHistoryBudget` reserves up to 35%, capped 4k–24k chars; `fitAiHistory` keeps a newest user-first suffix; transcript gets the remainder). Long posts matching the query keep a query-centered snippet. The context row shows a compact usage meter, and the **Context** toggle opens details (posts/transcript size, chat messages/dropped, estimated window usage and `num_ctx`). Post texts are sent to the configured AI endpoint.
- Configuration: Base URL, **Test** to load models, model select, prompt language (`English` / `Tiếng Việt`), and context window (`Auto` or fixed).
- Per-thread chat history persists in GM storage only (`xfThreadTools:aiChat`), capped at 8 threads / 50 messages / 200k characters, sanitized to `role` + `content`, with completed messages saved on send/reply/Stop/SEARCH. Pending and streaming partials are never persisted. **New chat** clears the current thread's stored history. The API key lives in GM storage only, never localStorage or the DOM.
- Chat history is keyed by thread; restored messages render through the same markdown path on reload, while the live input draft is only stashed across in-session view rebuilds.

### Per-post widgets

- **View replies** bar under each post looks up replies on demand through the forum search route, with a session cache and failure cooldown.
- Optional torrent-search bar under posts whose own text contains media codes (quotes and signatures skipped; nothing is requested before a click). Results show a compact table and cache in GM storage; a rate-limit response pauses further searches for a minute.
- Settings toggle **Torrent search on posts** adds or removes the bars live.

### Cache and auto-fetch controls

- IndexedDB cache has a configurable byte cap (100 MB default), accurate post/thumbnail usage accounting, and an Advanced settings row showing `Cache: … (posts … · thumbs …)` with a two-step **Clear cache** / **Confirm clear** action.
- Stale cache records from an older extraction version are discarded and refetched automatically.
- Thread pages are not fetched on page load. With **Auto fetch on panel open** enabled (default), the first time the drawer opens the automatic fetch starts (in the active sort's order and within the page limit); it never repeats on later opens after a Stop or partial. With the setting off, only **Refresh**, **Resume**, and **Sort** fetch.
- Settings has **Auto-fetch page limit (0 = all)**: `0` keeps the full fetch; a positive value limits automatic fetching to the first `N` pages in the active sort's fetch order (`1..N` for Default/Reactions, the newest `N` pages for Latest), leaves the thread marked partial with a limit notice, and does not loop on reopen. **Resume** and the sort path fetch the remaining pages without the limit.
- Hide-bbcode sites always stay on page 1 regardless of the auto-fetch limit.

## Install

Open <https://raw.githubusercontent.com/cogiaphuc97/xf-thread-tools/main/xf-thread-tools.user.js> — Tampermonkey intercepts the URL and offers to install. Updates arrive automatically on version bumps.

### Grants and network access

- `GM_setValue` / `GM_getValue` — settings, AI configuration/key, album/torrent caches, and AI chat history.
- `GM_setClipboard` — Copy buttons and Copy all links.
- `GM_xmlhttpRequest` — cross-host media, album, torrent-search, AI, and download requests that page `fetch` cannot make (for example referer-walled image hosts, API endpoints, and local Ollama).
- `@connect *` — media hosts, CDNs, album hosts, and the configurable AI endpoint are arbitrary or rotate over time; restricting the connect list would break `GM_xmlhttpRequest` on hosts the script has not seen before. A named `@connect sukebei.nyaa.si` grant is also declared for the public torrent-search host.
- Thread pages themselves are fetched same-origin with the browser's session cookies. The script only reads pages your logged-in session can already see.

## Settings

Settings are one JSON object stored in Tampermonkey key `xfThreadTools:settings` (Dashboard → script → Storage, or the panel gear form). The table matches `DEFAULT_SETTINGS` in `src/config.mjs`.

| Key | Default | Meaning |
|-----|---------|---------|
| `delayMs` | `350` | Politeness delay in ms between sequential page fetches. |
| `chunkSize` | `50` | Sorted posts rendered per chunk. |
| `rowCap` | `500` | Panel rows rendered per step before "show more". |
| `capBytes` | `104857600` | IndexedDB persistence cap in bytes; past it, new data stays in memory only. |
| `autoFetch` | `1` | `1` = start fetching the thread when the panel/drawer is first opened; `0` = wait for Refresh/Resume/Sort. Opening a thread alone requests no thread pages. |
| `autoFetchMaxPages` | `0` | `0` = auto-fetch may fetch all pages; `>0` caps auto-fetch at that page count (the newest pages when `mediaOrder` is `latest`). Resume and Sort always fetch the rest. Non-negative integer; invalid/negative values load as `0`. |
| `sukebeiSearch` | `1` | `1` = show the per-post torrent-search bar on posts carrying media codes; `0` = off. |
| `basePath` | `""` | Thread-route subpath override (`"/forum"` style) for exotic mounts; blank auto-detects from the current URL. |
| `forceAnimations` | `0` | `1` = run UI animations even under `prefers-reduced-motion`. |
| `mediaGroup` | `"flat"` | Media grid grouping: `flat` \| `post` \| `page` \| `user`. |
| `mediaOrder` | `"default"` | One ordering control for media and links: `default` (stream) \| `latest` (newest page/position first, fetch/Resume newest page first) \| `react` (reaction count). |
| `albumHosts` | `["gofile.io"]` | Hosts whose `/d/<id>` links are treated as albums. Blank/absent adopts the shipped default; `none` opts out. |
| `gofileSalt` | `""` | Optional website-token salt override for the gofile-family album adapter; blank uses the baked, verified constant. |
| `selectors` | `{}` | Per-site selector overrides merged over `BASE_SEL` (below). |
| `aiProvider` | `"ollama"` | AI tab provider preset (current build is Ollama-focused; coercing unknown values back to `ollama`). |
| `aiBase` | `""` | AI endpoint base URL; blank uses the provider preset (`http://localhost:11434/v1` for Ollama). |
| `aiModel` | `""` | Selected chat model id (loaded from **Test** or persisted from the last choice). |
| `aiLang` | `"en"` | Default prompt language: `en` \| `vi`. |
| `aiCtxTokens` | `0` | Context-window token setting: `0` = auto (model window capped at 16k); positive values force the `num_ctx` size. |

Other GM storage keys: `xfThreadTools:aiKey` (API key, GM-only), `xfThreadTools:aiChat` (per-thread chat history, GM-only), `xfThreadTools:albumExpansions` (album cache), and `xfThreadTools:sukebei` (torrent-search cache). Both caches are TTL-limited and pruned.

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

Fetching a full thread means downloading every page. Opening a thread issues no thread-page requests; fetching starts when the drawer opens (if auto-fetch is on) or when **Refresh**, **Resume**, or **Sort** is clicked. Requests are strictly sequential with `delayMs` between pages, cancellable with **Stop**, bounded by retries with backoff, and cached per thread in IndexedDB. Revisits issue no page requests until **Refresh** (unless cache is stale, incomplete, or auto-fetch was cut short by a limit and you press **Resume**). Use a `delayMs` that respects the forum's terms and do not lower it on forums you do not operate.

## Development

Source lives under `src/`, split by function:

- **Pure ESM modules** (`src/config.mjs`, `parse.mjs`, `media.mjs`, `embed.mjs`, `zip.mjs`, `dlplan.mjs`, `layout.mjs`, `ai.mjs`, `imgnet.mjs`, `replies.mjs`, `sukebei.mjs`, `thumb.mjs`, `hide.mjs`) — unit-tested directly and importable.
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

`.github/workflows/ci.yml` runs on pushes and pull requests to `main` with Node 22: build the bundle, verify `git diff --exit-code -- xf-thread-tools.user.js` (committed bundle matches source), then `npm test`.

### Headless probes

`tests/*-headless.mjs` are local fixture probes (Chrome `--headless=new` + fresh profile + CDP; not part of `npm test`). Each needs the built bundle and prints PASS/FAIL lines. Grouped by focus:

- **Thread data, sorting, cache**: `live-headless.mjs`, `order-headless.mjs`, `latest-headless.mjs`, `sorter-headless.mjs`, `subpath-headless.mjs`, `cache-headless.mjs`, `autofetch-headless.mjs`.
- **Media, thumbs, posters, embeds, albums**: `perf-headless.mjs`, `thumbs-headless.mjs`, `poster-headless.mjs`, `links-headless.mjs`, `media-filter-headless.mjs`, `links-export-headless.mjs`, `albums-headless.mjs`.
- **Downloads**: `dl-split-headless.mjs`, `dl-retry-headless.mjs`.
- **Reaction gates, replies, torrent search**: `hideunlock-headless.mjs`, `replies-headless.mjs`, `sukebei-headless.mjs`.
- **AI and UI system**: `ai-history-headless.mjs`, `soft-studio-headless.mjs`, `ui-headless.mjs` (subsets via `UI_PHASES=main|stop|dash|empty|ai`), `ui-layout-headless.mjs`.

### Layout baseline rule

`tests/ui-layout-headless.mjs` records the box, class list, and text of every visible element in the panel states and compares against the active baseline (`tests/baseline/ui-layout-<version>.json`, newest wins) under a 4px per-element budget.

- Gate changes with `node tests/ui-layout-headless.mjs --check`.
- Never overwrite an existing baseline. After an accepted intentional layout shift, roll a new file forward with `node tests/ui-layout-headless.mjs --roll <version>`, then re-run `--check` and commit the new baseline with the change.
