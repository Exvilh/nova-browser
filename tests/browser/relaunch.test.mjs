// Chromium can restart itself; the launcher and its local service must follow it.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { IDS, hostStatus, launchNova, page, sleep, until } from '../lib/nova.mjs';
import { Browser } from '../lib/cdp.mjs';
import { sites } from './sites.mjs';

test('a link that starts NOVA opens once the extensions are in place', async () => {
  const web = await sites();
  const b = await launchNova({ profile: mkdtempSync(join(tmpdir(), 'nova-link-')), args: ['--single-argument', `${web.url}/plain?a b`] });
  let pages;
  try {
    await until(async () => {
      pages = (await b.targets()).filter((t) => t.type === 'page').map((t) => t.url);
      return pages.length === 1 && pages[0] === `${web.url}/plain?a%20b`;
    }, { what: 'the page alone in the window', timeout: 30000 }).catch((e) => { throw new Error(`${e.message}: ${pages}`); });
    const asked = () => web.seen.filter((u) => u.startsWith('/plain'));
    await until(() => asked().length, { what: 'the request' });
    await sleep(1000);
    assert.deepEqual(asked(), ['/plain?a%20b'], 'the page is asked for once');
  } finally {
    await b.close();
    web.close();
  }
});

test('NOVA can start straight into a private window', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'nova-private-'));
  await (await launchNova({ profile, keepProfile: true })).close();
  const b = await launchNova({ profile, args: ['--incognito'] });
  try {
    await until(async () => {
      const [t] = (await b.targets()).filter((t) => t.type === 'page');
      return (await b.attach(t.targetId)).eval('document.querySelector("h1")?.textContent === "Ventana privada"');
    }, { what: 'the private page' });
  } finally {
    await b.close();
  }
});

test('after chrome://restart the launcher still serves the browser', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'nova-relaunch-'));
  const b = await launchNova({ profile, keepProfile: true });
  try {
    const portFile = join(profile, 'DevToolsActivePort');
    const before = readFileSync(portFile, 'utf8');
    rmSync(portFile);
    b.send('Target.createTarget', { url: 'chrome://restart/' }).catch(() => {});
    const now = await until(() => {
      const t = readFileSync(portFile, 'utf8');
      return t.includes('\n') && t !== before && t;
    }, { what: 'the restarted engine', timeout: 20000, step: 200 });
    const [port, address] = now.split('\n');
    const again = await Browser.connect(`ws://127.0.0.1:${port}${address.trim()}`);
    await sleep(500);
    const hub = await until(() => again.open(page('hub.html')), { what: 'the hub' });
    assert.ok(await until(() => hostStatus(hub), { what: 'the local service' }));
    assert.equal(b.proc.exitCode, null);
    const gone = new Promise((r) => b.proc.once('exit', r));
    await again.send('Browser.close').catch(() => {});
    await Promise.race([gone, sleep(12000)]);
    assert.equal(b.proc.exitCode, 0, 'the launcher ends with the browser');
  } finally {
    if (b.proc.exitCode === null) await b.close();
  }
});

test('the window takes the glass theme, and gives it back when asked', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'nova-window-'));
  const start = async () => {
    const b = await launchNova({ profile, keepProfile: true });
    const hub = await b.open(page('hub.html'));
    await until(() => hostStatus(hub), { what: 'the local service' });
    const themed = () => hub.eval(`chrome.management.getAll().then(l => l.some(e => e.type === 'theme' && e.enabled && e.id === '${IDS.window}'))`);
    return { b, hub, themed };
  };
  let s = await start();
  try {
    assert.equal(await until(s.themed, { what: 'the theme' }), true);
    const { port, settings } = await hostStatus(s.hub);
    assert.deepEqual([settings.values.windowGlass, settings.values.minimalAddressBar, settings.values.centeredAddressBar], [true, true, true]);
    // The start page sends the colours of the wallpaper once it is open.
    // Without WebGL there is no wallpaper to take them from, and the window keeps its own.
    const tab = await s.b.open(page('newtab.html'));
    const drawn = await tab.eval(`!!document.createElement('canvas').getContext('webgl')`);
    if (!drawn) console.log('no WebGL here: the colours of the wallpaper were not tested');
    else await until(() => JSON.parse(readFileSync(join(profile, 'nova-window.json'), 'utf8')).dark?.length === 8, { what: 'the colours of the wallpaper' });
    await s.hub.eval(`fetch('http://127.0.0.1:${port}/api/settings', { method: 'POST', body: JSON.stringify({ windowGlass: false }) })`);
    await s.b.close();
    s = await start();
    assert.equal(await s.themed(), false);
  } finally {
    await s.b.close();
  }
});
