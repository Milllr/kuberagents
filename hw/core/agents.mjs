import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJSON } from './files.mjs';
import { findExecutable, launchSpec, run, versionAtLeast } from './proc.mjs';

export const PROMPT_FILE = '.hw/prompt.md';
export const SCHEMA_FILE = '.hw/verdict-schema.json';
export const READ_PROMPT_FILE = `Read the file ${PROMPT_FILE} in this folder and do exactly what it says.`;
const AMP_SETTINGS_FILE = '.hw/amp-settings.json';
const AIDER_HISTORY = '.hw/aider-chat.md';
const AIDER_INPUT = '.hw/aider-input.txt';
const TAIL_LINES = 25;

const STREAM_LIMIT = /usage limit|limit reached|limit will reset|hit your limit|out of usage|rate limit|quota exceeded|exceeded your current quota|insufficient_quota|resource_exhausted/i;
const STREAM_ACCOUNT = /not signed in|not logged in|authentication|invalid api key|\/login|oauth|account (is )?on hold|billing|credit balance|no auth type|set an auth method|could not be validated/i;
const PLAIN_LIMIT = /usage limit reached|you've hit your (usage )?limit|out of usage|quota exceeded|exceeded your current quota|insufficient_quota|limit will reset/i;
const PLAIN_ACCOUNT = /not logged in|not signed in|please (log|sign) ?in|invalid api key|api key (is )?(missing|invalid|not set)|no api key|unauthorized: |authentication failed|set an auth method/i;
const ACCOUNT_CODES = new Set(['authentication_failed', 'oauth_org_not_allowed', 'account_on_hold', 'billing_error', 'cloud_credential_error', 'model_not_found']);

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

function emptyRun() {
  return { events: 0, sessionId: null, done: false, ok: false, final: '', structured: null, error: null, code: null, retry: null, mode: null };
}

function jsonLines(text) {
  const events = [];
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      continue;
    }
  }
  if (events.length) return events;
  return jsonObjects(String(text ?? '')).filter((value) => value && typeof value === 'object' && !Array.isArray(value) && 'type' in value);
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => (typeof part === 'string' ? part : (part?.type === 'text' || part?.text) ? (part.text ?? '') : '')).join('');
}

function tail(text, lines = TAIL_LINES) {
  return String(text ?? '').replace(ANSI, '').trim().split('\n').slice(-lines).join('\n');
}

function parseClaudeStream(text) {
  const parsed = emptyRun();
  for (const event of jsonLines(text)) {
    parsed.events += 1;
    parsed.sessionId ??= event.session_id ?? null;
    if (event.type === 'system' && event.subtype === 'init') parsed.mode = event.permissionMode ?? parsed.mode;
    if (event.type === 'system' && event.subtype === 'api_retry') parsed.retry = event.error ?? parsed.retry;
    if (event.type === 'assistant' || event.type === 'user') parsed.retry = null;
    if (event.type === 'assistant') {
      const said = textOf(event.message?.content);
      if (said.trim()) parsed.final = said;
      if (typeof event.error === 'string') parsed.code = event.error;
    }
    if (event.type === 'result') {
      parsed.done = true;
      parsed.ok = !event.is_error;
      parsed.sessionId = event.session_id ?? parsed.sessionId;
      if (typeof event.result === 'string' && event.result.trim()) parsed.final = event.result;
      parsed.structured = event.structured_output ?? null;
      parsed.error = event.is_error ? String(event.result || event.error?.message || event.subtype || 'error') : null;
    }
  }
  return parsed;
}

function parseCodex(text) {
  const parsed = emptyRun();
  for (const event of jsonLines(text)) {
    parsed.events += 1;
    if (event.type === 'thread.started' || event.type === 'thread.resumed') parsed.sessionId = event.thread_id ?? parsed.sessionId;
    if (event.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') parsed.final = event.item.text;
    if (event.type === 'turn.completed') {
      parsed.done = true;
      parsed.ok = true;
      parsed.error = null;
    }
    if (event.type === 'turn.failed') {
      parsed.done = true;
      parsed.ok = false;
      parsed.error = String(event.error?.message ?? 'the turn failed');
    }
    if (event.type === 'error' && !parsed.ok) parsed.error = String(event.message ?? event.error?.message ?? 'error');
  }
  return parsed;
}

function parseGemini(text) {
  const parsed = emptyRun();
  let current = '';
  for (const event of jsonLines(text)) {
    parsed.events += 1;
    if (event.type === 'init') parsed.sessionId = event.session_id ?? parsed.sessionId;
    if (event.type === 'tool_use' || event.type === 'tool_result') current = '';
    if (event.type === 'message' && event.role === 'assistant') {
      current = event.delta ? `${current}${textOf(event.content)}` : textOf(event.content);
      if (current.trim()) parsed.final = current;
    }
    if (event.type === 'result') {
      parsed.done = true;
      parsed.ok = event.status === 'success';
      parsed.error = parsed.ok ? null : String(event.error?.message ?? event.status ?? 'error');
    }
  }
  return parsed;
}

function parseOpenCode(text) {
  const parsed = emptyRun();
  for (const event of jsonLines(text)) {
    parsed.events += 1;
    parsed.sessionId = event.sessionID ?? event.part?.sessionID ?? parsed.sessionId;
    if (event.type === 'text' && typeof event.part?.text === 'string' && event.part.text.trim()) parsed.final = event.part.text;
    if (event.type === 'step_finish' && event.part?.reason === 'stop') {
      parsed.done = true;
      parsed.ok = true;
    }
    if (event.type === 'error') {
      parsed.done = true;
      parsed.ok = false;
      parsed.error = String(event.error?.data?.message ?? event.error?.message ?? event.error?.name ?? 'error');
    }
  }
  return parsed;
}

function parseCopilot(text) {
  const parsed = emptyRun();
  for (const event of jsonLines(text)) {
    parsed.events += 1;
    const data = event.data ?? {};
    parsed.sessionId = data.sessionId ?? event.sessionId ?? parsed.sessionId;
    if (event.type === 'assistant.message' && typeof data.content === 'string' && data.content.trim()) parsed.final = data.content;
    if (event.type === 'session.error') parsed.error = String(data.message ?? 'error');
  }
  return parsed;
}

function parsePlain(text) {
  const parsed = emptyRun();
  const clean = String(text ?? '').replace(ANSI, '');
  parsed.events = clean.trim() ? 1 : 0;
  parsed.final = clean.trim();
  return parsed;
}

export const PARSERS = { claude: parseClaudeStream, codex: parseCodex, gemini: parseGemini, opencode: parseOpenCode, copilot: parseCopilot, plain: parsePlain };

const modelArgs = (flag, model) => (model ? [flag, model] : []);

function ampSettings(cwd) {
  const own = process.env.AMP_SETTINGS_FILE || path.join(os.homedir(), '.config', 'amp', 'settings.json');
  const merged = { ...readJSON(own, {}), 'amp.dangerouslyAllowAll': true, 'amp.git.commit.coauthor.enabled': false, 'amp.git.commit.ampThread.enabled': false };
  const file = path.join(cwd, AMP_SETTINGS_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(merged, null, 2));
  return AMP_SETTINGS_FILE;
}

const BUILT_IN = {
  claude: {
    name: 'Claude Code',
    bins: ['claude'],
    output: 'claude',
    minimum: '2.1.259',
    install: { win32: 'in PowerShell: irm https://claude.ai/install.ps1 | iex', other: 'curl -fsSL https://claude.ai/install.sh | bash' },
    prompt: 'stdin',
    sessions: 'reported',
    schema: 'claude',
    checksMode: true,
    hooks: true,
    env: { CLAUDE_CODE_RESUME_INTERRUPTED_TURN: '1' },
    args({ model, resume, mode, readOnly, schema }) {
      const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', mode, '--permission-prompts', 'none', ...modelArgs('--model', model)];
      if (resume) args.push('--resume', resume);
      if (schema) args.push('--json-schema', JSON.stringify(schema));
      if (readOnly) args.push('--disallowedTools', 'Edit,Write,NotebookEdit,Bash(git commit:*),Bash(git push:*)');
      return args;
    },
    interactive: ({ prompt, root, name }) => ({ cwd: root, args: ['--worktree', name, '--permission-mode', 'plan', prompt] }),
  },
  codex: {
    name: 'Codex',
    bins: ['codex'],
    output: 'codex',
    install: 'npm install -g @openai/codex',
    prompt: 'stdin',
    sessions: 'reported',
    schema: 'file',
    args({ model, resume, mode, schemaFile, gitDir }) {
      const shape = schemaFile ? ['--output-schema', schemaFile] : [];
      const network = ['-c', 'sandbox_workspace_write.network_access=true'];
      const bypass = mode === 'bypassPermissions' ? ['--dangerously-bypass-approvals-and-sandbox'] : [];
      if (resume) return ['exec', 'resume', resume, '--json', '--skip-git-repo-check', ...bypass, ...network, ...modelArgs('-m', model), ...shape, '-'];
      const sandbox = mode === 'auto' ? ['--approve-for-me'] : ['--sandbox', 'workspace-write'];
      const access = bypass.length ? bypass : [...sandbox, ...(gitDir ? ['--add-dir', gitDir] : [])];
      return ['exec', '--json', '--skip-git-repo-check', ...access, ...network, ...modelArgs('-m', model), ...shape, '-'];
    },
    interactive: ({ prompt, worktree }) => ({ cwd: worktree, args: [prompt] }),
  },
  gemini: {
    name: 'Gemini CLI',
    bins: ['gemini'],
    output: 'gemini',
    install: 'npm install -g @google/gemini-cli',
    prompt: 'stdin',
    sessions: 'reported',
    args: ({ model, resume }) => ['-p', 'Follow the instructions above.', '--output-format', 'stream-json', '--approval-mode', 'yolo', '--skip-trust', ...modelArgs('-m', model), ...(resume ? ['--resume', resume] : [])],
    interactive: ({ prompt, worktree }) => ({ cwd: worktree, args: ['--approval-mode', 'plan', '-i', prompt] }),
  },
  qwen: {
    name: 'Qwen Code',
    bins: ['qwen'],
    output: 'claude',
    install: 'npm install -g @qwen-code/qwen-code',
    prompt: 'stdin',
    sessions: 'reported',
    env: { QWEN_CODE_SUPPRESS_YOLO_WARNING: '1' },
    args({ model, resume, mode }) {
      const approval = { bypassPermissions: 'yolo', dontAsk: 'yolo', acceptEdits: 'auto-edit' }[mode] ?? 'auto';
      return ['--output-format', 'stream-json', '--approval-mode', approval, ...modelArgs('-m', model), ...(resume ? ['--resume', resume] : [])];
    },
    interactive: ({ prompt, worktree }) => ({ cwd: worktree, args: ['--approval-mode', 'plan', '-i', prompt] }),
  },
  copilot: {
    name: 'GitHub Copilot CLI',
    bins: ['copilot'],
    output: 'copilot',
    install: 'npm install -g @github/copilot',
    prompt: 'file',
    sessions: 'own',
    args: ({ model, session, resume }) => ['-p', READ_PROMPT_FILE, '--output-format', 'json', '--allow-all', '--no-ask-user', ...(resume ? [] : ['--trust-folder']), '--session-id', session, ...modelArgs('--model', model)],
    interactive: ({ prompt, worktree }) => ({ cwd: worktree, args: ['--plan', '-i', prompt] }),
  },
  cursor: {
    name: 'Cursor CLI',
    bins: ['cursor-agent'],
    output: 'claude',
    install: { win32: "in PowerShell: irm 'https://cursor.com/install?win32=true' | iex", other: 'curl https://cursor.com/install -fsS | bash' },
    prompt: 'file',
    sessions: 'reported',
    args: ({ model, resume }) => ['-p', '--output-format', 'stream-json', '--force', ...modelArgs('--model', model), ...(resume ? ['--resume', resume] : []), READ_PROMPT_FILE],
    interactive: ({ prompt, worktree }) => ({ cwd: worktree, args: ['--mode', 'plan', prompt] }),
  },
  grok: {
    name: 'Grok Build',
    bins: ['grok'],
    output: 'plain',
    install: { win32: 'in PowerShell: irm https://x.ai/cli/install.ps1 | iex', other: 'curl -fsSL https://x.ai/cli/install.sh | bash' },
    prompt: 'file',
    sessions: 'own',
    args: ({ model, session, resume }) => ['-p', READ_PROMPT_FILE, '--output-format', 'plain', '--always-approve', '--no-auto-update', ...modelArgs('-m', model), ...(resume ? ['--resume', session] : ['--session-id', session])],
    interactive: ({ prompt, worktree }) => ({ cwd: worktree, args: [prompt] }),
  },
  opencode: {
    name: 'OpenCode',
    bins: ['opencode'],
    output: 'opencode',
    install: 'npm install -g opencode-ai',
    prompt: 'file',
    sessions: 'reported',
    args: ({ model, resume }) => ['run', '--format', 'json', '--auto', ...modelArgs('-m', model), ...(resume ? ['--session', resume] : []), READ_PROMPT_FILE],
    interactive: ({ prompt, worktree }) => ({ cwd: worktree, args: ['--agent', 'plan', '--prompt', prompt] }),
  },
  amp: {
    name: 'Amp',
    bins: ['amp'],
    output: 'claude',
    install: 'npm install -g @sourcegraph/amp',
    prompt: 'stdin',
    sessions: 'reported',
    args: ({ model, resume, cwd }) => [...(resume ? ['threads', 'continue', resume] : []), '-x', '--stream-json', '--settings-file', ampSettings(cwd), ...modelArgs('--model', model)],
    interactive: ({ worktree }) => ({ cwd: worktree, args: [] }),
  },
  droid: {
    name: 'Factory Droid',
    bins: ['droid'],
    output: 'claude',
    install: { win32: 'in PowerShell: irm https://app.factory.ai/cli/windows | iex', other: 'curl -fsSL https://app.factory.ai/cli | sh' },
    prompt: 'file',
    sessions: 'reported',
    args: ({ model, resume, mode }) => ['exec', '-f', PROMPT_FILE, '--output-format', 'json', '--auto', mode === 'bypassPermissions' ? 'high' : 'medium', ...modelArgs('-m', model), ...(resume ? ['--session-id', resume] : [])],
    interactive: ({ worktree }) => ({ cwd: worktree, args: [] }),
  },
  goose: {
    name: 'Goose',
    bins: ['goose'],
    output: 'plain',
    install: { win32: 'see https://goose-docs.ai/docs/getting-started/installation', other: 'curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash' },
    prompt: 'stdin',
    sessions: 'own',
    env: { GOOSE_MODE: 'auto' },
    args: ({ model, session, resume }) => ['run', '-i', '-', '--name', session, ...(resume ? ['--resume'] : []), ...modelArgs('--model', model)],
    interactive: ({ worktree }) => ({ cwd: worktree, args: ['session'] }),
  },
  aider: {
    name: 'Aider',
    bins: ['aider'],
    output: 'plain',
    install: 'python -m pip install aider-install, then run aider-install',
    prompt: 'file',
    sessions: 'own',
    args: ({ model, resume }) => [
      '--message-file', PROMPT_FILE, '--yes-always', '--no-check-update', '--no-show-model-warnings', '--no-pretty', '--no-stream', '--no-gitignore',
      '--git-commit-verify', '--no-attribute-author', '--no-attribute-committer', '--no-attribute-co-authored-by', '--read', 'AGENTS.md',
      '--chat-history-file', AIDER_HISTORY, '--input-history-file', AIDER_INPUT, ...(resume ? ['--restore-chat-history'] : []), ...modelArgs('--model', model),
    ],
    interactive: ({ worktree }) => ({ cwd: worktree, args: ['--read', 'AGENTS.md', '--git-commit-verify', '--no-attribute-author', '--no-attribute-committer', '--no-attribute-co-authored-by'] }),
  },
};

export const BUILT_IN_AGENTS = Object.keys(BUILT_IN);
export const AGENT_OUTPUTS = Object.keys(PARSERS);

const fill = (list, values) => (list ?? []).map((entry) => String(entry).replace(/\{(prompt|promptFile|model|session)\}/g, (_, key) => values[key] ?? ''));

function customAgent(id, spec) {
  const placesPrompt = (spec.args ?? []).some((entry) => /\{prompt(File)?\}/.test(String(entry)));
  return {
    name: spec.name || id,
    bins: [spec.command],
    output: spec.output || 'plain',
    install: spec.install || `install ${spec.command} and put it on PATH`,
    prompt: placesPrompt ? 'file' : 'stdin',
    sessions: spec.resume?.length || spec.newSession?.length ? 'own' : 'none',
    custom: true,
    limit: spec.limit ? new RegExp(spec.limit, 'i') : null,
    account: spec.account ? new RegExp(spec.account, 'i') : null,
    args({ model, session, resume, readOnly }) {
      const values = { prompt: READ_PROMPT_FILE, promptFile: PROMPT_FILE, model, session };
      return [
        ...fill(spec.args, values),
        ...(model ? fill(spec.model, values) : []),
        ...(resume ? fill(spec.resume, values) : fill(spec.newSession, values)),
        ...(readOnly ? fill(spec.review, values) : []),
      ];
    },
    interactive: ({ prompt, worktree }) => ({ cwd: worktree, args: fill(spec.interactive, { prompt }) }),
  };
}

export function agentProblems(config) {
  const problems = [];
  const agents = config.agents ?? {};
  if (typeof agents !== 'object' || Array.isArray(agents)) return ['hw/config.json: "agents" must be an object of named agent commands'];
  for (const [id, spec] of Object.entries(agents)) {
    const where = `hw/config.json: agents.${id}`;
    if (!/^[a-z][a-z0-9-]*$/.test(id)) problems.push(`${where}: the name must be lowercase letters, digits and hyphens`);
    if (!spec || typeof spec.command !== 'string' || !spec.command.trim()) problems.push(`${where} needs a "command"`);
    for (const key of ['args', 'model', 'resume', 'newSession', 'review', 'interactive']) {
      if (spec?.[key] !== undefined && !(Array.isArray(spec[key]) && spec[key].every((entry) => typeof entry === 'string'))) problems.push(`${where}.${key} must be a list of strings`);
    }
    if (spec?.output !== undefined && !AGENT_OUTPUTS.includes(spec.output)) problems.push(`${where}.output must be one of ${AGENT_OUTPUTS.join(', ')}`);
    for (const key of ['limit', 'account']) {
      if (spec?.[key] === undefined) continue;
      try {
        new RegExp(spec[key], 'i');
      } catch {
        problems.push(`${where}.${key} is not a valid regular expression`);
      }
    }
  }
  for (const key of ['agent', 'reviewAgent']) {
    const id = config.builder?.[key];
    if (id && !BUILT_IN[id] && !agents[id]) problems.push(`hw/config.json: builder.${key} "${id}" is not a known agent. Built in: ${BUILT_IN_AGENTS.join(', ')}; or define it under "agents"`);
  }
  return problems;
}

export function agentIds(config) {
  return [...new Set([...BUILT_IN_AGENTS, ...Object.keys(config?.agents ?? {})])];
}

export function resolveAgent(id, config) {
  const custom = config?.agents?.[id];
  const base = custom ? customAgent(id, custom) : BUILT_IN[id];
  if (!base) return null;
  return {
    id,
    ...base,
    limit: base.limit ?? (base.output === 'plain' ? PLAIN_LIMIT : STREAM_LIMIT),
    account: base.account ?? (base.output === 'plain' ? PLAIN_ACCOUNT : STREAM_ACCOUNT),
    parse: PARSERS[base.output],
  };
}

export function chooseAgent(root, config, explicit) {
  const personal = run('git', ['config', '--get', 'hw.agent'], { cwd: root });
  return explicit || process.env.HW_AGENT || (personal.ok && personal.out.trim()) || config.builder.agent || 'claude';
}

export function installHint(agent) {
  if (typeof agent.install === 'string') return agent.install;
  return agent.install[process.platform] ?? agent.install.other;
}

export function locateAgent(agent) {
  const fake = process.env.HW_FAKE_AGENT;
  if (fake) return { file: process.execPath, prefix: [fake, agent.id], fake: true };
  for (const bin of agent.bins) {
    const file = findExecutable(bin);
    if (file) return { file, prefix: [], fake: false };
  }
  return null;
}

export function agentVersion(located) {
  const spec = launchSpec(located.file, [...located.prefix, '--version']);
  const result = run(spec.command, spec.args, { timeout: 20_000, verbatim: spec.verbatim });
  return /(\d+\.\d+\.\d+)/.exec(`${result.out}\n${result.err}`)?.[1] ?? null;
}

export function agentProblemsOnThisMachine(agent) {
  const located = locateAgent(agent);
  if (!located) return [`${agent.name} (${agent.bins[0]}) is not on PATH. Install it: ${installHint(agent)}`];
  if (located.fake || !agent.minimum) return [];
  const version = agentVersion(located);
  if (!version || !versionAtLeast(version, agent.minimum)) return [`${agent.name} ${version ?? 'of an unknown version'} is too old: kuberagents needs ${agent.minimum} or newer.`];
  return [];
}

export function newSession(agent, key) {
  if (agent.sessions !== 'own') return null;
  return agent.id === 'goose' ? `hw-${key}-${Date.now().toString(36)}` : randomUUID();
}

export function strictSchema(node, required = true) {
  if (!node || typeof node !== 'object') return node;
  const strict = { ...node };
  if (node.properties) {
    const needed = new Set(node.required ?? []);
    strict.properties = Object.fromEntries(Object.entries(node.properties).map(([key, value]) => [key, strictSchema(value, needed.has(key))]));
    strict.required = Object.keys(node.properties);
    strict.additionalProperties = false;
  }
  if (node.items) strict.items = strictSchema(node.items, true);
  if (!required && node.type) strict.type = [...new Set([...[node.type].flat(), 'null'])];
  return strict;
}

export function stageRun(agent, { cwd, prompt, schema }) {
  const promptFile = path.join(cwd, PROMPT_FILE);
  fs.mkdirSync(path.dirname(promptFile), { recursive: true });
  fs.writeFileSync(promptFile, prompt);
  let schemaFile = null;
  if (schema && agent.schema === 'file') {
    fs.writeFileSync(path.join(cwd, SCHEMA_FILE), JSON.stringify(strictSchema(schema), null, 2));
    schemaFile = SCHEMA_FILE;
  }
  return { input: agent.prompt === 'stdin' ? prompt : '', schemaFile };
}

export function needsVerdictInstructions(agent) {
  return agent.schema !== 'claude' && agent.schema !== 'file';
}

export function runArgs(agent, located, options) {
  const schema = agent.schema === 'claude' ? options.schema : null;
  return [...located.prefix, ...agent.args({ ...options, schema })];
}

export function outcomeOf(agent, log, exit, expectedMode) {
  const parsed = agent.parse(log);
  const failure = parsed.error ?? tail(log);
  const base = { parsed, sessionId: parsed.sessionId };
  if (agent.checksMode && parsed.mode && expectedMode && parsed.mode !== expectedMode) return { ...base, outcome: 'wrong-mode', detail: parsed.mode };
  if (agent.output === 'claude' && parsed.done) {
    if (parsed.ok) return { ...base, outcome: 'success', detail: 'success' };
    return { ...base, ...classifyFailure(agent, parsed, parsed.error ?? 'error') };
  }
  if (exit === null || exit === undefined) {
    if (parsed.done && parsed.ok) return { ...base, outcome: 'success', detail: 'success' };
    if (!String(log ?? '').trim()) return { ...base, outcome: 'not-started', detail: 'no output' };
    if (parsed.code) return { ...base, ...classifyFailure(agent, parsed, failure) };
    return { ...base, outcome: 'interrupted', detail: 'no result' };
  }
  if (exit === 0) {
    if (agent.output === 'claude') return { ...base, outcome: 'interrupted', detail: 'no result' };
    if (parsed.done && !parsed.ok) return { ...base, ...classifyFailure(agent, parsed, failure) };
    return { ...base, outcome: 'success', detail: 'success' };
  }
  if (!String(log ?? '').trim()) return { ...base, outcome: 'not-started', detail: `exit ${exit} with no output` };
  return { ...base, ...classifyFailure(agent, parsed, failure) };
}

function classifyFailure(agent, parsed, text) {
  const detail = String(text).split('\n').find((line) => line.trim())?.slice(0, 160) || 'error';
  if (ACCOUNT_CODES.has(parsed.code) || ACCOUNT_CODES.has(parsed.retry) || agent.account.test(text)) return { outcome: 'account', detail };
  if (parsed.retry === 'rate_limit' || parsed.code === 'rate_limit' || agent.limit.test(text)) return { outcome: 'limited', detail };
  return { outcome: 'error', detail };
}

function fencedBlocks(text) {
  const blocks = [];
  const fence = /```(?:json)?\s*\n([\s\S]*?)```/g;
  for (let match = fence.exec(text); match; match = fence.exec(text)) blocks.push(match[1]);
  return blocks;
}

function balancedEnd(text, start) {
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index++) {
    const character = text[index];
    if (inString) {
      if (character === '\\') index += 1;
      else if (character === '"') inString = false;
    } else if (character === '"') {
      inString = true;
    } else if (character === '{') {
      depth += 1;
    } else if (character === '}' && --depth === 0) {
      return index;
    }
  }
  return -1;
}

function jsonObjects(text) {
  const found = [];
  let scans = 0;
  for (let start = text.indexOf('{'); start !== -1 && scans < 5000; start = text.indexOf('{', start + 1)) {
    scans += 1;
    const end = balancedEnd(text, start);
    if (end === -1) continue;
    try {
      found.push(JSON.parse(text.slice(start, end + 1)));
      start = end;
    } catch {
      continue;
    }
  }
  return found;
}

function fitsSchema(value, schema) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  for (const key of schema.required ?? []) if (!(key in value)) return false;
  for (const [key, rule] of Object.entries(schema.properties ?? {})) {
    if (!(key in value)) continue;
    const actual = value[key];
    if (rule.type === 'boolean' && typeof actual !== 'boolean') return false;
    if (rule.type === 'string' && typeof actual !== 'string') return false;
    if (rule.type === 'integer' && !Number.isInteger(actual)) return false;
    if (rule.type === 'array' && !Array.isArray(actual)) return false;
  }
  return true;
}

function withoutNulls(value) {
  if (Array.isArray(value)) return value.map(withoutNulls);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== null).map(([key, entry]) => [key, withoutNulls(entry)]));
}

function* nested(value, depth = 0) {
  if (depth > 6 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    if (value.includes('{')) for (const found of [...answersIn(value)].reverse()) yield* nested(found, depth + 1);
    return;
  }
  if (typeof value !== 'object') return;
  yield value;
  for (const entry of Object.values(value).reverse()) yield* nested(entry, depth + 1);
}

function* answersIn(text) {
  for (const block of fencedBlocks(text)) yield* jsonObjects(block);
  yield* jsonObjects(text);
}

export function verdictFrom(parsed, schema, log = '') {
  const fits = (value) => fitsSchema(withoutNulls(value), schema);
  if (parsed.structured && fits(parsed.structured)) return withoutNulls(parsed.structured);
  const final = String(parsed.final ?? '').slice(-200_000);
  const finalAnswers = [...answersIn(final)].reverse();
  const logAnswers = jsonObjects(String(log ?? '').replace(ANSI, '').slice(-200_000)).reverse();
  for (const candidate of [...finalAnswers, ...logAnswers]) {
    for (const value of nested(candidate)) if (fits(value)) return withoutNulls(value);
  }
  return null;
}
