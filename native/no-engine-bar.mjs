// The engine brings its own bar out when the mouse gets to the top edge, and there NOVA
// has its own. It looks at where the pointer is, also when it has just left the page, so
// covering the edge is not enough. What decides are two distances in its zen mode
// (zen_mode_controller.cc): 6 px from the edge, or 16 with something being dragged, and
// 8 px around its bar. Here they become 0 and -128: no place is near enough. Only numbers change, as in tools/look.mjs, and with
// the same way back to the original files.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PLACES = [
  // UpdateRevealForPoint(cursor, 6), from the pointer.
  { what: 'the edge', code: '488d542448 488b4c2428 41b8[06]000000 e8........ e9........ cc', to: 0 },
  // bounds.set_height(bounds.bottom() + 8)
  { what: 'the bar', code: '8b4304 8b4b0c 01c1 83c1[08] 8d1408 c1fa1f 81c200000080 01c1 0f40ca 31d2 39c1 0f99c2', to: 0x80 },
  // The same with something being dragged, where it is 16 px: over the window, and over a page.
  { what: 'the edge, dragging', code: '41b8[10]000000 e995fdffff', to: 0 },
  { what: 'the edge, dragging from a page', code: '488d542428 4889f1 41b8[10]000000 e8........ ebd0', to: 0 },
];

export function noEngineBar(engine) {
  const dll = join(engine, 'chrome.dll');
  const file = readFileSync(dll);
  const changes = PLACES.map(({ what, code, to }) => {
    const tokens = [...code.replaceAll(' ', '').matchAll(/\[[0-9a-f]{2}\]|\.\.|[0-9a-f]{2}/g)].map((m) => m[0]);
    const bytes = tokens.map((t) => (t === '..' ? -1 : parseInt(t.replace('[', ''), 16)));
    const gap = bytes.indexOf(-1);
    const run = Buffer.from(bytes.slice(0, gap < 0 ? undefined : gap));
    const found = [];
    for (let at = file.indexOf(run); at >= 0; at = file.indexOf(run, at + 1)) if (bytes.every((b, i) => b < 0 || file[at + i] === b)) found.push(at);
    if (found.length !== 1) throw new Error(`the engine's bar would come out: ${what} is in ${found.length} places`);
    const at = found[0] + tokens.findIndex((t) => t[0] === '[');
    return { at, original: Buffer.from([file[at]]), nova: Buffer.from([to]) };
  });
  for (const c of changes) c.nova.copy(file, c.at);
  writeFileSync(dll, file);
  const list = join(engine, 'look', 'chrome.dll.json');
  const look = JSON.parse(readFileSync(list, 'utf8'));
  look.changes.push(...changes.map((c) => ({ at: c.at, original: c.original.toString('base64'), nova: c.nova.toString('base64') })));
  writeFileSync(list, JSON.stringify(look));
  return changes;
}
