import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentProblemsOnThisMachine, chooseAgent, installHint, locateAgent, needsVerdictInstructions, newSession, resolveAgent, runArgs, stageRun, verdictFrom, type Agent, type JsonSchema, type RunOutcome } from '../core/agents.ts';
import { configProblems, loadConfig, type BuilderSettings, type Config } from '../core/config.ts';
import { EXIT, KubaError, errorCode, errorMessage, fail } from '../core/errors.ts';
import { readJSON, readText, removeQuietly, writeJSONAtomic } from '../core/files.ts';
import { baseRef, checkpoint, commitAll, defaultBranch, fastForwardDefault, fetchOrigin, git, hasChanges, mainCheckout, restoreSnapshot, snapshot } from '../core/git.ts';
import { GitHub, type ControlIssue } from '../core/github.ts';
import { installGuards } from '../core/guards.ts';
import { claimBeat, holdCheckpoints, releaseCheckpoints, sendBeat } from '../core/heartbeat.ts';
import { laneNames, loadLanes } from '../core/lanes.ts';
import { pidAlive, run } from '../core/proc.ts';
import { humanWork, remainingWork, startable, takeovers } from '../core/schedule.ts';
import { ACTIVE_STATUSES, CONTROL, MARKERS, STATUS, formatTaskBlock, issueMeta, type TaskMeta } from '../core/tasks.ts';
import { openTaskWorktree, removeTaskWorktree, worktreesOf } from '../core/worktree.ts';
import { keepAwake } from './awake.ts';
import * as prompts from './prompts.ts';
import { AUDIT_SCHEMA, REVIEW_SCHEMA, type AuditReport, type ReviewVerdict } from './schemas.ts';
import type { BuilderState, IssueTask, Stage, Task } from './state.ts';
import { HALTING_OUTCOMES, pruneLogs, startWorker, stopWorker, summarizeRun, workerAlive } from './worker.ts';

const KIT_COMMENT = new RegExp(`^(${Object.values(MARKERS).map((marker) => marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`);

const KUBA_ENTRY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'kuba.ts');
const WORK_STAGES: ReadonlySet<Stage> = new Set(['build', 'fix', 'conflict', 'cifix']);
const FAILED_CHECKS = new Set(['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);
const PASSED_CHECKS = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const BACKOFF_MINUTES = [1, 3, 8, 15, 30];
const BOARD_INTERVAL_MS = 120_000;
const SHEPHERD_INTERVAL_MS = 60_000;
const BRANCH_UPDATE_INTERVAL_MS = 180_000;
const TAKEN_BACK_GRACE_MS = 180_000;
const OTHER_BUILDER_FRESH_MS = 10 * 60_000;
const EMPTY_STATE: BuilderState = { tasks: {}, audit: null, mergedSinceAudit: 0, cleanAudits: 0, blockedRetries: {}, lastAuditAt: 0, auditFailures: 0, auditRetryAt: 0 };
const RETRIES_BEFORE_PEOPLE = 2;
const MEMORY_KEPT_FREE_GB = 2;

function backoffMinutes(attempt: number): number {
  return BACKOFF_MINUTES[Math.min(Math.max(attempt, 1), BACKOFF_MINUTES.length) - 1] ?? 30;
}

const READ_ONLY_ENV = { KUBA_READ_ONLY: '1', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'remote.origin.pushurl', GIT_CONFIG_VALUE_0: 'reviews-and-audits-do-not-push' };

type HaltOutcome = 'missing' | 'limited' | 'account' | 'wrong-mode';

type Halt = { task: Task | null; agent: Agent; outcome: HaltOutcome; detail: string };

type AuditResult = 'halt' | 'retry' | 'complete' | 'filed' | 'continue';

type CycleResult = 'idle' | 'working' | 'paused' | 'stopped' | 'complete' | 'error';

type LaunchOptions = { resume?: boolean; schema?: JsonSchema | null; readOnly?: boolean };

export type BuilderOptions = { once?: boolean; force?: boolean; agent?: string; reviewAgent?: string };

const HALT_REASONS: Record<HaltOutcome, (agent: Agent, detail: string, mode: string) => string> = {
  missing: (agent) => `${agent.name} is not installed on the laptop that runs the builder`,
  limited: (agent) => `${agent.name} reported a usage limit`,
  account: (agent, detail) => `${agent.name} could not use this account (${detail})`,
  'wrong-mode': (_agent, detail, mode) => `workers started in ${detail} permission mode instead of ${mode}, so their edits would be refused`,
};

const HALT_ADVICE: Record<HaltOutcome, (agent: Agent) => string> = {
  missing: (agent) => `Install it (${installHint(agent)}) or change builder.agent in kuba/config.json, then run node kuba resume.`,
  limited: () => 'Use a limit reset or wait for it, then run node kuba resume.',
  account: (agent) => `Sign in to ${agent.name} on this machine again (run ${agent.bins[0]}), then run node kuba resume.`,
  'wrong-mode': () => 'Auto mode needs a plan and model that support it. Turn it on, or set builder.permissionMode in kuba/config.json, then run node kuba resume.',
};

function isHaltOutcome(outcome: string): outcome is HaltOutcome {
  return HALTING_OUTCOMES.has(outcome);
}

export function log(...parts: unknown[]): void {
  console.log(`[${new Date().toLocaleTimeString()}]`, ...parts);
}

export class Builder {
  readonly root: string;
  readonly options: Required<BuilderOptions>;
  readonly github: GitHub;
  readonly dir: string;
  readonly stateFile: string;
  readonly gitDir: string;
  state: BuilderState;
  config!: Config;
  workerId!: string;
  reviewerId!: string;
  worker!: Agent | null;
  reviewer!: Agent | null;
  halt: Halt | null = null;
  lastBoard = 0;
  lastShepherd = 0;
  readonly branchUpdates = new Map<number, number>();

  constructor(cwd: string, { once = false, force = false, agent = '', reviewAgent = '' }: BuilderOptions = {}) {
    this.root = mainCheckout(cwd) ?? fail('run node kuba build inside the repo');
    this.options = { once, force, agent, reviewAgent };
    this.github = new GitHub({ cwd: this.root });
    this.dir = path.join(this.root, '.kuba', 'builder');
    fs.mkdirSync(path.join(this.dir, 'logs'), { recursive: true });
    this.stateFile = path.join(this.dir, 'state.json');
    this.state = { ...EMPTY_STATE, ...readJSON<Partial<BuilderState>>(this.stateFile, {}) };
    this.gitDir = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: this.root }).out || path.join(this.root, '.git');
    this.loadSettings();
  }

  get settings(): BuilderSettings {
    return this.config.builder;
  }

  loadSettings(): void {
    this.config = loadConfig(this.root);
    this.workerId = chooseAgent(this.root, this.config, this.options.agent);
    this.reviewerId = this.options.reviewAgent || this.settings.reviewAgent || this.workerId;
    this.worker = resolveAgent(this.workerId, this.config);
    this.reviewer = resolveAgent(this.reviewerId, this.config);
  }

  get team(): { worker: Agent; reviewer: Agent } {
    if (!this.worker || !this.reviewer) throw new KubaError(`kuba/config.json names an agent this machine does not know (${!this.worker ? this.workerId : this.reviewerId})`);
    return { worker: this.worker, reviewer: this.reviewer };
  }

  agentFor(task: Task): Agent {
    return resolveAgent(task.runAgent ?? 'claude', this.config) ?? this.team.worker;
  }

  agentNames(): string {
    const { worker, reviewer } = this.team;
    return reviewer.id === worker.id ? worker.name : `${worker.name}, reviews by ${reviewer.name}`;
  }

  save(): void {
    writeJSONAtomic(this.stateFile, this.state);
  }

  base(): string {
    return defaultBranch(this.root);
  }

  agentBody(name: string): string {
    return readText(path.join(this.root, '.claude', 'agents', `${name}.md`)).replace(/^---[\s\S]*?---\s*/, '');
  }

  preflight(): string[] {
    const problems = configProblems(this.config, loadLanes(this.root));
    for (const [id, agent] of [[this.workerId, this.worker], [this.reviewerId, this.reviewer]] as const) {
      if (!agent) problems.push(`"${id}" is not a known agent. Built in: run node kuba agents to list them, or define it under "agents" in kuba/config.json.`);
    }
    const agents = new Map([this.worker, this.reviewer].filter((agent): agent is Agent => agent !== null).map((agent) => [agent.id, agent]));
    for (const agent of agents.values()) problems.push(...agentProblemsOnThisMachine(agent));
    const guards = installGuards(this.root);
    if (guards.note) log(guards.note);
    if (!this.config.check.trim()) {
      problems.push('kuba/config.json has no "check" command. The builder ships only work that passes it, so set it first (CI runs the same command).');
    }
    for (const agent of ['reviewer', 'auditor']) {
      if (!this.agentBody(agent).trim()) problems.push(`.claude/agents/${agent}.md is missing or empty, and the builder's ${agent} runs from it. Restore it from the kit.`);
    }
    return problems;
  }

  lock(): () => void {
    const file = path.join(this.dir, 'lock.json');
    const claim = JSON.stringify({ pid: process.pid, at: Date.now(), host: os.hostname() });
    try {
      fs.writeFileSync(file, claim, { flag: 'wx' });
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
      const holder = readJSON<{ pid: number; at: number } | null>(file, null);
      if (holder && holder.pid !== process.pid && pidAlive(holder.pid, holder.at)) {
        throw new KubaError(`the builder looks like it is already running on this machine (pid ${holder.pid}). If it is not, delete ${path.relative(this.root, file)} and run node kuba build again.`);
      }
      writeJSONAtomic(file, JSON.parse(claim));
    }
    return () => {
      if (readJSON<{ pid?: number } | null>(file, null)?.pid === process.pid) removeQuietly(file);
    };
  }

  otherBuilder(control: ControlIssue): { host: string; at: number } | null {
    const board = this.github.statusBoard(control.number);
    if (!board || board.host === os.hostname()) return null;
    return Date.now() - board.at < OTHER_BUILDER_FRESH_MS ? board : null;
  }

  resumable(task: Task): boolean {
    return Boolean(task.sessionId) && (task.agent ?? 'claude') === this.team.worker.id;
  }

  launch(task: Task, prompt: string, { resume = false, schema = null, readOnly = false }: LaunchOptions = {}): void {
    const settings = this.settings;
    const agent = readOnly ? this.team.reviewer : this.team.worker;
    const located = locateAgent(agent) ?? (() => {
      throw new KubaError(`${agent.name} is no longer on PATH`);
    })();
    const model = readOnly ? settings.reviewModel || settings.model : settings.model;
    const resuming = !readOnly && resume && this.resumable(task) ? (task.sessionId ?? null) : null;
    const session = resuming ?? newSession(agent, task.key);
    if (!readOnly && session && agent.sessions === 'own') Object.assign(task, { sessionId: session, agent: agent.id });
    if (!readOnly && !resuming && agent.sessions !== 'own') Object.assign(task, { sessionId: null, agent: agent.id });
    if (readOnly && task.issue) {
      holdCheckpoints(this.root, task.issue);
      commitAll(task.worktree, `chore(${task.lane}): work so far (#${task.issue})`);
      task.snapshot = snapshot(task.worktree);
    }
    const withIssue = agent.shell === false && task.issue && (task.stage === 'build' || task.stage === 'review') ? `${prompt}\n\n${this.issueText(task.issue, task.title)}` : prompt;
    const full = schema && needsVerdictInstructions(agent) ? `${withIssue}\n\n${prompts.answerWith(schema)}` : withIssue;
    const { input, schemaFile } = stageRun(agent, { cwd: task.worktree, prompt: full, schema, gitDir: this.gitDir });
    const args = runArgs(agent, located, { model, resume: resuming, session, mode: settings.permissionMode, readOnly, schema, schemaFile, cwd: task.worktree });
    const logFile = path.join(this.dir, 'logs', `${task.key}-${task.stage}-${Date.now()}.log`);
    const env = {
      ...process.env,
      ...agent.env,
      KUBA_LANE: task.lane || 'integrator',
      KUBA_ISSUE: task.issue ? String(task.issue) : '',
      KUBA_WORKER: 'builder',
      ...(readOnly ? READ_ONLY_ENV : {}),
    };
    const pid = startWorker(located, { cwd: task.worktree, input, logFile, env, args });
    Object.assign(task, { pid, logFile, runAgent: agent.id, savedAt: Date.now(), startedAt: task.startedAt ?? Date.now() });
    this.save();
    const resumed = resuming ? ' (resumed)' : '';
    log(task.issue ? `${task.key}: ${task.stage}${resumed} started with ${agent.name}` : `${task.stage} started with ${agent.name}`);
  }

  issueText(number: number, title: string | undefined): string {
    const issue = this.github.issue(number) ?? { number, title, body: '' };
    const comments = (this.github.comments(number) ?? []).filter((comment) => !KIT_COMMENT.test(comment.body ?? ''));
    return prompts.issueText(issue, comments);
  }

  launchReview(task: IssueTask): void {
    const reviewer = this.agentBody('reviewer');
    this.launch(task, prompts.reviewPrompt(task, { reviewer, base: this.base() }), { schema: REVIEW_SCHEMA, readOnly: true });
  }

  undoReviewEdits(task: Task): void {
    if (task.issue) releaseCheckpoints(this.root, task.issue);
    if (!task.snapshot) return;
    const undone = restoreSnapshot(task.worktree, task.snapshot);
    task.snapshot = null;
    if (undone.restored) log(`${task.key}: the review changed the branch, so its changes were undone`);
  }

  beat(task: IssueTask): void {
    if (this.agentFor(task).hooks || !WORK_STAGES.has(task.stage)) return;
    const due = claimBeat(this.root, task.issue, this.settings.checkpointMinutes);
    if (due) sendBeat({ main: this.root, cwd: task.worktree, issue: task.issue, checkpoint: due.checkpoint, env: { ...process.env, KUBA_WORKER: 'builder' } });
  }

  runStage(task: IssueTask): void {
    if (task.stage === 'ship') return this.ship(task);
    if (task.stage === 'merging') return this.watchPullRequest(task);
    if (task.stage === 'review') return this.launchReview(task);
    const prompt = this.resumable(task) ? prompts.continuePrompt() : prompts.buildPrompt(task, this.base());
    return this.launch(task, prompt, { resume: this.resumable(task) });
  }

  retryLater(task: IssueTask, why: string): void {
    task.attempt = (task.attempt ?? 0) + 1;
    task.pid = null;
    if (task.attempt > this.settings.maxAttempts) return this.block(task, `${why}, after ${task.attempt - 1} attempts`);
    const minutes = backoffMinutes(task.attempt);
    task.retryAt = Date.now() + minutes * 60e3;
    this.save();
    log(`${task.key}: ${why}; retrying in ${minutes} min`);
  }

  block(task: IssueTask, why: string): void {
    this.github.editIssue(task.issue, { add: [STATUS.blocked], remove: [STATUS.doing, STATUS.review] });
    this.github.comment(task.issue, `The builder parked this issue: ${why}. The next audit looks at it again.`);
    checkpoint(task.worktree, task.issue);
    delete this.state.tasks[task.key];
    this.save();
    log(`${task.key}: blocked (${why.split('\n')[0]})`);
  }

  keepSession(task: Task, agent: Agent, result: RunOutcome): void {
    if (result.sessionId && WORK_STAGES.has(task.stage) && agent.sessions === 'reported') Object.assign(task, { sessionId: result.sessionId, agent: agent.id });
  }

  finishRun(task: IssueTask): void {
    const agent = this.agentFor(task);
    const result = summarizeRun(task.logFile, agent, this.settings.permissionMode);
    task.pid = null;
    if (task.stage === 'review') this.undoReviewEdits(task);
    this.keepSession(task, agent, result);
    if (isHaltOutcome(result.outcome)) {
      task.relaunch = true;
      this.halt = { task, agent, outcome: result.outcome, detail: result.detail };
      return this.save();
    }
    if (result.outcome === 'not-started') return this.retryLater(task, `${agent.name} did not start`);
    if (result.outcome === 'interrupted') {
      task.interruptions = (task.interruptions ?? 0) + 1;
      if (task.interruptions === 1) return this.runStage(task);
      return this.retryLater(task, 'the worker stopped before it finished');
    }
    if (result.outcome === 'error') return this.retryLater(task, `${agent.name} ended with an error (${result.detail})`);
    task.interruptions = 0;
    task.attempt = 0;
    return this.advance(task, result);
  }

  advance(task: IssueTask, result: RunOutcome): void {
    const blockedNote = path.join(task.worktree, '.kuba', 'blocked.md');
    if (WORK_STAGES.has(task.stage) && fs.existsSync(blockedNote)) {
      const why = readText(blockedNote).slice(0, 1500);
      fs.rmSync(blockedNote, { force: true });
      return this.block(task, `the worker could not finish:\n\n${why}`);
    }
    if (task.stage === 'cifix' && this.head(task) === task.ciHead && !hasChanges(task.worktree)) {
      const rerun = this.github.rerunFailed(task.branch ?? '', task.ciSha);
      log(`${task.key}: the CI fix changed nothing, so the failed checks run again${rerun.ok ? '' : ` (rerun failed: ${rerun.err.split('\n')[0]})`}`);
      task.stage = 'merging';
      return this.save();
    }
    if (task.stage === 'review') return this.handleVerdict(task, verdictFrom<ReviewVerdict>(this.agentFor(task), result.parsed, REVIEW_SCHEMA));
    if (task.stage === 'conflict' || task.stage === 'cifix') {
      task.stage = 'ship';
      return this.ship(task);
    }
    task.stage = 'review';
    return this.launchReview(task);
  }

  handleVerdict(task: IssueTask, verdict: ReviewVerdict | null): void {
    if (!verdict || typeof verdict.ready !== 'boolean') return this.retryLater(task, 'the review returned no verdict');
    const findings = verdict.findings ?? [];
    if (verdict.ready || findings.length === 0) {
      task.stage = 'ship';
      return this.ship(task);
    }
    const round = task.reviewRound ?? 0;
    if (round >= this.settings.maxReviewRounds) {
      const notes = findings.map((finding) => `* ${finding.problem}`).join('\n');
      this.github.comment(task.issue, `Shipping after ${round} review rounds. Remaining reviewer notes:\n\n${notes}`);
      task.stage = 'ship';
      return this.ship(task);
    }
    task.reviewRound = round + 1;
    task.stage = 'fix';
    return this.launch(task, prompts.fixPrompt(findings), { resume: true });
  }

  ship(task: IssueTask): void {
    holdCheckpoints(this.root, task.issue);
    const shipped = run(process.execPath, [KUBA_ENTRY, 'ship', '--issue', String(task.issue)], { cwd: task.worktree, timeout: 1_800_000 });
    releaseCheckpoints(this.root, task.issue);
    const tail = (count: number) => shipped.out.split('\n').slice(-count).join('\n');
    if (shipped.code === EXIT.ok) {
      task.stage = 'merging';
      task.pr = Number(/\/pull\/(\d+)/.exec(shipped.out)?.[1]) || task.pr;
      task.attempt = 0;
      this.save();
      return log(`${task.key}: PR ${task.pr ?? ''} queued`);
    }
    if (shipped.code === EXIT.checkFailed) {
      task.shipFailures = (task.shipFailures ?? 0) + 1;
      if (task.shipFailures > this.settings.maxAttempts) return this.block(task, 'the checks kept failing after repeated fixes');
      log(`${task.key}: ${/^kuba lint: \d+ problem/m.test(shipped.out) ? 'the code rules' : 'the check'} failed before shipping`);
      task.stage = 'fix';
      return this.launch(task, prompts.checkFailedPrompt(tail(120)), { resume: true });
    }
    if (shipped.code === EXIT.conflict) {
      const onto = /CONFLICT rebasing on (\S+):/.exec(shipped.out)?.[1] ?? `origin/${this.base()}`;
      log(`${task.key}: rebasing on ${onto} before shipping hit a conflict`);
      return this.mergeRound(task, 'conflict', prompts.conflictPrompt(tail(40), onto));
    }
    task.stage = 'ship';
    return this.retryLater(task, `ship failed: ${tail(5).replace(/\s+/g, ' ').trim() || `exit ${shipped.code}`}`);
  }

  head(task: Task): string {
    return git(['rev-parse', 'HEAD'], { cwd: task.worktree }).out;
  }

  mergeRound(task: IssueTask, stage: Stage, prompt: string): void {
    if (stage === 'conflict' && this.team.worker.shell === false) {
      this.github.editIssue(task.issue, { add: ['human'] });
      return this.block(task, `its branch conflicts with ${this.base()}, and ${this.team.worker.name} cannot run git to rebase it, so a person resolves it with node kuba new ${task.issue}`);
    }
    task.mergeRounds = (task.mergeRounds ?? 0) + 1;
    if (task.mergeRounds > this.settings.maxAttempts) return this.block(task, `its PR still could not merge after ${task.mergeRounds - 1} rounds of fixes`);
    task.stage = stage;
    return this.launch(task, prompt, { resume: true });
  }

  watchPullRequest(task: IssueTask): void {
    const pulls = this.github.pullRequestsFor(task.branch ?? '');
    if (pulls === null) return;
    const pull = pulls[0];
    if (!pull) {
      task.stage = 'ship';
      return this.retryLater(task, 'its PR was not found after shipping');
    }
    if (pull.state === 'MERGED') {
      log(`${task.key}: merged`);
      removeTaskWorktree(this.root, { path: task.worktree, branch: task.branch });
      delete this.state.tasks[task.key];
      this.state.mergedSinceAudit += 1;
      return this.save();
    }
    if (pull.state === 'CLOSED') return this.block(task, 'its PR was closed without merging');
    const checks = (pull.statusCheckRollup ?? []).map((check) => check.conclusion || check.state);
    if (checks.some((state) => FAILED_CHECKS.has(state ?? ''))) {
      Object.assign(task, { ciHead: this.head(task), ciSha: pull.headRefOid });
      return this.mergeRound(task, 'cifix', prompts.ciFailedPrompt(this.github.failedRunLog(pull.headRefName, pull.headRefOid)));
    }
    if (pull.mergeable === 'CONFLICTING') return this.mergeRound(task, 'conflict', prompts.conflictPrompt('', `origin/${this.base()}`));
    const green = checks.length > 0 && checks.every((state) => PASSED_CHECKS.has(state ?? ''));
    if (!green || pull.autoMergeRequest) return;
    task.requeues = (task.requeues ?? 0) + 1;
    this.save();
    if (task.requeues > 2) {
      task.requeues = 0;
      return this.mergeRound(task, 'conflict', prompts.mergeQueuePrompt(this.base()));
    }
    const queued = this.github.queue(pull.number);
    if (!queued.ok) log(`${task.key}: could not queue PR ${pull.number} (${queued.err.split('\n')[0]})`);
  }

  progress(task: IssueTask): void {
    if (workerAlive(task)) return this.beat(task);
    if (task.retryAt && Date.now() < task.retryAt) return;
    if (task.retryAt || task.relaunch) {
      task.retryAt = null;
      task.relaunch = false;
      return this.runStage(task);
    }
    if (task.stage === 'merging') return this.watchPullRequest(task);
    if (task.stage === 'ship') return this.ship(task);
    return this.finishRun(task);
  }

  forget(task: IssueTask, { removeWorktree }: { removeWorktree: boolean }): void {
    if (workerAlive(task)) stopWorker(task);
    this.undoReviewEdits(task);
    if (task.worktree) checkpoint(task.worktree, task.issue);
    if (removeWorktree) removeTaskWorktree(this.root, { path: task.worktree, branch: task.branch });
    delete this.state.tasks[task.key];
  }

  stillOurs(task: IssueTask, meta: TaskMeta | undefined): boolean {
    if (!meta && task.stage !== 'merging') {
      const { found, issue } = this.github.issueLookup(task.issue);
      if (found && issue?.state !== 'CLOSED') return Boolean(issue);
      log(`${task.key}: the issue was ${found ? 'closed elsewhere' : 'deleted or moved'}; its work is pushed and the task is let go`);
      this.forget(task, { removeWorktree: found });
      return false;
    }
    if (meta && !meta.builder && task.stage !== 'merging' && Date.now() - (task.claimedAt ?? 0) > TAKEN_BACK_GRACE_MS) {
      log(`${task.key}: a person took this issue back`);
      this.forget(task, { removeWorktree: false });
      return false;
    }
    return true;
  }

  start(meta: TaskMeta, reason: string | null): boolean {
    const claim = this.github.claim(meta.number, { unassign: reason ? meta.assignees : [] });
    if (!claim.won) {
      log(`#${meta.number}: ${claim.winner} claimed it first`);
      return false;
    }
    const labelled = this.github.editIssue(meta.number, { add: ['builder', STATUS.doing], remove: [STATUS.todo, STATUS.stalled, STATUS.blocked] });
    if (!labelled.ok) {
      log(`#${meta.number}: GitHub did not take the labels (${labelled.err.split('\n')[0]}); letting it go for now`);
      this.github.editIssue(meta.number, { unassign: ['@me'] });
      return false;
    }
    if (reason) {
      this.github.comment(meta.number, `The builder took this over: ${reason}. It continues from the pushed branch and any handoff notes. To take it back, run node kuba new ${meta.number} --force.`);
    }
    const key = `${meta.lane}_${meta.number}`;
    const worktree = openTaskWorktree({ root: this.root, config: this.config, lane: meta.lane, issue: meta.number, title: meta.title });
    if (!worktree.ok) {
      log(`${key}: could not create a worktree (${worktree.error}); it goes back on the board`);
      this.github.editIssue(meta.number, { add: [STATUS.todo], remove: ['builder', STATUS.doing], unassign: ['@me'] });
      return false;
    }
    const task: IssueTask = { key, issue: meta.number, title: meta.title, lane: meta.lane, stage: 'build', worktree: worktree.path, branch: worktree.branch, attempt: 0, reviewRound: 0, takeover: Boolean(reason), sessionId: null, pid: null, claimedAt: Date.now() };
    fs.rmSync(path.join(worktree.path, '.kuba', 'blocked.md'), { force: true });
    this.state.tasks[task.key] = task;
    this.launch(task, prompts.buildPrompt(task, this.base()));
    return true;
  }

  takeOver(open: readonly TaskMeta[], slots: number): number {
    if (!this.settings.takeover || slots <= 0) return 0;
    const owned = new Set(Object.values(this.state.tasks).map((task) => task.issue));
    const candidates = open.filter((meta) => (meta.status === STATUS.doing || meta.status === STATUS.stalled) && !owned.has(meta.number) && !meta.human && !meta.control);
    const heartbeats = new Map<number, number>();
    const stalledAt = new Map<number, number>();
    for (const meta of candidates) {
      const activity = this.github.activity(meta.number);
      heartbeats.set(meta.number, activity ? activity.heartbeat : Date.now());
      if (activity?.stalledAt) stalledAt.set(meta.number, activity.stalledAt);
    }
    let started = 0;
    for (const { meta, reason } of takeovers(candidates, { heartbeats, stalledAt, owned, lanes: laneNames(loadLanes(this.root)), now: Date.now(), ...this.settings })) {
      if (started >= slots) break;
      if (this.start(meta, reason)) started += 1;
    }
    return started;
  }

  startNew(open: readonly TaskMeta[], slots: number): number {
    if (slots <= 0) return 0;
    const active = open.filter((meta) => ACTIVE_STATUSES.includes(meta.status));
    let started = 0;
    for (const meta of startable(open, active, laneNames(loadLanes(this.root)), { slots, perLane: this.settings.perLane })) {
      if (this.start(meta, null)) started += 1;
    }
    return started;
  }

  maybeAudit(open: readonly TaskMeta[]): void {
    if (this.state.audit || Date.now() < (this.state.auditRetryAt ?? 0)) return;
    const settings = this.settings;
    const todo = open.filter((meta) => !meta.control && !meta.human && meta.status === STATUS.todo);
    const peopleBusy = open.some((meta) => !meta.builder && !meta.human && ACTIVE_STATUSES.includes(meta.status));
    const idle = Object.keys(this.state.tasks).length === 0 && todo.length === 0 && !peopleBusy;
    const quietLongEnough = Date.now() - (this.state.lastAuditAt ?? 0) > settings.idleAuditMinutes * 60e3;
    if ((idle && (this.state.mergedSinceAudit > 0 || quietLongEnough)) || this.state.mergedSinceAudit >= settings.auditEvery) {
      this.startAudit(open.filter((meta) => !meta.control));
    }
  }

  startAudit(open: readonly TaskMeta[]): void {
    const key = `audit_${Date.now()}`;
    const worktree = path.join(worktreesOf(this.root), key);
    fetchOrigin(this.root);
    const added = git(['worktree', 'add', '--detach', worktree, baseRef(this.root)], { cwd: this.root, timeout: 120_000 });
    if (!added.ok) return log(`audit: could not create a worktree (${added.err})`);
    this.state.lastAuditAt = Date.now();
    this.state.audit = { key, issue: null, lane: 'integrator', stage: 'audit', worktree };
    const prompt = prompts.auditPrompt({
      auditor: this.agentBody('auditor'),
      lanes: laneNames(loadLanes(this.root)),
      open,
      closed: this.github.recentClosedTitles(),
      maxIssues: this.settings.auditMaxIssues,
    });
    this.launch(this.state.audit, prompt, { schema: AUDIT_SCHEMA, readOnly: true });
  }

  fileAuditIssues(report: AuditReport): number {
    const lanes = laneNames(loadLanes(this.root));
    let created = 0;
    for (const gap of (report.issues ?? []).slice(0, this.settings.auditMaxIssues)) {
      const lane = lanes.includes(gap.lane) ? gap.lane : 'integrator';
      const block = formatTaskBlock({
        feature: gap.feature,
        lane,
        priority: Number.isInteger(gap.priority) ? gap.priority : 1,
        depends: gap.depends ?? [],
        paths: gap.paths ?? [],
        kind: gap.kind || 'gap',
      });
      const number = this.github.createIssue({ title: gap.title, body: `${block}\n\n${gap.body}`, labels: [`lane:${lane}`, STATUS.todo, 'gap', ...(gap.demo ? ['demo'] : [])] });
      if (number) created += 1;
    }
    return created;
  }

  finishAudit(audit: Task, open: readonly TaskMeta[]): AuditResult {
    const agent = this.agentFor(audit);
    const result = summarizeRun(audit.logFile, agent, this.settings.permissionMode);
    git(['worktree', 'remove', '--force', audit.worktree], { cwd: this.root, timeout: 120_000 });
    this.state.audit = null;
    if (isHaltOutcome(result.outcome)) {
      this.halt = { task: null, agent, outcome: result.outcome, detail: result.detail };
      return 'halt';
    }
    const report = result.outcome === 'success' ? verdictFrom<AuditReport>(agent, result.parsed, AUDIT_SCHEMA) : null;
    if (!report) {
      this.state.auditFailures = (this.state.auditFailures ?? 0) + 1;
      const minutes = backoffMinutes(this.state.auditFailures);
      this.state.auditRetryAt = Date.now() + minutes * 60e3;
      log(`audit ended without a result; it runs again in ${minutes} min`);
      return 'retry';
    }
    this.state.auditFailures = 0;
    this.state.auditRetryAt = 0;
    const created = this.fileAuditIssues(report);
    const blockedNow = new Map(open.filter((meta) => meta.status === STATUS.blocked && !meta.human).map((meta) => [meta.number, meta]));
    for (const number of (report.retry ?? []).filter((candidate) => blockedNow.has(candidate))) {
      this.state.blockedRetries[number] = (this.state.blockedRetries[number] ?? 0) + 1;
      if (this.state.blockedRetries[number] > RETRIES_BEFORE_PEOPLE) {
        this.github.editIssue(number, { add: ['human'] });
        this.github.comment(number, `The builder tried this ${RETRIES_BEFORE_PEOPLE + 1} times and could not finish it, so it is now for a person. Read the notes above, then pick it up with node kuba new ${number}.`);
        continue;
      }
      this.github.editIssue(number, { add: [STATUS.todo], remove: [STATUS.blocked, 'builder'], unassign: ['@me'] });
      this.github.comment(number, 'The audit thinks a new approach can work, so this is back on the board.');
    }
    const drops = (report.drop ?? []).filter((entry) => blockedNow.has(entry.number));
    const dropped = new Set(drops.map((entry) => entry.number));
    for (const entry of drops) this.github.closeIssue(entry.number, `Closed by the audit: ${entry.reason}`);
    this.state.mergedSinceAudit = 0;
    const stillOpen = remainingWork(open).filter((meta) => !dropped.has(meta.number));
    this.state.cleanAudits = report.complete && created === 0 && stillOpen.length === 0 ? this.state.cleanAudits + 1 : 0;
    const control = this.github.controlIssue();
    if (control) {
      this.github.comment(control.number, `Audit: ${report.summary}\n\nNew issues: ${created}. Clean audits in a row: ${this.state.cleanAudits} of ${this.settings.completeAfterCleanAudits}.`);
    }
    log(`audit done: ${created} new issue(s), clean streak ${this.state.cleanAudits}`);
    if (this.state.cleanAudits >= this.settings.completeAfterCleanAudits) return 'complete';
    return created > 0 || (report.retry ?? []).length ? 'filed' : 'continue';
  }

  stopAll(): void {
    for (const task of Object.values(this.state.tasks)) {
      if (workerAlive(task)) stopWorker(task);
      if (WORK_STAGES.has(task.stage) || task.stage === 'review') {
        const agent = this.agentFor(task);
        const last = summarizeRun(task.logFile, agent, this.settings.permissionMode);
        this.keepSession(task, agent, last);
        if (last.outcome !== 'success') task.relaunch = true;
      }
      this.undoReviewEdits(task);
      if (task.worktree) checkpoint(task.worktree, task.issue);
    }
    const audit = this.state.audit;
    if (audit) {
      if (workerAlive(audit)) stopWorker(audit);
      git(['worktree', 'remove', '--force', audit.worktree], { cwd: this.root, timeout: 120_000 });
      this.state.audit = null;
    }
    this.save();
  }

  stopForHalt(control: ControlIssue | null, halt: Halt): CycleResult {
    const { task, agent, outcome, detail } = halt;
    this.halt = null;
    const reason = HALT_REASONS[outcome](agent, detail, this.settings.permissionMode);
    if (control) {
      this.github.editIssue(control.number, { add: [CONTROL.stop] });
      const where = task?.issue ? ` while working on #${task.issue}` : '';
      this.github.comment(control.number, `@${this.github.login()} The builder stopped because ${reason}${where}. Work is saved. ${HALT_ADVICE[outcome](agent)}`);
    }
    this.stopAll();
    log(`${reason}: the builder stopped until node kuba resume`);
    return 'stopped';
  }

  workerLimit(): number {
    const { workers, workerMemoryGB } = this.settings;
    const wanted = Number.isFinite(workers) ? Math.max(0, Math.floor(workers)) : 0;
    if (!Number.isFinite(workerMemoryGB) || workerMemoryGB <= 0) return wanted;
    const fits = Math.round((os.totalmem() / 1024 ** 3 - MEMORY_KEPT_FREE_GB) / workerMemoryGB);
    return Math.min(wanted, Math.max(1, fits));
  }

  pruneLogs(): void {
    const inUse = new Set([...Object.values(this.state.tasks), ...(this.state.audit ? [this.state.audit] : [])].flatMap((task) => (task.logFile ? [task.logFile] : [])));
    pruneLogs(path.join(this.dir, 'logs'), inUse);
  }

  describe(task: Task): string {
    if (workerAlive(task)) return 'working';
    return task.retryAt ? 'waiting to retry' : 'idle';
  }

  postBoard(control: ControlIssue | null, summary: string): void {
    if (!control || Date.now() - this.lastBoard < BOARD_INTERVAL_MS) return;
    this.lastBoard = Date.now();
    const rows = Object.values(this.state.tasks).map((task) => `| #${task.issue} | ${task.lane} | ${task.stage} | ${this.describe(task)} |`);
    const body = [
      `Builder on ${os.hostname()} at ${new Date().toISOString()}`,
      '',
      `State: ${summary}`,
      '',
      `Agent: ${this.agentNames()}`,
      '',
      '| Issue | Lane | Stage | Process |',
      '| --- | --- | --- | --- |',
      ...(rows.length ? rows : ['| none | | | |']),
      '',
      `Merged since last audit: ${this.state.mergedSinceAudit}. Clean audits in a row: ${this.state.cleanAudits} of ${this.settings.completeAfterCleanAudits}.`,
    ].join('\n');
    this.github.upsertMarkedComment(control.number, MARKERS.statusBoard, body);
  }

  shepherd(): void {
    if (Date.now() - this.lastShepherd < SHEPHERD_INTERVAL_MS) return;
    this.lastShepherd = Date.now();
    const behind = this.github
      .openPullRequests()
      .filter((pull) => pull.autoMergeRequest && pull.mergeStateStatus === 'BEHIND')
      .sort((a, b) => a.number - b.number)[0];
    if (!behind || Date.now() - (this.branchUpdates.get(behind.number) ?? 0) < BRANCH_UPDATE_INTERVAL_MS) return;
    this.branchUpdates.set(behind.number, Date.now());
    const updated = this.github.updateBranch(behind.number);
    log(updated.ok ? `PR #${behind.number} was behind ${this.base()}: updated its branch so it can merge` : `PR #${behind.number} is behind and could not be updated: ${updated.err}`);
  }

  catchUp(): void {
    fetchOrigin(this.root);
    const forwarded = fastForwardDefault(this.root);
    if (!forwarded.ok) log(`the main checkout could not catch up with ${baseRef(this.root)} (${forwarded.err}); config and lanes may be stale`);
  }

  cycle(): CycleResult {
    this.catchUp();
    this.loadSettings();
    if (!this.worker || !this.reviewer) {
      log(`kuba/config.json names an agent this machine does not know (${!this.worker ? this.workerId : this.reviewerId}); fix it, then the builder continues`);
      return 'idle';
    }
    const control = this.github.controlIssue();
    const labels = control?.labels ?? [];
    if (!this.options.force && !labels.includes('phase:build')) {
      log('the control issue is not in phase:build yet; finish /spec and /plan, then run node kuba phase build');
      return 'idle';
    }
    if (labels.includes(CONTROL.stop)) {
      this.stopAll();
      this.postBoard(control, `stopped (${CONTROL.stop}). Run node kuba resume to continue.`);
      return 'stopped';
    }
    const absent = [this.worker, this.reviewer].find((agent) => !locateAgent(agent));
    if (absent) return this.stopForHalt(control, { task: null, agent: absent, outcome: 'missing', detail: '' });
    this.shepherd();
    const issues = this.github.openIssues();
    if (!issues) {
      log('GitHub did not answer; trying again next cycle');
      return 'working';
    }
    const open = issues.map(issueMeta);
    const byNumber = new Map(open.map((meta) => [meta.number, meta]));
    for (const task of Object.values(this.state.tasks)) {
      if (this.stillOurs(task, byNumber.get(task.issue))) this.progress(task);
      if (this.halt) break;
    }
    const audit = this.state.audit;
    if (!this.halt && audit && !workerAlive(audit)) {
      const outcome = this.finishAudit(audit, open);
      if (outcome === 'complete' || outcome === 'filed') {
        this.save();
        return outcome === 'complete' ? 'complete' : 'working';
      }
    }
    if (this.halt) return this.stopForHalt(control, this.halt);
    this.save();
    if (labels.includes(CONTROL.paused)) {
      this.postBoard(control, `paused (${CONTROL.paused}): finishing current tasks, starting nothing new.`);
      return 'paused';
    }
    this.pruneLogs();
    let slots = this.workerLimit() - Object.values(this.state.tasks).filter((task) => task.stage !== 'merging').length;
    slots -= this.takeOver(open, slots);
    this.startNew(open, slots);
    this.maybeAudit(open);
    const waiting = open.filter((meta) => !meta.control && !meta.human && meta.status === STATUS.todo).length;
    this.postBoard(control, `building: ${Object.keys(this.state.tasks).length} task(s) in flight, ${waiting} waiting${this.state.audit ? ', audit running' : ''}.`);
    return 'working';
  }

  markComplete(): void {
    const control = this.github.controlIssue();
    if (control) {
      this.github.editIssue(control.number, { add: ['phase:done'], remove: ['phase:build'] });
      const hands = humanWork((this.github.openIssues() ?? []).map(issueMeta));
      const left = hands.length ? ` Still open for a person (hardware, cameras or logins): ${hands.map((meta) => `#${meta.number}`).join(', ')}.` : '';
      this.github.comment(control.number, `The builder finished: every planned feature it can build is built, and audits in a row found nothing left to build or polish.${left}`);
    }
    log('project complete');
  }

  status(): string {
    const tasks = Object.values(this.state.tasks);
    const lines = tasks.length ? tasks.map((task) => `#${task.issue} ${task.lane} ${task.stage} ${this.describe(task)}`) : ['no tasks in flight'];
    lines.push(`audit: ${this.state.audit ? 'running' : 'none'}; merged since last audit: ${this.state.mergedSinceAudit}; clean audits in a row: ${this.state.cleanAudits}`);
    return lines.join('\n');
  }

  async run(): Promise<void> {
    this.catchUp();
    this.loadSettings();
    const problems = this.preflight();
    if (problems.length) throw new KubaError(`the builder cannot start:\n${problems.map((problem) => `  * ${problem}`).join('\n')}`);
    const unlock = this.lock();
    const control = this.options.force ? null : this.github.controlIssue();
    const elsewhere = control ? this.otherBuilder(control) : null;
    if (elsewhere) {
      unlock();
      const minutes = Math.round((Date.now() - elsewhere.at) / 60e3);
      throw new KubaError(`a builder on ${elsewhere.host} posted its status ${minutes} minute(s) ago. Run one builder per repo; pass --force if that one is gone.`);
    }
    const awake = this.settings.keepAwake ? keepAwake(process.pid) : null;
    const shutdown = () => {
      awake?.kill();
      unlock();
    };
    const exitOnSignal = () => {
      log('builder exiting; workers keep running and the next node kuba build picks them up');
      shutdown();
      process.exit(0);
    };
    process.once('SIGINT', exitOnSignal);
    process.once('SIGTERM', exitOnSignal);
    const limit = this.workerLimit();
    const room = limit < this.settings.workers ? ` (${Math.round(os.totalmem() / 1024 ** 3)} GB of memory fits ${limit} of the ${this.settings.workers} set in builder.workers)` : '';
    log(`builder started in ${this.root} with ${this.agentNames()}, ${limit} worker(s) at a time${room}`);
    try {
      for (;;) {
        let outcome: CycleResult;
        try {
          outcome = this.cycle();
        } catch (error) {
          log(`cycle error: ${error instanceof Error ? (error.stack ?? error.message) : errorMessage(error)}`);
          outcome = 'error';
        }
        if (outcome === 'complete') {
          this.markComplete();
          break;
        }
        if (this.options.once) break;
        await new Promise((resolve) => setTimeout(resolve, this.settings.pollSeconds * 1000));
      }
    } finally {
      shutdown();
    }
  }
}
