import { findExecutable, launchSpec, run } from './proc.mjs';

export const MINIMUM_CLAUDE_VERSION = '2.1.259';

export function locateClaude() {
  if (process.env.HW_CLAUDE) return { file: process.execPath, prefix: [process.env.HW_CLAUDE], fake: true };
  const file = findExecutable('claude');
  return file ? { file, prefix: [], fake: false } : null;
}

export function claudeVersion(claude) {
  const spec = launchSpec(claude.file, [...claude.prefix, '--version']);
  const result = run(spec.command, spec.args, { timeout: 20_000, verbatim: spec.verbatim });
  return /(\d+\.\d+\.\d+)/.exec(result.out)?.[1] ?? null;
}
