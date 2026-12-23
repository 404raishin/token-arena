// Copies the pinned ccusage executable and its MIT notice next to the Tauri
// project, under the name Tauri expects for a bundled binary.
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri', 'binaries');
const require = createRequire(import.meta.url);
const exe = require.resolve('@ccusage/ccusage-win32-x64/bin/ccusage.exe');
const license = join(dirname(require.resolve('ccusage/package.json')), 'LICENSE');

mkdirSync(out, { recursive: true });
copyFileSync(exe, join(out, 'ccusage-x86_64-pc-windows-msvc.exe'));
copyFileSync(license, join(out, 'ccusage-LICENSE.txt'));
