// Builds the installer so that it does not carry the builder's user folder.
// Rust and C code embed source paths, so crates are kept inside the project,
// and the result is checked before it is called done. The finished installer is
// copied to dist/ under the name the website links to, next to latest.json, which
// tells installed apps where the update is and carries its signature.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_VERSION, DOWNLOAD_URL } from '../../server/src/release.js';

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(desktop, 'src-tauri', 'target');
const { productName, version, plugins } = JSON.parse(readFileSync(join(desktop, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const installer = `Token-Arena-${version}-setup.exe`;
if (APP_VERSION !== version || basename(DOWNLOAD_URL) !== installer) {
  console.error(`This is version ${version}, but server/src/release.js links to ${basename(DOWNLOAD_URL)} (${APP_VERSION}).`);
  process.exit(1);
}
// Installed apps only accept updates signed with this key. It is not in the repo.
const signingKey = process.env.TAURI_SIGNING_PRIVATE_KEY ?? join(homedir(), '.tauri', 'token-arena.key');
if (!process.env.TAURI_SIGNING_PRIVATE_KEY && !existsSync(signingKey)) {
  console.error(`The update signing key is missing: ${signingKey}. Restore it from its backup.`);
  process.exit(1);
}

const node = (script, args = []) =>
  execFileSync(process.execPath, [script, ...args], {
    cwd: desktop,
    stdio: 'inherit',
    env: {
      ...process.env,
      TAURI_SIGNING_PRIVATE_KEY: signingKey,
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? '',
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

const dist = join(desktop, '..', 'dist');
mkdirSync(dist, { recursive: true });
const built = join(target, 'release', 'bundle', 'nsis', `${productName}_${version}_x64-setup.exe`);
const signature = readFileSync(`${built}.sig`, 'utf8').trim();
// The key's number, in bytes 2 to 10 of the second line of both files.
const keyNumber = (file) =>
  Buffer.from(Buffer.from(file, 'base64').toString().split('\n')[1], 'base64').subarray(2, 10).toString('hex');
if (keyNumber(signature) !== keyNumber(plugins.updater.pubkey)) {
  console.error('The update was signed with another key than the one in tauri.conf.json. Apps would refuse it.');
  process.exit(1);
}
copyFileSync(built, join(dist, installer));
const manifest = { version, platforms: { 'windows-x86_64': { signature, url: DOWNLOAD_URL } } };
writeFileSync(join(dist, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`publish both: ${join(dist, installer)} and ${join(dist, 'latest.json')}`);
