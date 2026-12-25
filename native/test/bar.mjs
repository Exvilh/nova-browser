// The native bar: each button, the tabs, the address, and that it is the only bar.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { cover, nova, screen, sleep, until } from './overlay.mjs';

const pictures = process.argv[2];
const { b } = await nova();
const g = await cover(b);
let failed = 0;
const check = async (what, f) => {
  try { await until(f, { what, timeout: 8000 }); console.log(`ok   ${what}`); }
  catch (e) { failed++; console.log(`FAIL ${what}: ${e.message}; in front: ${await front().catch(() => '?')}; buttons: ${g.log().split('\n').filter((l) => l.startsWith('press')).join(', ')}`); }
};
const ps = (file, ...a) => execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, file), ...a.map(String)], { encoding: 'utf8' }).trim();
const send = (cls, ...a) => ps('send.ps1', '-ProcessId', g.proc.pid, '-Class', cls, '-Do', ...a);
const click = (x, y = 37) => send('NovaGlassInput', 'click', x, y);
const type = (text) => send('NovaField', 'type', '-Text', text);
const picture = (name) => pictures && screen(join(pictures, `${name}.png`), g.engine);

// What the extension knows, asked to the extension.
const worker = await until(async () => (await b.send('Target.getTargets')).targetInfos.find((t) => t.type === 'service_worker' && t.url.includes('pnblcekchopfdnjjogjfgfiobpifdjbb')), { what: 'the extension' });
const { sessionId } = await b.send('Target.attachToTarget', { targetId: worker.targetId, flatten: true });
const ask = async (e) => (await b.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
const tabs = () => ask('chrome.tabs.query({}).then(l => l.map(t => ({ id: t.id, active: t.active, url: t.pendingUrl || t.url })))');
const front = async () => (await tabs()).find((t) => t.active)?.url ?? '';

try {
  screen(join(process.env.TEMP, 'nova-bar.png'), g.engine); // also gives the window its size: 1344 x 852
  await check('the extension is connected', () => ask("chrome.storage.session.get('nativeBar').then(s => s.nativeBar)"));
  await sleep(500); picture('inicio');
  click(672); await sleep(500); picture('escribir');
  type('es.wikipedia.org/wiki/Vidrio');
  await check('an address typed in the bar opens', async () => (await front()).includes('wikipedia.org/wiki/Vidrio'));
  await sleep(2500); picture('una');
  click(672); await sleep(300);
  type('https://example.com/');
  await check('another one, in the same tab', async () => (await front()) === 'https://example.com/' && (await tabs()).length);
  await sleep(1000);
  click(177); await check('back', async () => (await front()).includes('Vidrio'));
  await sleep(1000);
  click(222); await check('forward', async () => (await front()) === 'https://example.com/');
  const n = (await tabs()).length;
  click(1256); await check('new tab', async () => (await tabs()).length === n + 1 && (await front()).includes('newtab'));
  await sleep(1200);
  // Two tabs: 850 px in the middle; the one in front is on the right.
  type('vidrio soplado'); // a new tab is ready for it
  await check('words are searched for', async () => /^https?:/.test(await front()) && /vidrio/.test(await front()));
  await sleep(1500);
  click(420); await check('click on another tab goes to it', async () => (await front()) === 'https://example.com/');
  await sleep(500);
  click(1301); await check('menu opens NOVA', async () => (await front()).includes('hub.html'));
  await sleep(1500); picture('tres');
  send('NovaGlassInput', 'middle', 400, 37); await check('middle click closes a tab', async () => (await tabs()).length === n + 1);
  // With the real pointer, for about 20 seconds.
  const [ups, out, ...where] = ps('top.ps1', '-ProcessId', g.engine).split(' ');
  console.log(`     the pointer went up ${ups} times; the engine's bar came out in ${out} ${where.join(' ')}`);
  await check('there is only one bar', () => Number(ups) > 0 && Number(out) === 0);
  await sleep(300);
  picture('despues');
  if (g.proc.exitCode !== null) throw new Error('the glass ended');
} catch (e) { failed++; console.log(e.stack); }
const odd = g.log().split('\n').filter((l) => /^(message|frame|border):/.test(l));
if (odd.length) console.log(odd.join('\n'));
await g.close(); await b.close();
console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
