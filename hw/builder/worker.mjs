import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { outcomeOf } from '../core/agents.mjs';
import { readJSON, readText } from '../core/files.mjs';
import { killTree, pidAlive } from '../core/proc.mjs';

const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'runner.mjs');
const STALE_BEAT_MS = 60_000;
const START_GRACE_MS = 20_000;

export const HALTING_OUTCOMES = new Set(['limited', 'account', 'wrong-mode']);

export function startWorker(located, { cwd, input, logFile, env, args }) {
  const request = JSON.stringify({ file: located.file, args });
  const child = spawn(process.execPath, [RUNNER, `${logFile}.alive`, logFile, request], { cwd, env, detached: true, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  child.stdin.end(input ?? '');
  child.unref();
  return child.pid ?? null;
}

function lastBeat(task) {
  try {
    return fs.statSync(`${task.logFile}.alive`).mtimeMs;
  } catch {
    return 0;
  }
}

export function workerAlive(task) {
  if (!task?.pid || !task.logFile) return false;
  const beat = lastBeat(task);
  if (beat) return Date.now() - beat < STALE_BEAT_MS;
  return Date.now() - (task.savedAt ?? 0) < START_GRACE_MS && pidAlive(task.pid, task.savedAt);
}

export function stopWorker(task) {
  killTree(task.pid);
  task.pid = null;
}

export function summarizeRun(logFile, agent, expectedMode = 'auto') {
  const log = logFile ? readText(logFile) : '';
  const record = logFile ? readJSON(`${logFile}.exit`, null) : null;
  const exit = record && !record.signal ? record.code : null;
  const summary = outcomeOf(agent, log, exit, expectedMode);
  return { ...summary, log };
}
