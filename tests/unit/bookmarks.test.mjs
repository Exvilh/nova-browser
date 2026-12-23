import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { load } from '../lib/load.mjs';

let m;
before(async () => (m = await load('extensions/nova/src/sync/bookmarks.ts')));

/** The part of chrome.bookmarks that sync uses, with the same rules for indexes. */
class Browser {
  constructor() {
    this.next = 10;
    this.nodes = new Map([['0', { id: '0', title: '', kids: ['1', '2', '3'] }]]);
    for (const [id, title] of [['1', 'Barra'], ['2', 'Otros'], ['3', 'Móvil']]) this.nodes.set(id, { id, title, parentId: '0', kids: [] });
  }
  view(id) {
    const { kids, ...n } = this.nodes.get(id);
    return { ...n, ...(kids && { children: kids.map((k) => this.view(k)) }) };
  }
  async getTree() { return [this.view('0')]; }
  async create({ parentId, index, title, url }) {
    const id = String(this.next++);
    const list = this.nodes.get(parentId).kids;
    this.nodes.set(id, { id, title, url, parentId, ...(url === undefined && { kids: [] }) });
    list.splice(index ?? list.length, 0, id);
    return this.view(id);
  }
  async move(id, { parentId, index }) {
    for (let at = parentId; at !== '0'; at = this.nodes.get(at).parentId) assert.notEqual(at, id, 'a folder cannot move into itself');
    const n = this.nodes.get(id);
    const from = this.nodes.get(n.parentId).kids;
    const old = from.indexOf(id);
    from.splice(old, 1);
    if (n.parentId === parentId && index > old) index--;
    const to = this.nodes.get(parentId).kids;
    assert.ok(index <= to.length, 'index out of bounds');
    to.splice(index, 0, id);
    n.parentId = parentId;
  }
  async update(id, change) { Object.assign(this.nodes.get(id), change); }
  async remove(id) {
    if (!this.nodes.has(id)) throw new Error('missing');
    const list = this.nodes.get(this.nodes.get(id).parentId)?.kids;
    if (list) list.splice(list.indexOf(id), 1);
    this.nodes.delete(id);
  }
  async removeTree(id) {
    if (!this.nodes.has(id)) throw new Error('missing');
    for (const k of [...(this.nodes.get(id).kids ?? [])]) await this.removeTree(k);
    await this.remove(id);
  }
  text(id = '0') {
    const { kids, title, url } = this.nodes.get(id);
    return kids ? `${title}(${kids.map((k) => this.text(k)).join(' ')})` : url && title;
  }
}
class Device extends Browser {
  base = {};
  ids = new Map();
}
let account;
async function sync(d) {
  const local = m.readTree(await d.getTree(), d.ids, d.base, account);
  const merged = m.mergeTrees(d.base, local, account);
  account = merged;
  await m.applyTree(d, merged, d.ids);
  d.base = merged;
  // Reading back must give exactly what was agreed, or devices would never settle.
  assert.ok(m.sameTree(m.readTree(await d.getTree(), d.ids, d.base, account), merged), 'not stable');
}
const add = (d, title, parentId = '1', index) => d.create({ parentId, index, title, url: `https://${title}.example/` });
async function pair() {
  account = {};
  const [a, b] = [new Device(), new Device()];
  for (const t of ['a', 'b', 'c']) await add(a, t);
  const folder = await a.create({ parentId: '1', title: 'F' });
  await add(a, 'd', folder.id);
  await sync(a);
  await sync(b);
  assert.equal(b.text(), a.text());
  const find = (x, title) => [...x.nodes.values()].find((n) => n.title === title).id;
  return { a, b, find };
}

test('a new device receives everything in order', async () => {
  const { b } = await pair();
  assert.equal(b.text(), '(Barra(a b c F(d)) Otros() Móvil())');
});

test('additions, moves, renames and deletions from both sides survive', async () => {
  const { a, b, find } = await pair();
  await add(a, 'e', '1', 1);
  await a.update(find(a, 'c'), { title: 'C' });
  await b.remove(find(b, 'b'));
  await b.move(find(b, 'a'), { parentId: find(b, 'F'), index: 0 });
  await sync(a); await sync(b); await sync(a);
  assert.equal(a.text(), b.text());
  assert.equal(a.text(), '(Barra(e C F(a d)) Otros() Móvil())');
});

test('devices that already had the same bookmarks do not double them', async () => {
  const { a } = await pair();
  const c = new Device();
  for (const t of ['c', 'x', 'a']) await add(c, t);
  await sync(c); await sync(a);
  assert.equal(a.text(), c.text());
  assert.deepEqual(a.text().split(/[^\p{L}]+/u).filter((w) => w.length === 1).sort(), ['F', 'a', 'b', 'c', 'd', 'x']);
});

test('an edit beats a deletion', async () => {
  const { a, b, find } = await pair();
  await a.remove(find(a, 'b'));
  await b.update(find(b, 'b'), { title: 'B2' });
  await sync(a); await sync(b); await sync(a);
  assert.match(a.text(), /B2/);
  assert.equal(a.text(), b.text());
});

test('something added to a folder deleted elsewhere is kept', async () => {
  const { a, b, find } = await pair();
  await a.removeTree(find(a, 'F'));
  await add(b, 'nuevo', find(b, 'F'));
  await sync(a); await sync(b); await sync(a);
  assert.equal(a.text(), b.text());
  assert.match(a.text(), /Otros\(nuevo\)/);
});

test('folders moved into each other do not vanish', async () => {
  const { a, b, find } = await pair();
  await a.create({ parentId: '1', title: 'G' });
  await sync(a); await sync(b);
  await a.move(find(a, 'F'), { parentId: find(a, 'G'), index: 0 });
  await b.move(find(b, 'G'), { parentId: find(b, 'F'), index: 0 });
  await sync(a); await sync(b); await sync(a);
  assert.equal(a.text(), b.text());
  for (const t of ['F', 'G', 'd']) assert.match(a.text(), new RegExp(t));
});

test('random edits on three devices always converge', async () => {
  let seed = 7;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 40; round++) {
    account = {};
    const all = [new Device(), new Device(), new Device()];
    for (let step = 0; step < 25; step++) {
      const d = all[rnd(3)];
      const own = [...d.nodes.values()].filter((n) => Number(n.id) >= 10);
      const folders = ['1', '2', ...own.filter((n) => n.kids).map((n) => n.id)];
      const target = folders[rnd(folders.length)];
      const pick = own[rnd(own.length || 1)];
      const kind = rnd(6);
      if (kind < 2 || !pick) rnd(3) ? await add(d, `n${round}x${step}`, target, rnd(d.nodes.get(target).kids.length + 1)) : await d.create({ parentId: target, title: `c${step}` });
      else if (kind === 2) await d.removeTree(pick.id);
      else if (kind === 3) await d.update(pick.id, { title: `r${step}` });
      else if (kind === 4) {
        let at = target;
        while (at !== '0' && at !== pick.id) at = d.nodes.get(at).parentId;
        if (at === '0') await d.move(pick.id, { parentId: target, index: rnd(d.nodes.get(target).kids.length + (pick.parentId === target ? 0 : 1)) });
      } else await sync(d);
    }
    for (let i = 0; i < 2; i++) for (const d of all) await sync(d);
    assert.equal(all[0].text(), all[1].text());
    assert.equal(all[1].text(), all[2].text());
  }
});
