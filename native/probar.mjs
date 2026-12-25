// Opens the second prototype to try it: NOVA's own engine under the native glass, in a
// copy and with a profile of its own (native/out). The NOVA that is installed is not touched.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const out = join(import.meta.dirname, 'out');
const profile = join(out, 'perfil');
if (!existsSync(join(out, 'NOVA', 'nova.exe'))) await import('./copy-nova.mjs');
if (!existsSync(join(profile, 'Default', 'Preferences'))) {
  console.log('Preparando el perfil de prueba (solo la primera vez)…');
  const { nova } = await import('./test/overlay.mjs');
  await (await nova({ profile })).b.close();
}
spawn(join(out, 'nova-overlay.exe'), [`--nova=${join(out, 'NOVA', 'nova.exe')}`, `--data=${profile}`, ...process.argv.slice(2)], { detached: true, stdio: 'ignore' }).unref();
console.log('Abierto. Al cerrar la ventana se cierra todo.');
process.exit(0);
