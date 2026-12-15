import fs from 'node:fs';
import path from 'node:path';
import { readSettingsJSON } from './files.ts';

const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin';
const compiledGlobs = new Map<string, RegExp>();

export type Lane = { paths: string[]; description?: string };

export type Lanes = { lanes: Record<string, Lane>; shared: string[]; integratorOnly: string[] };

export type LaneDecision = { allow: boolean; reason: string };

export function loadLanes(root: string): Lanes {
  const raw = readSettingsJSON<Partial<Lanes>>(path.join(root, 'kuba', 'lanes.json'), {});
  return { lanes: raw.lanes ?? {}, shared: raw.shared ?? [], integratorOnly: raw.integratorOnly ?? [] };
}

export function laneNames(lanes: Lanes): string[] {
  return Object.keys(lanes.lanes);
}

function compileGlob(glob: string): RegExp {
  let pattern = '';
  for (let index = 0; index < glob.length; index++) {
    const character = glob[index] ?? '';
    if (character === '*' && glob[index + 1] === '*') {
      const folderPrefix = glob[index + 2] === '/';
      pattern += folderPrefix ? '(?:.*/)?' : '.*';
      index += folderPrefix ? 2 : 1;
    } else if (character === '*') {
      pattern += '[^/]*';
    } else if (character === '?') {
      pattern += '[^/]';
    } else {
      pattern += '\\^$+.()|{}[]'.includes(character) ? `\\${character}` : character;
    }
  }
  return new RegExp(`^${pattern}$`, CASE_INSENSITIVE ? 'i' : '');
}

export function globToRegExp(glob: string): RegExp {
  const known = compiledGlobs.get(glob);
  if (known) return known;
  const compiled = compileGlob(glob);
  compiledGlobs.set(glob, compiled);
  return compiled;
}

export function matchesAny(file: string, globs: readonly string[] = []): boolean {
  return globs.some((glob) => globToRegExp(glob).test(file));
}

function physicalPath(target: string): string {
  try {
    return fs.realpathSync.native(target);
  } catch {
    const parent = path.dirname(target);
    return parent === target ? target : path.join(physicalPath(parent), path.basename(target));
  }
}

export function toRepoPath(root: string, file: string): string {
  return path.relative(physicalPath(root), physicalPath(path.resolve(root, file))).split(path.sep).join('/');
}

export function isInsideRepo(repoPath: string): boolean {
  return repoPath !== '' && repoPath !== '..' && !repoPath.startsWith('../') && !path.isAbsolute(repoPath);
}

export function laneFromBranch(branch: string | null | undefined, lanes: Lanes): string | null {
  const prefix = (branch ?? '').split('/')[0] ?? '';
  return branch?.includes('/') && lanes.lanes[prefix] ? prefix : null;
}

export function laneDecision(lanes: Lanes, { lane, file, branch, onDefaultBranch }: { lane: string | null; file: string; branch: string; onDefaultBranch: boolean }): LaneDecision {
  if (lane === 'integrator') return { allow: true, reason: 'integrator lane' };
  if (onDefaultBranch) {
    return {
      allow: false,
      reason: 'This session is on the default branch, where nobody edits. Start a task worktree from the main checkout with: node kuba new <issue number>',
    };
  }
  if (!lane) {
    return {
      allow: false,
      reason: `Branch "${branch}" does not start with a known lane (${laneNames(lanes).join(', ')}). Start tasks with: node kuba new <issue number>`,
    };
  }
  if (matchesAny(file, lanes.integratorOnly)) {
    return {
      allow: false,
      reason: file.startsWith('contracts/')
        ? `${file} is a contract, and only the integrator lane edits contracts/. Run /contract to propose the change, and code against the proposed shape inside your own lane meanwhile.`
        : `${file} belongs to the integrator lane. Describe the change you need in your PR or tell your human, so the integrator makes it.`,
    };
  }
  const owned = lanes.lanes[lane]?.paths ?? [];
  if (matchesAny(file, owned) || matchesAny(file, lanes.shared)) return { allow: true, reason: 'in lane' };
  return {
    allow: false,
    reason: `${file} is outside lane "${lane}" (owns: ${owned.join(', ') || 'nothing yet'}; shared: ${lanes.shared.join(', ') || 'nothing'}). Do not work around this with shell commands. Stop and tell your human which file you need and why, so the owning lane or the integrator makes the change.`,
  };
}
