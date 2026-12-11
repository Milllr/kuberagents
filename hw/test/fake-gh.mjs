import fs from 'node:fs';

const DATABASE = process.env.HW_FAKE_DB;
const args = process.argv.slice(2);
const database = JSON.parse(fs.readFileSync(DATABASE, 'utf8'));
const now = () => new Date().toISOString();
const stdin = () => fs.readFileSync(0, 'utf8');
const option = (name) => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const every = (name) => args.flatMap((arg, index) => (arg === name ? [args[index + 1]] : []));
const print = (value) => process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value));
const fields = (record, names) => Object.fromEntries((names ?? '').split(',').filter(Boolean).map((name) => [name, record[name]]));
const shown = (issue) => ({ ...issue, labels: issue.labels.map((name) => ({ name })), assignees: issue.assignees.map((login) => ({ login })) });
const save = () => fs.writeFileSync(DATABASE, JSON.stringify(database, null, 2));
const findIssue = (number) => database.issues.find((issue) => issue.number === Number(number));
const bodyFrom = () => (option('--body-file') === '-' ? stdin() : (option('--body') ?? ''));
const login = (who) => (who === '@me' ? database.me : who);

function page(items, target) {
  const query = new URLSearchParams(target.split('?')[1] ?? '');
  const size = Number(query.get('per_page') ?? 30);
  const number = Number(query.get('page') ?? 1);
  return items.slice((number - 1) * size, number * size);
}

function recordAssignment(issue, kind, who, at = now()) {
  database.events.push({ id: ++database.seq, issue: issue.number, event: kind, assignee: { login: who }, created_at: at });
}

function api() {
  const target = args.find((arg) => arg.startsWith('repos/') || arg === 'user');
  if (target === 'user') return print(database.me);
  const comments = /issues\/(\d+)\/comments/.exec(target);
  if (comments) return print(page(database.comments.filter((comment) => comment.issue === Number(comments[1])), target));
  const events = /issues\/(\d+)\/events/.exec(target);
  if (events) return print(page(database.events.filter((event) => event.issue === Number(events[1])), target));
  const edited = /issues\/comments\/(\d+)/.exec(target);
  if (edited) {
    const comment = database.comments.find((entry) => entry.id === Number(edited[1]));
    if (comment) Object.assign(comment, { body: stdin(), updated_at: now() });
    save();
    return print('{}');
  }
  return print('[]');
}

function editIssue(issue) {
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

function issueCommand(action) {
  if (action === 'list') {
    const state = (option('--state') ?? 'open').toUpperCase();
    const label = option('--label');
    const listed = database.issues.filter((issue) => issue.state === state && (!label || issue.labels.includes(label)));
    return print(option('--jq') === 'length' ? String(listed.length) : listed.map((issue) => fields(shown(issue), option('--json'))));
  }
  if (action === 'create') {
    const number = ++database.issueSeq;
    database.issues.push({ number, title: option('--title'), body: bodyFrom(), labels: every('--label'), assignees: [], state: 'OPEN', updatedAt: now() });
    save();
    return print(`https://github.com/team/hack/issues/${number}`);
  }
  const issue = findIssue(args[2]);
  if (!issue) process.exit(1);
  if (action === 'view') return print(option('--json') ? fields(shown(issue), option('--json')) : `${issue.title}\n\n${issue.body}`);
  if (action === 'edit') editIssue(issue);
  if (action === 'comment') database.comments.push({ id: ++database.seq, issue: issue.number, body: bodyFrom(), created_at: now(), updated_at: now() });
  if (action === 'close') issue.state = 'CLOSED';
  save();
  return print(action === 'comment' ? `https://github.com/team/hack/issues/${issue.number}#comment` : '');
}

function pullRequestCommand(action) {
  if (action === 'list') {
    const head = option('--head');
    const state = (option('--state') ?? 'open').toUpperCase();
    const listed = database.prs.filter((pull) => (!head || pull.headRefName === head) && (state === 'ALL' || pull.state === state));
    return print(listed.map((pull) => fields(pull, option('--json'))));
  }
  if (action === 'create') {
    const number = ++database.issueSeq;
    const url = `https://github.com/team/hack/pull/${number}`;
    database.prs.push({ number, title: option('--title'), body: bodyFrom(), headRefName: option('--head'), state: 'OPEN', url, statusCheckRollup: [{ conclusion: 'SUCCESS' }], autoMergeRequest: null, mergeable: 'MERGEABLE' });
    save();
    return print(url);
  }
  const pull = database.prs.find((entry) => entry.number === Number(args[2]));
  if (!pull) process.exit(1);
  if (action === 'edit') pull.body = bodyFrom();
  if (action === 'merge') {
    Object.assign(pull, { state: 'MERGED', mergedAt: now() });
    for (const closes of pull.body.matchAll(/closes #(\d+)/gi)) {
      const issue = findIssue(closes[1]);
      if (issue) issue.state = 'CLOSED';
    }
    database.merged.push(pull.headRefName);
  }
  save();
  return print('');
}

const [group, action] = args;
if (group === 'api') api();
else if (group === 'issue') issueCommand(action);
else if (group === 'pr') pullRequestCommand(action);
else if (group === 'repo') print('team/hack');
else if (group === 'label') print('');
else if (group === 'run') print(action === 'list' ? '[]' : '');
else process.exit(1);
