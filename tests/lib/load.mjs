// Loads a TypeScript module of the project into Node.
import { build } from 'esbuild';
import { path } from '../../tools/lib.mjs';

export async function load(...file) {
  const { outputFiles } = await build({
    entryPoints: [path(...file)], bundle: true, format: 'esm', platform: 'neutral', write: false,
    jsx: 'automatic', jsxImportSource: 'preact', mainFields: ['module', 'main'],
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
}
