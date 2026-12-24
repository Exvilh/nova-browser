import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { path, readJson, version, writeJson } from './lib.mjs';

const ENTRIES = {
  nova: ['newtab.tsx', 'hub.tsx', 'background.ts', 'field.ts', 'bar.ts'],
  'nova-dark': ['content.ts', 'background.ts', 'popup.ts'],
};

const CONTENT = ['content.ts', 'bar.ts'];

export async function buildExtensions(out) {
  const ids = readJson(path('branding', 'ids.json')).extensions;
  for (const [name, entries] of Object.entries(ENTRIES)) {
    const target = join(out, name);
    rmSync(target, { recursive: true, force: true });
    mkdirSync(target, { recursive: true });
    cpSync(path('extensions', name, 'static'), target, { recursive: true });
    if (name === 'nova-dark') cpSync(path('extensions', 'nova', 'static', 'base.css'), join(target, 'base.css'));
    for (const size of [16, 32, 48, 128]) cpSync(path('branding', 'png', `${size}.png`), join(target, 'icons', `${size}.png`));
    const common = { loader: { '.css': 'text' }, bundle: true, minify: true, target: 'chrome150', legalComments: 'none', outdir: target, jsx: 'automatic', jsxImportSource: 'preact' };
    const source = (e) => path('extensions', name, 'src', e);
    await build({ ...common, format: 'esm', entryPoints: entries.filter((e) => !CONTENT.includes(e)).map(source) });
    // Content scripts are not modules.
    await build({ ...common, format: 'iife', entryPoints: entries.filter((e) => CONTENT.includes(e)).map(source) });
    const manifest = readJson(join(target, 'manifest.json'));
    writeJson(join(target, 'manifest.json'), { ...manifest, version: version(), key: ids[name].key });
  }
}

if (import.meta.main) {
  await buildExtensions(path('dist', 'extensions'));
  console.log('extensions built');
}
