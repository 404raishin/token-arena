// A systemd user timer that runs `sync`. Nothing outside the user's own
// ~/.config/systemd/user is touched.
import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const TIMER = 'token-arena.timer';

// Where the user moved a tool's logs. A timer does not see the shell's
// variables, so the ones ccusage reads are written into the service.
const LOG_FOLDERS =
  /^(XDG_(CACHE|CONFIG|DATA)_HOME|(CDSH|CODEX|COPILOT|GROK|HERMES|ZCODE)_HOME|CLAUDE_CONFIG_DIR|(AMP|ANTIGRAVITY|CLINE|CODEBUFF|GEMINI|KILO|KIMI|OPENCODE|QWEN)_DATA_DIR|DROID_SESSIONS_DIR|GOOSE_PATH_ROOT|OPENCLAW_DIR|PI_AGENT_DIR|ORCA_USER_DATA_PATH|COPILOT_OTEL_FILE_EXPORTER_PATH)$/;

const folder = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd', 'user');
const files = () => ['token-arena.service', TIMER].map((name) => join(folder(), name));

function quote(text) {
  if (/[\r\n]/.test(text)) throw new Error('a path or variable holds a line break');
  return `"${text.replace(/[\\"]/g, '\\$&').replaceAll('%', '%%')}"`;
}

function service(script) {
  const variables = Object.entries(process.env).filter(([name, value]) => value && LOG_FOLDERS.test(name));
  // In ExecStart, unlike in Environment, a $ starts a variable.
  const command = [process.execPath, script].map((path) => quote(path).replaceAll('$', '$$$$'));
  return `[Unit]
Description=Token Arena sync

[Service]
Type=oneshot
${variables.map(([name, value]) => `Environment=${quote(`${name}=${value}`)}\n`).join('')}ExecStart=${command.join(' ')} sync --if-changed
Nice=19
IOSchedulingClass=idle
TimeoutStartSec=10min
`;
}

// Each computer keeps its own delay, so a group does not sync all at once.
const timer = `[Unit]
Description=Token Arena sync every 15 minutes

[Timer]
OnCalendar=*:0/15
RandomizedDelaySec=10min
FixedRandomDelay=true

[Install]
WantedBy=timers.target
`;

async function systemctl(...args) {
  if (process.platform !== 'linux') throw new Error('autosync needs Linux. On Windows the desktop app syncs by itself');
  try {
    await run('systemctl', ['--user', ...args]);
  } catch (err) {
    const why = err.code === 'ENOENT' ? 'systemd was not found' : err.stderr?.trim().slice(0, 200) || err.message;
    throw new Error(`cannot set the timer: ${why}\nWithout systemd, let cron run \`sync --if-changed\` every 15 minutes`);
  }
}

// Whether the timer also runs while the user is logged out.
export async function autosyncOn(script) {
  // Fails here, before any file is written, where there is no systemd.
  await systemctl('daemon-reload');
  await mkdir(folder(), { recursive: true });
  const [serviceFile, timerFile] = files();
  await writeFile(serviceFile, service(script));
  await writeFile(timerFile, timer);
  await systemctl('daemon-reload');
  await systemctl('enable', TIMER);
  await systemctl('restart', TIMER);
  const { stdout } = await run('loginctl', ['show-user', userInfo().username, '--property=Linger']).catch(() => ({ stdout: '' }));
  return stdout.trim() === 'Linger=yes';
}

export async function autosyncOff() {
  await systemctl('disable', '--now', TIMER).catch((err) => {
    // Never switched on.
    if (!/does not exist|not loaded|No such file/i.test(err.message)) throw err;
  });
  for (const file of files()) await rm(file, { force: true });
  await systemctl('daemon-reload');
}
