// NOVA Sync server for Cloudflare Workers + D1.
//
// It stores opaque objects and hands them back. Writes are compare-and-swap, so
// two devices can never overwrite each other without noticing.

interface Statement {
  bind(...v: unknown[]): Statement;
  first<T = any>(): Promise<T | null>;
  all<T = any>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
export interface Database {
  prepare(sql: string): Statement;
  batch(list: Statement[]): Promise<{ meta: { changes: number } }[]>;
}
export interface Env {
  DB: Database;
  /** Needed to create an account. Leave it unset only to let anyone join. */
  INVITE_CODE?: string;
  /** Random secret behind the answers for unknown accounts. */
  PEPPER: string;
  QUOTA_BYTES?: string;
}

const MAX_OBJECT = 16 * 1024 * 1024;
const CHUNK = 1_900_000;
const SESSION_DAYS = 90;
const WINDOW = 15 * 60_000;
const MAX_ATTEMPTS = 10;

class Fail extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const hex = (b: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(b as ArrayBuffer), (x) => x.toString(16).padStart(2, '0')).join('');
const sha256 = async (text: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
const randomId = () => hex(crypto.getRandomValues(new Uint8Array(32)));

function equal(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

const USER = /^[0-9a-f]{64}$/;
const BASE64 = /^[A-Za-z0-9+/]{1,1024}={0,2}$/;
const OBJECT = /^[\w.-]{1,64}$/;

function check(value: unknown, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Fail(400, 'Petición no válida.');
  return value;
}

async function body(request: Request): Promise<any> {
  if (Number(request.headers.get('content-length') ?? 0) > 16384) throw new Fail(413, 'Petición demasiado grande.');
  const value = await request.json().catch(() => null);
  if (!value || typeof value !== 'object') throw new Fail(400, 'Petición no válida.');
  return value;
}

/** Counts failures per account and address. Only a peppered hash of the address is kept, briefly. */
async function throttle(request: Request, env: Env, user: string) {
  const address = request.headers.get('cf-connecting-ip') ?? '';
  const key = await sha256(`${env.PEPPER}/${address}/${user}`);
  const now = Date.now();
  const row = await env.DB.prepare('SELECT count, resets FROM attempts WHERE key = ?').bind(key).first();
  if (row && row.resets > now && row.count >= MAX_ATTEMPTS) throw new Fail(429, 'Demasiados intentos. Espera unos minutos.');
  return {
    failed: () =>
      env.DB.prepare(
        `INSERT INTO attempts (key, count, resets) VALUES (?1, 1, ?2)
         ON CONFLICT (key) DO UPDATE SET count = CASE WHEN resets > ?3 THEN count + 1 ELSE 1 END,
                                         resets = CASE WHEN resets > ?3 THEN resets ELSE ?2 END`,
      ).bind(key, now + WINDOW, now).run(),
    passed: () => env.DB.prepare('DELETE FROM attempts WHERE key = ? OR resets < ?').bind(key, now).run(),
  };
}

async function newSession(env: Env, user: string) {
  const token = randomId();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(Date.now()),
    env.DB.prepare('INSERT INTO sessions (token_hash, user, expires) VALUES (?, ?, ?)').bind(await sha256(token), user, Date.now() + SESSION_DAYS * 86400_000),
  ]);
  return token;
}

async function authenticate(request: Request, env: Env) {
  const token = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!token) throw new Fail(401, 'Inicia sesión.');
  const hash = await sha256(token);
  const row = await env.DB.prepare('SELECT user FROM sessions WHERE token_hash = ? AND expires > ?').bind(hash, Date.now()).first();
  if (!row) throw new Fail(401, 'La sesión ha caducado. Inicia sesión otra vez.');
  return { user: row.user as string, hash };
}

async function verifyPassword(request: Request, env: Env, user: string, login: unknown) {
  const limit = await throttle(request, env, user);
  const account = await env.DB.prepare('SELECT * FROM accounts WHERE user = ?').bind(user).first();
  const hash = await sha256(check(login, BASE64));
  if (!account || !equal(account.login_hash, hash)) {
    await limit.failed();
    throw new Fail(403, 'El nombre o la contraseña no son correctos.');
  }
  await limit.passed();
  return account;
}

function credentials(b: any) {
  const iterations = b.iterations;
  if (!Number.isInteger(iterations) || iterations < 600_000 || iterations > 10_000_000) throw new Fail(400, 'Petición no válida.');
  return { salt: check(b.salt, BASE64), iterations, login: check(b.login, BASE64), envelope: check(b.envelope, BASE64) };
}

async function register(request: Request, env: Env) {
  const b = await body(request);
  const user = check(b.user, USER);
  const c = credentials(b);
  if (env.INVITE_CODE) {
    const limit = await throttle(request, env, 'invite');
    if (!equal(await sha256(String(b.invite ?? '')), await sha256(env.INVITE_CODE))) {
      await limit.failed();
      throw new Fail(403, 'El código de invitación no es correcto.');
    }
  }
  const { meta } = await env.DB.prepare(
    'INSERT INTO accounts (user, salt, iterations, login_hash, envelope, created) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
  ).bind(user, c.salt, c.iterations, await sha256(c.login), c.envelope, Date.now()).run();
  if (!meta.changes) throw new Fail(409, 'Ese nombre ya está en uso.');
  return json({ token: await newSession(env, user) }, 201);
}

/** Unknown names get stable, made-up parameters, so this does not reveal who has an account. */
async function params(request: Request, env: Env) {
  const user = check((await body(request)).user, USER);
  const row = await env.DB.prepare('SELECT salt, iterations FROM accounts WHERE user = ?').bind(user).first();
  if (row) return json(row);
  const fake = (await sha256(`${env.PEPPER}/salt/${user}`)).slice(0, 32);
  const salt = btoa(String.fromCharCode(...fake.match(/../g)!.map((x) => parseInt(x, 16))));
  return json({ salt, iterations: 600_000 });
}

async function login(request: Request, env: Env) {
  const b = await body(request);
  const user = check(b.user, USER);
  const account = await verifyPassword(request, env, user, b.login);
  return json({ token: await newSession(env, user), envelope: account.envelope });
}

async function password(request: Request, env: Env, user: string, session: string) {
  const b = await body(request);
  await verifyPassword(request, env, user, b.current);
  const c = credentials(b);
  await env.DB.batch([
    env.DB.prepare('UPDATE accounts SET salt = ?, iterations = ?, login_hash = ?, envelope = ? WHERE user = ?').bind(c.salt, c.iterations, await sha256(c.login), c.envelope, user),
    // Changing the password signs every other device out.
    env.DB.prepare('DELETE FROM sessions WHERE user = ? AND token_hash <> ?').bind(user, session),
  ]);
  return json({ ok: true });
}

async function removeAccount(request: Request, env: Env, user: string) {
  await verifyPassword(request, env, user, (await body(request)).login);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM chunks WHERE revision IN (SELECT revision FROM objects WHERE user = ?)').bind(user),
    ...['objects', 'sessions', 'accounts'].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE user = ?`).bind(user)),
  ]);
  return json({ ok: true });
}

async function read(env: Env, user: string, id: string) {
  // A writer may replace the object between the two queries; look again if so.
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await env.DB.prepare('SELECT revision, size FROM objects WHERE user = ? AND id = ?').bind(user, id).first();
    if (!row) throw new Fail(404, 'No encontrado.');
    const { results } = await env.DB.prepare('SELECT data FROM chunks WHERE revision = ? ORDER BY part').bind(row.revision).all();
    const out = new Uint8Array(row.size);
    let at = 0;
    for (const { data } of results) {
      const part = new Uint8Array(data);
      if (at + part.length > out.length) break;
      out.set(part, at);
      at += part.length;
    }
    if (at === row.size) return new Response(out, { headers: { 'content-type': 'application/octet-stream', 'x-revision': row.revision } });
  }
  throw new Fail(503, 'El objeto está cambiando. Inténtalo de nuevo.');
}

async function write(request: Request, env: Env, user: string, id: string) {
  const expected = /^"([0-9a-f]{64})"$/.exec(request.headers.get('if-match') ?? '')?.[1];
  if (!expected && request.headers.get('if-none-match') !== '*') throw new Fail(400, 'Falta la revisión esperada.');
  if (Number(request.headers.get('content-length') ?? 0) > MAX_OBJECT) throw new Fail(413, 'El objeto es demasiado grande.');
  const data = new Uint8Array(await request.arrayBuffer());
  if (!data.length || data.length > MAX_OBJECT) throw new Fail(413, 'El objeto es demasiado grande.');

  const old = await env.DB.prepare('SELECT revision, size FROM objects WHERE user = ? AND id = ?').bind(user, id).first();
  if ((old?.revision ?? undefined) !== expected) throw new Fail(412, 'Otro dispositivo ha guardado cambios.');

  const quota = Number(env.QUOTA_BYTES ?? 100 * 1024 * 1024);
  const growth = data.length - (old?.size ?? 0);
  const reserved = await env.DB.prepare('UPDATE accounts SET bytes = bytes + ?1 WHERE user = ?2 AND (?1 <= 0 OR bytes + ?1 <= ?3)').bind(growth, user, quota).run();
  if (!reserved.meta.changes) throw new Fail(507, 'No queda espacio en tu cuenta de sincronización.');

  // The parts go in first under a new revision. The object then switches to it
  // in one step, and only if it is still the one the client saw.
  const revision = randomId();
  const parts: Statement[] = [];
  for (let at = 0, part = 0; at < data.length; at += CHUNK, part++) {
    parts.push(env.DB.prepare('INSERT INTO chunks (revision, part, data) VALUES (?, ?, ?)').bind(revision, part, data.slice(at, at + CHUNK)));
  }
  for (const p of parts) await p.run();
  const swap = expected
    ? env.DB.prepare('UPDATE objects SET revision = ?, size = ? WHERE user = ? AND id = ? AND revision = ?').bind(revision, data.length, user, id, expected)
    : env.DB.prepare('INSERT INTO objects (user, id, revision, size) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING').bind(user, id, revision, data.length);
  const { meta } = await swap.run();
  if (!meta.changes) {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM chunks WHERE revision = ?').bind(revision),
      env.DB.prepare('UPDATE accounts SET bytes = bytes - ? WHERE user = ?').bind(growth, user),
    ]);
    throw new Fail(412, 'Otro dispositivo ha guardado cambios.');
  }
  if (expected) await env.DB.prepare('DELETE FROM chunks WHERE revision = ?').bind(expected).run();
  return json({ revision });
}

async function remove(env: Env, user: string, id: string) {
  const row = await env.DB.prepare('DELETE FROM objects WHERE user = ? AND id = ? RETURNING revision, size').bind(user, id).first();
  if (row) {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM chunks WHERE revision = ?').bind(row.revision),
      env.DB.prepare('UPDATE accounts SET bytes = bytes - ? WHERE user = ?').bind(row.size, user),
    ]);
  }
  return json({ ok: true });
}

async function route(request: Request, env: Env): Promise<Response> {
  const path = new URL(request.url).pathname.split('/').slice(1).map(decodeURIComponent);
  if (path[0] !== 'v1') throw new Fail(404, 'No encontrado.');
  const at = `${request.method} ${path[1] ?? ''}`;
  if (at === 'POST register') return register(request, env);
  if (at === 'POST params') return params(request, env);
  if (at === 'POST login') return login(request, env);

  const { user, hash } = await authenticate(request, env);
  if (at === 'POST password') return password(request, env, user, hash);
  if (at === 'DELETE account') return removeAccount(request, env, user);
  if (at === 'POST logout') {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(hash).run();
    return json({ ok: true });
  }
  if (path[1] === 'objects') {
    if (path.length === 2 && request.method === 'GET') {
      const { results } = await env.DB.prepare('SELECT id FROM objects WHERE user = ? ORDER BY id').bind(user).all();
      return json({ objects: results.map((r) => r.id) });
    }
    if (path.length === 3) {
      const id = check(path[2], OBJECT);
      if (request.method === 'GET') return read(env, user, id);
      if (request.method === 'PUT') return write(request, env, user, id);
      if (request.method === 'DELETE') return remove(env, user, id);
    }
  }
  throw new Fail(404, 'No encontrado.');
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    let response: Response;
    if (request.method === 'OPTIONS') response = new Response(null, { status: 204 });
    else {
      try {
        if (!env.PEPPER) throw new Error('PEPPER is not set');
        response = await route(request, env);
      } catch (e) {
        if (!(e instanceof Fail)) console.error(e);
        response = e instanceof Fail ? json({ error: e.message }, e.status) : json({ error: 'Error del servidor.' }, 500);
      }
    }
    // Access is by bearer token, never by cookie, so any origin may ask.
    const h = response.headers;
    h.set('access-control-allow-origin', '*');
    h.set('access-control-allow-methods', 'GET, PUT, POST, DELETE');
    h.set('access-control-allow-headers', 'authorization, content-type, if-match, if-none-match');
    h.set('access-control-expose-headers', 'x-revision');
    h.set('access-control-max-age', '86400');
    h.set('cache-control', 'no-store');
    h.set('x-content-type-options', 'nosniff');
    return response;
  },
};
