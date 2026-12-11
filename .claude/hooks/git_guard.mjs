import { defaultBranch } from '../../hw/core/git.mjs';
import { denyTool, runHook } from '../../hw/core/hook.mjs';
import { Workspace } from '../../hw/core/workspace.mjs';

const SEPARATORS = /&&|\|\||;|\||\n/;
const OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
const RULES = ' (team git rules in CLAUDE.md)';

function tokens(part) {
  return part.trim().split(/\s+/).filter(Boolean);
}

function invocation(words, program) {
  const at = words.findIndex((word) => new RegExp(`(^|[\\\\/])${program}(\\.exe)?$`, 'i').test(word));
  return at === -1 ? null : words.slice(at + 1);
}

function gitCommand(words) {
  const rest = invocation(words, 'git');
  if (!rest) return null;
  const globals = [];
  let index = 0;
  while (index < rest.length && rest[index].startsWith('-')) {
    const takesValue = OPTIONS_WITH_VALUE.has(rest[index]);
    globals.push(rest[index], ...(takesValue ? [rest[index + 1]] : []));
    index += takesValue ? 2 : 1;
  }
  return { globals, subcommand: rest[index], args: rest.slice(index + 1) };
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pushRuling(args, onProtectedBranch, protectedNames) {
  const lease = args.some((arg) => arg.startsWith('--force-with-lease'));
  const shortForce = args.some((arg) => /^-[^-]*f/.test(arg));
  const force = shortForce || ['--force', '--mirror', '--delete', '-d'].some((flag) => args.includes(flag)) || args.some((arg) => arg.startsWith('+'));
  if (force && !lease) return 'Force pushes and remote deletes are not allowed. After a rebase use git push --force-with-lease on your own branch';
  const names = protectedNames();
  const targetsProtected = args.some((arg) => names.has(arg) || [...names].some((name) => new RegExp(`(^|:)(refs/heads/)?${escapeRegExp(name)}$`).test(arg)));
  if (targetsProtected) return 'Never push to the default branch. Open a PR with /ship and let the merge queue merge it';
  if (onProtectedBranch()) return 'You are on the default branch. Never push from it';
  return null;
}

function discardsWork(subcommand, args) {
  const everything = args.includes('.') || args.includes(':/');
  if (subcommand === 'checkout') return everything || args.includes('-f') || args.includes('--force');
  if (subcommand === 'restore') return everything && !(args.includes('--staged') && !args.includes('--worktree') && !args.includes('-W'));
  if (subcommand === 'switch') return args.includes('-f') || args.includes('--force') || args.includes('--discard-changes');
  if (subcommand === 'stash') return args[0] === 'drop' || args[0] === 'clear';
  return false;
}

function ruling(part, onProtectedBranch, protectedNames) {
  const words = tokens(part);
  const gh = invocation(words, 'gh');
  if (gh?.[0] === 'pr' && gh[1] === 'merge' && gh.includes('--admin')) return 'gh pr merge --admin bypasses the merge queue and CI. Use gh pr merge --auto --squash';
  if (gh?.[0] === 'repo' && gh[1] === 'delete') return 'Deleting repositories is not allowed';
  const git = gitCommand(words);
  if (!git) return null;
  const { globals, subcommand, args } = git;
  const has = (...flags) => flags.some((flag) => args.includes(flag));
  if (part.includes('--no-verify')) return 'Skipping hooks with --no-verify is not allowed';
  if (globals.some((option) => /core\.hookspath/i.test(option))) return 'Overriding git hooks is not allowed';
  if (discardsWork(subcommand, args)) return 'Discarding local changes or stashes is not allowed. Restore specific files, or commit first';
  switch (subcommand) {
    case 'commit':
      return onProtectedBranch() ? 'Never commit on the default branch. Work happens on a lane branch in a task worktree started with node hw new' : null;
    case 'push':
      return pushRuling(args, onProtectedBranch, protectedNames);
    case 'reset':
      return has('--hard', '--merge', '--keep') ? 'git reset --hard discards work. Stash or commit instead, or ask your human' : null;
    case 'clean':
      return has('-n', '--dry-run') ? null : 'git clean deletes untracked files. Ask your human first';
    case 'rebase':
      return has('-i', '--interactive') ? 'Interactive rebase is not supported here. Use git rebase origin/<default branch>' : null;
    case 'worktree':
      return ['remove', 'prune'].includes(args[0]) ? 'Worktrees are removed by humans with node hw done' : null;
    case 'branch':
      return has('-d', '-D', '--delete') ? 'Branches are deleted by humans with node hw done' : null;
    case 'filter-branch':
    case 'filter-repo':
      return 'History rewriting is not allowed';
    default:
      return null;
  }
}

runHook((input) => {
  const command = input.tool_input?.command ?? '';
  if (!/\b(git|gh)\b/.test(command)) return 0;
  const workspace = Workspace.at(input.cwd ?? process.cwd());
  let names = null;
  const protectedNames = () => {
    names ??= new Set(['main', 'master', ...(workspace ? [defaultBranch(workspace.root)] : [])]);
    return names;
  };
  const onProtectedBranch = () => Boolean(workspace) && protectedNames().has(workspace.branch);
  for (const part of command.split(SEPARATORS)) {
    const reason = ruling(part, onProtectedBranch, protectedNames);
    if (reason) {
      denyTool(`${reason}${RULES}`);
      return 0;
    }
  }
  return 0;
});
