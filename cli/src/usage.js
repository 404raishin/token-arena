// Reads local usage through the pinned ccusage. Only the fields listed in
// toRow() ever leave this module.
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ensureNativeBinaryExecutable, resolveCliRuntime } from 'ccusage/src/cli.js';

const run = promisify(execFile);
const LIMIT_MS = 2 * 60 * 1000;
// The server's limit. A longer history keeps its newest rows.
const MAX_ROWS = 5000;

// Some tools name a local model by its file path, which can hold a user name.
// Only the file name is uploaded.
// A backslash, or a / or ~ that follows no letter or digit: C:/, /home, "[pi] /home".
// "openai/gpt-5" is no path.
const isPath = (s) => /\\|(?:^|[^A-Za-z0-9])[/~]/.test(s);
export const publicModel = (s) => (isPath(s) ? s.split(/[\\/]/).filter(Boolean).pop() ?? 'local model' : s);

function toRow(date, tool, m) {
  const row = {
    date,
    tool,
    model: m.modelName,
    inputTokens: m.inputTokens,
    outputTokens: m.outputTokens,
    cacheCreationTokens: m.cacheCreationTokens,
    cacheReadTokens: m.cacheReadTokens,
    costUSD: m.cost,
  };
  // Fail loudly if ccusage changes its output, instead of uploading blanks.
  const missing = Object.keys(row).find((k) => row[k] === undefined || row[k] === null);
  if (missing) throw new Error(`unexpected ccusage output: ${tool} row has no ${missing}`);
  row.model = publicModel(row.model);
  return row;
}

// The native program itself. ccusage's own launcher starts it as a child, which
// would live on when only the launcher is stopped.
function nativeCcusage() {
  const { command, errorMessage } = resolveCliRuntime({ argv: [] });
  const problem = errorMessage ?? ensureNativeBinaryExecutable({ binaryPath: command });
  if (problem) throw new Error(problem.trim());
  return [command];
}

async function runCcusage(timezone, [file, ...first], limitMs) {
  const folder = await mkdtemp(join(tmpdir(), 'token-arena-'));
  try {
    // An empty config replaces the user's own, which could hide days or tools.
    const config = join(folder, 'ccusage.json');
    await writeFile(config, '{}');
    // No --since: every tool's whole history, so the board can show all time.
    const args = [...first, 'daily', '--json', '--by-agent', `--timezone=${timezone}`, '--config', config];
    return await run(file, args, {
      cwd: homedir(),
      env: { ...process.env, DO_NOT_TRACK: '1' },
      maxBuffer: 64 * 1024 * 1024,
      timeout: limitMs,
      killSignal: 'SIGKILL',
      windowsHide: true,
    });
  } catch (err) {
    if (err.killed) throw new Error(`ccusage took longer than ${limitMs / 1000} seconds and was stopped`);
    throw new Error(`ccusage failed: ${err.stderr?.trim().slice(0, 200) || `it ended with ${err.code ?? err.signal}`}`);
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}

// `command` and `limitMs` are there for the tests.
export async function collectRows(timezone, { command = nativeCcusage(), limitMs = LIMIT_MS } = {}) {
  const { stdout, stderr } = await runCcusage(timezone, command, limitMs);
  // Warnings, such as prices that could not be downloaded. They stay here.
  if (stderr.trim()) console.error(stderr.trim());
  const report = JSON.parse(stdout);
  if (!Array.isArray(report.daily)) throw new Error('unexpected ccusage output: no daily list');

  const rows = new Map();
  for (const day of report.daily) {
    if (!Array.isArray(day.agents)) throw new Error('unexpected ccusage output: no per-agent list');
    for (const agent of day.agents) {
      for (const m of agent.modelBreakdowns) {
        const row = toRow(day.period, agent.agent, m);
        const key = JSON.stringify([row.date, row.tool, row.model]);
        const seen = rows.get(key);
        if (!seen) rows.set(key, row);
        else for (const k of Object.keys(row)) if (typeof row[k] === 'number') seen[k] += row[k];
      }
    }
  }
  return [...rows.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_ROWS);
}
