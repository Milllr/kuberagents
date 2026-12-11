import path from 'node:path';
import { readJSON, readText } from './files.mjs';
import { parseHwBlock } from './tasks.mjs';

export const SPEC_FILE = 'docs/SPEC.md';
export const FEATURES_FILE = 'docs/features.json';

const HEADING = /^#{1,2}\s+(.+?)\s*#*\s*$/;
const LIST_ITEM = /^\s*(?:[*+-]|\d+[.)])\s+(.*\S)\s*$/;
const PLACEHOLDER = /^(?:none|nothing|n\/a)\.?$/i;

export function openQuestions(specText) {
  const questions = [];
  let inside = false;
  for (const line of specText.split('\n')) {
    const heading = HEADING.exec(line);
    if (heading) {
      inside = /^open questions$/i.test(heading[1]);
      continue;
    }
    const item = inside ? LIST_ITEM.exec(line) : null;
    if (item && !PLACEHOLDER.test(item[1])) questions.push(item[1]);
  }
  return questions;
}

export function loadFeatures(root) {
  const raw = readJSON(path.join(root, FEATURES_FILE), null);
  const features = Array.isArray(raw) ? raw : raw?.features;
  return Array.isArray(features) ? features : null;
}

function filled(list) {
  return Array.isArray(list) && list.some((entry) => String(entry).trim());
}

export function specProblems(root, lanes) {
  const problems = [];
  const spec = readText(path.join(root, SPEC_FILE));
  if (!spec.trim()) problems.push(`${SPEC_FILE} is missing. /spec writes it once the grill is done.`);
  for (const question of openQuestions(spec)) problems.push(`still open in ${SPEC_FILE}: ${question}`);
  const features = loadFeatures(root);
  if (!features?.length) {
    problems.push(`${FEATURES_FILE} is missing or lists no features.`);
    return problems;
  }
  const seen = new Set();
  for (const [index, feature] of features.entries()) {
    const name = feature.id ?? `feature ${index + 1}`;
    if (!feature.id) problems.push(`${name} in ${FEATURES_FILE} has no id`);
    else if (seen.has(feature.id)) problems.push(`${feature.id} appears twice in ${FEATURES_FILE}`);
    seen.add(feature.id);
    if (!feature.title) problems.push(`${name} has no title`);
    if (!lanes.includes(feature.lane)) problems.push(`${name} has lane "${feature.lane ?? ''}", which is not in hw/lanes.json`);
    if (!filled(feature.acceptance)) problems.push(`${name} has no acceptance steps, so nobody can tell when it is done`);
    if (!filled(feature.tests)) problems.push(`${name} names no tests that prove it`);
  }
  return problems;
}

export function uncoveredFeatures(features, issues) {
  const covered = new Set(issues.map((issue) => parseHwBlock(issue.body ?? '').feature).filter(Boolean));
  return (features ?? []).map((feature) => feature.id).filter((id) => id && !covered.has(id));
}

export function readinessProblems(phase, { root, lanes, issues }) {
  if (phase !== 'plan' && phase !== 'build') return [];
  const problems = specProblems(root, lanes);
  if (phase !== 'build' || problems.length) return problems;
  const all = issues();
  if (!all) return ['GitHub did not answer, so the plan could not be checked against the features. Try again.'];
  return uncoveredFeatures(loadFeatures(root), all).map((id) => `feature ${id} has no task yet. Run /plan again to add one.`);
}
