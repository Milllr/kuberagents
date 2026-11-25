// PreToolUse hook for Edit, Write and NotebookEdit.
// Blocks edits outside the session's lane so parallel agents never clobber each other.
// Lane comes from HW_LANE, or from the branch prefix (web/12_login -> web).
import path from 'node:path';
import { currentBranch, laneDecision, laneFromBranch, loadLanes, readStdinJSON, repoRoot, toRel } from '../../hw/lib.mjs';

const input = readStdinJSON();
const toolInput = input.tool_input || {};
const target = toolInput.file_path || toolInput.notebook_path;
const cwd = input.cwd || process.cwd();

function done(decision, reason) {
  if (decision === 'deny') {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: reason,
        },
      }),
    );
  }
  process.exit(0);
}

try {
  if (!target) done('allow');
  const root = repoRoot(cwd);
  if (!root) done('allow');
  const abs = path.resolve(cwd, target);
  const rel = toRel(root, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) done('allow'); // outside this checkout
  const lanes = loadLanes(root);
  const branch = currentBranch(root);
  const lane = process.env.HW_LANE || laneFromBranch(branch, lanes);
  const d = laneDecision(lanes, lane, rel, branch);
  done(d.allow ? 'allow' : 'deny', d.reason);
} catch {
  done('allow'); // never break a session because the guard itself failed; CI lane check is the backstop
}
