import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const prompt = fs.readFileSync(0, 'utf8');
const folder = path.dirname(process.env.HW_FAKE_DB);
const flag = (name) => path.join(folder, `${name}.flag`);
const flagText = (name) => (fs.existsSync(flag(name)) ? fs.readFileSync(flag(name), 'utf8').trim() : '');
const callsFile = path.join(folder, 'claude-calls.jsonl');
const valueOf = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const issue = process.env.HW_ISSUE;
const session = valueOf('--resume') ?? `session-${issue || 'audit'}-${Date.now()}`;

function kindOfRun() {
  const schema = valueOf('--json-schema');
  if (schema) return JSON.parse(schema).properties.complete ? 'audit' : 'review';
  if (prompt.startsWith('CI failed on your PR')) return 'cifix';
  if (prompt.includes('checks before shipping failed') && prompt.includes('hw lint')) return 'lintfix';
  return 'build';
}

const kind = kindOfRun();
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const earlierCalls = () => fs.readFileSync(callsFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
const countFor = (wanted) => earlierCalls().filter((call) => call.kind === wanted && call.issue === issue).length;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const git = (...gitArgs) => execFileSync('git', gitArgs, { cwd: process.cwd() });

const retried = fs.existsSync(flag('retry'));
if (retried) fs.rmSync(flag('retry'));
fs.appendFileSync(callsFile, `${JSON.stringify({ kind, issue, resume: args.includes('--resume'), resumed: valueOf('--resume') ?? null, retried, at: Date.now() })}\n`);
emit({ type: 'system', subtype: 'init', session_id: session, permissionMode: valueOf('--permission-mode') });

if (fs.existsSync(flag('ratelimit'))) {
  emit({ type: 'result', subtype: 'success', is_error: true, result: 'Claude usage limit reached. Your limit will reset at 3am.', session_id: session });
  process.exit(1);
}
if (retried) emit({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 500, error_status: 429, error: 'rate_limit', session_id: session });

const slow = fs.existsSync(flag('slow')) ? Number(fs.readFileSync(flag('slow'), 'utf8')) : 0;
if (slow && kind === 'build') pause(slow);

function writeWork() {
  const lanes = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'hw', 'lanes.json'), 'utf8'));
  const lane = process.env.HW_LANE;
  const folderOfLane = (lanes.lanes[lane]?.paths ?? ['src/**'])[0].replace(/\*.*$/, '').replace(/\/$/, '') || 'src';
  fs.mkdirSync(path.join(process.cwd(), folderOfLane), { recursive: true });
  fs.appendFileSync(path.join(process.cwd(), folderOfLane, `issue_${issue}.txt`), `work ${Date.now()}\n`);
  const commentedIssue = flagText('comment');
  const source = path.join(process.cwd(), folderOfLane, `issue_${issue}.ts`);
  if (commentedIssue === issue && kind === 'build' && !fs.existsSync(source)) fs.writeFileSync(source, `export const value${issue} = 1;\n// the value the home screen starts from\n`);
  if (kind === 'lintfix' && fs.existsSync(source)) fs.writeFileSync(source, `export const value${issue} = 1;\n`);
  git('add', '-A');
  git('commit', '-q', '-m', `feat(${lane}): work (#${issue})`);
  fs.mkdirSync(path.join(process.cwd(), '.hw'), { recursive: true });
  fs.writeFileSync(path.join(process.cwd(), '.hw', 'pr-body.md'), `Closes #${issue}\n\nDid the work.`);
}

if (kind === 'review') {
  const firstReview = countFor('review') === 1;
  const verdict = firstReview ? { ready: false, findings: [{ file: 'x', problem: 'missing a test for the empty state' }] } : { ready: true, findings: [] };
  emit({ type: 'result', subtype: 'success', is_error: false, result: 'reviewed', session_id: session, structured_output: verdict });
} else if (kind === 'audit') {
  const audits = earlierCalls().filter((call) => call.kind === 'audit').length;
  const gaps = audits === 1 ? [{ title: 'Polish: empty state on the home screen', lane: 'web', priority: 1, kind: 'polish', body: '## Objective\n\nAdd the empty state.\n\n## Acceptance steps\n\n1. See it.' }] : [];
  emit({ type: 'result', subtype: 'success', is_error: false, result: 'audited', session_id: session, structured_output: { complete: gaps.length === 0, summary: gaps.length ? 'one polish gap' : 'everything is built', issues: gaps } });
} else if (kind === 'cifix' && issue === flagText('ciflaky')) {
  emit({ type: 'result', subtype: 'success', is_error: false, result: 'the failure does not reproduce, nothing to change', session_id: session });
} else {
  writeWork();
  emit({ type: 'result', subtype: 'success', is_error: false, result: 'built', session_id: session });
}
