// A copy of NOVA for the prototype, in native/out/NOVA: the same engine and extensions,
// without the bar that NOVA draws in the page, since the native one takes its place.
import { cpSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const from = join(import.meta.dirname, '../dist/NOVA');
export const to = join(import.meta.dirname, 'out/NOVA');
rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true });
for (const version of readdirSync(join(to, 'versions'))) {
  const nova = join(to, 'versions', version, 'extensions/nova');
  writeFileSync(join(nova, 'bar.js'), '');
  // The start page has the bar built in.
  const page = readFileSync(join(nova, 'newtab.js'), 'utf8');
  if (page.split('t.style.cssText="all:initial;').length !== 2) throw new Error('the start page changed');
  writeFileSync(join(nova, 'newtab.js'), page.replace('t.style.cssText="all:initial;', 't.style.cssText="all:initial;visibility:hidden;'));
}
console.log(`copied to ${to}`);
