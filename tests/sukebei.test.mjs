import test from 'node:test';
import assert from 'node:assert/strict';
import { codeKey, codeLabel, findCodes, sukebeiSearchUrl, STOP_PREFIXES } from '../src/sukebei.mjs';

test('findCodes: one code alone, uppercased whatever the case', () => {
  assert.deepEqual(findCodes('nice upload of mide-001 here'), [{ kind: 'jav', id: 'MIDE-001' }]);
  assert.deepEqual(findCodes('MIDE-001'), [{ kind: 'jav', id: 'MIDE-001' }]);
});

test('findCodes: post-text boundaries — punctuation, brackets and filenames on both sides', () => {
  const one = [{ kind: 'jav', id: 'ABC-123' }];
  for (const s of ['[ABC-123] uncensored', 'ABC-123.mp4', 'ABC-123_UNCENSORED', 'ABC-123,DEF-456', '(ABC-123)', '【ABC-123】', 'ABC-123-CD1', 'ABC-123: 4GB', 'ABC-123 | 1080p', 'ABC-123.def']) {
    assert.deepEqual(findCodes(s).filter((c) => c.id === 'ABC-123'), one, s);
  }
});

test('findCodes: several codes in first-appearance order, duplicates merged', () => {
  assert.deepEqual(findCodes('get ABC-123 and def-456, ABC-123 again plus FC2-PPV-1234567'),
    [{ kind: 'jav', id: 'ABC-123' }, { kind: 'jav', id: 'DEF-456' }, { kind: 'fc2', id: '1234567' }]);
});

test('findCodes: what is NOT a code', () => {
  assert.deepEqual(findCodes('ABC-123def'), []);            // id runs into a word
  assert.deepEqual(findCodes('9ABC-123'), []);              // a digit may not lead a prefix
  assert.deepEqual(findCodes('https://host.tld/some-title/mide-001-clip'), []); // URL slug after a slash
  assert.deepEqual(findCodes('see https://host.tld/some-title-mide-001-clip and www.host.tld/x-abc-123-y'), []); // a slug inside a link text, hyphens included
  assert.deepEqual(findCodes('1920-1080 2024-10-31 4.2-GB'), []); // digit-first tokens
  assert.deepEqual(findCodes('ABC-1 ABC-1234567'), []);     // id length outside 2-6
  assert.deepEqual(findCodes('FC2-PPV-1234567'), [{ kind: 'fc2', id: '1234567' }]); // never also a jav match
});

test('findCodes: stoplist prefixes are dropped, every other prefix stays', () => {
  for (const p of STOP_PREFIXES) assert.deepEqual(findCodes(p + '-123 ' + p.toLowerCase() + '-456'), [], p);
  assert.deepEqual(findCodes('T28-123 S1-10 N-100'), [{ kind: 'jav', id: 'T28-123' }, { kind: 'jav', id: 'S1-10' }]); // a one-letter prefix (N-100) is not a code
});

test('findCodes: garbage input is empty', () => {
  assert.deepEqual(findCodes(''), []);
  assert.deepEqual(findCodes(null), []);
  assert.deepEqual(findCodes(undefined), []);
});

test('codeLabel / codeKey / sukebeiSearchUrl', () => {
  assert.equal(codeLabel({ kind: 'jav', id: 'ABC-123' }), 'ABC-123');
  assert.equal(codeLabel({ kind: 'fc2', id: '1234567' }), 'FC2-PPV-1234567');
  assert.equal(codeKey({ kind: 'jav', id: 'ABC-123' }), 'jav:ABC-123');
  assert.equal(sukebeiSearchUrl({ kind: 'jav', id: 'ABC-123' }), 'https://sukebei.nyaa.si/?f=0&c=2_2&q=ABC-123');
  assert.equal(sukebeiSearchUrl({ kind: 'fc2', id: '1234567' }), 'https://sukebei.nyaa.si/?f=0&c=2_2&q=FC2-PPV-1234567');
});
