// PreToolUse hook for Bash (and PowerShell). Blocks git and gh commands that break the team workflow:
// committing or pushing to main, force pushes, history wiping commands, interactive rebases,
// skipping hooks, and admin merges that bypass the merge queue.
import { currentBranch, readStdinJSON, repoRoot } from '../../hw/lib.mjs';

const input = readStdinJSON();
const command = (input.tool_input && input.tool_input.command) || '';
const cwd = input.cwd || process.cwd();

function deny(reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: `${reason} (team git rules in CLAUDE.md)`,
      },
    }),
  );
  process.exit(0);
}

if (!/\b(git|gh)\b/.test(command)) process.exit(0);

const MAIN = ['main', 'master'];
let branch = null;
const getBranch = () => {
  if (branch === null) {
    const root = repoRoot(cwd);
    branch = root ? currentBranch(root) : '';
  }
  return branch;
};

// Split on shell separators; good enough for the commands agents actually run.
const parts = command
  .split(/&&|\|\||;|\||\n/)
  .map((s) => s.trim())
  .filter(Boolean);

for (const part of parts) {
  const words = part.split(/\s+/);
  const i = words.findIndex((w) => w === 'git' || w.endsWith('/git') || w.endsWith('\\git') || w === 'git.exe');
  const j = words.findIndex((w) => w === 'gh' || w === 'gh.exe');

  if (j !== -1) {
    const rest = words.slice(j + 1);
    if (rest[0] === 'pr' && rest[1] === 'merge' && rest.includes('--admin')) {
      deny('gh pr merge --admin bypasses the merge queue and CI. Use gh pr merge --auto --squash');
    }
    if (rest[0] === 'repo' && rest[1] === 'delete') deny('Deleting repositories is not allowed');
  }

  if (i === -1) continue;
  // Drop global options such as -C <dir> or -c key=value before the subcommand.
  let k = i + 1;
  while (k < words.length && words[k].startsWith('-')) {
    if (words[k] === '-C' || words[k] === '-c') k += 2;
    else k += 1;
  }
  const sub = words[k];
  const args = words.slice(k + 1);
  const has = (...flags) => flags.some((f) => args.includes(f));

  if (part.includes('--no-verify')) deny('Skipping hooks with --no-verify is not allowed');

  switch (sub) {
    case 'commit':
      if (MAIN.includes(getBranch())) {
        deny('Never commit on main. Work happens on a lane branch in a task worktree started with hw new');
      }
      break;
    case 'push': {
      const forceLease = args.some((a) => a.startsWith('--force-with-lease'));
      const force = has('--force', '-f', '--mirror', '--delete', '-d') || args.some((a) => a.startsWith('+'));
      if (force && !forceLease) deny('Force pushes and remote deletes are not allowed. After a rebase use git push --force-with-lease on your own branch');
      const targetsMain = args.some((a) => MAIN.includes(a) || /(^|:)(refs\/heads\/)?(main|master)$/.test(a));
      if (targetsMain) deny('Never push to main. Open a PR with /ship and let the merge queue merge it');
      if (MAIN.includes(getBranch())) deny('You are on main. Never push from main');
      break;
    }
    case 'reset':
      if (has('--hard', '--merge', '--keep')) deny('git reset --hard discards work. Stash or commit instead, or ask your human');
      break;
    case 'clean':
      deny('git clean deletes untracked files. Ask your human first');
      break;
    case 'checkout':
    case 'restore':
      if (args.includes('.') || (args.includes('--') && args[args.indexOf('--') + 1] === '.')) {
        deny('Discarding all local changes is not allowed. Restore specific files instead');
      }
      break;
    case 'rebase':
      if (has('-i', '--interactive')) deny('Interactive rebase is not supported here. Use git rebase origin/main');
      break;
    case 'worktree':
      if (args[0] === 'remove' || args[0] === 'prune') deny('Worktrees are removed by humans with hw done');
      break;
    case 'branch':
      if (has('-D', '-d', '--delete')) deny('Branches are deleted by humans with hw done');
      break;
    case 'filter-branch':
    case 'filter-repo':
      deny('History rewriting is not allowed');
      break;
    default:
      break;
  }
}

process.exit(0);
