import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXTRACT_VERSION, cacheMetaStale } from '../src/config.mjs';

test('cacheMetaStale: missing meta or mismatched extract version is stale', () => {
  assert.equal(cacheMetaStale(null, 1), true);
  assert.equal(cacheMetaStale({}, 1), true);
  assert.equal(cacheMetaStale({ extractVersion: 0 }, EXTRACT_VERSION), true);
  assert.equal(cacheMetaStale({ extractVersion: EXTRACT_VERSION }, EXTRACT_VERSION), false);
});
