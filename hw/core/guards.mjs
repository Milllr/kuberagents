import fs from 'node:fs';
import { defaultBranch, git } from './git.mjs';
import { laneDecision } from './lanes.mjs';
import { Workspace } from './workspace.mjs';

export const HOOKS_PATH = 'hw/githooks';
export const GIT_HOOKS = ['pre-commit', 'commit-msg', 'pre-push'];

const AGENT_WORDS = 'claude|anthropic|codex|openai|copilot|gemini|jules|cursor|cursoragent|aider|devin|droid|qwen|grok|opencode|goose|windsurf|codeium|cline';
const AGENT_MENTION = new RegExp(`\\b(${AGENT_WORDS})\\b|\\[bot\\]|@ampcode\\.com|@aider\\.chat|@factory\\.ai|noreply@anthropic\\.com|\\bAI\\b`, 'i');
const CREDIT_TRAILER = /^\s*[A-Za-z-]+-by:/i;
const SESSION_TRAILER = new RegExp(`^\\s*(${AGENT_WORDS}|amp)[\\w-]*:\\s`, 'i');
const GENERATED_LINE = /^\s*(\u{1F916}\s*)?generated (with|by|using)\b/iu;
const AGENT_IDENT = /\[bot\]|\((aider|claude|codex|copilot|gemini|cursor|amp|droid)\)|noreply@anthropic\.com|noreply@openai\.com|@aider\.chat|cursoragent@cursor\.com|amp@ampcode\.com/i;

function guardsOff(cwd) {
  return git(['config', '--get', 'hw.guards'], { cwd }).out.trim().toLowerCase() === 'false';
}

export function withoutAttribution(text) {
  const kept = String(text ?? '')
    .split('\n')
    .filter((line) => {
      if (SESSION_TRAILER.test(line)) return false;
      if ((CREDIT_TRAILER.test(line) || GENERATED_LINE.test(line)) && (AGENT_MENTION.test(line) || /\u{1F916}/u.test(line))) return false;
      return true;
    });
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  return kept.length ? `${kept.join('\n')}\n` : '';
}

export function withoutDashes(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => (line.startsWith('#') ? line : line.replace(/\s+[–—]\s+/g, ', ').replace(/[–—]/g, '-')))
    .join('\n');
}

export function stagedOutsideLane(workspace) {
  const lane = workspace.lane;
  if (!lane || lane === 'integrator') return [];
  const listed = git(['diff', '--cached', '--name-only', '--no-renames', '-z'], { cwd: workspace.root });
  const files = listed.ok ? listed.out.split('\0').filter(Boolean) : [];
  return files
    .map((file) => ({ file, decision: laneDecision(workspace.lanes, { lane, file, branch: workspace.branch, onDefaultBranch: false }) }))
    .filter(({ decision }) => !decision.allow);
}

function refusal(lines) {
  return { ok: false, message: `${lines.join('\n')}\nThese are the team's git rules (AGENTS.md).` };
}

export function preCommit(cwd) {
  if (guardsOff(cwd)) return { ok: true };
  const workspace = Workspace.at(cwd);
  if (!workspace) return { ok: true };
  if (workspace.onDefaultBranch) return refusal(['Never commit on the default branch. Work happens on a lane branch in a task worktree: node hw new <issue number>']);
  for (const ident of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
    const who = git(['var', ident], { cwd }).out;
    if (AGENT_IDENT.test(who)) return refusal([`This commit would be ${ident === 'GIT_AUTHOR_IDENT' ? 'authored' : 'committed'} as an AI agent (${who.replace(/>.*$/, '>')}). Commits are made as the person whose laptop it is: set user.name and user.email to yours.`]);
  }
  const outside = stagedOutsideLane(workspace);
  if (outside.length) return refusal([`Lane ${workspace.lane} cannot commit these files:`, ...outside.map(({ file, decision }) => `  ${file}: ${decision.reason}`)]);
  return { ok: true };
}

export function commitMessage(cwd, file) {
  if (guardsOff(cwd) || !file || !fs.existsSync(file)) return { ok: true };
  const before = fs.readFileSync(file, 'utf8');
  const after = withoutDashes(withoutAttribution(before));
  if (after !== before) fs.writeFileSync(file, after);
  return { ok: true };
}

export function prePush(cwd, updates) {
  if (guardsOff(cwd)) return { ok: true };
  const names = new Set(['main', 'master', defaultBranch(cwd)]);
  for (const line of String(updates ?? '').split('\n')) {
    const [, , remoteRef] = line.trim().split(/\s+/);
    const branch = remoteRef?.startsWith('refs/heads/') ? remoteRef.slice('refs/heads/'.length) : null;
    if (branch && names.has(branch)) return refusal([`Never push to ${branch}. Ship the branch with node hw ship and let the merge queue merge it.`]);
  }
  return { ok: true };
}

export function installGuards(root) {
  const current = git(['config', '--get', 'core.hooksPath'], { cwd: root }).out.trim();
  if (current && current !== HOOKS_PATH) {
    return { installed: false, note: `core.hooksPath is ${current}, so the kit's git hooks (lanes, main, AI credit lines) are off here. CI still checks lanes and lint.` };
  }
  if (!current && !git(['config', 'core.hooksPath', HOOKS_PATH], { cwd: root }).ok) return { installed: false, note: 'could not set core.hooksPath, so the kit\'s git hooks are off here' };
  return { installed: true, note: null };
}
