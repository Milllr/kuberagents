import { loadConfig } from '../../hw/core/config.mjs';
import { claimBeat, sendBeat } from '../../hw/core/heartbeat.mjs';
import { runHook } from '../../hw/core/hook.mjs';
import { Workspace } from '../../hw/core/workspace.mjs';

runHook((input) => {
  const workspace = Workspace.at(input.cwd ?? process.cwd());
  const issue = workspace?.issue;
  if (!issue || workspace.onDefaultBranch) return 0;
  const due = claimBeat(workspace.main, issue, loadConfig(workspace.root).builder.checkpointMinutes);
  if (due) sendBeat({ main: workspace.main, cwd: workspace.root, issue, checkpoint: due.checkpoint });
  return 0;
});
