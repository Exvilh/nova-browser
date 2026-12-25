// Compares the prototype with NOVA as it is today, with the same pages. One case per run,
// and nothing else at the same time, so that they do not disturb each other.
//   node native/test/compare.mjs <pages1|pages10|motion|video> <nova|glass|glass-suspend|proto|suspend|off>
// nova: as it is. glass: its engine under the native glass. The others: WebView2.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDS, launchNova } from '../../tests/lib/nova.mjs';
import { cover, nova } from './overlay.mjs';
import { launch, local, sleep, until } from './lib.mjs';

const PAGES = [
  'https://developer.mozilla.org/es/docs/Web/HTML', 'https://es.wikipedia.org/wiki/Vidrio', 'https://github.com/chromium/chromium',
  'https://elpais.com/', 'https://www.bbc.com/', 'https://archive.org/', 'https://www.rtve.es/', 'https://www.openstreetmap.org/',
  'https://stackoverflow.com/questions', 'https://es.wikipedia.org/wiki/Navegador_web',
];
const [, , scene, who] = process.argv;
const urls = scene === 'pages10' ? PAGES : scene === 'pages1' ? PAGES.slice(0, 1) : [local(`${scene}.html`)];
const ublock = join(import.meta.dirname, '../../third_party/ublock/uBlock0.chromium');

/** Memory, processor time and graphics use of some processes and all its descendants, and of the compositor. */
function usage(root) {
  const script = `$all = Get-CimInstance Win32_Process; $ids = @(${root}); do { $n = $ids.Count; $born = @{}; $all | Where-Object { $ids -contains $_.ProcessId } | ForEach-Object { $born[$_.ProcessId] = $_.CreationDate }; $ids = @($all | Where-Object { $ids -contains $_.ProcessId -or ($born.ContainsKey($_.ParentProcessId) -and $_.CreationDate -ge $born[$_.ParentProcessId]) } | ForEach-Object ProcessId) } while ($ids.Count -gt $n)
$p = Get-CimInstance Win32_PerfRawData_PerfProc_Process | Where-Object { $ids -contains $_.IDProcess }
$d = Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter "Name='dwm'"
$g = Get-CimInstance Win32_PerfRawData_GPUPerformanceCounters_GPUEngine
$mine = $g | Where-Object { $_.Name -match '^pid_(\\d+)_' -and $ids -contains [int]$Matches[1] }
$dw = $g | Where-Object { $_.Name -match "^pid_$($d.IDProcess)_" }
$s = { param($l, $k) [string][double]($l | Measure-Object $k -Sum).Sum }
ConvertTo-Json -Compress @{ processes = $ids.Count; private = (& $s $p 'PrivateBytes'); working = (& $s $p 'WorkingSetPrivate'); each = [string](($p | ForEach-Object { "$($_.IDProcess):$($_.PercentProcessorTime)" }) -join ' '); dwm = (& $s $d 'PercentProcessorTime'); time = [string]($p | Select-Object -First 1).Timestamp_Sys100NS; gpu = (& $s $mine 'RunningTime'); dwmGpu = (& $s $dw 'RunningTime'); gpuTime = [string]($g | Select-Object -First 1).Timestamp_Sys100NS }`;
  const o = JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }));
  const each = new Map(o.each.split(' ').map((e) => e.split(':').map(Number)));
  return { ...Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Number(String(v).replace(',', '.'))])), each };
}

/** Every page has to be there, or there is nothing to compare. */
async function loaded(browser) {
  const targets = (await browser.targets()).filter((t) => t.type === 'page');
  const pages = await Promise.all(targets.map((t) => browser.attach(t.targetId)));
  let done = 0;
  await until(async () => {
    done = (await Promise.all(pages.map((p) => Promise.race([p.eval('document.readyState === "complete" && location.protocol !== "about:"').catch(() => false), sleep(1500).then(() => false)])))).filter(Boolean).length;
    return done === urls.length;
  }, { what: `${urls.length} pages`, timeout: 45000, step: 1000 }).catch(() => {});
  return done;
}

let pid, page, close, ready, extra = () => ({});
if (who === 'nova' || who.startsWith('glass')) {
  const profile = mkdtempSync(join(tmpdir(), 'nova-compare-'));
  const b = who === 'nova' ? await launchNova({ profile, keepProfile: true }) : (await nova({ profile })).b;
  await sleep(3000);
  const tabs = [];
  for (const u of urls) tabs.push(await b.open(u, 45000).catch(() => null));
  const start = (await b.targets()).find((t) => t.type === 'page' && t.url.includes('newtab'));
  if (start) await b.send('Target.closeTarget', { targetId: start.targetId });
  await b.send('Target.activateTarget', { targetId: tabs[0].targetId });
  ready = await loaded(b);
  [pid, page] = [b.proc.pid, tabs[0]];
  let glass;
  if (who !== 'nova') {
    glass = await cover(b);
    pid = `${pid},${glass.proc.pid}`;
    let suspended;
    extra = () => ({ glass: glass.fps(6), suspended });
    if (who === 'glass-suspend') {
      const worker = await b.attach((await b.targets()).find((t) => t.type === 'service_worker' && t.url.includes(IDS.nova)).targetId);
      suspended = await worker.eval('chrome.tabs.query({ active: false }).then(async (l) => { for (const t of l) await chrome.tabs.discard(t.id); return (await chrome.tabs.query({ discarded: true })).length; })');
    }
  }
  close = async () => { await glass?.close(); await b.close(); rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); };
} else {
  // The blocker gets its lists first, as NOVA does before it opens any page.
  const first = await launch([local('grid.html')], { args: [`--extension=${ublock}`], keep: true });
  await sleep(14000);
  await first.close();
  const n = await launch(urls, { data: first.data, args: ['--extensions', ...(who === 'suspend' ? ['--suspend'] : []), ...(who === 'off' ? ['--glass=off'] : [])] });
  [pid, page, close] = [n.proc.pid, await n.page(n.targets.findIndex((t) => t.url === urls[0] || urls.length === 1)), () => n.close()];
  ready = await loaded(n.browser);
  extra = () => ({ glass: who === 'off' ? undefined : n.fps(6), suspended: (n.log().match(/suspend \d+: 0x00000000 1/g) ?? []).length || undefined });
}
await sleep(15000);
const fps = page.eval(`new Promise(r => { let n = 0, t0; const f = t => { t0 ??= t; if (t - t0 >= 5000) return r(Math.round(n * 1000 / (t - t0))); n++; requestAnimationFrame(f); }; requestAnimationFrame(f); })`);
if (scene === 'motion' || scene === 'video') await fps; // counting frames keeps a page busy, so elsewhere it goes last
const a = usage(pid);
await sleep(10000);
const b = usage(pid);
// Of the processes there at both times: one that ends takes its time with it.
b.cpu = a.cpu = 0;
for (const [id, time] of b.each) if (a.each.has(id)) b.cpu += time - a.each.get(id);
const share = (k, t) => +(((b[k] - a[k]) / (b[t] - a[t])) * 100).toFixed(1);
const video = scene === 'video' ? await page.eval(`(v => { const q = v.getVideoPlaybackQuality(); return { total: q.totalVideoFrames, dropped: q.droppedVideoFrames, size: v.videoHeight }; })(document.querySelector('video'))`) : undefined;
console.log(JSON.stringify({ scene, who, pages: ready, processes: b.processes, privateMB: Math.round(b.private / 1048576), workingMB: Math.round(b.working / 1048576), cpuOfOneCore: share('cpu', 'time'), dwmCpu: share('dwm', 'time'), gpu: share('gpu', 'gpuTime'), dwmGpu: share('dwmGpu', 'gpuTime'), fps: await fps, video, ...extra() }));
await close();
process.exit(0);
