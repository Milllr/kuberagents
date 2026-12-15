import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT, fail, usage } from '../core/errors.ts';
import { readJSON } from '../core/files.ts';
import { GitHub } from '../core/github.ts';
import { laneNames, loadLanes } from '../core/lanes.ts';
import { LABELS } from '../core/tasks.ts';
import { bad, checkoutRoot, ok, say, warn } from './output.ts';
import { defineCommand } from './command.ts';

const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

type RulesetRule = { type: string; parameters?: Record<string, unknown> };

type Ruleset = { rules: RulesetRule[] };

function createLabels(github: GitHub, root: string): number {
  const lanes = laneNames(loadLanes(root)).map((lane): [string, string, string] => [`lane:${lane}`, 'c5def5', `Lane ${lane}`]);
  let failures = 0;
  for (const [name, color, description] of [...lanes, ...LABELS]) {
    const created = github.ensureLabel(name, color, description);
    if (created.ok) ok(`label ${name}`);
    else {
      bad(`label ${name}: ${created.err}`);
      failures += 1;
    }
  }
  return failures;
}

function protectDefaultBranch(github: GitHub): boolean {
  if (github.hasRuleset('main')) {
    ok('main ruleset already there');
    return true;
  }
  const ruleset = readJSON<Ruleset | null>(path.join(KIT_ROOT, 'kuba', 'ruleset.json'), null) ?? fail('kuba/ruleset.json is missing or not valid JSON');
  if (github.createRuleset(ruleset).ok) {
    ok('main ruleset with a merge queue');
    return true;
  }
  const withoutQueue = {
    ...ruleset,
    rules: ruleset.rules
      .filter((rule) => rule.type !== 'merge_queue')
      .map((rule) => (rule.type === 'required_status_checks' ? { ...rule, parameters: { ...rule.parameters, strict_required_status_checks_policy: true } } : rule)),
  };
  const fallback = github.createRuleset(withoutQueue);
  if (fallback.ok) {
    warn('no merge queue here (it needs a public repo owned by an organization). Applied a ruleset that requires up to date branches; the builder keeps waiting PRs up to date instead');
    return true;
  }
  if (/upgrade|public/i.test(fallback.err)) {
    bad('GitHub will not enforce branch rules on this repo (a private repo on a free plan). Make it public or upgrade, then run node kuba adopt again. Until then nothing stops a push to main');
    return false;
  }
  bad(`ruleset: ${fallback.err}`);
  return false;
}

function configureRepository(github: GitHub, root: string): number {
  let failures = 0;
  const merges = github.configureMerges();
  if (merges.ok) ok('merge settings: squash only, auto merge on, delete merged branches');
  else {
    bad(`merge settings: ${merges.err}`);
    failures += 1;
  }
  failures += createLabels(github, root);
  if (!protectDefaultBranch(github)) failures += 1;
  const control = github.ensureControlIssue();
  if (control) ok(`control issue #${control.number}`);
  else {
    bad('control issue: could not create it');
    failures += 1;
  }
  return failures;
}

function finish(failures: number, next: string): number {
  say(failures ? `\n${failures} step(s) failed. Fix them, then run node kuba adopt inside a clone.` : `\n${next}`);
  return failures ? EXIT.failed : EXIT.ok;
}

export const init = defineCommand({
  name: 'init',
  usage: 'init <owner/repo> [--template <owner/repo>] [--private]',
  summary: 'create a team repo from this template and configure merges, labels and rules',
  group: 'Set up',
  options: { template: { type: 'string' }, private: { type: 'boolean' } },
  run({ positionals: [repo], values }) {
    if (!repo?.includes('/')) return usage(this.usage);
    const template = values.template ?? new GitHub({ cwd: KIT_ROOT }).repoName().out;
    if (!template) fail('could not tell which repo is the template; pass --template <owner/repo>');
    say(`Creating ${repo} from template ${template} ...`);
    const created = new GitHub().call(['repo', 'create', repo, values.private ? '--private' : '--public', '--template', template], { timeout: 120_000 });
    if (!created.ok && !/already exists/i.test(created.err)) fail(created.err);
    return finish(configureRepository(new GitHub({ repo }), KIT_ROOT), `Next: gh repo clone ${repo}, then inside it run node kuba invite <github user> for each teammate.`);
  },
});

export const adopt = defineCommand({
  name: 'adopt',
  usage: 'adopt',
  summary: 'configure the repo you are in: merges, labels, rules and the control issue',
  group: 'Set up',
  run() {
    const root = checkoutRoot();
    const github = new GitHub({ cwd: root });
    const name = github.repoName();
    if (!name.ok) fail(`could not tell which repo this is: ${name.err}`);
    say(`Setting up ${name.out} ...`);
    return finish(configureRepository(github, root), 'Next: everyone runs node kuba setup inside their clone.');
  },
});

export const labels = defineCommand({
  name: 'labels',
  usage: 'labels [owner/repo]',
  summary: 'create or update the team labels',
  group: 'Set up',
  run({ positionals: [repo] }) {
    const root = repo ? KIT_ROOT : checkoutRoot();
    const github = repo ? new GitHub({ repo }) : new GitHub({ cwd: root });
    return createLabels(github, root) ? EXIT.failed : EXIT.ok;
  },
});
