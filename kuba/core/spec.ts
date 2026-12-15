import path from 'node:path';
import { readJSON, readText } from './files.ts';
import { parseTaskBlock } from './tasks.ts';

export type Feature = { id?: string | number; title?: string; lane?: string; acceptance?: unknown[]; tests?: unknown[] };

export const SPEC_FILE = 'docs/SPEC.md';
export const FEATURES_FILE = 'docs/features.json';

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;
const LIST_ITEM = /^\s*(?:[*+-]|\d+[.)])\s+(?:\[( |x|X)\]\s*)?(.*\S)\s*$/;
const PLACEHOLDER = /^(?:none|nothing|n\/a)\b/i;

export function openQuestions(specText: string): string[] {
  const questions: string[] = [];
  let level = 0;
  let fenced = false;
  for (const line of specText.split('\n')) {
    if (FENCE.test(line)) fenced = !fenced;
    if (fenced || FENCE.test(line)) continue;
    const heading = HEADING.exec(line);
    if (heading?.[1] && heading[2]) {
      if (/^open questions\W*$/i.test(heading[2])) level = heading[1].length;
      else if (level && heading[1].length <= level) level = 0;
      continue;
    }
    const item = level ? LIST_ITEM.exec(line) : null;
    if (item?.[2] && !/x/i.test(item[1] ?? '') && !PLACEHOLDER.test(item[2])) questions.push(item[2]);
  }
  return questions;
}

export function loadFeatures(root: string): Feature[] | null {
  const raw = readJSON<Feature[] | { features?: unknown } | null>(path.join(root, FEATURES_FILE), null);
  const features = Array.isArray(raw) ? raw : raw?.features;
  return Array.isArray(features) ? features.filter((feature): feature is Feature => typeof feature === 'object' && feature !== null) : null;
}

function filled(list: unknown): boolean {
  return Array.isArray(list) && list.some((entry) => String(entry).trim());
}

export function specProblems(root: string, lanes: readonly string[]): string[] {
  const problems: string[] = [];
  const spec = readText(path.join(root, SPEC_FILE));
  if (!spec.trim()) problems.push(`${SPEC_FILE} is missing. /spec writes it once the grill is done.`);
  for (const question of openQuestions(spec)) problems.push(`still open in ${SPEC_FILE}: ${question}`);
  const features = loadFeatures(root);
  if (!features?.length) {
    problems.push(`${FEATURES_FILE} is missing or lists no features.`);
    return problems;
  }
  const seen = new Set<string>();
  for (const [index, feature] of features.entries()) {
    const name = feature.id ?? `feature ${index + 1}`;
    if (!feature.id) problems.push(`${name} in ${FEATURES_FILE} has no id`);
    else if (seen.has(String(feature.id))) problems.push(`${feature.id} appears twice in ${FEATURES_FILE}`);
    seen.add(String(feature.id));
    if (!feature.title) problems.push(`${name} has no title`);
    if (!lanes.includes(feature.lane ?? '')) problems.push(`${name} has lane "${feature.lane ?? ''}", which is not in kuba/lanes.json`);
    if (!filled(feature.acceptance)) problems.push(`${name} has no acceptance steps, so nobody can tell when it is done`);
    if (!filled(feature.tests)) problems.push(`${name} names no tests that prove it`);
  }
  return problems;
}

export function uncoveredFeatures(features: readonly Feature[] | null, issues: readonly { body?: string }[]): (string | number)[] {
  const covered = new Set(issues.map((issue) => String(parseTaskBlock(issue.body ?? '').feature)).filter(Boolean));
  return (features ?? []).map((feature) => feature.id).filter((id): id is string | number => id !== undefined && id !== '' && !covered.has(String(id)));
}

export function readinessProblems(phase: string, { root, lanes, issues }: { root: string; lanes: readonly string[]; issues: () => readonly { body?: string }[] | null }): string[] {
  if (phase !== 'plan' && phase !== 'build') return [];
  const problems = specProblems(root, lanes);
  if (phase !== 'build' || problems.length) return problems;
  const all = issues();
  if (!all) return ['GitHub did not answer, so the plan could not be checked against the features. Try again.'];
  return uncoveredFeatures(loadFeatures(root), all).map((id) => `feature ${id} has no task yet. Run /plan again to add one.`);
}
