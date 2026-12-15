import fs from 'node:fs';
import path from 'node:path';
import { errorCode, errorMessage, KubaError } from './errors.ts';
import { sleepSync } from './proc.ts';

const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

export function readText(file: string, fallback = ''): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
}

function parseJSON(text: string): unknown {
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}

export function readJSON<T>(file: string, fallback: T): T {
  try {
    return parseJSON(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function readSettingsJSON<T>(file: string, fallback: T): T {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
  try {
    return parseJSON(text) as T;
  } catch (error) {
    throw new KubaError(`${path.basename(path.dirname(file))}/${path.basename(file)} is not valid JSON (${errorMessage(error)}). Fix it before anything else: every check reads it.`);
  }
}

function writeFileAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, text);
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(temporary, file);
      return;
    } catch (error) {
      if (attempt >= 6 || !BUSY_CODES.has(errorCode(error) ?? '')) {
        fs.rmSync(temporary, { force: true });
        throw error;
      }
      sleepSync(50 * attempt);
    }
  }
}

export function writeJSONAtomic(file: string, value: unknown): void {
  writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function removeFile(file: string): boolean {
  try {
    fs.rmSync(file, { force: true });
    return true;
  } catch {
    return false;
  }
}

export function removeQuietly(target: string): boolean {
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    return true;
  } catch {
    return false;
  }
}

export function staleFiles(folder: string, { keep, maxAgeMs, matching = () => true }: { keep: number; maxAgeMs: number; matching?: (name: string) => boolean }): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(folder).filter(matching);
  } catch {
    return [];
  }
  const now = Date.now();
  const aged = names
    .map((name) => {
      const file = path.join(folder, name);
      try {
        return { file, at: fs.statSync(file).mtimeMs };
      } catch {
        return { file, at: 0 };
      }
    })
    .sort((a, b) => b.at - a.at);
  return aged.filter((entry, index) => index >= keep || now - entry.at > maxAgeMs).map((entry) => entry.file);
}

export function copyTree(source: string, destination: string, keep: (file: string) => boolean = () => true): void {
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (!keep(from)) continue;
    if (entry.isDirectory()) {
      fs.mkdirSync(to, { recursive: true });
      copyTree(from, to, keep);
    } else if (entry.isFile()) {
      fs.mkdirSync(destination, { recursive: true });
      fs.copyFileSync(from, to);
    }
  }
}
