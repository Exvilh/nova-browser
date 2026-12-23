// Keeps the base of NOVA up to date.
//   node tools/update.mjs --check   compares with what is published; changes nothing
//   node tools/update.mjs --apply   takes the new versions, builds, tests and packages
//
// --apply only ends well if every check passes: hashes, imput's signature on the
// engine, known vulnerabilities, the build and all the tests. Otherwise the project
// goes back to the versions it had, and nothing gets signed.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { download, unzip } from './fetch-engine.mjs';
import { engineSource, lock, path, readJson, version, writeJson } from './lib.mjs';
import { readPak } from './pak.mjs';

export function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** The newest version that Google serves to everyone, not only to a trial group. */
export const stableOf = (releases) => releases.filter((r) => r.fraction === 1).map((r) => r.version).sort(compareVersions).at(-1);

/** Finds the logos of the old engine in the new one by their content. */
export function mapLogos(files, oldEntries, newEntries) {
  return Object.fromEntries(Object.entries(files).map(([file, ids]) => {
    const [before, now] = [oldEntries(file), newEntries(file)];
    const next = {};
    for (const [id, source] of Object.entries(ids)) {
      const old = before.find((e) => e.id === Number(id));
      const matches = old ? now.filter((e) => e.data.equals(old.data)) : [];
      if (!matches.length) throw new Error(`${file}: logo ${id} is not in the new engine. Look for it with tools/find-logos.mjs and update branding/engine-logos.json.`);
      for (const m of matches) next[m.id] = source;
    }
    return [file, next];
  }));
}

async function getJson(url, body) {
  const headers = { 'user-agent': 'nova-update-check' };
  if (process.env.GITHUB_TOKEN && url.startsWith('https://api.github.com/')) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const r = await fetch(url, { headers, ...(body && { method: 'POST', body: JSON.stringify(body) }) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

async function latest(item) {
  const release = await getJson(`https://api.github.com/repos/${item.repository}/releases/latest`);
  const asset = item.asset.replaceAll(item.version, release.tag_name);
  const found = release.assets.find((a) => a.name === asset);
  if (!found?.digest?.startsWith('sha256:')) throw new Error(`${item.repository} ${release.tag_name}: ${asset} is missing or has no hash`);
  return { version: release.tag_name, asset, sha256: found.digest.slice(7) };
}

/** Known vulnerabilities in the libraries NOVA ships, from osv.dev. */
export async function vulnerabilities() {
  const crates = [...readFileSync(path('apps', 'launcher', 'Cargo.lock'), 'utf8').matchAll(/name = "(.+)"\r?\nversion = "(.+)"\r?\nsource/g)].map(([, name, v]) => ({ package: { name, ecosystem: 'crates.io' }, version: v }));
  const npm = Object.entries(readJson(path('package-lock.json')).packages).filter(([k, p]) => k && !p.dev)
    .map(([k, p]) => ({ package: { name: k.split('node_modules/').at(-1), ecosystem: 'npm' }, version: p.version }));
  const queries = [...crates, ...npm];
  const { results } = await getJson('https://api.osv.dev/v1/querybatch', { queries });
  return { checked: queries.length, found: results.flatMap((r, i) => (r.vulns ?? []).map((v) => `${queries[i].package.name} ${queries[i].version}: ${v.id}`)) };
}

export async function check() {
  const l = lock();
  const [chrome, engine, ublock, libraries] = await Promise.all([
    getJson('https://versionhistory.googleapis.com/v1/chrome/platforms/win64/channels/stable/versions/all/releases?filter=endtime=none'),
    latest(l.engine), latest(l.ublock), vulnerabilities(),
  ]);
  return { stable: stableOf(chrome.releases), chromium: l.chromium, engine, ublock, libraries,
    updates: ['engine', 'ublock'].filter((k) => compareVersions({ engine, ublock }[k].version, l[k].version) > 0) };
}

function verifyEngine(dir, signer) {
  const script = '$f = Get-Item -LiteralPath $env:NOVA_FILE; $s = Get-AuthenticodeSignature -LiteralPath $f.FullName; "$($s.Status)|$($s.SignerCertificate.GetNameInfo(0, $false))|$($f.VersionInfo.ProductVersion)"';
  const out = execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', env: { ...process.env, NOVA_FILE: join(dir, 'chrome.exe') } }).trim();
  const [status, name, chromium] = out.split('|');
  if (status !== 'Valid' || name !== signer) throw new Error(`The engine is not signed by ${signer} (${status}, ${name}).`);
  return chromium;
}

async function apply(found) {
  const l = lock();
  const files = ['engine.lock.json', 'branding/engine-logos.json', 'package.json', 'package-lock.json', 'docs/CHANGELOG.md'].map((f) => path(f));
  const saved = files.map((f) => [f, existsSync(f) ? readFileSync(f) : null]);
  const notes = [];
  try {
    if (found.libraries.found.length) throw new Error(`Known vulnerabilities:\n${found.libraries.found.join('\n')}`);
    if (found.updates.includes('engine')) {
      const oldDir = engineSource();
      if (!existsSync(join(oldDir, 'chrome.exe'))) execFileSync(process.execPath, [path('tools', 'fetch-engine.mjs')], { stdio: 'inherit' });
      const next = { ...l.engine, ...found.engine, folder: l.engine.folder.replaceAll(l.engine.version, found.engine.version) };
      unzip(await download(next), path('third_party', 'engine', '.new'));
      const newDir = path('third_party', 'engine', '.new', next.folder);
      const chromium = verifyEngine(newDir, l.engine.signer);
      if (compareVersions(chromium, l.chromium) < 0) throw new Error(`The new engine carries an older Chromium (${chromium}).`);
      const logos = readJson(path('branding', 'engine-logos.json'));
      const entries = (dir) => (file) => readPak(join(dir, file)).entries;
      writeJson(path('branding', 'engine-logos.json'), { engine: next.version, files: mapLogos(logos.files, entries(oldDir), entries(newDir)) });
      notes.push(`- Chromium ${chromium} (${next.name} ${next.version})`);
      l.engine = next;
      l.chromium = chromium;
    }
    if (found.updates.includes('ublock')) {
      l.ublock = { ...l.ublock, ...found.ublock };
      notes.push(`- uBlock Origin ${l.ublock.version}`);
    }
    writeJson(path('engine.lock.json'), l);

    const v = version().replace(/\d+$/, (n) => Number(n) + 1);
    for (const name of ['package.json', 'package-lock.json']) {
      const json = readJson(path(name));
      json.version = v;
      if (json.packages?.['']) json.packages[''].version = v;
      writeJson(path(name), json);
    }
    const changelog = path('docs', 'CHANGELOG.md');
    writeFileSync(changelog, readFileSync(changelog, 'utf8').replace(/^## /m, () => `## ${v}\n\n${notes.join('\n')}\n\n## `));

    for (const script of ['fetch-engine', 'build', 'package']) {
      console.log(`- ${script}`);
      if (spawnSync(process.execPath, [path('tools', `${script}.mjs`)], { cwd: path(), stdio: 'inherit' }).status !== 0) throw new Error(`${script} failed`);
    }
    return v;
  } catch (e) {
    for (const [f, data] of saved) if (data) writeFileSync(f, data);
    throw e;
  }
}

if (import.meta.main) {
  const found = await check();
  const l = lock();
  console.log(`Chromium  ${found.chromium}  (Google's stable version: ${found.stable})`);
  console.log(`Engine    ${l.engine.name} ${l.engine.version}  (published: ${found.engine.version})`);
  console.log(`uBlock    ${l.ublock.version}  (published: ${found.ublock.version})`);
  console.log(`Libraries ${found.libraries.checked} checked, ${found.libraries.found.length} with known vulnerabilities`);
  for (const f of found.libraries.found) console.log(`  ${f}`);
  if (compareVersions(found.stable, found.updates.includes('engine') ? '0' : found.chromium) > 0 && !found.updates.includes('engine')) {
    console.log('Warning: Google already serves a newer Chromium and the engine project has not published it yet.');
  }
  if (!found.updates.length) console.log('Nothing to update.');
  else if (!process.argv.includes('--apply')) console.log(`To update: ${found.updates.join(', ')}. Run with --apply.`);
  else {
    try {
      const v = await apply(found);
      console.log(`NOVA ${v} is ready in dist/release`);
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `version=${v}\n`);
    } catch (e) {
      console.error(`Not updated: ${e.message}`);
      process.exit(1);
    }
  }
}
