import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { agentIds, agentProblemsOnThisMachine, agentVersion, chooseAgent, installHint as agentInstallHint, locateAgent, resolveAgent, type Agent } from '../core/agents.ts';
import { configProblems, loadConfig } from '../core/config.ts';
import { readText } from '../core/files.ts';
import { EXIT, fail } from '../core/errors.ts';
import { git, repoRoot } from '../core/git.ts';
import { HOOKS_PATH, installGuards } from '../core/guards.ts';
import { loadLanes } from '../core/lanes.ts';
import { IS_WINDOWS, findExecutable, run, versionAtLeast } from '../core/proc.ts';
import { bad, ok, say, warn } from './output.ts';
import { defineCommand } from './command.ts';

const MINIMUM_NODE = '22.18.0';
const MINIMUM_GIT = '2.31.0';
const LOCAL_GIT_SETTINGS: [key: string, value: string][] = [
  ['rerere.enabled', 'true'],
  ['pull.rebase', 'true'],
  ['fetch.prune', 'true'],
];

type Check = { label: string; passed: boolean; hint: string; level: 'fail' | 'warn' };

const INSTALL: Record<'git' | 'gh', { win32: string; darwin: string; linux: string }> = {
  git: { win32: 'winget install --id Git.Git', darwin: 'xcode-select --install', linux: 'install git with your package manager, for example: sudo apt install git' },
  gh: { win32: 'winget install --id GitHub.cli', darwin: 'brew install gh', linux: 'follow https://github.com/cli/cli#installation' },
};

function installHint(tool: 'git' | 'gh'): string {
  const hints = INSTALL[tool];
  return process.platform === 'win32' ? hints.win32 : process.platform === 'darwin' ? hints.darwin : hints.linux;
}

function versionOf(output: string): string | null {
  return /(\d+\.\d+(?:\.\d+)?)/.exec(output)?.[1] ?? null;
}

function machineChecks(agent: Agent | null): Check[] {
  const checks: Check[] = [];
  const add = (label: string, passed: boolean, hint: string, level: Check['level'] = 'fail') => checks.push({ label, passed, hint, level });
  add(`node ${process.versions.node}`, versionAtLeast(process.versions.node, MINIMUM_NODE), `install Node ${MINIMUM_NODE} or newer from https://nodejs.org`);
  const gitVersion = versionOf(run('git', ['--version']).out);
  add(`git ${gitVersion ?? 'not found'}`, Boolean(gitVersion) && versionAtLeast(gitVersion, MINIMUM_GIT), gitVersion ? `update git to ${MINIMUM_GIT} or newer` : installHint('git'));
  const ghVersion = versionOf(run('gh', ['--version']).out);
  add(`gh ${ghVersion ?? 'not found'}`, Boolean(ghVersion), installHint('gh'));
  if (ghVersion) add('gh is logged in', run('gh', ['auth', 'status']).ok, 'run: gh auth login');
  if (agent) {
    const problems = agentProblemsOnThisMachine(agent);
    const located = locateAgent(agent);
    const version = located && !located.fake ? agentVersion(located) : null;
    add(`${agent.name} ${version ?? (located ? 'found' : 'not found')} (the agent this laptop uses)`, problems.length === 0, problems.join(' '));
  }
  if (agent?.id === 'claude' && IS_WINDOWS) {
    const gitBash = [process.env.CLAUDE_CODE_GIT_BASH_PATH, 'C:\\Program Files\\Git\\bin\\bash.exe'].some((candidate) => candidate && existsSync(candidate)) || Boolean(findExecutable('bash'));
    add('Git Bash found (Claude Code uses PowerShell without it)', gitBash, 'optional: install Git for Windows, or set CLAUDE_CODE_GIT_BASH_PATH', 'warn');
  }
  if (agent?.id === 'claude') add('ANTHROPIC_API_KEY is not set', !process.env.ANTHROPIC_API_KEY, 'Claude Code may bill this key instead of your plan; unset it unless that is what you want', 'warn');
  const name = git(['config', '--get', 'user.name']).out;
  const email = git(['config', '--get', 'user.email']).out;
  add(`git user ${name || '(no name)'} <${email || 'no email'}>`, Boolean(name && email), 'set both, one command at a time: git config --global user.name "Your Name" then git config --global user.email "you@example.com"');
  return checks;
}

export function tsconfigsReachingKit(root: string): string[] {
  return readdirSync(root)
    .filter((name) => /^tsconfig(?:\..+)?\.json$/.test(name))
    .filter((name) => {
      const text = readText(path.join(root, name));
      const include = /"include"\s*:\s*\[([^\]]*)\]/.exec(text)?.[1];
      const reaches = include === undefined ? !/"files"\s*:/.test(text) : /"(?:\.\/)?(?:\*|kuba)/.test(include);
      return reaches && !/"exclude"\s*:\s*\[[^\]]*"(?:\.\/)?kuba(?:\/(?:\*\*)?)?"/.test(text);
    });
}

function repoChecks(root: string): Check[] {
  const checks: Check[] = [];
  for (const [key, value] of LOCAL_GIT_SETTINGS) {
    const set = git(['config', '--local', key, value], { cwd: root }).ok;
    checks.push({ label: `git config ${key} ${value} (this repo only)`, passed: set, hint: 'could not write .git/config', level: 'fail' });
  }
  const guards = installGuards(root);
  checks.push({ label: guards.installed ? `git hooks from ${HOOKS_PATH}: lanes, no commits or pushes to main, no AI credit lines` : (guards.note ?? ''), passed: guards.installed, hint: '', level: 'warn' });
  const origin = git(['remote', 'get-url', 'origin'], { cwd: root });
  checks.push({ label: `origin ${origin.out || 'missing'}`, passed: origin.ok, hint: 'add the GitHub remote: git remote add origin <url>', level: 'warn' });
  for (const problem of configProblems(loadConfig(root), loadLanes(root))) checks.push({ label: problem, passed: false, hint: '', level: 'fail' });
  for (const name of tsconfigsReachingKit(root)) checks.push({ label: `${name} reaches into kuba/`, passed: false, hint: 'add "kuba" to its "exclude" so the type check skips the kit', level: 'warn' });
  return checks;
}

export const setup = defineCommand({
  name: 'setup',
  usage: 'setup [--agent <name>]',
  summary: "check this machine's tools and logins, set this repo's git settings, and pick your AI agent",
  group: 'Set up',
  options: { agent: { type: 'string' } },
  run({ values }) {
    const root = repoRoot(process.cwd());
    const config = loadConfig(root ?? process.cwd());
    const picked = values.agent ? (resolveAgent(values.agent, config) ?? fail(`"${values.agent}" is not a known agent. Run node kuba agents to see them.`)) : null;
    if (picked && root) {
      git(['config', '--local', 'kuba.agent', picked.id], { cwd: root });
      ok(`this laptop uses ${picked.name} here (git config kuba.agent ${picked.id})`);
    }
    const agent = resolveAgent(chooseAgent(root ?? process.cwd(), config, values.agent), config);
    const checks = [...machineChecks(agent), ...(root ? repoChecks(root) : [])];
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
    if (!root) say('\nRun node kuba setup again inside the repo to set its git settings.');
    say(failures ? `\n${failures} problem(s) to fix.` : '\nThis machine is ready.');
    return failures ? EXIT.failed : EXIT.ok;
  },
});

export const selftest = defineCommand({
  name: 'selftest',
  usage: 'selftest',
  summary: "run the kit's own checks: hooks, lanes, scheduling, code rules",
  group: 'Set up',
  async run() {
    const { runSelftest } = await import('../test/selftest.ts');
    return (await runSelftest()) ? EXIT.ok : EXIT.failed;
  },
});

export const simulate = defineCommand({
  name: 'simulate',
  usage: 'simulate [--agent <name>] [--review-agent <name>]',
  summary: 'run the whole builder loop against a fake GitHub and a fake agent that talks like the one you name',
  group: 'Set up',
  options: { agent: { type: 'string' }, 'review-agent': { type: 'string' } },
  async run({ values }) {
    const { simulate: runSimulation } = await import('../test/simulate.ts');
    return (await runSimulation({ agent: values.agent ?? 'claude', reviewAgent: values['review-agent'] ?? '' })) ? EXIT.ok : EXIT.failed;
  },
});

export const agents = defineCommand({
  name: 'agents',
  usage: 'agents',
  summary: 'list the AI agents kuberagents can run, which are installed, and which one this laptop uses',
  group: 'Set up',
  run() {
    const root = repoRoot(process.cwd()) ?? process.cwd();
    const config = loadConfig(root);
    const chosen = chooseAgent(root, config);
    const reviewer = config.builder.reviewAgent || chosen;
    for (const id of agentIds(config)) {
      const agent = resolveAgent(id, config);
      if (!agent) continue;
      const located = locateAgent(agent);
      const version = located && !located.fake ? agentVersion(located) : null;
      const roles = [id === chosen ? 'builds' : '', id === reviewer ? 'reviews' : ''].filter(Boolean).join(' and ');
      const where = located ? (version ?? 'installed') : `not installed: ${agentInstallHint(agent)}`;
      say(`${roles ? '*' : ' '} ${id.padEnd(10)} ${agent.name.padEnd(20)} ${where}${roles ? `  (${roles})` : ''}`);
    }
    say('\nPick yours with node kuba setup --agent <name>. The team default is builder.agent in kuba/config.json; any other command line agent goes under "agents" there.');
    return EXIT.ok;
  },
});
