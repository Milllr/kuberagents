import path from 'node:path';
import { denyTool, runHook } from '../../hw/core/hook.mjs';
import { isInsideRepo, laneDecision, toRepoPath } from '../../hw/core/lanes.mjs';
import { Workspace } from '../../hw/core/workspace.mjs';

runHook((input) => {
  const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  const cwd = input.cwd ?? process.cwd();
  const workspace = target ? Workspace.at(cwd) : null;
  if (!workspace) return 0;
  const file = toRepoPath(workspace.root, path.resolve(cwd, target));
  if (!isInsideRepo(file)) return 0;
  const decision = laneDecision(workspace.lanes, { lane: workspace.lane, file, branch: workspace.branch, onDefaultBranch: workspace.onDefaultBranch });
  if (!decision.allow) denyTool(decision.reason);
  return 0;
});
