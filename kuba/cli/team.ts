import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT, fail } from '../core/errors.ts';
import { defaultBranch } from '../core/git.ts';
import { GitHub, type ControlIssue } from '../core/github.ts';
import { laneNames, loadLanes } from '../core/lanes.ts';
import { readinessProblems } from '../core/spec.ts';
import { CONTROL } from '../core/tasks.ts';
import { catchUp, checkoutRoot, mainRoot, ok, say } from './output.ts';
import { defineCommand } from './command.ts';

const SESSION_BRIEF = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'session_brief.ts');

function controlIssue(github: GitHub): ControlIssue {
  return github.ensureControlIssue() ?? fail('could not find or create the control issue');
}

function labelControl(github: GitHub, change: { add?: string[]; remove?: string[] }, done: string): number {
  const edited = github.editIssue(controlIssue(github).number, change);
  if (!edited.ok) return fail(`GitHub did not take the change, so nothing happened: ${edited.err}`);
  ok(done);
  return EXIT.ok;
}

export const phase = defineCommand({
  name: 'phase',
  usage: 'phase [spec|plan|build|done] [--force]',
  summary: 'show or set the project phase; plan waits for a finished grill, build for a task on every feature',
  group: 'Plan and build',
  options: { force: { type: 'boolean' } },
  run({ positionals: [wanted], values }) {
    const root = checkoutRoot();
    const github = new GitHub({ cwd: root });
    if (wanted && !CONTROL.phases.includes(wanted)) return fail(`phase must be one of ${CONTROL.phases.join(', ')}`);
    if (wanted && root === mainRoot()) catchUp(root);
    if (wanted && !values.force) {
      const problems = readinessProblems(wanted, { root, lanes: laneNames(loadLanes(root)), issues: () => github.allIssues() });
      if (problems.length) {
        return fail(`not ready for phase ${wanted}:\n${problems.map((problem) => `  * ${problem}`).join('\n')}\nSettle these with the team (/grill-me, then /spec or /plan again), or pass --force to move on anyway.`);
      }
    }
    const control = controlIssue(github);
    const current = control.labels.filter((label) => label.startsWith('phase:'));
    if (!wanted) {
      say(current.join(', ') || 'no phase label');
      return EXIT.ok;
    }
    const edited = github.editIssue(control.number, { add: [`phase:${wanted}`], remove: current.filter((label) => label !== `phase:${wanted}`) });
    if (!edited.ok) return fail(`GitHub did not take the change, so the phase is still ${current.join(', ') || 'unset'}: ${edited.err}`);
    github.comment(control.number, `Phase is now ${wanted}.`);
    ok(`phase:${wanted}`);
    return EXIT.ok;
  },
});

export const pause = defineCommand({
  name: 'pause',
  usage: 'pause [--now]',
  summary: 'pause the builder (it finishes current tasks), or stop it now; works from any laptop',
  group: 'Plan and build',
  options: { now: { type: 'boolean' } },
  run({ values }) {
    const github = new GitHub({ cwd: mainRoot() });
    return labelControl(github, { add: [values.now ? CONTROL.stop : CONTROL.paused] }, values.now ? 'builder told to save work and stop now' : 'builder paused: it finishes current tasks and starts nothing new');
  },
});

export const resume = defineCommand({
  name: 'resume',
  usage: 'resume',
  summary: 'resume the builder',
  group: 'Plan and build',
  run() {
    const github = new GitHub({ cwd: mainRoot() });
    return labelControl(github, { remove: [CONTROL.paused, CONTROL.stop] }, 'builder resumed: it picks up within a minute. If its laptop restarted, run node kuba build there again');
  },
});

export const standup = defineCommand({
  name: 'standup',
  usage: 'standup [--hours <n>]',
  summary: 'what merged, what is open and what is blocked (used by /standup)',
  group: 'See the team',
  options: { hours: { type: 'string' } },
  run({ values }) {
    const root = mainRoot();
    const github = new GitHub({ cwd: root });
    const hours = Number(values.hours) || 3;
    const since = new Date(Date.now() - hours * 3600e3).toISOString().slice(0, 16);
    const section = (title: string, args: string[]) => {
      const result = github.call(args, { timeout: 30_000 });
      say(`\n## ${title}\n${result.ok ? result.out || 'none' : result.err}`);
    };
    section(`Merged in the last ${hours}h`, ['pr', 'list', '--state', 'merged', '--search', `merged:>=${since}`, '--limit', '50']);
    section('Open PRs', ['pr', 'list', '--state', 'open', '--json', 'number,title,author,statusCheckRollup', '--jq', '.[] | "#\\(.number) \\(.title) [\\(.author.login)] checks: \\([.statusCheckRollup[]?.conclusion] | join(","))"']);
    section('In progress', ['issue', 'list', '--label', 'status:doing', '--json', 'number,title,assignees', '--jq', '.[] | "#\\(.number) \\(.title) [\\([.assignees[].login] | join(","))]"']);
    section('Blocked', ['issue', 'list', '--label', 'status:blocked']);
    section('Demo path still open', ['issue', 'list', '--label', 'demo', '--state', 'open']);
    section(`CI on ${defaultBranch(root)}`, ['run', 'list', '--branch', defaultBranch(root), '--limit', '3']);
    return EXIT.ok;
  },
});

export const lanes = defineCommand({
  name: 'lanes',
  usage: 'lanes',
  summary: 'print each lane and the paths it owns',
  group: 'See the team',
  run() {
    const { lanes: owned, shared, integratorOnly } = loadLanes(checkoutRoot());
    for (const [name, lane] of Object.entries(owned)) say(`${name.padEnd(12)} ${lane.paths.join(', ')}`);
    say(`${'shared'.padEnd(12)} ${shared.join(', ')}`);
    say(`${'integrator'.padEnd(12)} only: ${integratorOnly.join(', ')}`);
    return EXIT.ok;
  },
});

export const brief = defineCommand({
  name: 'brief',
  usage: 'brief',
  summary: 'print the session brief: your lane, the paths you own and what changed (any agent starts here)',
  group: 'See the team',
  run() {
    const result = spawnSync(process.execPath, [SESSION_BRIEF], { input: JSON.stringify({ cwd: process.cwd() }), encoding: 'utf8' });
    try {
      say(JSON.parse(result.stdout).hookSpecificOutput.additionalContext);
    } catch {
      say(result.stdout || result.stderr || 'no brief: run this inside the repo');
    }
    return EXIT.ok;
  },
});
