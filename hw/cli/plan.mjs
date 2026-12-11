import fs from 'node:fs';
import path from 'node:path';
import { EXIT, fail, usage } from '../core/errors.mjs';
import { readJSON, writeJSONAtomic } from '../core/files.mjs';
import { GitHub } from '../core/github.mjs';
import { laneNames, loadLanes } from '../core/lanes.mjs';
import { loadFeatures } from '../core/spec.mjs';
import { STATUS, plannedIssueBody } from '../core/tasks.mjs';
import { checkoutRoot, mainRoot, ok, say } from './output.mjs';

function dependencyOrder(tasks, alreadyCreated) {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const ordered = [];
  const placed = new Set();
  const visit = (task, trail = []) => {
    if (alreadyCreated.has(task.id) || placed.has(task.id)) return;
    if (trail.includes(task.id)) fail(`dependency cycle: ${[...trail, task.id].join(' then ')}`);
    for (const dependency of task.depends ?? []) if (byId.has(dependency)) visit(byId.get(dependency), [...trail, task.id]);
    placed.add(task.id);
    ordered.push(task);
  };
  for (const task of tasks) visit(task);
  return ordered;
}

function validate(tasks, lanes, created, features) {
  const problems = [];
  const ids = new Set();
  const known = new Set([...tasks.map((task) => task.id), ...Object.keys(created)]);
  const featureIds = features ? new Set(features.map((feature) => String(feature.id))) : null;
  for (const [index, task] of tasks.entries()) {
    const name = task.id ?? `task ${index + 1}`;
    if (!task.id) problems.push(`${name} has no id`);
    else if (ids.has(task.id)) problems.push(`${task.id} appears twice`);
    ids.add(task.id);
    if (!task.title) problems.push(`${name} has no title`);
    if (!lanes.includes(task.lane)) problems.push(`${name} has unknown lane "${task.lane}" (lanes: ${lanes.join(', ')})`);
    if (task.feature && featureIds && !featureIds.has(String(task.feature))) problems.push(`${name} names feature ${task.feature}, which is not in docs/features.json`);
    for (const dependency of task.depends ?? []) {
      if (!known.has(dependency) && !/^\d+$/.test(String(dependency))) problems.push(`${name} depends on "${dependency}", which is not a task in the plan or an issue number`);
    }
  }
  if (problems.length) fail(`the plan has problems, so nothing was created:\n${problems.map((problem) => `  * ${problem}`).join('\n')}`);
}

export const plan = {
  name: 'plan',
  usage: 'plan apply <file>',
  summary: 'create the planned tasks as GitHub issues in dependency order (used by /plan)',
  group: 'Plan and build',
  run({ positionals: [action, file] }) {
    if (action !== 'apply' || !file) usage(this.usage);
    const root = mainRoot();
    const here = checkoutRoot();
    const planned = readJSON(path.resolve(process.cwd(), file), null) ?? fail(`could not read ${file} as JSON`);
    const tasks = planned.tasks ?? planned;
    if (!Array.isArray(tasks)) fail('the plan must be {"tasks": [...]}');
    const mapFile = path.join(root, '.hw', 'plan-map.json');
    const created = readJSON(mapFile, {});
    validate(tasks, laneNames(loadLanes(here)), created, loadFeatures(here));
    const github = new GitHub({ cwd: root });
    const ordered = dependencyOrder(tasks, new Set(Object.keys(created)));
    for (const task of ordered) {
      const depends = (task.depends ?? []).map((id) => created[id] ?? (/^\d+$/.test(String(id)) ? Number(id) : null)).filter(Boolean);
      const labels = [`lane:${task.lane}`, STATUS.todo, ...(task.demo ? ['demo'] : []), ...(task.kind === 'human' ? ['human'] : [])];
      const number = github.createIssue({ title: task.title, body: plannedIssueBody(task, depends), labels }) ?? fail(`could not create ${task.id} (${task.title})`);
      created[task.id] = number;
      fs.mkdirSync(path.dirname(mapFile), { recursive: true });
      writeJSONAtomic(mapFile, created);
      ok(`#${number} ${task.title} [${task.lane}]`);
    }
    say(`\n${ordered.length} issue(s) created; ${Object.keys(created).length} planned in total.`);
    return EXIT.ok;
  },
};
