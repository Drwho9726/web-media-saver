import assert from 'node:assert/strict';
import test from 'node:test';

import { md5 } from '../lib/md5.js';

test('md5 matches RFC 1321 test vectors', () => {
  assert.equal(md5(''), 'd41d8cd98f00b204e9800998ecf8427e');
  assert.equal(md5('a'), '0cc175b9c0f1b6a831c399e269772661');
  assert.equal(md5('abc'), '900150983cd24fb0d6963f7d28e17f72');
  assert.equal(md5('message digest'), 'f96b697d7cb7938d525a2f31aaf161d0');
  assert.equal(
    md5('The quick brown fox jumps over the lazy dog'),
    '9e107d9d372bb6826bd81d3542a419d6',
  );
});

test('md5 handles UTF-8 input', () => {
  assert.equal(md5('你好'), '7eca689f0d3389d9dea66ae112e5cfd7');
});
