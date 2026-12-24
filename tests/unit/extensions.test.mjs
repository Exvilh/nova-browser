import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { extensionId, path, readJson } from '../../tools/lib.mjs';
import { readPak, writePak } from '../../tools/pak.mjs';
import { rebrandText } from '../../tools/rebrand.mjs';
import { load } from '../lib/load.mjs';

const model = await load('extensions/nova/src/model.ts');
const settings = await load('extensions/nova/src/settings.ts');
const engine = await load('extensions/nova/src/sync/engine.ts');
const color = await load('extensions/nova-dark/src/color.ts');
const css = await load('extensions/nova-dark/src/css.ts');
const prefs = await load('extensions/nova-dark/src/prefs.ts');

test('a shared theme cannot carry code or broken values', () => {
  const s = model.sanitize({
    theme: { font: 'x"; } body { display:none', accent: 'red;', glass: { blur: 1e9, opacity: 'x' } },
    background: { media: '../../x', kind: 'exe' },
    widgets: [
      { type: 'shortcuts', id: 'a', x: 99, y: -4, w: 500, h: 3, props: { items: [{ title: 'x', url: 'javascript:alert(1)' }, { title: 'y', url: 'file:///c:/' }, { title: 'ok', url: 'https://a.example' }] } },
      { type: '__proto__' }, { type: 'constructor' }, null,
      { type: 'clock', id: 'a' },
    ],
  });
  assert.equal(s.theme.font, 'Segoe UI Variable Display');
  assert.equal(s.theme.accent, model.defaultState().theme.accent);
  assert.equal(s.theme.glass.blur, 60);
  assert.equal(s.background.media, '');
  assert.equal(s.widgets.length, 2);
  assert.deepEqual(s.widgets[0].props.items.map((i) => i.url), ['https://a.example/']);
  assert.ok(s.widgets.every((w) => w.x >= 0 && w.x + w.w <= model.COLS && w.y >= 0 && w.y + w.h <= model.ROWS));
  assert.notEqual(s.widgets[0].id, s.widgets[1].id);
});

test('sanitising is stable', () => {
  const once = model.sanitize(model.defaultState());
  assert.deepEqual(model.sanitize(structuredClone(once)), once);
});

test('only idle, silent, unpinned web tabs are suspended', () => {
  const now = 1e9;
  const tab = (id, over = {}) => ({ id, url: 'https://a.example/', active: false, pinned: false, audible: false, discarded: false, status: 'complete', autoDiscardable: true, lastAccessed: now - 3600_000, ...over });
  const tabs = [tab(1), tab(2, { active: true }), tab(3, { pinned: true }), tab(4, { audible: true }), tab(5, { url: 'chrome://settings' }),
    tab(6, { lastAccessed: now - 600_000 }), tab(7, { url: 'https://mail.b.example/' }), tab(8, { discarded: true })];
  const s = { ...settings.DEFAULTS, suspendExceptions: ['b.example'] };
  assert.deepEqual(settings.tabsToSuspend(tabs, s, now, false), [1]);
  assert.deepEqual(settings.tabsToSuspend(tabs, s, now, true), [1, 6]);
  assert.deepEqual(settings.tabsToSuspend(tabs, { ...s, suspendTabs: false }, now, true), []);
});

test('merging keeps the newer theme and the newer settings', () => {
  const make = (tag, stateAt, settingsAt) => ({ version: 1, state: tag, stateAt, settings: tag, settingsAt, media: {} });
  const m = engine.merge(make('here', 10, 1), make('there', 5, 9));
  assert.deepEqual([m.state, m.settings], ['here', 'there']);
  assert.equal(engine.merge(make('here', 1, 1), null).state, 'here');
});

const luminance = (text) => {
  const [r, g, b] = text.match(/\d+/g).map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => ((x, y) => (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05))(luminance(a), luminance(b));

test('NOVA Dark keeps text readable (WCAG AA) on light page colours', () => {
  const backgrounds = ['#fff', '#f5f5f5', '#fafafa', '#ffe', '#e0e7ff', '#eee', '#fff3cd'];
  const texts = ['#000', '#222', '#333', '#555', '#0a66c2', '#00e', 'crimson', '#060'];
  for (const b of backgrounds) {
    for (const t of texts) {
      const c = contrast(color.convert(color.parse(b), 'bg'), color.convert(color.parse(t), 'fg'));
      assert.ok(c >= 4.5, `${t} on ${b}: ${c.toFixed(2)}`);
    }
  }
});

test('NOVA Dark reads every colour notation it claims to', () => {
  assert.deepEqual(color.parse('#fff'), [255, 255, 255, 1]);
  assert.deepEqual(color.parse('#00000080').slice(0, 3), [0, 0, 0]);
  assert.deepEqual(color.parse('rgba(1, 2, 3, .5)'), [1, 2, 3, 0.5]);
  assert.deepEqual(color.parse('rgb(10% 20% 30% / 50%)').map((v) => Math.round(v * 10) / 10), [25.5, 51, 76.5, 0.5]);
  assert.deepEqual(color.parse('hsl(120 100% 50%)').map(Math.round), [0, 255, 0, 1]);
  for (const no of ['inherit', 'constructor', 'url(#a)', 'rgb(1,2)', 'transparent']) assert.equal(color.parse(no), null);
});

test('NOVA Dark rewrites colours and leaves the rest alone', () => {
  const look = color.DEFAULT_LOOK;
  const out = css.rewrite('url("white.png#fff") no-repeat, linear-gradient(#fff, red)', 'bg', look);
  assert.ok(out.startsWith('url("white.png#fff") no-repeat, linear-gradient(rgb('), out);
  assert.equal(css.rewrite('none', 'bg', look), null);
  assert.match(css.rewrite('var(--a, #fff)', 'bg', look), /^var\(--a--nd-bg, var\(--a,\s+rgb\([\d ]+\)\)\)$/);
  assert.equal(css.rewrite('var(--a)', 'fg', look), 'var(--a--nd-fg, var(--a))');
});

test('a choice for one site beats the general one', () => {
  const p = { ...prefs.DEFAULT_PREFS, sites: { 'a.example': false, 'b.example': true } };
  assert.equal(prefs.isOn(p, 'a.example', true), false);
  assert.equal(prefs.isOn(p, 'b.example', false), true);
  assert.equal(prefs.isOn(p, 'c.example', false), false);
  assert.equal(prefs.siteOf('https://www.a.example/x'), 'a.example');
  assert.equal(prefs.siteOf('chrome://settings'), '');
});

test('packs survive a round trip and credits survive rebranding', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nova-pak-'));
  const pak = { encoding: 1, entries: [{ id: 1, data: Buffer.from('Helium') }, { id: 9, data: Buffer.from('') }, { id: 70, data: Buffer.from('ñandú') }], aliases: Buffer.from([5, 0, 1, 0]) };
  writePak(join(dir, 'a.pak'), pak);
  const back = readPak(join(dir, 'a.pak'));
  assert.deepEqual(back.entries.map((e) => [e.id, e.data.toString()]), [[1, 'Helium'], [9, ''], [70, 'ñandú']]);
  assert.deepEqual(back.aliases, pak.aliases);
  rmSync(dir, { recursive: true });
  assert.equal(rebrandText('Acerca de Helium'), 'Acerca de NOVA');
  assert.equal(rebrandText('Copyright 2026 The Helium Authors'), 'Copyright 2026 The Helium Authors');
});

test('extension ids match their keys', () => {
  for (const { key, id } of Object.values(readJson(path('branding', 'ids.json')).extensions)) assert.equal(extensionId(key), id);
});
