// Turns dist/NOVA into the files of a release. Nothing is signed, and so no
// installation accepts it, unless every test has just passed on this build.
//   dist/release/nova-<v>-win64.zip    update package
//   dist/release/NOVA-Setup-<v>.exe    installer: the launcher followed by that package
//   dist/release/stable.json(.sig)     update feed, signed with Ed25519
//   dist/release/SHA256SUMS.txt
import { execFileSync, spawnSync } from 'node:child_process';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { createReadStream, createWriteStream, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { path, readJson, sha256, version } from './lib.mjs';

const v = version();
const built = path('dist', 'NOVA', 'versions', v);
const out = path('dist', 'release');
const local = process.argv.includes('--unsigned'); // to try an installer without a release
const info = readJson(join(built, 'nova.json'));
if (info.version !== v) throw new Error('dist/NOVA is from another version. Run: npm run build');

if (spawnSync(process.execPath, ['--test', 'tests/dependencies.test.mjs'], { cwd: path(), stdio: 'inherit' }).status !== 0) throw new Error('NOVA would not start on every computer: nothing was packaged.');
if (!local) {
  for (const args of [['--test', 'tests/unit/*.test.mjs'], ['tests/browser/run.mjs']]) {
    console.log(`- ${args.join(' ')}`);
    if (spawnSync(process.execPath, args, { cwd: path(), stdio: 'inherit' }).status !== 0) throw new Error('A test failed: nothing was packaged.');
  }
  execFileSync('cargo', ['test', '--release', '--quiet'], { cwd: path('apps', 'launcher'), stdio: 'inherit' });
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const f of ['LICENSE', 'NOTICE.md']) copyFileSync(path(f), join(built, f));

const zip = join(out, `nova-${v}-win64.zip`);
console.log('- package');
execFileSync(`${process.env.SystemRoot}\\System32\\tar.exe`, ['-a', '-cf', zip, '-C', built, ...readdirSync(built)]);

console.log('- installer');
const setup = join(out, `NOVA-Setup-${v}.exe`);
copyFileSync(join(built, 'nova.exe'), setup);
await pipeline(createReadStream(zip), createWriteStream(setup, { flags: 'a' }));

if (!local && spawnSync(process.execPath, ['--test', 'tests/installer.test.mjs'], { cwd: path(), stdio: 'inherit' }).status !== 0) throw new Error('The installer failed its test: nothing was signed.');

// NOVA Dark needs nothing from the launcher, so it can be used in other browsers.
const dark = join(out, `nova-dark-${v}.zip`);
execFileSync(`${process.env.SystemRoot}\\System32\\tar.exe`, ['-a', '-cf', dark, '-C', join(built, 'extensions', 'nova-dark'), '.']);

const sums = Object.fromEntries(await Promise.all([zip, setup, dark].map(async (f) => [f, await sha256(f)])));
writeFileSync(join(out, 'SHA256SUMS.txt'), Object.entries(sums).map(([f, h]) => `${h}  ${f.slice(out.length + 1)}\n`).join(''));

const keyFile = path('.secrets', 'update-ed25519.pem');
const channel = process.env.NOVA_RELEASE_URL ?? info.updateFeed.replace(/[^/]*$/, '');
if (local || !existsSync(keyFile) || !channel) {
  console.log(`- no update feed: ${local ? 'tests were not run' : !channel ? 'updateFeed is empty in nova.config.json' : 'the update key is not on this computer'}`);
} else {
  const key = createPrivateKey(readFileSync(keyFile));
  const publicKey = createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
  if (publicKey !== readJson(path('branding', 'ids.json')).updateKey) throw new Error('The update key does not match branding/ids.json.');
  const base = channel.replaceAll('{version}', v).replace(/\/?$/, '/');
  const notes = existsSync(path('docs', 'CHANGELOG.md')) ? readFileSync(path('docs', 'CHANGELOG.md'), 'utf8').split(/^## /m)[1]?.split('\n').slice(1).join('\n').trim() : '';
  const feed = JSON.stringify({ version: v, chromium: info.chromium, ublock: info.ublock, url: `${base}nova-${v}-win64.zip`, sha256: sums[zip], size: statSync(zip).size, notes }, null, 2);
  writeFileSync(join(out, 'stable.json'), feed);
  writeFileSync(join(out, 'stable.json.sig'), sign(null, Buffer.from(feed), key).toString('base64'));
}
for (const f of readdirSync(out)) console.log(`  ${f}  ${(statSync(join(out, f)).size / 1048576).toFixed(1)} MB`);
