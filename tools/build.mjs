// Assembles dist/NOVA, a complete installation that can run from its folder.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildExtensions } from './build-extensions.mjs';
import { engineSource, lock, path, readJson, version, writeJson } from './lib.mjs';
import { dress } from './look.mjs';
import { rebrand } from './rebrand.mjs';

const v = version();
const root = path('dist', 'NOVA');
const target = join(root, 'versions', v);
const quick = process.argv.includes('--quick'); // keep the engine from the last build
const step = (name) => console.log(`- ${name}`);

if (!existsSync(join(engineSource(), 'chrome.exe'))) throw new Error('The engine is missing. Run: npm run engine');
if (!quick || !existsSync(join(target, 'engine', 'chrome.exe'))) {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  step('engine');
  cpSync(engineSource(), join(target, 'engine'), { recursive: true });
  const { strings, logos } = rebrand(join(target, 'engine'), v);
  step(`branding: ${strings} strings, ${logos} logos`);
  const { shapes, error } = dress(join(target, 'engine'), engineSource());
  if (shapes) step('shapes');
  else console.log(`${process.env.GITHUB_ACTIONS ? '::warning::' : 'warning: '}the engine keeps its own corners (${error})`);
}

step('extensions');
await buildExtensions(join(target, 'extensions'));
const ublock = join(target, 'extensions', 'ublock');
rmSync(ublock, { recursive: true, force: true });
cpSync(path('third_party', 'ublock', 'uBlock0.chromium'), ublock, { recursive: true });
// uBlock Origin is untouched except for a public key, which keeps its id, and so its
// settings, the same wherever NOVA is installed.
const manifest = readJson(join(ublock, 'manifest.json'));
writeJson(join(ublock, 'manifest.json'), { ...manifest, key: readJson(path('branding', 'ids.json')).extensions.ublock.key });

step('launcher');
// Error messages carry source paths; without this they would name the user who builds.
const cargoHome = process.env.CARGO_HOME ?? join(homedir(), '.cargo');
const flags = [[cargoHome, 'cargo'], [process.env.RUSTUP_HOME ?? join(homedir(), '.rustup'), 'rustup'], [path(), 'nova']].map(([from, to]) => `--remap-path-prefix=${from}=${to}`);
// The Visual C++ library goes inside: a new Windows does not have it, and NOVA would not start.
flags.push('-Ctarget-feature=+crt-static');
execFileSync('cargo', ['build', '--release', '--quiet'], { cwd: path('apps', 'launcher'), stdio: 'inherit', env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f') } });
const launcher = path('apps', 'launcher', 'target', 'release', 'nova.exe');
cpSync(launcher, join(root, 'nova.exe'));
cpSync(launcher, join(target, 'nova.exe'));

const l = lock();
const config = readJson(path('nova.config.json'));
writeJson(join(target, 'nova.json'), {
  version: v,
  chromium: l.chromium,
  engine: `${l.engine.name} ${l.engine.version}`,
  ublock: l.ublock.version,
  built: new Date().toISOString(),
  sources: config.sources,
  updateFeed: config.updateFeed,
  updateKey: config.updateFeed ? readJson(path('branding', 'ids.json')).updateKey : '',
});
writeJson(join(root, 'current.json'), { version: v, previous: null, trial: false });
for (const f of ['LICENSE', 'NOTICE.md']) cpSync(path(f), join(root, f));
console.log(`dist/NOVA ready: NOVA ${v}, Chromium ${l.chromium}`);
