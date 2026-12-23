// Builds the installer so that it does not carry the builder's user folder.
// Rust and C code embed source paths, so crates are kept inside the project,
// and the result is checked before it is called done.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(desktop, 'src-tauri', 'target');
const node = (script, args = []) =>
  execFileSync(process.execPath, [script, ...args], {
    cwd: desktop,
    stdio: 'inherit',
    env: {
      ...process.env,
      CARGO_HOME: join(target, 'cargo-home'),
      RUSTFLAGS: `--remap-path-prefix=${join(desktop, '..')}=token-arena`,
    },
  });

node(join(desktop, 'scripts', 'prepare-ccusage.js'));
node(createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js'), ['build']);

const exe = readFileSync(join(target, 'release', 'token-arena.exe')).toString('latin1').toLowerCase();
const home = homedir().toLowerCase();
const forms = [home, home.replaceAll('\\', '/')];
// Windows strings can also be stored two bytes per character.
if (forms.some((path) => exe.includes(path) || exe.includes([...path].join('\0')))) {
  console.error('The built program contains your user folder path. Do not publish it.');
  process.exit(1);
}
console.log('checked: no user folder path in the program');
