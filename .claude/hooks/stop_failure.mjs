import fs from 'node:fs';
import path from 'node:path';
import { resetBeat } from '../../hw/core/heartbeat.mjs';
import { runHook } from '../../hw/core/hook.mjs';
import { spawnDetached } from '../../hw/core/proc.mjs';
import { Workspace } from '../../hw/core/workspace.mjs';

const LIMIT_ERRORS = new Set(['rate_limit', 'billing_error', 'account_on_hold']);

runHook((input) => {
  const workspace = Workspace.at(input.cwd ?? process.cwd());
  if (!workspace) return 0;
  const issue = workspace.issue;
  const events = path.join(workspace.main, '.hw', 'events');
  fs.mkdirSync(events, { recursive: true });
  const record = { at: new Date().toISOString(), error: input.error, details: input.error_details, message: input.last_assistant_message, issue, worker: process.env.HW_WORKER ?? null };
  fs.writeFileSync(path.join(events, `${Date.now()}-${input.session_id ?? 'session'}.json`), JSON.stringify(record));
  if (!issue) return 0;
  resetBeat(workspace.main, issue);
  if (LIMIT_ERRORS.has(input.error) && !process.env.HW_WORKER) {
    spawnDetached(process.execPath, [path.join(workspace.main, 'hw', 'hw.mjs'), 'stall', '--issue', String(issue), '--reason', String(input.error)], { cwd: workspace.root });
  }
  return 0;
});
