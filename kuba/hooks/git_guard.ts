import os from 'node:os';
import path from 'node:path';
import { defaultBranch } from '../core/git.ts';
import { denyTool, runHook } from '../core/hook.ts';
import { Workspace } from '../core/workspace.ts';

const OPERATORS = ['&&', '||', ';', '|', '&', '(', ')', '\n'];
const OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env']);
const COMMIT_VALUE_LETTERS = 'mFCct';
const COMMIT_OPTIONAL_VALUE_LETTERS = 'uS';
const HEREDOC = /(?<!<)<<(?!<)-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/;
const SUBSTITUTION_TEXT = /\$\([^()]*\)|`[^`]*`/g;
const SHELL = /^(?:.*[\\/])?(?:bash|sh|zsh|dash|ksh|pwsh|powershell|cmd)(?:\.exe)?$/i;
const SHELL_COMMAND_FLAG = /^(?:-[A-Za-z]*c|-command|\/c)$/i;
const NODE = /^(?:.*[\\/])?node(?:\.exe)?$/i;
const KUBA = /(?:^|[\\/])kuba(?:[\\/](?:index\.js|kuba\.ts)?)?$/i;
const DIRECTORY_CHANGES = new Set(['cd', 'pushd', 'Set-Location', 'sl']);
const COMMAND_PREFIXES = new Set(['sudo', 'env', 'exec', 'command', 'nohup', 'time', 'nice', 'xargs']);
const UNKNOWN_TEXT = '$_';
const HOOK_SKIPPING_ENV = /^(?:HUSKY=0|LEFTHOOK=0|SKIP=|GIT_CONFIG_PARAMETERS=|GIT_CONFIG_COUNT=)/;
const EVERYTHING = new Set(['.', './', ':/', ':/:', '*', ':(top)']);
const PUSH_EVERYTHING = ['--all', '--mirror', '--branches', '--prune'];
const FORCE_CLUSTER = /^-[A-Za-z]*[df][A-Za-z]*$/;
const CONFIG_READS = /^(?:--get|--get-all|--get-regexp|--list|-l|get|list)$/;
const MAX_DEPTH = 4;
const RULES = ' (team git rules in AGENTS.md)';

type Dialect = { escape: string; doubleQuoteEscapes: string | null; substitution: RegExp; subshells?: boolean; blockComments?: boolean; noComments?: boolean };

type Segment = { words: string[] } | { scope: '(' | ')' };

type GitInvocation = { environment: string[]; globals: string[]; subcommand: string | undefined; args: string[] };

type Target = { protectedNames: () => Set<string>; onProtectedBranch: () => boolean };

type Place = { cwd: string; target: (directory: string) => Target };

const BASH: Dialect = { escape: '\\', doubleQuoteEscapes: '$`"\\\n', substitution: /\$\(([^()]*)\)|`([^`]*)`/, subshells: true };
const POWERSHELL: Dialect = { escape: '`', doubleQuoteEscapes: null, substitution: /\$\(([^()]*)\)/, blockComments: true };
const CMD: Dialect = { escape: '^', doubleQuoteEscapes: '', substitution: /(?!)/, noComments: true };

function commandWord(words: readonly string[]): string | undefined {
  return words.find((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) && !COMMAND_PREFIXES.has(word) && !word.startsWith('-'));
}

function feedsShell(line: string): boolean {
  const pieces = line.replace(HEREDOC, ' ').split(/\$\(|`/);
  return pieces.some((piece) => segments(piece, BASH).some((segment) => 'words' in segment && SHELL.test(commandWord(segment.words) ?? '')));
}

function withoutHeredocBodies(command: string): string {
  const kept: string[] = [];
  let body: { terminator: string; expands: boolean; runs: boolean } | null = null;
  for (const line of command.split('\n')) {
    if (body) {
      if (line.trim() === body.terminator) body = null;
      else if (body.runs) kept.push(line);
      else if (body.expands) kept.push(...(line.match(SUBSTITUTION_TEXT) ?? []));
      continue;
    }
    const opener = HEREDOC.exec(line);
    kept.push(opener ? line.replace(HEREDOC, ' ') : line);
    body = opener ? { terminator: opener[2] ?? '', expands: !opener[1], runs: feedsShell(line) } : null;
  }
  return kept.join('\n');
}

function substitutions(command: string, dialect: Dialect): { rest: string; inner: string[] } {
  const inner: string[] = [];
  let rest = command;
  for (let match = dialect.substitution.exec(rest); match; match = dialect.substitution.exec(rest)) {
    inner.push(match[1] ?? match[2] ?? '');
    rest = `${rest.slice(0, match.index)}${UNKNOWN_TEXT}${rest.slice(match.index + match[0].length)}`;
  }
  return { rest, inner };
}

function segments(command: string, dialect: Dialect): Segment[] {
  const found: Segment[] = [];
  let words: string[] = [];
  let word = '';
  let inWord = false;
  let quote: string | null = null;
  const endWord = () => {
    if (inWord) words.push(word);
    word = '';
    inWord = false;
  };
  const endSegment = () => {
    endWord();
    if (words.length) found.push({ words });
    words = [];
  };
  for (let index = 0; index < command.length; index++) {
    const character = command[index] ?? '';
    const next = command[index + 1];
    if (quote === "'") {
      if (character === "'") quote = null;
      else word += character;
    } else if (quote === '"') {
      const escapes = character === dialect.escape && next !== undefined && (dialect.doubleQuoteEscapes === null || dialect.doubleQuoteEscapes.includes(next));
      if (character === '"') quote = null;
      else if (escapes) word += next === '\n' ? '' : next;
      else word += character;
      if (escapes) index += 1;
    } else if (character === dialect.escape && (next === '\n' || (next === '\r' && command[index + 2] === '\n'))) {
      index += next === '\n' ? 1 : 2;
    } else if (character === dialect.escape && next !== undefined) {
      word += next;
      index += 1;
      inWord = true;
    } else if (character === "'" || character === '"') {
      quote = character;
      inWord = true;
    } else if (dialect.blockComments && character === '<' && next === '#') {
      endWord();
      const close = command.indexOf('#>', index + 2);
      index = close === -1 ? command.length : close + 1;
    } else if (character === '#' && !inWord && !dialect.noComments) {
      const lineEnd = command.indexOf('\n', index);
      index = (lineEnd === -1 ? command.length : lineEnd) - 1;
    } else if (character !== '\n' && /\s/.test(character)) {
      endWord();
    } else {
      const operator = OPERATORS.find((candidate) => command.startsWith(candidate, index));
      if (operator) {
        endSegment();
        if (operator === '(' || operator === ')') found.push({ scope: operator });
        index += operator.length - 1;
      } else {
        word += character;
        inWord = true;
      }
    }
  }
  endSegment();
  return found;
}

function nestedCommands(words: readonly string[], dialect: Dialect): { command: string; dialect: Dialect }[] {
  const nested: { command: string; dialect: Dialect }[] = [];
  for (const [index, word] of words.entries()) {
    if (word === 'eval') nested.push({ command: words.slice(index + 1).join(' '), dialect });
    if (/^(?:iex|Invoke-Expression)$/i.test(word)) nested.push({ command: words.slice(index + 1).join(' '), dialect: POWERSHELL });
    if (!SHELL.test(word)) continue;
    const flag = words.findIndex((arg, at) => at > index && SHELL_COMMAND_FLAG.test(arg));
    if (flag === -1) continue;
    const shell = path.basename(word).toLowerCase().replace(/\.exe$/, '');
    const inner = shell === 'cmd' ? CMD : ['pwsh', 'powershell'].includes(shell) ? POWERSHELL : BASH;
    nested.push({ command: words.slice(flag + 1).join(' '), dialect: inner });
  }
  return nested;
}

function invocationAt(words: readonly string[], program: string): number {
  return words.findIndex((word) => new RegExp(`(^|[\\\\/])${program}(\\.exe)?$`, 'i').test(word));
}

function invocation(words: readonly string[], program: string): string[] | null {
  const at = invocationAt(words, program);
  return at === -1 ? null : words.slice(at + 1);
}

function gitCommand(words: readonly string[]): GitInvocation | null {
  const at = invocationAt(words, 'git');
  if (at === -1) return null;
  const rest = words.slice(at + 1);
  const globals: string[] = [];
  let index = 0;
  for (let option = rest[index]; option?.startsWith('-'); option = rest[index]) {
    const takesValue = OPTIONS_WITH_VALUE.has(option);
    globals.push(option, ...(takesValue ? [rest[index + 1] ?? ''] : []));
    index += takesValue ? 2 : 1;
  }
  return { environment: words.slice(0, at), globals, subcommand: rest[index], args: rest.slice(index + 1) };
}

function optionMatches(arg: string, option: string): boolean {
  if (!option.startsWith('--')) return arg === option;
  const name = arg.split('=')[0] ?? '';
  const shortest = Math.min(option.startsWith('--no-') ? 6 : 4, option.length);
  return name.length >= shortest && option.startsWith(name);
}

function hasOption(args: readonly string[], ...options: string[]): boolean {
  return args.some((arg) => options.some((option) => optionMatches(arg, option)));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function commitSkipsHooks(args: readonly string[]): boolean {
  for (let index = 0; index < args.length; index++) {
    const cluster = /^-([A-Za-z]+)$/.exec(args[index] ?? '')?.[1];
    if (!cluster) continue;
    for (const [position, letter] of [...cluster].entries()) {
      if (letter === 'n') return true;
      if (COMMIT_OPTIONAL_VALUE_LETTERS.includes(letter)) break;
      if (COMMIT_VALUE_LETTERS.includes(letter)) {
        if (position === cluster.length - 1) index += 1;
        break;
      }
    }
  }
  return false;
}

function pushRuling(args: readonly string[], target: Target): string | null {
  if (hasOption(args, ...PUSH_EVERYTHING)) return 'Pushing every branch, or pruning remote branches, is not allowed. Push one branch at a time: git push -u origin HEAD';
  const forced = hasOption(args, '--force', '--delete') || args.some((arg) => FORCE_CLUSTER.test(arg) || /^[+:]/.test(arg));
  if (forced) return 'Force pushes and remote deletes are not allowed. After a rebase use git push --force-with-lease on your own branch';
  const names = target.protectedNames();
  const targetsProtected = args.some((arg) => names.has(arg) || [...names].some((name) => new RegExp(`(^|:)(refs/)?(heads/)?${escapeRegExp(name)}$`).test(arg)));
  if (targetsProtected) return 'Never push to the default branch. Open a PR with /ship and let the merge queue merge it';
  if (target.onProtectedBranch()) return 'You are on the default branch. Never push from it';
  return null;
}

function discardsWork(subcommand: string | undefined, args: readonly string[]): boolean {
  const has = (...options: string[]) => hasOption(args, ...options);
  const everything = args.some((arg) => EVERYTHING.has(arg));
  switch (subcommand) {
    case 'checkout':
      return everything || has('-f', '--force');
    case 'restore':
      return everything && (has('--worktree', '-W') || !has('--staged', '-S'));
    case 'switch':
      return has('-f', '--force', '--discard-changes');
    case 'stash':
      return ['drop', 'clear'].includes(args[0] ?? '');
    default:
      return false;
  }
}

function setsHooksPath(args: readonly string[]): boolean {
  const key = args.findIndex((arg) => /^core\.hookspath$/i.test(arg));
  if (key === -1 || args.some((arg) => CONFIG_READS.test(arg))) return false;
  return key < args.length - 1 || args.some((arg) => /^(?:--unset|--unset-all|--replace-all|--add|set|unset)$/.test(arg));
}

function ghRuling(gh: readonly string[]): string | null {
  if (gh[0] === 'pr' && gh[1] === 'merge' && gh.includes('--admin')) return 'gh pr merge --admin bypasses the merge queue and CI. Use gh pr merge --auto --squash';
  if (gh[0] === 'api' && gh.some((arg) => /\/pulls\/\d+\/merge\b|\/merges\b|mergePullRequest/.test(arg))) return 'Merging through the API skips the merge queue. Use gh pr merge --auto --squash';
  if (gh[0] === 'repo' && gh[1] === 'delete') return 'Deleting repositories is not allowed';
  return null;
}

function runByNode(words: readonly string[], index: number): boolean {
  for (let before = index - 1; before >= 0; before--) {
    const word = words[before] ?? '';
    if (NODE.test(word)) return true;
    if (!word.startsWith('-')) return false;
  }
  return false;
}

function removesTaskWorktree(words: readonly string[]): boolean {
  const at = words.findIndex((word, index) => KUBA.test(word) && runByNode(words, index));
  return at !== -1 && words[at + 1] === 'done';
}

function ruling(words: readonly string[], target: Target): string | null {
  if (removesTaskWorktree(words)) return 'Worktrees are removed by humans with node kuba done';
  const gh = invocation(words, 'gh');
  const ghReason = gh ? ghRuling(gh) : null;
  if (ghReason) return ghReason;
  const git = gitCommand(words);
  if (!git) return null;
  const { environment, globals, subcommand, args } = git;
  const has = (...options: string[]) => hasOption(args, ...options);
  if (has('--no-verify')) return 'Skipping hooks with --no-verify is not allowed';
  if (environment.some((word) => HOOK_SKIPPING_ENV.test(word))) return 'Turning hooks off for a git command is not allowed';
  if (globals.some((option) => /core\.hookspath/i.test(option))) return 'Overriding git hooks is not allowed';
  if (discardsWork(subcommand, args)) return 'Discarding local changes or stashes is not allowed. Restore specific files, or commit first';
  switch (subcommand) {
    case 'commit':
      if (commitSkipsHooks(args)) return 'Skipping hooks with git commit -n is not allowed';
      return target.onProtectedBranch() ? 'Never commit on the default branch. Work happens on a lane branch in a task worktree started with node kuba new' : null;
    case 'push':
      return pushRuling(args, target);
    case 'config':
      return setsHooksPath(args) ? 'Overriding git hooks is not allowed' : null;
    case 'reset':
      return has('--hard', '--merge', '--keep') ? 'git reset --hard discards work. Stash or commit instead, or ask your human' : null;
    case 'clean':
      return has('--dry-run') || args.some((arg) => /^-[A-Za-z]*n/.test(arg)) ? null : 'git clean deletes untracked files. Ask your human first';
    case 'rebase':
      return has('-i', '--interactive') ? 'Interactive rebase is not supported here. Use git rebase origin/<default branch>' : null;
    case 'worktree':
      return ['remove', 'prune'].includes(args[0] ?? '') ? 'Worktrees are removed by humans with node kuba done' : null;
    case 'branch':
      return has('-d', '-D', '--delete') ? 'Branches are deleted by humans with node kuba done' : null;
    case 'filter-branch':
    case 'filter-repo':
      return 'History rewriting is not allowed';
    default:
      return null;
  }
}

function knownDirectory(from: string, target: string | undefined): string | null {
  if (!target || /[$`*?]/.test(target)) return null;
  const expanded = target === '~' || target.startsWith('~/') ? path.join(os.homedir(), target.slice(1)) : target;
  return path.resolve(from, expanded);
}

function targetDirectory(words: readonly string[], cwd: string): string {
  const git = gitCommand(words);
  let directory = cwd;
  for (let index = 0; git && index < git.globals.length; index++) {
    if (git.globals[index] !== '-C') continue;
    directory = knownDirectory(directory, git.globals[index + 1]) ?? directory;
  }
  return directory;
}

function targets(): (directory: string) => Target {
  const known = new Map<string, Target>();
  return (directory) => {
    const cached = known.get(directory);
    if (cached) return cached;
    const workspace = Workspace.at(directory);
    let names: Set<string> | null = null;
    const protectedNames = () => {
      names ??= new Set(['main', 'master', ...(workspace ? [defaultBranch(workspace.root)] : [])]);
      return names;
    };
    const target = { protectedNames, onProtectedBranch: () => workspace !== null && protectedNames().has(workspace.branch) };
    known.set(directory, target);
    return target;
  };
}

function rulingFor(command: string, dialect: Dialect, place: Place, depth = 0): string | null {
  if (depth > MAX_DEPTH || !/\b(git|gh|kuba)\b/i.test(command)) return null;
  const { rest, inner } = substitutions(dialect === BASH ? withoutHeredocBodies(command) : command, dialect);
  for (const nested of inner) {
    const reason = rulingFor(nested, dialect, { ...place }, depth + 1);
    if (reason) return reason;
  }
  const outer: string[] = [];
  for (const segment of segments(rest, dialect)) {
    if ('scope' in segment) {
      if (dialect.subshells && segment.scope === '(') outer.push(place.cwd);
      if (dialect.subshells && segment.scope === ')') place.cwd = outer.pop() ?? place.cwd;
      continue;
    }
    const { words } = segment;
    if (DIRECTORY_CHANGES.has(words[0] ?? '')) {
      place.cwd = knownDirectory(place.cwd, words[1]) ?? place.cwd;
      continue;
    }
    for (const nested of nestedCommands(words, dialect)) {
      const reason = rulingFor(nested.command, nested.dialect, { ...place }, depth + 1);
      if (reason) return reason;
    }
    const reason = ruling(words, place.target(targetDirectory(words, place.cwd)));
    if (reason) return reason;
  }
  return null;
}

runHook((input) => {
  const command = String(input.tool_input?.command ?? '');
  const dialect = input.tool_name === 'PowerShell' ? POWERSHELL : BASH;
  const reason = rulingFor(command, dialect, { cwd: input.cwd ?? process.cwd(), target: targets() });
  if (reason) denyTool(`${reason}${RULES}`);
  return 0;
});
