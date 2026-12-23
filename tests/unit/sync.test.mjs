import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { load } from '../lib/load.mjs';
import { syncServer } from '../lib/sync-server.mjs';

const NAME = 'Ana Prueba';
const PASSWORD = 'una frase larga de prueba';
let server, api, crypt, ana;
before(async () => {
  [server, api, crypt] = await Promise.all([syncServer({ QUOTA_BYTES: String(6_000_000) }), load('extensions/nova/src/sync/client.ts'), load('extensions/nova/src/sync/crypto.ts')]);
  ana = await api.register(server.url, NAME, PASSWORD, 'invitacion');
});
after(() => server.close());
const code = (c) => (e) => e.code === c;
const bytes = (n, fill = 7) => new Uint8Array(n).fill(fill);

test('an account needs the invitation and a long password', async () => {
  await assert.rejects(api.register(server.url, 'otro', PASSWORD, 'mal'), code('AUTH'));
  await assert.rejects(api.register(server.url, 'otro', 'corta', 'invitacion'), code('INVALID'));
  await assert.rejects(api.register(server.url, NAME.toUpperCase(), PASSWORD, 'invitacion'), code('CONFLICT'));
});

test('another device gets the same key with the password alone', async () => {
  const other = await api.login(server.url, ' ana prueba ', PASSWORD);
  assert.equal(other.accountKey, ana.accountKey);
  assert.notEqual(other.token, ana.token);
  await assert.rejects(api.login(server.url, NAME, 'una frase equivocada'), code('AUTH'));
});

test('the server never sees the name, the password or the key', async () => {
  const everything = Buffer.concat(server.seen).toString('latin1') + JSON.stringify(server.db.prepare('SELECT * FROM accounts').all()) + JSON.stringify(server.db.prepare('SELECT * FROM sessions').all());
  for (const secret of [NAME, PASSWORD, ana.accountKey, ana.token]) assert.ok(!everything.includes(secret));
});

test('unknown accounts are indistinguishable', async () => {
  const ask = async (user) => (await fetch(`${server.url}/v1/params`, { method: 'POST', body: JSON.stringify({ user }) })).json();
  const a = await ask('ab'.repeat(32));
  assert.deepEqual(a, await ask('ab'.repeat(32)));
  assert.equal(a.iterations, 600000);
  assert.equal(Buffer.from(a.salt, 'base64').length, 16);
});

test('writes are compare-and-swap', async () => {
  const first = await api.writeObject(ana, 'cas', bytes(10, 1));
  await assert.rejects(api.writeObject(ana, 'cas', bytes(10, 2)), code('CONFLICT'));
  const second = await api.writeObject(ana, 'cas', bytes(10, 3), first);
  await assert.rejects(api.writeObject(ana, 'cas', bytes(10, 4), first), code('CONFLICT'));
  const got = await api.readObject(ana, 'cas');
  assert.equal(got.revision, second);
  assert.deepEqual(got.data, bytes(10, 3));
});

test('of ten simultaneous writers one wins and nothing is left behind', async () => {
  const base = await api.writeObject(ana, 'race', bytes(100));
  const tries = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => api.writeObject(ana, 'race', bytes(100, i), base)));
  assert.equal(tries.filter((t) => t.status === 'fulfilled').length, 1);
  const orphans = server.db.prepare('SELECT COUNT(*) n FROM chunks WHERE revision NOT IN (SELECT revision FROM objects)').get().n;
  assert.equal(orphans, 0);
});

test('large objects span rows; the quota holds; the count stays exact', async () => {
  const big = crypto.getRandomValues(new Uint8Array(65536));
  const data = new Uint8Array(4_500_000).map((_, i) => big[i % 65536]);
  const revision = await api.writeObject(ana, 'big', data);
  assert.equal(server.db.prepare('SELECT COUNT(*) n FROM chunks WHERE revision = ?').get(revision).n, 3);
  assert.deepEqual((await api.readObject(ana, 'big')).data, data);
  await assert.rejects(api.writeObject(ana, 'big2', data), code('QUOTA'));
  const { stored, counted } = server.db.prepare('SELECT (SELECT SUM(size) FROM objects) stored, (SELECT bytes FROM accounts) counted').get();
  assert.equal(stored, counted);
});

test('accounts are isolated and bad tokens refused', async () => {
  const bob = await api.register(server.url, 'bob', PASSWORD, 'invitacion');
  await assert.rejects(api.readObject(bob, 'cas'), code('NOT_FOUND'));
  await assert.rejects(api.readObject({ ...ana, token: 'f'.repeat(64) }, 'cas'), code('AUTH'));
  await api.deleteAccount(bob, PASSWORD);
  await assert.rejects(api.login(server.url, 'bob', PASSWORD), code('AUTH'));
});

test('objects are listed and deleted, and their space comes back', async () => {
  await api.writeObject(ana, 'device-x', bytes(50));
  assert.ok((await api.listObjects(ana)).includes('device-x'));
  await api.deleteObject(ana, 'device-x');
  await api.deleteObject(ana, 'device-x');
  assert.ok(!(await api.listObjects(ana)).includes('device-x'));
  const { stored, counted, orphans } = server.db.prepare(`SELECT (SELECT SUM(size) FROM objects) stored, (SELECT bytes FROM accounts) counted,
    (SELECT COUNT(*) FROM chunks WHERE revision NOT IN (SELECT revision FROM objects)) orphans`).get();
  assert.equal(stored, counted);
  assert.equal(orphans, 0);
});

test('changing the password signs other devices out and keeps the data', async () => {
  const other = await api.login(server.url, NAME, PASSWORD);
  await assert.rejects(api.changePassword(ana, 'no es la actual', 'otra frase bien larga'), code('AUTH'));
  await api.changePassword(ana, PASSWORD, 'otra frase bien larga');
  await assert.rejects(api.listObjects(other), code('AUTH'));
  await api.listObjects(ana);
  assert.equal((await api.login(server.url, NAME, 'otra frase bien larga')).accountKey, ana.accountKey);
});

test('guessing is slowed down', async () => {
  const id = await crypt.userId('victima');
  const guess = () => fetch(`${server.url}/v1/login`, { method: 'POST', body: JSON.stringify({ user: id, login: 'AAAA' }) }).then((r) => r.status);
  const answers = [];
  for (let i = 0; i < 12; i++) answers.push(await guess());
  assert.deepEqual(answers, [...Array(10).fill(403), 429, 429]);
});

test('a sealed object cannot be altered or moved', async () => {
  const key = crypt.random(32);
  const sealed = await crypt.seal(key, bytes(20), 'media/a');
  assert.deepEqual(await crypt.open(key, sealed, 'media/a'), bytes(20));
  await assert.rejects(crypt.open(key, sealed, 'media/b'));
  sealed[20] ^= 1;
  await assert.rejects(crypt.open(key, sealed, 'media/a'));
});

test('a hostile server cannot weaken the key derivation', async () => {
  await assert.rejects(crypt.passwordKeys(PASSWORD, crypt.random(16), 1000));
  assert.throws(() => api.normalizeServer('http://sync.example.com'), code('INVALID'));
  assert.equal(api.normalizeServer('sync.example.com/x'), 'https://sync.example.com');
});
