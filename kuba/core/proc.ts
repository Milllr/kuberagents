import { spawn, spawnSync, type ChildProcess, type StdioOptions } from 'node:child_process';
import { statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { errorCode } from './errors.ts';

export const IS_WINDOWS = process.platform === 'win32';

const LINE_BREAK = /[\r\n]/;

export type Env = NodeJS.ProcessEnv;

export type RunResult = { ok: boolean; code: number | null; out: string; err: string };

export type RunOptions = { cwd?: string; timeout?: number; env?: Env; input?: string; verbatim?: boolean };

export type ShellResult = { ok: boolean; code: number | null; out: string };

export type ShellOptions = { cwd?: string; timeout?: number; env?: Env; inherit?: boolean };

export function run(command: string, args: readonly string[] = [], { cwd, timeout = 30_000, env = process.env, input, verbatim = false }: RunOptions = {}): RunResult {
  const result = spawnSync(command, args, {
    cwd,
    env,
    input,
    timeout,
    encoding: 'utf8',
    windowsHide: true,
    windowsVerbatimArguments: verbatim,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    ok: result.status === 0,
    code: result.status,
    out: (result.stdout ?? '').trim(),
    err: (result.stderr ?? '').trim() || (result.error ? result.error.message : ''),
  };
}

export function runShell(line: string, { cwd, timeout = 600_000, env = process.env, inherit = false }: ShellOptions = {}): ShellResult {
  const result = spawnSync(line, {
    cwd,
    env,
    timeout,
    shell: true,
    encoding: 'utf8',
    windowsHide: true,
    stdio: inherit ? 'inherit' : 'pipe',
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    ok: result.status === 0,
    code: result.status,
    out: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim(),
  };
}

export function quoteForShell(value: string): string {
  if (IS_WINDOWS) return `"${neutralizePercent(String(value).replace(/"/g, '""'))}"`;
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function isFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

export function findExecutable(name: string, env: Env = process.env): string | null {
  const searchPath = env.PATH ?? env.Path ?? '';
  const extensions = IS_WINDOWS ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of searchPath.split(path.delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = path.join(dir, `${name}${extension.toLowerCase()}`);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

function neutralizePercent(text: string): string {
  return text.replace(/%/g, '%%cd:~,%');
}

function quoteBatchArgument(argument: string): string {
  let quoted = '"';
  let backslashes = 0;
  for (const character of String(argument)) {
    if (character === '\\') {
      backslashes += 1;
      continue;
    }
    quoted += character === '"' ? `${'\\'.repeat(backslashes * 2)}""` : `${'\\'.repeat(backslashes)}${character}`;
    backslashes = 0;
  }
  return neutralizePercent(`${quoted}${'\\'.repeat(backslashes * 2)}"`);
}

export function batchCommandLine(file: string, args: readonly string[]): string {
  if ([file, ...args].some((value) => LINE_BREAK.test(String(value)))) {
    throw new TypeError('a batch file cannot be given line breaks: cmd.exe would run them as separate commands');
  }
  return [`"${neutralizePercent(path.win32.normalize(file))}"`, ...args.map(quoteBatchArgument)].join(' ');
}

export type LaunchSpec = { command: string; args: string[]; verbatim: boolean };

export function launchSpec(file: string, args: readonly string[]): LaunchSpec {
  if (!IS_WINDOWS || !/\.(cmd|bat)$/i.test(file)) return { command: file, args: [...args], verbatim: false };
  const shell = process.env.ComSpec ?? 'cmd.exe';
  return { command: shell, args: ['/d', '/e:on', '/v:off', '/s', '/c', `"${batchCommandLine(file, args)}"`], verbatim: true };
}

export function spawnDetached(file: string, args: readonly string[], { cwd, env = process.env, stdio = 'ignore' }: { cwd?: string; env?: Env; stdio?: StdioOptions } = {}): ChildProcess {
  const spec = launchSpec(file, args);
  const child = spawn(spec.command, spec.args, { cwd, env, stdio, detached: true, windowsHide: true, windowsVerbatimArguments: spec.verbatim });
  child.on('error', () => {});
  child.unref();
  return child;
}

function bootTime(): number {
  return Date.now() - Math.round(os.uptime() * 1000);
}

export function pidAlive(pid: number | undefined, savedAt?: number): boolean {
  if (!pid) return false;
  if (savedAt && savedAt < bootTime()) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === 'EPERM';
  }
}

export function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (IS_WINDOWS) {
    run('taskkill', ['/pid', String(pid), '/T', '/F']);
    return;
  }
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, 'SIGTERM');
      return;
    } catch {
      continue;
    }
  }
}

export function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function versionAtLeast(actual: string | null | undefined, minimum: string): boolean {
  const parse = (version: string | null | undefined) => String(version).split('.').map((part) => Number.parseInt(part, 10) || 0);
  const [a, b] = [parse(actual), parse(minimum)];
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
}
