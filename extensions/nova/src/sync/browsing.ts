// Bookmarks, open tabs and history. Each device writes its own tabs and history,
// so nothing has to be merged and deleting history here also deletes it there.
import * as api from './client';
import { type Session, SyncError } from './client';
import { type Tree, applyTree, mergeTrees, readTree, sameTree } from './bookmarks';
import { open, seal } from './crypto';

type Bytes = Uint8Array<ArrayBuffer>;

export interface Include { bookmarks: boolean; tabs: boolean; history: boolean }
export async function getInclude(): Promise<Include> {
  return { bookmarks: true, tabs: true, history: true, ...((await chrome.storage.local.get('sync.include'))['sync.include'] as Partial<Include>) };
}
export const setInclude = (i: Include) => chrome.storage.local.set({ 'sync.include': i });

async function through(data: Bytes, stream: CompressionStream | DecompressionStream): Promise<Bytes> {
  return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(stream)).arrayBuffer());
}
const pack = async (key: Bytes, value: unknown, id: string) =>
  seal(key, await through(new TextEncoder().encode(JSON.stringify(value)) as Bytes, new CompressionStream('gzip')), id);
const unpack = async (key: Bytes, data: Bytes, id: string) =>
  JSON.parse(new TextDecoder().decode(await through(await open(key, data, id), new DecompressionStream('gzip'))));

async function readOr<T>(s: Session, key: Bytes, id: string, none: T): Promise<{ value: T; revision?: string }> {
  try {
    const r = await api.readObject(s, id);
    return { value: await unpack(key, r.data, id), revision: r.revision };
  } catch (e) {
    if (e instanceof SyncError && e.code === 'NOT_FOUND') return { value: none };
    throw e;
  }
}

interface Saved { account: string; base: Tree; ids: [string, string][] }

async function syncBookmarks(s: Session, key: Bytes) {
  const saved = (await chrome.storage.local.get('sync.bookmarks'))['sync.bookmarks'] as Saved | undefined;
  const account = `${s.server}/${s.name}`;
  const mine = saved?.account === account ? saved : { base: {}, ids: [] };
  const ids = new Map(mine.ids);
  const { value: remote, revision } = await readOr<Tree>(s, key, 'bookmarks', {});
  const local = readTree(await chrome.bookmarks.getTree(), ids, mine.base, remote);
  const merged = mergeTrees(mine.base, local, remote);
  if (!sameTree(merged, remote) || !revision) await api.writeObject(s, 'bookmarks', await pack(key, merged, 'bookmarks'), revision);
  if (!sameTree(merged, local)) await applyTree(chrome.bookmarks, merged, ids);
  const alive = [...ids].filter(([, id]) => merged[id]);
  await chrome.storage.local.set({ 'sync.bookmarks': { account, base: merged, ids: alive } satisfies Saved });
}

export interface Page { t: string; u: string; at: number }
export interface Device { id: string; name: string; at: number; tabs: Page[]; history: Page[] }

const HISTORY_DAYS = 30;
const HISTORY_ITEMS = 3000;
const isWeb = (url?: string) => /^https?:/.test(url ?? '');

export async function thisDevice(): Promise<{ id: string; name: string }> {
  const saved = (await chrome.storage.local.get('sync.device'))['sync.device'] as { id: string; name: string } | undefined;
  if (saved) return saved;
  const { os } = await chrome.runtime.getPlatformInfo();
  const device = { id: crypto.randomUUID(), name: { win: 'Equipo con Windows', android: 'Android', mac: 'Mac', linux: 'Equipo con Linux' }[os as string] ?? 'Este equipo' };
  await chrome.storage.local.set({ 'sync.device': device });
  return device;
}

async function syncDevice(s: Session, key: Bytes, include: Include) {
  const { id, name } = await thisDevice();
  const tabs = include.tabs ? (await chrome.tabs.query({})).filter((t) => isWeb(t.url)).map((t) => ({ t: t.title ?? '', u: t.url!, at: Math.round(t.lastAccessed ?? 0) })) : [];
  const history = include.history
    ? (await chrome.history.search({ text: '', startTime: Date.now() - HISTORY_DAYS * 86400_000, maxResults: HISTORY_ITEMS }))
      .filter((h) => isWeb(h.url)).map((h) => ({ t: h.title ?? '', u: h.url!, at: Math.round(h.lastVisitTime ?? 0) }))
    : [];
  const object = `device-${id}`;
  const content = JSON.stringify([name, tabs.map((t) => t.u), history]);
  const last = (await chrome.storage.session.get('sync.sent'))['sync.sent'];
  if (last === content) return;
  const old = await api.readObject(s, object).catch((e) => {
    if (e instanceof SyncError && e.code === 'NOT_FOUND') return null;
    throw e;
  });
  await api.writeObject(s, object, await pack(key, { id, name, at: Date.now(), tabs, history } satisfies Device, object), old?.revision);
  await chrome.storage.session.set({ 'sync.sent': content });
}

export async function syncBrowsing(s: Session, key: Bytes) {
  const include = await getInclude();
  if (include.bookmarks) await syncBookmarks(s, key);
  await syncDevice(s, key, include);
}

/** The account's other devices, read on demand and never stored here. */
export async function otherDevices(s: Session, key: Bytes): Promise<Device[]> {
  const me = `device-${(await thisDevice()).id}`;
  const list = (await api.listObjects(s)).filter((o) => o.startsWith('device-') && o !== me);
  const all = await Promise.all(list.map((id) => readOr<Device | null>(s, key, id, null)));
  return all.flatMap((d) => d.value ?? []).sort((a, b) => b.at - a.at);
}
export const forgetDevice = (s: Session, id: string) => api.deleteObject(s, `device-${id}`);
