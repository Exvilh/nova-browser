// Downloads the pinned engine and uBlock Origin and checks them against engine.lock.json.
import { execFileSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { lock, path, sha256 } from './lib.mjs';

export async function download(item) {
  const file = path('third_party', 'downloads', item.asset);
  mkdirSync(path('third_party', 'downloads'), { recursive: true });
  if (!existsSync(file)) {
    const url = `https://github.com/${item.repository}/releases/download/${item.version}/${item.asset}`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    await pipeline(Readable.fromWeb(r.body), createWriteStream(`${file}.part`));
    renameSync(`${file}.part`, file);
  }
  const actual = await sha256(file);
  if (actual !== item.sha256) {
    rmSync(file);
    throw new Error(`${item.asset}: SHA-256 does not match engine.lock.json`);
  }
  return file;
}

/** The archives come from Windows' own tar, which reads zip files. */
export function unzip(file, target) {
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  execFileSync(`${process.env.SystemRoot}\\System32\\tar.exe`, ['-xf', file, '-C', target]);
}

if (import.meta.main) {
  const { engine, ublock } = lock();
  const [engineZip, ublockZip] = await Promise.all([download(engine), download(ublock)]);
  if (!existsSync(path('third_party', 'engine', engine.folder, 'chrome.exe'))) {
    unzip(engineZip, path('third_party', 'engine', '.new'));
    renameSync(path('third_party', 'engine', '.new', engine.folder), path('third_party', 'engine', engine.folder));
  }
  rmSync(path('third_party', 'engine', '.new'), { recursive: true, force: true });
  unzip(ublockZip, path('third_party', 'ublock'));
  console.log(`engine ${engine.version} and uBlock Origin ${ublock.version} verified`);
}
