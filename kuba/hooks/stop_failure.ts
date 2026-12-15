import fs from 'node:fs';
import path from 'node:path';
import { removeFile, staleFiles } from '../core/files.ts';
import { resetBeat } from '../core/heartbeat.ts';
import { runHook } from '../core/hook.ts';
import { spawnDetached } from '../core/proc.ts';
import { Workspace } from '../core/workspace.ts';

const LIMIT_ERRORS = new Set(['rate_limit', 'billing_error', 'account_on_hold']);
const EVENTS_KEPT = 50;
const EVENT_DAYS = 14;

function recordEvent(folder: string, name: string, record: object): void {
  try {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, name), JSON.stringify(record));
  } catch {
    return;
  }
  for (const old of staleFiles(folder, { keep: EVENTS_KEPT, maxAgeMs: EVENT_DAYS * 24 * 3600e3 })) removeFile(old);
}

runHook((input) => {
  const workspace = Workspace.at(input.cwd ?? process.cwd());
  if (!workspace) return 0;
  const issue = workspace.issue;
  if (issue) {
    resetBeat(workspace.main, issue);
    if (LIMIT_ERRORS.has(input.error ?? '') && !process.env.KUBA_WORKER) {
      spawnDetached(process.execPath, [path.join(workspace.main, 'kuba', 'kuba.ts'), 'stall', '--issue', String(issue), '--reason', String(input.error)], { cwd: workspace.root });
    }
  }
  const record = { at: new Date().toISOString(), error: input.error, details: input.error_details, message: input.last_assistant_message, issue, worker: process.env.KUBA_WORKER ?? null };
  recordEvent(path.join(workspace.main, '.kuba', 'events'), `${Date.now()}-${input.session_id ?? 'session'}.json`, record);
  return 0;
});
