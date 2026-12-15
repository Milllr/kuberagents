import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { outcomeOf, type Agent, type Located, type RunOutcome } from '../core/agents.ts';
import { readJSON, readText } from '../core/files.ts';
import { killTree, pidAlive, type Env } from '../core/proc.ts';
import type { Task } from './state.ts';

const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'runner.ts');
const STALE_BEAT_MS = 60_000;
const START_GRACE_MS = 20_000;

export const HALTING_OUTCOMES: ReadonlySet<string> = new Set(['limited', 'account', 'wrong-mode']);

type ExitRecord = { code: number | null; signal: string | null };

export function startWorker(located: Pick<Located, 'file'>, { cwd, input, logFile, env, args }: { cwd: string; input: string; logFile: string; env: Env; args: string[] }): number | null {
  const request = JSON.stringify({ file: located.file, args });
  const child = spawn(process.execPath, [RUNNER, `${logFile}.alive`, logFile, request], { cwd, env, detached: true, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  child.stdin.end(input ?? '');
  child.unref();
  return child.pid ?? null;
}

function lastBeat(task: Pick<Task, 'logFile'>): number {
  try {
    return fs.statSync(`${task.logFile}.alive`).mtimeMs;
  } catch {
    return 0;
  }
}

export function workerAlive(task: Task): boolean {
  if (!task.pid || !task.logFile) return false;
  const beat = lastBeat(task);
  if (beat) return Date.now() - beat < STALE_BEAT_MS;
  return Date.now() - (task.savedAt ?? 0) < START_GRACE_MS && pidAlive(task.pid, task.savedAt);
}

export function stopWorker(task: Task): void {
  killTree(task.pid ?? undefined);
  task.pid = null;
}

export function summarizeRun(logFile: string | undefined, agent: Agent, expectedMode = 'auto'): RunOutcome & { log: string } {
  const log = logFile ? readText(logFile) : '';
  const record = logFile ? readJSON<ExitRecord | null>(`${logFile}.exit`, null) : null;
  const exit = record && !record.signal ? record.code : null;
  const summary = outcomeOf(agent, log, exit, expectedMode);
  return { ...summary, log };
}
