import fs from 'node:fs';
import path from 'node:path';
import { defaultBranch, git } from './git.ts';
import { laneDecision, type LaneDecision } from './lanes.ts';
import { Workspace } from './workspace.ts';

export type GuardResult = { ok: boolean; message?: string };

export const HOOKS_PATH = 'kuba/githooks';
export const GIT_HOOKS = ['pre-commit', 'commit-msg', 'pre-push'];

const AGENT_NAMES = new Set([
  'claude', 'claude code', 'anthropic', 'codex', 'openai codex', 'copilot', 'github copilot', 'gemini', 'gemini cli', 'gemini code assist',
  'jules', 'cursor', 'cursor agent', 'amp', 'aider', 'droid', 'factory droid', 'opencode', 'goose', 'grok', 'grok build', 'qwen', 'qwen code', 'devin',
]);
const AGENT_EMAIL = /noreply@anthropic\.com|noreply@openai\.com|@aider\.chat|@ampcode\.com|@cursor\.com|@factory\.ai|copilot@users\.noreply\.github\.com|\[bot\]@users\.noreply\.github\.com/i;
const AGENT_TOOLS = 'claude code|claude|codex|gemini cli|gemini|github copilot|copilot|cursor|amp|aider|opencode|goose|droid|factory|grok|qwen code|qwen|jules|devin';
const GENERATED_LINE = new RegExp(`^\\s*(\\u{1F916}\\s*generated\\b|generated (with|by|using) \\[?(${AGENT_TOOLS})\\b)`, 'iu');
const SESSION_KEY = /^(claude|codex|gemini|copilot|cursor|amp|droid|opencode|goose|grok|qwen|aider)-(session|thread)(-id)?$/i;
const TRAILER = /^([A-Za-z0-9][A-Za-z0-9-]*):\s+(.*)$/;
const EM_DASH = '\u2014';
const EN_DASH = '\u2013';
const SPACED_DASH = new RegExp(`\\s+[${EN_DASH}${EM_DASH}]\\s+`, 'g');
const ANY_DASH = new RegExp(`[${EN_DASH}${EM_DASH}]`, 'g');

function guardsOff(cwd: string): boolean {
  return git(['config', '--get', 'kuba.guards'], { cwd }).out.trim().toLowerCase() === 'false';
}

export function isAgentIdentity(value: string): boolean {
  const text = String(value ?? '').trim();
  const name = text.replace(/\s*<[^>]*>.*$/, '').trim().toLowerCase();
  return AGENT_NAMES.has(name) || /^aider \(/.test(name) || /\[bot\]$/.test(name) || /\((aider|claude|codex|copilot|gemini|cursor|amp|droid)\)$/.test(name) || AGENT_EMAIL.test(text);
}

function isAgentTrailer(line: string): boolean {
  const [, key = '', value = ''] = TRAILER.exec(line.trim()) ?? [];
  if (!key) return false;
  if (SESSION_KEY.test(key)) return true;
  return /-by$/i.test(key) && isAgentIdentity(value);
}

function trailerStart(lines: readonly string[]): number {
  const filled = (index: number) => Boolean(lines[index]?.trim());
  let end = lines.length;
  while (end > 0 && !filled(end - 1)) end -= 1;
  let start = end;
  while (start > 0 && filled(start - 1)) start -= 1;
  const block = lines.slice(start, end);
  return start > 0 && block.length && block.every((line) => TRAILER.test(line.trim())) ? start : end;
}

export function withoutAttribution(text: string): string {
  const lines = String(text ?? '').split('\n');
  const trailers = trailerStart(lines);
  const kept = lines.filter((line, index) => !GENERATED_LINE.test(line) && !(index >= trailers && isAgentTrailer(line)));
  while (kept.length && !kept.at(-1)?.trim()) kept.pop();
  return kept.length ? `${kept.join('\n')}\n` : '';
}

export function withoutDashes(text: string): string {
  return String(text ?? '')
    .split('\n')
    .map((line) => (line.startsWith('#') ? line : line.replace(SPACED_DASH, ', ').replace(ANY_DASH, '-')))
    .join('\n');
}

function merging(cwd: string): boolean {
  return git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd }).ok;
}

export function stagedOutsideLane(workspace: Workspace): { file: string; decision: LaneDecision }[] {
  const lane = workspace.lane;
  if (!lane || lane === 'integrator' || merging(workspace.root)) return [];
  const listed = git(['diff', '--cached', '--name-only', '--no-renames', '-z'], { cwd: workspace.root });
  const files = listed.ok ? listed.out.split('\0').filter(Boolean) : [];
  return files
    .map((file) => ({ file, decision: laneDecision(workspace.lanes, { lane, file, branch: workspace.branch, onDefaultBranch: false }) }))
    .filter(({ decision }) => !decision.allow);
}

function refusal(lines: readonly string[]): GuardResult {
  return { ok: false, message: `${lines.join('\n')}\nThese are the team's git rules (AGENTS.md).` };
}

const READ_ONLY = () => process.env.KUBA_READ_ONLY === '1';

export function preCommit(cwd: string): GuardResult {
  if (guardsOff(cwd)) return { ok: true };
  if (READ_ONLY()) return refusal(['This run is a review or an audit, so it reads and reports. It does not commit.']);
  const workspace = Workspace.at(cwd);
  if (!workspace) return { ok: true };
  if (workspace.onDefaultBranch) return refusal(['Never commit on the default branch. Work happens on a lane branch in a task worktree: node kuba new <issue number>']);
  for (const ident of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
    const who = git(['var', ident], { cwd }).out.replace(/>.*$/, '>');
    if (isAgentIdentity(who)) return refusal([`This commit would be ${ident === 'GIT_AUTHOR_IDENT' ? 'authored' : 'committed'} as an AI agent (${who}). Commits are made as the person whose laptop it is: set user.name and user.email to yours.`]);
  }
  const outside = stagedOutsideLane(workspace);
  if (outside.length) return refusal([`Lane ${workspace.lane} cannot commit these files:`, ...outside.map(({ file, decision }) => `  ${file}: ${decision.reason}`)]);
  return { ok: true };
}

export function commitMessage(cwd: string, file: string | undefined): GuardResult {
  if (guardsOff(cwd) || !file || !fs.existsSync(file)) return { ok: true };
  const before = fs.readFileSync(file, 'utf8');
  const after = withoutDashes(withoutAttribution(before));
  if (after !== before) fs.writeFileSync(file, after);
  return { ok: true };
}

export function prePush(cwd: string, updates: string): GuardResult {
  if (guardsOff(cwd)) return { ok: true };
  if (READ_ONLY()) return refusal(['This run is a review or an audit, so it reads and reports. It does not push.']);
  const names = new Set(['main', 'master', defaultBranch(cwd)]);
  for (const line of String(updates ?? '').split('\n')) {
    const [, , remoteRef] = line.trim().split(/\s+/);
    const branch = remoteRef?.startsWith('refs/heads/') ? remoteRef.slice('refs/heads/'.length) : null;
    if (branch && names.has(branch)) return refusal([`Never push to ${branch}. Ship the branch with node kuba ship and let the merge queue merge it.`]);
  }
  return { ok: true };
}

export function installGuards(root: string): { installed: boolean; note: string | null } {
  const current = git(['config', '--get', 'core.hooksPath'], { cwd: root }).out.trim();
  if (current && current !== HOOKS_PATH && !fs.existsSync(path.resolve(root, current))) {
    return { installed: false, note: `core.hooksPath is ${current}, a folder that does not exist, so no git hooks run here. To turn the kit's hooks on: git config core.hooksPath ${HOOKS_PATH}` };
  }
  if (current && current !== HOOKS_PATH) {
    return { installed: false, note: `core.hooksPath is ${current}, so the kit's git hooks (lanes, main, AI credit lines) are off here. CI still checks lanes and lint.` };
  }
  if (!current && !git(['config', 'core.hooksPath', HOOKS_PATH], { cwd: root }).ok) return { installed: false, note: 'could not set core.hooksPath, so the kit\'s git hooks are off here' };
  return { installed: true, note: null };
}
