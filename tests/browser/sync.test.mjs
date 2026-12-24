// NOVA Sync between two browsers, through the real Worker code running locally.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { path } from '../../tools/lib.mjs';
import { launchNova, page, until } from '../lib/nova.mjs';
import { syncServer } from '../lib/sync-server.mjs';
import { sites } from './sites.mjs';

const PASSWORD = 'frase de prueba para dos equipos';
let server, a, b;
const device = async (name) => {
  const browser = await launchNova({ profile: mkdtempSync(join(tmpdir(), `nova-sync-${name}-`)) });
  return { browser, hub: await browser.open(page('hub.html#sync')) };
};
before(async () => {
  server = await syncServer();
  [a, b] = await Promise.all([device('a'), device('b')]);
});
after(async () => {
  await Promise.all([a?.browser.close(), b?.browser.close()]);
  server.close();
});

const fill = (hub, values) => hub.eval(`(async () => {
  const inputs = [...document.querySelectorAll('form input')];
  for (const [i, v] of ${JSON.stringify(values)}.entries()) {
    inputs[i].value = v;
    inputs[i].dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 30));
  }
  document.querySelector('form button.primary').click();
})()`);
// Chromium slows down pages behind another tab: a button can take a second to be there.
const press = (hub, text) => until(() => hub.eval(`(b => { b?.click(); return !!b; })([...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)}))`), { what: `the button ${text}` });
const signedIn = (hub) => until(() => hub.eval(`!!document.querySelector('.fact.good')`), { what: 'a finished sync' });
const local = (hub, key) => hub.eval(`chrome.storage.local.get(${JSON.stringify(key)}).then(r => r[${JSON.stringify(key)}] ?? null)`);

test('device A creates the account; its key is stored encrypted', async () => {
  const start = await a.browser.open(page('newtab.html'));
  await start.eval(`document.querySelector('[aria-label="Abrir NOVA Studio"]').click()`);
  await until(() => start.eval('!!document.querySelector(".studio")'));
  await start.chooseFile(path('branding', 'png', '128.png'), () => press(start, 'Usar una imagen o un vídeo tuyo'));
  await until(() => start.eval('document.querySelector(".wallpaper img")?.naturalWidth === 128'));
  await until(async () => (await local(a.hub, 'nova.state'))?.background.kind === 'image');

  await press(a.hub, 'Crear una cuenta');
  await until(() => a.hub.eval('document.querySelectorAll("form input").length === 5'));
  await fill(a.hub, [server.url, 'dispositivos', PASSWORD, PASSWORD, 'invitacion']);
  await signedIn(a.hub);
  const stored = await local(a.hub, 'sync.session');
  assert.equal(typeof stored, 'string');
  assert.ok(!Buffer.from(stored, 'base64').toString('latin1').includes('accountKey'));
});

test('device B signs in and receives theme and wallpaper', async () => {
  await fill(b.hub, [server.url, 'dispositivos', PASSWORD]);
  await signedIn(b.hub);
  assert.equal((await local(b.hub, 'nova.state')).background.kind, 'image');
  const start = await b.browser.open(page('newtab.html'));
  await until(() => start.eval('document.querySelector(".wallpaper img")?.naturalWidth === 128'), { what: 'the synced wallpaper' });
});

const syncBoth = async (...order) => {
  for (const d of order) {
    const before = (await local(d.hub, 'sync.status'))?.at;
    await press(d.hub, 'Sincronizar ahora');
    const s = await until(async () => {
      const s = await local(d.hub, 'sync.status');
      return s?.at !== before && s;
    }, { what: 'a sync' });
    assert.equal(s.ok, true, s.error);
  }
};
const titles = (hub) => hub.eval(`chrome.bookmarks.getTree().then(t => { const out = []; const walk = n => { if (n.url) out.push(n.title); n.children?.forEach(walk); }; walk(t[0]); return out.sort(); })`);

test('bookmarks travel both ways, deletions included', async () => {
  await a.hub.eval(`(async () => {
    const f = await chrome.bookmarks.create({ parentId: '1', title: 'Carpeta' });
    await chrome.bookmarks.create({ parentId: f.id, title: 'marcador-uno', url: 'https://uno.example/' });
    await chrome.bookmarks.create({ parentId: '1', title: 'marcador-dos', url: 'https://dos.example/' });
  })()`);
  await b.hub.eval(`chrome.bookmarks.create({ parentId: '2', title: 'marcador-tres', url: 'https://tres.example/' })`);
  await syncBoth(a, b, a);
  const all = ['marcador-dos', 'marcador-tres', 'marcador-uno'];
  assert.deepEqual(await titles(a.hub), all);
  assert.deepEqual(await titles(b.hub), all);
  await b.hub.eval(`chrome.bookmarks.search('marcador-dos').then(([x]) => chrome.bookmarks.remove(x.id))`);
  await syncBoth(b, a);
  assert.deepEqual(await titles(a.hub), ['marcador-tres', 'marcador-uno']);
});

test('open tabs and history of A can be seen on B', async () => {
  const web = await sites();
  await a.browser.open(`${web.url}/plain?pestana-de-a`);
  await syncBoth(a);
  await b.hub.eval('location.reload()');
  await until(() => b.hub.eval(`[...document.querySelectorAll('details a.page')].some(l => l.href.endsWith('/plain?pestana-de-a'))`), { what: 'the tab of A on B' });
  await b.hub.eval(`(i => { i.value = 'pestana-de-a'; i.dispatchEvent(new Event('input', { bubbles: true })) })(document.querySelector('input[type=search]'))`);
  await until(() => b.hub.eval(`[...document.querySelectorAll('.card > a.page')].some(l => l.href.endsWith('/plain?pestana-de-a'))`), { what: 'the history of A on B' });
  web.close();
});

test('a change on B reaches A, and nothing readable reached the server', async () => {
  await b.hub.eval(`chrome.storage.local.get('nova.state').then(({ 'nova.state': s }) => { s.theme.accent = '#12ab34'; return chrome.storage.local.set({ 'nova.state': s, 'nova.changedAt': Date.now() }) })`);
  await press(b.hub, 'Sincronizar ahora');
  await until(() => server.db.prepare(`SELECT COUNT(*) n FROM objects WHERE id = 'state'`).get().n === 1);
  await until(async () => {
    await press(a.hub, 'Sincronizar ahora').catch(() => {});
    return (await local(a.hub, 'nova.state')).theme.accent === '#12ab34';
  }, { what: 'the new accent on A', step: 500 });
  const sent = Buffer.concat(server.seen).toString('latin1');
  for (const word of ['marcador', 'uno.example', 'pestana', 'Windows', 'dispositivos', PASSWORD, 'wikipedia', '#12ab34', 'PNG', 'accent']) assert.ok(!sent.includes(word), `${word} was sent`);
});
