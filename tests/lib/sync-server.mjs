// Runs the real Worker code on this computer, over SQLite instead of D1.
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { path } from '../../tools/lib.mjs';
import { load } from './load.mjs';

/** The part of the D1 interface that the Worker uses. */
export function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(path('cloud', 'sync-worker', 'schema.sql'), 'utf8'));
  const prepare = (sql) => {
    let values = [];
    const statement = {
      bind: (...v) => ((values = v), statement),
      first: async () => db.prepare(sql).get(...values) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...values) }),
      run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...values).changes) } }),
    };
    return statement;
  };
  return {
    raw: db,
    prepare,
    async batch(list) {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of list) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

export async function syncServer(env = {}) {
  const { default: worker } = await load('cloud', 'sync-worker', 'src', 'worker.ts');
  const DB = d1();
  const full = { DB, PEPPER: 'test-pepper', INVITE_CODE: 'invitacion', ...env };
  const seen = []; // every request body, to prove that nothing readable is sent
  const server = http.createServer(async (q, r) => {
    const chunks = [];
    for await (const c of q) chunks.push(c);
    const body = Buffer.concat(chunks);
    seen.push(body);
    const response = await worker.fetch(new Request(`http://localhost${q.url}`, {
      method: q.method, headers: q.headers, body: body.length ? body : undefined,
    }), full);
    r.writeHead(response.status, Object.fromEntries(response.headers));
    r.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${server.address().port}`, db: DB.raw, seen, close: () => server.close() };
}
