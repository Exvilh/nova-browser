// Renders branding/nova.svg to the PNG and ICO sizes NOVA uses, with the engine itself.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Browser } from '../tests/lib/cdp.mjs';
import { engineSource, path } from './lib.mjs';

const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const svg = readFileSync(path('branding', 'nova.svg'), 'utf8');
const mono = readFileSync(path('branding', 'nova-mono.svg'), 'utf8'); // the engine's grey product mark
const browser = await Browser.launch({
  exe: join(engineSource(), 'chrome.exe'),
  profile: join(tmpdir(), 'nova-icons-profile'),
  args: ['--headless=new', '--no-first-run'],
});
try {
  const page = await browser.open('data:text/html,<title>icons</title>');
  const png = {};
  const jobs = [...SIZES.map((s) => [s, s, svg]), ['mono-16', 16, mono], ['mono-32', 32, mono]];
  for (const [name, size, source] of jobs) {
    const data = await page.eval(`(async () => {
      const img = new Image(${size}, ${size});
      img.src = 'data:image/svg+xml;base64,${Buffer.from(source).toString('base64')}';
      await img.decode();
      const c = new OffscreenCanvas(${size}, ${size});
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, ${size}, ${size});
      const b = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
      return btoa(Array.from(b, (x) => String.fromCharCode(x)).join(''));
    })()`);
    png[name] = Buffer.from(data, 'base64');
  }
  mkdirSync(path('branding', 'png'), { recursive: true });
  for (const s of Object.keys(png)) writeFileSync(path('branding', 'png', `${s}.png`), png[s]);

  const head = Buffer.alloc(6 + 16 * SIZES.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(SIZES.length, 4);
  let offset = head.length;
  SIZES.forEach((s, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(s % 256, e);
    head.writeUInt8(s % 256, e + 1);
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(png[s].length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += png[s].length;
  });
  writeFileSync(path('branding', 'nova.ico'), Buffer.concat([head, ...SIZES.map((s) => png[s])]));
  console.log('icons written');
} finally {
  await browser.close();
}
