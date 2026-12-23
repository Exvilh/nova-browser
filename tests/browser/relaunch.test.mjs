// Chromium can restart itself; the launcher and its local service must follow it.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { hostStatus, launchNova, page, sleep, until } from '../lib/nova.mjs';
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
    }, { what: 'the page alone in the window' }).catch((e) => { throw new Error(`${e.message}: ${pages}`); });
    const asked = () => web.seen.filter((u) => u.startsWith('/plain'));
    await until(() => asked().length, { what: 'the request' });
    await sleep(1000);
    assert.deepEqual(asked(), ['/plain?a%20b'], 'the page is asked for once');
  } finally {
    await b.close();
    web.close();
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
