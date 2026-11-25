// Stop hook. Before an agent may say it is done, run the quick check from hw/config.json.
// If it fails, exit 2 so Claude keeps working and sees the failure output.
// Only blocks once per stop attempt (stop_hook_active), so it can never loop forever.
import { currentBranch, defaultBranch, git, loadConfig, readStdinJSON, repoRoot, runShell } from '../../hw/lib.mjs';

try {
  const input = readStdinJSON();
  if (input.stop_hook_active) process.exit(0);
  const root = repoRoot(input.cwd || process.cwd());
  if (!root) process.exit(0);
  const { quickCheck } = loadConfig(root);
  if (!quickCheck) process.exit(0);
  if (['main', 'master'].includes(currentBranch(root))) process.exit(0);

  const dirty = git(['status', '--porcelain'], root);
  const ahead = git(['rev-list', '--count', `origin/${defaultBranch(root)}..HEAD`], root);
  const changed = (dirty.ok && dirty.out) || (ahead.ok && Number(ahead.out) > 0);
  if (!changed) process.exit(0);

  const res = runShell(quickCheck, { cwd: root, timeout: 170000 });
  if (!res.ok) {
    const tail = res.out.split('\n').slice(-60).join('\n');
    process.stderr.write(`Quick check failed (${quickCheck}). Fix it before stopping, or explain why it cannot pass:\n${tail}\n`);
    process.exit(2);
  }
} catch {
  // never trap a session because the check runner itself broke
}
process.exit(0);
