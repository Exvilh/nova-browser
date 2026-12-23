// What an account holds, each part in its own encrypted object:
//   state      themes, icons, widgets and settings    m-*       wallpapers and own icons
//   bookmarks  the merged bookmark tree               device-*  tabs and history of a device
import { host } from '../host';
import { type NovaState, mediaIds, sanitize } from '../model';
import { type Settings, getSettings } from '../settings';
import { getMedia, listMedia, loadState, putMedia, saveState } from '../store';
import * as api from './client';
import { type Session, SyncError } from './client';
import { syncBrowsing } from './browsing';
import { dataKey, fromBase64, open, random, seal, toBase64 } from './crypto';

let opened: { sealed: string; session: Session } | undefined;

/**
 * The account key and token are kept encrypted for this Windows user. Only the
 * random key that wraps them goes to the host: whatever answers on that local
 * port never sees anything that opens the account.
 * Stored as "<wrapping key sealed by Windows>.<session sealed by that key>".
 */
export async function getSession(): Promise<Session | null> {
  const sealed = (await chrome.storage.local.get('sync.session'))['sync.session'];
  if (typeof sealed !== 'string') return null;
  if (opened?.sealed !== sealed) {
    const [key, body] = sealed.split('.');
    const { data } = await host<{ data: string }>('unprotect', { data: key });
    opened = { sealed, session: decode(await open(fromBase64(data), fromBase64(body), 'session')) };
  }
  return opened.session;
}
export async function setSession(s: Session | null) {
  if (!s) return chrome.storage.local.remove(['sync.session', 'sync.status']).then(() => chrome.storage.session.remove('sync.sent'));
  const raw = random(32);
  const { data } = await host<{ data: string }>('protect', { data: toBase64(raw) });
  const body = await seal(raw, encode(s), 'session');
  await chrome.storage.local.set({ 'sync.session': `${data}.${toBase64(body)}` });
}

export interface SyncStatus { at: number; ok: boolean; error?: string }

interface Payload {
  version: 1;
  state: NovaState;
  stateAt: number;
  settings: Partial<Settings>;
  settingsAt: number;
  media: Record<string, string>; // id -> type
}

const encode = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)) as Uint8Array<ArrayBuffer>;
const decode = (b: Uint8Array) => JSON.parse(new TextDecoder().decode(b));

/** The newer half of each side wins, so a theme change here and a setting change there both survive. */
export function merge(a: Payload, b: Payload | null): Payload {
  if (!b) return a;
  const state = b.stateAt > a.stateAt ? b : a;
  const settings = b.settingsAt > a.settingsAt ? b : a;
  return {
    version: 1,
    state: state.state, stateAt: state.stateAt, media: state.media,
    settings: settings.settings, settingsAt: settings.settingsAt,
  };
}

async function localPayload(): Promise<Payload> {
  const stored = await chrome.storage.local.get(['nova.changedAt', 'settingsAt']);
  const state = await loadState();
  const media: Record<string, string> = {};
  for (const id of mediaIds(state)) {
    const blob = await getMedia(id);
    if (blob) media[id] = blob.type;
  }
  return {
    version: 1, state, media,
    stateAt: (stored['nova.changedAt'] as number) ?? 0,
    settings: await getSettings(), settingsAt: (stored.settingsAt as number) ?? 0,
  };
}

export const keyOf = (s: Session) => dataKey(fromBase64(s.accountKey));

async function syncState(s: Session, key: Uint8Array<ArrayBuffer>) {
  let remote: Payload | null = null;
  let revision: string | undefined;
  try {
    const r = await api.readObject(s, 'state');
    revision = r.revision;
    remote = decode(await open(key, r.data, 'state'));
  } catch (e) {
    if (!(e instanceof SyncError && e.code === 'NOT_FOUND')) throw e;
  }
  const local = await localPayload();
  const merged = merge(local, remote);
  merged.state = sanitize(merged.state);

  // Files first: nobody should see a state whose pictures are not there yet.
  const here = new Set((await listMedia()).map(String));
  if (merged.stateAt === local.stateAt && (!remote || local.stateAt > remote.stateAt)) {
    for (const id of Object.keys(local.media)) {
      if (remote?.media[id]) continue;
      const blob = (await getMedia(id))!;
      const sealed = await seal(key, new Uint8Array(await blob.arrayBuffer()), `media/${id}`);
      await api.writeObject(s, `m-${id}`, sealed).catch((e) => {
        if (!(e instanceof SyncError && e.code === 'CONFLICT')) throw e; // already uploaded
      });
    }
  }
  for (const [id, type] of Object.entries(merged.media)) {
    if (here.has(id)) continue;
    const found = await api.readObject(s, `m-${id}`).catch((e) => {
      if (e instanceof SyncError && e.code === 'NOT_FOUND') return null; // replaced meanwhile
      throw e;
    });
    if (!found) continue;
    const { data } = found;
    await putMedia(new Blob([await open(key, data, `media/${id}`)], { type }), id);
  }

  if (merged.stateAt > local.stateAt) await saveState(merged.state, merged.stateAt);
  if (merged.settingsAt > local.settingsAt) {
    await chrome.storage.local.set({ settings: merged.settings, settingsAt: merged.settingsAt });
  }
  if (!remote || merged.stateAt > remote.stateAt || merged.settingsAt > remote.settingsAt) {
    await api.writeObject(s, 'state', await seal(key, encode(merged), 'state'), revision);
    // Pictures that no theme uses any more only take up space.
    for (const id of Object.keys(remote?.media ?? {})) if (!merged.media[id]) await api.deleteObject(s, `m-${id}`);
  }
}

let running: Promise<void> | undefined;
export function syncNow(): Promise<void> {
  return (running ??= (async () => {
    const session = await getSession();
    if (!session) return;
    let status: SyncStatus;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const key = await keyOf(session);
          await syncState(session, key);
          await syncBrowsing(session, key);
          break;
        } catch (e) {
          // Someone else wrote in between: merge again with what they left.
          if (!(e instanceof SyncError && e.code === 'CONFLICT') || attempt >= 4) throw e;
        }
      }
      status = { at: Date.now(), ok: true };
    } catch (e) {
      status = { at: Date.now(), ok: false, error: e instanceof SyncError ? e.message : 'No se pudieron leer los datos cifrados.' };
    }
    await chrome.storage.local.set({ 'sync.status': status });
  })().finally(() => (running = undefined)));
}

