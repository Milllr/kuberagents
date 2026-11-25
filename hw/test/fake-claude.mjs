// A stand in for `claude -p` used by `hw simulate`. It reads the prompt on stdin, does a tiny bit of
// "work" in the worktree, and prints stream-json the way Claude Code does.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const prompt = fs.readFileSync(0, 'utf8');
const dir = path.dirname(process.env.HW_FAKE_DB);
const calls = path.join(dir, 'claude-calls.jsonl');
const resumeIdx = args.indexOf('--resume');
const session = resumeIdx >= 0 ? args[resumeIdx + 1] : `sess-${process.env.HW_ISSUE || 'x'}-${Date.now()}`;
const issue = process.env.HW_ISSUE;
const kind = args.includes('--json-schema') ? (prompt.includes('You are the auditor') ? 'audit' : 'review') : 'build';
fs.appendFileSync(calls, JSON.stringify({ kind, issue, resume: resumeIdx >= 0, at: Date.now() }) + '\n');

const emit = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
emit({ type: 'system', subtype: 'init', session_id: session });

if (fs.existsSync(path.join(dir, 'ratelimit.flag'))) {
  emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Claude usage limit reached. Your limit will reset at 3am.', session_id: session });
  process.exit(1);
}

const slow = Number(fs.existsSync(path.join(dir, 'slow.flag')) ? fs.readFileSync(path.join(dir, 'slow.flag'), 'utf8') : 0);
if (slow && kind === 'build') sleep(slow);

const count = (k) => fs.readFileSync(calls, 'utf8').split('\n').filter((l) => l.includes(`"kind":"${k}"`) && l.includes(`"issue":"${issue}"`)).length;

if (kind === 'review') {
  // The first review of each issue finds one problem, so the fix loop gets exercised.
  const first = count('review') === 1;
  emit({ type: 'result', subtype: 'success', is_error: false, result: 'reviewed', session_id: session, structured_output: first ? { ready: false, findings: [{ file: 'x', problem: 'missing a test for the empty state' }] } : { ready: true, findings: [] } });
} else if (kind === 'audit') {
  const audits = fs.readFileSync(calls, 'utf8').split('\n').filter((l) => l.includes('"kind":"audit"')).length;
  const issues = audits === 1 ? [{ title: 'Polish: empty state on the home screen', lane: 'web', priority: 1, kind: 'polish', body: '## Objective\n\nAdd the empty state.\n\n## Acceptance steps\n\n1. See it.' }] : [];
  emit({ type: 'result', subtype: 'success', is_error: false, result: 'audited', session_id: session, structured_output: { complete: issues.length === 0, summary: issues.length ? 'one polish gap' : 'everything is built', issues } });
} else {
  const lane = process.env.HW_LANE;
  const lanes = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'hw', 'lanes.json'), 'utf8'));
  const prefix = ((lanes.lanes[lane] || {}).paths || ['src/**'])[0].replace(/\*.*$/, '').replace(/\/$/, '') || 'src';
  fs.mkdirSync(path.join(process.cwd(), prefix), { recursive: true });
  fs.appendFileSync(path.join(process.cwd(), prefix, `issue_${issue}.txt`), `work ${Date.now()}\n`);
  execFileSync('git', ['add', '-A'], { cwd: process.cwd() });
  execFileSync('git', ['commit', '-q', '-m', `feat(${lane}): work (#${issue})`], { cwd: process.cwd() });
  fs.mkdirSync(path.join(process.cwd(), '.hw'), { recursive: true });
  fs.writeFileSync(path.join(process.cwd(), '.hw', 'pr-body.md'), `Closes #${issue}\n\nDid the work.`);
  emit({ type: 'result', subtype: 'success', is_error: false, result: 'built', session_id: session });
}
