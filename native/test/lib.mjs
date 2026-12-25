// Starts the prototype and drives its pages, for tests and measurements.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Browser, sleep, until } from '../../tests/lib/cdp.mjs';
export { sleep, until };

const here = import.meta.dirname;
export const EXE = join(here, '..', 'out', 'nova-prototype.exe');
export const local = (name) => pathToFileURL(join(here, '..', 'prototype', 'pages', name)).href;
let port = 9400 + (process.pid % 500);

export async function launch(urls, { args = [], browserArgs = '', data = mkdtempSync(join(tmpdir(), 'nova-proto-')), keep = false } = {}) {
  const stats = join(data, 'stats.txt');
  const p = port++;
  const proc = spawn(EXE, [`--data=${data}`, `--stats=${stats}`, `--browser-args=--remote-debugging-port=${p} --autoplay-policy=no-user-gesture-required ${browserArgs}`, ...args, ...urls], { stdio: 'ignore' });
  process.once('exit', () => { if (proc.exitCode === null) proc.kill(); });
  const info = await until(() => fetch(`http://127.0.0.1:${p}/json/version`).then((r) => r.json(), () => null), { what: 'WebView2', timeout: 20000 });
  const browser = await Browser.connect(info.webSocketDebuggerUrl);
  const log = () => readFileSync(stats, 'utf8');
  await until(() => log().includes('loaded 0'), { what: 'the page', timeout: 25000 }).catch((e) => { throw new Error(`${e.message}\n${log()}`); });
  const target = (await browser.targets()).filter((t) => t.type === 'page');
  return {
    proc, browser, log, data, targets: target,
    page: (i = 0) => browser.attach(target[i].targetId),
    /** Average of the last seconds of what the prototype reports. */
    fps(seconds = 5) {
      const rows = [...log().matchAll(/captured=(\d+) drawn=(\d+) gpu_ms=([\d.]+)/g)].slice(-seconds).map((m) => m.slice(1).map(Number));
      return ['captured', 'drawn', 'gpuMs'].reduce((o, k, i) => ({ ...o, [k]: +(rows.reduce((s, r) => s + r[i], 0) / rows.length).toFixed(3) }), {});
    },
    picture: (out, w = 0, h = 0) => execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, '../../tests/lib/capture-window.ps1'), '-ProcessId', String(proc.pid), '-Out', out, '-Width', String(w), '-Height', String(h)], { encoding: 'utf8' }).trim(),
    async close() {
      execFileSync('taskkill', ['/PID', String(proc.pid)], { stdio: 'ignore' });
      await until(() => proc.exitCode !== null, { what: 'the end', timeout: 10000 });
      await sleep(700);
      if (!keep) rmSync(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
    },
  };
}
