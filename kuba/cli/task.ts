import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chooseAgent, installHint, keepOutOfGit, locateAgent, resolveAgent } from '../core/agents.ts';
import { loadConfig, type Config } from '../core/config.ts';
import { EXIT, KubaError, fail, usage } from '../core/errors.ts';
import { readText } from '../core/files.ts';
import { baseRef, commitAll, currentBranch, defaultBranch, fetchOrigin, git, isDefaultBranch, issueFromBranch, mergeBase, pushBranch } from '../core/git.ts';
import { GitHub } from '../core/github.ts';
import { installGuards, withoutAttribution } from '../core/guards.ts';
import { claimBeat, releaseCheckpoints, sendBeat } from '../core/heartbeat.ts';
import { laneFromBranch, laneNames, loadLanes } from '../core/lanes.ts';
import { launchSpec, runShell, type Env, type LaunchSpec } from '../core/proc.ts';
import { describeLint, lintRepository } from '../core/rules.ts';
import { startable, type Audience } from '../core/schedule.ts';
import { ACTIVE_STATUSES, MARKERS, STATUS, issueMeta, labelNames } from '../core/tasks.ts';
import { findWorktree, openTaskWorktree, removeTaskWorktree, type OpenedWorktree } from '../core/worktree.ts';
import { bad, catchUp, checkoutRoot, mainRoot, ok, say, tail, warn } from './output.ts';
import { defineCommand, type OptionValues } from './command.ts';

class ClaimLost extends KubaError {}

type ReadyWorktree = Extract<OpenedWorktree, { ok: true }>;

function planModePrompt(issue: number, lane: string): string {
  return [
    `You are on issue ${issue} in lane ${lane}. Read the issue and its comments with gh issue view ${issue} --comments, then read the contracts and files it touches.`,
    'Present a short plan: the files you will change, the contract shapes you will use, and how you will verify each acceptance step.',
    `After I approve, first post the plan to the issue with gh issue comment ${issue}, then build in small commits. Write no comments in code: node kuba lint checks every change.`,
  ].join(' ');
}

const SESSION_BEAT_MS = 60_000;
const QUIET_SESSION_MS = 40 * 60_000;

function worktreeFingerprint(worktree: string): string {
  const head = git(['rev-parse', 'HEAD'], { cwd: worktree }).out;
  const changed = git(['status', '--porcelain', '-z'], { cwd: worktree }).out.split('\0').filter(Boolean);
  const stamps = changed.map((entry) => {
    try {
      return `${entry}:${fs.statSync(path.join(worktree, entry.slice(3))).mtimeMs}`;
    } catch {
      return entry;
    }
  });
  return [head, ...stamps].join('\n');
}

function watchSession(spec: LaunchSpec, { cwd, env, root, worktree, issue }: { cwd: string; env: Env; root: string; worktree: string; issue: number }): Promise<number> {
  const checkpointMinutes = loadConfig(root).builder.checkpointMinutes;
  let last = worktreeFingerprint(worktree);
  let changedAt = Date.now();
  return new Promise<number>((resolve) => {
    const child = spawn(spec.command, spec.args, { cwd, env, stdio: 'inherit', windowsVerbatimArguments: spec.verbatim });
    const stay = () => {};
    process.on('SIGINT', stay);
    const timer = setInterval(() => {
      const now = worktreeFingerprint(worktree);
      if (now !== last) changedAt = Date.now();
      last = now;
      if (Date.now() - changedAt > QUIET_SESSION_MS) return;
      const due = claimBeat(root, issue, checkpointMinutes);
      if (due) sendBeat({ main: root, cwd: worktree, issue, checkpoint: due.checkpoint });
    }, SESSION_BEAT_MS);
    const finish = (code: number) => {
      clearInterval(timer);
      process.off('SIGINT', stay);
      resolve(code);
    };
    child.on('error', (error) => {
      bad(`could not start the agent: ${error.message}`);
      finish(EXIT.failed);
    });
    child.on('exit', (code) => finish(code ?? EXIT.ok));
  });
}

function openAgent(root: string, worktree: ReadyWorktree, { lane, issue, agentId }: { lane: string; issue: number; agentId: string }): number | Promise<number> {
  const config = loadConfig(root);
  const agent = resolveAgent(agentId, config) ?? fail(`"${agentId}" is not a known agent. Run node kuba agents to see them.`);
  const located = locateAgent(agent) ?? fail(`${agent.name} is not on PATH. Install it: ${installHint(agent)}`);
  const prompt = planModePrompt(issue, lane);
  keepOutOfGit(agent, git(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root }).out);
  const session = agent.interactive({ prompt, root, worktree: worktree.path, name: worktree.name });
  const spec = launchSpec(located.file, [...located.prefix, ...session.args]);
  say(`\nOpening ${agent.name} in ${worktree.name}, plan first ...\n`);
  if (!session.args.includes(prompt)) say(`Send this as your first message:\n\n${prompt}\n`);
  if (agent.afterPlan) say(`${agent.afterPlan}\n`);
  const cwd = session.cwd;
  const env = { ...process.env, ...session.env, KUBA_LANE: lane, KUBA_ISSUE: String(issue) };
  if (agent.hooks) {
    const opened = spawnSync(spec.command, spec.args, { cwd, stdio: 'inherit', windowsVerbatimArguments: spec.verbatim, env });
    return opened.status ?? EXIT.ok;
  }
  return watchSession(spec, { cwd, env, root, worktree: worktree.path, issue });
}

function openTask({ root, github, number, lane, force, agent }: { root: string; github: GitHub; number: number; lane?: string; force: boolean; agent: string | null }): number | Promise<number> {
  const issue = github.issue(number) ?? fail(`could not read issue #${number}`);
  if (issue.state !== 'OPEN') return fail(`issue #${number} is ${issue.state.toLowerCase()}`);
  const meta = issueMeta(issue);
  const others = meta.assignees.filter((login) => login !== github.login());
  if (others.length && !force) fail(`issue #${number} is already claimed by ${others.join(', ')}. Pick another, or pass --force after you agree.`);
  if (meta.builder && !force) fail(`the builder is working on #${number}. Pick another with node kuba next, or pass --force to take it back (the builder stops its worker).`);
  const laneName = lane ?? meta.lane;
  const lanes = loadLanes(root);
  if (!laneName) return fail(`issue #${number} has no lane:<name> label; add one or pass --lane`);
  if (!lanes.lanes[laneName]) fail(`unknown lane "${laneName}". Lanes: ${laneNames(lanes).join(', ')}`);
  const claim = github.claim(number, { unassign: force ? others : [] });
  if (!claim.won) throw new ClaimLost(`${claim.winner} claimed #${number} a moment earlier`);
  const labelled = github.editIssue(number, { add: [STATUS.doing], remove: [STATUS.todo, STATUS.stalled, STATUS.blocked, ...(meta.builder ? ['builder'] : [])] });
  if (!labelled.ok) warn(`#${number} is yours, but its labels did not update (${labelled.err}); fix them on GitHub so the builder knows`);
  github.upsertMarkedComment(number, MARKERS.heartbeat, `Last heartbeat at ${new Date().toISOString()} from ${github.login()} (human)`);
  releaseCheckpoints(root, number);
  ok(`issue #${number} claimed`);
  say('Fetching origin ...');
  const config = loadConfig(root);
  const guards = installGuards(root);
  if (guards.note) warn(guards.note);
  const worktree = openTaskWorktree({ root, config, lane: laneName, issue: number, title: meta.title });
  if (!worktree.ok) {
    github.editIssue(number, { add: [STATUS.todo], remove: [STATUS.doing], unassign: ['@me'] });
    return fail(`git worktree add failed: ${worktree.error}`);
  }
  if (!worktree.created) ok(`worktree ${worktree.name} already exists; resuming it`);
  else ok(`worktree .claude/worktrees/${worktree.name} on ${worktree.branch}${worktree.continued ? ' (continuing pushed work)' : ''}`);
  for (const file of worktree.copied ?? []) ok(`copied ${file}`);
  if (worktree.port) ok(`dev port ${worktree.port} written to .env.local`);
  if (worktree.created && config.setup) {
    say(`Running setup: ${config.setup}`);
    if (runShell(config.setup, { cwd: worktree.path, inherit: true }).ok) ok('setup');
    else bad('setup failed; the agent can retry it with node kuba run setup');
  }
  if (!agent) {
    say(`\nWorktree ready: ${worktree.path}\nStart your agent there. With Claude Code: claude --worktree ${worktree.name}`);
    return EXIT.ok;
  }
  return openAgent(root, worktree, { lane: laneName, issue: number, agentId: agent });
}

function agentChoice(root: string, values: OptionValues<typeof AGENT_OPTIONS>): string | null {
  if (values['no-agent'] || values['no-claude']) return null;
  return chooseAgent(root, loadConfig(root), values.agent);
}

function pullRequestBody(root: string, issue: number | null): string {
  const written = withoutAttribution(readText(path.join(root, '.kuba', 'pr-body.md')));
  const closes = issue && !new RegExp(`(close[sd]?|fix(e[sd])?|resolve[sd]?) #${issue}\\b`, 'i').test(written) ? `Closes #${issue}\n\n` : '';
  return `${closes}${written}`.trim() || 'No description.';
}

function passesGates(root: string, config: Pick<Config, 'check'>, { skipCheck }: { skipCheck: boolean }): boolean {
  const lint = lintRepository(root, { base: baseRef(root) });
  if (!lint.ok) {
    say(`CHECK FAILED: node kuba lint\n${describeLint(lint)}`);
    return false;
  }
  if (!config.check || skipCheck) return true;
  const checked = runShell(config.check, { cwd: root, timeout: 1_500_000 });
  if (checked.ok) return true;
  say(`CHECK FAILED: ${config.check}\n${tail(checked.out, 150)}`);
  return false;
}

const AGENT_OPTIONS = { agent: { type: 'string' }, 'no-agent': { type: 'boolean' }, 'no-claude': { type: 'boolean' } } as const;

export const newTask = defineCommand({
  name: 'new',
  usage: 'new <issue> [--lane <lane>] [--force] [--agent <name>] [--no-agent]',
  summary: 'claim an issue, give it a worktree off main and open your AI agent to plan it',
  group: 'Work on a task',
  options: { lane: { type: 'string' }, force: { type: 'boolean' }, ...AGENT_OPTIONS },
  run({ positionals: [issue], values }) {
    if (!issue || !/^\d+$/.test(issue)) return usage(this.usage);
    const root = catchUp(mainRoot());
    return openTask({ root, github: new GitHub({ cwd: root }), number: Number(issue), lane: values.lane, force: Boolean(values.force), agent: agentChoice(root, values) });
  },
});

export const next = defineCommand({
  name: 'next',
  usage: 'next [--lane <lane>] [--code] [--agent <name>] [--no-agent]',
  summary: 'claim the best ready task and open it; tasks that need a person come first',
  group: 'Work on a task',
  options: { lane: { type: 'string' }, code: { type: 'boolean' }, ...AGENT_OPTIONS },
  run({ values }) {
    const root = catchUp(mainRoot());
    const github = new GitHub({ cwd: root });
    const open = (github.openIssues() ?? fail('GitHub did not answer; try again')).map(issueMeta);
    const lanes = laneNames(loadLanes(root)).filter((lane) => !values.lane || lane === values.lane);
    const perLane = loadConfig(root).builder.perLane + 1;
    const active = open.filter((meta) => ACTIVE_STATUSES.includes(meta.status));
    const ask = (audience: Audience) => startable(open, active, lanes, { slots: 5, perLane, audience });
    const ranked = values.code ? ask('exclude') : [...ask('only'), ...ask('include')];
    const candidates = [...new Map(ranked.map((meta) => [meta.number, meta])).values()];
    for (const meta of candidates) {
      say(`Next up: #${meta.number} ${meta.title} [${meta.lane}]`);
      try {
        return openTask({ root, github, number: meta.number, force: false, agent: agentChoice(root, values) });
      } catch (error) {
        if (!(error instanceof ClaimLost)) throw error;
        say(`${error.message}; trying the next one.`);
      }
    }
    say('Nothing is ready right now: everything open is claimed or waiting on dependencies.');
    return EXIT.ok;
  },
});

export const sync = defineCommand({
  name: 'sync',
  usage: 'sync',
  summary: 'fetch and rebase this task worktree on main',
  group: 'Work on a task',
  run() {
    const root = checkoutRoot();
    const branch = currentBranch(root);
    if (isDefaultBranch(branch, root)) return fail('sync runs inside a task worktree, not on the default branch');
    const fetched = fetchOrigin(root);
    if (!fetched.ok) return fail(fetched.err);
    const base = baseRef(root);
    if (git(['rebase', '--autostash', base], { cwd: root, timeout: 300_000 }).ok) {
      ok(`rebased ${branch} on ${base}`);
      return EXIT.ok;
    }
    const conflicts = git(['diff', '--name-only', '--diff-filter=U'], { cwd: root }).out;
    say(`Rebase stopped on conflicts:\n${conflicts}\nAsk your agent to resolve them with .claude/skills/sync/SKILL.md (/sync in Claude Code), or run git rebase --abort.`);
    return EXIT.failed;
  },
});

export const done = defineCommand({
  name: 'done',
  usage: 'done <worktree|issue> [--force]',
  summary: 'remove a merged task worktree and its local branch',
  group: 'Work on a task',
  options: { force: { type: 'boolean' } },
  run({ positionals: [key], values }) {
    if (!key) return usage(this.usage);
    const root = mainRoot();
    const worktree = findWorktree(root, key) ?? fail(`no worktree matches ${key}`);
    const branch = currentBranch(worktree.path);
    if (!values.force) {
      const state = new GitHub({ cwd: root }).call(['pr', 'view', branch, '--json', 'state', '--jq', '.state']).out;
      if (state !== 'MERGED') return fail(`the PR for ${branch} is ${state || 'not found'}; pass --force to remove it anyway`);
    }
    const removed = removeTaskWorktree(root, { path: worktree.path, branch });
    if (!removed.ok) return fail(removed.err ?? `could not remove ${worktree.name}`);
    ok(`removed ${worktree.name} and ${branch}`);
    return EXIT.ok;
  },
});

export const release = defineCommand({
  name: 'release',
  usage: 'release <issue> [--reason <text>]',
  summary: 'push your work and hand the issue to the builder now',
  group: 'Work on a task',
  options: { reason: { type: 'string' } },
  run({ positionals: [issue], values }) {
    if (!issue || !/^\d+$/.test(issue)) return usage(this.usage);
    const root = mainRoot();
    const github = new GitHub({ cwd: root });
    const worktree = findWorktree(root, issue);
    if (worktree) {
      const { leftOut } = commitAll(worktree.path, `wip: handing off (#${issue})`);
      if (leftOut.length) warn(`left out files that look like secrets: ${leftOut.join(', ')}`);
      if (pushBranch(worktree.path, 60_000).ok) ok('work pushed');
      else bad('could not push the branch; the builder starts from what is on GitHub');
    }
    github.editIssue(Number(issue), { add: [STATUS.stalled], remove: [STATUS.doing], unassign: ['@me'] });
    const why = values.reason ? `: ${values.reason}` : '';
    github.comment(Number(issue), `${MARKERS.stalled}\nReleased by ${github.login()}${why}. The builder continues from the pushed branch and the notes on this issue.`);
    ok(`#${issue} released to the builder`);
    return EXIT.ok;
  },
});

export const keep = defineCommand({
  name: 'keep',
  usage: 'keep <issue>',
  summary: 'you are back: cancel a pending takeover of your issue',
  group: 'Work on a task',
  run({ positionals: [issue] }) {
    if (!issue || !/^\d+$/.test(issue)) return usage(this.usage);
    const root = mainRoot();
    const github = new GitHub({ cwd: root });
    const builderHadIt = labelNames(github.issue(Number(issue))?.labels).includes('builder');
    const edited = github.editIssue(Number(issue), { add: [STATUS.doing], remove: [STATUS.stalled, ...(builderHadIt ? ['builder'] : [])], assign: ['@me'] });
    if (!edited.ok) return fail(`could not update #${issue}: ${edited.err}`);
    github.upsertMarkedComment(Number(issue), MARKERS.heartbeat, `Last heartbeat at ${new Date().toISOString()} from ${github.login()} (human)`);
    ok(builderHadIt ? `#${issue} is yours again; the builder lets go of it within a few minutes and leaves its work pushed` : `#${issue} is yours again`);
    return EXIT.ok;
  },
});

const REFLOG_ENTRIES_CHECKED = 30;

function remoteWorkIsLocal(root: string, branch: string, remoteTip: string | undefined): boolean {
  if (!remoteTip || git(['merge-base', '--is-ancestor', remoteTip, 'HEAD'], { cwd: root }).ok) return true;
  const history = git(['reflog', 'show', '--format=%H', `refs/heads/${branch}`], { cwd: root });
  const seen = history.ok ? [...new Set(history.out.split('\n').filter(Boolean))] : [];
  if (seen.includes(remoteTip)) return true;
  return seen.slice(0, REFLOG_ENTRIES_CHECKED).some((entry) => git(['merge-base', '--is-ancestor', remoteTip, entry], { cwd: root }).ok);
}

export const ship = defineCommand({
  name: 'ship',
  usage: 'ship [--hold]',
  summary: 'lint, check, rebase, push, open the PR and queue it (used by /ship and the builder)',
  group: 'Work on a task',
  options: { hold: { type: 'boolean' }, issue: { type: 'string' }, requeue: { type: 'boolean' }, 'skip-check': { type: 'boolean' } },
  run({ values }) {
    const root = checkoutRoot();
    const branch = currentBranch(root);
    if (isDefaultBranch(branch, root)) return fail('ship runs on a task branch, not the default branch');
    const github = new GitHub({ cwd: root });
    if (values.requeue) {
      const pull = github.openPullRequestFor(branch);
      if (pull) github.queue(pull.number);
      return EXIT.ok;
    }
    const lane = laneFromBranch(branch, loadLanes(root)) ?? 'integrator';
    const issue = Number(values.issue) || issueFromBranch(branch);
    const config = loadConfig(root);
    const gates = { skipCheck: Boolean(values['skip-check']) };
    if (!passesGates(root, config, gates)) return EXIT.checkFailed;
    const { leftOut } = commitAll(root, issue ? `chore(${lane}): finish #${issue}` : `chore(${lane}): finish ${branch}`);
    if (leftOut.length) warn(`left out files that look like secrets: ${leftOut.join(', ')}`);
    fetchOrigin(root);
    const base = baseRef(root);
    const before = mergeBase(root, base);
    const pushedBefore = `origin/${branch}`;
    const lookup = git(['rev-parse', '--verify', '--quiet', pushedBefore], { cwd: root });
    const remoteTip = lookup.ok ? lookup.out : undefined;
    const takeRemoteFirst = !remoteWorkIsLocal(root, branch, remoteTip);
    for (const onto of takeRemoteFirst ? [pushedBefore, base] : [base]) {
      if (git(['rebase', '--autostash', onto], { cwd: root, timeout: 300_000 }).ok) continue;
      const conflicts = git(['diff', '--name-only', '--diff-filter=U'], { cwd: root }).out;
      git(['rebase', '--abort'], { cwd: root });
      say(`CONFLICT rebasing on ${onto}:\n${conflicts}`);
      return EXIT.conflict;
    }
    if (mergeBase(root, base) !== before && !passesGates(root, config, gates)) return EXIT.checkFailed;
    const pushed = pushBranch(root, 120_000, remoteTip ? { branch, tip: remoteTip } : undefined);
    if (!pushed.ok) {
      say(`PUSH FAILED: ${pushed.err}`);
      return EXIT.pushFailed;
    }
    const body = pullRequestBody(root, issue);
    const existing = github.openPullRequestFor(branch);
    let pull: { number?: number; url: string } | null = existing;
    if (existing) {
      if (fs.existsSync(path.join(root, '.kuba', 'pr-body.md'))) github.updatePullRequestBody(existing.number, body);
    } else {
      const info = issue ? github.issue(issue) : null;
      const title = `feat(${lane}): ${info?.title ?? branch}${issue ? ` (#${issue})` : ''}`;
      const touchesContracts = Boolean(git(['diff', '--name-only', `${base}...HEAD`, '--', 'contracts'], { cwd: root }).out);
      const labels = [...(touchesContracts ? ['contract'] : []), ...(values.hold ? ['hold'] : [])];
      let created = github.createPullRequest({ branch, title, body, labels });
      if (!created.ok && labels.length) created = github.createPullRequest({ branch, title, body });
      if (!created.ok) {
        say(`PR FAILED: ${created.err}`);
        return EXIT.pushFailed;
      }
      pull = github.openPullRequestFor(branch) ?? { url: created.out.trim() };
    }
    if (!values.hold && pull?.number) github.queue(pull.number);
    if (issue) github.editIssue(issue, { add: [STATUS.review], remove: [STATUS.doing] });
    say(pull?.url || 'PR opened');
    return EXIT.ok;
  },
});

export const status = defineCommand({
  name: 'status',
  usage: 'status',
  summary: "your worktrees, issues and PRs, and main's CI",
  group: 'See the team',
  run() {
    const root = mainRoot();
    const github = new GitHub({ cwd: root });
    say(git(['worktree', 'list'], { cwd: root }).out);
    say('\nMy open issues:');
    say(github.call(['issue', 'list', '--assignee', '@me', '--state', 'open']).out || '  none');
    say('\nMy open PRs:');
    say(github.call(['pr', 'list', '--author', '@me']).out || '  none');
    say(`\nLatest CI on ${defaultBranch(root)}:`);
    say(github.call(['run', 'list', '--branch', defaultBranch(root), '--limit', '1']).out || '  no runs yet');
    return EXIT.ok;
  },
});
