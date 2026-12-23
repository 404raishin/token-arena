// Copies the pinned ccusage executable, its MIT notice and the Visual C++
// runtime it needs next to the Tauri project, for bundling.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri', 'binaries');
const require = createRequire(import.meta.url);
const exe = require.resolve('@ccusage/ccusage-win32-x64/bin/ccusage.exe');
const license = join(dirname(require.resolve('ccusage/package.json')), 'LICENSE');

// ccusage.exe links the runtime dynamically, and a clean PC may not have it.
// Microsoft allows shipping the redistributable copy next to the program.
function vcRuntime() {
  const vswhere = join(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  const args = ['-latest', '-products', '*', '-property', 'installationPath'];
  const redist = join(execFileSync(vswhere, args, { encoding: 'utf8' }).trim(), 'VC', 'Redist', 'MSVC');
  for (const version of readdirSync(redist).sort().reverse()) {
    const x64 = join(redist, version, 'x64');
    if (!existsSync(x64)) continue;
    for (const folder of readdirSync(x64).filter((name) => name.endsWith('.CRT'))) {
      const dll = join(x64, folder, 'vcruntime140.dll');
      if (existsSync(dll)) return dll;
    }
  }
  throw new Error('vcruntime140.dll not found: install the C++ build tools');
}

mkdirSync(out, { recursive: true });
copyFileSync(vcRuntime(), join(out, 'vcruntime140.dll'));
copyFileSync(exe, join(out, 'ccusage-x86_64-pc-windows-msvc.exe'));
copyFileSync(license, join(out, 'ccusage-LICENSE.txt'));
