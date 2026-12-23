// ~/.token-arena/config.json holds the server URL and this member's token.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const configPath = () => join(homedir(), '.token-arena', 'config.json');

export async function readConfig() {
  try {
    return JSON.parse(await readFile(configPath(), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`cannot read ${configPath()}: ${err.message}`);
  }
}

export async function writeConfig(config) {
  await mkdir(dirname(configPath()), { recursive: true, mode: 0o700 });
  await writeFile(configPath(), `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}
