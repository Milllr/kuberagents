import fs from 'node:fs';
import path from 'node:path';
import { EXIT, fail, usage } from '../core/errors.ts';
import { readJSON, writeJSONAtomic } from '../core/files.ts';
import { GitHub } from '../core/github.ts';
import { laneNames, loadLanes } from '../core/lanes.ts';
import { loadFeatures, type Feature } from '../core/spec.ts';
import { isRecord, isTextList } from '../core/shapes.ts';
import { STATUS, plannedIssueBody, type PlannedTask } from '../core/tasks.ts';
import { checkoutRoot, mainRoot, ok, say } from './output.ts';
import { defineCommand } from './command.ts';

type CreatedIssues = Record<string, number>;

function dependencyOrder(tasks: readonly PlannedTask[], alreadyCreated: ReadonlySet<string>): PlannedTask[] {
  const byId = new Map(tasks.map((task) => [String(task.id), task]));
  const ordered: PlannedTask[] = [];
  const placed = new Set<string>();
  const visit = (task: PlannedTask, trail: string[] = []) => {
    const id = String(task.id);
    if (alreadyCreated.has(id) || placed.has(id)) return;
    if (trail.includes(id)) fail(`dependency cycle: ${[...trail, id].join(' then ')}`);
    for (const dependency of task.depends ?? []) {
      const next = byId.get(String(dependency));
      if (next) visit(next, [...trail, id]);
    }
    placed.add(id);
    ordered.push(task);
  };
  for (const task of tasks) visit(task);
  return ordered;
}

const TEXT_FIELDS = ['title', 'lane', 'kind', 'objective', 'outOfScope', 'notes'] as const;
const TEXT_LISTS = ['paths', 'acceptance', 'tests', 'screens'] as const;

function shapeProblems(task: Record<string, unknown>, name: string): string[] {
  const problems: string[] = [];
  for (const key of TEXT_FIELDS) if (task[key] !== undefined && typeof task[key] !== 'string') problems.push(`${name}: ${key} must be text`);
  for (const key of TEXT_LISTS) if (task[key] !== undefined && !isTextList(task[key])) problems.push(`${name}: ${key} must be a list of text`);
  if (task.priority !== undefined && !Number.isInteger(task.priority)) problems.push(`${name}: priority must be a whole number`);
  if (task.demo !== undefined && typeof task.demo !== 'boolean') problems.push(`${name}: demo must be true or false`);
  if (task.feature !== undefined && typeof task.feature !== 'string' && typeof task.feature !== 'number') problems.push(`${name}: feature must be a feature id`);
  const depends = task.depends;
  if (depends !== undefined && !(Array.isArray(depends) && depends.every((entry) => typeof entry === 'string' || typeof entry === 'number'))) {
    problems.push(`${name}: depends must be a list of task ids or issue numbers`);
  }
  return problems;
}

function validate(entries: readonly unknown[], lanes: readonly string[], created: CreatedIssues, features: readonly Feature[] | null): PlannedTask[] {
  const problems: string[] = [];
  const tasks = entries.filter(isRecord);
  if (tasks.length !== entries.length) problems.push('every task in the plan must be an object');
  const ids = new Set<string>();
  const known = new Set([...tasks.map((task) => String(task.id)), ...Object.keys(created)]);
  const featureIds = features ? new Set(features.map((feature) => String(feature.id))) : null;
  for (const [index, task] of tasks.entries()) {
    const id = typeof task.id === 'string' || typeof task.id === 'number' ? String(task.id) : '';
    const name = id || `task ${index + 1}`;
    if (!id) problems.push(`${name} has no id`);
    else if (ids.has(id)) problems.push(`${id} appears twice`);
    ids.add(id);
    problems.push(...shapeProblems(task, name));
    if (!task.title) problems.push(`${name} has no title`);
    if (typeof task.lane !== 'string' || !lanes.includes(task.lane)) problems.push(`${name} has unknown lane "${String(task.lane)}" (lanes: ${lanes.join(', ')})`);
    if (task.feature !== undefined && featureIds && !featureIds.has(String(task.feature))) problems.push(`${name} names feature ${String(task.feature)}, which is not in docs/features.json`);
    for (const dependency of Array.isArray(task.depends) ? task.depends : []) {
      if (!known.has(String(dependency)) && !/^\d+$/.test(String(dependency))) problems.push(`${name} depends on "${String(dependency)}", which is not a task in the plan or an issue number`);
    }
  }
  if (problems.length) fail(`the plan has problems, so nothing was created:\n${problems.map((problem) => `  * ${problem}`).join('\n')}`);
  return tasks.map((task) => ({ ...task, id: String(task.id) }) as PlannedTask);
}

function issueNumberOf(id: string | number, created: CreatedIssues): number | null {
  const known = Object.hasOwn(created, String(id)) ? created[String(id)] : undefined;
  return known ?? (/^\d+$/.test(String(id)) ? Number(id) : null);
}

export const plan = defineCommand({
  name: 'plan',
  usage: 'plan apply <file>',
  summary: 'create the planned tasks as GitHub issues in dependency order (used by /plan)',
  group: 'Plan and build',
  run({ positionals: [action, file] }) {
    if (action !== 'apply' || !file) return usage(this.usage);
    const root = mainRoot();
    const here = checkoutRoot();
    const planned = readJSON<{ tasks?: unknown } | unknown[] | null>(path.resolve(process.cwd(), file), null) ?? fail(`could not read ${file} as JSON`);
    const tasks: unknown = Array.isArray(planned) ? planned : planned.tasks;
    if (!Array.isArray(tasks)) return fail('the plan must be {"tasks": [...]}');
    const mapFile = path.join(root, '.kuba', 'plan-map.json');
    const created = readJSON<CreatedIssues>(mapFile, {});
    const plannedTasks = validate(tasks, laneNames(loadLanes(here)), created, loadFeatures(here));
    const github = new GitHub({ cwd: root });
    const ordered = dependencyOrder(plannedTasks, new Set(Object.keys(created)));
    for (const task of ordered) {
      const depends = (task.depends ?? []).map((id) => issueNumberOf(id, created)).filter((number): number is number => number !== null);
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
});
