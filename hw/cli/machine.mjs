import { existsSync } from 'node:fs';
import { MINIMUM_CLAUDE_VERSION, claudeVersion, locateClaude } from '../core/claude.mjs';
import { configProblems, loadConfig } from '../core/config.mjs';
import { EXIT } from '../core/errors.mjs';
import { git, repoRoot } from '../core/git.mjs';
import { loadLanes } from '../core/lanes.mjs';
import { IS_WINDOWS, findExecutable, run, versionAtLeast } from '../core/proc.mjs';
import { bad, ok, say, warn } from './output.mjs';

const MINIMUM_NODE = 22;
const MINIMUM_GIT = '2.31.0';
const LOCAL_GIT_SETTINGS = [
  ['rerere.enabled', 'true'],
  ['pull.rebase', 'true'],
  ['fetch.prune', 'true'],
];

const INSTALL = {
  git: { win32: 'winget install --id Git.Git', darwin: 'xcode-select --install', linux: 'install git with your package manager, for example: sudo apt install git' },
  gh: { win32: 'winget install --id GitHub.cli', darwin: 'brew install gh', linux: 'follow https://github.com/cli/cli#installation' },
  claude: { win32: 'in PowerShell: irm https://claude.ai/install.ps1 | iex', darwin: 'curl -fsSL https://claude.ai/install.sh | bash', linux: 'curl -fsSL https://claude.ai/install.sh | bash' },
};

function installHint(tool) {
  return INSTALL[tool][process.platform] ?? INSTALL[tool].linux;
}

function versionOf(output) {
  return /(\d+\.\d+(?:\.\d+)?)/.exec(output)?.[1] ?? null;
}

function machineChecks() {
  const checks = [];
  const add = (label, passed, hint, level = 'fail') => checks.push({ label, passed, hint, level });
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  add(`node ${process.versions.node}`, nodeMajor >= MINIMUM_NODE, `install Node ${MINIMUM_NODE} or newer from https://nodejs.org`);
  const gitVersion = versionOf(run('git', ['--version']).out);
  add(`git ${gitVersion ?? 'not found'}`, Boolean(gitVersion) && versionAtLeast(gitVersion, MINIMUM_GIT), gitVersion ? `update git to ${MINIMUM_GIT} or newer` : installHint('git'));
  const ghVersion = versionOf(run('gh', ['--version']).out);
  add(`gh ${ghVersion ?? 'not found'}`, Boolean(ghVersion), installHint('gh'));
  if (ghVersion) add('gh is logged in', run('gh', ['auth', 'status']).ok, 'run: gh auth login');
  const claude = locateClaude();
  const version = claude ? claudeVersion(claude) : null;
  add(
    `claude ${version ?? 'not found'}`,
    Boolean(version) && versionAtLeast(version, MINIMUM_CLAUDE_VERSION),
    version ? `the builder needs ${MINIMUM_CLAUDE_VERSION} or newer: run claude update` : installHint('claude'),
  );
  if (IS_WINDOWS) {
    const gitBash = [process.env.CLAUDE_CODE_GIT_BASH_PATH, 'C:\\Program Files\\Git\\bin\\bash.exe'].filter(Boolean).some((candidate) => existsSync(candidate)) || Boolean(findExecutable('bash'));
    add('Git Bash found (Claude Code uses PowerShell without it)', gitBash, 'optional: install Git for Windows, or set CLAUDE_CODE_GIT_BASH_PATH', 'warn');
  }
  add('ANTHROPIC_API_KEY is not set', !process.env.ANTHROPIC_API_KEY, 'Claude Code may bill this key instead of your plan; unset it unless that is what you want', 'warn');
  const name = git(['config', '--get', 'user.name']).out;
  const email = git(['config', '--get', 'user.email']).out;
  add(`git user ${name || '(no name)'} <${email || 'no email'}>`, Boolean(name && email), 'set both, one command at a time: git config --global user.name "Your Name" then git config --global user.email "you@example.com"');
  return checks;
}

function repoChecks(root) {
  const checks = [];
  for (const [key, value] of LOCAL_GIT_SETTINGS) {
    const set = git(['config', '--local', key, value], { cwd: root }).ok;
    checks.push({ label: `git config ${key} ${value} (this repo only)`, passed: set, hint: 'could not write .git/config', level: 'fail' });
  }
  const origin = git(['remote', 'get-url', 'origin'], { cwd: root });
  checks.push({ label: `origin ${origin.out || 'missing'}`, passed: origin.ok, hint: 'add the GitHub remote: git remote add origin <url>', level: 'warn' });
  for (const problem of configProblems(loadConfig(root), loadLanes(root))) checks.push({ label: problem, passed: false, hint: '', level: 'fail' });
  return checks;
}

export const setup = {
  name: 'setup',
  usage: 'setup',
  summary: "check this machine's tools and logins, and set this repo's git settings",
  group: 'Set up',
  run() {
    const root = repoRoot(process.cwd());
    const checks = [...machineChecks(), ...(root ? repoChecks(root) : [])];
    let failures = 0;
    for (const { label, passed, hint, level } of checks) {
      const line = hint ? `${label}: ${hint}` : label;
      if (passed) ok(label);
      else if (level === 'warn') warn(line);
      else {
        bad(line);
        failures += 1;
      }
    }
    if (!root) say('\nRun node hw setup again inside the repo to set its git settings.');
    say(failures ? `\n${failures} problem(s) to fix.` : '\nThis machine is ready.');
    return failures ? EXIT.failed : EXIT.ok;
  },
};

export const selftest = {
  name: 'selftest',
  usage: 'selftest',
  summary: "run the kit's own checks: hooks, lanes, scheduling, code rules",
  group: 'Set up',
  async run() {
    const { runSelftest } = await import('../test/selftest.mjs');
    return (await runSelftest()) ? EXIT.ok : EXIT.failed;
  },
};

export const simulate = {
  name: 'simulate',
  usage: 'simulate',
  summary: 'run the whole builder loop against a fake GitHub and a fake Claude',
  group: 'Set up',
  async run() {
    const { simulate: runSimulation } = await import('../test/simulate.mjs');
    return (await runSimulation()) ? EXIT.ok : EXIT.failed;
  },
};
