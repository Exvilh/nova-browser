// Runs the browser suites, each with its own browser and profile, as many at a time as
// the computer can take: with more, browsers do not start before the tests give up.
// node tests/browser/run.mjs [name…]
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { path } from '../../tools/lib.mjs';

if (!existsSync(path('dist', 'NOVA', 'nova.exe'))) {
  console.error('dist/NOVA is missing. Run: npm run build');
  process.exit(1);
}
const wanted = process.argv.slice(2);
const files = readdirSync(path('tests', 'browser')).filter((f) => f.endsWith('.test.mjs') && (!wanted.length || wanted.includes(f.split('.')[0])));
const missing = wanted.filter((w) => !files.includes(`${w}.test.mjs`));
if (missing.length) {
  console.error(`There is no suite called ${missing.join(', ')}.`);
  process.exit(1);
}

// Profiles go here, and away at the end.
const temp = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), 'nova-tests-'));
const started = Date.now();
const results = [];
const queue = [...files];
const run = (file) => new Promise((done) => {
  const t0 = Date.now();
  let out = '';
  const p = spawn(process.execPath, ['--test-timeout=60000', '--test-force-exit', '--test-reporter=spec', path('tests', 'browser', file)], { windowsHide: true, env: { ...process.env, TEMP: temp, TMP: temp } });
  p.stdout.on('data', (d) => (out += d));
  p.stderr.on('data', (d) => (out += d));
  p.on('exit', (code) => done({ file, code, out, seconds: ((Date.now() - t0) / 1000).toFixed(1) }));
});
const atOnce = Math.max(1, Math.floor(availableParallelism() / 2));
await Promise.all(Array.from({ length: atOnce }, async () => {
  while (queue.length) results.push(await run(queue.shift()));
}));
for (const r of results) {
  // The reporter repeats every failure at the end; the detail is there.
  console.log(`\n${r.file}  ${r.code === 0 ? 'OK' : 'FAILED'}  ${r.seconds} s\n${r.out.trimEnd()}`);
}
console.log(`\n${results.filter((r) => r.code === 0).length} of ${results.length} suites passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
try { rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { console.log(`left behind: ${temp} (${e.code})`); }
process.exit(results.every((r) => r.code === 0) ? 0 : 1);
