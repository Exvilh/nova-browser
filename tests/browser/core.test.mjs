// Start, start page, NOVA Studio, themes, local service and restart, with the real nova.exe.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { path, readJson } from '../../tools/lib.mjs';
import { IDS, hostStatus, launchNova, page, sleep, until, version } from '../lib/nova.mjs';
import { sites } from './sites.mjs';

const profile = mkdtempSync(join(tmpdir(), 'nova-core-'));
let b, tab, web;
before(async () => {
  web = await sites();
  b = await launchNova({ profile });
});
after(async () => {
  if (b.proc.exitCode === null) await b.close();
  web.close();
});

const widget = (id) => tab.eval(`chrome.storage.local.get('nova.state').then(s => s['nova.state']?.widgets.find(w => w.id === ${JSON.stringify(id)}) ?? null)`);
const click = (selector) => until(() => tab.eval(`(e => { e?.click(); return !!e; })(document.querySelector(${JSON.stringify(selector)}))`), { what: selector });
// The interface redraws a moment after each click, so the next button may not be there yet.
const press = (text) => until(() => tab.eval(`(b => { b?.click(); return !!b; })([...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)}))`), { what: `the button ${text}` });
const centre = (selector) => tab.eval(`(r => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 }))(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect())`);

test('the first window opens on the NOVA start page', async () => {
  const pages = await until(async () => {
    const list = (await b.targets()).filter((t) => t.type === 'page');
    return list.length === 1 && list[0].url.startsWith('chrome://newtab') && list;
  }, { what: 'a single start page' });
  tab = await b.attach(pages[0].targetId);
  await until(() => tab.eval('document.querySelectorAll(".widget").length === 3'));
  assert.equal(await tab.eval('location.origin + location.pathname'), page('newtab.html'));
});

test('the original uBlock Origin and NOVA Dark run; the engine copy is off', async () => {
  const list = await tab.eval('chrome.management.getAll().then(l => l.map(e => [e.id, e.enabled, e.version]))');
  const find = (id) => list.find((e) => e[0] === id);
  assert.deepEqual(find(IDS.ublock).slice(1), [true, readJson(path('engine.lock.json')).ublock.version]);
  assert.equal(find(IDS['nova-dark'])[1], true);
  assert.equal(find('blockjmkbacgjkknlgpkjjiijinjdanf')[1], false);
});

test('the launcher reports real versions and privacy defaults', async () => {
  const s = await hostStatus(tab);
  assert.equal(s.nova, version());
  assert.equal(s.info.chromium, (await b.send('Browser.getVersion')).product.split('/')[1]);
  const v = s.settings.values;
  assert.deepEqual([v.httpsOnly, v.dohMode, v.fingerprintNoise, v.layout], [true, 'secure', true, 3]);
});

test('web pages cannot use the local service', async () => {
  const { port } = await hostStatus(tab);
  const evil = await b.open(`${web.url}/plain`);
  const attempt = (o) => evil.eval(`fetch('http://127.0.0.1:${port}/api/status', ${o}).then(r => 'reached ' + r.type + r.status, () => 'refused')`);
  assert.equal(await attempt(`{ method: 'POST' }`), 'refused');
  assert.match(await attempt(`{ method: 'POST', mode: 'no-cors' }`), /refused|opaque/); // sent blind, answered 403
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/status`, { method: 'POST', headers: { origin: web.url } })).status, 403);
  await b.send('Target.closeTarget', { targetId: evil.targetId });
});

test('Studio moves, resizes, undoes and saves', async () => {
  await click('[aria-label="Abrir NOVA Studio"]');
  // On a slow computer the page may not have been laid out yet, and then nothing can be dragged.
  await until(() => tab.eval(`[...document.querySelectorAll('.widget')].every(w => w.offsetWidth > 100 && w.offsetHeight > 20)`), { what: 'every widget to have a size' });
  await sleep(600);
  const cell = await tab.eval('(r => ({ x: r.width / 24, y: r.height / 14 }))(document.querySelector(".board").getBoundingClientRect())');
  const from = await centre('.widget.search');
  await tab.drag(from, { x: from.x + cell.x * 3, y: from.y + cell.y });
  await until(async () => (await widget('search'))?.x === 9, { what: 'the search field to move' }).catch(async (e) => {
    throw new Error(`${e.message}: pressed ${JSON.stringify(from)}, cell ${JSON.stringify(cell)}, saved ${JSON.stringify(await widget('search'))}, now at ${JSON.stringify(await centre('.widget.search'))} ${await tab.eval('document.querySelector(".widget.search").style.cssText + innerWidth + "x" + innerHeight + document.visibilityState')}`);
  });
  assert.equal((await widget('search')).y, 3);

  await sleep(250);
  const grip = await centre('.widget.search .grip');
  const under = await tab.eval(`document.elementFromPoint(${grip.x}, ${grip.y})?.className`);
  await tab.drag(grip, { x: grip.x - cell.x * 2, y: grip.y + cell.y });
  await until(async () => (await widget('search')).w === 10, { what: 'the search field to shrink' }).catch(async (e) => {
    throw new Error(`${e.message}: pressed ${JSON.stringify(grip)} on "${under}", saved ${JSON.stringify(await widget('search'))}, shown ${await tab.eval('document.querySelector(".widget.search").style.cssText')}`);
  });
  assert.equal((await widget('search')).h, 2);

  await tab.key('ArrowDown');
  await until(async () => (await widget('search')).y === 4, { what: 'the keyboard to move it' });
  await tab.key('z', 2);
  await until(async () => (await widget('search')).y === 3, { what: 'undo' });
});

test('Studio adds a note and an own picture as wallpaper', async () => {
  await press('Widgets');
  await press('Nota');
  await until(() => tab.eval('!!document.querySelector(".widget.notes")'));
  await press('Fondo');
  await tab.chooseFile(path('branding', 'png', '256.png'), () => press('Usar una imagen o un vídeo tuyo'));
  await until(() => tab.eval('document.querySelector(".wallpaper img")?.naturalWidth === 256'), { what: 'the wallpaper' });
});

test('choosing a section right after adding a widget is respected', async () => {
  const state = await tab.eval(`(async () => {
    const button = (t) => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === t);
    const frame = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
    button('Widgets').click();
    while (!button('Nota')) await frame();
    const notes = document.querySelectorAll('.widget.notes').length;
    button('Nota').click();
    while (document.querySelectorAll('.widget.notes').length === notes) await frame();
    button('Fondo').click();
    await new Promise(r => setTimeout(r, 500));
    return document.querySelector('[role=tab][aria-selected=true]').textContent;
  })()`);
  assert.equal(state, 'Fondo');
});

test('a theme exports and comes back in full', async () => {
  const downloads = mkdtempSync(join(tmpdir(), 'nova-theme-'));
  await b.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await press('Temas');
  await press('Exportar tema');
  const file = join(downloads, await until(() => readdirSync(downloads).find((f) => !f.endsWith('.crdownload')), { what: 'the theme file' }));
  const theme = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(theme.format, 'nova-theme');
  assert.equal(Object.keys(theme.media).length, 1);
  await press('Grafito');
  await until(() => tab.eval('!document.querySelector(".wallpaper img")'));
  await tab.chooseFile(file, () => press('Importar tema'));
  await until(() => tab.eval('document.querySelector(".wallpaper img")?.naturalWidth === 256'), { what: 'the imported wallpaper' });
  await press('Listo');
});

test('changes are still there in a new tab', async () => {
  const fresh = await b.open(page('newtab.html'));
  await until(() => fresh.eval('document.querySelector(".wallpaper img")?.naturalWidth === 256 && !!document.querySelector(".widget.notes")'));
});

test('a private window shows nothing personal', async () => {
  const { browserContextId } = await b.send('Target.createBrowserContext').catch(() => ({}));
  await tab.eval('chrome.windows.create({ incognito: true }).then(() => 1)');
  const target = await until(async () => {
    for (const t of await b.targets()) {
      if (t.type !== 'page' || !t.url.startsWith('chrome://newtab')) continue;
      const s = await b.attach(t.targetId);
      if (await s.eval('chrome.extension?.inIncognitoContext ?? false').catch(() => false)) return s;
    }
  }, { what: 'the private start page' });
  await until(() => target.eval('document.querySelector("h1")?.textContent === "Ventana privada"'));
  assert.equal(await target.eval('document.querySelectorAll(".notes, .tile, .wallpaper img").length'), 0);
  if (browserContextId) await b.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
});

test('a window setting is applied by a restart that keeps the session', async () => {
  const { port } = await hostStatus(tab);
  const call = (route, body) => tab.eval(`fetch('http://127.0.0.1:${port}/api/${route}', { method: 'POST', body: '${JSON.stringify(body)}' }).then(r => r.json())`);
  assert.equal((await call('settings', { layout: 1 })).pending, 1);
  assert.ok((await tab.eval(`fetch('http://127.0.0.1:${port}/api/settings', { method: 'POST', body: '{"command":"x"}' }).then(r => r.status)`)) === 400);
  await call('restart', {}).catch(() => {}); // the page goes away with the answer
  const engines = () => JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command',
    `ConvertTo-Json @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${profile.split('\\').at(-1)}*' -and $_.CommandLine -notlike '*--type=*' } | ForEach-Object { @{ id = $_.ProcessId; line = $_.CommandLine } })`], { encoding: 'utf8' }) || '[]');
  const [engine] = await until(() => {
    const list = [engines()].flat();
    return list.length === 1 && list[0].line.includes('--restore-last-session') && list;
  }, { what: 'the restarted engine', timeout: 25000, step: 700 });
  assert.equal(readJson(join(profile, 'Default', 'Preferences')).helium.browser.layout, 1);
  assert.equal(b.proc.exitCode, null, 'the launcher stays');
  await sleep(1500);
  const gone = new Promise((r) => b.proc.once('exit', r));
  // Closing the windows ends the engine, and with it the launcher.
  for (let i = 0; i < 4 && b.proc.exitCode === null; i++) {
    try { execFileSync('taskkill', ['/PID', String(engine.id)], { stdio: 'ignore' }); } catch { /* already closing */ }
    await Promise.race([gone, sleep(1500)]);
  }
  assert.equal(b.proc.exitCode, 0);
});
