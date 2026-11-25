// StopFailure hook: runs when a turn ends on an API error, such as hitting a usage limit.
// It records the event for the builder, and when a teammate's own session dies on a limit it marks
// their issue as stalled, so the builder takes it over after a short grace period.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { currentBranch, issueFromBranch, mainCheckout, readStdinJSON, repoRoot } from '../../hw/lib.mjs';

try {
  const input = readStdinJSON();
  const cwd = input.cwd || process.cwd();
  const root = repoRoot(cwd);
  if (!root) process.exit(0);
  const main = mainCheckout(root) || root;
  const branch = currentBranch(root);
  const issue = Number(process.env.HW_ISSUE) || issueFromBranch(branch);
  const dir = path.join(main, '.hw', 'events');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${Date.now()}-${input.session_id || 'session'}.json`),
    JSON.stringify({ at: new Date().toISOString(), error: input.error, details: input.error_details, message: input.last_assistant_message, issue, worker: process.env.HW_WORKER || null }),
  );
  // Make the next sign of life send a heartbeat right away, which clears a stall if the session recovers.
  if (issue) {
    fs.mkdirSync(path.join(main, '.hw', 'hb'), { recursive: true });
    fs.writeFileSync(path.join(main, '.hw', 'hb', `${issue}.json`), JSON.stringify({ beat: 0, checkpoint: 0 }));
  }
  const limited = ['rate_limit', 'billing_error', 'account_on_hold'].includes(input.error);
  if (limited && issue && !process.env.HW_WORKER) {
    const child = spawn(process.execPath, [path.join(main, 'hw', 'hw.mjs'), 'stall', '--issue', String(issue), '--reason', String(input.error)], {
      cwd: root,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  }
} catch {
  // logging only
}
process.exit(0);
