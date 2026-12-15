import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../core/config.ts';
import { baseRef } from '../core/git.ts';
import { giveFeedback, runHook } from '../core/hook.ts';
import { isInsideRepo, toRepoPath } from '../core/lanes.ts';
import { quoteForShell, runShell } from '../core/proc.ts';
import { describeLint, lintFile } from '../core/rules.ts';
import { Workspace } from '../core/workspace.ts';

runHook((input) => {
  const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (!target) return 0;
  const cwd = input.cwd ?? process.cwd();
  const workspace = Workspace.at(cwd);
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
