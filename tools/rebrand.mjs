// Gives the engine NOVA's name and icon, as its licence requires of a modified
// version. Only resources change: strings, icons and version information. The
// credits, copyright notices and source links of the original stay in place.
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import * as ResEdit from 'resedit';
import * as PELibrary from 'pe-library';
import { lock, path } from './lib.mjs';
import { readPak, writePak } from './pak.mjs';

/** Lines that name the authors rather than the product. */
const CREDIT = /Helium (Authors|contributors|project)|imput|github\.com|©|\(c\)|copyright/i;

export function rebrandText(text) {
  if (!text.includes('Helium') || CREDIT.test(text)) return text;
  // "Helium Authors"-style notices never get here; addresses keep their case.
  return text.replaceAll('Helium', 'NOVA');
}

export function rebrandLocales(dir) {
  let strings = 0;
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.pak'))) {
    const pak = readPak(join(dir, name));
    if (pak.encoding !== 1) throw new Error(`${name}: expected UTF-8`);
    for (const e of pak.entries) {
      if (!e.data.includes('Helium')) continue;
      const before = e.data.toString('utf8');
      const after = rebrandText(before);
      if (after !== before) {
        e.data = Buffer.from(after, 'utf8');
        strings++;
      }
    }
    writePak(join(dir, name), pak);
  }
  return strings;
}

/** Image ids of the product logo, found by hand for this engine version (tools/find-logos.mjs). */
export function rebrandLogos(dir) {
  const logos = JSON.parse(readFileSync(path('branding', 'engine-logos.json'), 'utf8'));
  if (logos.engine !== lock().engine.version) throw new Error('branding/engine-logos.json is for another engine version');
  let count = 0;
  for (const [file, ids] of Object.entries(logos.files)) {
    const pak = readPak(join(dir, file));
    for (const [id, source] of Object.entries(ids)) {
      const entry = pak.entries.find((e) => e.id === Number(id));
      if (!entry) throw new Error(`${file}: resource ${id} is missing; run tools/find-logos.mjs`);
      entry.data = readFileSync(path('branding', source));
      count++;
    }
    writePak(join(dir, file), pak);
  }
  return count;
}

/** The engine rewrites the store's "Add to Chrome" button with its own name. */
export function rebrandStoreButton(dir) {
  const file = join(dir, 'resources.pak');
  const pak = readPak(file);
  const [from, to] = ["CHROME_NAME_REGEX, 'Helium'", "CHROME_NAME_REGEX, 'NOVA'"];
  let count = 0;
  for (const e of pak.entries) {
    if (e.data[0] !== 0x1f || e.data[1] !== 0x8b || e.data.length > 20000) continue;
    const text = gunzipSync(e.data).toString('utf8');
    if (!text.includes(from)) continue;
    e.data = gzipSync(Buffer.from(text.replace(from, to), 'utf8'), { level: 9 });
    count++;
  }
  if (count !== 1) throw new Error(`store button: expected one script, found ${count}`);
  writePak(file, pak);
}

export function rebrandExecutable(file, version) {
  const exe = PELibrary.NtExecutable.from(readFileSync(file), { ignoreCert: true });
  const res = PELibrary.NtExecutableResource.from(exe);
  const icon = ResEdit.Data.IconFile.from(readFileSync(path('branding', 'nova.ico')));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  for (const g of groups) {
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, g.id, g.lang, icon.icons.map((i) => i.data));
  }
  for (const info of ResEdit.Resource.VersionInfo.fromEntries(res.entries)) {
    const [a = 0, b = 0, c = 0, d = 0] = version.split('.').map(Number);
    info.setFileVersion(a, b, c, d);
    info.setProductVersion(a, b, c, d);
    for (const lang of info.getAllLanguagesForStringValues()) {
      const values = info.getStringValues(lang);
      const next = { ProductName: 'NOVA Browser', FileDescription: 'NOVA Browser', CompanyName: 'NOVA Browser contributors' };
      // LegalCopyright keeps the original notice.
      info.setStringValues(lang, Object.fromEntries(Object.entries(next).filter(([k]) => k in values)));
    }
    info.outputToResourceEntries(res.entries);
  }
  res.outputResource(exe);
  writeFileSync(file, Buffer.from(exe.generate()));
}

export function rebrand(dir, version) {
  const strings = rebrandLocales(join(dir, 'locales'));
  const logos = rebrandLogos(dir);
  rebrandStoreButton(dir);
  for (const name of ['chrome.exe', 'chrome_proxy.exe', 'notification_helper.exe']) rebrandExecutable(join(dir, name), version);
  // Not used by NOVA: the engine's own updater, and signatures of files that changed.
  for (const name of ['helium_update_helper.exe', 'chrome.exe.sig']) if (existsSync(join(dir, name))) rmSync(join(dir, name));
  return { strings, logos };
}
