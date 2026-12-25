// Downloads the WebView2 SDK, Microsoft's official package, and checks its hash.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const VERSION = '1.0.4443.33';
const SHA256 = 'a570cb0767db31c525040c4f889aa32cedbd71ff92d5fc2e0e98b85f9530d44b';
const dir = join(import.meta.dirname, 'third_party', 'webview2');
if (existsSync(join(dir, 'build/native/include/WebView2.h'))) process.exit(0);
const file = Buffer.from(await (await fetch(`https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/${VERSION}/microsoft.web.webview2.${VERSION}.nupkg`)).arrayBuffer());
if (createHash('sha256').update(file).digest('hex') !== SHA256) throw new Error('The WebView2 SDK is not the expected one.');
mkdirSync(dir, { recursive: true });
const zip = join(dir, 'sdk.zip');
writeFileSync(zip, file);
execFileSync(`${process.env.SystemRoot}\\System32\\tar.exe`, ['-xf', zip, '-C', dir, 'build/native', 'LICENSE.txt']);
rmSync(zip);
