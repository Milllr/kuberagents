// A stand in for the gh CLI used by `hw simulate`. It keeps issues, comments and PRs in a JSON file
// (HW_FAKE_DB) and supports only the gh commands hw uses.
import fs from 'node:fs';

const DB = process.env.HW_FAKE_DB;
const args = process.argv.slice(2);
const load = () => JSON.parse(fs.readFileSync(DB, 'utf8'));
const save = (d) => fs.writeFileSync(DB, JSON.stringify(d, null, 2));
const now = () => new Date().toISOString();
const opt = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const all = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
const out = (v) => process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v));
const pick = (o, fields) => Object.fromEntries((fields || '').split(',').filter(Boolean).map((f) => [f, o[f]]));
const view = (i) => ({ ...i, labels: i.labels.map((name) => ({ name })), assignees: i.assignees.map((login) => ({ login })) });

const d = load();
const [a0, a1] = args;

if (a0 === 'api') {
  const target = args.find((x) => x.startsWith('repos/') || x === 'user');
  if (target === 'user') out(d.me);
  else if (/issues\/\d+\/comments/.test(target)) {
    const n = Number(/issues\/(\d+)\//.exec(target)[1]);
    out(d.comments.filter((c) => c.issue === n));
  } else if (/issues\/comments\/\d+/.test(target)) {
    const id = Number(/comments\/(\d+)/.exec(target)[1]);
    const body = (args.find((x) => x.startsWith('body=')) || 'body=').slice(5);
    const c = d.comments.find((x) => x.id === id);
    if (c) {
      c.body = body;
      c.updated_at = now();
    }
    save(d);
    out('{}');
  } else out('[]');
} else if (a0 === 'repo') {
  out('team/hack');
} else if (a0 === 'label') {
  out('');
} else if (a0 === 'run') {
  out(a1 === 'list' ? '[]' : '');
} else if (a0 === 'issue') {
  if (a1 === 'list') {
    const state = (opt('--state') || 'open').toUpperCase();
    let list = d.issues.filter((i) => i.state === state);
    const label = opt('--label');
    if (label) list = list.filter((i) => i.labels.includes(label));
    if (opt('--jq') === 'length') out(String(list.length));
    else out(list.map((i) => pick(view(i), opt('--json'))));
  } else if (a1 === 'view') {
    const i = d.issues.find((x) => x.number === Number(args[2]));
    if (!i) process.exit(1);
    out(opt('--json') ? pick(view(i), opt('--json')) : `${i.title}\n\n${i.body}`);
  } else if (a1 === 'edit') {
    const i = d.issues.find((x) => x.number === Number(args[2]));
    if (!i) process.exit(1);
    for (const l of all('--add-label')) if (!i.labels.includes(l)) i.labels.push(l);
    for (const l of all('--remove-label')) i.labels = i.labels.filter((x) => x !== l);
    for (const a of all('--add-assignee')) {
      const who = a === '@me' ? d.me : a;
      if (!i.assignees.includes(who)) i.assignees.push(who);
    }
    for (const a of all('--remove-assignee')) i.assignees = i.assignees.filter((x) => x !== (a === '@me' ? d.me : a));
    i.updatedAt = now();
    save(d);
  } else if (a1 === 'comment') {
    const n = Number(args[2]);
    d.comments.push({ id: ++d.seq, issue: n, body: opt('--body') || '', created_at: now(), updated_at: now() });
    save(d);
    out(`https://github.com/team/hack/issues/${n}#comment`);
  } else if (a1 === 'create') {
    const n = ++d.issueSeq;
    d.issues.push({ number: n, title: opt('--title'), body: opt('--body') || '', labels: all('--label'), assignees: [], state: 'OPEN', updatedAt: now() });
    save(d);
    out(`https://github.com/team/hack/issues/${n}`);
  } else if (a1 === 'close') {
    const i = d.issues.find((x) => x.number === Number(args[2]));
    if (i) i.state = 'CLOSED';
    save(d);
  } else if (a1 === 'pin') {
    out('');
  }
} else if (a0 === 'pr') {
  if (a1 === 'list') {
    let list = d.prs;
    const head = opt('--head');
    if (head) list = list.filter((p) => p.headRefName === head);
    const state = (opt('--state') || 'open').toUpperCase();
    if (state !== 'ALL') list = list.filter((p) => p.state === state);
    out(list.map((p) => pick(p, opt('--json'))));
  } else if (a1 === 'create') {
    const number = ++d.issueSeq;
    const body = fs.readFileSync(opt('--body-file'), 'utf8');
    d.prs.push({ number, title: opt('--title'), body, headRefName: opt('--head'), state: 'OPEN', url: `https://github.com/team/hack/pull/${number}`, statusCheckRollup: [{ conclusion: 'SUCCESS' }], autoMergeRequest: null, mergeable: 'MERGEABLE' });
    save(d);
    out(`https://github.com/team/hack/pull/${number}`);
  } else if (a1 === 'merge') {
    // The merge queue, instantly: merge and close the issue the PR closes.
    const p = d.prs.find((x) => x.number === Number(args[2]));
    if (!p) process.exit(1);
    p.state = 'MERGED';
    p.mergedAt = now();
    for (const m of p.body.matchAll(/closes #(\d+)/gi)) {
      const i = d.issues.find((x) => x.number === Number(m[1]));
      if (i) i.state = 'CLOSED';
    }
    d.merged.push(p.headRefName);
    save(d);
  }
} else {
  process.exit(1);
}
