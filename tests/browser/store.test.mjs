// Chrome Web Store through NOVA's local proxy, and real sites. Needs internet.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { captureWindow, launchNova, page, pressButton, sleep, until } from '../lib/nova.mjs';
import { path } from '../../tools/lib.mjs';

const EXTENSION = 'ddkjiahejlhfcafbddmgiahcphecmpfh'; // uBlock Origin Lite
let b, hub;
before(async () => {
  b = await launchNova({
    profile: mkdtempSync(join(tmpdir(), 'nova-store-')),
  });
  hub = await b.open(page('hub.html'));
});
after(() => b.close());

test('real sites load every time', async () => {
  const failures = [];
  for (let round = 0; round < 3; round++) {
    await Promise.all(['https://example.com/', 'https://es.wikipedia.org/wiki/Navegador_web', 'https://github.com/'].map(async (url) => {
      const { targetId } = await b.send('Target.createTarget', { url: 'about:blank' });
      const s = await b.attach(targetId);
      const r = await s.send('Page.navigate', { url });
      if (r.errorText) failures.push(`${url} ${r.errorText}`);
      await b.send('Target.closeTarget', { targetId });
    }));
  }
  assert.deepEqual(failures, []);
});

test('an extension installs from the Chrome Web Store', async () => {
  const { targetId } = await b.send('Target.createTarget', { url: `https://chromewebstore.google.com/detail/${EXTENSION}?hl=es` });
  const store = await b.attach(targetId);
  const button = `[...document.querySelectorAll('button')].find(b => /^(Añadir a|Agregar a|Add to|Obtener|Get)/.test(b.textContent.trim()))`;
  const refuse = `[...document.querySelectorAll('button')].find(b => b.offsetWidth && /^(Rechazar todo|Reject all)$/.test(b.textContent.trim()))`;
  await until(async () => {
    // Google asks about cookies first. Its answer takes a while, so one click is enough.
    if (await store.eval(`location.host === 'consent.google.com' && !!${refuse}`)) {
      await sleep(2500);
      await store.click(refuse);
      await until(() => store.eval(`location.host !== 'consent.google.com'`), { timeout: 12000 });
    }
    return store.eval(`!!(${button})`);
  }, { what: 'the store page', timeout: 30000 }).catch(async (e) => {
    throw new Error(`${e.message}: ${await store.eval(`location.href + ' ' + [...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(Boolean).slice(0, 12).join(' | ')`)}`);
  });
  await sleep(1500);
  assert.match(await store.eval(`${button}.textContent`), /NOVA/);
  // Google may offer its own browser on top of the button, in a frame of its own.
  const covered = `(b => { const r = b.getBoundingClientRect(); return !b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })(${button})`;
  for (let attempt = 1; ; attempt++) {
    if (await store.eval(covered)) {
      await pressButton(b, '^(No usar Chrome|No, gracias|No thanks|Don.t (use|switch).*)$', 8);
      await until(() => store.eval(`!(${covered})`), { what: 'the offer to go away' });
    }
    await store.click(button);
    // The browser itself asks; no page can answer for the user.
    try {
      await pressButton(b, '^(A.adir extensi.n|Add extension)$', 8);
      break;
    } catch (e) {
      if (attempt < 3) continue;
      mkdirSync(path('tests', 'output'), { recursive: true });
      const { data } = await store.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(path('tests', 'output', 'store.png'), Buffer.from(data, 'base64'));
      captureWindow(b, path('tests', 'output', 'store-window.png'));
      throw e;
    }
  }
  const info = await until(() => hub.eval(`chrome.management.get('${EXTENSION}').then(e => ({ enabled: e.enabled, type: e.installType, update: e.updateUrl }), () => null)`), { what: 'the installed extension', timeout: 30000, step: 500 });
  assert.equal(info.type, 'normal');
  assert.equal(info.enabled, true);
});
