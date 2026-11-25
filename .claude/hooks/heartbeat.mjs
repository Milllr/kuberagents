// PostToolUse and UserPromptSubmit hook. Tells the team (and the builder) this task is alive, and pushes
// checkpoint commits so nothing is lost if this laptop dies or its owner runs out of usage.
// It must be fast: it only checks timestamps, and hands any network work to a detached process.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { currentBranch, issueFromBranch, loadConfig, mainCheckout, readStdinJSON, repoRoot } from '../../hw/lib.mjs';

try {
  const input = readStdinJSON();
  const cwd = input.cwd || process.cwd();
  const root = repoRoot(cwd);
  if (!root) process.exit(0);
  const branch = currentBranch(root);
  const issue = Number(process.env.HW_ISSUE) || issueFromBranch(branch);
  if (!issue || ['main', 'master'].includes(branch)) process.exit(0);
  const main = mainCheckout(root) || root;
  const dir = path.join(main, '.hw', 'hb');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${issue}.json`);
  let last = { beat: 0, checkpoint: 0 };
  try {
    last = { ...last, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch {
    // first beat
  }
  const now = Date.now();
  const cpMinutes = (loadConfig(root).builder || {}).checkpointMinutes ?? 10;
  const beat = now - last.beat > 5 * 60e3;
  const checkpoint = cpMinutes > 0 && now - last.checkpoint > cpMinutes * 60e3;
  if (!beat && !checkpoint) process.exit(0);
  fs.writeFileSync(file, JSON.stringify({ beat: beat ? now : last.beat, checkpoint: checkpoint ? now : last.checkpoint }));
  const args = [path.join(main, 'hw', 'hw.mjs'), 'heartbeat', '--issue', String(issue)];
  if (checkpoint) args.push('--checkpoint');
  const child = spawn(process.execPath, args, { cwd: root, detached: true, stdio: 'ignore', windowsHide: true, env: process.env });
  child.unref();
} catch {
  // never slow down or break a session
}
process.exit(0);
