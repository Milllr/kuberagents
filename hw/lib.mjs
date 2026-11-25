// Shared helpers for the hw CLI, the Claude Code hooks and CI.
// Plain Node 20+, no dependencies, works on Windows, macOS and Linux.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const IS_WIN = process.platform === 'win32';

// Run a command with an argument vector (no shell). Returns { ok, code, out, err }.
export function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd,
    encoding: 'utf8',
    timeout: opts.timeout ?? 30000,
    env: opts.env ?? process.env,
    input: opts.input,
    shell: false,
    windowsHide: true,
  });
  return {
    ok: res.status === 0,
    code: res.status,
    out: (res.stdout || '').trim(),
    err: (res.stderr || '').trim() || (res.error ? String(res.error.message) : ''),
  };
}

// Run a user supplied command line from hw/config.json through the platform shell.
export function runShell(line, opts = {}) {
  const res = spawnSync(line, {
    cwd: opts.cwd,
    encoding: 'utf8',
    timeout: opts.timeout ?? 600000,
    env: opts.env ?? process.env,
    shell: true,
    stdio: opts.inherit ? 'inherit' : 'pipe',
    windowsHide: true,
  });
  return {
    ok: res.status === 0,
    code: res.status,
    out: `${res.stdout || ''}${res.stderr || ''}`.trim(),
  };
}

export function git(args, cwd, timeout) {
  return run('git', args, { cwd, timeout });
}

export function gh(args, cwd, timeout) {
  // gh is a real executable on every platform (gh.exe on Windows).
  // HW_GH points at a stand in (a node script) for tests.
  if (process.env.HW_GH) return run(process.execPath, [process.env.HW_GH, ...args], { cwd, timeout });
  return run('gh', args, { cwd, timeout });
}

export function ghJSON(args, cwd, fallback, timeout) {
  const r = gh(args, cwd, timeout);
  if (!r.ok) return fallback;
  try {
    return JSON.parse(r.out || 'null') ?? fallback;
  } catch {
    return fallback;
  }
}

// Machine readable task metadata lives in an HTML comment at the top of each issue body:
// <!-- hw
// feature: F3
// lane: web
// priority: 1
// depends: 12, 14
// paths: apps/web/src/login/**
// kind: build
// -->
export function parseHwBlock(body) {
  const m = /<!--\s*hw\s*\n([\s\S]*?)-->/.exec(body || '');
  const out = {};
  if (m) {
    for (const line of m[1].split('\n')) {
      const kv = /^\s*([a-zA-Z_]+)\s*:\s*(.*?)\s*$/.exec(line);
      if (kv) out[kv[1].toLowerCase()] = kv[2];
    }
  }
  const deps = new Set();
  for (const d of (out.depends || '').match(/\d+/g) || []) deps.add(Number(d));
  // Also accept a human written "Depends on #12, #14" line.
  const human = /depends on[:\s]*([#\d,\s and]+)/i.exec((body || '').replace(/<!--[\s\S]*?-->/g, ''));
  if (human) for (const d of human[1].match(/\d+/g) || []) deps.add(Number(d));
  return {
    feature: out.feature || '',
    lane: out.lane || '',
    priority: out.priority === undefined || out.priority === '' ? 2 : Number(out.priority),
    depends: [...deps],
    paths: (out.paths || '').split(',').map((s) => s.trim()).filter(Boolean),
    kind: out.kind || 'build',
  };
}

export function formatHwBlock(meta) {
  const lines = ['<!-- hw'];
  if (meta.feature) lines.push(`feature: ${meta.feature}`);
  if (meta.lane) lines.push(`lane: ${meta.lane}`);
  lines.push(`priority: ${meta.priority ?? 2}`);
  if (meta.depends && meta.depends.length) lines.push(`depends: ${meta.depends.join(', ')}`);
  if (meta.paths && meta.paths.length) lines.push(`paths: ${meta.paths.join(', ')}`);
  lines.push(`kind: ${meta.kind || 'build'}`);
  lines.push('-->');
  return lines.join('\n');
}

export function hwDir(cwd) {
  const main = mainCheckout(cwd) || cwd;
  return path.join(main, '.hw');
}

export function bootTime() {
  return Date.now() - Math.round(os.uptime() * 1000);
}

export function pidAlive(pid, savedAt) {
  if (!pid) return false;
  if (savedAt && savedAt < bootTime()) return false; // saved before the last reboot, so the pid is not ours
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

export function repoRoot(cwd) {
  const r = git(['rev-parse', '--show-toplevel'], cwd);
  return r.ok ? path.resolve(r.out) : null;
}

// The main checkout, even when called from inside a linked worktree.
export function mainCheckout(cwd) {
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd);
  if (!common.ok) return null;
  return path.dirname(path.resolve(common.out));
}

export function currentBranch(cwd) {
  const r = git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  return r.ok ? r.out : '';
}

export function defaultBranch(cwd) {
  const r = git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], cwd);
  if (r.ok && r.out.startsWith('origin/')) return r.out.slice('origin/'.length);
  return 'main';
}

export function readJSON(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function loadLanes(root) {
  return readJSON(path.join(root, 'hw', 'lanes.json'), { lanes: {}, shared: [], integratorOnly: [] });
}

export function loadConfig(root) {
  return readJSON(path.join(root, 'hw', 'config.json'), {});
}

// Glob to RegExp. Supports **, *, ? and literal paths. Paths use forward slashes.
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        const slashAfter = glob[i + 2] === '/';
        re += slashAfter ? '(?:.*/)?' : '.*';
        i += slashAfter ? 2 : 1;
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else if ('\\^$+.()|{}[]'.includes(c)) {
      re += '\\' + c;
    } else {
      re += c;
    }
  }
  return new RegExp('^' + re + '$', IS_WIN ? 'i' : '');
}

export function matchesAny(rel, globs = []) {
  return globs.some((g) => globToRegExp(g).test(rel));
}

// Branches look like <lane>/<issue>_<slug>. Returns the lane name or null.
export function laneFromBranch(branch, lanes) {
  if (!branch || !branch.includes('/')) return null;
  const prefix = branch.split('/')[0];
  return lanes.lanes && lanes.lanes[prefix] ? prefix : null;
}

export function issueFromBranch(branch) {
  const m = /^[^/]+\/(\d+)/.exec(branch || '');
  return m ? Number(m[1]) : null;
}

export function toRel(root, file) {
  const rel = path.relative(root, path.resolve(root, file)).split(path.sep).join('/');
  return rel;
}

// Decide whether a lane may write a repo relative path.
// Returns { allow: boolean, reason: string }.
export function laneDecision(lanes, lane, rel, branch) {
  const mainNames = ['main', 'master'];
  if (lane === 'integrator') return { allow: true, reason: 'integrator lane' };
  if (mainNames.includes(branch)) {
    return {
      allow: false,
      reason:
        'This session is on main. Builders never edit main directly. Start a task worktree from the main checkout with: hw new <issue number>',
    };
  }
  if (!lane) {
    return {
      allow: false,
      reason: `Branch "${branch}" does not start with a known lane (${Object.keys(lanes.lanes || {}).join(', ')}). Start tasks with: hw new <issue number>`,
    };
  }
  if (matchesAny(rel, lanes.integratorOnly)) {
    const isContract = rel.startsWith('contracts/');
    return {
      allow: false,
      reason: isContract
        ? `${rel} is a contract and only the integrator lane edits contracts/. Run /contract to propose the change, and code against the proposed shape inside your own lane meanwhile.`
        : `${rel} is integrator owned (cross cutting file). Describe the change you need in your PR or tell your human so the integrator makes it.`,
    };
  }
  const owned = (lanes.lanes[lane] && lanes.lanes[lane].paths) || [];
  if (matchesAny(rel, owned) || matchesAny(rel, lanes.shared)) {
    return { allow: true, reason: 'in lane' };
  }
  return {
    allow: false,
    reason: `${rel} is outside lane "${lane}" (owns: ${owned.join(', ') || 'nothing yet'}; shared: ${(lanes.shared || []).join(', ')}). Do not work around this with shell commands. Stop and tell your human which file you need and why, so the owning lane or the integrator can make the change.`,
  };
}

export function readStdinJSON() {
  try {
    const raw = readFileSync(0, 'utf8');
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function fileExists(p) {
  try {
    return existsSync(p);
  } catch {
    return false;
  }
}
