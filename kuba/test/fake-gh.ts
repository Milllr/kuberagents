import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { FakeDatabase, FakeIssue, FakePull } from './fake-db.ts';

const DATABASE = process.env.KUBA_FAKE_DB ?? '';
const LOCK = `${DATABASE}.lock`;
const STALE_LOCK_MS = 15_000;
const args = process.argv.slice(2);

function holdDatabase(): void {
  for (;;) {
    try {
      fs.mkdirSync(LOCK);
      process.on('exit', () => fs.rmSync(LOCK, { recursive: true, force: true }));
      return;
    } catch {
      try {
        if (Date.now() - fs.statSync(LOCK).mtimeMs > STALE_LOCK_MS) fs.rmSync(LOCK, { recursive: true, force: true });
      } catch {
        continue;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

holdDatabase();
const database = JSON.parse(fs.readFileSync(DATABASE, 'utf8')) as FakeDatabase;
const now = () => new Date().toISOString();
const stdin = () => fs.readFileSync(0, 'utf8');
const option = (name: string) => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const every = (name: string) => args.flatMap((arg, index) => (arg === name ? [args[index + 1] ?? ''] : []));
const print = (value: unknown): void => {
  process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value));
};
const fields = (record: object, names: string | undefined) => Object.fromEntries((names ?? '').split(',').filter(Boolean).map((name) => [name, (record as Record<string, unknown>)[name]]));
const shown = (issue: FakeIssue) => ({ ...issue, labels: issue.labels.map((name) => ({ name })), assignees: issue.assignees.map((login) => ({ login })) });
const save = () => {
  fs.writeFileSync(`${DATABASE}.next`, JSON.stringify(database, null, 2));
  fs.renameSync(`${DATABASE}.next`, DATABASE);
};
const findIssue = (number: string | number | undefined) => database.issues.find((issue) => issue.number === Number(number));
const bodyFrom = () => (option('--body-file') === '-' ? stdin() : (option('--body') ?? ''));
const login = (who: string) => (who === '@me' ? database.me : who);
const flagText = (name: string) => {
  try {
    return fs.readFileSync(path.join(path.dirname(DATABASE), `${name}.flag`), 'utf8').trim();
  } catch {
    return '';
  }
};
const issueOfBranch = (branch: string | undefined) => /\/(\d+)_/.exec(branch ?? '')?.[1] ?? '';
const green = (pull: FakePull) => (pull.statusCheckRollup ?? []).every((check) => check.conclusion === 'SUCCESS');

function branchHead(branch: string | undefined): string {
  try {
    return execFileSync('git', ['--git-dir', database.origin, 'rev-parse', `refs/heads/${branch}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

function mergePull(pull: FakePull): void {
  Object.assign(pull, { state: 'MERGED', mergedAt: now() });
  for (const closes of pull.body.matchAll(/closes #(\d+)/gi)) {
    const issue = findIssue(closes[1]);
    if (issue) issue.state = 'CLOSED';
  }
  database.merged.push(pull.headRefName);
}

function startChecks(pull: FakePull): void {
  pull.statusCheckRollup = [{ state: 'PENDING' }];
  pull.checksRunning = true;
}

function finishChecks(pull: FakePull): void {
  const failing = [flagText('cibroken'), flagText('ciflaky')].includes(issueOfBranch(pull.headRefName)) && !pull.checkedBefore;
  Object.assign(pull, { checksRunning: false, checkedBefore: true, statusCheckRollup: [{ conclusion: failing ? 'FAILURE' : 'SUCCESS' }] });
  if (failing) database.runs.push({ databaseId: ++database.seq, branch: pull.headRefName, headSha: pull.headRefOid, conclusion: 'failure' });
  if (pull.autoMergeRequest && green(pull)) mergePull(pull);
}

function refresh(pull: FakePull): void {
  if (pull.state !== 'OPEN') return;
  if (pull.checksRunning) return finishChecks(pull);
  const sha = branchHead(pull.headRefName);
  if (!sha || sha === pull.headRefOid) return;
  pull.headRefOid = sha;
  startChecks(pull);
}

function page<T>(items: T[], target: string): T[] {
  const query = new URLSearchParams(target.split('?')[1] ?? '');
  const size = Number(query.get('per_page') ?? 30);
  const number = Number(query.get('page') ?? 1);
  return items.slice((number - 1) * size, number * size);
}

function recordAssignment(issue: FakeIssue, kind: string, who: string, at = now()): void {
  database.events.push({ id: ++database.seq, issue: issue.number, event: kind, assignee: { login: who }, created_at: at });
}

function api(): void {
  const target = args.find((arg) => arg.startsWith('repos/') || arg === 'user') ?? '';
  if (target === 'user') return print(database.me);
  const comments = /issues\/(\d+)\/comments/.exec(target);
  if (comments) return print(page(database.comments.filter((comment) => comment.issue === Number(comments[1])), target));
  const events = /issues\/(\d+)\/events/.exec(target);
  if (events) return print(page(database.events.filter((event) => event.issue === Number(events[1])), target));
  const collaborator = /collaborators\/([^/]+)$/.exec(target)?.[1];
  if (collaborator) {
    if (collaborator === 'ghost') {
      process.stderr.write('gh: Not Found (HTTP 404)\n');
      return process.exit(1);
    }
    database.collaborators ??= [];
    const known = database.collaborators.includes(collaborator);
    if (!known) database.collaborators.push(collaborator);
    save();
    return print(known ? '' : { id: ++database.seq, invitee: { login: collaborator } });
  }
  const edited = /issues\/comments\/(\d+)/.exec(target);
  if (edited) {
    const comment = database.comments.find((entry) => entry.id === Number(edited[1]));
    if (comment) Object.assign(comment, { body: stdin(), updated_at: now() });
    save();
    return print('{}');
  }
  return print('[]');
}

function editIssue(issue: FakeIssue): void {
  for (const label of every('--add-label')) if (!issue.labels.includes(label)) issue.labels.push(label);
  for (const label of every('--remove-label')) issue.labels = issue.labels.filter((entry) => entry !== label);
  for (const who of every('--remove-assignee').map(login)) {
    if (!issue.assignees.includes(who)) continue;
    issue.assignees = issue.assignees.filter((entry) => entry !== who);
    recordAssignment(issue, 'unassigned', who);
  }
  for (const who of every('--add-assignee').map(login)) {
    if (database.race?.issue === issue.number && !database.race.done) {
      issue.assignees.push(database.race.login);
      recordAssignment(issue, 'assigned', database.race.login, new Date(Date.now() - 1000).toISOString());
      database.race.done = true;
    }
    if (issue.assignees.includes(who)) continue;
    issue.assignees.push(who);
    recordAssignment(issue, 'assigned', who);
  }
  issue.updatedAt = now();
}

function issueCommand(action: string | undefined): void {
  if (action === 'list') {
    const state = (option('--state') ?? 'open').toUpperCase();
    const label = option('--label');
    const listed = database.issues.filter((issue) => issue.state === state && (!label || issue.labels.includes(label)));
    return print(option('--jq') === 'length' ? String(listed.length) : listed.map((issue) => fields(shown(issue), option('--json'))));
  }
  if (action === 'create') {
    const number = ++database.issueSeq;
    database.issues.push({ number, title: option('--title') ?? '', body: bodyFrom(), labels: every('--label'), assignees: [], state: 'OPEN', updatedAt: now() });
    save();
    return print(`https://github.com/team/hack/issues/${number}`);
  }
  const issue = findIssue(args[2]);
  if (!issue) return process.exit(1);
  if (action === 'view') return print(option('--json') ? fields(shown(issue), option('--json')) : `${issue.title}\n\n${issue.body}`);
  if (action === 'edit') editIssue(issue);
  if (action === 'comment') database.comments.push({ id: ++database.seq, issue: issue.number, body: bodyFrom(), created_at: now(), updated_at: now() });
  if (action === 'close') issue.state = 'CLOSED';
  save();
  return print(action === 'comment' ? `https://github.com/team/hack/issues/${issue.number}#comment` : '');
}

function pullRequestCommand(action: string | undefined): void {
  if (action === 'list') {
    const head = option('--head');
    const state = (option('--state') ?? 'open').toUpperCase();
    for (const pull of database.prs) refresh(pull);
    save();
    const listed = database.prs.filter((pull) => (!head || pull.headRefName === head) && (state === 'ALL' || pull.state === state));
    return print(listed.map((pull) => fields(pull, option('--json'))));
  }
  if (action === 'create') {
    const number = ++database.issueSeq;
    const url = `https://github.com/team/hack/pull/${number}`;
    const pull: FakePull = { number, title: option('--title') ?? '', body: bodyFrom(), headRefName: option('--head') ?? '', headRefOid: branchHead(option('--head')), state: 'OPEN', url, autoMergeRequest: null, mergeable: 'MERGEABLE' };
    database.prs.push(pull);
    startChecks(pull);
    save();
    return print(url);
  }
  const pull = database.prs.find((entry) => entry.number === Number(args[2]));
  if (!pull) return process.exit(1);
  if (action === 'edit') pull.body = bodyFrom();
  if (action === 'merge' && args.includes('--auto') && !green(pull)) pull.autoMergeRequest = { mergeMethod: 'SQUASH' };
  else if (action === 'merge') mergePull(pull);
  save();
  return print('');
}

function runCommand(action: string | undefined): void {
  if (action === 'list') {
    const branch = option('--branch');
    return print(database.runs.filter((entry) => !branch || entry.branch === branch).reverse().map((entry) => fields(entry, option('--json'))));
  }
  const entry = database.runs.find((candidate) => candidate.databaseId === Number(args[2]));
  if (!entry) return process.exit(1);
  if (action === 'view') return print('FAIL apps/api/items.test.ts\n  GET /items: expected 200, got 500\n');
  if (action === 'rerun') {
    entry.conclusion = 'success';
    database.reruns.push(entry.branch);
    const pull = database.prs.find((candidate) => candidate.headRefName === entry.branch && candidate.state === 'OPEN');
    if (pull && flagText('ciflaky') === issueOfBranch(entry.branch)) {
      pull.statusCheckRollup = [{ conclusion: 'SUCCESS' }];
      if (pull.autoMergeRequest) mergePull(pull);
    }
    save();
  }
  return print('');
}

const [group, action] = args;
if (group === 'api') api();
else if (group === 'issue') issueCommand(action);
else if (group === 'pr') pullRequestCommand(action);
else if (group === 'repo') print(args.includes('isTemplate') ? String(database.template ?? false) : 'team/hack');
else if (group === 'label') print('');
else if (group === 'run') runCommand(action);
else process.exit(1);
