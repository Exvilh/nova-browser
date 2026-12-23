// Extracts candidate product logos from the engine's packs to a contact sheet, to
// fill branding/engine-logos.json when the engine changes. Usage: node tools/find-logos.mjs <out>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { engineSource } from './lib.mjs';
import { readPak } from './pak.mjs';

const out = process.argv[2];
mkdirSync(out, { recursive: true });
const cards = [];
const decode = (d) => {
  if (d[0] === 0x1f && d[1] === 0x8b) return gunzipSync(d);
  if (d[0] === 0x1e && d[1] === 0x9b) return brotliDecompressSync(d.subarray(8));
  return d;
};
for (const file of ['chrome_100_percent.pak', 'chrome_200_percent.pak', 'resources.pak']) {
  for (const { id, data } of readPak(join(engineSource(), file)).entries) {
    let d;
    try {
      d = decode(data);
    } catch {
      continue;
    }
    const png = d.length > 24 && d.readUInt32BE(0) === 0x89504e47;
    const text = png ? '' : d.subarray(0, 400).toString('latin1');
    const svg = !png && /^\s*(<\?xml|<svg)/.test(text);
    if (!png && !svg) continue;
    const [w, h] = png ? [d.readUInt32BE(16), d.readUInt32BE(20)] : [0, 0];
    if (png && w !== h) continue;
    const type = png ? 'image/png' : 'image/svg+xml';
    cards.push(`<figure><img src="data:${type};base64,${d.toString('base64')}"><figcaption>${file.slice(0, 10)} ${id}<br>${png ? w : 'svg'}</figcaption></figure>`);
  }
}
writeFileSync(join(out, 'logos.html'), `<style>body{background:#9ab;font:10px sans-serif;display:flex;flex-wrap:wrap;gap:4px;margin:6px}figure{margin:0;width:74px;text-align:center}img{width:40px;height:40px;object-fit:contain}</style>${cards.join('')}`);
console.log(cards.length, 'images');
