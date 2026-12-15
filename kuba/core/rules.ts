import fs from 'node:fs';
import path from 'node:path';
import { findComments, isDirective, isGenerated, languageOf } from './comments.ts';
import { configProblems, loadConfig, type Ban, type Rules } from './config.ts';
import { git, mergeBase } from './git.ts';
import { matchesAny } from './lanes.ts';

const MAX_FILE_BYTES = 1_000_000;
const DIFF_FORMAT = ['-c', 'core.quotePath=false', 'diff', '--unified=0', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/'];

export type LineSet = Set<number> | null;

export type Violation = { file: string; line: number; rule: 'comment' | 'ban'; text: string; message?: string };

export type LintResult = { ok: boolean; problems: string[]; violations: Violation[]; checked: number };

type CompiledBan = Ban & { regex: RegExp };

type Targets = { ok: true; files: Map<string, LineSet> } | { ok: false; error: string };

const COMMENT_ADVICE = [
  'Comments are not allowed in code here (rules.comments in kuba/config.json). Delete each one.',
  'If it said what the code does, rename things or split the function until the code says it.',
  'If it said why, put the reason in a test name, a type, or the PR description.',
  'Tool directives such as eslint-disable, @ts-expect-error, noqa or //go:build are fine.',
].join(' ');

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r' };

function unquotePath(raw: string): string {
  if (!raw.startsWith('"')) return raw;
  const bytes: number[] = [];
  const body = raw.slice(1, -1);
  for (let index = 0; index < body.length; index++) {
    const character = body[index] ?? '';
    if (character !== '\\') {
      bytes.push(...Buffer.from(character));
      continue;
    }
    const octal = /^[0-7]{3}/.exec(body.slice(index + 1));
    if (octal) {
      bytes.push(Number.parseInt(octal[0], 8));
      index += 3;
    } else {
      const escaped = body[index + 1] ?? '';
      bytes.push(...Buffer.from(ESCAPES[escaped] ?? escaped));
      index += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

export function addedLines(diffText: string): Map<string, Set<number>> {
  const files = new Map<string, Set<number>>();
  let current: string | null = null;
  let inHunk = false;
  let next = 0;
  for (const line of diffText.split('\n')) {
    if (line.startsWith('diff --git ')) {
      current = null;
      inHunk = false;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      inHunk = true;
      next = Number(hunk[1]);
      continue;
    }
    if (!inHunk) {
      if (line.startsWith('+++ ')) {
        const target = unquotePath(line.slice(4).replace(/\t$/, ''));
        current = target === '/dev/null' ? null : target.replace(/^b\//, '');
        if (current && !files.has(current)) files.set(current, new Set());
      }
      continue;
    }
    if (line.startsWith('+')) {
      if (current) files.get(current)?.add(next);
      next += 1;
    } else if (line.startsWith(' ')) {
      next += 1;
    }
  }
  return files;
}

function untrackedFiles(root: string): string[] {
  const result = git(['ls-files', '-z', '--others', '--exclude-standard'], { cwd: root });
  return result.ok ? result.out.split('\0').filter(Boolean) : [];
}

function changedLines(root: string, base: string | undefined): Targets {
  const anchor = base ? (mergeBase(root, base) ?? base) : 'HEAD';
  const diff = git([...DIFF_FORMAT, '-M', '--diff-filter=AMR', anchor, '--'], { cwd: root, timeout: 120_000 });
  if (!diff.ok) return { ok: false, error: diff.err || `git diff ${anchor} failed` };
  const files = new Map<string, LineSet>(addedLines(diff.out));
  for (const file of untrackedFiles(root)) files.set(file, null);
  return { ok: true, files };
}

function everyFile(root: string): Targets {
  const result = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root });
  if (!result.ok) return { ok: false, error: result.err };
  return { ok: true, files: new Map(result.out.split('\0').filter(Boolean).map((file) => [file, null] as const)) };
}

function compileBans(bans: readonly Ban[]): CompiledBan[] {
  return bans.map((ban) => ({ ...ban, regex: new RegExp(ban.pattern, (ban.flags ?? '').replace(/[gy]/g, '')) }));
}

function looksBinary(source: string): boolean {
  return source.slice(0, 8000).includes('\0');
}

function touches(lines: LineSet, start: number, end: number): number | null {
  if (lines === null) return start;
  for (let line = start; line <= end; line++) if (lines.has(line)) return line;
  return null;
}

export function checkSource({ file, source, lines, rules, bans = compileBans(rules.bans ?? []) }: { file: string; source: string; lines: LineSet; rules: Rules; bans?: CompiledBan[] }): Violation[] {
  if (looksBinary(source)) return [];
  const violations: Violation[] = [];
  const language = languageOf(file, source);
  if (rules.comments && language && !isGenerated(source)) {
    const allowed = (rules.allowComments ?? []).map((pattern) => new RegExp(pattern));
    for (const comment of findComments(source, language)) {
      if (isDirective(comment.text) || allowed.some((pattern) => pattern.test(comment.text))) continue;
      const line = touches(lines, comment.start, comment.end);
      if (line !== null) violations.push({ file, line, rule: 'comment', text: comment.text });
    }
  }
  const sourceLines = bans.length ? source.split('\n') : [];
  for (const ban of bans) {
    if (ban.files && !matchesAny(file, ban.files)) continue;
    sourceLines.forEach((text, offset) => {
      const line = offset + 1;
      if ((lines === null || lines.has(line)) && ban.regex.test(text)) violations.push({ file, line, rule: 'ban', text: text.trim(), message: ban.message });
    });
  }
  return violations;
}

export function lintRepository(root: string, { base, all = false }: { base?: string; all?: boolean } = {}): LintResult {
  const config = loadConfig(root);
  const problems = configProblems(config).filter((problem) => problem.includes('rules.'));
  if (problems.length) return { ok: false, problems, violations: [], checked: 0 };
  const targets = all ? everyFile(root) : changedLines(root, base);
  if (!targets.ok) return { ok: false, problems: [targets.error], violations: [], checked: 0 };
  const bans = compileBans(config.rules.bans);
  const violations: Violation[] = [];
  let checked = 0;
  for (const [file, lines] of targets.files) {
    if (matchesAny(file, config.rules.ignore)) continue;
    if (lines !== null && lines.size === 0) continue;
    const absolute = path.join(root, file);
    let stat;
    try {
      stat = fs.statSync(absolute);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
    checked += 1;
    violations.push(...checkSource({ file, source: fs.readFileSync(absolute, 'utf8'), lines, rules: config.rules, bans }));
  }
  return { ok: violations.length === 0, problems: [], violations, checked };
}

export function lintFile(root: string, file: string, base: string | undefined): Violation[] {
  const config = loadConfig(root);
  if (matchesAny(file, config.rules.ignore)) return [];
  const absolute = path.join(root, file);
  if (!fs.existsSync(absolute) || fs.statSync(absolute).size > MAX_FILE_BYTES) return [];
  let lines: Set<number> | null = null;
  if (git(['ls-files', '--error-unmatch', '--', file], { cwd: root }).ok) {
    const anchor = base ? (mergeBase(root, base) ?? base) : 'HEAD';
    const diff = git([...DIFF_FORMAT, anchor, '--', file], { cwd: root });
    if (!diff.ok) return [];
    lines = addedLines(diff.out).get(file) ?? new Set();
    if (lines.size === 0) return [];
  }
  return checkSource({ file, source: fs.readFileSync(absolute, 'utf8'), lines, rules: config.rules });
}

export function describeLint({ problems, violations, checked }: Pick<LintResult, 'problems' | 'violations' | 'checked'>): string {
  if (problems.length) return problems.join('\n');
  if (!violations.length) return `kuba lint: ${checked} file(s) checked, no comments and no banned patterns.`;
  const byFile = new Map<string, Violation[]>();
  for (const violation of violations) byFile.set(violation.file, [...(byFile.get(violation.file) ?? []), violation]);
  const lines = [`kuba lint: ${violations.length} problem(s) in ${byFile.size} file(s)`, ''];
  for (const [file, found] of byFile) {
    lines.push(file);
    for (const violation of found) {
      const detail = violation.rule === 'ban' ? `${violation.message}: ${violation.text.slice(0, 80)}` : violation.text.slice(0, 100);
      lines.push(`  ${String(violation.line).padStart(5)}  ${violation.rule.padEnd(7)}  ${detail}`);
    }
    lines.push('');
  }
  if (violations.some((violation) => violation.rule === 'comment')) lines.push(COMMENT_ADVICE);
  return lines.join('\n').trimEnd();
}
