import { loadConfig } from '../core/config.ts';
import { claimBeat, sendBeat } from '../core/heartbeat.ts';
import { runHook } from '../core/hook.ts';
import { Workspace } from '../core/workspace.ts';

runHook((input) => {
  const workspace = Workspace.at(input.cwd ?? process.cwd());
  const issue = workspace?.issue;
  if (!issue || workspace.onDefaultBranch) return 0;
  const due = claimBeat(workspace.main, issue, loadConfig(workspace.root).builder.checkpointMinutes);
  if (due) sendBeat({ main: workspace.main, cwd: workspace.root, issue, checkpoint: due.checkpoint });
  return 0;
});
