import fs from 'node:fs';
import path from 'node:path';
import { run } from './proc.ts';

const IN_PROGRESS_MARKERS = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'index.lock'];
const SECRET_LIKE = /(^|\/)(\.env(?!\.(example|sample|template)$)[^/]*|[^/]*\.(pem|key|p12|pfx|jks|keystore)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|[^/]*(credential|secret|service[-_]?account)[^/]*\.(json|ya?ml|txt|ini|cfg|toml))$/i;

export function git(args, { cwd, timeout, input } = {}) {
  return run('git', args, { cwd, timeout, input });
}

export function repoRoot(cwd) {
  const result = git(['rev-parse', '--show-toplevel'], { cwd });
  return result.ok ? path.resolve(result.out) : null;
}

export function mainCheckout(cwd) {
  const result = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd });
  return result.ok ? path.dirname(path.resolve(result.out)) : null;
}

function rebasingBranch(cwd) {
  const markers = git(['rev-parse', '--git-path', 'rebase-merge/head-name', '--git-path', 'rebase-apply/head-name'], { cwd });
  for (const marker of markers.ok ? markers.out.split('\n') : []) {
    try {
      const head = fs.readFileSync(path.resolve(cwd, marker.trim()), 'utf8').trim();
      if (head.startsWith('refs/heads/')) return head.slice('refs/heads/'.length);
    } catch {
      continue;
    }
  }
  return null;
}

export function currentBranch(cwd) {
  const result = git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd });
  if (!result.ok) return '';
  return result.out === 'HEAD' ? (rebasingBranch(cwd) ?? result.out) : result.out;
}

export function defaultBranch(cwd) {
  const head = git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { cwd });
  if (head.ok && head.out.startsWith('origin/')) return head.out.slice('origin/'.length);
  for (const candidate of ['main', 'master']) {
    if (git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${candidate}`], { cwd }).ok) return candidate;
  }
  return 'main';
}

export function baseRef(cwd) {
  return `origin/${defaultBranch(cwd)}`;
}

export function isDefaultBranch(branch, cwd) {
  return branch === 'main' || branch === 'master' || branch === defaultBranch(cwd);
}

export function fetchOrigin(cwd, timeout = 120_000) {
  return git(['fetch', 'origin', '--prune'], { cwd, timeout });
}

export function fastForwardDefault(root) {
  if (!isDefaultBranch(currentBranch(root), root)) return { ok: true, skipped: true };
  const merged = git(['merge', '--ff-only', '-q', baseRef(root)], { cwd: root, timeout: 60_000 });
  return merged.ok ? { ok: true } : { ok: false, err: merged.err.split('\n')[0] };
}

export function mergeBase(cwd, ref) {
  const result = git(['merge-base', 'HEAD', ref], { cwd });
  return result.ok ? result.out : null;
}

function operationInProgress(cwd) {
  const result = git(['rev-parse', ...IN_PROGRESS_MARKERS.flatMap((marker) => ['--git-path', marker])], { cwd });
  if (!result.ok) return false;
  return result.out.split('\n').some((marker) => fs.existsSync(path.resolve(cwd, marker.trim())));
}

export function hasChanges(cwd) {
  const result = git(['status', '--porcelain'], { cwd });
  return result.ok && result.out.length > 0;
}

function stageWork(cwd) {
  git(['add', '-u'], { cwd });
  const untracked = git(['ls-files', '-z', '--others', '--exclude-standard'], { cwd });
  const files = untracked.ok ? untracked.out.split('\0').filter(Boolean) : [];
  const kept = files.filter((file) => !SECRET_LIKE.test(file));
  if (kept.length) git(['add', '--pathspec-from-file=-', '--pathspec-file-nul'], { cwd, input: kept.join('\0') });
  return files.filter((file) => SECRET_LIKE.test(file));
}

export function commitAll(cwd, message) {
  if (!hasChanges(cwd)) return { committed: false, leftOut: [] };
  const leftOut = stageWork(cwd);
  return { committed: git(['-c', 'kuba.guards=false', 'commit', '-q', '-m', message], { cwd }).ok, leftOut };
}

export function untrackedFiles(cwd) {
  const listed = git(['ls-files', '-z', '--others', '--exclude-standard'], { cwd });
  return listed.ok ? listed.out.split('\0').filter(Boolean) : [];
}

export function snapshot(cwd) {
  const head = git(['rev-parse', 'HEAD'], { cwd });
  const branch = git(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd });
  return head.ok ? { head: head.out, branch: branch.ok ? branch.out : null, untracked: untrackedFiles(cwd) } : null;
}

export function restoreSnapshot(cwd, saved) {
  if (!saved?.head || !fs.existsSync(cwd)) return { restored: false };
  const branchNow = git(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd });
  const switched = Boolean(saved.branch) && (!branchNow.ok || branchNow.out !== saved.branch);
  if (switched) git(['checkout', '-q', '-f', saved.branch], { cwd });
  const moved = git(['rev-parse', 'HEAD'], { cwd }).out !== saved.head;
  const added = untrackedFiles(cwd).filter((file) => !saved.untracked.includes(file));
  const dirty = git(['status', '--porcelain', '--untracked-files=no'], { cwd }).out.length > 0;
  if (!switched && !moved && !dirty && !added.length) return { restored: false };
  if (moved || dirty) git(['reset', '-q', '--hard', saved.head], { cwd });
  for (const file of added) fs.rmSync(path.join(cwd, file), { force: true });
  return { restored: true, moved: moved || switched, files: added.length };
}

export function pushBranch(cwd, timeout = 120_000) {
  const plain = git(['push', '-u', 'origin', 'HEAD'], { cwd, timeout });
  if (plain.ok) return plain;
  return git(['push', '--force-with-lease', '--force-if-includes', '-u', 'origin', 'HEAD'], { cwd, timeout });
}

export function checkpoint(cwd, issue) {
  if (!fs.existsSync(cwd) || operationInProgress(cwd)) return false;
  commitAll(cwd, `wip: checkpoint (#${issue})`);
  return pushBranch(cwd, 60_000).ok;
}

export function changedFiles(cwd, base) {
  const result = git(['diff', '--name-only', '--no-renames', '-z', `${base}...HEAD`], { cwd, timeout: 60_000 });
  return result.ok ? { ok: true, files: result.out.split('\0').filter(Boolean) } : { ok: false, error: result.err };
}

function slugify(text, maxLength = 24) {
  const slug = String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLength)
    .replace(/_+$/g, '');
  return slug || 'task';
}

export function taskBranchName(lane, issue, title) {
  return `${lane}/${issue}_${slugify(title)}`;
}

export function issueFromBranch(branch) {
  const match = /^[^/]+\/(\d+)(?=_|$)/.exec(branch ?? '');
  return match ? Number(match[1]) : null;
}
