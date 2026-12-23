// Measures the build in dist/NOVA on this computer. Close other programs first.
//   node tools/measure.mjs
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchNova, sleep, until } from '../tests/lib/nova.mjs';

const profile = mkdtempSync(join(tmpdir(), 'nova-measure-'));
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

async function start() {
  const t0 = performance.now();
  const b = await launchNova({ profile, keepProfile: true });
  // Ready means that the start page is there and accepts typing.
  await until(async () => {
    const t = (await b.targets()).find((x) => x.type === 'page' && x.url.includes('newtab'));
    if (!t) return false;
    const s = await b.attach(t.targetId);
    return s.eval('!!document.querySelector(".search input")');
  }, { what: 'the start page', step: 20 });
  return { b, ms: Math.round(performance.now() - t0) };
}

function usage(root) {
  const script = `$all = Get-CimInstance Win32_Process; $ids = @(${root}); do { $n = $ids.Count; $ids = @($all | Where-Object { $ids -contains $_.ParentProcessId -or $ids -contains $_.ProcessId } | ForEach-Object ProcessId) } while ($ids.Count -gt $n); $p = Get-Process -Id $ids -ErrorAction SilentlyContinue; "$($p.Count) $(($p | Measure-Object PrivateMemorySize64 -Sum).Sum) $(($p | Measure-Object CPU -Sum).Sum.ToString([Globalization.CultureInfo]::InvariantCulture))"`;
  const [processes, bytes, cpu] = execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim().split(' ').map(Number);
  return { processes, megabytes: Math.round(bytes / 1048576), cpu };
}

const first = await start();
console.log(`first start, new profile: ${first.ms} ms`);
await first.b.close();
const times = [];
let b;
for (let i = 0; i < 5; i++) {
  await sleep(1000);
  const s = await start();
  times.push(s.ms);
  if (i < 4) await s.b.close();
  else b = s.b;
}
console.log(`later starts: median ${median(times)} ms (${times.join(', ')})`);

await sleep(30000); // extensions and lists keep working for a while after the start
const [u1, t1] = [usage(b.proc.pid), performance.now()];
await sleep(10000);
const [u2, t2] = [usage(b.proc.pid), performance.now()];
console.log(`at rest (30 s after starting), start page only: ${u2.processes} processes, ${u2.megabytes} MB private memory, ${(((u2.cpu - u1.cpu) / ((t2 - t1) / 1000)) * 100).toFixed(1)}% of one core`);

const { gpu } = await b.send('SystemInfo.getInfo');
const f = gpu.featureStatus ?? {};
console.log(`graphics: ${['gpu_compositing', 'rasterization', 'video_decode', 'webgl'].map((k) => `${k} ${f[k]}`).join(', ')}`);

const page = (await b.targets()).find((x) => x.type === 'page' && x.url.includes('newtab'));
const s = await b.attach(page.targetId);
const hz = await s.eval(`new Promise(r => { let n = 0, t0; const f = t => { t0 ??= t; if (t - t0 >= 1000) return r(Math.round(n * 1000 / (t - t0))); n++; requestAnimationFrame(f); }; requestAnimationFrame(f); })`);
console.log(`frames per second: ${hz}`);

const web = await b.open('https://cloudflare-quic.com/');
await sleep(2000);
await web.eval('location.reload()');
await sleep(3000);
console.log(`protocol with an HTTP/3 server: ${await web.eval('performance.getEntriesByType("navigation")[0].nextHopProtocol')}`);
await b.close();
rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
