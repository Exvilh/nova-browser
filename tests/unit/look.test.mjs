import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, findChanges } from '../../tools/look.mjs';

const TEXT = 0x400, DATA = 0x1400; // offsets; addresses are 0xc00 more
const address = (o) => o + 0xc00;

/** A library with every place, made by hand, and a signature at the end. */
function library({ size = 8, repeat = false } = {}) {
  const b = Buffer.alloc(0x2010);
  b.write('MZ');
  b.writeUInt32LE(0x80, 0x3c);
  b.write('PE\0\0', 0x80);
  b.writeUInt16LE(2, 0x86);
  b.writeUInt16LE(240, 0x94);
  b.writeUInt16LE(0x20b, 0x98);
  b.writeUInt32LE(0x1234, 0x98 + 64);
  b.writeUInt32LE(0x2000, 0x98 + 144);
  b.writeUInt32LE(0x10, 0x98 + 148);
  for (const [i, name, offset] of [[0, '.text', TEXT], [1, '.rdata', DATA]]) {
    const at = 0x98 + 240 + i * 40;
    b.write(name, at);
    b.writeUInt32LE(address(offset), at + 12);
    b.writeUInt32LE(i ? 0x0c00 : 0x1000, at + 16);
    b.writeUInt32LE(offset, at + 20);
  }
  for (let i = 0; i < 4; i++) { b.writeFloatLE(size, DATA + i * 4); b.writeFloatLE(16, DATA + 32 + i * 4); }
  let at = TEXT + 16;
  const put = (code) => {
    for (const [t] of code.replaceAll(' ', '').matchAll(/<..>|[0-9a-f]{2}/g)) {
      if (t.length === 2) b[at++] = parseInt(t, 16);
      else { b.writeInt32LE(address(t === '<k8>' ? DATA : TEXT) - address(at) - 4, at); at += 4; }
    }
    at += 8;
  };
  const places = [
    '83c0f0 0f57ff f30f2af8 f30f5e3d00000000 f30f1005<k8> f30f5dc7',
    'b938000000 e8<fn> 488d0d00000000 488908 897808 c7400c00000000 0f2805<k8> 0f114010 0f57c0',
    '488d5c2450 f30f101d<k8> 4889d9 89fa e800000000 488b03',
    'b9f8000000 b8ce000000 0f44c1',
    'b9f8000000 b8ce000000 0f44c1',
    'b930000000 e8<fn> 0f57c0 0f114008 66c740180000 488d0d00000000 488908 0f2805<k8> 0f114020',
    'e8<fn> 0f2805<k8> 410f114718 e8<fn>',
    '4883ec28 e8<fn> b808000000 4883c428 c3',
    'e8<fn> 0f297320 0f297310 0f2933 c7433000000000 488d5c2440 f30f1015<k8> 4889d9',
  ];
  places.forEach(put);
  // The same code with another function is another thing.
  put('4883ec28 e800000000 b808000000 4883c428 c3');
  if (repeat) put(places[0]);
  b.write('SIGNATURE', 0x2000);
  return b;
}

test('corners and widths change, the signature goes, and all of it can be undone', () => {
  const original = library();
  const changes = findChanges(original);
  const drawn = changes.filter((c) => c.at >= TEXT && c.at < DATA);
  assert.equal(drawn.length, 7 + 1 + 4); // corners, what a tab takes from its width, and widths
  const nova = apply(original, changes, 'nova');
  assert.equal(nova.length, 0x2000);
  assert.equal(nova.readUInt32LE(0x98 + 144), 0);
  for (const c of drawn) {
    if (c.nova.length === 1) continue;
    const value = nova.readInt32LE(c.at);
    if (value !== 16 && value !== 4000) assert.equal(address(c.at) + 4 + value, address(DATA + 32));
  }
  assert.ok(apply(nova, changes, 'original').equals(original));
});

test('an engine that does not match is left alone', () => {
  assert.throws(() => findChanges(library({ size: 6 })), /found 0/);
  assert.throws(() => findChanges(library({ repeat: true })), /tabs: expected one place, found 2/);
  assert.throws(() => findChanges(Buffer.from('MZ'.padEnd(200, '\0'))), /not a 64-bit/);
});
