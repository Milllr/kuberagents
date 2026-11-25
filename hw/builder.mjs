// The hw builder: an autonomous conductor that keeps building the planned project until it is complete.
// It runs on one laptop, keeps all durable state on GitHub (issues, labels, branches, PRs) plus a small
// local state file, so it can be paused, killed, rebooted and resumed without losing work.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  IS_WIN,
  defaultBranch,
  git,
  loadConfig,
  loadLanes,
  mainCheckout,
  pidAlive,
  run,
  runShell,
} from './lib.mjs';
import * as G from './github.mjs';
import { humanWork, issueMeta, remainingWork, startable, takeovers } from './plan.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULTS = {
  workers: 3,
  perLane: 1,
  leaseMinutes: 20,
  stallGraceMinutes: 5,
  maxReviewRounds: 3,
  maxAttempts: 4,
  auditEvery: 6,
  auditMaxIssues: 12,
  completeAfterCleanAudits: 2,
  pollSeconds: 45,
  model: '',
  reviewModel: '',
  takeover: true,
  keepAwake: true,
  checkpointMinutes: 10,
  idleAuditMinutes: 5,
};

const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    ready: { type: 'boolean' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: { file: { type: 'string' }, line: { type: 'string' }, problem: { type: 'string' }, fix: { type: 'string' } },
        required: ['problem'],
      },
    },
  },
  required: ['ready', 'findings'],
};

const AUDIT_SCHEMA = {
  type: 'object',
  properties: {
    complete: { type: 'boolean' },
    summary: { type: 'string' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          lane: { type: 'string' },
          feature: { type: 'string' },
          priority: { type: 'integer' },
          demo: { type: 'boolean' },
          kind: { type: 'string' },
          depends: { type: 'array', items: { type: 'integer' } },
          paths: { type: 'array', items: { type: 'string' } },
          body: { type: 'string' },
        },
        required: ['title', 'lane', 'body'],
      },
    },
    retry: { type: 'array', items: { type: 'integer' } },
    drop: { type: 'array', items: { type: 'object', properties: { number: { type: 'integer' }, reason: { type: 'string' } }, required: ['number', 'reason'] } },
  },
  required: ['complete', 'summary', 'issues'],
};

function log(...a) {
  const t = new Date().toLocaleTimeString();
  console.log(`[${t}]`, ...a);
}

export function claudeCommand() {
  if (process.env.HW_CLAUDE) return { cmd: process.execPath, pre: [process.env.HW_CLAUDE], shell: false };
  if (IS_WIN) {
    const w = run('where', ['claude']);
    const first = (w.out.split(/\r?\n/)[0] || 'claude').trim();
    return { cmd: first, pre: [], shell: /\.(cmd|bat)$/i.test(first) };
  }
  return { cmd: 'claude', pre: [], shell: false };
}

// Read a stream-json log and summarize how the run ended.
export function readRunLog(file) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { sessionId: null, result: null, rateLimited: false };
  }
  let sessionId = null;
  let result = null;
  let rateLimited = false;
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    let j;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    if (j.session_id && !sessionId) sessionId = j.session_id;
    if (j.type === 'system' && j.subtype === 'api_retry' && j.error === 'rate_limit') rateLimited = true;
    if (j.type === 'result') result = j;
  }
  if (result && result.is_error && /usage limit|rate limit|limit reached|out of usage/i.test(String(result.result || ''))) rateLimited = true;
  return { sessionId: (result && result.session_id) || sessionId, result, rateLimited };
}

// Quote one argument for a Windows command line (CommandLineToArgvW rules), used only when cmd.exe runs claude.cmd.
function quoteWinArg(a) {
  if (a && !/[\s"&|<>^%!]/.test(a)) return a;
  return `"${String(a).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

function backoffMinutes(attempt) {
  return [1, 3, 8, 15, 30][Math.min(attempt, 4)];
}

export class Builder {
  constructor(cwd, opts = {}) {
    this.root = mainCheckout(cwd);
    if (!this.root) throw new Error('run hw build inside the repo');
    this.opts = opts;
    this.dir = path.join(this.root, '.hw', 'builder');
    fs.mkdirSync(path.join(this.dir, 'logs'), { recursive: true });
    this.stateFile = path.join(this.dir, 'state.json');
    this.state = this.load();
    this.claude = claudeCommand();
    this.me = null;
    this.lastBoard = 0;
    this.awake = null;
  }

  get cfg() {
    return { ...DEFAULTS, ...(loadConfig(this.root).builder || {}) };
  }

  load() {
    try {
      return { tasks: {}, mergedSinceAudit: 0, cleanAudits: 0, audit: null, blockedRetries: {}, ...JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) };
    } catch {
      return { tasks: {}, mergedSinceAudit: 0, cleanAudits: 0, audit: null, blockedRetries: {} };
    }
  }

  save() {
    const tmp = `${this.stateFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    fs.renameSync(tmp, this.stateFile);
  }

  // Only one builder per machine. Across machines the status board shows who is running it.
  lock() {
    const lockFile = path.join(this.dir, 'lock.json');
    try {
      const l = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      if (pidAlive(l.pid, l.at) && l.pid !== process.pid) throw new Error(`the builder is already running here (pid ${l.pid})`);
    } catch (e) {
      if (e.message.startsWith('the builder')) throw e;
    }
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now(), host: os.hostname() }));
  }

  unlock() {
    try {
      fs.rmSync(path.join(this.dir, 'lock.json'));
    } catch {
      // already gone
    }
  }

  keepAwake() {
    if (!this.cfg.keepAwake || this.awake) return;
    if (IS_WIN) {
      const ps = "$s='[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);';$t=Add-Type -MemberDefinition $s -Name P -Namespace W -PassThru;while($true){$null=$t::SetThreadExecutionState(0x80000001);Start-Sleep 30}";
      const enc = Buffer.from(ps, 'utf16le').toString('base64');
      this.awake = spawn('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-EncodedCommand', enc], { stdio: 'ignore', windowsHide: true });
    } else if (process.platform === 'darwin') {
      this.awake = spawn('caffeinate', ['-ims', '-w', String(process.pid)], { stdio: 'ignore' });
    }
    if (this.awake) this.awake.on('error', () => (this.awake = null));
  }

  stopAwake() {
    if (this.awake) {
      try {
        this.awake.kill();
      } catch {
        // gone
      }
    }
  }

  // ---------- process control ----------

  launch(task, prompt, { resume = false, schema = null, readOnly = false, model = '' } = {}) {
    const logFile = path.join(this.dir, 'logs', `${task.key}-${task.stage}-${Date.now()}.jsonl`);
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'auto', '--permission-prompts', 'none'];
    if (model) args.push('--model', model);
    if (resume && task.sessionId) args.push('--resume', task.sessionId);
    if (schema) args.push('--json-schema', JSON.stringify(schema));
    if (readOnly) args.push('--disallowedTools', 'Edit,Write,NotebookEdit');
    const out = fs.openSync(logFile, 'a');
    const env = {
      ...process.env,
      HW_LANE: task.lane || 'integrator',
      HW_ISSUE: task.issue ? String(task.issue) : '',
      HW_WORKER: 'builder',
      CLAUDE_CODE_RESUME_INTERRUPTED_TURN: '1',
    };
    const argv = this.claude.shell ? [...this.claude.pre, ...args].map(quoteWinArg) : [...this.claude.pre, ...args];
    const child = spawn(this.claude.shell ? quoteWinArg(this.claude.cmd) : this.claude.cmd, argv, {
      cwd: task.worktree,
      env,
      detached: true,
      stdio: ['pipe', out, out],
      shell: this.claude.shell,
      windowsHide: true,
    });
    child.on('error', (e) => log(`could not start claude for ${task.key}: ${e.message}`));
    child.stdin.end(prompt);
    child.unref();
    fs.closeSync(out);
    task.pid = child.pid;
    task.logFile = logFile;
    task.savedAt = Date.now();
    task.startedAt = task.startedAt || Date.now();
    this.save();
    log(`${task.key}: ${task.stage}${resume ? ' (resumed)' : ''} started`);
  }

  kill(task) {
    if (!task.pid) return;
    try {
      if (IS_WIN) run('taskkill', ['/pid', String(task.pid), '/T', '/F']);
      else process.kill(-task.pid, 'SIGINT');
    } catch {
      try {
        process.kill(task.pid);
      } catch {
        // already gone
      }
    }
    task.pid = null;
    this.save();
  }

  running(task) {
    return task.pid && pidAlive(task.pid, task.savedAt);
  }

  checkpoint(task) {
    if (!task.worktree || !fs.existsSync(task.worktree)) return;
    const gitPath = (p) => git(['rev-parse', '--git-path', p], task.worktree).out;
    if (fs.existsSync(path.resolve(task.worktree, gitPath('rebase-merge'))) || fs.existsSync(path.resolve(task.worktree, gitPath('rebase-apply')))) return;
    const dirty = git(['status', '--porcelain'], task.worktree).out;
    if (dirty) {
      git(['add', '-A'], task.worktree);
      git(['commit', '-q', '-m', `wip: checkpoint (#${task.issue})`], task.worktree);
    }
    const push = git(['push', '-u', 'origin', 'HEAD'], task.worktree, 60000);
    if (!push.ok) git(['push', '--force-with-lease', '-u', 'origin', 'HEAD'], task.worktree, 60000);
  }

  // ---------- worktrees ----------

  prepareWorktree(task) {
    const wtRoot = path.join(this.root, '.claude', 'worktrees');
    fs.mkdirSync(wtRoot, { recursive: true });
    task.worktree = path.join(wtRoot, `${task.lane}_${task.issue}`);
    git(['fetch', 'origin', '--prune'], this.root, 120000);
    if (fs.existsSync(task.worktree)) {
      task.branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], task.worktree).out;
      return true;
    }
    const remote = git(['ls-remote', '--heads', 'origin', `${task.lane}/${task.issue}_*`], this.root).out.split('\n').filter(Boolean)[0];
    if (remote) {
      task.branch = remote.split('refs/heads/')[1];
      const add = git(['worktree', 'add', '-B', task.branch, task.worktree, `origin/${task.branch}`], this.root, 120000);
      if (!add.ok) return false;
    } else {
      task.branch = `${task.lane}/${task.issue}_${task.slug}`;
      const add = git(['worktree', 'add', '-B', task.branch, task.worktree, `origin/${defaultBranch(this.root)}`], this.root, 120000);
      if (!add.ok) return false;
    }
    // copy gitignored local files listed in .worktreeinclude
    try {
      for (const rel of fs.readFileSync(path.join(this.root, '.worktreeinclude'), 'utf8').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#') && !s.includes('*'))) {
        const src = path.join(this.root, rel);
        if (fs.existsSync(src)) {
          fs.mkdirSync(path.dirname(path.join(task.worktree, rel)), { recursive: true });
          fs.copyFileSync(src, path.join(task.worktree, rel));
        }
      }
    } catch {
      // nothing to copy
    }
    const cfg = loadConfig(this.root);
    const envLocal = path.join(task.worktree, '.env.local');
    const prev = fs.existsSync(envLocal) ? fs.readFileSync(envLocal, 'utf8').split('\n').filter((l) => l && !l.startsWith('PORT=')) : [];
    fs.writeFileSync(envLocal, [...prev, `PORT=${Number(cfg.devPortBase || 3000) + (Number(task.issue) % 1000)}`, ''].join('\n'));
    if (cfg.setup) runShell(cfg.setup, { cwd: task.worktree, timeout: 900000 });
    fs.mkdirSync(path.join(task.worktree, '.hw'), { recursive: true });
    return true;
  }

  removeWorktree(task) {
    if (task.worktree && fs.existsSync(task.worktree)) git(['worktree', 'remove', '--force', task.worktree], this.root, 120000);
    if (task.branch) git(['branch', '-D', task.branch], this.root);
  }

  // ---------- prompts ----------

  agentBody(name) {
    try {
      return fs.readFileSync(path.join(this.root, '.claude', 'agents', `${name}.md`), 'utf8').replace(/^---[\s\S]*?---\s*/, '');
    } catch {
      return '';
    }
  }

  buildPrompt(task) {
    return [
      `You are an autonomous builder on issue #${task.issue} ("${task.title}") in lane ${task.lane}. No human will answer questions while you work: make sensible decisions, write any decision other lanes need into docs/DECISIONS.md, and keep going until the issue is done properly.`,
      `Start by reading the issue and every comment: gh issue view ${task.issue} --comments. Then read the parts of docs/features.json, docs/UI.md, docs/ui/, docs/FLOWS.md and contracts/ this issue references.`,
      task.takeover
        ? 'A teammate started this issue and stopped. Their branch is checked out here. Read git log, the diff against origin/main and any handoff note on the issue, and continue their work instead of starting over.'
        : 'If this branch already has commits, continue from them instead of starting over.',
      'Quality bar, with no shortcuts and no time pressure: implement every acceptance step, match the UI mockups and design tokens, handle errors and empty states, and write a unit test for every acceptance step and every test listed in the issue. Run `node hw/hw.mjs check` and keep fixing until it passes. Commit in small steps as `type(lane): summary (#issue)`.',
      'Stay inside your lane. If you need a shape that contracts/ does not have, run /contract (it files an issue for the integrator lane) and code against the proposed shape behind a small adapter.',
      `When everything passes, write the PR description to .hw/pr-body.md: "Closes #${task.issue}", what changed, how you verified it (paste the real test output), contract impact, and follow ups. Then stop. Do not push and do not open a PR; the builder ships it.`,
      'If something truly cannot be done (a missing secret, an impossible requirement), write the reason and what you tried to .hw/blocked.md, commit your work, and stop.',
    ].join('\n\n');
  }

  reviewPrompt(task) {
    return [
      this.agentBody('reviewer'),
      `Review the work on this branch for issue #${task.issue}. Compare it with the issue (gh issue view ${task.issue} --comments), docs/SPEC.md, the feature in docs/features.json, the UI mockups it references and contracts/. Diff: git diff origin/${defaultBranch(this.root)}...HEAD.`,
      'Run `node hw/hw.mjs check` yourself. Return ready true only if every acceptance step is implemented, unit tests cover them, the check passes and nothing outside the issue changed. List only findings that affect correctness, the acceptance criteria, the UI matching the mockups, or the live demo.',
    ].join('\n\n');
  }

  fixPrompt(findings) {
    return [
      'A fresh reviewer checked your work and found these problems:',
      findings.map((f, i) => `${i + 1}. ${f.file ? `${f.file}${f.line ? `:${f.line}` : ''}: ` : ''}${f.problem}${f.fix ? ` Suggested fix: ${f.fix}` : ''}`).join('\n'),
      'Fix every one that is real. Run `node hw/hw.mjs check` until it passes, commit, update .hw/pr-body.md, then stop.',
    ].join('\n\n');
  }

  // ---------- task lifecycle ----------

  newTask(meta, { takeover = false } = {}) {
    const slug = String(meta.title || 'task').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24).replace(/_+$/g, '') || 'task';
    return {
      key: `${meta.lane}_${meta.number}`,
      issue: meta.number,
      title: meta.title,
      lane: meta.lane,
      slug,
      stage: 'build',
      attempt: 0,
      reviewRound: 0,
      takeover,
      sessionId: null,
      pid: null,
    };
  }

  claim(meta, reason) {
    G.edit(this.root, meta.number, { add: ['builder', 'status:doing'], remove: ['status:todo', 'status:stalled', 'status:blocked'], assign: ['@me'] });
    if (reason) G.comment(this.root, meta.number, `The builder took this over: ${reason}. It continues from the pushed branch and any handoff notes. To take it back, run hw new ${meta.number} --force.`);
  }

  start(meta, reason) {
    const task = this.newTask(meta, { takeover: Boolean(reason) });
    this.claim(meta, reason);
    task.claimedAt = Date.now();
    if (!this.prepareWorktree(task)) {
      log(`${task.key}: could not create a worktree; will retry`);
      G.edit(this.root, meta.number, { add: ['status:todo'], remove: ['builder', 'status:doing'], unassign: ['@me'] });
      return;
    }
    this.state.tasks[task.key] = task;
    this.launch(task, this.buildPrompt(task), { model: this.cfg.model });
  }

  block(task, why) {
    G.edit(this.root, task.issue, { add: ['status:blocked'], remove: ['status:doing', 'status:review'] });
    G.comment(this.root, task.issue, `The builder parked this issue: ${why}. The next audit will look at it again.`);
    this.checkpoint(task);
    delete this.state.tasks[task.key];
    this.save();
    log(`${task.key}: blocked (${why})`);
  }

  retryLater(task, why) {
    task.attempt += 1;
    if (task.attempt > this.cfg.maxAttempts) return this.block(task, `${why}, after ${task.attempt - 1} attempts`);
    task.retryAt = Date.now() + backoffMinutes(task.attempt) * 60e3;
    task.pid = null;
    this.save();
    log(`${task.key}: ${why}; retrying in ${backoffMinutes(task.attempt)} min`);
  }

  ship(task) {
    const r = run(process.execPath, [path.join(this.root, 'hw', 'hw.mjs'), 'ship', '--issue', String(task.issue)], { cwd: task.worktree, timeout: 1800000 });
    return r;
  }

  // Called when a worker process has exited.
  advance(task) {
    const res = readRunLog(task.logFile);
    task.pid = null;
    if (res.sessionId && ['build', 'fix', 'conflict', 'cifix'].includes(task.stage)) task.sessionId = res.sessionId;
    if (res.rateLimited) {
      // Run this stage again once the builder resumes; the failed run's log must not be read again.
      task.retryAt = Date.now();
      task.logFile = null;
      this.save();
      return 'ratelimit';
    }
    if (!res.result) {
      // killed, crashed or the machine restarted: resume the same stage
      task.interrupted = true;
      this.save();
      return 'resume';
    }
    if (res.result.is_error) {
      this.retryLater(task, `claude run ended with an error (${res.result.subtype || 'error'})`);
      return 'retry';
    }
    task.attempt = 0;
    const blocked = path.join(task.worktree, '.hw', 'blocked.md');
    if (['build', 'fix', 'conflict', 'cifix'].includes(task.stage) && fs.existsSync(blocked)) {
      const why = fs.readFileSync(blocked, 'utf8').slice(0, 1500);
      fs.rmSync(blocked);
      this.block(task, `the worker could not finish:\n\n${why}`);
      return 'blocked';
    }
    if (task.stage === 'review') {
      const verdict = res.result.structured_output || {};
      if (verdict.ready || !(verdict.findings || []).length) {
        task.stage = 'ship';
      } else if (task.reviewRound >= this.cfg.maxReviewRounds) {
        G.comment(this.root, task.issue, `Shipping after ${task.reviewRound} review rounds. Remaining reviewer notes:\n\n${(verdict.findings || []).map((f) => `* ${f.problem}`).join('\n')}`);
        task.stage = 'ship';
      } else {
        task.reviewRound += 1;
        task.stage = 'fix';
        this.launch(task, this.fixPrompt(verdict.findings), { resume: true, model: this.cfg.model });
        return 'fix';
      }
    } else if (task.stage === 'conflict' || task.stage === 'cifix') {
      task.stage = 'ship';
    } else {
      task.stage = 'review';
      this.launch(task, this.reviewPrompt(task), { schema: REVIEW_SCHEMA, readOnly: true, model: this.cfg.reviewModel || this.cfg.model });
      return 'review';
    }
    this.save();
    return 'ship';
  }

  doShip(task) {
    const r = this.ship(task);
    if (r.code === 0) {
      task.stage = 'merging';
      const m = /https:\/\/\S+\/pull\/(\d+)/.exec(r.out);
      task.pr = m ? Number(m[1]) : task.pr;
      this.save();
      log(`${task.key}: PR ${task.pr || ''} queued`);
    } else if (r.code === 3) {
      task.shipFails = (task.shipFails || 0) + 1;
      if (task.shipFails > this.cfg.maxAttempts) return this.block(task, 'the full check kept failing after repeated fixes');
      task.stage = 'fix';
      this.launch(task, `The full check fails:\n\n${r.out.split('\n').slice(-120).join('\n')}\n\nFix it at the root, run node hw/hw.mjs check until it passes, commit, then stop.`, { resume: true, model: this.cfg.model });
    } else if (r.code === 4) {
      task.stage = 'conflict';
      this.launch(task, `Rebasing on origin/${defaultBranch(this.root)} hit conflicts:\n\n${r.out.split('\n').slice(-40).join('\n')}\n\nRun git fetch origin and git rebase --autostash origin/${defaultBranch(this.root)}, resolve every conflict following the /sync skill, run node hw/hw.mjs check until it passes, then stop.`, { resume: true, model: this.cfg.model });
    } else {
      this.retryLater(task, `ship failed: ${r.out.split('\n').slice(-5).join(' ')}`);
    }
  }

  watchPR(task) {
    const prs = G.prsForBranch(this.root, task.branch);
    const pr = prs[0];
    if (!pr) return this.retryLater(task, 'PR not found after shipping');
    if (pr.state === 'MERGED') {
      log(`${task.key}: merged`);
      this.removeWorktree(task);
      delete this.state.tasks[task.key];
      this.state.mergedSinceAudit += 1;
      this.save();
      return;
    }
    if (pr.state === 'CLOSED') return this.block(task, 'its PR was closed without merging');
    const checks = pr.statusCheckRollup || [];
    const failed = checks.some((c) => ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT'].includes(c.conclusion || c.state));
    if (failed || pr.mergeable === 'CONFLICTING') {
      const logText = failed ? G.failedRunLog(this.root, task.branch) : '';
      task.stage = failed ? 'cifix' : 'conflict';
      const prompt = failed
        ? `CI failed on your PR:\n\n${logText || '(no log available; run node hw/hw.mjs check)'}\n\nFix it, run node hw/hw.mjs check until it passes, commit, then stop.`
        : `Your PR now conflicts with ${defaultBranch(this.root)}. Run git fetch origin and git rebase --autostash origin/${defaultBranch(this.root)}, resolve conflicts following the /sync skill, run node hw/hw.mjs check, then stop.`;
      this.launch(task, prompt, { resume: true, model: this.cfg.model });
      return;
    }
    const allGreen = checks.length && checks.every((c) => ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.conclusion || c.state));
    if (allGreen && !pr.autoMergeRequest) {
      task.requeues = (task.requeues || 0) + 1;
      this.save();
      if (task.requeues > 2) {
        task.requeues = 0;
        task.stage = 'conflict';
        this.launch(task, `Your PR keeps failing in the merge queue when combined with the latest ${defaultBranch(this.root)}. Run git fetch origin and git rebase --autostash origin/${defaultBranch(this.root)}, resolve anything that conflicts following the /sync skill, run node hw/hw.mjs check until it passes, then stop.`, { resume: true, model: this.cfg.model });
        return;
      }
      run(process.execPath, [path.join(this.root, 'hw', 'hw.mjs'), 'ship', '--issue', String(task.issue), '--requeue'], { cwd: task.worktree, timeout: 120000 });
    }
  }

  // ---------- audit ----------

  startAudit(open, closedTitles) {
    const key = `audit_${Date.now()}`;
    const task = { key, issue: null, lane: 'integrator', stage: 'audit', worktree: path.join(this.root, '.claude', 'worktrees', key) };
    git(['fetch', 'origin', '--prune'], this.root, 120000);
    git(['worktree', 'add', '--detach', task.worktree, `origin/${defaultBranch(this.root)}`], this.root, 120000);
    const cfg = loadConfig(this.root);
    if (cfg.setup) runShell(cfg.setup, { cwd: task.worktree, timeout: 900000 });
    const lanes = Object.keys(loadLanes(this.root).lanes || {});
    const prompt = [
      this.agentBody('auditor'),
      `Lanes you can assign: ${lanes.join(', ')}.`,
      `Open issues (do not duplicate):\n${open.map((m) => `#${m.number} [${m.status}] ${m.title}`).join('\n') || 'none'}`,
      `Recently closed issues:\n${closedTitles.slice(0, 80).join('\n') || 'none'}`,
      `File at most ${this.cfg.auditMaxIssues} new issues, most important first. For blocked issues, put their numbers in retry if a new approach could work, or in drop with a reason if they cannot be done at all. Return complete true only when every feature in docs/features.json is fully built to its acceptance steps, matches the UI, and you found nothing worth fixing or polishing.`,
    ].join('\n\n');
    this.state.audit = task;
    this.launch(task, prompt, { schema: AUDIT_SCHEMA, readOnly: true, model: this.cfg.reviewModel || this.cfg.model });
  }

  finishAudit(openMetas) {
    const task = this.state.audit;
    const res = readRunLog(task.logFile);
    git(['worktree', 'remove', '--force', task.worktree], this.root, 120000);
    this.state.audit = null;
    if (res.rateLimited) return 'ratelimit';
    const out = (res.result && res.result.structured_output) || null;
    if (!out) {
      log('audit ended without a result; will run again');
      this.save();
      return 'retry';
    }
    const lanes = Object.keys(loadLanes(this.root).lanes || {});
    let created = 0;
    for (const i of (out.issues || []).slice(0, this.cfg.auditMaxIssues)) {
      const lane = lanes.includes(i.lane) ? i.lane : 'integrator';
      const block = ['<!-- hw', i.feature ? `feature: ${i.feature}` : '', `lane: ${lane}`, `priority: ${Number.isInteger(i.priority) ? i.priority : 1}`, i.depends && i.depends.length ? `depends: ${i.depends.join(', ')}` : '', i.paths && i.paths.length ? `paths: ${i.paths.join(', ')}` : '', `kind: ${i.kind || 'gap'}`, '-->'].filter(Boolean).join('\n');
      const n = G.createIssue(this.root, { title: i.title, body: `${block}\n\n${i.body}`, labels: [`lane:${lane}`, 'status:todo', 'gap', ...(i.demo ? ['demo'] : [])] });
      if (n) created += 1;
    }
    const retries = this.state.blockedRetries || {};
    for (const n of out.retry || []) {
      retries[n] = (retries[n] || 0) + 1;
      if (retries[n] <= 2) {
        G.edit(this.root, n, { add: ['status:todo'], remove: ['status:blocked', 'builder'], unassign: ['@me'] });
        G.comment(this.root, n, 'The audit thinks a new approach can work, so this is back on the board.');
      }
    }
    this.state.blockedRetries = retries;
    for (const d of out.drop || []) G.closeIssue(this.root, d.number, `Closed by the audit: ${d.reason}`);
    this.state.mergedSinceAudit = 0;
    const stillOpen = remainingWork(openMetas).filter((m) => !(out.drop || []).some((d) => d.number === m.number));
    if (out.complete && created === 0 && stillOpen.length === 0) this.state.cleanAudits += 1;
    else this.state.cleanAudits = 0;
    const ctl = G.controlIssue(this.root);
    if (ctl) G.comment(this.root, ctl.number, `Audit: ${out.summary}\n\nNew issues: ${created}. Clean audits in a row: ${this.state.cleanAudits} of ${this.cfg.completeAfterCleanAudits}.`);
    this.save();
    log(`audit done: ${created} new issue(s), clean streak ${this.state.cleanAudits}`);
    if (this.state.cleanAudits >= this.cfg.completeAfterCleanAudits) return 'complete';
    return created > 0 || (out.retry || []).length ? 'filed' : 'continue';
  }

  // ---------- control ----------

  pauseForLimit(task) {
    const ctl = G.controlIssue(this.root);
    if (ctl) {
      G.edit(this.root, ctl.number, { add: ['builder:stop'] });
      G.comment(this.root, ctl.number, `@${this.me} The builder stopped because Claude reported a usage limit${task ? ` while working on #${task.issue}` : ''}. Work is saved. Use a limit reset or wait for it, then run hw resume.`);
    }
    log('usage limit reached: builder stopped until hw resume');
  }

  stopAll() {
    for (const t of Object.values(this.state.tasks)) {
      if (this.running(t)) this.kill(t);
      if (t.logFile && !['ship', 'merging'].includes(t.stage)) {
        // A run that was cut off, or that ended on the limit, is run again from its session on resume.
        const res = readRunLog(t.logFile);
        if (!res.result || res.rateLimited) {
          if (res.sessionId && t.stage !== 'review') t.sessionId = res.sessionId;
          t.retryAt = Date.now();
          t.logFile = null;
        }
      }
      this.checkpoint(t);
    }
    if (this.state.audit && this.running(this.state.audit)) this.kill(this.state.audit);
    this.save();
  }

  board(ctl, extra) {
    if (!ctl || Date.now() - this.lastBoard < 120e3) return;
    this.lastBoard = Date.now();
    const rows = Object.values(this.state.tasks).map((t) => `| #${t.issue} | ${t.lane} | ${t.stage} | ${t.pid && this.running(t) ? 'working' : t.retryAt ? 'waiting to retry' : 'idle'} |`);
    const body = [
      `Builder on ${os.hostname()} at ${new Date().toISOString()}`,
      '',
      `State: ${extra}`,
      '',
      '| Issue | Lane | Stage | Process |',
      '| --- | --- | --- | --- |',
      ...(rows.length ? rows : ['| none | | | |']),
      '',
      `Merged since last audit: ${this.state.mergedSinceAudit}. Clean audits in a row: ${this.state.cleanAudits}.`,
    ].join('\n');
    G.upsertMarkedComment(this.root, ctl.number, G.STATUSBOARD, body);
  }

  // ---------- stand in for a merge queue ----------

  // A repo owned by a person cannot have a merge queue, so its ruleset requires up to date branches instead.
  // Then a PR waiting on auto merge stalls as soon as another PR lands. Update one waiting PR at a time,
  // oldest first, so CI reruns on it and it merges, then the next one gets its turn.
  shepherd() {
    if (Date.now() - (this.lastShepherd || 0) < 60e3) return;
    this.lastShepherd = Date.now();
    const behind = G.openPRs(this.root)
      .filter((p) => p.autoMergeRequest && p.mergeStateStatus === 'BEHIND')
      .sort((a, b) => a.number - b.number)[0];
    if (!behind) return;
    this.updated = this.updated || {};
    if (Date.now() - (this.updated[behind.number] || 0) < 180e3) return;
    this.updated[behind.number] = Date.now();
    const r = G.updateBranch(this.root, behind.number);
    log(r.ok ? `PR #${behind.number} was behind main: updated its branch so it can merge` : `PR #${behind.number} is behind main and could not be updated: ${r.err}`);
  }

  // ---------- main loop ----------

  cycle() {
    const cfg = this.cfg;
    const ctl = G.controlIssue(this.root);
    const labels = ctl ? ctl.labels : [];
    if (!this.opts.force && !labels.includes('phase:build')) {
      log('the control issue is not in phase:build yet; finish /spec and /plan, then run hw phase build');
      return 'idle';
    }
    if (labels.includes('builder:stop')) {
      this.stopAll();
      this.board(ctl, 'stopped (builder:stop). Run hw resume to continue.');
      return 'stopped';
    }
    const paused = labels.includes('builder:paused');
    this.shepherd();

    const openRaw = G.openIssues(this.root);
    const open = openRaw.map(issueMeta);
    const byNumber = new Map(open.map((m) => [m.number, m]));
    const closed = G.closedIssueNumbers(this.root);

    // 1. Progress every task we own.
    for (const task of Object.values(this.state.tasks)) {
      const meta = byNumber.get(task.issue);
      if (!meta && task.stage !== 'merging') {
        // closed by someone else, or merged: clean up
        if (this.running(task)) this.kill(task);
        this.removeWorktree(task);
        delete this.state.tasks[task.key];
        continue;
      }
      if (meta && !meta.builder && task.stage !== 'merging' && Date.now() - (task.claimedAt || 0) > 180e3) {
        // a human took it back
        if (this.running(task)) this.kill(task);
        this.checkpoint(task);
        delete this.state.tasks[task.key];
        log(`${task.key}: a human took this issue back`);
        continue;
      }
      if (this.running(task)) continue;
      if (task.retryAt && Date.now() < task.retryAt) continue;
      if (task.retryAt || (task.interrupted && !task.logFile)) {
        task.retryAt = null;
        task.interrupted = false;
        if (task.stage === 'ship') this.doShip(task);
        else if (task.stage === 'merging') this.watchPR(task);
        else if (task.stage === 'review') this.launch(task, this.reviewPrompt(task), { schema: REVIEW_SCHEMA, readOnly: true, model: cfg.reviewModel || cfg.model });
        else this.launch(task, task.sessionId ? 'Continue where you left off. Re-read the issue if you need to, finish the work, run node hw/hw.mjs check, update .hw/pr-body.md, then stop.' : this.buildPrompt(task), { resume: Boolean(task.sessionId), model: cfg.model });
        continue;
      }
      if (task.stage === 'merging') {
        this.watchPR(task);
        continue;
      }
      if (task.stage === 'ship') {
        this.doShip(task);
        continue;
      }
      const outcome = this.advance(task);
      if (outcome === 'ratelimit') {
        this.pauseForLimit(task);
        this.stopAll();
        return 'stopped';
      }
      if (outcome === 'resume') {
        task.interrupted = false;
        if (task.stage === 'review') this.launch(task, this.reviewPrompt(task), { schema: REVIEW_SCHEMA, readOnly: true, model: cfg.reviewModel || cfg.model });
        else this.launch(task, task.sessionId ? 'Continue where you left off. Finish the work, run node hw/hw.mjs check, update .hw/pr-body.md, then stop.' : this.buildPrompt(task), { resume: Boolean(task.sessionId), model: cfg.model });
      }
      if (outcome === 'ship') this.doShip(task);
    }

    // 2. The audit worker.
    if (this.state.audit && !this.running(this.state.audit)) {
      const r = this.finishAudit(open);
      if (r === 'ratelimit') {
        this.pauseForLimit(null);
        this.stopAll();
        return 'stopped';
      }
      if (r === 'complete') return 'complete';
      if (r === 'filed') {
        this.save();
        return 'working'; // pick the new issues up next cycle, with a fresh view of the board
      }
    }
    this.save();

    if (paused) {
      this.board(ctl, 'paused (builder:paused): finishing current tasks, starting nothing new.');
      return 'paused';
    }

    // 3. Take over stalled or silent human work.
    const mine = Object.values(this.state.tasks);
    let slots = cfg.workers - mine.filter((t) => t.stage !== 'merging').length;
    if (cfg.takeover && slots > 0) {
      const doing = open.filter((m) => !m.builder && ['status:doing', 'status:stalled'].includes(m.status));
      const hb = new Map(doing.map((m) => [m.number, G.lastHeartbeat(this.root, m.number)]));
      const st = new Map(doing.filter((m) => m.status === 'status:stalled').map((m) => [m.number, m.assignees.length ? G.stalledSince(this.root, m.number) : 1]));
      for (const t of takeovers(doing, hb, st, Date.now(), cfg)) {
        if (slots <= 0) break;
        if (mine.some((x) => x.issue === t.meta.number)) continue;
        this.start(t.meta, t.reason);
        slots -= 1;
      }
    }

    // 4. Start new work in priority order.
    if (slots > 0) {
      const lanes = Object.keys(loadLanes(this.root).lanes || {});
      const active = open.filter((m) => ['status:doing', 'status:review', 'status:stalled'].includes(m.status));
      for (const m of startable(open, closed, active, lanes, { slots, perLane: cfg.perLane })) {
        this.start(m, null);
        slots -= 1;
      }
    }

    // 5. Audit when it is time, or when there is nothing left to do.
    const busy = Object.values(this.state.tasks).length > 0;
    const todo = open.filter((m) => !m.control && !m.human && m.status === 'status:todo');
    const idle = !busy && todo.length === 0;
    const humansBusy = open.some((m) => !m.builder && !m.human && ['status:doing', 'status:review', 'status:stalled'].includes(m.status));
    const sinceAudit = Date.now() - (this.state.lastAuditAt || 0);
    // Audit right away when work merged since the last audit; otherwise wait a little before re-auditing an unchanged repo.
    const idleAudit = idle && !humansBusy && (this.state.mergedSinceAudit > 0 || sinceAudit > cfg.idleAuditMinutes * 60e3);
    if (!this.state.audit && (idleAudit || this.state.mergedSinceAudit >= cfg.auditEvery)) {
      this.state.lastAuditAt = Date.now();
      this.startAudit(open.filter((m) => !m.control), G.recentClosedTitles(this.root));
    }

    this.board(ctl, `building: ${Object.keys(this.state.tasks).length} task(s) in flight, ${todo.length} waiting${this.state.audit ? ', audit running' : ''}.`);
    return 'working';
  }

  markComplete() {
    const ctl = G.controlIssue(this.root);
    if (ctl) {
      G.edit(this.root, ctl.number, { add: ['phase:done'], remove: ['phase:build'] });
      const hands = humanWork(G.openIssues(this.root).map(issueMeta));
      const left = hands.length ? ` Still open for a person (hardware, cameras or logins): ${hands.map((m) => `#${m.number}`).join(', ')}.` : '';
      G.comment(this.root, ctl.number, `The builder finished: every planned feature it can build is built, and audits in a row found nothing left to build or polish.${left}`);
    }
    log('project complete');
  }

  async run() {
    this.lock();
    this.me = G.me(this.root);
    this.keepAwake();
    const stop = () => {
      log('builder exiting; workers keep running and will be picked up on the next hw build');
      this.stopAwake();
      this.unlock();
      process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    log(`builder started in ${this.root}`);
    try {
      for (;;) {
        let r;
        try {
          r = this.cycle();
        } catch (e) {
          log(`cycle error: ${e.stack || e.message}`);
          r = 'error';
        }
        if (r === 'complete') {
          this.markComplete();
          break;
        }
        if (this.opts.once) break;
        await new Promise((res) => setTimeout(res, this.cfg.pollSeconds * 1000));
      }
    } finally {
      this.stopAwake();
      this.unlock();
    }
  }
}
