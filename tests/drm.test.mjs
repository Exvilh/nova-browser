// Protected video, with the real nova.exe, Google's Widevine and a public test film.
// It needs the Internet, so it is not one of the tests that decide a release.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { engineSource, path, version } from '../tools/lib.mjs';
import { captureWindow, hostStatus, launchNova, page, pressButton, sleep, until } from './lib/nova.mjs';

const FILM = 'https://storage.googleapis.com/shaka-demo-assets/angel-one-widevine/v-0240p-0400k-libx264.mp4';
const LICENCE = 'https://cwip-shaka-proxy.appspot.com/no_auth';
const PLAYER = `<!doctype html><meta charset="utf-8"><title>protegido</title><video id="v" muted width="640" height="480"></video><script>
window.log = [];
window.play = async () => {
  const type = 'video/mp4; codecs="avc1.4d401f"';
  const access = await navigator.requestMediaKeySystemAccess('com.widevine.alpha', [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: type, robustness: 'SW_SECURE_CRYPTO' }] }]);
  log.push('access');
  const keys = await access.createMediaKeys();
  await v.setMediaKeys(keys);
  v.addEventListener('encrypted', async (e) => {
    if (window.session) return;
    window.session = keys.createSession();
    session.addEventListener('message', async (m) => {
      const r = await fetch('${LICENCE}', { method: 'POST', body: m.message });
      log.push(m.messageType + ' ' + r.status);
      await session.update(await r.arrayBuffer());
    });
    session.addEventListener('keystatuseschange', () => log.push('keys ' + [...session.keyStatuses.values()]));
    await session.generateRequest(e.initDataType, e.initData);
  });
  const source = new MediaSource();
  v.src = URL.createObjectURL(source);
  await new Promise((r) => source.addEventListener('sourceopen', r, { once: true }));
  const buffer = source.addSourceBuffer(type);
  buffer.appendBuffer(await (await fetch('${FILM}', { headers: { range: 'bytes=0-1500000' } })).arrayBuffer());
  await v.play();
};
const t0 = Date.now();
play().catch((e) => log.push('error after ' + (Date.now() - t0) + ' ms, ' + e.name + ': ' + e.message));
</script>`;

const profile = mkdtempSync(join(tmpdir(), 'nova-drm-'));
const engine = path('dist', 'NOVA', 'versions', version(), 'engine');
const out = path('tests', 'output');
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
let web, b;
before(async () => {
  mkdirSync(out, { recursive: true });
  web = http.createServer((q, r) => { r.setHeader('content-type', 'text/html; charset=utf-8'); r.end(PLAYER); });
  await new Promise((ok) => web.listen(0, '127.0.0.1', ok));
  b = await launchNova({ profile, keepProfile: true });
});
after(async () => {
  if (b?.proc.exitCode === null) await b.close();
  web.close();
});

const MOVES = 'v.currentTime > 2 && v.getVideoPlaybackQuality().totalVideoFrames > 20';

/** Plays the film, saying yes to what NOVA asks. Reloads, as a person would, if the page gave up. */
async function plays(name, { asks = false } = {}) {
  const p = await b.open(`http://127.0.0.1:${web.address().port}/`);
  await b.send('Target.activateTarget', { targetId: p.targetId });
  const answers = [];
  const logs = [];
  let done = false;
  const answering = (async () => {
    while (asks && !done && answers.length < 3) answers.push(await pressButton(b, '^(Allow|Permitir)', 8).catch((e) => `no: ${e.message}`.slice(0, 300)));
  })();
  try {
    await until(async () => {
      if (await p.eval(MOVES)) return true;
      const log = await p.eval('log');
      if (!log.some((l) => l.startsWith('error'))) return false;
      logs.push(...log);
      await sleep(4000);
      await p.send('Page.reload');
      await sleep(1500);
      return false;
    }, { what: 'the film to move', timeout: 60000, step: 500 });
    logs.push(...await p.eval('log'));
  } catch (e) {
    throw new Error(`${name}: ${e.message}; page: ${JSON.stringify(logs)} ${JSON.stringify(await p.eval('log').catch(() => 0))}; buttons: ${JSON.stringify(answers)}`);
  } finally {
    done = true;
    console.log(await captureWindow(b, join(out, `film-${name}.png`)).catch((e) => e.message));
    await answering;
  }
  console.log(name, JSON.stringify(logs), JSON.stringify(answers));
  assert.ok(logs.some((l) => l.startsWith('keys') && l.includes('usable')), logs.join());
}

test('NOVA carries its shapes, and not a signature that would be false', () => {
  for (const name of ['chrome.exe.sig', 'chrome.dll.sig']) assert.equal(existsSync(join(engine, name)), false);
  assert.ok(JSON.parse(readFileSync(join(engine, 'look', 'chrome.dll.json'))).changes.length >= 6);
});

test('protected video plays after saying yes to Widevine', { timeout: 200000 }, async () => {
  await plays('first', { asks: true });
  const start = await b.open(page('newtab.html'));
  await b.send('Target.activateTarget', { targetId: start.targetId });
  await sleep(2500);
  console.log(await captureWindow(b, join(out, 'window-first.png')));
});

test('with the original files the engine is the one its author signed, and it plays too', { timeout: 240000 }, async () => {
  const hub = await b.open(page('hub.html'));
  const { port } = await hostStatus(hub);
  await hub.eval(`fetch('http://127.0.0.1:${port}/api/settings', { method: 'POST', body: '{"originalEngine":true}' }).then(r => r.json())`);
  await b.close();
  b = await launchNova({ profile, keepProfile: true });
  for (const name of ['chrome.exe', 'chrome.dll', 'chrome.exe.sig', 'chrome.dll.sig']) assert.equal(hash(join(engine, name)), hash(join(engineSource(), name)), name);
  await sleep(2500);
  console.log(await captureWindow(b, join(out, 'window-original.png')));
  await plays('original');
});

test('and back to its own look, where it still plays', { timeout: 200000 }, async () => {
  const hub = await b.open(page('hub.html'));
  const { port } = await hostStatus(hub);
  await hub.eval(`fetch('http://127.0.0.1:${port}/api/settings', { method: 'POST', body: '{"originalEngine":false,"colorScheme":1}' }).then(r => r.json())`);
  await b.close();
  b = await launchNova({ profile, keepProfile: true });
  assert.equal(existsSync(join(engine, 'chrome.dll.sig')), false);
  assert.equal(hash(join(engine, 'chrome.exe')), hash(join(engine, 'look', 'nova', 'chrome.exe')));
  await sleep(2500);
  console.log(await captureWindow(b, join(out, 'window-light.png')));
  await b.close();
  b = await launchNova({ profile, keepProfile: true });
  await sleep(2500);
  console.log(await captureWindow(b, join(out, 'window-second.png')));
  await plays('nova');
});
