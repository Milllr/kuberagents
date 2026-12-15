import fs from 'node:fs';
import path from 'node:path';
import { run, type RunResult } from './proc.ts';

const IN_PROGRESS_MARKERS = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'index.lock'];
const SECRET_LIKE = /(^|\/)(\.env(?!\.(example|sample|template)$)[^/]*|[^/]*\.(pem|key|p12|pfx|jks|keystore)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|[^/]*(credential|secret|service[-_]?account)[^/]*\.(json|ya?ml|txt|ini|cfg|toml))$/i;

export type GitOptions = { cwd?: string; timeout?: number; input?: string };

export type Snapshot = { head: string; branch: string | null; untracked: string[] };

export function git(args: readonly string[], { cwd, timeout, input }: GitOptions = {}): RunResult {
  return run('git', args, { cwd, timeout, input });
}

export function repoRoot(cwd: string): string | null {
  const result = git(['rev-parse', '--show-toplevel'], { cwd });
  return result.ok ? path.resolve(result.out) : null;
}

export function mainCheckout(cwd: string): string | null {
  const result = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd });
  return result.ok ? path.dirname(path.resolve(result.out)) : null;
}

function rebasingBranch(cwd: string): string | null {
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

export function currentBranch(cwd: string): string {
  const result = git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd });
  if (!result.ok) return '';
  return result.out === 'HEAD' ? (rebasingBranch(cwd) ?? result.out) : result.out;
}

export function defaultBranch(cwd: string): string {
  const head = git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { cwd });
  if (head.ok && head.out.startsWith('origin/')) return head.out.slice('origin/'.length);
  for (const candidate of ['main', 'master']) {
    if (git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${candidate}`], { cwd }).ok) return candidate;
  }
  return 'main';
}

export function baseRef(cwd: string): string {
  return `origin/${defaultBranch(cwd)}`;
}

export function isDefaultBranch(branch: string, cwd: string): boolean {
  return branch === 'main' || branch === 'master' || branch === defaultBranch(cwd);
}

export function fetchOrigin(cwd: string, timeout = 120_000): RunResult {
  return git(['fetch', 'origin', '--prune'], { cwd, timeout });
}

export function fastForwardDefault(root: string): { ok: boolean; skipped?: boolean; err?: string } {
  if (!isDefaultBranch(currentBranch(root), root)) return { ok: true, skipped: true };
  const merged = git(['merge', '--ff-only', '-q', baseRef(root)], { cwd: root, timeout: 60_000 });
  return merged.ok ? { ok: true } : { ok: false, err: merged.err.split('\n')[0] };
}

export function mergeBase(cwd: string, ref: string): string | null {
  const result = git(['merge-base', 'HEAD', ref], { cwd });
  return result.ok ? result.out : null;
}

function operationInProgress(cwd: string): boolean {
  const result = git(['rev-parse', ...IN_PROGRESS_MARKERS.flatMap((marker) => ['--git-path', marker])], { cwd });
  if (!result.ok) return false;
  return result.out.split('\n').some((marker) => fs.existsSync(path.resolve(cwd, marker.trim())));
}

export function hasChanges(cwd: string): boolean {
  const result = git(['status', '--porcelain'], { cwd });
  return result.ok && result.out.length > 0;
}

function stageWork(cwd: string): string[] {
  git(['add', '-u'], { cwd });
  const untracked = git(['ls-files', '-z', '--others', '--exclude-standard'], { cwd });
  const files = untracked.ok ? untracked.out.split('\0').filter(Boolean) : [];
  const kept = files.filter((file) => !SECRET_LIKE.test(file));
  if (kept.length) git(['add', '--pathspec-from-file=-', '--pathspec-file-nul'], { cwd, input: kept.join('\0') });
  return files.filter((file) => SECRET_LIKE.test(file));
}

export function commitAll(cwd: string, message: string): { committed: boolean; leftOut: string[] } {
  if (!hasChanges(cwd)) return { committed: false, leftOut: [] };
  const leftOut = stageWork(cwd);
  return { committed: git(['-c', 'kuba.guards=false', 'commit', '-q', '-m', message], { cwd }).ok, leftOut };
}

export function untrackedFiles(cwd: string): string[] {
  const listed = git(['ls-files', '-z', '--others', '--exclude-standard'], { cwd });
  return listed.ok ? listed.out.split('\0').filter(Boolean) : [];
}

export function snapshot(cwd: string): Snapshot | null {
  const head = git(['rev-parse', 'HEAD'], { cwd });
  const branch = git(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd });
  return head.ok ? { head: head.out, branch: branch.ok ? branch.out : null, untracked: untrackedFiles(cwd) } : null;
}

export function restoreSnapshot(cwd: string, saved: Snapshot | null | undefined): { restored: boolean; moved?: boolean; files?: number } {
  if (!saved?.head || !fs.existsSync(cwd)) return { restored: false };
  const branchNow = git(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd });
  const switched = Boolean(saved.branch) && (!branchNow.ok || branchNow.out !== saved.branch);
  if (switched && saved.branch) git(['checkout', '-q', '-f', saved.branch], { cwd });
  const moved = git(['rev-parse', 'HEAD'], { cwd }).out !== saved.head;
  const added = untrackedFiles(cwd).filter((file) => !saved.untracked.includes(file));
  const dirty = git(['status', '--porcelain', '--untracked-files=no'], { cwd }).out.length > 0;
  if (!switched && !moved && !dirty && !added.length) return { restored: false };
  if (moved || dirty) git(['reset', '-q', '--hard', saved.head], { cwd });
  for (const file of added) fs.rmSync(path.join(cwd, file), { force: true });
  return { restored: true, moved: moved || switched, files: added.length };
}

export type Lease = { branch: string; tip: string };

export function pushBranch(cwd: string, timeout = 120_000, lease?: Lease): RunResult {
  const plain = git(['push', '-u', 'origin', 'HEAD'], { cwd, timeout });
  if (plain.ok) return plain;
  const replace = lease ? [`--force-with-lease=refs/heads/${lease.branch}:${lease.tip}`] : ['--force-with-lease', '--force-if-includes'];
  return git(['push', ...replace, '-u', 'origin', 'HEAD'], { cwd, timeout });
}

export function checkpoint(cwd: string, issue: number): boolean {
  if (!fs.existsSync(cwd) || operationInProgress(cwd)) return false;
  commitAll(cwd, `wip: checkpoint (#${issue})`);
  return pushBranch(cwd, 60_000).ok;
}

export function changedFiles(cwd: string, base: string): { ok: true; files: string[] } | { ok: false; error: string } {
  const result = git(['diff', '--name-only', '--no-renames', '-z', `${base}...HEAD`], { cwd, timeout: 60_000 });
  return result.ok ? { ok: true, files: result.out.split('\0').filter(Boolean) } : { ok: false, error: result.err };
}

function slugify(text: string | null | undefined, maxLength = 24): string {
  const slug = String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLength)
    .replace(/_+$/g, '');
  return slug || 'task';
}

export function taskBranchName(lane: string, issue: number, title: string): string {
  return `${lane}/${issue}_${slugify(title)}`;
}

export function issueFromBranch(branch: string | null | undefined): number | null {
  const match = /^[^/]+\/(\d+)(?=_|$)/.exec(branch ?? '');
  return match ? Number(match[1]) : null;
}
