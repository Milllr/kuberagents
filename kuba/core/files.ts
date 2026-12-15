import fs from 'node:fs';
import path from 'node:path';
import { KubaError } from './errors.ts';
import { sleepSync } from './proc.ts';

const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

export function readText(file, fallback = '') {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
}

function parseJSON(text) {
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}

export function readJSON(file, fallback) {
  try {
    return parseJSON(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function readSettingsJSON(file, fallback) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
  try {
    return parseJSON(text);
  } catch (error) {
    throw new KubaError(`${path.basename(path.dirname(file))}/${path.basename(file)} is not valid JSON (${error.message}). Fix it before anything else: every check reads it.`);
  }
}

function writeFileAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, text);
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(temporary, file);
      return;
    } catch (error) {
      if (attempt >= 6 || !BUSY_CODES.has(error.code)) {
        fs.rmSync(temporary, { force: true });
        throw error;
      }
      sleepSync(50 * attempt);
    }
  }
}

export function writeJSONAtomic(file, value) {
  writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function removeQuietly(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    return true;
  } catch {
    return false;
  }
}

export function copyTree(source, destination, keep = () => true) {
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
