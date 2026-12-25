// The floating bar of glass: what it does, and what pages can learn from it.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { path } from '../../tools/lib.mjs';
import { captureWindow, hostStatus, launchNova, page, sleep, until } from '../lib/nova.mjs';
import { sites } from './sites.mjs';

const profile = mkdtempSync(join(tmpdir(), 'nova-bar-'));
const out = path('tests', 'output');
let b, web, tab;
const picture = async (name) => console.log(await captureWindow(b, join(out, `bar-${name}.png`)).catch((e) => e.message));
const pages = async () => (await b.targets()).filter((t) => t.type === 'page').map((t) => t.url);
const click = async (s, x, y) => {
  await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await sleep(600); // it grows under the mouse
  for (const type of ['mousePressed', 'mouseReleased']) await s.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
};
/** The middle of an element of the bar, whose tree is closed to scripts but not to DevTools. */
async function find(s, className) {
  const { root } = await s.send('DOM.getDocument', { depth: -1, pierce: true });
  const search = (n) => {
    const a = n.attributes ?? [];
    if ((a[a.indexOf('class') + 1] ?? '').split(' ').includes(className) && a.includes('class')) return n;
    for (const c of [...(n.shadowRoots ?? []), ...(n.children ?? [])]) {
      const found = search(c);
      if (found) return found;
    }
  };
  const node = search(root);
  if (!node) return;
  const { model } = await s.send('DOM.getBoxModel', { nodeId: node.nodeId });
  return [(model.border[0] + model.border[2]) / 2, (model.border[1] + model.border[5]) / 2];
}

/** A key as the keyboard sends it, with the character that it writes. */
const press = async (key, windowsVirtualKeyCode, text = key) => {
  await tab.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text, windowsVirtualKeyCode });
  await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode });
};

before(async () => {
  mkdirSync(out, { recursive: true });
  web = await sites();
  // It is a choice, off at first.
  b = await launchNova({ profile, keepProfile: true });
  const hub = await b.open(page('hub.html'));
  const { port } = await until(() => hostStatus(hub), { what: 'the local service' });
  await hub.eval(`fetch('http://127.0.0.1:${port}/api/settings', { method: 'POST', body: '{"floatingBar":true}' }).then(r => r.json())`);
  await b.close();
  b = await launchNova({ profile, keepProfile: true });
});
after(async () => {
  if (b?.proc.exitCode === null) await b.close();
  web?.close();
});

test('it floats over the start page and over sites', async () => {
  await until(async () => (await pages()).some((u) => u.startsWith(page('newtab.html'))), { what: 'the start page' });
  await sleep(2500);
  await picture('start');
  tab = await b.open(`${web.url}/long`);
  await until(() => find(tab, 'on'), { what: 'the bar' });
  await tab.eval('scrollTo(0, 500)');
  await sleep(900);
  await picture('small');
  await tab.eval('scrollTo(0, 420)');
  await sleep(900);
  await picture('site');
});

test('the address goes where it says, and the page does not see the keys', async () => {
  await press('a', 65);
  assert.deepEqual(await tab.eval('keys.splice(0)'), ['a'], 'the page does see the keys pressed in it');
  await click(tab, ...(await find(tab, 'on')));
  await until(() => find(tab, 'typing'), { what: 'the address field' });
  await sleep(1200);
  await tab.send('Input.insertText', { text: `${web.url.replace('http://', '')}/plai` });
  await press('n', 78);
  await sleep(700);
  await picture('typing');
  assert.deepEqual(await tab.eval('keys'), []);
  assert.equal(await tab.eval(`document.querySelector('nova-bar').shadowRoot`), null);
  await press('Enter', 13, '\r');
  await until(() => tab.eval('location.pathname === "/plain"'), { what: 'the page asked for' });
});

test('its button opens a tab with the start page', async () => {
  const count = (await pages()).length;
  await until(() => find(tab, 'side'), { what: 'the bar' });
  await tab.send('DOM.enable');
  const [x, y] = await find(tab, 'tabs');
  const half = (await tab.eval('innerWidth')) / 2;
  assert.ok(Math.abs(x - half) < 30 && y > (await tab.eval('innerHeight')) - 60, 'it is at the bottom, in the middle');
  const width = Math.min(1080, half * 2 - 28);
  await click(tab, half + width / 2 - 61, y); // "+", the first of the last two
  await until(async () => (await pages()).length === count + 1, { what: 'a new tab' });
  await until(async () => (await pages()).filter((u) => u.startsWith(page('newtab.html'))).length >= 2, { what: 'the start page in it' });
});

test('a page that opens the address field by itself gets nothing', async () => {
  const evil = await b.open(`${web.url}/plain`);
  const loaded = await evil.eval(`new Promise((r) => { const f = document.createElement('iframe'); f.onload = () => r('loaded'); f.onerror = () => r('error'); f.src = ${JSON.stringify(page('field.html#xl'))}; document.body.append(f); setTimeout(() => r('nothing'), 3000); })`);
  // Its address changes in every session, so the plain one is refused.
  const frames = (await b.targets()).filter((t) => t.type === 'iframe' && t.url.startsWith(page('field.html')));
  for (const f of frames) {
    const s = await b.attach(f.targetId);
    await until(() => s.eval('document.body === null'), { what: 'the field to empty itself' });
  }
  console.log(loaded, frames.length);
});

test('without it, the engine has its own bar', async () => {
  const hub = await b.open(page('hub.html'));
  const { port } = await hostStatus(hub);
  await hub.eval(`fetch('http://127.0.0.1:${port}/api/settings', { method: 'POST', body: '{"floatingBar":false}' }).then(r => r.json())`);
  await b.close();
  b = await launchNova({ profile, keepProfile: true });
  const plain = await b.open(`${web.url}/long`);
  await sleep(2000);
  assert.equal(await find(plain, 'bar'), undefined);
  await picture('off');
});
