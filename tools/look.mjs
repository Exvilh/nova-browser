// NOVA's shapes. The engine draws the address bar, the tabs and the toolbar buttons
// with a fixed corner of 8 px; here that number becomes 16, which on elements 32 px
// tall is a capsule. A tab is 206 or 248 px wide at most; here it can be 4000, so that
// tabs share the whole window, as in Safari. Only numbers change, never an instruction.
//
// Each place is found by the code around it, and has to be there exactly as many times
// as expected, with the value that is known. An engine that does not match keeps its own corners: a new version
// must never wait for this.
//
// The engine's original files are signed for Widevine, and some video services ask
// for that signature. So what changes can be undone: `engine/look` has what the
// launcher needs to go from one to the other (apps/launcher/src/look.rs).
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const FROM = 8;
const TO = 16;

// Bytes in hexadecimal; `..` is any byte, `[dddd]` the address of a constant to
// change, `[8]` a number inside the instruction and `<gggg>` a call to the function
// that gives access to the interface's measures, which is the same in every place.
// `{old>new}` are bytes of a number that change.
const PLACES = {
  tabs: { constant: 1, code: '83c0{f0>e0} 0f57ff f30f2af8 f30f5e3d........ f30f1005[dddd] f30f5dc7' },
  addressBar: { constant: 4, code: 'b938000000 e8........ 488d0d........ 488908 897808 c7400c00000000 0f2805[dddd] 0f114010 0f57c0' },
  addressBarLine: { constant: 1, code: '488d5c2450 f30f101d[dddd] 4889d9 89fa e8........ 488b03' },
  tabWidth: { times: 2, code: 'b9{f8000000>a00f0000} b8{ce000000>a00f0000} 0f44c1' },
  focusRing: { constant: 4, code: 'b930000000 e8........ 0f57c0 0f114008 66c740180000 488d0d........ 488908 0f2805[dddd] 0f114020' },
  button: { constant: 4, code: 'e8<gggg> 0f2805[dddd] 410f114718 e8<gggg>' },
  buttonSize: { constant: 0, code: '4883ec28 e8<gggg> b8[8] 4883c428 c3' },
  buttonHighlight: { constant: 1, code: 'e8<gggg> 0f297320 0f297310 0f2933 c7433000000000 488d5c2440 f30f1015[dddd] 4889d9' },
};

function compile(code) {
  const bytes = [];
  const calls = [];
  const numbers = [];
  let value = 0;
  for (const [token] of code.replaceAll(' ', '').matchAll(/\[dddd\]|\[8\]|<gggg>|\{[0-9a-f]+>[0-9a-f]+\}|\.\.|[0-9a-f]{2}/g)) {
    if (token[0] === '[') value = bytes.length;
    if (token[0] === '<') calls.push(bytes.length);
    if (token[0] === '{') {
      const [from, to] = token.slice(1, -1).split('>').map((h) => Buffer.from(h, 'hex'));
      numbers.push({ at: bytes.length, to });
      bytes.push(...from);
    } else if (token === '[8]') bytes.push(FROM, 0, 0, 0);
    else if (token.length > 2) bytes.push(-1, -1, -1, -1);
    else bytes.push(token === '..' ? -1 : parseInt(token, 16));
  }
  // The longest run without gaps is what is searched for; the rest is compared.
  let best = [0, 0];
  for (let i = 0, start = 0; i <= bytes.length; i++) {
    if (i < bytes.length && bytes[i] >= 0) continue;
    if (i - start > best[1] - best[0]) best = [start, i];
    start = i + 1;
  }
  return { bytes, calls, numbers, value, start: best[0], run: Buffer.from(bytes.slice(...best)) };
}

function layout(file) {
  const pe = file.readUInt32LE(0x3c);
  if (file.toString('latin1', pe, pe + 4) !== 'PE\0\0' || file.readUInt16LE(pe + 24) !== 0x20b) throw new Error('not a 64-bit Windows library');
  const first = pe + 24 + file.readUInt16LE(pe + 20);
  const sections = Array.from({ length: file.readUInt16LE(pe + 6) }, (_, i) => {
    const at = first + i * 40;
    return { name: file.toString('latin1', at, at + 8).replace(/\0+$/, ''), address: file.readUInt32LE(at + 12), size: file.readUInt32LE(at + 16), offset: file.readUInt32LE(at + 20) };
  });
  return {
    sections,
    checksum: pe + 24 + 64,
    certificate: pe + 24 + 112 + 4 * 8,
    toAddress: (o) => { const s = sections.find((x) => o >= x.offset && o < x.offset + x.size); return s ? o - s.offset + s.address : -1; },
    toOffset: (a) => { const s = sections.find((x) => a >= x.address && a < x.address + x.size); return s ? a - s.address + s.offset : -1; },
  };
}

/** The changes for this library, as `{ at, original, nova }`, or an error that says which place is not there. */
export function findChanges(file) {
  const pe = layout(file);
  const text = pe.sections.find((s) => s.name === '.text');
  const data = pe.sections.find((s) => s.name === '.rdata');
  if (!text || !data) throw new Error('the library has no .text or .rdata');

  // Four 16s in a row, aligned, that the engine already has among its constants.
  const four = Buffer.alloc(16);
  for (let i = 0; i < 4; i++) four.writeFloatLE(TO, i * 4);
  let sixteen = data.offset - 1;
  do sixteen = file.indexOf(four, sixteen + 1); while (sixteen >= 0 && pe.toAddress(sixteen) % 16);
  if (sixteen < 0 || sixteen >= data.offset + data.size) throw new Error('the engine has no constant with the new size');
  const target = pe.toAddress(sixteen);

  const after = (at) => pe.toAddress(at) + 4 + file.readInt32LE(at);
  const found = {};
  for (const [name, place] of Object.entries(PLACES)) {
    const p = compile(place.code);
    found[name] = [];
    for (let hit = file.indexOf(p.run, text.offset); hit >= 0 && hit < text.offset + text.size; hit = file.indexOf(p.run, hit + 1)) {
      const at = hit - p.start;
      if (at < text.offset || !p.bytes.every((b, i) => b < 0 || file[at + i] === b)) continue;
      const value = at + p.value;
      if (place.constant) {
        const from = pe.toOffset(after(value));
        if (from < 0 || !Array.from({ length: place.constant }, (_, i) => file.readFloatLE(from + i * 4)).every((v) => v === FROM)) continue;
      }
      found[name].push({ value, numbers: p.numbers.map((n) => ({ at: at + n.at, to: n.to })), calls: p.calls.map((c) => after(at + c)) });
    }
  }
  // The measures' function: the one that the most particular place calls twice.
  const measures = found.button.map((f) => f.calls).filter(([a, b]) => a === b).map(([a]) => a);
  const changes = [];
  for (const [name, list] of Object.entries(found)) {
    const good = list.filter((f) => f.calls.every((c) => measures.includes(c)));
    const { times = 1, constant } = PLACES[name];
    if (good.length !== times) throw new Error(`${name}: expected ${times === 1 ? 'one place' : `${times} places`}, found ${good.length}`);
    for (const n of good.flatMap((g) => g.numbers)) changes.push({ at: n.at, original: Buffer.from(file.subarray(n.at, n.at + n.to.length)), nova: n.to });
    if (constant === undefined) continue;
    const at = good[0].value;
    const nova = Buffer.alloc(4);
    nova.writeInt32LE(constant ? target - pe.toAddress(at) - 4 : TO);
    changes.push({ at, original: Buffer.from(file.subarray(at, at + 4)), nova });
  }

  // A changed file cannot carry its author's signature.
  const signed = file.readUInt32LE(pe.certificate);
  const length = file.readUInt32LE(pe.certificate + 4);
  for (const [at, size] of [[pe.checksum, 4], [pe.certificate, 8]]) changes.push({ at, original: Buffer.from(file.subarray(at, at + size)), nova: Buffer.alloc(size) });
  if (signed) {
    if (signed + length !== file.length) throw new Error('the signature is not at the end');
    changes.push({ at: signed, original: Buffer.from(file.subarray(signed)), nova: Buffer.alloc(0) });
  }
  return changes;
}

export function apply(file, changes, side) {
  const end = changes.find((c) => c.nova.length !== c.original.length);
  const out = Buffer.concat([end ? file.subarray(0, end.at) : file]);
  for (const c of changes) if (c !== end) c[side].copy(out, c.at);
  return end ? Buffer.concat([out, end[side]]) : out;
}

/** Gives the engine in `dir` its shapes, and leaves next to it the way back to `source`. */
export function dress(dir, source) {
  const look = join(dir, 'look');
  rmSync(look, { recursive: true, force: true });
  for (const side of ['original', 'nova']) mkdirSync(join(look, side), { recursive: true });
  copyFileSync(join(source, 'chrome.exe'), join(look, 'original', 'chrome.exe'));
  copyFileSync(join(dir, 'chrome.exe'), join(look, 'nova', 'chrome.exe'));
  for (const name of ['chrome.exe.sig', 'chrome.dll.sig']) {
    if (existsSync(join(source, name))) copyFileSync(join(source, name), join(look, 'original', name));
    rmSync(join(dir, name), { force: true });
  }
  const original = readFileSync(join(source, 'chrome.dll'));
  let changes = [];
  let error = null;
  try {
    changes = findChanges(original);
    writeFileSync(join(dir, 'chrome.dll'), apply(original, changes, 'nova'));
  } catch (e) {
    error = e.message;
  }
  writeFileSync(join(look, 'chrome.dll.json'), JSON.stringify({
    sha256: createHash('sha256').update(original).digest('hex'),
    size: original.length,
    changes: changes.map((c) => ({ at: c.at, original: c.original.toString('base64'), nova: c.nova.toString('base64') })),
  }));
  return { shapes: changes.length > 0, error };
}
