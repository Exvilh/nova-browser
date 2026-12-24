// Creates the keys NOVA needs, once. Private keys stay in .secrets (never committed).
//   extension keys: fix the ids of the bundled extensions
//   update key:     signs the update feed
import { generateKeyPairSync, createPublicKey } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extensionId, path, writeJson } from './lib.mjs';

mkdirSync(path('.secrets'), { recursive: true });
const ids = { extensions: {}, updateKey: '' };

for (const name of ['nova', 'nova-dark', 'ublock', 'window']) {
  const file = path('.secrets', `extension-${name}.pem`);
  if (!existsSync(file)) {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  }
  const key = createPublicKey(readFileSync(file)).export({ type: 'spki', format: 'der' }).toString('base64');
  ids.extensions[name] = { key, id: extensionId(key) };
}

const update = path('.secrets', 'update-ed25519.pem');
if (!existsSync(update)) {
  writeFileSync(update, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }));
}
// The raw key is the last 32 bytes of the SPKI structure.
ids.updateKey = createPublicKey(readFileSync(update)).export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');

writeJson(path('branding', 'ids.json'), ids);
for (const [n, e] of Object.entries(ids.extensions)) console.log(n, e.id);
