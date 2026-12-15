import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CustomAgent } from '../core/agents.ts';
import { errorMessage } from '../core/errors.ts';
import { copyTree, removeQuietly } from '../core/files.ts';
import type { AgentCall, FakeDatabase } from './fake-db.ts';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TWO_HOURS_AGO = () => new Date(Date.now() - 2 * 3600e3).toISOString();

const PLAN = {
  tasks: [
    { id: 'T1', title: 'Skeleton: scaffold, CI, app shell', lane: 'integrator', kind: 'skeleton', priority: 0, demo: true, acceptance: ['app boots'] },
    { id: 'T2', title: 'Home screen', lane: 'web', feature: 'F1', priority: 0, demo: true, depends: ['T1'], acceptance: ['see home'] },
    { id: 'T3', title: 'Items API', lane: 'api', feature: 'F1', priority: 0, demo: true, depends: ['T1'], acceptance: ['GET /items'] },
    { id: 'T4', title: 'Smart suggestions', lane: 'ai', feature: 'F2', priority: 1, depends: ['T2', 'T3'], acceptance: ['suggests'] },
    { id: 'T5', title: 'Settings screen', lane: 'web', feature: 'F3', priority: 2, acceptance: ['see settings'] },
    { id: 'T6', title: 'About page', lane: 'web', feature: 'F4', priority: 3, acceptance: ['see about'] },
  ],
};

function git(args: string[], cwd?: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function fileOnBranch(repository: string, branch: string, file: string): string | null {
  try {
    return git(['--git-dir', repository, 'show', `${branch}:${file}`], path.dirname(repository));
  } catch {
    return null;
  }
}

function issueOfBranch(branch: string): string {
  return /\/(\d+)_/.exec(branch)?.[1] ?? '';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const AGENT_NAMES: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', opencode: 'OpenCode', copilot: 'GitHub Copilot CLI', aider: 'Aider', mine: 'mine' };

function fail(message: string): never {
  throw new Error(message);
}

function dropLabel(database: FakeDatabase, label: string): void {
  const control = database.issues[0];
  if (control) control.labels = control.labels.filter((entry) => entry !== label);
}

const KIT_ENTRIES = ['kuba', '.claude', '.gemini', '.qwen', '.gitignore', '.gitattributes', '.worktreeinclude', 'AGENTS.md', 'CLAUDE.md'];
const LOCAL_STATE = new Set(['.kuba', 'worktrees', 'node_modules', 'settings.local.json']);

const CUSTOM_AGENT: CustomAgent = { command: 'mine', args: ['run', '{prompt}'], newSession: ['--new', '{session}'], resume: ['--session', '{session}'], output: 'plain' };

function seedRepository(folder: string, agent: string): { origin: string; main: string } {
  const origin = path.join(folder, 'origin.git');
  const main = path.join(folder, 'main');
  git(['init', '-q', '--bare', '-b', 'main', origin]);
  git(['clone', '-q', origin, main]);
  for (const name of KIT_ENTRIES) {
    const from = path.join(KIT, name);
    if (!fs.existsSync(from)) continue;
    if (fs.statSync(from).isDirectory()) copyTree(from, path.join(main, name), (entry) => !LOCAL_STATE.has(path.basename(entry)));
    else fs.copyFileSync(from, path.join(main, name));
  }
  fs.copyFileSync(path.join(KIT, 'kuba', 'test', 'fixture-lanes.json'), path.join(main, 'kuba', 'lanes.json'));
  const configFile = path.join(main, 'kuba', 'config.json');
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  const builder = { ...config.builder, workers: 4, workerMemoryGB: 0, perLane: 1, idleAuditMinutes: 0, keepAwake: false, maxAttempts: 4 };
  const agents = agent === 'mine' ? { mine: CUSTOM_AGENT } : {};
  fs.writeFileSync(configFile, JSON.stringify({ ...config, setup: '', check: 'node --version', quickCheck: '', format: '', dev: '', builder, agents }, null, 2));
  git(['config', 'user.email', 'sim@example.com'], main);
  git(['config', 'user.name', 'sim'], main);
  git(['add', '-A'], main);
  git(['commit', '-q', '-m', 'kit'], main);
  git(['push', '-q', 'origin', 'main'], main);
  git(['remote', 'set-head', 'origin', 'main'], main);
  git(['config', 'core.hooksPath', 'kuba/githooks'], main);
  return { origin, main };
}

async function holding<T>(file: string, work: () => T): Promise<T> {
  for (let attempt = 0; attempt < 2000; attempt++) {
    try {
      fs.mkdirSync(`${file}.lock`);
      break;
    } catch {
      await sleep(5);
    }
  }
  try {
    return work();
  } finally {
    fs.rmSync(`${file}.lock`, { recursive: true, force: true });
  }
}

function fakeGitHub(file: string, origin: string): { read: () => Promise<FakeDatabase>; edit: (change: (database: FakeDatabase) => void) => Promise<void> } {
  const load = () => JSON.parse(fs.readFileSync(file, 'utf8')) as FakeDatabase;
  const write = (database: FakeDatabase) => {
    fs.writeFileSync(`${file}.next`, JSON.stringify(database, null, 2));
    fs.renameSync(`${file}.next`, file);
  };
  write({
    me: 'miller',
    origin,
    seq: 0,
    issueSeq: 1,
    issues: [{ number: 1, title: 'kuba control', body: '', labels: ['kuba:control', 'phase:build'], assignees: [], state: 'OPEN', updatedAt: TWO_HOURS_AGO() }],
    comments: [],
    events: [],
    prs: [],
    merged: [],
    runs: [],
    reruns: [],
  });
  return {
    read: () => holding(file, load),
    edit: (change) =>
      holding(file, () => {
        const database = load();
        change(database);
        write(database);
      }),
  };
}

function commitMessages(repository: string, branch: string): string {
  try {
    return git(['--git-dir', repository, 'log', '--format=%B', `main..${branch}`], path.dirname(repository));
  } catch {
    return '';
  }
}

export async function simulate({ agent = 'claude', reviewAgent = '' }: { agent?: string; reviewAgent?: string } = {}): Promise<boolean> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kuba-sim-'));
  console.log(`  agent: ${agent}${reviewAgent ? `, reviews by ${reviewAgent}` : ''}`);
  const results: boolean[] = [];
  const check = (label: string, passed: unknown) => {
    results.push(Boolean(passed));
    console.log(`  ${passed ? 'ok  ' : 'FAIL'}  ${label}`);
  };
  const flag = (name: string, value = '1') => fs.writeFileSync(path.join(folder, `${name}.flag`), value);
  const clearFlag = (name: string) => fs.rmSync(path.join(folder, `${name}.flag`), { force: true });
  const calls = (): AgentCall[] => fs.readFileSync(path.join(folder, 'agent-calls.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as AgentCall);
  try {
    const { origin, main } = seedRepository(folder, agent);
    const github = fakeGitHub(path.join(folder, 'db.json'), origin);
    Object.assign(process.env, {
      KUBA_FAKE_DB: path.join(folder, 'db.json'),
      KUBA_GH: path.join(KIT, 'kuba', 'test', 'fake-gh.ts'),
      KUBA_FAKE_AGENT: path.join(KIT, 'kuba', 'test', 'fake-agent.ts'),
      GIT_AUTHOR_NAME: 'sim',
      GIT_COMMITTER_NAME: 'sim',
      GIT_AUTHOR_EMAIL: 'sim@example.com',
      GIT_COMMITTER_EMAIL: 'sim@example.com',
    });

    fs.mkdirSync(path.join(main, '.kuba'), { recursive: true });
    fs.writeFileSync(path.join(main, '.kuba', 'plan.json'), JSON.stringify(PLAN));
    execFileSync(process.execPath, [path.join(main, 'kuba', 'kuba.ts'), 'plan', 'apply', '.kuba/plan.json'], { cwd: main, stdio: 'ignore' });
    let database = await github.read();
    check('plan apply created 6 issues in dependency order', database.issues.length === 7 && database.issues[1]?.title.startsWith('Skeleton'));
    const issueTitled = (title: string) => database.issues.find((issue) => issue.title === title) ?? fail(`no issue titled ${title}`);
    const suggestions = issueTitled('Smart suggestions');
    check('dependencies became issue numbers', /depends: 3, 4/.test(suggestions.body));
    const settings = issueTitled('Settings screen');
    const about = issueTitled('About page');

    await github.edit((data) => {
      const silent = data.issues.find((issue) => issue.number === settings.number) ?? fail('the settings issue is gone');
      Object.assign(silent, { labels: silent.labels.filter((label) => label !== 'status:todo').concat('status:doing'), assignees: ['teammate'], updatedAt: TWO_HOURS_AGO() });
      data.issueSeq += 1;
      data.issues.push({ number: data.issueSeq, title: 'Search box', body: '<!-- kuba\nlane: ai\npriority: 2\nkind: build\n-->', labels: ['lane:ai', 'builder', 'status:doing'], assignees: ['oldbot'], state: 'OPEN', updatedAt: TWO_HOURS_AGO() });
      data.race = { issue: about.number, login: 'cole' };
    });
    const orphan = (await github.read()).issueSeq;
    flag('comment', '3');
    flag('cibroken', '4');
    flag('ciflaky', '5');

    const { Builder } = await import('../builder/builder.ts');
    let builder = new Builder(main, { agent, reviewAgent });
    const cycle = async (count = 1) => {
      let outcome: ReturnType<typeof builder.cycle> | undefined;
      for (let index = 0; index < count; index++) {
        outcome = builder.cycle();
        await sleep(400);
      }
      return outcome;
    };

    flag('slow', '4000');
    await cycle();
    const started = Object.values(builder.state.tasks);
    const called = () => new Set(calls().map((call) => call.issue));
    for (let waited = 0; waited < 50 && started.some((task) => !called().has(String(task.issue))); waited++) await sleep(100);
    await sleep(300);
    const startedIssue = (number: number) => started.find((task) => task.issue === number);
    check('builder started the skeleton and took over a silent teammate and a dead builder', startedIssue(2) && startedIssue(settings.number)?.takeover && startedIssue(orphan)?.takeover);
    database = await github.read();
    const announced = (number: number, text: string) => database.comments.some((comment) => comment.issue === number && comment.body.includes(text));
    check('each takeover was announced with its reason', announced(settings.number, 'no heartbeat for') && announced(orphan, 'the builder that had it went quiet'));
    check('one task per lane at a time (perLane 1), even with a worker free', started.length === 3 && new Set(started.map((task) => task.lane)).size === 3 && !startedIssue(about.number));
    await github.edit((data) => data.issues[0]?.labels.push('builder:stop'));
    await cycle();
    const kept = Object.values(builder.state.tasks);
    check('the stop label stopped every worker and kept their tasks', kept.length === 3 && kept.every((task) => !task.pid));
    const interrupted = kept.map((task) => ({ issue: String(task.issue), session: task.sessionId }));
    clearFlag('slow');
    await github.edit((data) => dropLabel(data, 'builder:stop'));

    builder = new Builder(main, { agent, reviewAgent });
    await cycle(6);
    const sameSession = (call: AgentCall, session: string | null | undefined) => call.resumed === session || (agent === 'aider' && call.resumed === 'history');
    const resumedOwnSession = ({ issue, session }: { issue: string; session: string | null | undefined }) => session && calls().some((call) => call.kind === 'build' && call.issue === issue && sameSession(call, session));
    const namesSessionAtTheEnd = agent === 'droid';
    check('after a restart every interrupted task resumed its own agent session', namesSessionAtTheEnd || interrupted.every(resumedOwnSession));
    check('the first review found a problem and the resumed session fixed it', calls().filter((call) => call.kind === 'review').length >= 2 && calls().some((call) => call.kind === 'build' && call.resume));

    let stoppedOnLimit = false;
    for (let index = 0; index < 40 && !stoppedOnLimit; index++) {
      if (Object.values(builder.state.tasks).some((task) => !task.pid)) flag('ratelimit');
      stoppedOnLimit = (await cycle()) === 'stopped';
    }
    database = await github.read();
    check('a usage limit stopped the builder with builder:stop', stoppedOnLimit && database.issues[0]?.labels.includes('builder:stop'));
    check('the usage limit note mentions the owner', database.comments.some((comment) => comment.issue === 1 && comment.body.includes('@miller') && comment.body.includes('usage limit')));
    clearFlag('ratelimit');
    await github.edit((data) => dropLabel(data, 'builder:stop'));

    let complete = false;
    let stoppedAfterRetry = false;
    for (let index = 0; index < 400 && !complete; index++) {
      for (const task of Object.values(builder.state.tasks)) if (task.retryAt) task.retryAt = Date.now() - 1;
      if (index === 2) flag('retry');
      await github.edit((data) => {
        const raced = data.issues.find((issue) => issue.number === about.number);
        if (data.race?.done && raced?.state === 'OPEN') raced.state = 'CLOSED';
      });
      const outcome = await cycle();
      if (outcome === 'stopped') stoppedAfterRetry = true;
      if (outcome === 'complete') {
        builder.markComplete();
        complete = true;
      }
    }
    database = await github.read();
    const raced = database.issues.find((issue) => issue.number === about.number);
    check('a transient rate limit retry did not stop the builder', calls().some((call) => call.retried) && !stoppedAfterRetry);
    check('a lost claim race left the issue to whoever claimed it first', database.race?.done && raced?.assignees.join() === 'cole' && !raced.labels.includes('builder') && calls().every((call) => call.issue !== String(about.number)));
    const homeBranch = database.merged.find((branch) => branch.includes('/3_'));
    const shipped = homeBranch ? fileOnBranch(origin, homeBranch, 'apps/web/issue_3.ts') : null;
    check('a comment in new code failed the ship check and was fixed before merging', calls().some((call) => call.kind === 'lintfix' && call.issue === '3') && shipped !== null && !shipped.includes('//'));
    const work = database.issues.filter((issue) => !issue.labels.includes('kuba:control'));
    const reruns = database.reruns.map((branch) => issueOfBranch(branch));
    const fixedFor = (number: string) => calls().some((call) => call.kind === 'cifix' && call.issue === number);
    const mergedIssue = (number: string) => database.merged.some((branch) => issueOfBranch(branch) === number);
    check('a failed CI run got a fix commit, passed on the new push and merged', fixedFor('4') && mergedIssue('4') && !reruns.includes('4'));
    check('a flaky CI failure with nothing to fix was rerun, then merged', fixedFor('5') && reruns.includes('5') && mergedIssue('5'));
    check('the builder reached completion', complete);
    check('every task, the orphan and the audit gap ended merged or closed', work.length === 8 && work.every((issue) => issue.state === 'CLOSED'));
    check('the audit filed a polish gap issue', work.some((issue) => issue.labels.includes('gap')));
    const mergedAt = (number: number) => database.merged.findIndex((branch) => branch.includes(`/${number}_`));
    check('a dependent task started only after its dependencies merged', mergedAt(suggestions.number) > mergedAt(3) && mergedAt(suggestions.number) > mergedAt(4));
    check('the control issue is marked phase:done', database.issues[0]?.labels.includes('phase:done'));
    const worktrees = path.join(main, '.claude', 'worktrees');
    check('no worktrees were left behind', !fs.existsSync(worktrees) || fs.readdirSync(worktrees).length === 0);
    const shippedText = [...database.merged.map((branch) => commitMessages(origin, branch)), ...database.prs.map((pull) => pull.body)].join('\n');
    const credited = shippedText.split('\n').filter((line) => /co-authored-by|generated with|noreply@anthropic/i.test(line));
    if (credited.length) console.log(credited.slice(0, 5).join('\n'));
    check('no AI credit line reached a commit or a pull request', database.merged.length > 0 && credited.length === 0);
    check("a reviewer's stray file never shipped", database.merged.every((branch) => fileOnBranch(origin, branch, 'review-scratch.txt') === null));
    const attempts = fs.readFileSync(path.join(folder, 'review-attempts.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { committed: boolean; pushed: boolean });
    check('a reviewer could neither commit nor push', attempts.length > 0 && attempts.every((attempt) => !attempt.committed && !attempt.pushed));
    const workFiles = (branch: string) => git(['--git-dir', origin, 'ls-tree', '-r', '--name-only', branch], path.dirname(origin)).split('\n').filter((file) => /issue_\d+\.txt$/.test(file));
    const shippedLate = database.merged.filter((branch) => !branch.includes('integrator/1_')).every((branch) => workFiles(branch).some((file) => fileOnBranch(origin, branch, file)?.includes('late edit')));
    check('work a worker left uncommitted before its review still shipped', shippedLate);
    const expected = AGENT_NAMES[reviewAgent || agent];
    check('the status board names the agents doing the work', database.comments.some((comment) => comment.issue === 1 && comment.body.includes('Agent: ') && (!expected || comment.body.includes(expected))));
    check('every run went to the chosen agents, reviews and audits to the reviewer', calls().every((call) => call.agent === (['review', 'audit'].includes(call.kind) ? reviewAgent || agent : agent)));
  } catch (error) {
    check(`the simulation ran without crashing (${errorMessage(error)})`, false);
  } finally {
    removeQuietly(folder);
  }
  const failed = results.filter((passed) => !passed).length;
  console.log(failed ? `\n${failed} simulation check(s) failed.` : `\nAll ${results.length} simulation checks passed.`);
  return failed === 0;
}
