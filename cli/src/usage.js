// Reads local usage through the pinned ccusage. Only the fields listed in
// toRow() ever leave this module.
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ccusage = createRequire(import.meta.url).resolve('ccusage/src/cli.js');
const TOOLS = new Set(['claude', 'codex']);

export const SYNC_DAYS = 30;

export function since(timezone, now = new Date()) {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - (SYNC_DAYS - 1));
  return d.toISOString().slice(0, 10);
}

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
  return row;
}

export async function collectRows(timezone) {
  const args = [ccusage, 'daily', '--json', '--by-agent', '--since', since(timezone), '--timezone', timezone];
  const { stdout } = await run(process.execPath, args, {
    // Run from home so a ccusage config in the current folder is not picked up.
    cwd: homedir(),
    env: { ...process.env, DO_NOT_TRACK: '1' },
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  const report = JSON.parse(stdout);
  if (!Array.isArray(report.daily)) throw new Error('unexpected ccusage output: no daily list');

  const rows = new Map();
  for (const day of report.daily) {
    if (!Array.isArray(day.agents)) throw new Error('unexpected ccusage output: no per-agent list');
    for (const agent of day.agents) {
      if (!TOOLS.has(agent.agent)) continue;
      for (const m of agent.modelBreakdowns) {
        const row = toRow(day.period, agent.agent, m);
        const key = JSON.stringify([row.date, row.tool, row.model]);
        const seen = rows.get(key);
        if (!seen) rows.set(key, row);
        else for (const k of Object.keys(row)) if (typeof row[k] === 'number') seen[k] += row[k];
      }
    }
  }
  return [...rows.values()];
}
