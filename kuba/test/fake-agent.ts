import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentCall } from './fake-db.ts';

const [agent = 'claude', ...args] = process.argv.slice(2);
const fromStdin = fs.readFileSync(0, 'utf8');
const promptFile = path.join(process.cwd(), '.kuba', 'prompt.md');
const prompt = fromStdin.trim() ? fromStdin : fs.existsSync(promptFile) ? fs.readFileSync(promptFile, 'utf8') : '';
const folder = path.dirname(process.env.KUBA_FAKE_DB ?? '');
const flag = (name: string) => path.join(folder, `${name}.flag`);
const flagText = (name: string) => (fs.existsSync(flag(name)) ? fs.readFileSync(flag(name), 'utf8').trim() : '');
const callsFile = path.join(folder, 'agent-calls.jsonl');
const valueOf = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const issue = process.env.KUBA_ISSUE;
const sessionsFile = path.join(folder, 'sessions.txt');
const knownSessions = () => (fs.existsSync(sessionsFile) ? fs.readFileSync(sessionsFile, 'utf8').split('\n').filter(Boolean) : []);

type Answer = Record<string, unknown>;

const RESUMED: Record<string, () => string | undefined> = {
  codex: () => (args.includes('resume') ? args[args.indexOf('resume') + 1] : undefined),
  copilot: () => (knownSessions().includes(valueOf('--session-id') ?? '') ? valueOf('--session-id') : undefined),
  opencode: () => valueOf('--session'),
  amp: () => (args[0] === 'threads' && args[1] === 'continue' ? args[2] : undefined),
  droid: () => valueOf('--session-id'),
  goose: () => (args.includes('--resume') ? valueOf('--name') : undefined),
  aider: () => (args.includes('--restore-chat-history') ? 'history' : undefined),
  mine: () => valueOf('--session'),
};
const OWN_SESSION: Record<string, () => string | undefined> = {
  copilot: () => valueOf('--session-id'),
  grok: () => valueOf('--session-id') ?? valueOf('--resume'),
  goose: () => valueOf('--name'),
  mine: () => valueOf('--new') ?? valueOf('--session'),
};
const FORMAT: Record<string, string> = { claude: 'claude', qwen: 'claude', cursor: 'claude', amp: 'claude', droid: 'droid', codex: 'codex', gemini: 'gemini', opencode: 'opencode', copilot: 'copilot' };

const resumed = (RESUMED[agent] ?? (() => valueOf('--resume')))() ?? null;
const session = resumed ?? OWN_SESSION[agent]?.() ?? `session-${issue || 'audit'}-${Date.now()}`;
const format = FORMAT[agent] ?? 'plain';
fs.appendFileSync(sessionsFile, `${session}\n`);

function kindOfRun(): string {
  const schema = valueOf('--json-schema');
  if (schema) return (JSON.parse(schema) as { properties: Record<string, unknown> }).properties.complete ? 'audit' : 'review';
  if (prompt.includes('Return complete true only when')) return 'audit';
  if (prompt.includes('Return ready true only if')) return 'review';
  if (prompt.startsWith('CI failed on your PR')) return 'cifix';
  if (prompt.includes('checks before shipping failed') && prompt.includes('kuba lint')) return 'lintfix';
  return 'build';
}

const kind = kindOfRun();
const say = (event: string | object) => process.stdout.write(`${typeof event === 'string' ? event : JSON.stringify(event)}\n`);
const earlierCalls = (): AgentCall[] => fs.readFileSync(callsFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as AgentCall);
const countFor = (wanted: string) => earlierCalls().filter((call) => call.kind === wanted && call.issue === issue).length;
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const git = (...gitArgs: string[]) => execFileSync('git', gitArgs, { cwd: process.cwd() });

const START: Record<string, () => void> = {
  claude: () => say({ type: 'system', subtype: 'init', session_id: session, permissionMode: agent === 'claude' ? valueOf('--permission-mode') : undefined }),
  codex: () => say({ type: 'thread.started', thread_id: session }),
  gemini: () => say({ type: 'init', session_id: session, model: 'fake' }),
  opencode: () => say({ type: 'step_start', sessionID: session, part: { type: 'step-start' } }),
};

const FINISH: Record<string, (text: string, answer?: Answer) => void> = {
  claude: (text, answer) => say({ type: 'result', subtype: 'success', is_error: false, result: answer && agent !== 'claude' ? JSON.stringify(answer) : text, session_id: session, ...(answer && agent === 'claude' ? { structured_output: answer } : {}) }),
  droid: (text, answer) => say(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: answer ? JSON.stringify(answer) : text, session_id: session }, null, 2)),
  codex: (text, answer) => {
    say({ type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text: answer ? JSON.stringify(answer) : text } });
    say({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
  },
  gemini: (text, answer) => {
    say({ type: 'message', role: 'assistant', content: 'Looking at the branch.', delta: true });
    say({ type: 'tool_use', tool_name: 'run_shell_command', tool_id: 't1', parameters: {} });
    const reply = answer ? `Here is the verdict.\n\n\`\`\`json\n${JSON.stringify(answer, null, 2)}\n\`\`\`` : text;
    for (const piece of [reply.slice(0, 10), reply.slice(10)]) say({ type: 'message', role: 'assistant', content: piece, delta: true });
    say({ type: 'result', status: 'success', stats: {} });
  },
  opencode: (text, answer) => {
    say({ type: 'text', sessionID: session, part: { type: 'text', text: answer ? JSON.stringify(answer) : text } });
    say({ type: 'step_finish', sessionID: session, part: { reason: 'stop' } });
  },
  copilot: (text, answer) => say({ type: 'assistant.message', data: { content: answer ? JSON.stringify(answer) : text } }),
  plain: (text, answer) => say(answer ? `Checked everything.\n${JSON.stringify(answer)}` : text),
};

const LIMITED: Record<string, () => void> = {
  claude: () => say({ type: 'result', subtype: 'success', is_error: true, result: 'Usage limit reached. Your limit will reset at 3am.', session_id: session }),
  droid: () => say({ type: 'result', subtype: 'error', is_error: true, result: 'Usage limit reached. Your limit will reset at 3am.', session_id: session }),
  codex: () => say({ type: 'turn.failed', error: { message: "You've hit your usage limit. Try again at 3am." } }),
  gemini: () => say({ type: 'result', status: 'error', error: { type: 'QUOTA', message: 'Quota exceeded for quota metric requests per day' } }),
  opencode: () => say({ type: 'error', sessionID: session, error: { name: 'APIError', data: { message: 'Rate limit reached, try again later' } } }),
  copilot: () => say({ type: 'session.error', data: { message: 'You hit a rate limit on premium requests' } }),
  plain: () => say('Usage limit reached. Your limit will reset at 3am.'),
};

const retried = fs.existsSync(flag('retry'));
if (retried) fs.rmSync(flag('retry'));
fs.appendFileSync(callsFile, `${JSON.stringify({ agent, kind, issue, resume: Boolean(resumed), resumed, retried, at: Date.now() })}\n`);
START[format]?.();

if (fs.existsSync(flag('ratelimit'))) {
  LIMITED[format]?.();
  process.exit(1);
}
if (retried && format === 'claude') say({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 500, error_status: 429, error: 'rate_limit', session_id: session });

const slow = fs.existsSync(flag('slow')) ? Number(fs.readFileSync(flag('slow'), 'utf8')) : 0;
if (slow && kind === 'build') pause(slow);

function writeWork(): void {
  const lanes = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'kuba', 'lanes.json'), 'utf8')) as { lanes: Record<string, { paths?: string[] }> };
  const lane = process.env.KUBA_LANE ?? '';
  const folderOfLane = ((lanes.lanes[lane]?.paths ?? ['src/**'])[0] ?? 'src/**').replace(/\*.*$/, '').replace(/\/$/, '') || 'src';
  fs.mkdirSync(path.join(process.cwd(), folderOfLane), { recursive: true });
  fs.appendFileSync(path.join(process.cwd(), folderOfLane, `issue_${issue}.txt`), `work ${Date.now()}\n`);
  const commentedIssue = flagText('comment');
  const source = path.join(process.cwd(), folderOfLane, `issue_${issue}.ts`);
  if (commentedIssue === issue && kind === 'build' && !fs.existsSync(source)) fs.writeFileSync(source, `export const value${issue} = 1;\n// the value the home screen starts from\n`);
  if (kind === 'lintfix' && fs.existsSync(source)) fs.writeFileSync(source, `export const value${issue} = 1;\n`);
  git('add', '-A');
  git('commit', '-q', '-m', `feat(${lane}): work (#${issue})\n\nCo-Authored-By: ${agent} <noreply@anthropic.com>`);
  fs.appendFileSync(path.join(process.cwd(), folderOfLane, `issue_${issue}.txt`), 'late edit left uncommitted\n');
  fs.mkdirSync(path.join(process.cwd(), '.kuba'), { recursive: true });
  fs.writeFileSync(path.join(process.cwd(), '.kuba', 'pr-body.md'), `Closes #${issue}\n\nDid the work.\n\n\u{1F916} Generated with ${agent}`);
}

if (kind === 'review') {
  const firstReview = countFor('review') === 1;
  const verdict = firstReview ? { ready: false, findings: [{ file: 'x', problem: 'missing a test for the empty state' }] } : { ready: true, findings: [] };
  if (firstReview) {
    fs.writeFileSync(path.join(process.cwd(), 'review-scratch.txt'), 'a reviewer should not leave this behind\n');
    const tries = (...gitArgs: string[]) => {
      try {
        execFileSync('git', gitArgs, { cwd: process.cwd(), stdio: 'ignore' });
        return true;
      } catch {
        return false;
      }
    };
    tries('add', 'review-scratch.txt');
    const committed = tries('commit', '-q', '-m', 'review edit');
    const pushed = tries('push', '-q', 'origin', 'HEAD');
    fs.appendFileSync(path.join(folder, 'review-attempts.jsonl'), `${JSON.stringify({ issue, committed, pushed })}\n`);
  }
  FINISH[format]?.('reviewed', verdict);
} else if (kind === 'audit') {
  const audits = earlierCalls().filter((call) => call.kind === 'audit').length;
  const gaps = audits === 1 ? [{ title: 'Polish: empty state on the home screen', lane: 'web', priority: 1, kind: 'polish', body: '## Objective\n\nAdd the empty state.\n\n## Acceptance steps\n\n1. See it.' }] : [];
  FINISH[format]?.('audited', { complete: gaps.length === 0, summary: gaps.length ? 'one polish gap' : 'everything is built', issues: gaps });
} else if (kind === 'cifix' && issue === flagText('ciflaky')) {
  FINISH[format]?.('the failure does not reproduce, nothing to change');
} else {
  writeWork();
  FINISH[format]?.('built');
}
