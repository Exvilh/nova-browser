// Installs dist/release/NOVA-Setup-*.exe for this user in a temporary folder,
// uses it, and removes it. Skipped where NOVA is already installed.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { path, version } from '../tools/lib.mjs';
import { hostStatus, launchNova, page, until } from './lib/nova.mjs';

const UNINSTALL = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\NOVA Browser';
const value = (key, name) => {
  const r = spawnSync('reg', ['query', key, ...(name ? ['/v', name] : ['/ve'])], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split('REG_SZ').at(-1).trim() : null;
};
const desktop = execFileSync('powershell', ['-NoProfile', '-Command', "[Environment]::GetFolderPath('Desktop')"], { encoding: 'utf8' }).trim();
const links = [join(desktop, 'NOVA Browser.lnk'), join(process.env.APPDATA, 'Microsoft\\Windows\\Start Menu\\Programs\\NOVA Browser.lnk')];
const installed = Boolean(value(UNINSTALL, 'DisplayVersion')) || links.some(existsSync);

test('installs, runs, is offered as a browser, and uninstalls', { skip: installed && 'NOVA is installed on this computer', timeout: 120000 }, async () => {
  const work = mkdtempSync(join(tmpdir(), 'nova-setup-'));
  const root = join(work, 'con espacios');
  const setup = path('dist', 'release', `NOVA-Setup-${version()}.exe`);
  try {
    assert.equal(spawnSync(setup, ['--silent', `--dir=${root}`]).status, 0);
    assert.equal(value(UNINSTALL, 'DisplayVersion'), version());
    assert.equal(value('HKCU\\Software\\Classes\\NOVAHTML\\shell\\open\\command'), `"${join(root, 'nova.exe')}" --single-argument %1`);
    assert.equal(value('HKCU\\Software\\RegisteredApplications', 'NOVA Browser'), 'Software\\Clients\\StartMenuInternet\\NOVA Browser\\Capabilities');
    for (const l of links) assert.ok(existsSync(l), l);
    writeFileSync(join(root, 'mio.txt'), 'something the user left here');

    const b = await launchNova({ profile: join(work, 'profile'), root });
    try {
      const status = await until(async () => hostStatus(await b.open(page('hub.html'))), { what: 'the local service' });
      assert.equal(status.nova, version());
      // Installing the version in use is refused, and breaks nothing.
      assert.equal(spawnSync(setup, ['--silent', `--dir=${root}`]).status, 1);
      assert.ok(existsSync(join(root, 'versions', version(), 'engine', 'chrome.exe')));
    } finally {
      await b.close();
    }

    assert.equal(spawnSync(setup, ['--silent', `--dir=${root}`]).status, 0, 'installing again repairs');
  } finally {
    if (existsSync(join(root, 'nova.exe'))) spawnSync(join(root, 'nova.exe'), ['--uninstall', '--silent']);
  }
  await until(() => !existsSync(join(root, 'versions')) && !value(UNINSTALL, 'DisplayVersion'), { what: 'the removal', timeout: 20000 });
  for (const l of links) assert.ok(!existsSync(l), l);
  assert.equal(value('HKCU\\Software\\RegisteredApplications', 'NOVA Browser'), null);
  assert.equal(value('HKCU\\Software\\Classes\\NOVAHTML\\shell\\open\\command'), null);
  assert.ok(existsSync(join(root, 'mio.txt')), "the user's own files stay");
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
