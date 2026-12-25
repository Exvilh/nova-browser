// Protected video: Widevine comes from Google only after the user agrees, and then a
// film that needs a licence plays. Needs internet. The page is the demo of Shaka
// Player, with its own test film and its own test licences.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { launchNova, pressButton, sleep, until } from '../lib/nova.mjs';

const profile = mkdtempSync(join(tmpdir(), 'nova-video-'));
const installed = () => {
  const dir = join(profile, 'WidevineCdm');
  return existsSync(dir) ? readdirSync(dir).filter((n) => /^\d/.test(n)) : [];
};
let b, film;
before(async () => {
  b = await launchNova({ profile });
  film = await b.open('https://shaka-project.github.io/shaka-player-release/demo/', 40000);
  await film.send('Page.bringToFront');
  await until(() => film.eval('document.readyState === "complete" && !!window.shaka && !!document.querySelector("video")'), { what: 'the player', timeout: 30000 });
});
after(() => b.close());

const available = () => film.eval(`navigator.requestMediaKeySystemAccess('com.widevine.alpha', [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4;codecs="avc1.42E01E"' }] }]).then(() => true, () => false)`);

test('nothing is downloaded until the user agrees', async () => {
  assert.equal(await available(), false);
  await sleep(1500);
  assert.deepEqual(installed(), []);
});

test('after agreeing, a protected film plays', async () => {
  await pressButton(b, '^(Allow|Permitir)', 15);
  await until(() => installed().length === 1, { what: 'Widevine', timeout: 30000 });
  await sleep(1000);
  await film.send('Page.reload');
  await until(async () => (await film.eval('document.readyState === "complete" && !!window.shaka && !!document.querySelector("video")')) && available(), { what: 'the site to be able to use it', timeout: 20000, step: 700 });
  await film.eval(`(async () => {
    const v = document.querySelector('video');
    v.muted = true;
    window.player = v.ui?.getControls?.()?.getPlayer?.() ?? new shaka.Player();
    if (player.getMediaElement() !== v) await player.attach(v);
    player.configure({ drm: { servers: { 'com.widevine.alpha': 'https://cwip-shaka-proxy.appspot.com/no_auth' } } });
    await player.load('https://storage.googleapis.com/shaka-demo-assets/angel-one-widevine/dash.mpd');
    await v.play();
  })()`);
  const state = () => film.eval(`(v => ({ time: v.currentTime, frames: v.getVideoPlaybackQuality().totalVideoFrames, keys: !!v.mediaKeys, system: player.keySystem() }))(document.querySelector('video'))`);
  await until(async () => (await state()).time > 1.5, { what: 'the film to advance', timeout: 20000 });
  const s = await state();
  assert.ok(s.frames > 10, `${s.frames} frames`);
  assert.deepEqual([s.keys, s.system], [true, 'com.widevine.alpha']);
});
