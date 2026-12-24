// Everything in dist/NOVA must start on a Windows that has nothing else installed:
// each library a program loads comes with Windows or is in the package. Computers
// with development tools have more, so running NOVA there does not prove it.
import assert from 'node:assert/strict';
import { closeSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { test } from 'node:test';
import { path } from '../tools/lib.mjs';

/** Libraries of a Windows program: { needed: [at start], delayed: [on first use] }. */
function imports(file) {
  const b = readFileSync(file);
  const pe = b.readUInt32LE(0x3c);
  if (b.readUInt16LE(0) !== 0x5a4d || b.readUInt32LE(pe) !== 0x4550) throw new Error(`${file}: not a Windows program`);
  const sections = b.readUInt16LE(pe + 6), optional = pe + 24, table = optional + b.readUInt16LE(pe + 20);
  const directories = optional + (b.readUInt16LE(optional) === 0x20b ? 112 : 96);
  const offset = (rva) => {
    for (let i = 0, s = table; i < sections; i++, s += 40) {
      const start = b.readUInt32LE(s + 12);
      if (rva >= start && rva < start + b.readUInt32LE(s + 16)) return rva - start + b.readUInt32LE(s + 20);
    }
    throw new Error(`${file}: bad address`);
  };
  const read = (directory, size, field) => {
    const names = [];
    const rva = b.readUInt32LE(directories + directory * 8);
    for (let at = rva && offset(rva); at && b.readUInt32LE(at + field); at += size) {
      const name = offset(b.readUInt32LE(at + field));
      names.push(b.toString('latin1', name, b.indexOf(0, name)).toLowerCase());
    }
    return names;
  };
  return { needed: read(1, 20, 12), delayed: read(13, 32, 4) };
}

const isProgram = (file) => {
  const fd = openSync(file, 'r'), head = Buffer.alloc(2);
  try { return readSync(fd, head, 0, 2, 0) === 2 && head.toString('latin1') === 'MZ'; } finally { closeSync(fd); }
};

// Visual C++ libraries are a separate download; the rest of what is used is part of Windows.
const SEPARATE = /^(vcruntime|msvcp|msvcr|concrt|vccorlib|vcomp|mfc|libgcc|libstdc|libwinpthread)/;

test('no program needs libraries that Windows does not bring', () => {
  const root = path('dist', 'NOVA');
  const programs = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).filter(isProgram);
  assert.ok(programs.length >= 3, 'the launcher and the engine were found');
  const packaged = new Set(programs.map((p) => basename(p).toLowerCase()));
  const missing = [];
  for (const program of programs) {
    const { needed, delayed } = imports(program);
    for (const dll of [...needed, ...delayed]) {
      if (SEPARATE.test(dll) && !packaged.has(dll)) missing.push(`${relative(root, program)} needs ${dll}`);
    }
  }
  assert.deepEqual(missing, []);
});
