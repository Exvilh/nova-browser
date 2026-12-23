import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const path = (...parts) => join(ROOT, ...parts);
export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
export const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n');

export async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** Chromium extension id for a base64 SPKI public key. */
export function extensionId(key) {
  const hex = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

export const lock = () => readJson(path('engine.lock.json'));
export const version = () => readJson(path('package.json')).version;
export const engineSource = () => path('third_party', 'engine', lock().engine.folder);
