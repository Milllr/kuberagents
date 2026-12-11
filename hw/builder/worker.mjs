import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readText } from '../core/files.mjs';
import { killTree, pidAlive } from '../core/proc.mjs';

const RUNNER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'runner.mjs');
const STALE_BEAT_MS = 60_000;
const START_GRACE_MS = 20_000;

const LIMIT_TEXT = /usage limit|limit reached|limit will reset|hit your limit|out of usage|rate limit/i;
const ACCOUNT_TEXT = /not signed in|authentication|invalid api key|\/login|oauth|account (is )?on hold|billing|credit balance/i;
const ACCOUNT_ERRORS = new Set(['authentication_failed', 'oauth_org_not_allowed', 'account_on_hold', 'billing_error', 'cloud_credential_error', 'model_not_found']);

export const HALTING_OUTCOMES = new Set(['limited', 'account', 'wrong-mode']);

export function startWorker(claude, { cwd, prompt, logFile, env, args }) {
  const request = JSON.stringify({ file: claude.file, args: [...claude.prefix, ...args] });
  const child = spawn(process.execPath, [RUNNER, `${logFile}.alive`, logFile, request], { cwd, env, detached: true, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  child.stdin.end(prompt);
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

function classify({ events, permissionMode, expectedMode, result, lastRetryError }) {
  if (!events) return { outcome: 'not-started', detail: 'no output' };
  if (permissionMode && permissionMode !== expectedMode) return { outcome: 'wrong-mode', detail: permissionMode };
  if (!result) return { outcome: 'interrupted', detail: 'no result' };
  if (!result.is_error) return { outcome: 'success', detail: result.subtype ?? 'success' };
  const text = String(result.result ?? result.subtype ?? '');
  const detail = text.split('\n')[0].slice(0, 160) || 'error';
  if (ACCOUNT_ERRORS.has(lastRetryError) || ACCOUNT_TEXT.test(text)) return { outcome: 'account', detail };
  if (lastRetryError === 'rate_limit' || LIMIT_TEXT.test(text)) return { outcome: 'limited', detail };
  return { outcome: 'error', detail };
}

export function summarizeRun(logFile, expectedMode = 'auto') {
  let events = 0;
  let sessionId = null;
  let permissionMode = null;
  let result = null;
  let lastRetryError = null;
  for (const line of (logFile ? readText(logFile) : '').split('\n')) {
    if (!line.startsWith('{')) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    events += 1;
    sessionId ??= event.session_id ?? null;
    if (event.type === 'system' && event.subtype === 'init') permissionMode = event.permissionMode ?? permissionMode;
    if (event.type === 'system' && event.subtype === 'api_retry') lastRetryError = event.error ?? lastRetryError;
    if (event.type === 'assistant' || event.type === 'user') lastRetryError = null;
    if (event.type === 'result') result = event;
  }
  return {
    sessionId: result?.session_id ?? sessionId,
    result,
    ...classify({ events, permissionMode, expectedMode, result, lastRetryError }),
  };
}
