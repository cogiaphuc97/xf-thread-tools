import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, EXTRACT_VERSION, SETTINGS_KEY, cacheMetaStale } from '../src/config.mjs';

test('cacheMetaStale: missing meta or mismatched extract version is stale', () => {
  assert.equal(cacheMetaStale(null, 1), true);
  assert.equal(cacheMetaStale({}, 1), true);
  assert.equal(cacheMetaStale({ extractVersion: 0 }, EXTRACT_VERSION), true);
  assert.equal(cacheMetaStale({ extractVersion: EXTRACT_VERSION }, EXTRACT_VERSION), false);
});

test('defaults: settings key and basePath blank (auto), shipped album host default', () => {
  assert.equal(SETTINGS_KEY, 'xfThreadTools:settings');
  assert.equal(DEFAULT_SETTINGS.basePath, '');
  assert.ok(Array.isArray(DEFAULT_SETTINGS.albumHosts));
  assert.equal(DEFAULT_SETTINGS.albumHosts.length, 1);
});
