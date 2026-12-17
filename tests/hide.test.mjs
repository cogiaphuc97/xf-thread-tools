// Unit tests for reaction-gated hidden-section helpers (src/hide.mjs, 0.45.0).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hiddenReactionPick, mergePostRecord } from '../src/hide.mjs';

test('hiddenReactionPick picks the first required id not original and not tried', () => {
  assert.equal(hiddenReactionPick(['2'], '6', []), '2');
  assert.equal(hiddenReactionPick(['6', '2'], '6', []), '2'); // original skipped
  assert.equal(hiddenReactionPick(['1', '2'], null, ['1']), '2'); // already tried
  assert.equal(hiddenReactionPick(['1', '2'], '2', ['1']), null); // all skipped
  assert.equal(hiddenReactionPick([], null, []), null);
  assert.equal(hiddenReactionPick(['0', '', null], null, []), null);
});

test('mergePostRecord merges content from unlocked states, keeps base scalars and does not mutate inputs', () => {
  const base = {
    postId: '101', seq: 0, author: 'u1', date: 'd', reactionCount: 7, bodyHtml: '<p>base</p>',
    links: ['https://example.net/a'], images: ['https://example.net/i1.png'], videos: [],
    embeds: [], albums: undefined, imgPages: { 'https://example.net/i1.png': '/img/1' }, posters: undefined
  };
  const extra = {
    postId: '101', seq: 0, author: 'u1', date: 'd', reactionCount: 1, bodyHtml: '<p>unlocked</p>',
    links: ['https://example.net/a', 'https://example.net/b'], images: ['https://example.net/i2.png'],
    videos: ['https://example.net/v.mp4'], embeds: ['https://example.net/e'], albums: ['https://example.net/al'],
    imgPages: { 'https://example.net/i2.png': '/img/2' }, posters: { 'https://example.net/v.mp4': 'https://example.net/p.jpg' }
  };
  const merged = mergePostRecord(base, extra);
  assert.equal(merged.reactionCount, 7);
  assert.equal(merged.author, 'u1');
  assert.equal(merged.bodyHtml, '<p>base</p>');
  assert.deepEqual(merged.links, ['https://example.net/a', 'https://example.net/b']);
  assert.deepEqual(merged.images, ['https://example.net/i1.png', 'https://example.net/i2.png']);
  assert.deepEqual(merged.videos, ['https://example.net/v.mp4']);
  assert.deepEqual(merged.embeds, ['https://example.net/e']);
  assert.deepEqual(merged.albums, ['https://example.net/al']);
  assert.deepEqual(merged.imgPages, { 'https://example.net/i1.png': '/img/1', 'https://example.net/i2.png': '/img/2' });
  assert.deepEqual(merged.posters, { 'https://example.net/v.mp4': 'https://example.net/p.jpg' });
  // no shared arrays/maps with the inputs
  assert.ok(merged.images !== base.images);
  assert.ok(merged.imgPages !== base.imgPages);
  assert.deepEqual(base.images, ['https://example.net/i1.png']);
  assert.deepEqual(extra.images, ['https://example.net/i2.png']);
  assert.equal(mergePostRecord(base, null), base);
});
