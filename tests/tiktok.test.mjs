// Unit tests for the TikTok pure data model (src/tiktok.mjs). Neutral fixtures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as tk from '../src/tiktok.mjs';

const {
  TK_SETTINGS_KEY, TK_SCAN_MAX_POSTS, TK_SCAN_MAX_ITEMS, TK_SCAN_MAX_ITEMS_PER_POST, TK_DEFAULT_SETTINGS,
  tkSettings, tkRouteKind, tkRouteInfo, tkParseRehydration, tkParseItemListResponse,
  tkParseDetailResponse, tkClassifyStatus, tkNormalizeItemStruct, tkPickBestVideo, tkPickBestImage,
  tkPickPreview, tkMergePosts, tkFlattenItems, tkScanCapReached, tkBuildDownloadJobs, tkZipName
} = tk;

const H = 'https://x.test';

function videoItem(over) {
  return Object.assign({
    id: '7000000000000000001',
    createTime: 1700000000,
    desc: 'private caption never stored',
    author: { uniqueId: 'demo_user' },
    video: {
      width: 1080,
      height: 1920,
      originCover: H + '/cover-orig.jpg?sig=c1',
      cover: H + '/cover-low.jpg',
      playAddr: H + '/play.mp4?sig=play&k=v',
      downloadAddr: H + '/watermark.mp4?sig=wm',
      bitrateInfo: [
        { Bitrate: 900000, CodecType: 'h264', PlayAddr: { Width: 540, Height: 960, DataSize: 100000, UrlList: [H + '/540-h264.mp4?sig=a%2Fb&x=1'] } },
        { Bitrate: 1800000, CodecType: 'h265', PlayAddr: { Width: 1080, Height: 1920, DataSize: 300000, UrlList: [H + '/1080-h265.mp4?sig=b'] } },
        { Bitrate: 1800000, CodecType: 'h264', PlayAddr: { Width: 1080, Height: 1920, DataSize: 300000, UrlList: [H + '/1080-h264.mp4?sig=c'] } },
        { Bitrate: 1800000, CodecType: 'bytevc1', PlayAddr: { Width: 1080, Height: 1920, DataSize: 300000, UrlList: [H + '/1080-bytevc1.mp4?sig=d'] } }
      ]
    }
  }, over || {});
}

function carouselItem(over) {
  return Object.assign({
    id: '7000000000000000002',
    createTime: 1700000100,
    author: { uniqueId: 'photo_user' },
    video: { width: 1080, height: 1920, playAddr: H + '/cover-video.mp4?sig=cv' },
    imagePost: {
      cover: { imageURL: { urlList: [H + '/cover.jpg?sig=c'] } },
      images: [0, 1, 2].map((i) => ({
        imageURL: {
          width: 1080 + i,
          height: 1350 + i,
          urlList: [H + '/img' + i + '-orig.jpg?sig=o' + i + '&a=1', H + '/img' + i + '-mid.jpg?sig=m' + i]
        }
      }))
    }
  }, over || {});
}

function noCleanItem(id) {
  return { id: id || '7000000000000000003', video: { width: 720, height: 1280, downloadAddr: H + '/only-wm.mp4?sig=w', cover: H + '/poster.jpg' } };
}

// ---- exports / purity ----
test('exports match the SPEC-T1 list exactly and constants have exact values', () => {
  const expected = [
    'TK_SETTINGS_KEY', 'TK_SCAN_MAX_POSTS', 'TK_SCAN_MAX_ITEMS', 'TK_SCAN_MAX_ITEMS_PER_POST', 'TK_DEFAULT_SETTINGS',
    'tkSettings', 'tkRouteKind', 'tkRouteInfo', 'tkParseRehydration', 'tkParseItemListResponse',
    'tkParseDetailResponse', 'tkClassifyStatus', 'tkNormalizeItemStruct', 'tkPickBestVideo', 'tkPickBestImage',
    'tkPickPreview', 'tkMergePosts', 'tkFlattenItems', 'tkScanCapReached', 'tkBuildDownloadJobs', 'tkZipName'
  ];
  assert.deepEqual(Object.keys(tk).sort(), expected.slice().sort());
  assert.equal(TK_SETTINGS_KEY, 'xfThreadTools:tkSettings');
  assert.equal(TK_SCAN_MAX_POSTS, 10000);
  assert.equal(TK_SCAN_MAX_ITEMS, 100000);
  assert.equal(TK_SCAN_MAX_ITEMS_PER_POST, 100);
  assert.deepEqual(TK_DEFAULT_SETTINGS, { dismissLoginWall: 1, autoScan: 1, maxPosts: 0, groupByPost: 0 });
  for (const n of expected.slice(5)) assert.equal(typeof tk[n], 'function', n + ' is exported function');
});

test('module is DOM/GM free (source imports cleanly under Node)', () => {
  const src = readFileSync(new URL('../src/tiktok.mjs', import.meta.url), 'utf8');
  assert.equal(/\b(document|window|localStorage|sessionStorage|navigator|GM_[A-Za-z]+)\b/.test(src), false);
});

// ---- settings ----
test('tkSettings: defaults for missing/invalid input', () => {
  assert.deepEqual(tkSettings(), TK_DEFAULT_SETTINGS);
  assert.deepEqual(tkSettings(null), TK_DEFAULT_SETTINGS);
  assert.deepEqual(tkSettings({}), TK_DEFAULT_SETTINGS);
  assert.deepEqual(tkSettings('not json'), TK_DEFAULT_SETTINGS);
  assert.deepEqual(tkSettings({ dismissLoginWall: 'yes', autoScan: -1, maxPosts: 'abc' }), TK_DEFAULT_SETTINGS);
});

test('tkSettings: booleans and 0/1 numbers', () => {
  assert.deepEqual(tkSettings({ dismissLoginWall: false, autoScan: true }), { dismissLoginWall: 0, autoScan: 1, maxPosts: 0, groupByPost: 0 });
  assert.deepEqual(tkSettings({ dismissLoginWall: 1, autoScan: 0 }), { dismissLoginWall: 1, autoScan: 0, maxPosts: 0, groupByPost: 0 });
  assert.deepEqual(tkSettings(JSON.stringify({ autoScan: false, maxPosts: 7 })), { dismissLoginWall: 1, autoScan: 0, maxPosts: 7, groupByPost: 0 });
});

test('tkSettings: groupByPost accepts 0/1/booleans, invalid or absent falls back to 0', () => {
  assert.equal(tkSettings({ groupByPost: 0 }).groupByPost, 0);
  assert.equal(tkSettings({ groupByPost: 1 }).groupByPost, 1);
  assert.equal(tkSettings({ groupByPost: true }).groupByPost, 1);
  assert.equal(tkSettings({ groupByPost: false }).groupByPost, 0);
  assert.equal(tkSettings({ groupByPost: '1' }).groupByPost, 0);
  assert.equal(tkSettings({ groupByPost: 'true' }).groupByPost, 0);
  assert.equal(tkSettings({ groupByPost: -1 }).groupByPost, 0);
  assert.equal(tkSettings({ groupByPost: 2 }).groupByPost, 0);
  assert.equal(tkSettings({ groupByPost: null }).groupByPost, 0);
  assert.equal(tkSettings({}).groupByPost, 0);
});

test('tkSettings: maxPosts integer floor, negative default, clamp to hard cap', () => {
  assert.equal(tkSettings({ maxPosts: 25 }).maxPosts, 25);
  assert.equal(tkSettings({ maxPosts: 3.9 }).maxPosts, 3);
  assert.equal(tkSettings({ maxPosts: -5 }).maxPosts, 0);
  assert.equal(tkSettings({ maxPosts: '12' }).maxPosts, 12);
  assert.equal(tkSettings({ maxPosts: 999999 }).maxPosts, TK_SCAN_MAX_POSTS);
  assert.equal(tkSettings({ maxPosts: TK_SCAN_MAX_POSTS }).maxPosts, TK_SCAN_MAX_POSTS);
});

// ---- routes ----
test('tkRouteKind: profile/post/short/embed/login/other shapes', () => {
  assert.equal(tkRouteKind('/@demo'), 'profile');
  assert.equal(tkRouteKind('/@demo/'), 'profile');
  assert.equal(tkRouteKind('/@demo/video/123456'), 'post');
  assert.equal(tkRouteKind('/@demo/photo/987654'), 'post');
  assert.equal(tkRouteKind('/@demo/video/123456/'), 'post');
  assert.equal(tkRouteKind('/@demo/video/abc'), 'other');
  assert.equal(tkRouteKind('/@demo/extra/1'), 'other');
  assert.equal(tkRouteKind('/t/abc123XYZ'), 'short');
  assert.equal(tkRouteKind('/t/abc123/'), 'short');
  assert.equal(tkRouteKind('/embed/v2/123456'), 'embed');
  assert.equal(tkRouteKind('/embed/@demo/video/123456'), 'embed');
  assert.equal(tkRouteKind('/embed/@demo'), 'embed');
  assert.equal(tkRouteKind('/login'), 'login');
  assert.equal(tkRouteKind('/login/phone'), 'login');
  assert.equal(tkRouteKind('/'), 'other');
  assert.equal(tkRouteKind(''), 'other');
  assert.equal(tkRouteKind(null), 'other');
  assert.equal(tkRouteKind('/misc/page'), 'other');
});

test('tkRouteKind: ignores query/hash and tolerates absolute URL or malformed percent', () => {
  assert.equal(tkRouteKind('/@demo?lang=en#top'), 'profile');
  assert.equal(tkRouteKind('https://x.test/@demo/video/42?x=1'), 'post');
  assert.equal(tkRouteKind('/@%E0%A4%A'), 'profile');
  assert.doesNotThrow(() => tkRouteKind('/@%'));
});

test('tkRouteInfo: fields extracted, host independent, malformed percent safe', () => {
  assert.deepEqual(tkRouteInfo({ pathname: '/@demo' }), { kind: 'profile', handle: 'demo', postId: '', mediaKind: '', token: '' });
  assert.deepEqual(tkRouteInfo({ pathname: '/@demo/', search: '?a=1', hash: '#x' }), { kind: 'profile', handle: 'demo', postId: '', mediaKind: '', token: '' });
  assert.deepEqual(tkRouteInfo({ pathname: '/@demo/video/123' }), { kind: 'post', handle: 'demo', postId: '123', mediaKind: 'video', token: '' });
  assert.deepEqual(tkRouteInfo({ pathname: '/@demo/photo/456' }), { kind: 'post', handle: 'demo', postId: '456', mediaKind: 'photo', token: '' });
  assert.deepEqual(tkRouteInfo({ pathname: '/t/tok_123' }), { kind: 'short', handle: '', postId: '', mediaKind: '', token: 'tok_123' });
  assert.deepEqual(tkRouteInfo({ pathname: '/embed/v2/789' }), { kind: 'embed', handle: '', postId: '789', mediaKind: '', token: '' });
  assert.equal(tkRouteInfo({ pathname: '/embed/@demo/video/789' }).kind, 'embed');
  assert.equal(tkRouteInfo({ pathname: '/embed/@demo/video/789' }).handle, 'demo');
  assert.equal(tkRouteInfo({ pathname: '/embed/@demo/video/789' }).postId, '789');
  assert.equal(tkRouteInfo({ pathname: '/login' }).kind, 'login');
  assert.equal(tkRouteInfo({ pathname: '/x' }).kind, 'other');
  assert.equal(tkRouteInfo(null).kind, 'other');
  // host independence
  assert.equal(tkRouteInfo({ pathname: '/@demo', hostname: 'x.test' }).handle, 'demo');
  assert.equal(tkRouteInfo({ pathname: '/@demo', hostname: 'y.test' }).handle, 'demo');
  assert.equal(tkRouteInfo('https://x.test/@demo/photo/9').handle, 'demo');
  // malformed percent: no throw, raw token kept
  const bad = tkRouteInfo({ pathname: '/t/%E0%A4%A' });
  assert.equal(bad.kind, 'short');
  assert.equal(bad.token, '%E0%A4%A');
  assert.doesNotThrow(() => tkRouteInfo({ pathname: '/@%E0%A4%A' }));
});

// ---- rehydration parsing ----
test('tkParseRehydration: profile initial item list + user detail scope', () => {
  const json = JSON.stringify({
    __DEFAULT_SCOPE__: {
      'webapp.user-detail': { statusCode: 0, userInfo: { user: { id: '42', uniqueId: 'demo_user', secUid: 'sec_abc' } } },
      'webapp.item-list': { statusCode: 0, itemList: [videoItem(), carouselItem()], hasMore: true }
    }
  });
  const r = tkParseRehydration(json);
  assert.equal(r.state, 'ok');
  assert.equal(r.posts.length, 2);
  assert.deepEqual(r.posts.map((p) => p.id), ['7000000000000000001', '7000000000000000002']);
  assert.deepEqual(r.user, { id: '42', handle: 'demo_user', secUid: 'sec_abc' });
  assert.equal(r.hasMore, true);
  assert.equal(r.hasMoreSeen, true);
  assert.equal(r.rawStatus, 0);
});

test('tkParseRehydration: single post detail scope + object input', () => {
  const obj = { __DEFAULT_SCOPE__: { 'webapp.video-detail': { statusCode: 0, itemInfo: { itemStruct: videoItem() } } } };
  const r = tkParseRehydration(obj);
  assert.equal(r.state, 'ok');
  assert.equal(r.posts.length, 1);
  assert.equal(r.posts[0].items.length, 1);
  assert.equal(r.hasMore, null);
  assert.equal(r.hasMoreSeen, false);
  assert.equal(r.user, null);
});

test('tkParseRehydration: embed frontity-style videoList', () => {
  const r = tkParseRehydration({ source: { data: { videoList: [videoItem(), carouselItem()] } } });
  assert.equal(r.state, 'ok');
  assert.deepEqual(r.posts.map((p) => p.id), ['7000000000000000001', '7000000000000000002']);
});

test('tkParseRehydration: malformed JSON, empty, missing nested keys, error status', () => {
  const bad = tkParseRehydration('{not json');
  assert.deepEqual(bad, { posts: [], user: null, state: 'error', hasMore: null, hasMoreSeen: false, rawStatus: null });
  assert.equal(tkParseRehydration('').state, 'empty');
  assert.equal(tkParseRehydration('   ').state, 'empty');
  assert.equal(tkParseRehydration(null).state, 'empty');
  const missing = tkParseRehydration({ __DEFAULT_SCOPE__: {} });
  assert.equal(missing.state, 'empty');
  assert.equal(missing.posts.length, 0);
  assert.equal(missing.rawStatus, null);
  const err = tkParseRehydration({ __DEFAULT_SCOPE__: { 'webapp.video-detail': { statusCode: 9999, statusMsg: 'x' } } });
  assert.equal(err.state, 'error');
  assert.equal(err.posts.length, 0);
  assert.equal(err.rawStatus, 9999);
});

// ---- item list / detail parsing ----
test('tkParseItemListResponse: pagination, dedup within response', () => {
  const r = tkParseItemListResponse({ statusCode: 0, itemList: [videoItem(), videoItem(), carouselItem()], hasMore: true, cursor: 'next_1' });
  assert.equal(r.state, 'ok');
  assert.deepEqual(r.posts.map((p) => p.id), ['7000000000000000001', '7000000000000000002']);
  assert.equal(r.hasMore, true);
  assert.equal(r.hasMoreSeen, true);
  assert.equal(r.cursor, 'next_1');
});

test('tkParseItemListResponse: empty ok is empty, error status / invalid is error', () => {
  const empty = tkParseItemListResponse({ statusCode: 0, itemList: [], hasMore: false, cursor: '' });
  assert.deepEqual(empty, { posts: [], hasMore: false, hasMoreSeen: true, cursor: '', state: 'empty' });
  assert.equal(tkParseItemListResponse({ statusCode: 5, itemList: [] }).state, 'error');
  assert.equal(tkParseItemListResponse(null).state, 'error');
  assert.equal(tkParseItemListResponse('{bad').state, 'error');
  assert.equal(tkParseItemListResponse({}).state, 'error');
  const wrapped = tkParseItemListResponse({ data: { itemList: [carouselItem()], hasMore: true, cursor: 'c2' } });
  assert.equal(wrapped.state, 'ok');
  assert.equal(wrapped.posts.length, 1);
  assert.equal(wrapped.hasMore, true);
  assert.equal(wrapped.hasMoreSeen, true);
  assert.equal(wrapped.cursor, 'c2');
});

test('tkParseRehydration/tkParseItemListResponse: absent hasMore exposed as unseen (null), not false', () => {
  const reh = tkParseRehydration({ __DEFAULT_SCOPE__: { 'webapp.item-list': { statusCode: 0, itemList: [videoItem()] } } });
  assert.equal(reh.state, 'ok');
  assert.equal(reh.hasMore, null);
  assert.equal(reh.hasMoreSeen, false);
  const listAbsent = tkParseItemListResponse({ statusCode: 0, itemList: [videoItem()] });
  assert.equal(listAbsent.state, 'ok');
  assert.equal(listAbsent.hasMore, null);
  assert.equal(listAbsent.hasMoreSeen, false);
  const listFalse = tkParseItemListResponse({ statusCode: 0, itemList: [], hasMore: false });
  assert.equal(listFalse.hasMore, false);
  assert.equal(listFalse.hasMoreSeen, true);
  const det = tkParseDetailResponse(videoItem());
  assert.equal(det.hasMore, null);
  assert.equal(det.hasMoreSeen, false);
});

test('tkParseDetailResponse: direct item, wrappers, list, empty and error', () => {
  const direct = tkParseDetailResponse(videoItem());
  assert.equal(direct.state, 'ok');
  assert.equal(direct.posts.length, 1);
  const wrapped = tkParseDetailResponse({ statusCode: 0, itemInfo: { itemStruct: videoItem() } });
  assert.equal(wrapped.state, 'ok');
  assert.equal(wrapped.posts.length, 1);
  const list = tkParseDetailResponse([videoItem(), carouselItem()]);
  assert.equal(list.state, 'ok');
  assert.equal(list.posts.length, 2);
  assert.equal(tkParseDetailResponse({ statusCode: 0 }).state, 'empty');
  assert.equal(tkParseDetailResponse({ statusCode: 7 }).state, 'error');
  assert.equal(tkParseDetailResponse(null).state, 'error');
});

// ---- status classification ----
test('tkClassifyStatus: http and business status mapping', () => {
  assert.equal(tkClassifyStatus({ httpStatus: 200, hasItems: true }).state, 'ok');
  assert.equal(tkClassifyStatus({ httpStatus: 200, hasItems: false }).state, 'empty');
  assert.equal(tkClassifyStatus({ httpStatus: 401 }).state, 'login');
  assert.equal(tkClassifyStatus({ httpStatus: 403 }).state, 'challenge');
  assert.equal(tkClassifyStatus({ httpStatus: 403, redirectedToLogin: true }).state, 'login');
  assert.equal(tkClassifyStatus({ httpStatus: 403, kind: 'private' }).state, 'private');
  assert.equal(tkClassifyStatus({ httpStatus: 429 }).state, 'rate');
  assert.equal(tkClassifyStatus({ httpStatus: 404 }).state, 'empty');
  assert.equal(tkClassifyStatus({ httpStatus: 503 }).state, 'error');
  assert.equal(tkClassifyStatus({ statusCode: 0, hasItems: true }).state, 'ok');
  assert.equal(tkClassifyStatus({ statusCode: 0, hasItems: false }).state, 'empty');
  assert.equal(tkClassifyStatus({ statusCode: 12345, hasItems: false }).state, 'error');
  assert.equal(tkClassifyStatus({ kind: 'challenge', hasItems: false }).state, 'challenge');
  assert.equal(tkClassifyStatus({ kind: 'login', hasItems: false }).state, 'login');
  assert.notEqual(tkClassifyStatus({ statusCode: 99 }).reason, '');
});

// ---- normalization ----
test('tkNormalizeItemStruct: video candidates exclude watermark, ordered, signatures verbatim', () => {
  const post = tkNormalizeItemStruct(videoItem());
  assert.equal(post.id, '7000000000000000001');
  assert.equal(post.handle, 'demo_user');
  assert.equal(post.createTime, 1700000000);
  assert.equal(post.items.length, 1);
  const it = post.items[0];
  assert.equal(it.key, '7000000000000000001:0');
  assert.equal(it.postId, post.id);
  assert.equal(it.index, 0);
  assert.equal(it.kind, 'video');
  assert.equal(it.poster, H + '/cover-orig.jpg?sig=c1');
  assert.equal(it.width, 1080);
  assert.equal(it.height, 1920);
  assert.equal(it.hasCleanSource, true);
  assert.equal(it.candidates.length, 5);
  assert.deepEqual(it.candidates.map((c) => c.url), [
    H + '/1080-h264.mp4?sig=c',
    H + '/1080-h265.mp4?sig=b',
    H + '/1080-bytevc1.mp4?sig=d',
    H + '/play.mp4?sig=play&k=v',
    H + '/540-h264.mp4?sig=a%2Fb&x=1'
  ]);
  assert.equal(it.candidates.some((c) => /watermark|wm\.mp4/.test(c.url)), false);
  assert.equal(it.candidates.some((c) => /wm/.test(c.source || '')), false);
  assert.equal(it.candidates[0].codec, 'h264');
  assert.equal(it.candidates[0].bitrate, 1800000);
  assert.equal(it.candidates[0].size, 300000);
  assert.equal(it.candidates[0].width, 1080);
  assert.equal(it.candidates[0].height, 1920);
  assert.equal(it.candidates[0].source, 'bitrateInfo');
  assert.equal(it.candidates[4].url, H + '/540-h264.mp4?sig=a%2Fb&x=1');
  // best video = h264 tie-break; preview = h264
  assert.equal(tkPickBestVideo(it).url, H + '/1080-h264.mp4?sig=c');
  assert.equal(tkPickPreview(it).url, H + '/1080-h264.mp4?sig=c');
  assert.equal(it.playable.url, H + '/1080-h264.mp4?sig=c');
  // captions never stored
  assert.equal('desc' in post, false);
  assert.equal(JSON.stringify(post).includes('private caption'), false);
});

test('tkPickBestVideo / tkPickPreview: H.264 preview beats higher-res H.265; H264>H265>other tie-break', () => {
  const raw = {
    id: '7100000000000000001',
    author: { uniqueId: 'u' },
    video: {
      width: 1080, height: 1920,
      bitrateInfo: [
        { Bitrate: 2000000, CodecType: 'h265', PlayAddr: { Width: 1080, Height: 1920, DataSize: 500000, UrlList: [H + '/hi-h265.mp4?x=1'] } },
        { Bitrate: 800000, CodecType: 'h264', PlayAddr: { Width: 540, Height: 960, DataSize: 100000, UrlList: [H + '/lo-h264.mp4?x=2'] } }
      ]
    }
  };
  const it = tkNormalizeItemStruct(raw).items[0];
  assert.equal(tkPickBestVideo(it).url, H + '/hi-h265.mp4?x=1');
  assert.equal(tkPickPreview(it).url, H + '/lo-h264.mp4?x=2');
  assert.equal(it.playable.url, H + '/lo-h264.mp4?x=2');

  const cands = [
    { url: H + '/a', width: 720, height: 1280, bitrate: 1, size: 1, codec: 'bytevc1' },
    { url: H + '/b', width: 720, height: 1280, bitrate: 1, size: 1, codec: 'hvc1' },
    { url: H + '/c', width: 720, height: 1280, bitrate: 1, size: 1, codec: 'avc1' }
  ];
  assert.equal(tkPickBestVideo({ kind: 'video', candidates: cands }).url, H + '/c');
});

test('tkPickBestVideo: skips invalid/unplayable and watermarked candidates', () => {
  const cands = [
    { url: H + '/bad-flag.mp4', width: 2160, height: 3840, bitrate: 9, size: 9, codec: 'h264', valid: false },
    { url: H + '/unplayable.mp4', width: 2160, height: 3840, bitrate: 9, size: 9, codec: 'h264', playable: false },
    { url: H + '/wm.mp4', width: 2160, height: 3840, bitrate: 9, size: 9, codec: 'h264', source: 'downloadAddr' },
    { url: 'not-a-url', width: 2160, height: 3840, bitrate: 9, size: 9, codec: 'h264' },
    { url: H + '/good.mp4?sig=1', width: 720, height: 1280, bitrate: 1, size: 1, codec: 'h265' }
  ];
  assert.equal(tkPickBestVideo({ kind: 'video', candidates: cands }).url, H + '/good.mp4?sig=1');
  assert.equal(tkPickPreview({ kind: 'video', candidates: cands }).url, H + '/good.mp4?sig=1');
});

test('tkNormalizeItemStruct: download-only video has no clean source, no crash', () => {
  const post = tkNormalizeItemStruct(noCleanItem());
  assert.equal(post.items.length, 1);
  const it = post.items[0];
  assert.deepEqual(it.candidates, []);
  assert.equal(it.hasCleanSource, false);
  assert.equal(it.playable, null);
  assert.equal(it.poster, H + '/poster.jpg');
  assert.equal(tkPickBestVideo(it), null);
  assert.equal(tkPickPreview(it), null);
});

test('tkNormalizeItemStruct: carousel emits one item per slide in order, no cover video, best first', () => {
  const post = tkNormalizeItemStruct(carouselItem());
  assert.equal(post.id, '7000000000000000002');
  assert.equal(post.items.length, 3);
  assert.deepEqual(post.items.map((it) => it.kind), ['image', 'image', 'image']);
  assert.deepEqual(post.items.map((it) => it.index), [0, 1, 2]);
  assert.deepEqual(post.items.map((it) => it.key), ['7000000000000000002:0', '7000000000000000002:1', '7000000000000000002:2']);
  assert.equal(post.items.some((it) => it.kind === 'video'), false);
  post.items.forEach((it, i) => {
    assert.equal(it.candidates.length, 2);
    assert.equal(it.candidates[0].url, H + '/img' + i + '-orig.jpg?sig=o' + i + '&a=1');
    assert.equal(it.candidates[1].url, H + '/img' + i + '-mid.jpg?sig=m' + i);
    assert.equal(it.poster, H + '/img' + i + '-orig.jpg?sig=o' + i + '&a=1');
    assert.equal(it.width, 1080 + i);
    assert.equal(it.height, 1350 + i);
    assert.equal(it.hasCleanSource, true);
    assert.equal(tkPickBestImage(it).url, it.candidates[0].url);
    assert.equal(tkPickPreview(it).url, it.candidates[0].url);
  });
});

test('tkNormalizeItemStruct: image with no URL still emits item with empty candidates', () => {
  const raw = {
    id: '7200000000000000001',
    imagePost: { images: [{ imageURL: { urlList: [] } }, { imageURL: { urlList: [H + '/ok.jpg?sig=1'] } }] }
  };
  const post = tkNormalizeItemStruct(raw);
  assert.equal(post.items.length, 2);
  assert.deepEqual(post.items[0].candidates, []);
  assert.equal(post.items[0].hasCleanSource, false);
  assert.equal(post.items[0].playable, null);
  assert.equal(post.items[1].candidates.length, 1);
  assert.equal(post.items[1].hasCleanSource, true);
});

test('tkNormalizeItemStruct: candidate URL filtering rejects non-http/invalid URLs', () => {
  const raw = {
    id: '7300000000000000001',
    video: {
      playAddr: 'not a url',
      bitrateInfo: [{
        Bitrate: 1000, CodecType: 'h264',
        PlayAddr: { Width: 720, Height: 1280, UrlList: ['/relative.mp4', 'ftp://x.test/f.mp4', 'javascript:alert(1)', 'https://', H + '/ok.mp4?sig=keep'] }
      }]
    }
  };
  const it = tkNormalizeItemStruct(raw).items[0];
  assert.deepEqual(it.candidates.map((c) => c.url), [H + '/ok.mp4?sig=keep']);
  assert.equal(it.hasCleanSource, true);

  const img = tkNormalizeItemStruct({
    id: '7300000000000000002',
    imagePost: { images: [{ imageURL: { urlList: ['//x.test/a.jpg', 'blob:https://x.test/1', H + '/real.jpg?sig=z'] } }] }
  });
  assert.deepEqual(img.items[0].candidates.map((c) => c.url), [H + '/real.jpg?sig=z']);
});

test('tkNormalizeItemStruct: image candidates rank largest declared dimensions, then original markers, raw order tie-break', () => {
  const raw = {
    id: '7350000000000000001',
    imagePost: {
      images: [{
        imageURL: {
          width: 720, height: 900,
          urlList: [
            H + '/plain-a.jpg',
            { url: H + '/large-1.jpg', width: 1080, height: 1350 },
            H + '/plain-b.jpg',
            { url: H + '/large-2.jpg', width: 1080, height: 1350 },
            'not-a-url'
          ]
        }
      }]
    }
  };
  const it = tkNormalizeItemStruct(raw).items[0];
  assert.deepEqual(it.candidates.map((c) => c.url), [
    H + '/large-1.jpg', H + '/large-2.jpg', H + '/plain-a.jpg', H + '/plain-b.jpg'
  ]);
  assert.deepEqual(it.candidates.map((c) => c.width), [1080, 1080, 720, 720]);
  assert.deepEqual(it.candidates.map((c) => c.height), [1350, 1350, 900, 900]);
  assert.equal(it.poster, H + '/large-1.jpg');
  assert.equal(it.width, 1080);
  assert.equal(it.height, 1350);
  assert.equal(tkPickBestImage(it).url, H + '/large-1.jpg');

  const marked = tkNormalizeItemStruct({
    id: '7350000000000000002',
    imagePost: {
      images: [{ imageURL: { urlList: [H + '/img-mid.jpg', H + '/img-orig.jpg', H + '/img-other.jpg'] } }]
    }
  }).items[0];
  assert.deepEqual(marked.candidates.map((c) => c.url), [H + '/img-orig.jpg', H + '/img-mid.jpg', H + '/img-other.jpg']);
  assert.equal(marked.poster, H + '/img-orig.jpg');

  const explicit = tkNormalizeItemStruct({
    id: '7350000000000000003',
    imagePost: {
      images: [{ imageURL: { urlList: [
        { url: H + '/thumb-a.jpg', width: 320, height: 400 },
        { url: H + '/thumb-b.jpg', width: 1080, height: 1350, original: false }
      ] } }]
    }
  }).items[0];
  assert.deepEqual(explicit.candidates.map((c) => c.url), [H + '/thumb-b.jpg', H + '/thumb-a.jpg']);
  assert.equal(explicit.candidates[0].original, false);
});

test('tkNormalizeItemStruct: malformed/junk/ad/live entries ignored', () => {
  assert.equal(tkNormalizeItemStruct(null), null);
  assert.equal(tkNormalizeItemStruct({}), null);
  assert.equal(tkNormalizeItemStruct({ id: '' }), null);
  assert.equal(tkNormalizeItemStruct({ id: '1' }), null);
  assert.equal(tkNormalizeItemStruct({ id: '2', video: {} }), null);
  assert.equal(tkNormalizeItemStruct({ id: '3', imagePost: { images: [] } }), null);
  assert.equal(tkNormalizeItemStruct(videoItem({ isAd: true })), null);
  assert.equal(tkNormalizeItemStruct(videoItem({ adInfo: { id: 1 } })), null);
  assert.equal(tkNormalizeItemStruct(videoItem({ isLive: true })), null);
  assert.equal(tkNormalizeItemStruct(videoItem({ liveInfo: { room: 1 } })), null);
});

test('tkNormalizeItemStruct: items per post capped', () => {
  const images = [];
  for (let i = 0; i < 150; i++) images.push({ imageURL: { width: 100, height: 100, urlList: [H + '/i' + i + '.jpg'] } });
  const post = tkNormalizeItemStruct({ id: '7400000000000000001', imagePost: { images } });
  assert.equal(post.items.length, TK_SCAN_MAX_ITEMS_PER_POST);
  assert.equal(post.items[0].key, '7400000000000000001:0');
  assert.equal(post.items[99].key, '7400000000000000001:99');
});

// ---- merge / flatten ----
test('tkMergePosts: dedup, placeholder upgrade, stable first-seen order, no input mutation', () => {
  const placeholder = { id: '1', handle: '', createTime: 0, items: [] };
  const p2 = { id: '2', handle: 'two', createTime: 20, items: [{
    key: '2:0', postId: '2', index: 0, kind: 'video', poster: '', width: 1, height: 1,
    candidates: [{ url: H + '/2.mp4', width: 1, height: 1, bitrate: 0, codec: '', size: 0, source: 'playAddr' }],
    playable: null, hasCleanSource: true
  }] };
  const existing = [placeholder, p2];
  const inc1 = { id: '1', handle: 'one', createTime: 10, items: [{
    key: '1:0', postId: '1', index: 0, kind: 'video', poster: H + '/p.jpg', width: 2, height: 2,
    candidates: [{ url: H + '/1.mp4', width: 2, height: 2, bitrate: 0, codec: '', size: 0, source: 'playAddr' }],
    playable: null, hasCleanSource: true
  }] };
  const p3 = { id: '3', handle: 'three', createTime: 30, items: [] };
  const incoming = [p3, inc1];
  const snapshot = JSON.stringify({ existing, incoming });
  const merged = tkMergePosts(existing, incoming);
  assert.deepEqual(merged.map((p) => p.id), ['1', '2', '3']);
  assert.equal(merged[0].handle, 'one');
  assert.equal(merged[0].createTime, 10);
  assert.equal(merged[0].items.length, 1);
  assert.equal(merged[0].items[0].key, '1:0');
  assert.equal(merged[1].items.length, 1);
  // no mutation of inputs
  assert.equal(JSON.stringify({ existing, incoming }), snapshot);
  assert.notEqual(merged, existing);
});

test('tkMergePosts: later duplicates keep the most complete item list', () => {
  const mk = (n) => ({
    id: '9', handle: 'nine', createTime: 1, items: [{
      key: '9:0', postId: '9', index: 0, kind: 'video', poster: '', width: 1, height: 1,
      candidates: Array.from({ length: n }, (_, i) => ({ url: H + '/c' + i + '.mp4', width: 1, height: 1, bitrate: 0, codec: '', size: 0, source: 'playAddr' })),
      playable: null, hasCleanSource: true
    }]
  });
  const less = tkMergePosts([mk(3)], [{ id: '9', handle: 'nine', createTime: 1, items: mk(1).items }]);
  assert.equal(less.length, 1);
  assert.equal(less[0].items[0].candidates.length, 3);
  const more = tkMergePosts([mk(1)], [mk(4)]);
  assert.equal(more[0].items[0].candidates.length, 4);
  // placeholder post with zero items does not erase populated items
  const keep = tkMergePosts([mk(2)], [{ id: '9', handle: 'nine', createTime: 1, items: [] }]);
  assert.equal(keep[0].items[0].candidates.length, 2);
});

test('tkFlattenItems: post order then item index order, byKey lookup', () => {
  const posts = [
    { id: 'b', items: [{ key: 'b:1', index: 1 }, { key: 'b:0', index: 0 }] },
    { id: 'a', items: [{ key: 'a:0', index: 0 }] }
  ];
  const { items, byKey } = tkFlattenItems(posts);
  assert.deepEqual(items.map((it) => it.key), ['b:0', 'b:1', 'a:0']);
  assert.equal(byKey['b:1'].index, 1);
  assert.equal(byKey['a:0'].key, 'a:0');
  assert.deepEqual(tkFlattenItems(null), { items: [], byKey: {} });
});

// ---- caps ----
test('tkScanCapReached: post cap, item cap, settings maxPosts, 0 = hard cap', () => {
  assert.deepEqual(tkScanCapReached(0, 0, 0), { reached: false, reason: '' });
  assert.deepEqual(tkScanCapReached(TK_SCAN_MAX_POSTS - 1, 0, 0), { reached: false, reason: '' });
  assert.deepEqual(tkScanCapReached(TK_SCAN_MAX_POSTS, 0, 0), { reached: true, reason: 'post-cap' });
  assert.deepEqual(tkScanCapReached(1, TK_SCAN_MAX_ITEMS, 0), { reached: true, reason: 'item-cap' });
  assert.deepEqual(tkScanCapReached(4, 0, 5), { reached: false, reason: '' });
  assert.deepEqual(tkScanCapReached(5, 0, 5), { reached: true, reason: 'post-cap' });
  // settings.maxPosts smaller cap is effective
  const s = tkSettings({ maxPosts: 2 });
  assert.deepEqual(tkScanCapReached(1, 0, s.maxPosts), { reached: false, reason: '' });
  assert.deepEqual(tkScanCapReached(2, 0, s.maxPosts), { reached: true, reason: 'post-cap' });
  // larger than hard cap still uses hard cap
  assert.deepEqual(tkScanCapReached(TK_SCAN_MAX_POSTS - 1, 0, TK_SCAN_MAX_POSTS + 500), { reached: false, reason: '' });
  assert.deepEqual(tkScanCapReached(TK_SCAN_MAX_POSTS, 0, TK_SCAN_MAX_POSTS + 500), { reached: true, reason: 'post-cap' });
  assert.deepEqual(tkScanCapReached(0, 0, -1), { reached: false, reason: '' });
});

// ---- download jobs / zip name ----
function jobsFixture() {
  return [
    tkNormalizeItemStruct(videoItem()),
    tkNormalizeItemStruct(carouselItem()),
    tkNormalizeItemStruct(noCleanItem('7000000000000000003'))
  ];
}

test('tkBuildDownloadJobs: flat default puts items under Videos/Pics with post id + index names', () => {
  const { jobs, total } = tkBuildDownloadJobs(jobsFixture());
  assert.equal(total, 5);
  assert.equal(jobs.length, 5);
  assert.deepEqual(jobs.map((j) => j.key), ['7000000000000000001:0', '7000000000000000002:0', '7000000000000000002:1', '7000000000000000002:2', '7000000000000000003:0']);
  assert.deepEqual(jobs.map((j) => j.kind), ['video', 'image', 'image', 'image', 'video']);
  assert.deepEqual(jobs.map((j) => j.name), [
    'post_7000000000000000001_01.mp4',
    'post_7000000000000000002_01.jpg',
    'post_7000000000000000002_02.jpg',
    'post_7000000000000000002_03.jpg',
    'post_7000000000000000003_01.mp4'
  ]);
  assert.deepEqual(jobs.map((j) => j.dir), ['Videos', 'Pics', 'Pics', 'Pics', 'Videos']);
  assert.deepEqual(jobs.map((j) => j.entry), [
    'Videos/post_7000000000000000001_01.mp4',
    'Pics/post_7000000000000000002_01.jpg',
    'Pics/post_7000000000000000002_02.jpg',
    'Pics/post_7000000000000000002_03.jpg',
    'Videos/post_7000000000000000003_01.mp4'
  ]);
  assert.equal(jobs.every((j) => j.entry === j.dir + '/' + j.name), true);
  assert.equal(jobs.some((j) => /^post_/.test(j.dir)), false);
  for (let i = 0; i < 4; i++) {
    assert.equal(jobs[i].error, undefined);
    assert.ok(jobs[i].candidates.length > 0);
  }
  assert.deepEqual(jobs[4].candidates, []);
  assert.equal(jobs[4].error, 'no clean source');
  const zero = tkBuildDownloadJobs(jobsFixture(), { groupByPost: 0 });
  const off = tkBuildDownloadJobs(jobsFixture(), { groupByPost: false });
  assert.deepEqual(zero.jobs.map((j) => j.entry), jobs.map((j) => j.entry));
  assert.deepEqual(off.jobs.map((j) => j.entry), jobs.map((j) => j.entry));
});

test('tkBuildDownloadJobs: grouped mode creates post folders with Videos/Pics inside', () => {
  const { jobs, total } = tkBuildDownloadJobs(jobsFixture(), { groupByPost: 1 });
  assert.equal(total, 5);
  assert.deepEqual(jobs.map((j) => j.key), ['7000000000000000001:0', '7000000000000000002:0', '7000000000000000002:1', '7000000000000000002:2', '7000000000000000003:0']);
  assert.deepEqual(jobs.map((j) => j.name), ['01.mp4', '01.jpg', '02.jpg', '03.jpg', '01.mp4']);
  assert.deepEqual(jobs.map((j) => j.dir), [
    'post_7000000000000000001/Videos',
    'post_7000000000000000002/Pics',
    'post_7000000000000000002/Pics',
    'post_7000000000000000002/Pics',
    'post_7000000000000000003/Videos'
  ]);
  assert.deepEqual(jobs.map((j) => j.entry), [
    'post_7000000000000000001/Videos/01.mp4',
    'post_7000000000000000002/Pics/01.jpg',
    'post_7000000000000000002/Pics/02.jpg',
    'post_7000000000000000002/Pics/03.jpg',
    'post_7000000000000000003/Videos/01.mp4'
  ]);
  for (let i = 0; i < 4; i++) {
    assert.equal(jobs[i].error, undefined);
    assert.ok(jobs[i].candidates.length > 0);
  }
  assert.deepEqual(jobs[4].candidates, []);
  assert.equal(jobs[4].error, 'no clean source');
  const on = tkBuildDownloadJobs(jobsFixture(), { groupByPost: true });
  assert.deepEqual(on.jobs.map((j) => j.entry), jobs.map((j) => j.entry));
});

test('tkBuildDownloadJobs: keys intersection and postId scope work in both modes', () => {
  const posts = jobsFixture();
  const picked = tkBuildDownloadJobs(posts, { keys: ['7000000000000000002:2', '7000000000000000002:0'] });
  assert.equal(picked.total, 2);
  assert.deepEqual(picked.jobs.map((j) => j.key), ['7000000000000000002:0', '7000000000000000002:2']);
  assert.deepEqual(picked.jobs.map((j) => j.name), ['post_7000000000000000002_01.jpg', 'post_7000000000000000002_03.jpg']);
  assert.deepEqual(picked.jobs.map((j) => j.entry), ['Pics/post_7000000000000000002_01.jpg', 'Pics/post_7000000000000000002_03.jpg']);

  const pickedGrouped = tkBuildDownloadJobs(posts, { keys: ['7000000000000000002:2', '7000000000000000002:0'], groupByPost: 1 });
  assert.equal(pickedGrouped.total, 2);
  assert.deepEqual(pickedGrouped.jobs.map((j) => j.key), ['7000000000000000002:0', '7000000000000000002:2']);
  assert.deepEqual(pickedGrouped.jobs.map((j) => j.entry), ['post_7000000000000000002/Pics/01.jpg', 'post_7000000000000000002/Pics/03.jpg']);

  const scoped = tkBuildDownloadJobs(posts, { postId: '7000000000000000002' });
  assert.equal(scoped.total, 3);
  assert.deepEqual(scoped.jobs.map((j) => j.key), ['7000000000000000002:0', '7000000000000000002:1', '7000000000000000002:2']);
  assert.deepEqual(scoped.jobs.map((j) => j.entry), [
    'Pics/post_7000000000000000002_01.jpg',
    'Pics/post_7000000000000000002_02.jpg',
    'Pics/post_7000000000000000002_03.jpg'
  ]);

  const none = tkBuildDownloadJobs(posts, { keys: [] });
  assert.deepEqual(none, { jobs: [], total: 0 });
});

test('tkBuildDownloadJobs: dedups keys, sanitizes segments without traversal, keeps no-candidate job', () => {
  const item = { key: 'a/b:0', postId: 'a/b', index: 0, kind: 'image', candidates: [], playable: null, hasCleanSource: false };
  const posts = [
    { id: 'a/b', handle: 'u', createTime: 0, items: [item, item] },
    { id: 'a/b', handle: 'u', createTime: 0, items: [item] }
  ];
  const flat = tkBuildDownloadJobs(posts);
  assert.equal(flat.total, 1);
  assert.equal(flat.jobs[0].dir, 'Pics');
  assert.equal(flat.jobs[0].name, 'post_a_b_01.jpg');
  assert.equal(flat.jobs[0].entry, 'Pics/post_a_b_01.jpg');
  assert.equal(flat.jobs[0].error, 'no clean source');
  assert.deepEqual(flat.jobs[0].candidates, []);

  const grouped = tkBuildDownloadJobs(posts, { groupByPost: 1 });
  assert.equal(grouped.total, 1);
  assert.equal(grouped.jobs[0].dir, 'post_a_b/Pics');
  assert.equal(grouped.jobs[0].name, '01.jpg');
  assert.equal(grouped.jobs[0].entry, 'post_a_b/Pics/01.jpg');
  assert.equal(grouped.jobs[0].error, 'no clean source');
  assert.deepEqual(grouped.jobs[0].candidates, []);

  const evil = { key: '../evil:0', postId: '../evil/x', index: 0, kind: 'video', candidates: [] };
  const evilPosts = [{ id: '../evil/x', handle: 'u', createTime: 0, items: [evil] }];
  const evilFlat = tkBuildDownloadJobs(evilPosts);
  const evilGrouped = tkBuildDownloadJobs(evilPosts, { groupByPost: 1 });
  assert.equal(evilFlat.jobs[0].entry, 'Videos/post_evil_x_01.mp4');
  assert.equal(evilGrouped.jobs[0].entry, 'post_evil_x/Videos/01.mp4');
  for (const j of [evilFlat.jobs[0], evilGrouped.jobs[0]]) {
    assert.ok(j.entry.split('/').every((s) => s && s !== '.' && s !== '..'));
    assert.ok(j.entry.indexOf('..') < 0 && j.entry.indexOf('\\') < 0 && j.entry.charAt(0) !== '/');
  }
});

test('tkZipName: clean TikTok zip names from handle/postId, sanitized, no caption or site tag', () => {
  assert.deepEqual(tkZipName({ handle: 'demo_user' }), { zipName: '@demo_user - TikTok.zip' });
  assert.deepEqual(tkZipName({ handle: 'demo_user', postId: '701' }), { zipName: '@demo_user - 701 - TikTok.zip' });
  assert.deepEqual(tkZipName({ handle: 'demo_user', postId: '701', siteTag: 'Tok' }), { zipName: '@demo_user - 701 - TikTok.zip' });
  assert.deepEqual(tkZipName({ postId: '701' }), { zipName: '701 - TikTok.zip' });
  assert.deepEqual(tkZipName({}), { zipName: 'TikTok.zip' });
  assert.deepEqual(tkZipName({ siteTag: 'Tok' }), { zipName: 'TikTok.zip' });
  assert.deepEqual(tkZipName({ handle: '   ', postId: '  ' }), { zipName: 'TikTok.zip' });
  assert.deepEqual(tkZipName({ handle: '@demo_user', id: '88' }), { zipName: '@demo_user - 88 - TikTok.zip' });
  assert.deepEqual(tkZipName({ handle: 'bad|name', postId: 'a/b', siteTag: 'A/B' }), { zipName: '@badname - ab - TikTok.zip' });
  assert.deepEqual(tkZipName({ handle: '[tag]demo', postId: '70 1' }), { zipName: '@demo - 70 1 - TikTok.zip' });
  const withCaption = tkZipName({ handle: 'u', caption: 'secret caption', desc: 'hidden' });
  assert.deepEqual(withCaption, { zipName: '@u - TikTok.zip' });
  assert.equal(withCaption.zipName.includes('secret'), false);
  assert.equal(withCaption.zipName.includes('hidden'), false);
  assert.equal(withCaption.zipName.includes('[Site]'), false);
  assert.equal(withCaption.zipName.includes(' - media'), false);
});
