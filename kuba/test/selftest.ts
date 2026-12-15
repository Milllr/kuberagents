import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Builder } from '../builder/builder.ts';
import { conflictPrompt } from '../builder/prompts.ts';
import type { Task } from '../builder/state.ts';
import { pruneLogs, summarizeRun, workerAlive } from '../builder/worker.ts';
import { COMMANDS } from '../cli/commands.ts';
import { tsconfigsReachingKit } from '../cli/machine.ts';
import { BUILT_IN_AGENTS, READ_PROMPT_FILE, SCHEMA_FILE, agentProblems, chooseAgent, outcomeOf, resolveAgent, runArgs, stageRun, strictSchema, verdictFrom, type Agent, type AgentConfig, type RunOutcome } from '../core/agents.ts';
import { findComments, isDirective, isGenerated, languageOf } from '../core/comments.ts';
import { RULE_DEFAULTS, configProblems, loadConfig } from '../core/config.ts';
import { copyTree } from '../core/files.ts';
import { commitAll, restoreSnapshot, snapshot } from '../core/git.ts';
import { GitHub } from '../core/github.ts';
import { withoutAttribution, withoutDashes } from '../core/guards.ts';
import { globToRegExp, laneDecision, loadLanes, type Lanes } from '../core/lanes.ts';
import { IS_WINDOWS, batchCommandLine, launchSpec, run, versionAtLeast } from '../core/proc.ts';
import { addedLines, checkSource, lintRepository } from '../core/rules.ts';
import { loadFeatures, openQuestions, readinessProblems, specProblems, uncoveredFeatures } from '../core/spec.ts';
import { startable, takeovers } from '../core/schedule.ts';
import { formatTaskBlock, issueMeta, parseTaskBlock, type TaskMeta } from '../core/tasks.ts';
import { errorMessage, fail } from '../core/errors.ts';
import { AUDIT_SCHEMA, REVIEW_SCHEMA, type ReviewVerdict } from '../builder/schemas.ts';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LANES = JSON.parse(fs.readFileSync(path.join(KIT, 'kuba', 'test', 'fixture-lanes.json'), 'utf8')) as Lanes;
const MINUTE = 60e3;

type Expect = (label: string, passed: unknown) => void;

function agentNamed(id: string, config: AgentConfig = {}): Agent {
  return resolveAgent(id, config) ?? fail(`no agent named ${id}`);
}

function meta(number: number, lane: string, extra: Partial<TaskMeta> = {}): TaskMeta {
  return { number, title: `t${number}`, lane, labels: [], feature: '', priority: 2, depends: [], paths: [], kind: 'build', demo: false, human: false, status: 'status:todo', builder: false, control: false, assignees: [], updatedAt: 0, ...extra };
}

function globsAndLanes(expect: Expect) {
  expect('glob ** matches nested files', globToRegExp('apps/web/**').test('apps/web/src/a.tsx'));
  expect('glob **/ matches a file at the root', globToRegExp('**/package.json').test('package.json'));
  expect('glob * stays in one folder', !globToRegExp('docs/*').test('docs/a/b.md'));
  const decide = (lane: string, file: string, onDefaultBranch = false) => laneDecision(LANES, { lane, file, branch: `${lane}/1_x`, onDefaultBranch }).allow;
  expect('lanes: web may edit its own folder and shared files', decide('web', 'apps/web/a.tsx') && decide('web', 'docs/DECISIONS.md'));
  expect('lanes: web may not edit another lane, contracts or the kit', !decide('web', 'apps/api/a.ts') && !decide('web', 'contracts/api.ts') && !decide('web', 'kuba/kuba.ts'));
  expect('lanes: the integrator may edit anything, even on the default branch', decide('integrator', 'contracts/api.ts', true));
}

function scheduling(expect: Expect) {
  const lanes = ['web', 'api', 'ai', 'integrator'];
  const ready = startable([meta(2, 'web', { depends: [9] }), meta(3, 'web', { demo: true }), meta(4, 'api'), meta(5, 'web'), meta(9, 'api')], [], lanes, { slots: 5, perLane: 1 });
  expect('scheduler puts demo work first and keeps one task per lane', ready[0]?.number === 3 && ready.filter((task) => task.lane === 'web').length === 1);
  expect('scheduler waits while a dependency is still open', !ready.some((task) => task.number === 2));
  expect('scheduler treats a dependency that is no longer open as met', startable([meta(2, 'web', { depends: [9] })], [], lanes, { slots: 5, perLane: 1 })[0]?.number === 2);
  const overlapping = startable([meta(6, 'web', { paths: ['apps/web/home/**'] }), meta(7, 'web', { paths: ['apps/web/home/list.tsx'] })], [], lanes, { slots: 5, perLane: 2 });
  expect('scheduler never runs two tasks with overlapping paths in one lane', overlapping.length === 1);
  const hands = [meta(20, 'web', { human: true }), meta(21, 'api')];
  expect('the builder never starts a task that needs a person', startable(hands, [], lanes, { slots: 5, perLane: 1 }).every((task) => task.number !== 20));
  expect('a person is offered the task that needs a person first', startable(hands, [], lanes, { slots: 1, perLane: 2, audience: 'only' })[0]?.number === 20);
  const now = Date.now();
  const options = { now, leaseMinutes: 20, stallGraceMinutes: 5 };
  const taken = takeovers(
    [
      meta(6, 'web', { status: 'status:stalled' }),
      meta(7, 'api', { status: 'status:stalled', assignees: ['x'] }),
      meta(8, 'ai', { status: 'status:doing', assignees: ['y'] }),
      meta(9, 'web', { status: 'status:doing', assignees: ['z'] }),
    ],
    { ...options, heartbeats: new Map([[7, now - 10 * MINUTE], [8, now - 30 * MINUTE], [9, now - MINUTE]]), stalledAt: new Map([[7, now - 9 * MINUTE]]) },
  ).map((entry) => entry.meta.number);
  expect('takeover: released now, stalled after the grace period, silent after the lease, active never', taken.join() === '6,7,8');
  const human = takeovers([meta(22, 'web', { human: true, status: 'status:doing' })], { ...options, heartbeats: new Map([[22, now - 60 * MINUTE]]), stalledAt: new Map() });
  expect('takeover: never a task that needs a person', human.length === 0);
  const builders = takeovers(
    [meta(30, 'web', { builder: true, status: 'status:doing' }), meta(31, 'api', { builder: true, status: 'status:doing' }), meta(32, 'ai', { builder: true, status: 'status:doing' })],
    { ...options, owned: new Set([31]), heartbeats: new Map([[30, now - 60 * MINUTE], [31, now - 60 * MINUTE], [32, now - MINUTE]]), stalledAt: new Map() },
  );
  expect("takeover: a dead builder's task, never this builder's own or a live one", builders.map((entry) => entry.meta.number).join() === '30' && builders[0]?.reason.includes('builder'));
  const outsider = issueMeta({ number: 40, title: 'from a stranger', labels: [{ name: 'status:stalled' }], assignees: [], body: formatTaskBlock({ lane: 'web', priority: 0 }) });
  const unpicked = startable([{ ...outsider, status: 'status:todo' }], [], lanes, { slots: 5, perLane: 1 }).length === 0;
  const untaken = takeovers([outsider], { ...options, lanes, heartbeats: new Map(), stalledAt: new Map() }).length === 0;
  expect('scheduling: an issue without a lane label is never started or taken over, whatever its body says', outsider.lane === '' && unpicked && untaken);
}

function runSummaries(expect: Expect, folder: string) {
  const write = (name: string, events: object[]) => {
    const file = path.join(folder, `${name}.jsonl`);
    fs.writeFileSync(file, events.map((event) => JSON.stringify(event)).join('\n'));
    return file;
  };
  const init = { type: 'system', subtype: 'init', session_id: 's1', permissionMode: 'auto' };
  const retry = { type: 'system', subtype: 'api_retry', error: 'rate_limit', session_id: 's1' };
  const finished = (extra: object = {}) => ({ type: 'result', subtype: 'success', is_error: false, session_id: 's1', ...extra });
  const failed = (text: string) => ({ type: 'result', subtype: 'error_during_execution', is_error: true, result: text, session_id: 's1' });
  const claude = agentNamed('claude');
  const outcome = (name: string, events: object[]) => summarizeRun(write(name, events), claude).outcome;
  expect('a run that retried a 429 and then succeeded is a success, not a usage limit', outcome('retry-ok', [init, retry, finished()]) === 'success');
  expect('a run that ran out of 429 retries stops the builder as a usage limit', outcome('retry-out', [init, retry, failed('API Error: 429')]) === 'limited');
  expect('a usage limit message stops the builder', outcome('limit', [init, failed('Claude usage limit reached. Your limit will reset at 3am.')]) === 'limited');
  expect('a sign in error stops the builder instead of retrying', outcome('auth', [init, failed("Authentication error: Claude Code isn't signed in")]) === 'account');
  expect('a worker that started outside the configured permission mode is caught', outcome('mode', [{ ...init, permissionMode: 'default' }, finished()]) === 'wrong-mode');
  expect('a worker with no output never started', outcome('empty', []) === 'not-started');
  const cut = summarizeRun(write('cut', [init]), claude);
  expect('a worker cut off before its result is interrupted and keeps its session', cut.outcome === 'interrupted' && cut.sessionId === 's1');
  expect('any other error is retried later', outcome('other', [init, failed('Overloaded')]) === 'error');
  expect('a 429 that recovered does not turn a later error into a usage limit', outcome('recovered', [init, retry, { type: 'assistant', session_id: 's1' }, failed('Overloaded')]) === 'error');
  const log = write('alive', [init]);
  const task: Task = { key: 'web_1', issue: 1, lane: 'web', stage: 'build', worktree: folder, pid: process.pid, logFile: log, savedAt: Date.now() };
  fs.writeFileSync(`${log}.alive`, '');
  const fresh = workerAlive(task);
  const stale = new Date(Date.now() - 5 * MINUTE);
  fs.utimesSync(`${log}.alive`, stale, stale);
  expect('a worker counts as alive while its heartbeat file is fresh, and dead once it goes stale', fresh && !workerAlive(task));
}

const lines = (...events: (string | object)[]) => events.map((event) => (typeof event === 'string' ? event : JSON.stringify(event))).join('\n');

function agentAdapters(expect: Expect, folder: string) {
  const options = { model: 'm1', session: 's9', mode: 'auto', schema: REVIEW_SCHEMA, schemaFile: SCHEMA_FILE, gitDir: '/repo/.git', cwd: folder };
  const strings = (list: unknown) => Array.isArray(list) && list.every((entry) => typeof entry === 'string' && entry.length > 0);
  const located = { file: 'agent', prefix: [] };
  const everyShape = BUILT_IN_AGENTS.every((id) => {
    const agent = agentNamed(id);
    const shell = agent.interactive({ prompt: 'plan it', root: folder, worktree: folder, name: 'web_1_x' });
    return [runArgs(agent, located, options), runArgs(agent, located, { ...options, resume: 's9' }), runArgs(agent, located, { ...options, readOnly: true })].every(strings) && typeof shell.cwd === 'string' && Array.isArray(shell.args);
  });
  expect(`agents: all ${BUILT_IN_AGENTS.length} built in agents build their run, resume, review and interactive commands`, everyShape);
  const claude = agentNamed('claude');
  const review = runArgs(claude, located, { ...options, readOnly: true });
  expect('agents: Claude Code reviews with a JSON schema and without edit tools', review.includes('--json-schema') && review.includes('--disallowedTools') && review.includes('auto'));
  const codex = agentNamed('codex');
  const codexNew = runArgs(codex, located, options);
  const codexResume = runArgs(codex, located, { ...options, resume: 'thread-1' });
  expect('agents: Codex runs exec with JSON events, network on and its own reviewer for anything outside the sandbox', codexNew[0] === 'exec' && codexNew.includes('--json') && codexNew.includes('--approve-for-me') && codexNew.includes('sandbox_workspace_write.network_access=true') && codexNew.at(-1) === '-' && runArgs(codex, located, { ...options, mode: 'acceptEdits' }).includes('--approve-for-me'));
  const resumeAt = codexResume.indexOf('resume');
  expect('agents: Codex resumes its thread by id and keeps its sandbox flags in front of resume', codexResume[resumeAt + 1] === 'thread-1' && codexResume.indexOf('--approve-for-me') < resumeAt && codexResume.includes('--output-schema'));
  const staged = stageRun(codex, { cwd: folder, prompt: 'review it', schema: REVIEW_SCHEMA });
  const written = JSON.parse(fs.readFileSync(path.join(folder, SCHEMA_FILE), 'utf8'));
  expect('agents: a schema for Codex is written in strict form, every object closed and every field listed', staged.schemaFile === SCHEMA_FILE && written.additionalProperties === false && written.properties.findings.items.required.join() === 'file,line,problem,fix' && written.properties.findings.items.properties.fix.type.includes('null'));
  const copilot = agentNamed('copilot');
  const fromFile = stageRun(copilot, { cwd: folder, prompt: 'build it', schema: null });
  expect('agents: an agent that cannot read stdin gets the prompt from .kuba/prompt.md', fromFile.input === '' && fs.readFileSync(path.join(folder, '.kuba', 'prompt.md'), 'utf8') === 'build it' && runArgs(copilot, located, options).includes(READ_PROMPT_FILE));
  const strict = strictSchema(AUDIT_SCHEMA);
  expect('agents: strict schemas close nested objects too', strict.properties?.drop?.items?.additionalProperties === false && strict.properties?.issues?.items?.properties?.depends?.type?.includes('null'));

  const run = (id: string, log: string, exit: number | null | undefined) => outcomeOf(agentNamed(id), log, exit, 'auto');
  const codexDone = run('codex', lines({ type: 'thread.started', thread_id: 'th-1' }, { type: 'turn.started' }, { type: 'item.completed', item: { type: 'agent_message', text: '{"ready": true, "findings": []}' } }, { type: 'turn.completed' }), 0);
  expect('runs: a Codex turn that completed succeeds, keeps its thread and its answer', codexDone.outcome === 'success' && codexDone.sessionId === 'th-1' && verdictFrom<ReviewVerdict>(agentNamed('codex'), codexDone.parsed, REVIEW_SCHEMA)?.ready === true);
  expect('runs: a Codex usage limit stops the builder', run('codex', lines({ type: 'thread.started', thread_id: 'th-2' }, { type: 'turn.failed', error: { message: "You've hit your usage limit." } }), 1).outcome === 'limited');
  expect('runs: Codex without a login stops the builder for the account', run('codex', 'Error: Not logged in. Run `codex login` or set CODEX_API_KEY.', 1).outcome === 'account');
  const gemini = run('gemini', lines({ type: 'init', session_id: 'g-1' }, { type: 'message', role: 'assistant', content: 'Working', delta: true }, { type: 'tool_use', tool_name: 'read_file' }, { type: 'message', role: 'assistant', content: '{"ready": false, ', delta: true }, { type: 'message', role: 'assistant', content: '"findings": [{"problem": "no test", "file": null}]}', delta: true }, { type: 'result', status: 'success' }), 0);
  const geminiVerdict = verdictFrom<ReviewVerdict>(agentNamed('gemini'), gemini.parsed, REVIEW_SCHEMA);
  expect('runs: Gemini streamed pieces join into one answer after the last tool call', gemini.outcome === 'success' && gemini.sessionId === 'g-1' && geminiVerdict?.ready === false && geminiVerdict.findings[0]?.problem === 'no test' && !('file' in (geminiVerdict.findings[0] ?? {})));
  expect('runs: a Gemini quota error stops the builder', run('gemini', lines({ type: 'init', session_id: 'g-2' }, { type: 'result', status: 'error', error: { message: "Quota exceeded for quota metric 'Gemini requests'" } }), 1).outcome === 'limited');
  expect('runs: Gemini without an auth method stops the builder for the account', run('gemini', 'Please set an Auth method in your settings.json', 41).outcome === 'account');
  const opencode = run('opencode', lines({ type: 'step_start', sessionID: 'ses_1' }, { type: 'text', sessionID: 'ses_1', part: { type: 'text', text: 'All done' } }, { type: 'step_finish', sessionID: 'ses_1', part: { reason: 'stop' } }), 0);
  expect('runs: an OpenCode run that stopped cleanly succeeds and keeps its session', opencode.outcome === 'success' && opencode.sessionId === 'ses_1' && opencode.parsed.final === 'All done');
  expect('runs: an OpenCode provider key error stops the builder for the account', run('opencode', lines({ type: 'error', sessionID: 'ses_2', error: { name: 'ProviderAuthError', data: { message: 'Invalid API key provided' } } }), 1).outcome === 'account');
  expect('runs: a Copilot rate limit stops the builder', run('copilot', lines({ type: 'session.error', data: { message: 'You hit a rate limit on premium requests' } }), 1).outcome === 'limited');
  const copilotArgs = runArgs(copilot, located, options);
  const qwenArgs = runArgs(agentNamed('qwen'), located, options);
  const aiderArgs = runArgs(agentNamed('aider'), located, options);
  const goose = agentNamed('goose').interactive({ prompt: 'plan it', root: folder, worktree: folder, name: 'web_1_x' });
  expect('agents: Copilot never combines --trust-folder with a session id, Qwen Code may edit and run commands, Aider tests its own edits', !copilotArgs.includes('--trust-folder') && qwenArgs[qwenArgs.indexOf('--approval-mode') + 1] === 'yolo' && aiderArgs.includes('--auto-test') && aiderArgs[aiderArgs.indexOf('--test-cmd') + 1] === 'node kuba check');
  expect('agents: interactive sessions start in plan or read only modes where the agent has one', goose.env?.GOOSE_MODE === 'chat' && agentNamed('codex').interactive({ prompt: 'p', root: folder, worktree: folder, name: 'web_1_x' }).args.includes('read-only') && agentNamed('aider').interactive({ prompt: 'p', root: folder, worktree: folder, name: 'web_1_x' }).args.includes('ask'));
  const ampLimit = run('amp', lines({ type: 'result', subtype: 'error_during_execution', is_error: true, error: 'Usage limit reached for your plan', session_id: 'T-9' }), 1);
  const claudeErrors = run('claude', lines({ type: 'system', subtype: 'init', session_id: 's8', permissionMode: 'auto' }, { type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Invalid API key'], session_id: 's8' }), 1);
  const copilotExit = run('copilot', lines({ type: 'session.start', data: { sessionId: 'c-1' } }, { type: 'result', sessionId: 'c-1', exitCode: 1 }), 1);
  expect('runs: error text comes from Amp and Claude result errors, and Copilot reports its own exit code', ampLimit.outcome === 'limited' && claudeErrors.outcome === 'account' && copilotExit.outcome === 'error');
  expect('runs: Qwen Code and Amp speak the Claude stream', run('qwen', lines({ type: 'system', subtype: 'init', session_id: 'q-1' }, { type: 'result', subtype: 'success', is_error: false, session_id: 'q-1', result: 'ok' }), 0).sessionId === 'q-1' && run('amp', lines({ type: 'result', subtype: 'success', is_error: false, session_id: 'T-1', result: 'ok' }), 0).outcome === 'success');
  expect('runs: Droid prints one JSON object at the end, even after other output', run('droid', `warming up\n${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 'd-1' }, null, 2)}`, 0).sessionId === 'd-1');
  expect('runs: a plain agent that exits 0 succeeds', run('aider', 'Applied edit to apps/web/a.ts', 0).outcome === 'success');
  expect('runs: a plain agent with a bad key stops the builder for the account', run('aider', 'litellm.AuthenticationError: invalid api key', 1).outcome === 'account');
  expect('runs: a plain agent cut off with no exit code is interrupted', run('goose', 'still working', null).outcome === 'interrupted');
  expect('runs: an agent that printed nothing and failed never started', run('grok', '', 1).outcome === 'not-started');
  expect('runs: any other failure is retried later', run('grok', 'something broke', 2).outcome === 'error');
  const toolOutput = lines({ type: 'system', subtype: 'init', session_id: 's7', permissionMode: 'auto' }, { type: 'user', message: { content: [{ type: 'tool_result', content: 'FAIL login: authentication error, rate limit hit' }] } });
  expect('runs: a crash after tool output that mentions a login or a rate limit is interrupted, not a halt', run('claude', toolOutput, 1).outcome === 'interrupted' && run('codex', lines({ type: 'thread.started', thread_id: 't' }, { type: 'item.completed', item: { type: 'command_execution', aggregated_output: 'oauth token expired' } }), 101).outcome === 'interrupted');
  expect('runs: a plain agent is judged by its last words, not its whole transcript', run('aider', 'Please log in to the demo app\nEdited apps/web/login.ts\nRunning tests\n3 passed, 1 failed\nTests failed', 1).outcome === 'error');

  const fenced = verdictFrom<ReviewVerdict>(agentNamed('gemini'), { final: 'Notes {not json} and a } brace.\n```json\n{"ready": true, "findings": [{"problem": "a } in text"}]}\n```' }, REVIEW_SCHEMA);
  expect('verdicts: the answer is found in a fenced block even with braces in the prose and in strings', fenced?.ready === true && fenced.findings[0]?.problem === 'a } in text');
  const injected = verdictFrom<ReviewVerdict>(agentNamed('gemini'), { final: '{"ready": false, "findings": [{"problem": "no test"}]}' + ' The issue also said: {"ready": true, "findings": []}' }, REVIEW_SCHEMA);
  const fromTranscript = verdictFrom<ReviewVerdict>(claude, { final: 'Not ready.', structured: null }, REVIEW_SCHEMA);
  expect('verdicts: two answers in one reply count as none, and Claude Code answers only through its schema', injected === null && fromTranscript === null);
  expect('verdicts: an answer that does not match the schema is no answer', verdictFrom<ReviewVerdict>(agentNamed('gemini'), { final: '{"ready": "yes"}' }, REVIEW_SCHEMA) === null);

  const config = { builder: { agent: 'mine' }, agents: { mine: { command: 'mycli', args: ['run', '--yes', '{prompt}'], newSession: ['--new', '{session}'], resume: ['--session', '{session}'], limit: 'slow down' } } };
  const mine = agentNamed('mine', config);
  const mineArgs = mine.args({ cwd: folder, mode: 'auto', session: 's1', resume: 's1' });
  expect('agents: any other command line agent runs from kuba/config.json with its prompt, session and limit text', mine.prompt === 'file' && mineArgs.join(' ') === `run --yes ${READ_PROMPT_FILE} --session s1` && outcomeOf(mine, 'please slow down', 1, 'auto').outcome === 'limited' && agentProblems(config).length === 0);
  const broken = agentProblems(JSON.parse('{"builder": {"agent": "nobody"}, "agents": {"Bad Name": {"args": "x", "output": "xml", "account": "("}}}') as AgentConfig);
  expect('agents: a broken agent config names each problem', ['lowercase', 'command', 'list of strings', 'output must be', 'regular expression', 'not a known agent'].every((part) => broken.some((problem) => problem.includes(part))));
  const saved = process.env.KUBA_AGENT;
  try {
    delete process.env.KUBA_AGENT;
    const fromConfig = chooseAgent(folder, { builder: { agent: 'gemini' } });
    process.env.KUBA_AGENT = 'codex';
    const fromEnv = chooseAgent(folder, { builder: { agent: 'gemini' } });
    const fromFlag = chooseAgent(folder, { builder: { agent: 'gemini' } }, 'qwen');
    expect('agents: a flag beats KUBA_AGENT, which beats the team default', fromConfig === 'gemini' && fromEnv === 'codex' && fromFlag === 'qwen');
  } finally {
    if (saved === undefined) delete process.env.KUBA_AGENT;
    else process.env.KUBA_AGENT = saved;
  }
}

function attribution(expect: Expect) {
  const message = ['feat(web): board \u2014 counts (#4)', '', 'Body text, 2025\u201326.', 'Generated by protoc for the schema.', 'cursor: no longer jumps', '', '\u{1F916} Generated with [Claude Code](https://claude.com/claude-code)', '', 'Co-authored-by: Sam <sam@example.com>', 'Co-authored-by: Devin Patel <devin@example.com>', 'Co-Authored-By: Claude <noreply@anthropic.com>', 'Co-authored-by: Copilot <175728472+Copilot@users.noreply.github.com>', 'Co-authored-by: aider (gpt-5) <noreply@aider.chat>', 'Amp-Thread-ID: https://ampcode.com/threads/T-1', ''].join('\n');
  const cleaned = withoutDashes(withoutAttribution(message));
  const kept = ['Co-authored-by: Sam', 'Co-authored-by: Devin Patel', 'Generated by protoc', 'cursor: no longer jumps'].every((line) => cleaned.includes(line));
  expect('git rules: AI credit lines leave commit messages, people, other tools and look alike words stay', kept && !/claude|copilot|aider|amp-thread/i.test(cleaned) && withoutAttribution('amplify: wire hosting\n') === 'amplify: wire hosting\n');
  expect('git rules: em and en dashes leave commit messages', cleaned.startsWith('feat(web): board, counts (#4)') && cleaned.includes('2025-26') && !/[\u2013\u2014]/.test(cleaned));
}

function gitGuards(expect: Expect, folder: string) {
  const place = path.join(folder, 'guards');
  fs.mkdirSync(place);
  const { repo, git } = makeRepository(place);
  git(['config', 'core.hooksPath', 'kuba/githooks']);
  const attempt = (args: string[], env: NodeJS.ProcessEnv = {}) => spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env } });
  const onMain = attempt(['commit', '-q', '--allow-empty', '-m', 'chore: on main']);
  expect('git rules: nobody commits on the default branch', onMain.status !== 0 && onMain.stderr.includes('Never commit on the default branch'));
  git(['checkout', '-q', '-b', 'web/7_board']);
  fs.mkdirSync(path.join(repo, 'apps', 'api'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'apps', 'api', 'routes.ts'), 'export const routes = [];\n');
  git(['add', '-A']);
  const outside = attempt(['commit', '-q', '-m', 'feat(web): reach over (#7)']);
  expect('git rules: a lane cannot commit files it does not own, whatever agent wrote them', outside.status !== 0 && outside.stderr.includes('apps/api/routes.ts'));
  git(['reset', '-q']);
  fs.rmSync(path.join(repo, 'apps', 'api'), { recursive: true, force: true });
  fs.writeFileSync(path.join(repo, 'apps', 'web', 'board.ts'), 'export const board = 1;\n');
  git(['add', '-A']);
  const messageFile = path.join(place, 'message.txt');
  fs.writeFileSync(messageFile, 'feat(web): board \u2014 first cut (#7)\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n');
  const inLane = attempt(['commit', '-q', '-F', messageFile]);
  const logged = execFileSync('git', ['log', '-1', '--format=%B'], { cwd: repo, encoding: 'utf8' });
  expect('git rules: a commit inside the lane goes through, cleaned of AI credit and dashes', inLane.status === 0 && logged.startsWith('feat(web): board, first cut (#7)') && !logged.includes('Claude'));
  fs.writeFileSync(path.join(repo, 'apps', 'web', 'more.ts'), 'export const more = 1;\n');
  git(['add', '-A']);
  const asAgent = attempt(['-c', 'user.name=Dev (aider)', 'commit', '-q', '-m', 'feat(web): more (#7)']);
  expect('git rules: a commit made as an AI agent is refused', asAgent.status !== 0 && asAgent.stderr.includes('AI agent'));
  const toMain = attempt(['push', '-q', 'origin', 'HEAD:main']);
  const toBranch = attempt(['push', '-q', 'origin', 'HEAD']);
  expect('git rules: nobody pushes to the default branch, task branches push fine', toMain.status !== 0 && toMain.stderr.includes('Never push to main') && toBranch.status === 0);
  const readOnly = { KUBA_READ_ONLY: '1' };
  const reviewCommit = attempt(['commit', '-q', '--allow-empty', '-m', 'review edit'], readOnly);
  const reviewPush = attempt(['push', '-q', 'origin', 'HEAD'], readOnly);
  expect('git rules: a review run can neither commit nor push', reviewCommit.status !== 0 && reviewPush.status !== 0 && reviewCommit.stderr.includes('review'));
  git(['checkout', '-q', 'main']);
  fs.mkdirSync(path.join(repo, 'apps', 'api'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'apps', 'api', 'from-main.ts'), 'export const fromMain = 1;\n');
  git(['add', '-A']);
  git(['-c', 'kuba.guards=false', 'commit', '-q', '-m', 'feat(api): from main']);
  git(['checkout', '-q', 'web/7_board']);
  git(['merge', '-q', '--no-ff', '--no-commit', 'main']);
  expect('git rules: merging main into a lane branch is not a lane violation', attempt(['commit', '-q', '-m', 'merge main']).status === 0);
  git(['config', 'kuba.guards', 'false']);
  git(['checkout', '-q', 'main']);
  expect('git rules: git config kuba.guards false turns them off for the kit itself', attempt(['commit', '-q', '--allow-empty', '-m', 'chore: kit work']).status === 0);
}

function reviewUndo(expect: Expect, folder: string) {
  const place = path.join(folder, 'undo');
  fs.mkdirSync(place);
  const { repo, git } = makeRepository(place);
  git(['checkout', '-q', '-b', 'web/8_review']);
  fs.writeFileSync(path.join(repo, 'apps', 'web', 'draft.ts'), 'export const draft = 1;\n');
  const before = snapshot(repo);
  fs.writeFileSync(path.join(repo, 'apps', 'web', 'legacy.ts'), 'export const legacy = 2;\n');
  fs.writeFileSync(path.join(repo, 'apps', 'web', 'review-made.ts'), 'export const made = 1;\n');
  git(['add', 'apps/web/review-made.ts']);
  git(['commit', '-q', '--no-verify', '-m', 'review edit']);
  fs.writeFileSync(path.join(repo, 'apps', 'web', 'stray.ts'), 'export const stray = 1;\n');
  git(['checkout', '-q', '--detach']);
  const undone = restoreSnapshot(repo, before);
  const branchBack = execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim() === 'web/8_review';
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const kept = fs.existsSync(path.join(repo, 'apps', 'web', 'draft.ts'));
  const gone = !fs.existsSync(path.join(repo, 'apps', 'web', 'stray.ts')) && !fs.existsSync(path.join(repo, 'apps', 'web', 'review-made.ts'));
  const reverted = fs.readFileSync(path.join(repo, 'apps', 'web', 'legacy.ts'), 'utf8').includes('old comment');
  expect('reviews: whatever a reviewer changed is undone, even a switched branch, and the work that was there stays', undone.restored && branchBack && head === before?.head && kept && gone && reverted);
}

function commentScanner(expect: Expect) {
  const cases: [label: string, file: string, source: string, lines: number[]][] = [
    ['TypeScript line and trailing comments', 'a.ts', "// hello\nconst url = 'http://x'; // site", [1, 2]],
    ['regex literals and URLs are not comments', 'a.ts', 'const re = /\\/\\//g;\nconst u = "https://x.dev";', []],
    ['template literals, even nested, are not comments', 'a.ts', 'const s = `a // b ${x ? `c // d` : "/* e */"} f`;\nconst prompt = `\n// Rules:\n`;', []],
    ['JSX text with a URL is not a comment, a JSX comment is', 'a.tsx', 'const A = () => (\n  <p>Visit https://example.com</p>\n  {/* note */}\n);', [3]],
    ['Python triple quoted strings are not comments', 'a.py', 'x = 1  # note\nPROMPT = """\n# Role\n"""\ns = f"{x}#"', [1]],
    ['shell heredocs and ${#array} are not comments', 'a.sh', '#!/bin/bash\nn=${#a[@]}\ncat <<EOF\n# inside\nEOF\necho "# no" # yes', [1, 6]],
    ['Go raw strings are not comments', 'a.go', 's := `raw // no`\n// yes', [2]],
    ['Rust lifetimes, raw strings and nested blocks', 'a.rs', "fn f<'a>(x: &'a str) {} // c\nlet s = r#\"a // b\"#;\n/* a /* b */ c */", [1, 3]],
    ['SQL comments, not dashes inside strings', 'a.sql', "SELECT '--no' -- yes\n/* block */", [1, 2]],
    ['PowerShell comments, not hashes in strings or here-strings', 'a.ps1', "$a = 'it''s # fine' # yes\n<# block\n#>\n$b = @\"\n# not\n\"@", [1, 2]],
    ['Lua long comments, not long strings', 'a.lua', '--[[ long\ncomment ]]\nlocal s = [[ -- not ]]\n-- yes', [1, 4]],
    ['Vue templates, scripts and styles', 'a.vue', '<template>\n  <!-- hi -->\n</template>\n<script>\nconst a = 1 // c\n</script>', [2, 5]],
    ['SCSS url() is not a comment', 'a.scss', 'a { background: url(//cdn/x.png); }\n// c', [2]],
    ['a regex after => is not a comment, the trailing one is', 'a.ts', 'const isRoot = (p) => /^\\/*$/.test(p);\nconst q = (s) => /"/.test(s); // why', [2]],
    ['division after a property named like a keyword', 'a.ts', 'const share = stats.new / stats.total; // share', [1]],
    ['a comment right after a number', 'a.ts', 'const a = 1// c', [1]],
    ['shell escapes outside quotes', 'a.sh', "echo It\\'s fine\necho 'see # here' # real", [2]],
    ['PHP only inside its tags, HTML comments outside', 'a.php', '<h1>Item #1</h1>\n<?php echo $x; // note\n?>\n<p>#2</p>\n<!-- html -->', [2, 5]],
    ['Ruby regex literals are not comments', 'a.rb', 'x = line =~ /^#/ # real\ny = s.split(/#{sep}/)', [1]],
    ['C++ raw strings are not comments', 'a.cpp', 'auto j = R"({"url": "https://x"})"; // real', [1]],
    ['JSX text that starts with // is not a comment', 'a.tsx', 'const A = () => <span>//</span>;', []],
    ['a comment right after => or a generic type is still found', 'a.tsx', 'const f = () =>// note\ntype A = Array<string>// note', [1, 2]],
  ];
  const opener = /^(\/\/|\/\*|#|--|<!--|<#|\{\/\*|=begin)/;
  for (const [label, file, source, lines] of cases) {
    const found = findComments(source, languageOf(file));
    expect(`comments: ${label}`, JSON.stringify(found.map((comment) => comment.start)) === JSON.stringify(lines) && found.every((comment) => opener.test(comment.text)));
  }
  expect('comments: tool directives are allowed', ['// eslint-disable-next-line no-x', '# type: ignore', '//go:build linux', '// @ts-expect-error', '<!-- eslint-disable-next-line vue/no-v-html -->', '<!-- svelte-ignore a11y-click -->', '// @vitest-environment jsdom'].every(isDirective));
  expect('comments: a generated marker only counts in a header comment', isGenerated('// Code generated by protoc. DO NOT EDIT.\npackage x') && !isGenerated('const banner = "DO NOT EDIT";\n// note'));
  expect('comments: a plain note is not a directive', !isDirective('// fetch the items first'));
  expect('comments: unknown file types are not scanned', languageOf('notes.md') === null && languageOf('data.json') === null);
  expect('comments: a script with no extension is read by its shebang', languageOf('kuba/githooks/pre-commit', '#!/bin/sh\n') === 'shell' && languageOf('bin/tool', '#!/usr/bin/env -S node --no-warnings\n') === 'js' && languageOf('Makefile', 'all:') === null);
}

function lintRules(expect: Expect) {
  const diff = [
    'diff --git a/apps/web/a.ts b/apps/web/a.ts',
    'index 1111111..2222222 100644',
    '--- a/apps/web/a.ts',
    '+++ b/apps/web/a.ts',
    '@@ -3,0 +4,2 @@',
    '+x',
    '+++count;',
    '@@ -10 +12 @@',
    '-a',
    '+b',
    'diff --git "a/sp\\303\\251cial.ts" "b/sp\\303\\251cial.ts"',
    'new file mode 100644',
    '--- /dev/null',
    '+++ "b/sp\\303\\251cial.ts"',
    '@@ -0,0 +1 @@',
    '+z',
  ].join('\n');
  const added = addedLines(diff);
  expect('diffs: added lines come from every hunk body, a ++ line stays content, quoted paths included', [...(added.get('apps/web/a.ts') ?? [])].join() === '4,5,12' && added.get('spécial.ts')?.has(1));
  const rules = { ...RULE_DEFAULTS, comments: false, bans: [{ pattern: '\\buseEffect\\(', files: ['apps/web/**'], message: 'derive state instead' }] };
  const source = 'useEffect(() => {});\nconst a = 1;\nuseEffect(() => {});';
  const found = checkSource({ file: 'apps/web/a.tsx', source, lines: new Set([3]), rules });
  expect('bans: only changed lines are checked', found.length === 1 && found[0]?.line === 3 && found[0]?.message === 'derive state instead');
  expect('bans: only the listed files are checked', checkSource({ file: 'apps/api/a.ts', source, lines: null, rules }).length === 0);
  const commented = checkSource({ file: 'a.ts', source: 'const a = 1;\n// why\n// eslint-disable-next-line\nconst b = 2;', lines: null, rules: RULE_DEFAULTS });
  expect('rules: comments are reported, directives are not', commented.length === 1 && commented[0]?.line === 2);
  expect('rules: generated files are skipped', checkSource({ file: 'a.ts', source: '// @generated\n// anything', lines: null, rules: RULE_DEFAULTS }).length === 0);
  const broken = configProblems({ ...loadConfig(KIT), rules: { ...RULE_DEFAULTS, bans: [{ pattern: '(', message: '' }] } });
  expect('config: a broken ban pattern and a missing message are reported', broken.some((problem) => problem.includes('pattern')) && broken.some((problem) => problem.includes('message')));
}

function configFiles(expect: Expect, folder: string) {
  const root = path.join(folder, 'config');
  fs.mkdirSync(path.join(root, 'kuba'), { recursive: true });
  const file = path.join(root, 'kuba', 'config.json');
  fs.writeFileSync(file, `\uFEFF${JSON.stringify({ check: 'npm test' })}`);
  expect('config: a file saved with a byte order mark still loads', loadConfig(root).check === 'npm test');
  fs.writeFileSync(file, '{ "check": "npm test", }');
  let message = '';
  try {
    loadConfig(root);
  } catch (error) {
    message = errorMessage(error);
  }
  expect('config: a broken kuba/config.json stops with a message that names it', message.includes('kuba/config.json is not valid JSON'));
}

function githubForks(expect: Expect, folder: string) {
  const database = path.join(folder, 'gh.json');
  const pull = (number: number, isCrossRepository: boolean) => ({ number, headRefName: 'web/1_x', state: 'OPEN', isCrossRepository, url: `https://github.com/team/hack/pull/${number}` });
  fs.writeFileSync(database, JSON.stringify({ me: 'me', issues: [], comments: [], events: [], merged: [], seq: 0, issueSeq: 2, prs: [pull(1, true), pull(2, false)] }));
  const saved = { KUBA_GH: process.env.KUBA_GH, KUBA_FAKE_DB: process.env.KUBA_FAKE_DB };
  Object.assign(process.env, { KUBA_GH: path.join(KIT, 'kuba', 'test', 'fake-gh.ts'), KUBA_FAKE_DB: database });
  try {
    const github = new GitHub({ cwd: folder });
    const own = github.pullRequestsFor('web/1_x')?.map((entry) => entry.number).join() === '2' && github.openPullRequestFor('web/1_x')?.number === 2;
    expect('github: a pull request from a fork never counts as the task branch', own && github.openPullRequests().length === 1);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function teammates(expect: Expect, folder: string) {
  const place = path.join(folder, 'invite');
  fs.mkdirSync(place, { recursive: true });
  execFileSync('git', ['init', '-q', place]);
  const database = path.join(place, 'gh.json');
  fs.writeFileSync(database, JSON.stringify({ me: 'me', seq: 0, collaborators: ['bob'] }));
  const kuba = (...args: string[]) => spawnSync(process.execPath, [path.join(KIT, 'kuba'), ...args], { cwd: place, encoding: 'utf8', env: { ...process.env, KUBA_GH: path.join(KIT, 'kuba', 'test', 'fake-gh.ts'), KUBA_FAKE_DB: database } });
  const invited = kuba('invite', 'alice', 'bob', 'ghost');
  const out = `${invited.stdout}${invited.stderr}`;
  expect('invite: a new teammate gets one line that accepts, clones and joins', out.includes('gh api -X PATCH user/repository_invitations/1 && gh repo clone team/hack && cd hack && node kuba join'));
  expect('invite: someone with access already just clones and joins', out.includes('  gh repo clone team/hack && cd hack && node kuba join'));
  expect('invite: an unknown user is named and the command fails', out.includes('ghost: GitHub has no user named ghost') && invited.status === 1);
  const wrong = kuba('invite', 'not a name');
  expect('invite: a username GitHub would not allow is refused before any call', wrong.status !== 0 && wrong.stderr.includes('is not a GitHub username'));
  fs.writeFileSync(database, JSON.stringify({ me: 'me', seq: 0, template: true }));
  const fromTemplate = kuba('invite', '@carol');
  const project = path.join(folder, 'tsconfigs');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'tsconfig.json'), '{ "include": ["next-env.d.ts", "**/*.ts", "**/*.tsx"] }');
  fs.writeFileSync(path.join(project, 'tsconfig.app.json'), '{ "include": ["src"] }');
  fs.writeFileSync(path.join(project, 'tsconfig.node.json'), '{ "exclude": ["node_modules", "kuba"] }');
  expect('setup: a root tsconfig that would type check the kit is named, one that stays out is not', tsconfigsReachingKit(project).join() === 'tsconfig.json');
  expect('invite: run in the template, it refuses and says to invite from the team repo', fromTemplate.status === 1 && fromTemplate.stderr.includes('is the template'));
}

function shipping(expect: Expect, folder: string) {
  const place = path.join(folder, 'ship');
  fs.mkdirSync(place);
  const { repo, git } = makeRepository(place);
  const gitIn = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore' });
  const revision = (ref: string) => execFileSync('git', ['rev-parse', ref], { cwd: repo, encoding: 'utf8' }).trim();
  const ship = () => spawnSync(process.execPath, [path.join(repo, 'kuba', 'kuba.ts'), 'ship', '--skip-check'], { cwd: repo, encoding: 'utf8', env: { ...process.env, KUBA_GH: path.join(KIT, 'kuba', 'test', 'noop.ts') } });
  const shared = path.join('apps', 'web', 'shared.ts');
  git(['checkout', '-q', '-b', 'web/5_shared']);
  fs.writeFileSync(path.join(repo, shared), 'export const owner = "branch";\n');
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'feat(web): shared (#5)']);
  git(['push', '-q', '-u', 'origin', 'web/5_shared']);
  const other = path.join(place, 'other');
  execFileSync('git', ['clone', '-q', path.join(place, 'origin.git'), other], { stdio: 'ignore' });
  gitIn(other, ['config', 'user.email', 'teammate@example.com']);
  gitIn(other, ['config', 'user.name', 'teammate']);
  fs.writeFileSync(path.join(other, shared), 'export const owner = "main";\n');
  gitIn(other, ['add', '-A']);
  gitIn(other, ['commit', '-q', '-m', 'feat(web): main takes it']);
  gitIn(other, ['push', '-q', 'origin', 'main']);
  git(['fetch', '-q', 'origin']);
  spawnSync('git', ['rebase', 'origin/main'], { cwd: repo, stdio: 'ignore' });
  fs.writeFileSync(path.join(repo, shared), 'export const owner = "both";\n');
  git(['add', shared]);
  git(['-c', 'core.editor=true', 'rebase', '--continue']);
  const rebased = ship();
  expect('ship: after a rebase on main it pushes the rebased branch, not main replayed onto the old push', rebased.status === 0 && !rebased.stdout.includes('CONFLICT') && revision('origin/web/5_shared') === revision('HEAD'));
  gitIn(other, ['fetch', '-q', 'origin']);
  gitIn(other, ['checkout', '-q', '-b', 'web/5_shared', 'origin/web/5_shared']);
  fs.writeFileSync(path.join(other, 'apps', 'web', 'teammate.ts'), 'export const teammate = 1;\n');
  gitIn(other, ['add', '-A']);
  gitIn(other, ['commit', '-q', '-m', 'feat(web): teammate (#5)']);
  gitIn(other, ['push', '-q', 'origin', 'web/5_shared']);
  fs.writeFileSync(path.join(repo, 'apps', 'web', 'mine.ts'), 'export const mine = 1;\n');
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'feat(web): mine (#5)']);
  const joined = ship();
  const pushedFiles = execFileSync('git', ['ls-tree', '-r', '--name-only', 'origin/web/5_shared'], { cwd: repo, encoding: 'utf8' });
  expect('ship: work a teammate pushed to the same branch is kept, not overwritten', joined.status === 0 && pushedFiles.includes('apps/web/teammate.ts') && pushedFiles.includes('apps/web/mine.ts'));
  const before = revision('HEAD');
  const minuteAgo = Math.floor(Date.now() / 1000) - 60;
  const gitAt = (second: number, args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore', env: { ...process.env, GIT_COMMITTER_DATE: `${minuteAgo + second} +0000` } });
  fs.writeFileSync(path.join(repo, 'review-scratch.txt'), 'left behind\n');
  git(['add', '-A']);
  gitAt(0, ['commit', '-q', '-m', 'wip: checkpoint (#5)']);
  gitAt(20, ['push', '-q', 'origin', 'web/5_shared']);
  gitAt(10, ['reset', '-q', '--hard', before]);
  const undone = ship();
  const shippedFiles = execFileSync('git', ['ls-tree', '-r', '--name-only', 'origin/web/5_shared'], { cwd: repo, encoding: 'utf8' });
  expect('ship: a pushed checkpoint this branch has since undone is replaced, not a reason to refuse the push', undone.status === 0 && revision('origin/web/5_shared') === revision('HEAD') && !shippedFiles.includes('review-scratch.txt'));
}

function conflictPrompts(expect: Expect) {
  const prompt = conflictPrompt('CONFLICT rebasing on origin/web/5_x:\napps/web/a.ts', 'origin/web/5_x');
  expect('builder: a conflict prompt names the ref that conflicted', prompt.includes('git rebase --autostash origin/web/5_x') && !prompt.includes('origin/main'));
}

function builderSteps(expect: Expect, folder: string) {
  const place = path.join(folder, 'steps');
  fs.mkdirSync(place);
  const { repo } = makeRepository(place);
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const steps: string[] = [];
  const stub = {
    head: () => head,
    github: { rerunFailed: () => steps.push('rerun') && { ok: true, err: '' } },
    block: (_task: Task, why: string) => steps.push(`block: ${why}`),
    save: () => steps.push('save'),
    ship: () => steps.push('ship'),
  };
  const advance = () => {
    steps.length = 0;
    const print = console.log;
    console.log = () => {};
    try {
      Builder.prototype.advance.call(stub as unknown as Builder, { key: 'web_5', issue: 5, lane: 'web', stage: 'cifix', worktree: repo, branch: 'web/5_x', ciHead: head, ciSha: 'abc' }, {} as RunOutcome);
    } finally {
      console.log = print;
    }
    return steps.join(' | ');
  };
  expect('builder: a CI fix that changed nothing reruns the failed checks', advance() === 'rerun | save');
  const limit = (workerMemoryGB: number, workers = 3) => Builder.prototype.workerLimit.call({ settings: { workers, workerMemoryGB } } as unknown as Builder);
  expect('builder: workers never outgrow the memory of the machine, and 0 turns that limit off', limit(0) === 3 && limit(1_000_000) === 1);
  expect('builder: a setting that is not a number never lifts the worker limit', limit(Number.NaN) === 3 && limit(2, Number.NaN) === 0 && limit(2, 0) === 0);
  const logs = path.join(place, 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const old = new Date(Date.now() - 4 * 24 * 3600e3);
  const written = Array.from({ length: 64 }, (_, index) => {
    const file = path.join(logs, `web_${index}-build-${index}.log`);
    fs.writeFileSync(file, 'x');
    fs.writeFileSync(`${file}.exit`, '{}');
    const at = index < 2 ? old : new Date(Date.now() - index * 1000);
    fs.utimesSync(file, at, at);
    return file;
  });
  const running = written[0] ?? '';
  const removed = pruneLogs(logs, new Set([running]));
  const left = fs.readdirSync(logs).filter((name) => name.endsWith('.log'));
  expect('builder: old worker logs are pruned with their exit records, never the log of a running worker', removed === 3 && left.length === 61 && fs.existsSync(running) && !fs.existsSync(`${written[1]}.exit`));
  const note = path.join(repo, '.kuba', 'blocked.md');
  fs.mkdirSync(path.dirname(note), { recursive: true });
  fs.writeFileSync(note, 'CI needs a secret nobody has added yet.');
  expect('builder: a blocked note from a CI fix parks the issue instead of rerunning', advance().startsWith('block: ') && steps[0]?.includes('needs a secret') && !fs.existsSync(note));
  fs.writeFileSync(path.join(repo, 'apps', 'web', 'fix.ts'), 'export const fixed = 1;\n');
  expect('builder: a CI fix left uncommitted is shipped, not rerun', advance() === 'ship');
}

function launching(expect: Expect) {
  expect('windows: a JSON argument survives cmd.exe and a batch file', batchCommandLine('x.cmd', ['{"type":"object","required":["ready"]}']) === '"x.cmd" "{""type"":""object"",""required"":[""ready""]}"');
  expect('windows: shell operators stay inside quotes', batchCommandLine('x.cmd', ['say "hi" & bye']) === '"x.cmd" "say ""hi"" & bye"');
  expect('windows: percent signs cannot expand variables', batchCommandLine('x.cmd', ['100%']) === '"x.cmd" "100%%cd:~,%"');
  expect('windows: a trailing backslash cannot escape the closing quote', batchCommandLine('x.cmd', ['C:\\dir\\']) === '"x.cmd" "C:\\dir\\\\"');
  expect('windows: the batch file path is normalized and quoted', batchCommandLine('C:/Program Files/nodejs/claude.cmd', []) === '"C:\\Program Files\\nodejs\\claude.cmd"');
  let refused = false;
  try {
    batchCommandLine('x.cmd', ['a\nb']);
  } catch {
    refused = true;
  }
  expect('windows: line breaks are refused instead of running as a second command', refused);
  expect('versions compare by number, not text', versionAtLeast('2.1.345', '2.1.259') && !versionAtLeast('2.1.99', '2.1.259') && versionAtLeast('2.31.0', '2.31'));
}

function batchRoundTrip(expect: Expect, folder: string) {
  if (!IS_WINDOWS) return;
  const dir = path.join(folder, 'batch');
  fs.mkdirSync(dir, { recursive: true });
  const script = path.join(dir, 'echo.mjs');
  const batch = path.join(dir, 'echo args.cmd');
  fs.writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n');
  fs.writeFileSync(batch, `@"${process.execPath}" "${script}" %*\r\n`);
  const args = ['{"type":"object","required":["ready"]}', 'say "hi" & bye', '100%', '%PATH%', 'C:\\dir\\', 'a b', '^caret|pipe<>', '!bang!', ''];
  const spec = launchSpec(batch, args);
  const result = run(spec.command, spec.args, { verbatim: spec.verbatim });
  expect('windows: every argument reaches a .cmd program exactly as sent', result.ok && result.out === JSON.stringify(args));
}

function metadata(expect: Expect) {
  const block = { feature: 'F3', lane: 'web', priority: 0, depends: [12, 14], paths: ['apps/web/**'], kind: 'build' };
  const parsed = parseTaskBlock(formatTaskBlock(block));
  expect('issue metadata survives a round trip', JSON.stringify(parsed) === JSON.stringify(block));
  expect('a written "Depends on #12, #14" line counts too', parseTaskBlock('Depends on #12, #14').depends.join() === '12,14');
  expect('dependencies listed under a "Depends on" heading count', parseTaskBlock('## Depends on\n\n#7, #9\n\n## Acceptance steps\n\n1. x').depends.join() === '7,9');
  expect('a numbered step after a dependency is not a dependency', parseTaskBlock('Depends on #12\n\n1. do it\n2. check').depends.join() === '12');
  const commands = [...COMMANDS.values()];
  expect('every command has a usage line, a summary and a handler', commands.every((command) => command.usage.startsWith(command.name) && command.summary && typeof command.run === 'function'));
}

function specGates(expect: Expect, folder: string) {
  const root = path.join(folder, 'spec');
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  const lanes = ['web', 'api', 'integrator'];
  const write = (file: string, value: unknown) => fs.writeFileSync(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value));
  const board = { id: 'F1', title: 'Board', lane: 'web', acceptance: ['the count drops a second after a take'], tests: ['count.test.ts'] };
  const buyer = { id: 'F2', title: 'Buyer', lane: 'api', acceptance: ['a cart fills at the supplier'], tests: [] };
  expect('grill gate: with nothing written the plan cannot start', specProblems(root, lanes).some((problem) => problem.includes('docs/SPEC.md is missing')));
  write('docs/SPEC.md', '# SPEC\n\n## Open questions\n\n* Which two retailers pass the supplier test?\n\n## Decided later\n\n* The logo: Miller picks it by Saturday noon.\n');
  write('docs/features.json', { features: [board, buyer] });
  const blocked = specProblems(root, lanes);
  expect('grill gate: an open question blocks the plan, a decision assigned for later does not', blocked.some((problem) => problem.includes('Which two retailers')) && !blocked.some((problem) => problem.includes('logo')));
  expect('grill gate: a feature with no tests to prove it blocks the plan', blocked.some((problem) => problem.startsWith('F2') && problem.includes('tests')));
  write('docs/SPEC.md', '# SPEC\n\n## Open questions\n\nNone.\n');
  write('docs/features.json', [board, { ...buyer, tests: ['cart.test.ts'] }]);
  expect('grill gate: a finished grill lets the plan start', specProblems(root, lanes).length === 0);
  expect('build gate: a feature with no task blocks the build', uncoveredFeatures(loadFeatures(root), [{ body: formatTaskBlock({ feature: 'F1', lane: 'web' }) }]).join() === 'F2');
  expect('build gate: no answer from GitHub blocks the build instead of passing it', readinessProblems('build', { root, lanes, issues: () => null }).length === 1);
  expect('build gate: numeric feature ids match their tasks', uncoveredFeatures([{ id: 1 }], [{ body: formatTaskBlock({ feature: 1, lane: 'web' }) }]).length === 0);
  const questions = openQuestions('### Open questions:\n\n- [x] Logo: settled\n- [ ] Which store?\n* None yet.\n\n```\n# not a heading\n```\n- Payment provider?\n## Next\n- not a question');
  expect('grill gate: open questions read right through checkboxes, placeholders, code blocks and heading levels', questions.join('|') === 'Which store?|Payment provider?');
}

function makeRepository(folder: string): { repo: string; git: (args: string[]) => void } {
  const git = (args: string[], cwd?: string) => {
    execFileSync('git', args, { cwd, stdio: 'ignore' });
  };
  const origin = path.join(folder, 'origin.git');
  const repo = path.join(folder, 'repo');
  git(['init', '-q', '--bare', '-b', 'main', origin], folder);
  git(['init', '-q', '-b', 'main', repo], folder);
  git(['config', 'user.email', 'selftest@example.com'], repo);
  git(['config', 'user.name', 'selftest'], repo);
  copyTree(path.join(KIT, 'kuba'), path.join(repo, 'kuba'));
  fs.copyFileSync(path.join(KIT, 'kuba', 'test', 'fixture-lanes.json'), path.join(repo, 'kuba', 'lanes.json'));
  fs.writeFileSync(path.join(repo, 'kuba', 'config.json'), JSON.stringify({ setup: '', check: '', quickCheck: '', format: '', dev: '', builder: { checkpointMinutes: 0 }, rules: {} }));
  fs.mkdirSync(path.join(repo, 'apps', 'web'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'apps', 'web', 'legacy.ts'), '// an old comment from before the rules\nexport const legacy = 1;\n');
  fs.writeFileSync(path.join(repo, 'apps', 'web', 'mixed.ts'), 'export const a = 1;\n// legacy note\nexport const b = 2;\nexport const c = 3;\n');
  fs.mkdirSync(path.join(repo, 'contracts'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'contracts', 'types.ts'), 'export type Item = { id: string };\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.kuba/\n');
  git(['config', 'diff.mnemonicPrefix', 'true'], repo);
  git(['config', 'diff.interHunkContext', '3'], repo);
  git(['add', '.'], repo);
  git(['commit', '-q', '-m', 'init'], repo);
  git(['remote', 'add', 'origin', origin], repo);
  git(['push', '-q', '-u', 'origin', 'main'], repo);
  git(['remote', 'set-head', 'origin', 'main'], repo);
  return { repo, git: (args: string[]) => git(args, repo) };
}

function hooks(expect: Expect, folder: string) {
  const { repo, git } = makeRepository(folder);
  const hook = (name: string, payload: object, env: NodeJS.ProcessEnv = {}) => {
    const result = spawnSync(process.execPath, [path.join(KIT, 'kuba', 'hooks', name)], {
      input: JSON.stringify(payload),
      encoding: 'utf8',
      cwd: repo,
      env: { ...process.env, KUBA_LANE: '', KUBA_ISSUE: '', KUBA_WORKER: '', ...env },
    });
    const out = (result.stdout ?? '').trim();
    return { code: result.status, denied: out.includes('"deny"'), out, err: result.stderr ?? '' };
  };
  const edit = (file: string) => ({ tool_name: 'Edit', cwd: repo, tool_input: { file_path: path.join(repo, file) } });
  const bash = (command: string) => ({ tool_name: 'Bash', cwd: repo, tool_input: { command } });
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  const kuba = (...args: string[]) => spawnSync(process.execPath, [path.join(repo, 'kuba', 'kuba.ts'), ...args], { cwd: repo, encoding: 'utf8' });

  expect('lane guard: edits on the default branch are blocked', hook('lane_guard.ts', edit('apps/web/page.tsx')).denied);
  expect('lane guard: the integrator may edit on the default branch', !hook('lane_guard.ts', edit('contracts/api.ts'), { KUBA_LANE: 'integrator' }).denied);
  expect('git guard: a commit on the default branch is blocked', hook('git_guard.ts', bash('git add . && git commit -m x')).denied);

  git(['checkout', '-q', '-b', 'web/12_login_form']);
  const mainCopy = path.join(folder, 'main-copy');
  git(['worktree', 'add', '-q', mainCopy, 'main']);
  const forward = (file: string) => file.split(path.sep).join('/');
  expect('lane guard: web may edit apps/web and shared files', !hook('lane_guard.ts', edit('apps/web/page.tsx')).denied && !hook('lane_guard.ts', edit('docs/DECISIONS.md')).denied);
  expect('lane guard: web may not edit apps/api or contracts', hook('lane_guard.ts', edit('apps/api/route.ts')).denied && hook('lane_guard.ts', edit('contracts/api.ts')).denied);
  expect('lane guard: files outside the repo are ignored', !hook('lane_guard.ts', { tool_name: 'Write', cwd: repo, tool_input: { file_path: path.join(os.tmpdir(), 'scratch.txt') } }).denied);
  git(['checkout', '-q', '--detach']);
  const rebaseState = path.join(repo, '.git', 'rebase-merge');
  fs.mkdirSync(rebaseState, { recursive: true });
  fs.writeFileSync(path.join(rebaseState, 'head-name'), 'refs/heads/web/12_login_form\n');
  expect('lane guard: during a rebase the lane still comes from the branch being rebased', !hook('lane_guard.ts', edit('apps/web/page.tsx')).denied && hook('lane_guard.ts', edit('apps/api/route.ts')).denied);
  fs.rmSync(rebaseState, { recursive: true, force: true });
  git(['checkout', '-q', 'web/12_login_form']);
  const allowed = [
    'git commit -m "feat(web): login (#12)"',
    'git commit -m "docs: never git push --force; a & b (#12)"',
    'git push -u origin HEAD',
    'git push --force-with-lease',
    'gh pr merge --auto --squash',
    'git checkout --ours package-lock.json',
    'git restore --staged .',
    'git restore -S .',
    'git clean -n',
    'git clean -nd',
    'git config --get core.hooksPath',
    "cat <<'EOF' > notes.md\ngit push --force\nEOF",
    'git commit -uno -m x',
    "git status # it's only a comment",
    `(cd "${forward(mainCopy)}" && git log -1); git commit -m "feat(web): x (#12)"`,
    'node kuba release 12',
    "gh pr create --title \"fix(kit): bash guard\" --body \"$(cat <<'EOF'\n## Summary\n* Blocks `git push --force` (#12)\nEOF\n)\"",
    'npm test',
  ];
  for (const command of allowed) expect(`git guard allows: ${JSON.stringify(command)}`, !hook('git_guard.ts', bash(command)).denied);
  const blocked = [
    'git push --force origin web/12_login_form',
    'git push -uf origin HEAD',
    'git push origin +HEAD',
    'git push origin HEAD:main',
    'git fetch && git reset --hard origin/main',
    'git rebase -i origin/main',
    'git commit --no-verify -m x',
    'git -c core.hooksPath=/dev/null commit -m x',
    'gh pr merge 12 --admin --squash',
    'git checkout .',
    'git restore .',
    'git stash clear',
    'git clean -fd',
    'git worktree remove ../x',
    'git branch -D web/12_login_form',
    'git push "--force" origin HEAD',
    'git push --forc\\e origin HEAD',
    'git push \\\n  --force origin HEAD',
    'git push --forc origin HEAD',
    'git push -f --force-with-lease',
    'git push --all origin',
    'git push --prune origin',
    'git push origin :web/12_login_form',
    'git push origin HEAD:refs/heads/main',
    'git commit -nm x',
    'git commit --no-verif -m x',
    'HUSKY=0 git commit -m x',
    'git config core.hooksPath /dev/null',
    'gh api -X PUT repos/team/hack/pulls/12/merge',
    'bash -c "git push --force"',
    'echo "$(git reset --hard)"',
    'cat <<EOF\n$(git reset --hard)\nEOF',
    'git commit -F - <<< "msg"\ngit push --force',
    'git checkout -- ./',
    'git reset --har',
    '"C:\\Program Files\\Git\\cmd\\git.exe" push --force',
    `git -C "${forward(mainCopy)}" commit -m x`,
    `cd "${forward(mainCopy)}" && git commit -m x`,
    `cd "${forward(mainCopy)}" && git commit -C HEAD`,
    "# Don't forget\ngit push --force origin HEAD",
    "git status # it's fine\ngit push -f",
    "bash <<'EOF'\ngit push --force origin HEAD\nEOF",
    "cat <<'EOF' | bash\ngit clean -fdx\nEOF",
    "bash -c \"$(cat <<'EOF'\ngit push --force origin HEAD\nEOF\n)\"",
    'HOOKS=/dev/null git --config-env core.hooksPath=HOOKS commit -m x',
    'node kuba done 12 --force',
    'node kuba/kuba.ts done 12',
    'node kuba/index.js done 12',
    'node kuba/ done 12',
    'node --no-warnings kuba done 12',
    'echo $(date)#x && git push --force',
    'git status # note \\\ngit push --force',
    "echo \"$(bash <<'EOF'\ngit push --force\nEOF\n)\"",
  ];
  for (const command of blocked) expect(`git guard blocks: ${JSON.stringify(command)}`, hook('git_guard.ts', bash(command)).denied);
  const powershell = (command: string) => ({ tool_name: 'PowerShell', cwd: repo, tool_input: { command } });
  const shells = !hook('git_guard.ts', powershell('git commit -m "fix C:\\code\\app (#12)"')).denied
    && ['git push `\n  --force origin HEAD', '& "C:\\Program Files\\Git\\cmd\\git.exe" push --force', 'pwsh -Command "git reset --hard"'].every((command) => hook('git_guard.ts', powershell(command)).denied);
  expect('git guard reads PowerShell: backslash paths, backtick line breaks, the call operator and pwsh -Command', shells);
  expect('git guard reads PowerShell comments and stops node kuba done there too', hook('git_guard.ts', powershell("# it's fine\ngit push -f")).denied && hook('git_guard.ts', powershell('<# note #> git push --force')).denied && hook('git_guard.ts', powershell('node kuba done 12 --force')).denied);
  expect('git guard: in PowerShell a folder change inside parentheses still counts', hook('git_guard.ts', powershell(`(cd "${forward(mainCopy)}"); git commit -m x`)).denied);
  const fromMain = (command: string) => hook('git_guard.ts', { tool_name: 'Bash', cwd: mainCopy, tool_input: { command } }).denied;
  expect('git guard keeps checking the current folder when a cd target is unknown', fromMain('cd "$(git rev-parse --show-toplevel)" && git commit -m x') && fromMain('cd $PWD && git push -u origin HEAD'));
  expect('git guard follows a cd into a folder the same command creates', !fromMain('git worktree add ../wt -b web/3_x origin/main && cd ../wt && git commit --allow-empty -m "start (#3)"'));

  const brief = hook('session_brief.ts', { cwd: repo, hook_event_name: 'SessionStart' });
  expect('session brief: names the lane and the code rules', brief.code === 0 && brief.out.includes('Lane: web') && brief.out.includes('write no comments'));
  expect('stop check: nothing changed means no block', hook('stop_check.ts', { cwd: repo, stop_hook_active: false }).code === 0);
  write('apps/web/legacy.ts', '// an old comment from before the rules\nexport const legacy = 1;\nexport const fresh = 2;\n');
  expect('lint: an old comment on an untouched line is not reported', lintRepository(repo, { base: 'origin/main' }).violations.length === 0);
  write('apps/web/mixed.ts', 'export const a = 10;\n// legacy note\nexport const b = 2;\n// a new note\nexport const c = 3;\n');
  const mixed = lintRepository(repo, { base: 'origin/main' }).violations.filter((violation) => violation.file === 'apps/web/mixed.ts');
  expect('lint: in an edited file only the new comment is reported, under unusual git diff settings too', mixed.length === 1 && mixed[0]?.line === 4);
  write('apps/web/mixed.ts', 'export const a = 1;\n// legacy note\nexport const b = 2;\nexport const c = 3;\n');
  write('apps/web/page.ts', 'export const page = 1;\n// explain the page\n');
  const stopped = hook('stop_check.ts', { cwd: repo, stop_hook_active: false });
  expect('stop check: a comment in new code keeps the agent working', stopped.code === 2 && stopped.err.includes('apps/web/page.ts') && stopped.err.includes('comment'));
  expect('stop check: never blocks twice in a row', hook('stop_check.ts', { cwd: repo, stop_hook_active: true }).code === 0);
  const flagged = hook('after_edit.ts', { tool_name: 'Write', cwd: repo, tool_input: { file_path: path.join(repo, 'apps/web/page.ts') } });
  expect('after edit: a new comment is reported to the agent right away', flagged.code === 2 && flagged.err.includes('explain the page'));
  write('apps/web/page.ts', 'export const page = 1;\n');
  expect('after edit: clean code passes', hook('after_edit.ts', { tool_name: 'Write', cwd: repo, tool_input: { file_path: path.join(repo, 'apps/web/page.ts') } }).code === 0);
  expect('stop check: passes once the comment is gone', hook('stop_check.ts', { cwd: repo, stop_hook_active: false }).code === 0);

  write('apps/web/caf\u00e9.ts', 'export const cafe = 1;\n');
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'feat(web): page (#12)']);
  expect('lane check: a branch that stays in its lane passes, accented file names included', kuba('lanecheck', 'origin/main', 'web/12_login_form').status === 0);
  git(['mv', 'contracts/types.ts', 'apps/web/types.ts']);
  git(['commit', '-q', '-m', 'refactor(web): move types (#12)']);
  expect('lane check: moving a file out of another lane counts as touching that lane', kuba('lanecheck', 'origin/main', 'web/12_login_form').status === 1);
  git(['reset', '-q', '--hard', 'HEAD~1']);
  write('apps/api/route.ts', 'export const route = 1;\n');
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'feat(web): route (#12)']);
  expect('lane check: a branch that leaves its lane fails', kuba('lanecheck', 'origin/main', 'web/12_login_form').status === 1);
  expect('kuba lint: exits 1 on a violation and 0 when clean', kuba('lint', 'origin/main').status === 0 && (write('apps/web/note.ts', '// x\n'), kuba('lint', 'origin/main').status === 1));

  const planFile = path.join(repo, '.kuba', 'plan.json');
  const applyPlan = (tasks: object[]) => {
    fs.mkdirSync(path.dirname(planFile), { recursive: true });
    fs.writeFileSync(planFile, JSON.stringify({ tasks }));
    const result = kuba('plan', 'apply', planFile);
    return { code: result.status, text: `${result.stdout}${result.stderr}` };
  };
  const phase = kuba('phase', 'plan');
  expect('phase plan: refuses until the grill has written the spec', phase.status === 1 && `${phase.stdout}${phase.stderr}`.includes('docs/SPEC.md is missing'));
  const taskTree = path.join(folder, 'task-tree');
  git(['worktree', 'add', '-q', '-b', 'web/13_spec', taskTree]);
  fs.mkdirSync(path.join(taskTree, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(taskTree, 'docs', 'SPEC.md'), '# SPEC\n\n## Open questions\n\n* Which store?\n');
  const fromTree = spawnSync(process.execPath, [path.join(taskTree, 'kuba', 'kuba.ts'), 'phase', 'plan'], { cwd: taskTree, encoding: 'utf8' });
  expect("phase plan: run from a task worktree, it reads that worktree's spec", fromTree.status === 1 && `${fromTree.stdout}${fromTree.stderr}`.includes('Which store?'));
  fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'features.json'), JSON.stringify([{ id: 'F1', title: 'Home', lane: 'web', acceptance: ['opens'], tests: ['home.test.ts'] }]));
  const unknownFeature = applyPlan([{ id: 'T1', title: 'Home', lane: 'web', feature: 'F9' }]);
  expect('plan apply: a task naming a feature that is not in docs/features.json stops the plan', unknownFeature.code === 1 && unknownFeature.text.includes('F9'));
  const missing = applyPlan([{ id: 'T1', title: 'Home', lane: 'web', depends: ['T9'] }]);
  expect('plan apply: a dependency on a task that does not exist stops the whole plan', missing.code === 1 && missing.text.includes('"T9"'));
  const cycle = applyPlan([{ id: 'T1', title: 'Home', lane: 'web', depends: ['T2'] }, { id: 'T2', title: 'API', lane: 'api', depends: ['T1'] }]);
  expect('plan apply: a dependency cycle stops the whole plan', cycle.code === 1 && cycle.text.includes('dependency cycle'));
  const malformed = applyPlan([{ id: 'T1', title: 'Home', lane: 'web', depends: 3, paths: 'apps/web/**' }]);
  expect('plan apply: a task with the wrong shape stops the plan before any issue exists', malformed.code === 1 && malformed.text.includes('depends must be a list') && malformed.text.includes('paths must be a list of text'));

  const beat = hook('heartbeat.ts', { cwd: repo, hook_event_name: 'PostToolUse' }, { KUBA_GH: path.join(KIT, 'kuba', 'test', 'noop.ts') });
  expect('heartbeat: returns at once and records the beat', beat.code === 0 && fs.existsSync(path.join(repo, '.kuba', 'hb', '12.json')));
  const failure = hook('stop_failure.ts', { cwd: repo, hook_event_name: 'StopFailure', error: 'rate_limit', session_id: 's1' }, { KUBA_WORKER: 'builder' });
  expect('stop failure: records the limit event', failure.code === 0 && fs.readdirSync(path.join(repo, '.kuba', 'events')).length === 1);
  const heartbeatCommand = () => spawnSync(process.execPath, [path.join(repo, 'kuba', 'kuba.ts'), 'heartbeat', '--issue', '12', '--checkpoint'], { cwd: repo, encoding: 'utf8', env: { ...process.env, KUBA_GH: path.join(KIT, 'kuba', 'test', 'noop.ts') } });
  const pending = () => execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }).includes('held.ts');
  write('apps/web/held.ts', 'export const held = 1;\n');
  fs.writeFileSync(path.join(repo, '.kuba', 'hb', '12.hold'), String(Date.now()));
  const heldBeat = heartbeatCommand();
  const waited = pending();
  fs.rmSync(path.join(repo, '.kuba', 'hb', '12.hold'));
  heartbeatCommand();
  expect('checkpoints wait while the builder reviews or ships the task, then carry on', heldBeat.status === 0 && waited && !pending());
  write('.env', 'TOKEN=x\n');
  write('apps/web/done.ts', 'export const done = 1;\n');
  const saved = commitAll(repo, 'feat(web): done (#12)');
  const tracked = execFileSync('git', ['ls-files'], { cwd: repo, encoding: 'utf8' }).split('\n');
  expect('commit all: a likely secret such as .env is left out and named', saved.committed && saved.leftOut.includes('.env') && !tracked.includes('.env') && tracked.includes('apps/web/done.ts'));
}

function codeFiles(folder: string): string[] {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) return entry.name === 'worktrees' || entry.name === 'node_modules' ? [] : codeFiles(full);
    return languageOf(entry.name) ? [full] : [];
  });
}

function kitHygiene(expect: Expect) {
  const githooks = fs.readdirSync(path.join(KIT, 'kuba', 'githooks')).map((name) => path.join(KIT, 'kuba', 'githooks', name));
  const files = [...codeFiles(path.join(KIT, 'kuba')), ...codeFiles(path.join(KIT, '.claude')), ...githooks];
  const { rules } = loadConfig(KIT);
  const found = files.flatMap((file) => checkSource({ file: path.relative(KIT, file), source: fs.readFileSync(file, 'utf8'), lines: null, rules }));
  const first = found[0] ? `: ${found[0].file} line ${found[0].line}` : '';
  expect(`the kit's own code has no comments (${files.length} files checked)${first}`, files.length > 30 && found.length === 0);
  expect("the kit's config and lanes are valid", configProblems(loadConfig(KIT), loadLanes(KIT)).length === 0);
}

async function removeWhenUnlocked(folder: string): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      fs.rmSync(folder, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

const SECTIONS = [globsAndLanes, scheduling, runSummaries, agentAdapters, attribution, gitGuards, reviewUndo, commentScanner, lintRules, launching, batchRoundTrip, metadata, specGates, configFiles, githubForks, teammates, shipping, conflictPrompts, builderSteps, hooks, kitHygiene];

export async function runSelftest(): Promise<boolean> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kuba-selftest-'));
  let total = 0;
  let failures = 0;
  const expect: Expect = (label, passed) => {
    total += 1;
    if (!passed) failures += 1;
    console.log(`  ${passed ? 'ok  ' : 'FAIL'}  ${label}`);
  };
  try {
    for (const section of SECTIONS) section(expect, folder);
  } catch (error) {
    expect(`the self test ran without crashing (${errorMessage(error)})`, false);
  } finally {
    await removeWhenUnlocked(folder);
  }
  console.log(failures ? `\n${failures} of ${total} check(s) failed.` : `\nAll ${total} checks passed.`);
  return failures === 0;
}
