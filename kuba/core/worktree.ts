import fs from 'node:fs';
import path from 'node:path';
import { readText } from './files.ts';
import type { Config } from './config.ts';
import { baseRef, currentBranch, fetchOrigin, git, taskBranchName } from './git.ts';
import type { RunResult } from './proc.ts';

const WORKTREE_DIR = path.join('.claude', 'worktrees');

export type WorktreeRef = { name: string; path: string };

export type OpenedWorktree =
  | { ok: true; name: string; path: string; branch: string; created: boolean; continued: boolean; copied: string[]; port?: number }
  | { ok: false; error: string };

type TaskIdentity = { lane: string; issue: number; title: string };

export function worktreeName(lane: string, issue: number): string {
  return `${lane}_${issue}`;
}

export function worktreesOf(root: string): string {
  return path.join(root, WORKTREE_DIR);
}

export function findWorktree(root: string, key: number | string): WorktreeRef | null {
  const folder = worktreesOf(root);
  if (!fs.existsSync(folder)) return null;
  const names = fs.readdirSync(folder);
  const name = names.includes(String(key)) ? String(key) : names.find((entry) => entry.endsWith(`_${key}`));
  return name ? { name, path: path.join(folder, name) } : null;
}

function firstRef(root: string, pattern: string): string | null {
  const result = git(['for-each-ref', '--format=%(refname:short)', pattern], { cwd: root });
  return result.ok ? result.out.split('\n').filter(Boolean)[0] ?? null : null;
}

function copyIncludedFiles(root: string, worktree: string): string[] {
  const listed = readText(path.join(root, '.worktreeinclude'))
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !line.includes('*'));
  const copied: string[] = [];
  for (const file of listed) {
    const source = path.join(root, file);
    if (!fs.existsSync(source)) continue;
    fs.mkdirSync(path.dirname(path.join(worktree, file)), { recursive: true });
    fs.copyFileSync(source, path.join(worktree, file));
    copied.push(file);
  }
  return copied;
}

function devPort(config: Pick<Config, 'devPortBase'>, issue: number): number {
  return Number(config.devPortBase || 3000) + (Number(issue) % 1000);
}

function writePort(worktree: string, port: number): void {
  const file = path.join(worktree, '.env.local');
  const kept = readText(file).split('\n').filter((line) => line && !line.startsWith('PORT='));
  fs.writeFileSync(file, [...kept, `PORT=${port}`, ''].join('\n'));
}

function addWorktree(root: string, target: string, { lane, issue, title }: TaskIdentity): { added: RunResult; branch: string; continued: boolean } {
  const local = firstRef(root, `refs/heads/${lane}/${issue}_*`);
  const remote = firstRef(root, `refs/remotes/origin/${lane}/${issue}_*`)?.replace(/^origin\//, '') ?? null;
  if (local) {
    const added = git(['worktree', 'add', target, local], { cwd: root, timeout: 120_000 });
    if (added.ok && remote === local) git(['merge', '--ff-only', '-q', `origin/${remote}`], { cwd: target, timeout: 60_000 });
    return { added, branch: local, continued: true };
  }
  if (remote) {
    const added = git(['worktree', 'add', '--track', '-b', remote, target, `origin/${remote}`], { cwd: root, timeout: 120_000 });
    return { added, branch: remote, continued: true };
  }
  const branch = taskBranchName(lane, issue, title);
  const added = git(['worktree', 'add', '--no-track', '-b', branch, target, baseRef(root)], { cwd: root, timeout: 120_000 });
  return { added, branch, continued: false };
}

export function openTaskWorktree({ root, config, lane, issue, title, fetch = true }: TaskIdentity & { root: string; config: Pick<Config, 'devPortBase'>; fetch?: boolean }): OpenedWorktree {
  const name = worktreeName(lane, issue);
  const target = path.join(worktreesOf(root), name);
  if (fetch) fetchOrigin(root);
  if (fs.existsSync(target)) {
    const branch = currentBranch(target);
    if (git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`], { cwd: target }).ok) git(['merge', '--ff-only', '-q', `origin/${branch}`], { cwd: target, timeout: 60_000 });
    return { ok: true, name, path: target, branch, created: false, continued: true, copied: [] };
  }
  git(['worktree', 'prune'], { cwd: root });
  fs.mkdirSync(worktreesOf(root), { recursive: true });
  const { added, branch, continued } = addWorktree(root, target, { lane, issue, title });
  if (!added.ok) return { ok: false, error: added.err };
  const copied = copyIncludedFiles(root, target);
  const port = devPort(config, issue);
  writePort(target, port);
  fs.mkdirSync(path.join(target, '.kuba'), { recursive: true });
  return { ok: true, name, path: target, branch, created: true, continued, copied, port };
}

export function removeTaskWorktree(root: string, { path: target, branch }: { path?: string | null; branch?: string | null }): { ok: boolean; err?: string } {
  const removed = target && fs.existsSync(target) ? git(['worktree', 'remove', '--force', target], { cwd: root, timeout: 120_000 }) : { ok: true };
  if (removed.ok && branch) git(['branch', '-D', branch], { cwd: root });
  return removed;
}
