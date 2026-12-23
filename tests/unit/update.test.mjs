import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions, mapLogos, stableOf } from '../../tools/update.mjs';

test('versions compare by number', () => {
  assert.ok(compareVersions('159.0.8154.113', '159.0.8154.99') > 0);
  assert.ok(compareVersions('0.9', '0.10.1') < 0);
  assert.equal(compareVersions('1.78.0', '1.78'), 0);
});

test('a version on trial is not the stable one', () => {
  assert.equal(stableOf([
    { version: '160.0.8195.44', fraction: 0.005 }, { version: '159.0.8154.113', fraction: 1 }, { version: '159.0.8154.99', fraction: 1 },
  ]), '159.0.8154.113');
});

test('logos are followed by content, and a missing one stops the update', () => {
  const entry = (id, text) => ({ id, data: Buffer.from(text) });
  const before = () => [entry(10, 'logo'), entry(11, 'other')];
  const files = { 'a.pak': { 10: 'png/32.png' } };
  // In the new engine, 10 is another picture.
  assert.deepEqual(mapLogos(files, before, () => [entry(10, 'other'), entry(12, 'logo')]), { 'a.pak': { 12: 'png/32.png' } });
  assert.throws(() => mapLogos(files, before, () => [entry(10, 'redesigned')]), /logo 10/);
});
