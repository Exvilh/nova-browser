// Updates and going back, with the real launcher, a feed on this computer and a
// signing key that only exists during the test.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { copyFileSync, cpSync, createReadStream, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { path, readJson, sha256, version, writeJson } from '../../tools/lib.mjs';
import { hostStatus, launchNova, page, sleep, until } from '../lib/nova.mjs';

const work = mkdtempSync(join(tmpdir(), 'nova-update-'));
const root = join(work, 'NOVA');
const profile = join(work, 'profile');
const v1 = version();
const [good, crashing, broken, next] = [1, 2, 3, 4].map((n) => v1.replace(/\d+$/, (p) => Number(p) + n));
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const served = new Map();
let server, base;

/** A version folder. The engine is hard-linked: it is large and never written to. */
function makeVersion(dir, v) {
  const from = path('dist', 'NOVA', 'versions', v1);
  mkdirSync(dir, { recursive: true });
  cpSync(join(from, 'extensions'), join(dir, 'extensions'), { recursive: true });
  copyFileSync(join(from, 'nova.exe'), join(dir, 'nova.exe'));
  const link = (sub) => {
    mkdirSync(join(dir, sub));
    for (const e of readdirSync(join(from, sub), { withFileTypes: true })) {
      if (e.isDirectory()) link(join(sub, e.name));
      else {
        try { linkSync(join(from, sub, e.name), join(dir, sub, e.name)); }
        catch { copyFileSync(join(from, sub, e.name), join(dir, sub, e.name)); } // another drive
      }
    }
  };
  link('engine');
  writeJson(join(dir, 'nova.json'), {
    ...readJson(join(from, 'nova.json')), version: v, updateFeed: `${base}stable.json`,
    updateKey: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64'),
  });
}

/** Packs a version as a release would, without compressing it. */
async function publish(v, engine) {
  const dir = join(work, v);
  if (!existsSync(dir)) makeVersion(dir, v);
  if (engine) {
    const exe = join(dir, 'engine', 'chrome.exe');
    rmSync(exe); // removes the link, not the original
    engine(exe);
  }
  const zip = join(work, `${v}.zip`);
  execFileSync(`${process.env.SystemRoot}\\System32\\tar.exe`, ['--format', 'zip', '--options', 'zip:compression=store', '-cf', zip, '-C', dir, ...readdirSync(dir)]);
  announce({ version: v, url: `${base}${v}.zip`, sha256: await sha256(zip) });
}
function announce(feed) {
  const text = JSON.stringify(feed);
  served.set('/stable.json', text);
  served.set('/stable.json.sig', sign(null, Buffer.from(text), privateKey).toString('base64'));
  return text;
}

const call = (hub, port, what) => hub.eval(`fetch('http://127.0.0.1:${port}/api/update/${what}', { method: 'POST' }).then(r => r.text())`);
async function start() {
  const browser = await launchNova({ profile, root, keepProfile: true });
  const hub = await browser.open(page('hub.html'));
  const status = await until(() => hostStatus(hub), { what: 'the local service' });
  return { browser, hub, ...status };
}
async function install(n) {
  await call(n.hub, n.port, 'check');
  await call(n.hub, n.port, 'install');
  return until(async () => {
    const { update } = await hostStatus(n.hub);
    return update.state !== 'installing' && update;
  }, { what: 'the installation', timeout: 40000, step: 300 });
}
async function finish(n) {
  const gone = new Promise((r) => n.browser.proc.once('exit', r));
  await n.browser.send('Browser.close').catch(() => {});
  await Promise.race([gone, sleep(12000)]);
  assert.equal(n.browser.proc.exitCode, 0, 'the launcher ends with the browser');
}
const current = () => readJson(join(root, 'current.json'));

before(async () => {
  server = createServer((q, r) => {
    if (served.has(q.url)) return r.end(served.get(q.url));
    const file = join(work, q.url.slice(1));
    if (/^\/[\d.]+\.zip$/.test(q.url) && existsSync(file)) return createReadStream(file).pipe(r);
    r.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
  makeVersion(join(root, 'versions', v1), v1);
  copyFileSync(path('dist', 'NOVA', 'nova.exe'), join(root, 'nova.exe'));
  writeJson(join(root, 'current.json'), { version: v1, previous: null, trial: false });
});
after(() => {
  server?.close();
  try { rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
});

test('altered feeds and packages are refused; a signed update installs and is kept', async () => {
  const n = await start();
  assert.equal(n.nova, v1);
  await publish(good);
  const feed = served.get('/stable.json');

  served.set('/stable.json', feed.replace(good, '9.9.9'));
  assert.match(await call(n.hub, n.port, 'check'), /firma/);
  announce({ ...JSON.parse(feed), sha256: createHash('sha256').update('x').digest('hex') });
  assert.match((await install(n)).error, /hash/);
  assert.ok(!existsSync(join(root, 'versions', good)));
  announce({ ...JSON.parse(feed), version: v1 });
  assert.match(await call(n.hub, n.port, 'check'), /current/, 'the same version is not an update');

  announce(JSON.parse(feed));
  assert.deepEqual(await install(n), { state: 'ready', version: good });
  await finish(n);
  assert.deepEqual([current().version, current().trial], [good, true]);

  const updated = await start();
  assert.equal(updated.nova, good);
  await finish(updated);
  assert.deepEqual([current().version, current().previous, current().trial], [good, v1, false]);
});

test('versions whose engine crashes or does not start are rolled back', async () => {
  const cases = [
    // A program that ends at once with an error, and a file that is no program.
    [crashing, (exe) => copyFileSync(`${process.env.SystemRoot}\\System32\\where.exe`, exe)],
    [broken, (exe) => writeFileSync(exe, 'not a program')],
  ];
  for (const [v, engine] of cases) {
    await publish(v, engine);
    const n = await start();
    assert.equal(n.nova, good);
    assert.deepEqual(await install(n), { state: 'ready', version: v });
    await finish(n);
    assert.equal(current().version, v);

    const back = await start();
    assert.equal(back.nova, good, `${v} was rolled back`);
    assert.equal(current().rolledBackFrom, v);
    // NOVA closes it a moment after the start.
    await until(async () => !(await back.browser.targets()).some((t) => t.type === 'page' && t.url === 'about:blank'), { what: 'the blank tab to go' });
    await finish(back);
  }

  // By itself, NOVA does not try the failed version again, and does install the next one.
  const info = join(root, 'versions', good, 'nova.json');
  writeJson(info, { ...readJson(info), updateDelay: 1 });
  let n = await start();
  await sleep(4000);
  assert.equal(current().version, good);
  await finish(n);
  await publish(next);
  n = await start();
  await until(() => current().version === next, { what: 'the automatic update', timeout: 30000, step: 300 });
  await finish(n);
  assert.ok(readFileSync(path('dist', 'NOVA', 'versions', v1, 'engine', 'chrome.exe')).length > 1e6, 'the build is intact');
});
