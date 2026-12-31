// Unit tests for the per-post replies lookup (src/replies.mjs, 0.25.0).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repliesSearchUrl, parseRepliesPage, isRepliesResultPage, looksLikeHtmlErrorPage } from '../src/replies.mjs';

test('repliesSearchUrl builds the XF2 search shape', () => {
  assert.equal(
    repliesSearchUrl('https://example.forum', '14439085', '777'),
    'https://example.forum/search/1/?q=post-14439085&t=post&c[thread]=777&o=date'
  );
  // trailing slash on the origin is normalized away
  assert.equal(
    repliesSearchUrl('https://example.forum/', '5', '12'),
    'https://example.forum/search/1/?q=post-5&t=post&c[thread]=12&o=date'
  );
  // subpath forum: the effective base (origin + settings.basePath) prefixes /search
  assert.equal(
    repliesSearchUrl('https://example.forum/forum', '5', '12'),
    'https://example.forum/forum/search/1/?q=post-5&t=post&c[thread]=12&o=date'
  );
  assert.equal(
    repliesSearchUrl('https://example.forum/forum/', '5', '12'),
    'https://example.forum/forum/search/1/?q=post-5&t=post&c[thread]=12&o=date'
  );
  // empty origin still yields the path shape (runtime always passes origin)
  assert.ok(repliesSearchUrl('', '5', '12').startsWith('/search/1/'));
});

test('parseRepliesPage reads stock XF search rows', () => {
  const html = `<!doctype html><html><body><div class="block-container"><ol class="block-body">
  <li class="block-row block-row--separated js-inlineModContainer" data-author="alice">
    <div class="contentRow"><div class="contentRow-main">
      <h3 class="contentRow-title"><a href="/threads/some-thread.12345/post-2146320/">some thread</a></h3>
      <div class="contentRow-minor"><a href="/members/alice.1/">alice</a> <time class="u-dt" datetime="2026-02-27T12:34:00+00:00" dir="auto">Feb 27, 2026</time></div>
      <div class="contentRow-snippet">re: your post &amp; see https://example.net/x</div>
    </div></div>
  </li>
  <li class="block-row block-row--separated js-inlineModContainer" data-author="bob">
    <div class="contentRow"><div class="contentRow-main">
      <h3 class="contentRow-title"><a href="/threads/some-thread.12345/post-2146500/">some thread</a></h3>
      <div class="contentRow-minor"><time class="u-dt" datetime="2026-02-26T01:02:03+00:00">Feb 26, 2026</time></div>
      <div class="contentRow-snippet">plain <b>snippet</b> text</div>
    </div></div>
  </li>
  </ol></div></body></html>`;
  const { rows, more } = parseRepliesPage(html);
  assert.equal(more, false);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    postId: '2146320',
    href: '/threads/some-thread.12345/post-2146320/',
    date: 'Feb 27, 2026',
    dateIso: '2026-02-27T12:34:00+00:00',
    snippet: 're: your post & see https://example.net/x'
  });
  // tags inside snippet collapse; time text decoded
  assert.equal(rows[1].snippet, 'plain snippet text');
  assert.equal(rows[1].postId, '2146500');
});

test('parseRepliesPage flags a pager and skips rows without post links', () => {
  const html = `<ol class="block-body">
  <li class="block-row block-row--separated js-inlineModContainer">
    <div class="contentRow-main"><h3><a href="/threads/t.1/no-post-here/">x</a></h3>
    <div class="contentRow-snippet">no post link</div></div>
  </li>
  <li class="block-row block-row--separated js-inlineModContainer">
    <div class="contentRow-main"><a href="/threads/t.1/post-9/">nine</a>
    <div class="contentRow-snippet">yes</div></div>
  </li>
  </ol><nav class="pageNav"><div class="pageNav-inner"><a class="pageNav-jump">2</a></div></nav>`;
  const { rows, more } = parseRepliesPage(html);
  assert.equal(more, true);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].postId, '9');
});

test('parseRepliesPage tolerates empty/missing pieces', () => {
  assert.deepEqual(parseRepliesPage(''), { rows: [], more: false });
  assert.deepEqual(parseRepliesPage(null), { rows: [], more: false });
  // row with a post link but no time/snippet still yields a usable entry
  const html = '<li class="block-row block-row--separated js-inlineModContainer">' +
    '<a href="/threads/t.1/post-7/">x</a></li>';
  const { rows } = parseRepliesPage(html);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].postId, '7');
  assert.equal(rows[0].date, '');
  assert.equal(rows[0].snippet, '');
});

test('parseRepliesPage decodes numeric entities in snippets', () => {
  const html = '<li class="block-row block-row--separated js-inlineModContainer">' +
    '<a href="/threads/t.1/post-3/">x</a><div class="contentRow-snippet">&#9829; &lt;3 &quot;q&quot;</div></li>';
  const { rows } = parseRepliesPage(html);
  assert.equal(rows[0].snippet, '♥ <3 "q"');
});

test('isRepliesResultPage: valid result shell ok, HTML error/empty-garbage rejected', () => {
  // valid result page with rows
  assert.equal(isRepliesResultPage('<html><head><title>Search results</title></head><body>' +
    '<ol class="block-body"><li class="block-row block-row--separated"><a href="/post-2">x</a></li></ol></body></html>'), true);
  // valid zero-result page still carries the result shell
  assert.equal(isRepliesResultPage('<html><head><title>Search</title></head><body>' +
    '<div class="block-container"><ol class="block-body"></ol></div></body></html>'), true);
  // HTTP error/challenge pages (even with forum layout chrome) are failures
  assert.equal(isRepliesResultPage('<html><head><title>500 Internal Server Error</title></head>' +
    '<body><div class="block-container">err</div></body></html>'), false);
  assert.equal(isRepliesResultPage('<html><head><title>403 Forbidden</title></head><body>no</body></html>'), false);
  assert.equal(isRepliesResultPage('<html><body><div class="block-body">500 Internal Server Error</div></body></html>'), false);
  assert.equal(isRepliesResultPage('<html><head><title>Just a moment...</title></head><body>block-container</body></html>'), false);
  assert.equal(isRepliesResultPage('{"error":"rate limited"}'), false);
  assert.equal(isRepliesResultPage(''), false);
});

test('looksLikeHtmlErrorPage: full status/challenge shapes only, benign titles pass', () => {
  // real error/challenge pages reject
  for (const html of [
    '<html><head><title>400 Bad Request</title></head><body>x</body></html>',
    '<html><head><title>401 Unauthorized</title></head><body>x</body></html>',
    '<html><head><title>403 Forbidden</title></head><body>x</body></html>',
    '<html><head><title>404 Not Found - Forum</title></head><body>x</body></html>',
    '<html><head><title>500 Internal Server Error</title></head><body>err</body></html>',
    '<html><head><title>503 Service Unavailable</title></head><body>x</body></html>',
    '<html><head><title>502 Bad Gateway</title></head><body>x</body></html>',
    '<html><head><title>Just a moment...</title></head><body>x</body></html>',
    '<html><head><title>Attention Required! | Cloudflare</title></head><body>x</body></html>',
    '<html><head><title>Site</title></head><body><h1>403 Forbidden</h1></body></html>',
    '<html><head><title>Site</title></head><body><h1>Access denied</h1></body></html>',
    '<html><body><div class="block-body">500 Internal Server Error</div></body></html>',
    '<html><body>404 Not Found</body></html>'
  ]) assert.equal(looksLikeHtmlErrorPage(html), true, html);

  // valid landing/result titles that merely contain keywords must pass
  for (const html of [
    '<html><head><title>Error handling tips - Example</title></head><body><img src="https://example.net/a.png"></body></html>',
    '<html><head><title>No results found</title></head><body>Search again</body></html>',
    '<html><head><title>Challenge accepted - Example</title></head><body>x</body></html>',
    '<html><head><title>Access denied: a history</title></head><body>x</body></html>',
    '<html><head><title>500 Days of Summer</title></head><body>x</body></html>',
    '<html><head><title>Site</title></head><body><h1>Error handling tips</h1></body></html>',
    '<html><body><p>This page explains the 404 not found error and how to fix it.</p></body></html>',
    '{"error":"rate limited"}'
  ]) assert.equal(looksLikeHtmlErrorPage(html), false, html);
});

test('isRepliesResultPage: benign keyword titles and themed shells pass; errors still reject', () => {
  const shell = '<div class="block-container"><ol class="block-body">';
  // valid result page whose title contains a keyword still parses
  assert.equal(isRepliesResultPage('<html><head><title>Error handling tips - Forum</title></head><body>' + shell +
    '</ol></div></body></html>'), true);
  assert.equal(isRepliesResultPage('<html><head><title>Challenge accepted</title></head><body>' + shell +
    '</ol></div></body></html>'), true);
  assert.equal(isRepliesResultPage('<html><head><title>Access denied: a history</title></head><body>' + shell +
    '</ol></div></body></html>'), true);
  // valid zero-result page ("No results found") without error language
  assert.equal(isRepliesResultPage('<html><head><title>No results found</title></head><body>' + shell +
    '</ol></div></body></html>'), true);
  // themed markup with non-stock classes: template marker or post links count as shell
  assert.equal(isRepliesResultPage('<html data-template="search_results"><head><title>Search</title></head>' +
    '<body><div class="cards"></div></body></html>'), true);
  assert.equal(isRepliesResultPage('<html><head><title>Search</title></head><body>' +
    '<ol class="themed-list"><li class="themed-row"><a href="/threads/t.1/post-42/">reply</a></li></ol></body></html>'), true);
  // real HTTP/challenge error pages reject even with layout chrome
  for (const html of [
    '<html><head><title>400 Bad Request</title></head><body>' + shell + '</ol></div></body></html>',
    '<html><head><title>403 Forbidden</title></head><body>' + shell + '</ol></div></body></html>',
    '<html><head><title>404 Not Found</title></head><body>' + shell + '</ol></div></body></html>',
    '<html><head><title>500 Internal Server Error</title></head><body>' + shell + '</ol></div></body></html>',
    '<html><head><title>Site</title></head><body><h1>Access denied</h1>' + shell + '</ol></div></body></html>',
    '<html><head><title>Just a moment...</title></head><body>' + shell + '</ol></div></body></html>',
    '<html><body><div class="block-body">500 Internal Server Error</div></body></html>'
  ]) assert.equal(isRepliesResultPage(html), false, html);
});
