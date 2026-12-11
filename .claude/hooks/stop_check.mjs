import { loadConfig } from '../../hw/core/config.mjs';
import { baseRef, git, hasChanges } from '../../hw/core/git.mjs';
import { giveFeedback, runHook } from '../../hw/core/hook.mjs';
import { runShell } from '../../hw/core/proc.mjs';
import { describeLint, lintRepository } from '../../hw/core/rules.mjs';
import { Workspace } from '../../hw/core/workspace.mjs';

function changedSinceBase(root, base) {
  const ahead = git(['rev-list', '--count', `${base}..HEAD`], { cwd: root });
  return hasChanges(root) || (ahead.ok && Number(ahead.out) > 0);
}

runHook((input) => {
  if (input.stop_hook_active) return 0;
  const workspace = Workspace.at(input.cwd ?? process.cwd());
  if (!workspace || workspace.onDefaultBranch) return 0;
  const base = baseRef(workspace.root);
  if (!changedSinceBase(workspace.root, base)) return 0;
  const lint = lintRepository(workspace.root, { base });
  if (lint.problems.length) return giveFeedback(`node hw lint could not run, so the code rules were not checked:\n${describeLint(lint)}\n\nTell your human; hw/config.json belongs to the integrator.`);
  if (lint.violations.length) return giveFeedback(`${describeLint(lint)}\n\nFix these before you stop.`);
  const { quickCheck } = loadConfig(workspace.root);
  if (!quickCheck) return 0;
  const checked = runShell(quickCheck, { cwd: workspace.root, timeout: 170_000 });
  if (checked.ok) return 0;
  const output = checked.out.split('\n').slice(-60).join('\n');
  return giveFeedback(`Quick check failed (${quickCheck}). Fix it before stopping, or explain why it cannot pass:\n${output}`);
});
