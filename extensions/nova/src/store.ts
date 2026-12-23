// Persistence. chrome.storage.local is the source of truth; localStorage holds a
// copy that can be read before the first paint; images live in IndexedDB.
import { type NovaState, mediaIds, sanitize, uid } from './model';

const KEY = 'nova.state';
const MIRROR = 'nova.mirror';
export const MAX_MEDIA = 40 * 1024 * 1024;
const MEDIA_TYPE = /^(image\/(png|jpeg|webp|gif|avif|svg\+xml|x-icon|vnd\.microsoft\.icon)|video\/(mp4|webm))$/;

export function readMirror(): NovaState | null {
  try {
    const text = localStorage.getItem(MIRROR);
    return text ? sanitize(JSON.parse(text)) : null;
  } catch {
    return null;
  }
}

export async function loadState(): Promise<NovaState> {
  const { [KEY]: raw } = await chrome.storage.local.get(KEY);
  const state = sanitize(raw);
  mirror(state);
  return state;
}

function mirror(state: NovaState) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(MIRROR, JSON.stringify(state));
  } catch {
    localStorage.removeItem(MIRROR);
  }
}

/** `changedAt` is what NOVA Sync compares between devices. */
export async function saveState(state: NovaState, changedAt = Date.now()) {
  mirror(state);
  await chrome.storage.local.set({ [KEY]: state, 'nova.changedAt': changedAt });
}

export function onStateChange(fn: (s: NovaState) => void) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[KEY]) fn(sanitize(changes[KEY].newValue));
  });
}

// ---- media ----------------------------------------------------------------

let opening: Promise<IDBDatabase> | undefined;
function db(): Promise<IDBDatabase> {
  return (opening ??= new Promise((resolve, reject) => {
    const r = indexedDB.open('nova-media', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('media');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const tx = (await db()).transaction('media', mode);
  const request = fn(tx.objectStore('media'));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export const getMedia = (id: string) => run<Blob | undefined>('readonly', (s) => s.get(id));
export const listMedia = () => run<IDBValidKey[]>('readonly', (s) => s.getAllKeys());

export async function putMedia(blob: Blob, id = uid() + uid()): Promise<string> {
  if (!MEDIA_TYPE.test(blob.type)) throw new Error('Formato no compatible. Usa PNG, JPEG, WebP, AVIF, GIF, SVG, MP4 o WebM.');
  if (blob.size > MAX_MEDIA) throw new Error('El archivo supera los 40 MB.');
  await run('readwrite', (s) => s.put(blob, id));
  return id;
}

/** Removes files that nothing uses any more. */
export async function pruneMedia(state: NovaState) {
  const used = new Set(mediaIds(state));
  for (const id of await listMedia()) {
    if (!used.has(String(id))) await run('readwrite', (s) => s.delete(id));
  }
}

const urls = new Map<string, Promise<string>>();
/** Object URL for a stored file. SVG files are only ever used in <img>, where scripts do not run. */
export function mediaUrl(id: string): Promise<string> {
  let url = urls.get(id);
  if (!url) {
    url = getMedia(id).then((blob) => (blob ? URL.createObjectURL(blob) : ''));
    urls.set(id, url);
  }
  return url;
}

// ---- themes ---------------------------------------------------------------

const toDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

export async function exportTheme(state: NovaState, name: string, personal: boolean): Promise<Blob> {
  const copy = structuredClone(state);
  // Notes, tasks and the city are private unless the user wants a full copy.
  if (!personal) {
    for (const w of copy.widgets) {
      if (w.type === 'notes') w.props.text = '';
      if (w.type === 'tasks') w.props.items = [];
      if (w.type === 'weather') w.props = { city: '', lat: 0, lon: 0 };
    }
  }
  const media: Record<string, string> = {};
  for (const id of mediaIds(copy)) {
    const blob = await getMedia(id);
    if (blob) media[id] = await toDataUrl(blob);
  }
  return new Blob([JSON.stringify({ format: 'nova-theme', version: 1, name, state: copy, media })], { type: 'application/json' });
}

function decodeDataUrl(value: unknown): Blob | null {
  const m = typeof value === 'string' && /^data:([\w/+.-]+);base64,([A-Za-z0-9+/=]*)$/.exec(value);
  if (!m) return null;
  const bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: m[1] });
}

export async function importTheme(text: string): Promise<NovaState> {
  let file: any;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error('El archivo no es un tema de NOVA.');
  }
  if (file?.format !== 'nova-theme' || file.version !== 1) throw new Error('El archivo no es un tema de NOVA compatible.');
  const state = sanitize(file.state);
  const available = new Set<string>();
  for (const id of mediaIds(state)) {
    const blob = decodeDataUrl(file.media?.[id]);
    if (blob) {
      await putMedia(blob, id);
      urls.delete(id);
      available.add(id);
    }
  }
  // Never leave a reference to a file that did not come with the theme.
  if (state.background.media && !available.has(state.background.media)) {
    state.background.media = '';
    if (state.background.kind === 'image' || state.background.kind === 'video') state.background.kind = 'scene';
  }
  return state;
}
