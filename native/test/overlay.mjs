// NOVA as it is, with the native glass over its window.
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostStatus, launchNova, page, sleep, until } from '../../tests/lib/nova.mjs';
export { sleep, until };

const EXE = join(import.meta.dirname, '../out/nova-overlay.exe');

/** Starts NOVA with the engine's own bar hidden. */
export async function nova({ profile = mkdtempSync(join(tmpdir(), 'nova-overlay-')), zen = true, args = [] } = {}) {
  const root = join(import.meta.dirname, '../out/NOVA');
  let b = await launchNova({ profile, keepProfile: true, args, root });
  if (zen) {
    const hub = await b.open(page('hub.html'));
    const { port } = await until(() => hostStatus(hub), { what: 'the local service' });
    await hub.eval(`fetch('http://127.0.0.1:${port}/api/settings', { method: 'POST', body: JSON.stringify({ floatingBar: true }) }).then(r => r.text())`);
    await b.close();
    b = await launchNova({ profile, keepProfile: true, args, root });
  }
  return { b, profile };
}

export async function enginePid(b) {
  return (await b.send('SystemInfo.getProcessInfo')).processInfo.find((p) => p.type === 'browser').id;
}

export async function cover(b, args = []) {
  const stats = join(mkdtempSync(join(tmpdir(), 'nova-glass-')), 'stats.txt');
  const engine = await enginePid(b);
  const proc = spawn(EXE, [`--engine=${engine}`, `--stats=${stats}`, ...args], { stdio: 'ignore' });
  process.once('exit', () => { if (proc.exitCode === null) proc.kill(); });
  const log = () => { try { return readFileSync(stats, 'utf8'); } catch { return ''; } };
  await until(() => log().includes('ready') || proc.exitCode !== null, { what: 'the glass', timeout: 20000 });
  if (proc.exitCode !== null) throw new Error(`the glass ended: ${log()}`);
  return {
    proc, engine, log,
    fps(seconds = 5) {
      const rows = [...log().matchAll(/captured=(\d+) drawn=(\d+) gpu_ms=([\d.]+) skipped=(\d+)/g)].slice(-seconds).map((m) => m.slice(1).map(Number));
      return ['captured', 'drawn', 'gpuMs', 'skipped'].reduce((o, k, i) => ({ ...o, [k]: +(rows.reduce((s, r) => s + r[i], 0) / rows.length).toFixed(3) }), {});
    },
    async close() { proc.kill(); await sleep(300); },
  };
}

export const screen = (out, pid, ...more) => execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, 'screen.ps1'), '-ProcessId', String(pid), '-Out', out, ...more.map(String)], { encoding: 'utf8' }).trim();
