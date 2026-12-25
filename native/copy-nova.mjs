// A copy of NOVA for the prototype, in native/out/NOVA: the same engine and extensions,
// without the bar that NOVA draws in the page, since the native one takes its place.
import { cpSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { noEngineBar } from './no-engine-bar.mjs';

const from = join(import.meta.dirname, '../dist/NOVA');
export const to = join(import.meta.dirname, 'out/NOVA');
const copy = Math.floor(Date.now() / 60000) % 65535;
rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true });
for (const version of readdirSync(join(to, 'versions'))) {
  const nova = join(to, 'versions', version, 'extensions/nova');
  if (!process.env.NOVA_ENGINE_BAR) noEngineBar(join(to, 'versions', version, 'engine'));
  // In its place, room for the native one, and the thread to it.
  writeFileSync(join(nova, 'bar.js'), readFileSync(join(import.meta.dirname, 'prototype/room.js')));
  writeFileSync(join(nova, `background-${copy}.js`), `${readFileSync(join(nova, 'background.js'), 'utf8')}\n${readFileSync(join(import.meta.dirname, 'prototype/bridge.js'), 'utf8')}`);
  const manifest = readFileSync(join(nova, 'manifest.json'), 'utf8');
  if (manifest.split("connect-src 'self' ").length !== 2) throw new Error('the manifest changed');
  writeFileSync(join(nova, 'manifest.json'), manifest.replace("connect-src 'self' ", "connect-src 'self' ws://127.0.0.1:47830 ")
    // For another version the engine starts the background anew only if its file has another name.
    .replace(/("version": "\d+\.\d+\.\d+)"/, (_, v) => `${v}.${copy}"`).replace('"background.js"', `"background-${copy}.js"`));
  // The pages of NOVA have the bar built in.
  for (const page of ['newtab', 'hub']) {
    const file = join(nova, `${page}.js`);
    const parts = readFileSync(file, 'utf8').split('.style.cssText="all:initial;position:fixed;inset:0;');
    if (parts.length !== 2) throw new Error(`${page} changed`);
    writeFileSync(file, parts.join('.style.cssText="all:initial;visibility:hidden;position:fixed;inset:0;'));
  }
  // Nor a second place to type an address: that is the bar's.
  const add = (file, css) => writeFileSync(join(nova, file), `${readFileSync(join(nova, file), 'utf8')}\n${css}\n`);
  add('newtab.css', '.widget.search { display: none !important }');
  add('hub.css', '.hub { padding-top: 60px } .hub nav { top: 60px; margin-top: 0; height: calc(100vh - 72px) }');
}
console.log(`copied to ${to}`);
