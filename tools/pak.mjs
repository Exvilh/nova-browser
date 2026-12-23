// Reads and writes Chromium resource packs (.pak, format 5).
//   u32 version, u8 encoding, 3 bytes padding, u16 resources, u16 aliases
//   (u16 id, u32 offset) * (resources + 1), (u16 id, u16 index) * aliases, data
import { readFileSync, writeFileSync } from 'node:fs';

export function readPak(file) {
  const b = readFileSync(file);
  if (b.readUInt32LE(0) !== 5) throw new Error(`${file}: unsupported pak version`);
  const count = b.readUInt16LE(8);
  const aliasCount = b.readUInt16LE(10);
  const entries = [];
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 6;
    entries.push({ id: b.readUInt16LE(at), data: b.subarray(b.readUInt32LE(at + 2), b.readUInt32LE(at + 8)) });
  }
  const aliasAt = 12 + (count + 1) * 6;
  return { encoding: b[4], entries, aliases: Buffer.from(b.subarray(aliasAt, aliasAt + aliasCount * 4)) };
}

export function writePak(file, { encoding, entries, aliases }) {
  const headSize = 12 + (entries.length + 1) * 6 + aliases.length;
  const head = Buffer.alloc(headSize);
  head.writeUInt32LE(5, 0);
  head[4] = encoding;
  head.writeUInt16LE(entries.length, 8);
  head.writeUInt16LE(aliases.length / 4, 10);
  let offset = headSize;
  entries.forEach((e, i) => {
    head.writeUInt16LE(e.id, 12 + i * 6);
    head.writeUInt32LE(offset, 14 + i * 6);
    offset += e.data.length;
  });
  head.writeUInt16LE(0, 12 + entries.length * 6);
  head.writeUInt32LE(offset, 14 + entries.length * 6);
  aliases.copy(head, headSize - aliases.length);
  writeFileSync(file, Buffer.concat([head, ...entries.map((e) => e.data)]));
}
