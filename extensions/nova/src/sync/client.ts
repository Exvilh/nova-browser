import { ITERATIONS, fromBase64, open, passwordKeys, random, seal, toBase64, userId } from './crypto';

export class SyncError extends Error {
  constructor(public code: 'AUTH' | 'NOT_FOUND' | 'CONFLICT' | 'QUOTA' | 'NETWORK' | 'TEMPORARY' | 'INVALID', message: string) {
    super(message);
  }
}

export interface Session {
  server: string;
  name: string;
  token: string;
  accountKey: string;
}

/** HTTPS, except for a server on this computer. */
export function normalizeServer(text: string): string {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//.test(text) ? text : `https://${text}`);
  } catch {
    throw new SyncError('INVALID', 'La dirección del servidor no es válida.');
  }
  const local = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local) throw new SyncError('INVALID', 'El servidor debe usar HTTPS.');
  return url.origin;
}

async function request(server: string, method: string, path: string, options: { token?: string; json?: unknown; body?: Uint8Array<ArrayBuffer>; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...options.headers };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.json !== undefined) headers['content-type'] = 'application/json';
  else if (options.body) headers['content-type'] = 'application/octet-stream';
  let r: Response;
  try {
    r = await fetch(`${server}/v1/${path}`, {
      method, headers,
      body: options.json !== undefined ? JSON.stringify(options.json) : options.body,
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error',
      signal: AbortSignal.timeout(60000),
    });
  } catch {
    throw new SyncError('NETWORK', 'No se pudo conectar con el servidor de sincronización.');
  }
  if (r.ok) return r;
  const message = ((await r.json().catch(() => null)) as any)?.error;
  switch (r.status) {
    case 401: throw new SyncError('AUTH', message ?? 'La sesión ha caducado. Inicia sesión otra vez.');
    case 403: throw new SyncError('AUTH', message ?? 'El servidor ha rechazado la petición.');
    case 404: throw new SyncError('NOT_FOUND', message ?? 'No encontrado.');
    case 409: case 412: throw new SyncError('CONFLICT', message ?? 'Otro dispositivo ha guardado cambios.');
    case 413: case 507: throw new SyncError('QUOTA', message ?? 'No queda espacio en el servidor.');
    case 429: throw new SyncError('TEMPORARY', message ?? 'Demasiados intentos. Espera unos minutos.');
    default: throw new SyncError(r.status >= 500 ? 'TEMPORARY' : 'INVALID', message ?? `El servidor respondió con un error (${r.status}).`);
  }
}

export async function register(serverText: string, name: string, password: string, invite: string): Promise<Session> {
  if (password.length < 12) throw new SyncError('INVALID', 'Usa una contraseña de al menos 12 caracteres.');
  const server = normalizeServer(serverText);
  const id = await userId(name);
  const salt = random(16);
  const keys = await passwordKeys(password, salt, ITERATIONS);
  const accountKey = random(32);
  const envelope = await seal(keys.wrapping, accountKey, `account/${id}`);
  const r = await request(server, 'POST', 'register', {
    json: { user: id, salt: toBase64(salt), iterations: ITERATIONS, login: keys.login, envelope: toBase64(envelope), invite },
  });
  return { server, name, token: (await r.json()).token, accountKey: toBase64(accountKey) };
}

export async function login(serverText: string, name: string, password: string): Promise<Session> {
  const server = normalizeServer(serverText);
  const id = await userId(name);
  const { salt, iterations } = await (await request(server, 'POST', 'params', { json: { user: id } })).json();
  const keys = await passwordKeys(password, fromBase64(salt), iterations);
  const r = await (await request(server, 'POST', 'login', { json: { user: id, login: keys.login } })).json();
  const accountKey = await open(keys.wrapping, fromBase64(r.envelope), `account/${id}`);
  return { server, name, token: r.token, accountKey: toBase64(accountKey) };
}

export async function changePassword(s: Session, current: string, next: string): Promise<void> {
  if (next.length < 12) throw new SyncError('INVALID', 'Usa una contraseña de al menos 12 caracteres.');
  const id = await userId(s.name);
  const p = await (await request(s.server, 'POST', 'params', { json: { user: id } })).json();
  const old = await passwordKeys(current, fromBase64(p.salt), p.iterations);
  const salt = random(16);
  const keys = await passwordKeys(next, salt, ITERATIONS);
  const envelope = await seal(keys.wrapping, fromBase64(s.accountKey), `account/${id}`);
  await request(s.server, 'POST', 'password', {
    token: s.token,
    json: { current: old.login, salt: toBase64(salt), iterations: ITERATIONS, login: keys.login, envelope: toBase64(envelope) },
  });
}

export const logout = (s: Session) => request(s.server, 'POST', 'logout', { token: s.token });

export async function deleteAccount(s: Session, password: string) {
  const id = await userId(s.name);
  const p = await (await request(s.server, 'POST', 'params', { json: { user: id } })).json();
  const keys = await passwordKeys(password, fromBase64(p.salt), p.iterations);
  await request(s.server, 'DELETE', 'account', { token: s.token, json: { login: keys.login } });
}

const object = (id: string) => `objects/${encodeURIComponent(id)}`;

export async function readObject(s: Session, id: string) {
  const r = await request(s.server, 'GET', object(id), { token: s.token });
  return { data: new Uint8Array(await r.arrayBuffer()), revision: r.headers.get('x-revision') ?? '' };
}

/** Without `expected`, writes only if the object does not exist. */
export async function writeObject(s: Session, id: string, data: Uint8Array<ArrayBuffer>, expected?: string): Promise<string> {
  const headers: Record<string, string> = expected ? { 'if-match': `"${expected}"` } : { 'if-none-match': '*' };
  const r = await request(s.server, 'PUT', object(id), { token: s.token, body: data, headers });
  return (await r.json()).revision;
}

export const listObjects = async (s: Session): Promise<string[]> => (await (await request(s.server, 'GET', 'objects', { token: s.token })).json()).objects;
export const deleteObject = (s: Session, id: string) => request(s.server, 'DELETE', object(id), { token: s.token });
