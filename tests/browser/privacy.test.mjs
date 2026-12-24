// uBlock Origin, NOVA Dark and privacy settings, with the real nova.exe.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { IDS, launchNova, page, sleep, until } from '../lib/nova.mjs';
import { sites } from './sites.mjs';

let b, web, hub;
before(async () => {
  web = await sites();
  b = await launchNova({ profile: mkdtempSync(join(tmpdir(), 'nova-privacy-')) });
  hub = await b.open(page('hub.html'));
});
after(async () => {
  await b.close();
  web.close();
});

test('uBlock Origin blocks advertising requests and lets others through', async () => {
  const p = await b.open(`${web.url}/plain`);
  const failed = [];
  const urls = {};
  p.on('Network.requestWillBeSent', (e) => (urls[e.requestId] = e.request.url));
  p.on('Network.loadingFailed', (e) => failed.push([urls[e.requestId], e.errorText]));
  await p.send('Network.enable');
  const ad = 'https://ad.doubleclick.net/ddm/adj/prueba.js';
  // Its lists may still be loading right after the first start.
  await until(async () => {
    await p.eval(`new Promise(r => { const s = document.createElement('script'); s.onload = s.onerror = r; s.src = '${ad}?' + Math.random(); document.head.append(s) })`);
    return failed.some(([u, e]) => u?.startsWith(ad) && e === 'net::ERR_BLOCKED_BY_CLIENT');
  }, { what: 'the ad to be blocked', timeout: 30000, step: 500 }).catch((e) => {
    throw new Error(`${e.message}; seen: ${JSON.stringify(failed.slice(-3))}`);
  });
  assert.equal(await p.eval(`fetch('${web.url}/plain').then(r => r.status)`), 200);
});

const dark = (value) => popup.eval(`chrome.storage.local.set({ dark: ${JSON.stringify({ enabled: true, when: 'always', look: { brightness: 1, contrast: 1, warmth: 0 }, sites: {}, ...value })} })`);
let popup;
const lightness = (id) => `Math.max(...getComputedStyle(document.getElementById('${id}')).backgroundColor.match(/[\\d.]+/g).slice(0, 3))`;

test('NOVA Dark darkens every way of setting colours', async () => {
  popup = await b.open(`chrome-extension://${IDS['nova-dark']}/popup.html`);
  await dark({});
  const p = await b.open(`${web.url}/`);
  const surfaces = ['media', 'remote', 'inline', 'span', 'table', 'input', 'late'];
  await until(async () => {
    for (const id of surfaces) if ((await p.eval(lightness(id))) > 60) throw new Error(`${id} is still light`);
    return true;
  }, { what: 'a dark page', timeout: 6000 });
  assert.ok(!(await p.eval('getComputedStyle(gradient).backgroundImage')).includes('245'));
  const [r, g, blue] = (await p.eval('getComputedStyle(button).backgroundColor')).match(/\d+/g).map(Number);
  assert.ok(blue > r + 60 && blue > g + 40, 'a blue button stays blue');
});

test('NOVA Dark leaves dark pages alone and switches off per site', async () => {
  const own = await b.open(`${web.url}/dark`);
  await sleep(700);
  assert.equal(await own.eval('getComputedStyle(document.body).backgroundColor'), 'rgb(17, 17, 17)');
  assert.equal(await own.eval('getComputedStyle(own).backgroundColor'), 'rgb(34, 34, 51)');
  const p = await b.open(`${web.url}/`);
  await until(async () => (await p.eval(lightness('inline'))) < 60);
  await dark({ sites: { '127.0.0.1': false } });
  await until(async () => (await p.eval(lightness('inline'))) === 255, { what: 'the original colours' });
  assert.equal(await p.eval('document.querySelectorAll("[data-nova-dark]").length'), 0);
});

test('privacy settings reach the browser', async () => {
  const get = (setting) => hub.eval(`chrome.privacy.${setting}.get({}).then(r => r.value)`);
  await b.send('Target.activateTarget', { targetId: hub.targetId });
  await until(async () => (await get('websites.thirdPartyCookiesAllowed')) === false);
  assert.equal(await get('network.webRTCIPHandlingPolicy'), 'default_public_interface_only');
  await hub.eval(`location.hash = 'privacidad'`);
  await until(() => hub.eval('!!document.querySelector(".switch")'));
  await until(() => hub.eval(`(b => { b?.click(); return !!b; })(document.querySelector('.switch'))`), { what: 'the switch' });
  await until(async () => (await get('websites.thirdPartyCookiesAllowed')) === true, { what: 'the switch to apply' });
});

test('permission rules apply and can be removed', async () => {
  const site = 'https://a.example/';
  const get = () => hub.eval(`chrome.contentSettings.notifications.get({ primaryUrl: '${site}' }).then(r => r.setting)`);
  await hub.eval(`location.hash = 'permisos'`);
  await until(() => hub.eval('!!document.querySelector("form input")'));
  await hub.eval(`(i => { i.value = 'a.example'; i.dispatchEvent(new Event('input', { bubbles: true })) })(document.querySelector('form input'))`);
  await sleep(100);
  await hub.eval('document.querySelector("form button.primary").click()');
  await until(async () => (await get()) === 'block');
  // The rule applies before the page lists it.
  await until(() => hub.eval(`(b => { b?.click(); return !!b; })([...document.querySelectorAll('button')].find(b => b.textContent === 'Eliminar'))`), { what: 'the listed rule' });
  await until(async () => (await get()) === 'ask');
});

test('background tabs are suspended on request, and never the active one', async () => {
  const p = await b.open(`${web.url}/plain`);
  await hub.eval(`location.hash = 'rendimiento'`);
  await until(() => hub.eval(`!![...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Suspender las'))`));
  await b.send('Target.activateTarget', { targetId: hub.targetId });
  await sleep(400);
  await hub.eval(`[...document.querySelectorAll('button')].find(b => b.textContent.startsWith('Suspender las')).click()`);
  await until(() => hub.eval(`chrome.tabs.query({ url: '${web.url}/plain' }).then(l => l.some(t => t.discarded))`), { what: 'a suspended tab' });
  assert.equal(await hub.eval('chrome.tabs.query({ active: true }).then(l => l.some(t => t.discarded))'), false);
  void p;
});
