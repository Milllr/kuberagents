import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT, fail, usage } from '../core/errors.mjs';
import { readJSON } from '../core/files.mjs';
import { GitHub } from '../core/github.mjs';
import { laneNames, loadLanes } from '../core/lanes.mjs';
import { LABELS } from '../core/tasks.mjs';
import { bad, checkoutRoot, ok, say } from './output.mjs';

const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function createLabels(github, root) {
  const lanes = laneNames(loadLanes(root)).map((lane) => [`lane:${lane}`, 'c5def5', `Lane ${lane}`]);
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

function protectDefaultBranch(github) {
  if (github.hasRuleset('main')) return ok('main ruleset already there');
  const ruleset = readJSON(path.join(KIT_ROOT, 'hw', 'ruleset.json'), null) ?? fail('hw/ruleset.json is missing or not valid JSON');
  if (github.createRuleset(ruleset).ok) return ok('main ruleset with a merge queue');
  const withoutQueue = {
    ...ruleset,
    rules: ruleset.rules
      .filter((rule) => rule.type !== 'merge_queue')
      .map((rule) => (rule.type === 'required_status_checks' ? { ...rule, parameters: { ...rule.parameters, strict_required_status_checks_policy: true } } : rule)),
  };
  const fallback = github.createRuleset(withoutQueue);
  if (fallback.ok) {
    return bad('no merge queue here (it needs a public repo owned by an organization). Applied a ruleset that requires up to date branches; the builder keeps waiting PRs up to date instead');
  }
  if (/upgrade|public/i.test(fallback.err)) {
    return bad('GitHub will not enforce branch rules on this repo (a private repo on a free plan). Make it public or upgrade, then run node hw adopt again. Until then nothing stops a push to main');
  }
  return bad(`ruleset: ${fallback.err}`);
}

function configureRepository(github, root) {
  const merges = github.configureMerges();
  if (merges.ok) ok('merge settings: squash only, auto merge on, delete merged branches');
  else bad(`merge settings: ${merges.err}`);
  createLabels(github, root);
  protectDefaultBranch(github);
  const control = github.ensureControlIssue();
  if (control) ok(`control issue #${control.number}`);
  else bad('control issue: could not create it');
}

export const init = {
  name: 'init',
  usage: 'init <owner/repo> [--template <owner/repo>] [--private]',
  summary: 'create a team repo from this template and configure merges, labels and rules',
  group: 'Set up',
  options: { template: { type: 'string' }, private: { type: 'boolean' } },
  run({ positionals: [repo], values }) {
    if (!repo?.includes('/')) usage(this.usage);
    const template = values.template ?? new GitHub({ cwd: KIT_ROOT }).repoName().out;
    if (!template) fail('could not tell which repo is the template; pass --template <owner/repo>');
    say(`Creating ${repo} from template ${template} ...`);
    const created = new GitHub().call(['repo', 'create', repo, values.private ? '--private' : '--public', '--template', template], { timeout: 120_000 });
    if (!created.ok && !/already exists/i.test(created.err)) fail(created.err);
    configureRepository(new GitHub({ repo }), KIT_ROOT);
    say(`\nNext: gh repo clone ${repo}, then everyone runs node hw setup inside it.`);
    return EXIT.ok;
  },
};

export const adopt = {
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
    configureRepository(github, root);
    say('\nNext: everyone runs node hw setup inside their clone.');
    return EXIT.ok;
  },
};

export const labels = {
  name: 'labels',
  usage: 'labels [owner/repo]',
  summary: 'create or update the team labels',
  group: 'Set up',
  run({ positionals: [repo] }) {
    const root = repo ? KIT_ROOT : checkoutRoot();
    const github = repo ? new GitHub({ repo }) : new GitHub({ cwd: root });
    return createLabels(github, root) ? EXIT.failed : EXIT.ok;
  },
};
