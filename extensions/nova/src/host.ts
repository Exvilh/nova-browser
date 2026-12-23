// Client for the NOVA host process (apps/launcher/src/server.rs).
export interface HostStatus {
  nova: string;
  previous: string | null;
  info: { chromium: string; engine: string; ublock: string; built: string; sources?: string };
  update: { state: 'idle' | 'current' | 'available' | 'installing' | 'ready' | 'error'; version?: string; chromium?: string; notes?: string; error?: string };
  updatesConfigured: boolean;
  settings: { values: Record<string, any>; pending: number };
}

let base: Promise<string> | undefined;

async function call(origin: string, path: string, body: unknown, timeout = 8000) {
  const r = await fetch(`${origin}/api/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(timeout),
  });
  const json = await r.json();
  if (!r.ok) throw new Error(json.error ?? `Error ${r.status}`);
  return json;
}

/** The host uses the first free port of a small range. */
async function find(): Promise<string> {
  const tries = Array.from({ length: 10 }, async (_, i) => {
    const origin = `http://127.0.0.1:${47811 + i}`;
    await call(origin, 'status', {}, 1500);
    return origin;
  });
  return Promise.any(tries);
}

export async function host<T = any>(path: string, body?: unknown): Promise<T> {
  base ??= find();
  try {
    return await call(await base, path, body, path === 'update/check' ? 45000 : 8000);
  } catch (e) {
    base = undefined;
    if (e instanceof AggregateError) throw new Error('NOVA no se inició con su lanzador, así que estos ajustes no están disponibles.');
    throw e;
  }
}

/** Chromium stores theme colours as signed 32-bit ARGB. */
export const toArgb = (hex: string) => (0xff000000 | parseInt(hex.slice(1), 16)) | 0;
export const fromArgb = (v: unknown) =>
  typeof v === 'number' && v !== 0 ? `#${(v & 0xffffff).toString(16).padStart(6, '0')}` : '';
