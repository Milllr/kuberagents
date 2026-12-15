import { COMMAND_KEYS, isCommandKey, loadConfig, type CommandKey } from '../core/config.ts';
import { EXIT, fail, usage } from '../core/errors.ts';
import { baseRef, changedFiles, git } from '../core/git.ts';
import { laneDecision, laneFromBranch, loadLanes } from '../core/lanes.ts';
import { runShell } from '../core/proc.ts';
import { describeLint, lintRepository } from '../core/rules.ts';
import { checkoutRoot, ok, say } from './output.ts';
import { defineCommand } from './command.ts';

function runConfigured(which: CommandKey): number {
  const root = checkoutRoot();
  const command = loadConfig(root)[which];
  if (!command) {
    say(`kuba/config.json has no "${which}" command yet; skipping. /spec fills it in once the stack is picked.`);
    return EXIT.ok;
  }
  say(`> ${command}`);
  return runShell(command, { cwd: root, inherit: true, timeout: which === 'dev' ? 0 : 1_800_000 }).code ?? EXIT.failed;
}

export const lint = defineCommand({
  name: 'lint',
  usage: 'lint [<base>] [--all]',
  summary: 'find comments and banned patterns in the lines this branch changed (--all: every file)',
  group: 'Checks',
  options: { all: { type: 'boolean' } },
  run({ positionals: [base], values }) {
    const root = checkoutRoot();
    const fallback = git(['rev-parse', '--verify', '--quiet', baseRef(root)], { cwd: root }).ok ? baseRef(root) : undefined;
    const result = lintRepository(root, { base: values.all ? undefined : (base ?? fallback), all: Boolean(values.all) });
    say(describeLint(result));
    return result.ok ? EXIT.ok : EXIT.failed;
  },
});

export const lanecheck = defineCommand({
  name: 'lanecheck',
  usage: 'lanecheck <base> <branch>',
  summary: 'CI: fail if a branch changed files outside its lane',
  group: 'Checks',
  run({ positionals: [base, branch] }) {
    if (!base || !branch) return usage(this.usage);
    const root = checkoutRoot();
    const lanes = loadLanes(root);
    const lane = laneFromBranch(branch, lanes);
    if (!lane) {
      say(`Branch ${branch} has no lane prefix, so the lane check is skipped. Team branches look like web/12_login.`);
      return EXIT.ok;
    }
    const diff = changedFiles(root, base);
    if (!diff.ok) return fail(diff.error);
    const outside = diff.files.filter((file) => !laneDecision(lanes, { lane, file, branch, onDefaultBranch: false }).allow);
    if (outside.length) {
      say(`Lane ${lane} changed files it does not own:\n${outside.map((file) => `  ${file}`).join('\n')}\nMove those changes to the owning lane, or rename the branch to integrator/... with the integrator's agreement.`);
      return EXIT.failed;
    }
    ok(`${diff.files.length} changed file(s), all inside lane ${lane}`);
    return EXIT.ok;
  },
});

export const runCommand = defineCommand({
  name: 'run',
  usage: `run <${COMMAND_KEYS.join('|')}>`,
  summary: 'run a command from kuba/config.json in this checkout',
  group: 'Checks',
  run({ positionals: [which] }) {
    if (!isCommandKey(which)) return usage(this.usage);
    return runConfigured(which);
  },
});

export const check = defineCommand({
  name: 'check',
  usage: 'check',
  summary: 'run the full check from kuba/config.json (CI runs the same)',
  group: 'Checks',
  run() {
    return runConfigured('check');
  },
});
