// Key handling for NOVA Sync. The server never receives the password, the
// account key or any readable data.
//
//   password --PBKDF2--> master --HKDF--> login secret   (sent; the server stores its hash)
//                               --HKDF--> wrapping key   (never leaves the device)
//   account key: random, stored on the server encrypted with the wrapping key
//   account key --HKDF--> data key, which seals every object

const utf8 = new TextEncoder();
export const ITERATIONS = 600_000;

type Bytes = Uint8Array<ArrayBuffer>;
export const random = (n: number): Bytes => crypto.getRandomValues(new Uint8Array(n));
export const toBase64 = (b: Uint8Array) => btoa(Array.from(b, (x) => String.fromCharCode(x)).join(''));
export const fromBase64 = (s: string): Bytes => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** The server only sees this, not the name. */
export async function userId(name: string): Promise<string> {
  const text = `nova-sync/v1/user/${name.normalize('NFKC').trim().toLowerCase()}`;
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(text))));
}

async function expand(secret: Bytes, purpose: string): Promise<Bytes> {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  const params = { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: utf8.encode(`nova-sync/v1/${purpose}`) };
  return new Uint8Array(await crypto.subtle.deriveBits(params, key, 256));
}

export async function passwordKeys(password: string, salt: Bytes, iterations: number) {
  // A hostile server must not be able to ask for a cheap derivation.
  if (!Number.isInteger(iterations) || iterations < ITERATIONS || iterations > 10_000_000) throw new Error('Parámetros de cifrado no válidos.');
  if (salt.length < 16) throw new Error('Parámetros de cifrado no válidos.');
  const key = await crypto.subtle.importKey('raw', utf8.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const master = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
  return { login: toBase64(await expand(master, 'login')), wrapping: await expand(master, 'wrapping') };
}

/** AES-256-GCM with a random nonce. `context` ties a ciphertext to its place. */
export async function seal(key: Bytes, plain: Bytes, context: string): Promise<Bytes> {
  const iv = random(12);
  const k = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8.encode(context) }, k, plain));
  const out = new Uint8Array(13 + body.length);
  out[0] = 1;
  out.set(iv, 1);
  out.set(body, 13);
  return out;
}

export async function open(key: Bytes, sealed: Bytes, context: string): Promise<Bytes> {
  if (sealed[0] !== 1 || sealed.length < 29) throw new Error('Formato cifrado desconocido.');
  const k = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
  const params = { name: 'AES-GCM', iv: sealed.slice(1, 13), additionalData: utf8.encode(context) };
  return new Uint8Array(await crypto.subtle.decrypt(params, k, sealed.slice(13)));
}

export const dataKey = (accountKey: Bytes) => expand(accountKey, 'state');
