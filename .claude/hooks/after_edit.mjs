import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../../hw/core/config.mjs';
import { baseRef } from '../../hw/core/git.mjs';
import { giveFeedback, runHook } from '../../hw/core/hook.mjs';
import { isInsideRepo, toRepoPath } from '../../hw/core/lanes.mjs';
import { quoteForShell, runShell } from '../../hw/core/proc.mjs';
import { describeLint, lintFile } from '../../hw/core/rules.mjs';
import { Workspace } from '../../hw/core/workspace.mjs';

runHook((input) => {
  const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  const cwd = input.cwd ?? process.cwd();
  const workspace = target ? Workspace.at(cwd) : null;
  if (!workspace) return 0;
  const absolute = path.resolve(cwd, target);
  const file = toRepoPath(workspace.root, absolute);
  if (!isInsideRepo(file) || !fs.existsSync(absolute)) return 0;
  const { format } = loadConfig(workspace.root);
  if (format) runShell(format.replaceAll('{file}', () => quoteForShell(`./${file}`)), { cwd: workspace.root, timeout: 25_000 });
  const violations = lintFile(workspace.root, file, baseRef(workspace.root));
  if (!violations.length) return 0;
  return giveFeedback(describeLint({ problems: [], violations, checked: 1 }));
});
