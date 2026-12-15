import { run, type Env, type RunResult } from './proc.ts';
import { CONTROL, CONTROL_ISSUE_BODY, MARKERS, labelNames } from './tasks.ts';

export type Label = { name: string };

export type Login = { login: string };

export type Issue = { number: number; title: string; labels: Label[]; assignees: Login[]; body: string; updatedAt: string; state: string };

export type IssueSummary = Pick<Issue, 'number' | 'title' | 'body' | 'state'>;

export type IssueComment = { id: number; body?: string; created_at: string; updated_at?: string; user?: Login | null };

export type CheckState = { conclusion?: string | null; state?: string | null };

export type PullRequest = {
  number: number;
  state: string;
  url: string;
  mergedAt: string | null;
  headRefName: string;
  headRefOid: string;
  isCrossRepository: boolean;
  statusCheckRollup: CheckState[] | null;
  autoMergeRequest: object | null;
  mergeable: string;
};

export type OpenPullRequest = Pick<PullRequest, 'number' | 'headRefName' | 'isCrossRepository' | 'autoMergeRequest'> & { mergeStateStatus: string };

export type ControlIssue = { number: number; labels: string[] };

export type Activity = { heartbeat: number; stalledAt: number };

type IssueEvent = { id: number; event: string; created_at: string; assignee?: Login | null };

type WorkflowRun = { databaseId: number; conclusion: string; headSha: string };

type CallOptions = { timeout?: number; input?: string };

type IssueEdit = { add?: string[]; remove?: string[]; assign?: string[]; unassign?: string[] };

const ISSUE_FIELDS = 'number,title,labels,assignees,body,updatedAt,state';
const PR_FIELDS = 'number,state,url,mergedAt,headRefName,headRefOid,isCrossRepository,statusCheckRollup,autoMergeRequest,mergeable';
const NOT_FOUND = /could not resolve to an issue|not found|HTTP 404|HTTP 410/i;

function ownPulls<T extends { isCrossRepository: boolean }>(pulls: T[]): T[];
function ownPulls<T extends { isCrossRepository: boolean }>(pulls: T[] | null): T[] | null;
function ownPulls<T extends { isCrossRepository: boolean }>(pulls: T[] | null): T[] | null {
  return pulls ? pulls.filter((pull) => !pull.isCrossRepository) : pulls;
}
const PAGE_SIZE = 100;
const MAX_PAGES = 50;

export class GitHub {
  readonly cwd: string | undefined;
  readonly env: Env;
  #login: string | null = null;

  constructor({ cwd, repo }: { cwd?: string; repo?: string } = {}) {
    this.cwd = cwd;
    this.env = repo ? { ...process.env, GH_REPO: repo } : process.env;
  }

  call(args: readonly string[], { timeout = 30_000, input }: CallOptions = {}): RunResult {
    const stub = process.env.KUBA_GH;
    const [command, argv] = stub ? [process.execPath, [stub, ...args]] : ['gh', args];
    return run(command, argv, { cwd: this.cwd, env: this.env, timeout, input });
  }

  json<T>(args: readonly string[], fallback: T, options?: CallOptions): T {
    const result = this.call(args, options);
    if (!result.ok) return fallback;
    try {
      return (JSON.parse(result.out || 'null') as T | null) ?? fallback;
    } catch {
      return fallback;
    }
  }

  pages<T>(endpoint: string): T[] | null {
    const items: T[] = [];
    const separator = endpoint.includes('?') ? '&' : '?';
    for (let page = 1; page <= MAX_PAGES; page++) {
      const batch = this.json<T[] | null>(['api', `${endpoint}${separator}per_page=${PAGE_SIZE}&page=${page}`], null);
      if (!Array.isArray(batch)) return null;
      items.push(...batch);
      if (batch.length < PAGE_SIZE) break;
    }
    return items;
  }

  login(): string {
    if (!this.#login) {
      const answer = this.call(['api', 'user', '--jq', '.login']);
      if (answer.ok && answer.out) this.#login = answer.out;
    }
    return this.#login ?? '';
  }

  isTemplate(): boolean {
    return this.call(['repo', 'view', '--json', 'isTemplate', '--jq', '.isTemplate']).out.trim() === 'true';
  }

  repoName(): RunResult {
    return this.call(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']);
  }

  openIssues(): Issue[] | null {
    return this.json<Issue[] | null>(['issue', 'list', '--state', 'open', '--limit', '1000', '--json', ISSUE_FIELDS], null, { timeout: 60_000 });
  }

  allIssues(): IssueSummary[] | null {
    return this.json<IssueSummary[] | null>(['issue', 'list', '--state', 'all', '--limit', '1000', '--json', 'number,title,body,state'], null, { timeout: 60_000 });
  }

  recentClosedTitles(limit = 80): string[] {
    const closed = this.json<Pick<Issue, 'number' | 'title'>[]>(['issue', 'list', '--state', 'closed', '--limit', String(limit), '--json', 'number,title'], []);
    return closed.map((issue) => `#${issue.number} ${issue.title}`);
  }

  issue(number: number): Issue | null {
    return this.json<Issue | null>(['issue', 'view', String(number), '--json', ISSUE_FIELDS], null);
  }

  issueLookup(number: number): { found: boolean; issue: Issue | null } {
    const answer = this.call(['issue', 'view', String(number), '--json', ISSUE_FIELDS]);
    if (!answer.ok) return { found: !NOT_FOUND.test(answer.err), issue: null };
    try {
      return { found: true, issue: JSON.parse(answer.out) as Issue };
    } catch {
      return { found: true, issue: null };
    }
  }

  comments(number: number): IssueComment[] | null {
    return this.pages<IssueComment>(`repos/{owner}/{repo}/issues/${number}/comments`);
  }

  editIssue(number: number, { add = [], remove = [], assign = [], unassign = [] }: IssueEdit = {}): { ok: boolean; err: string } {
    const args = ['issue', 'edit', String(number)];
    for (const label of add) args.push('--add-label', label);
    for (const login of assign) args.push('--add-assignee', login);
    for (const login of unassign) args.push('--remove-assignee', login);
    const failures: string[] = [];
    if (args.length > 3) {
      const edited = this.call(args);
      if (!edited.ok) failures.push(edited.err || 'gh issue edit failed');
    }
    for (const label of remove) {
      const removed = this.call(['issue', 'edit', String(number), '--remove-label', label]);
      if (!removed.ok && !/not found|does not have/i.test(removed.err)) failures.push(removed.err || `could not remove ${label}`);
    }
    return { ok: failures.length === 0, err: failures.join('; ') };
  }

  comment(number: number, body: string): RunResult {
    return this.call(['issue', 'comment', String(number), '--body-file', '-'], { input: body });
  }

  createIssue({ title, body, labels = [] }: { title: string; body: string; labels?: string[] }): number | null {
    const args = ['issue', 'create', '--title', title, '--body-file', '-'];
    for (const label of labels) args.push('--label', label);
    const result = this.call(args, { input: body, timeout: 60_000 });
    const created = /\/issues\/(\d+)/.exec(result.out);
    return created ? Number(created[1]) : null;
  }

  closeIssue(number: number, reason?: string): RunResult {
    return this.call(['issue', 'close', String(number), ...(reason ? ['--comment', reason] : [])]);
  }

  upsertMarkedComment(number: number, marker: string, text: string): { ok: boolean } {
    const comments = this.comments(number);
    if (!comments) return { ok: false };
    const body = `${marker}\n${text}`;
    const existing = comments.find((comment) => comment.body?.startsWith(marker));
    if (!existing) return this.comment(number, body);
    return this.call(['api', '-X', 'PATCH', `repos/{owner}/{repo}/issues/comments/${existing.id}`, '-F', 'body=@-'], { input: body });
  }

  activity(number: number): Activity | null {
    const comments = this.comments(number);
    if (!comments) return null;
    const heartbeat = comments.find((comment) => comment.body?.startsWith(MARKERS.heartbeat));
    const stalls = comments.filter((comment) => comment.body?.startsWith(MARKERS.stalled));
    const stamped = heartbeat?.body ? /at (\d{4}-\d\d-\d\dT[\d:.]+Z)/.exec(heartbeat.body)?.[1] : null;
    return {
      heartbeat: heartbeat ? Date.parse(stamped ?? heartbeat.updated_at ?? heartbeat.created_at) || 0 : 0,
      stalledAt: Date.parse(stalls.at(-1)?.created_at ?? '') || 0,
    };
  }

  firstClaimant(number: number): string | null {
    const assignees = (this.issue(number)?.assignees ?? []).map((assignee) => assignee.login);
    if (assignees.length < 2) return assignees[0] ?? null;
    const events = this.pages<IssueEvent>(`repos/{owner}/{repo}/issues/${number}/events`);
    if (!events) return null;
    const latestAssignment = new Map<string, { at: number; id: number }>();
    for (const event of events) {
      if (event.event === 'assigned' && event.assignee) latestAssignment.set(event.assignee.login, { at: Date.parse(event.created_at), id: event.id });
    }
    const order = assignees.map((login) => ({ login, ...(latestAssignment.get(login) ?? { at: Infinity, id: Infinity }) }));
    return order.sort((a, b) => a.at - b.at || a.id - b.id)[0]?.login ?? null;
  }

  claim(number: number, { unassign = [] }: { unassign?: string[] } = {}): { won: true } | { won: false; winner: string } {
    const me = this.login();
    if (!me) return { won: false, winner: 'nobody yet (GitHub did not say who you are)' };
    const others = unassign.filter((login) => login !== me);
    const assigned = this.editIssue(number, { assign: ['@me'], unassign: others });
    if (!assigned.ok) return { won: false, winner: `nobody yet (${assigned.err})` };
    const winner = this.firstClaimant(number);
    if (winner === me) return { won: true };
    this.editIssue(number, { unassign: ['@me'] });
    return { won: false, winner: winner ?? 'nobody yet (GitHub did not answer)' };
  }

  controlIssue(): ControlIssue | null {
    const found = this.json<Pick<Issue, 'number' | 'labels'>[] | null>(['issue', 'list', '--label', CONTROL.label, '--state', 'open', '--json', 'number,labels'], null);
    const first = found?.[0];
    return first ? { number: first.number, labels: labelNames(first.labels) } : null;
  }

  ensureControlIssue(): ControlIssue | null {
    const existing = this.controlIssue();
    if (existing) return existing;
    const labels = [CONTROL.label, 'phase:spec'];
    const number = this.createIssue({ title: 'kuba control', body: CONTROL_ISSUE_BODY, labels });
    if (!number) return null;
    this.call(['issue', 'pin', String(number)]);
    return { number, labels };
  }

  statusBoard(controlNumber: number): { host: string; at: number } | null {
    const board = this.comments(controlNumber)?.find((comment) => comment.body?.startsWith(MARKERS.statusBoard));
    const stamp = board?.body ? /Builder on (.+?) at (\d{4}-\d\d-\d\dT[\d:.]+Z)/.exec(board.body) : null;
    return stamp?.[1] && stamp[2] ? { host: stamp[1], at: Date.parse(stamp[2]) } : null;
  }

  pullRequestsFor(branch: string): PullRequest[] | null {
    return ownPulls(this.json<PullRequest[] | null>(['pr', 'list', '--head', branch, '--state', 'all', '--json', PR_FIELDS], null));
  }

  openPullRequestFor(branch: string): Pick<PullRequest, 'number' | 'url' | 'isCrossRepository'> | null {
    return ownPulls(this.json<Pick<PullRequest, 'number' | 'url' | 'isCrossRepository'>[]>(['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number,url,isCrossRepository'], []))[0] ?? null;
  }

  openPullRequests(): OpenPullRequest[] {
    return ownPulls(this.json<OpenPullRequest[]>(['pr', 'list', '--state', 'open', '--limit', '200', '--json', 'number,headRefName,isCrossRepository,autoMergeRequest,mergeStateStatus'], []));
  }

  createPullRequest({ branch, title, body, labels = [] }: { branch: string; title: string; body: string; labels?: string[] }): RunResult {
    const args = ['pr', 'create', '--head', branch, '--title', title, '--body-file', '-'];
    for (const label of labels) args.push('--label', label);
    return this.call(args, { input: body, timeout: 60_000 });
  }

  updatePullRequestBody(number: number, body: string): RunResult {
    return this.call(['pr', 'edit', String(number), '--body-file', '-'], { input: body, timeout: 60_000 });
  }

  queue(number: number): RunResult {
    const squash = this.call(['pr', 'merge', String(number), '--auto', '--squash'], { timeout: 60_000 });
    return squash.ok ? squash : this.call(['pr', 'merge', String(number), '--auto'], { timeout: 60_000 });
  }

  updateBranch(number: number): RunResult {
    return this.call(['api', '-X', 'PUT', `repos/{owner}/{repo}/pulls/${number}/update-branch`], { timeout: 60_000 });
  }

  failedRun(branch: string, headSha?: string): WorkflowRun | null {
    const runs = this.json<WorkflowRun[]>(['run', 'list', '--branch', branch, '--limit', '10', '--json', 'databaseId,conclusion,headSha'], []);
    return runs.find((entry) => entry.conclusion === 'failure' && (!headSha || entry.headSha === headSha)) ?? null;
  }

  rerunFailed(branch: string, headSha?: string): RunResult | { ok: false; err: string } {
    const failed = this.failedRun(branch, headSha);
    if (!failed) return { ok: false, err: 'no failed run found for this commit' };
    return this.call(['run', 'rerun', String(failed.databaseId), '--failed'], { timeout: 60_000 });
  }

  failedRunLog(branch: string, headSha?: string): string {
    const failed = this.failedRun(branch, headSha);
    if (!failed) return '';
    return this.call(['run', 'view', String(failed.databaseId), '--log-failed'], { timeout: 60_000 }).out.split('\n').slice(-150).join('\n');
  }

  ensureLabel(name: string, color: string, description: string): RunResult {
    return this.call(['label', 'create', name, '--color', color, '--description', description, '--force']);
  }

  configureMerges(): RunResult {
    return this.call([
      'api', '-X', 'PATCH', 'repos/{owner}/{repo}',
      '-F', 'allow_squash_merge=true', '-F', 'allow_merge_commit=false', '-F', 'allow_rebase_merge=false',
      '-F', 'allow_auto_merge=true', '-F', 'delete_branch_on_merge=true',
      '-f', 'squash_merge_commit_title=PR_TITLE', '-f', 'squash_merge_commit_message=PR_BODY',
    ]);
  }

  addCollaborator(login: string): { ok: true; invitation: number | null } | { ok: false; err: string } {
    const added = this.call(['api', '-X', 'PUT', `repos/{owner}/{repo}/collaborators/${login}`, '-f', 'permission=push']);
    if (!added.ok) return { ok: false, err: /HTTP 404/.test(added.err) ? `GitHub has no user named ${login}` : added.err.split('\n')[0] || 'GitHub refused the invite' };
    try {
      const invitation = JSON.parse(added.out || 'null') as { id?: number } | null;
      return { ok: true, invitation: invitation?.id ?? null };
    } catch {
      return { ok: true, invitation: null };
    }
  }

  hasRuleset(name: string): boolean {
    const result = this.call(['api', 'repos/{owner}/{repo}/rulesets', '--jq', `[.[] | select(.name == "${name}")] | length`]);
    return result.ok && result.out !== '0';
  }

  createRuleset(ruleset: unknown): RunResult {
    return this.call(['api', '-X', 'POST', 'repos/{owner}/{repo}/rulesets', '--input', '-'], { input: JSON.stringify(ruleset) });
  }
}
