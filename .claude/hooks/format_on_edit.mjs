// PostToolUse hook for Edit and Write. Runs the formatter from hw/config.json on the edited file,
// so every agent produces the same formatting and diffs stay small. Never blocks.
import path from 'node:path';
import { fileExists, loadConfig, readStdinJSON, repoRoot, runShell, toRel } from '../../hw/lib.mjs';

try {
  const input = readStdinJSON();
  const file = input.tool_input && (input.tool_input.file_path || input.tool_input.notebook_path);
  const cwd = input.cwd || process.cwd();
  const root = repoRoot(cwd);
  if (!file || !root) process.exit(0);
  const abs = path.resolve(cwd, file);
  const rel = toRel(root, abs);
  if (rel.startsWith('..') || !fileExists(abs)) process.exit(0);
  const { format } = loadConfig(root);
  if (!format) process.exit(0);
  runShell(format.replaceAll('{file}', `"${rel}"`), { cwd: root, timeout: 25000 });
} catch {
  // formatting is best effort
}
process.exit(0);
