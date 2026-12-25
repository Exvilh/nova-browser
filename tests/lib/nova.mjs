// Starts the real nova.exe from dist/ with its own throwaway profile.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { path, readJson, version } from '../../tools/lib.mjs';
import { Browser, sleep, until } from './cdp.mjs';

export const IDS = Object.fromEntries(Object.entries(readJson(path('branding', 'ids.json')).extensions).map(([k, v]) => [k, v.id]));
export const page = (name) => `chrome-extension://${IDS.nova}/${name}`;

export async function launchNova({ profile, args = [], keepProfile = false, root = path('dist', 'NOVA') }) {
  const b = await Browser.launch({
    exe: join(root, 'nova.exe'),
    profile,
    keepProfile,
    profileSwitch: '--nova-user-data=',
    args: ['--window-size=1360,860', '--window-position=40,40',
      // Windows of parallel suites cover each other; Chromium would pause them.
      '--disable-features=CalculateNativeWinOcclusion', ...args],
  });
  await until(async () => (await b.targets()).some((t) => t.url.includes(IDS.nova)), { what: 'NOVA extension' });
  if (process.env.NOVA_GLASS) await coverWithGlass(b);
  return b;
}

/** The same tests with the native glass (native/) over the window: NOVA_GLASS=1. */
async function coverWithGlass(b) {
  const { processInfo } = await b.send('SystemInfo.getProcessInfo');
  const glass = spawn(path('native', 'out', 'nova-overlay.exe'), [`--engine=${processInfo.find((p) => p.type === 'browser').id}`], { stdio: 'ignore' });
  process.once('exit', () => { if (glass.exitCode === null) glass.kill(); });
  await sleep(1500);
  console.log(glass.exitCode === null ? 'with the glass' : `the glass ended: ${glass.exitCode}`);
}

export const hostStatus = (session) => session.eval(`(async () => {
  for (let p = 47811; p <= 47820; p++) {
    try {
      const r = await fetch('http://127.0.0.1:' + p + '/api/status', { method: 'POST' });
      if (r.ok) return { port: p, ...(await r.json()) };
    } catch {}
  }
  return null;
})()`);

/** Presses a button of the browser's own interface, such as a confirmation. */
export async function pressButton(browser, name, seconds = 20) {
  const { processInfo } = await browser.send('SystemInfo.getProcessInfo');
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path('tests', 'lib', 'press-button.ps1'),
    '-ProcessId', String(processInfo.find((p) => p.type === 'browser').id), '-Name', name, '-Seconds', String(seconds)];
  return new Promise((ok, fail) => execFile('powershell', args, { encoding: 'utf8' }, (e, out) => (e ? fail(new Error(out.trim() || e.message)) : ok(out.trim()))));
}

/** Screenshot of the whole window, browser frame included. */
export async function captureWindow(browser, out, width = 1360, height = 860) {
  const { processInfo } = await browser.send('SystemInfo.getProcessInfo');
  const pid = processInfo.find((p) => p.type === 'browser').id;
  return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path('tests', 'lib', 'capture-window.ps1'),
    '-ProcessId', String(pid), '-Out', out, '-Width', String(width), '-Height', String(height)], { encoding: 'utf8' }).trim();
}
export { sleep, until, version };
