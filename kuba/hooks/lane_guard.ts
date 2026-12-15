import path from 'node:path';
import { denyTool, runHook } from '../core/hook.ts';
import { isInsideRepo, laneDecision, toRepoPath } from '../core/lanes.ts';
import { Workspace } from '../core/workspace.ts';

runHook((input) => {
  const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (!target) return 0;
  const cwd = input.cwd ?? process.cwd();
  const workspace = Workspace.at(cwd);
  if (!workspace) return 0;
  const file = toRepoPath(workspace.root, path.resolve(cwd, target));
  if (!isInsideRepo(file)) return 0;
  const decision = laneDecision(workspace.lanes, { lane: workspace.lane, file, branch: workspace.branch, onDefaultBranch: workspace.onDefaultBranch });
  if (!decision.allow) denyTool(decision.reason);
  return 0;
});
