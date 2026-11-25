// GitHub data layer for hw. Everything goes through the gh CLI so it uses each person's own login.
import { gh, ghJSON } from './lib.mjs';

export const HEARTBEAT = '<!-- hw:heartbeat -->';
export const STATUSBOARD = '<!-- hw:status -->';

export function me(cwd) {
  return gh(['api', 'user', '--jq', '.login'], cwd).out;
}

export function openIssues(cwd) {
  return ghJSON(['issue', 'list', '--state', 'open', '--limit', '300', '--json', 'number,title,labels,assignees,body,updatedAt,state'], cwd, []);
}

export function closedIssueNumbers(cwd) {
  const list = ghJSON(['issue', 'list', '--state', 'closed', '--limit', '1000', '--json', 'number'], cwd, []);
  return new Set(list.map((i) => i.number));
}

export function recentClosedTitles(cwd) {
  const list = ghJSON(['issue', 'list', '--state', 'closed', '--limit', '80', '--json', 'number,title'], cwd, []);
  return list.map((i) => `#${i.number} ${i.title}`);
}

export function viewIssue(cwd, n) {
  return ghJSON(['issue', 'view', String(n), '--json', 'number,title,labels,assignees,body,updatedAt,state'], cwd, null);
}

export function issueComments(cwd, n) {
  return ghJSON(['api', `repos/{owner}/{repo}/issues/${n}/comments?per_page=100`], cwd, []);
}

export function prsForBranch(cwd, branch) {
  return ghJSON(['pr', 'list', '--head', branch, '--state', 'all', '--json', 'number,state,url,mergedAt,headRefName,statusCheckRollup,autoMergeRequest,mergeable'], cwd, []);
}

export function openPRs(cwd) {
  return ghJSON(['pr', 'list', '--state', 'open', '--limit', '100', '--json', 'number,state,url,headRefName,statusCheckRollup,autoMergeRequest,mergeStateStatus'], cwd, []);
}

// Bring a PR's branch up to date with its base (what the "Update branch" button does).
export function updateBranch(cwd, n) {
  return gh(['api', '-X', 'PUT', `repos/{owner}/{repo}/pulls/${n}/update-branch`], cwd, 60000);
}

export function edit(cwd, n, { add = [], remove = [], assign = [], unassign = [] } = {}) {
  const args = ['issue', 'edit', String(n)];
  for (const l of add) args.push('--add-label', l);
  for (const a of assign) args.push('--add-assignee', a);
  for (const a of unassign) args.push('--remove-assignee', a);
  if (args.length > 3) gh(args, cwd);
  // Removing a label the issue does not have fails, so remove one at a time and ignore failures.
  for (const l of remove) gh(['issue', 'edit', String(n), '--remove-label', l], cwd);
}

export function comment(cwd, n, body) {
  return gh(['issue', 'comment', String(n), '--body', body], cwd);
}

export function createIssue(cwd, { title, body, labels = [] }) {
  const args = ['issue', 'create', '--title', title, '--body', body];
  for (const l of labels) args.push('--label', l);
  const r = gh(args, cwd, 30000);
  const m = /\/issues\/(\d+)/.exec(r.out);
  return m ? Number(m[1]) : null;
}

export function closeIssue(cwd, n, reason) {
  return gh(['issue', 'close', String(n), ...(reason ? ['--comment', reason] : [])], cwd);
}

// One comment per issue, edited in place, holding the latest heartbeat.
export function upsertMarkedComment(cwd, n, marker, text) {
  const comments = issueComments(cwd, n);
  const existing = Array.isArray(comments) ? comments.find((c) => (c.body || '').startsWith(marker)) : null;
  const body = `${marker}\n${text}`;
  if (existing) return gh(['api', '-X', 'PATCH', `repos/{owner}/{repo}/issues/comments/${existing.id}`, '-f', `body=${body}`], cwd);
  return gh(['issue', 'comment', String(n), '--body', body], cwd);
}

export function lastHeartbeat(cwd, n) {
  const comments = issueComments(cwd, n);
  if (!Array.isArray(comments)) return 0;
  const hb = comments.find((c) => (c.body || '').startsWith(HEARTBEAT));
  if (!hb) return 0;
  const m = /at (\d{4}-\d\d-\d\dT[\d:.]+Z)/.exec(hb.body);
  return m ? Date.parse(m[1]) : Date.parse(hb.updated_at || hb.created_at || 0) || 0;
}

export function stalledSince(cwd, n) {
  const comments = issueComments(cwd, n);
  if (!Array.isArray(comments)) return 0;
  const marks = comments.filter((c) => (c.body || '').startsWith('<!-- hw:stalled -->'));
  const last = marks[marks.length - 1];
  return last ? Date.parse(last.created_at || 0) || 0 : 0;
}

export function controlIssue(cwd) {
  const list = ghJSON(['issue', 'list', '--label', 'hw:control', '--state', 'open', '--json', 'number,labels,title'], cwd, []);
  if (!list.length) return null;
  const c = list[0];
  return { number: c.number, labels: (c.labels || []).map((l) => (typeof l === 'string' ? l : l.name)) };
}

export function ensureControlIssue(cwd) {
  const found = controlIssue(cwd);
  if (found) return found;
  const body = [
    'This issue controls the hw builder. Do not close it.',
    '',
    '* Pause (finish current tasks, start nothing new): add the label `builder:paused`, or run `hw pause`.',
    '* Stop now (save work and stop every worker): add `builder:stop`, or run `hw pause --now`.',
    '* Resume: remove both labels, or run `hw resume`.',
    '',
    'The phase label (phase:spec, phase:plan, phase:build, phase:done) shows where the project is. The builder posts its status below.',
  ].join('\n');
  const n = createIssue(cwd, { title: 'hw control', body, labels: ['hw:control', 'phase:spec'] });
  if (n) gh(['issue', 'pin', String(n)], cwd);
  return n ? { number: n, labels: ['hw:control', 'phase:spec'] } : null;
}

export function failedRunLog(cwd, branch) {
  const runs = ghJSON(['run', 'list', '--branch', branch, '--limit', '5', '--json', 'databaseId,conclusion,status'], cwd, []);
  const failed = runs.find((r) => r.conclusion === 'failure');
  if (!failed) return '';
  const log = gh(['run', 'view', String(failed.databaseId), '--log-failed'], cwd, 60000);
  return log.out.split('\n').slice(-150).join('\n');
}
