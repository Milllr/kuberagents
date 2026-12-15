import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJSON } from './files.ts';
import { findExecutable, launchSpec, run, versionAtLeast } from './proc.ts';
import { isRecord, isTextList } from './shapes.ts';

export const PROMPT_FILE = '.kuba/prompt.md';
export const SCHEMA_FILE = '.kuba/verdict-schema.json';
export const READ_PROMPT_FILE = `Read the file ${PROMPT_FILE} in this folder and do exactly what it says.`;
const AMP_SETTINGS_FILE = '.kuba/amp-settings.json';
const AIDER_HISTORY = '.kuba/aider-chat.md';
const AIDER_REVIEW_HISTORY = '.kuba/aider-review.md';
const AIDER_INPUT = '.kuba/aider-input.txt';
const TAIL_LINES = 25;

export type Output = 'claude' | 'codex' | 'gemini' | 'opencode' | 'copilot' | 'plain';

export type ParsedRun = {
  events: number;
  sessionId: string | null;
  done: boolean;
  ok: boolean;
  final: string;
  structured: unknown;
  error: string | null;
  code: string | null;
  retry: string | null;
  mode: string | null;
};

export type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  additionalProperties?: boolean;
};

export type RunSettings = {
  cwd: string;
  mode: string;
  model?: string;
  resume?: string | null;
  session?: string | null;
  readOnly?: boolean;
  schema?: JsonSchema | null;
  schemaFile?: string | null;
};

export type InteractiveSettings = { prompt: string; root: string; worktree: string; name: string };

export type InteractiveLaunch = { cwd: string; args: string[]; env?: Record<string, string> };

type Install = string | { win32: string; other: string };

type AgentSpec = {
  name: string;
  bins: string[];
  output: Output;
  install: Install;
  prompt: 'stdin' | 'file';
  sessions: 'reported' | 'own' | 'none';
  minimum?: string;
  schema?: 'claude' | 'file';
  checksMode?: boolean;
  hooks?: boolean;
  shell?: boolean;
  custom?: boolean;
  excludes?: string[];
  env?: Record<string, string>;
  limit?: RegExp | null;
  account?: RegExp | null;
  afterPlan?: string;
  args(settings: RunSettings): string[];
  interactive(settings: InteractiveSettings): InteractiveLaunch;
};

export type Agent = AgentSpec & { id: string; limit: RegExp; account: RegExp; parse: (text: string) => ParsedRun };

export type CustomAgent = {
  command: string;
  name?: string;
  output?: Output;
  install?: string;
  args?: string[];
  model?: string[];
  resume?: string[];
  newSession?: string[];
  review?: string[];
  interactive?: string[];
  limit?: string;
  account?: string;
};

export type AgentConfig = { agents?: Record<string, CustomAgent>; builder?: { agent?: string; reviewAgent?: string } };

export type Located = { file: string; prefix: string[]; fake: boolean };

export type Outcome = 'success' | 'not-started' | 'interrupted' | 'error' | 'limited' | 'account' | 'wrong-mode';

export type RunOutcome = { parsed: ParsedRun; sessionId: string | null; outcome: Outcome; detail: string };

type ContentPart = string | { type?: string; text?: string };

type ClaudeEvent = {
  type?: string;
  subtype?: string;
  session_id?: string;
  permissionMode?: string;
  error?: string | { message?: string };
  errors?: unknown;
  message?: { content?: string | ContentPart[] };
  is_error?: boolean;
  result?: string;
  structured_output?: unknown;
};

type CodexEvent = { type?: string; thread_id?: string; item?: { type?: string; text?: unknown }; message?: string; error?: { message?: string } };

type GeminiEvent = { type?: string; session_id?: string; role?: string; delta?: boolean; content?: string | ContentPart[]; status?: string; error?: { message?: string } };

type OpenCodeEvent = { type?: string; sessionID?: string; part?: { sessionID?: string; text?: unknown; reason?: string }; error?: { name?: string; message?: string; data?: { message?: string } } };

type CopilotEvent = { type?: string; sessionId?: string; exitCode?: number; data?: { sessionId?: string; content?: unknown; message?: string; exitCode?: number } };

const STREAM_LIMIT = /usage limit|limit reached|limit will reset|hit your limit|out of usage|rate limit|quota exceeded|exceeded your current quota|insufficient_quota|resource_exhausted/i;
const STREAM_ACCOUNT = /not signed in|not logged in|authentication|invalid api key|\/login|oauth|account (is )?on hold|billing|credit balance|no auth type|set an auth method|could not be validated/i;
const PLAIN_LIMIT = /usage limit reached|you've hit your (usage )?limit|out of usage|quota exceeded|exceeded your current quota|insufficient_quota|limit will reset/i;
const PLAIN_ACCOUNT = /not logged in|not signed in|please (log|sign) ?in|invalid api key|api key (is )?(missing|invalid|not set)|no api key|unauthorized: |authentication failed|set an auth method/i;
const ACCOUNT_CODES = new Set(['authentication_failed', 'oauth_org_not_allowed', 'account_on_hold', 'billing_error', 'cloud_credential_error', 'model_not_found', 'verification_required']);

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

function emptyRun(): ParsedRun {
  return { events: 0, sessionId: null, done: false, ok: false, final: '', structured: null, error: null, code: null, retry: null, mode: null };
}

function jsonLines<T>(text: string): T[] {
  const events: T[] = [];
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const event: unknown = JSON.parse(trimmed);
      if (isRecord(event)) events.push(event as T);
    } catch {
      continue;
    }
  }
  if (events.length) return events;
  return jsonObjects(String(text ?? '')).filter((value) => isRecord(value) && 'type' in value) as T[];
}

function textOf(content: string | ContentPart[] | undefined): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => (typeof part === 'string' ? part : part?.type === 'text' || part?.text ? (part.text ?? '') : '')).join('');
}

function tail(text: string, lines = TAIL_LINES): string {
  return String(text ?? '').replace(ANSI, '').trim().split('\n').slice(-lines).join('\n');
}

function parseClaudeStream(text: string): ParsedRun {
  const parsed = emptyRun();
  for (const event of jsonLines<ClaudeEvent>(text)) {
    parsed.events += 1;
    parsed.sessionId ??= event.session_id ?? null;
    if (event.type === 'system' && event.subtype === 'init') parsed.mode = event.permissionMode ?? parsed.mode;
    if (event.type === 'system' && event.subtype === 'api_retry' && typeof event.error === 'string') parsed.retry = event.error;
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
      const said = event.result || (typeof event.error === 'string' ? event.error : event.error?.message) || (Array.isArray(event.errors) ? event.errors.join('\n') : '');
      parsed.error = event.is_error ? String(said || event.subtype || 'error') : null;
    }
  }
  return parsed;
}

function parseCodex(text: string): ParsedRun {
  const parsed = emptyRun();
  for (const event of jsonLines<CodexEvent>(text)) {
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

function parseGemini(text: string): ParsedRun {
  const parsed = emptyRun();
  let current = '';
  for (const event of jsonLines<GeminiEvent>(text)) {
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

function parseOpenCode(text: string): ParsedRun {
  const parsed = emptyRun();
  for (const event of jsonLines<OpenCodeEvent>(text)) {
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

function parseCopilot(text: string): ParsedRun {
  const parsed = emptyRun();
  for (const event of jsonLines<CopilotEvent>(text)) {
    parsed.events += 1;
    const data = event.data ?? {};
    parsed.sessionId = data.sessionId ?? event.sessionId ?? parsed.sessionId;
    if (event.type === 'assistant.message' && typeof data.content === 'string' && data.content.trim()) parsed.final = data.content;
    if (event.type === 'session.error') parsed.error = String(data.message ?? 'error');
    const exitCode = event.exitCode ?? data.exitCode;
    if (event.type === 'result' && typeof exitCode === 'number' && Number.isInteger(exitCode)) {
      parsed.done = true;
      parsed.ok = exitCode === 0;
      if (!parsed.ok) parsed.error ??= `exit code ${exitCode}`;
    }
  }
  return parsed;
}

function parsePlain(text: string): ParsedRun {
  const parsed = emptyRun();
  const clean = String(text ?? '').replace(ANSI, '');
  parsed.events = clean.trim() ? 1 : 0;
  parsed.final = clean.trim();
  return parsed;
}

export const PARSERS: Record<Output, (text: string) => ParsedRun> = { claude: parseClaudeStream, codex: parseCodex, gemini: parseGemini, opencode: parseOpenCode, copilot: parseCopilot, plain: parsePlain };

const modelArgs = (flag: string, model: string | undefined): string[] => (model ? [flag, model] : []);

function ampSettings(cwd: string): string {
  const own = process.env.AMP_SETTINGS_FILE || path.join(os.homedir(), '.config', 'amp', 'settings.json');
  const merged = { ...readJSON<Record<string, unknown>>(own, {}), 'amp.dangerouslyAllowAll': true, 'amp.git.commit.coauthor.enabled': false, 'amp.git.commit.ampThread.enabled': false };
  const file = path.join(cwd, AMP_SETTINGS_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(merged, null, 2));
  return AMP_SETTINGS_FILE;
}

const BUILT_IN: Record<string, AgentSpec> = {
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
      const args: string[] = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', mode, '--permission-prompts', 'none', ...modelArgs('--model', model)];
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
    args({ model, resume, mode, schemaFile }) {
      const shape = schemaFile ? ['--output-schema', schemaFile] : [];
      const network = ['-c', 'sandbox_workspace_write.network_access=true'];
      const access = mode === 'bypassPermissions' ? ['--dangerously-bypass-approvals-and-sandbox'] : ['--approve-for-me'];
      return ['exec', ...access, ...network, ...(resume ? ['resume', resume] : []), '--json', '--skip-git-repo-check', ...modelArgs('-m', model), ...shape, '-'];
    },
    interactive: ({ prompt, worktree }) => ({ cwd: worktree, args: ['--sandbox', 'read-only', '--ask-for-approval', 'on-request', prompt] }),
    afterPlan: 'When the plan looks right, open /permissions in Codex and give it write access so it can build.',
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
    args: ({ model, resume }) => ['--output-format', 'stream-json', '--approval-mode', 'yolo', ...modelArgs('-m', model), ...(resume ? ['--resume', resume] : [])],
    interactive: ({ prompt, worktree }) => ({ cwd: worktree, args: ['--approval-mode', 'plan', '-i', prompt] }),
  },
  copilot: {
    name: 'GitHub Copilot CLI',
    bins: ['copilot'],
    output: 'copilot',
    install: 'npm install -g @github/copilot',
    prompt: 'file',
    sessions: 'own',
    args: ({ model, session }) => ['-p', READ_PROMPT_FILE, '--output-format', 'json', '--allow-all', '--no-ask-user', '--session-id', session ?? '', ...modelArgs('--model', model)],
    interactive: ({ prompt, worktree }) => ({ cwd: worktree, args: ['--plan', '-i', prompt] }),
  },
  cursor: {
    name: 'Cursor CLI',
    bins: ['cursor-agent'],
    output: 'claude',
    install: { win32: "in PowerShell: irm 'https://cursor.com/install?win32=true' | iex", other: 'curl https://cursor.com/install -fsS | bash' },
    prompt: 'file',
    sessions: 'reported',
    args: ({ model, resume }) => ['-p', '--output-format', 'stream-json', '--force', '--trust', ...modelArgs('--model', model), ...(resume ? ['--resume', resume] : []), READ_PROMPT_FILE],
    interactive: ({ prompt, worktree }) => ({ cwd: worktree, args: ['--mode', 'plan', prompt] }),
  },
  grok: {
    name: 'Grok Build',
    bins: ['grok'],
    output: 'plain',
    install: { win32: 'in PowerShell: irm https://x.ai/cli/install.ps1 | iex', other: 'curl -fsSL https://x.ai/cli/install.sh | bash' },
    prompt: 'file',
    sessions: 'own',
    args: ({ model, session, resume }) => ['-p', READ_PROMPT_FILE, '--output-format', 'plain', '--always-approve', '--no-auto-update', ...modelArgs('-m', model), resume ? '--resume' : '--session-id', session ?? ''],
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
    install: 'npm install -g @ampcode/cli',
    prompt: 'stdin',
    sessions: 'reported',
    args: ({ model, resume, cwd }) => [...(resume ? ['threads', 'continue', resume] : []), '-x', '--stream-json', '--no-archive-after-execute', '--settings-file', ampSettings(cwd), ...modelArgs('--model', model)],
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
    args: ({ model, session, resume }) => ['run', '-i', '-', '--name', session ?? '', ...(resume ? ['--resume'] : []), ...modelArgs('--model', model)],
    interactive: ({ worktree }) => ({ cwd: worktree, args: ['session'], env: { GOOSE_MODE: 'chat' } }),
    afterPlan: 'Goose starts in chat mode, so it only talks. When the plan looks right, switch it with /mode auto so it can build.',
  },
  aider: {
    name: 'Aider',
    bins: ['aider'],
    output: 'plain',
    install: 'python -m pip install aider-install, then run aider-install',
    prompt: 'file',
    sessions: 'own',
    shell: false,
    excludes: ['.aider*'],
    args: ({ model, resume, readOnly }) => [
      '--message-file', PROMPT_FILE, '--yes-always', '--no-check-update', '--no-show-model-warnings', '--no-pretty', '--no-stream', '--no-gitignore',
      '--git-commit-verify', '--no-attribute-author', '--no-attribute-committer', '--no-attribute-co-authored-by', '--read', 'AGENTS.md',
      '--chat-history-file', readOnly ? AIDER_REVIEW_HISTORY : AIDER_HISTORY, '--input-history-file', AIDER_INPUT, ...(readOnly ? [] : ['--test-cmd', 'node kuba check', '--auto-test']),
      ...(resume && !readOnly ? ['--restore-chat-history'] : []), ...modelArgs('--model', model),
    ],
    interactive: ({ worktree }) => ({ cwd: worktree, args: ['--chat-mode', 'ask', '--read', 'AGENTS.md', '--git-commit-verify', '--no-attribute-author', '--no-attribute-committer', '--no-attribute-co-authored-by'] }),
    afterPlan: 'Aider starts in ask mode, so it only talks. When the plan looks right, switch it with /code so it can build.',
  },
};

export const BUILT_IN_AGENTS = Object.keys(BUILT_IN);
export const AGENT_OUTPUTS = Object.keys(PARSERS);

type Placeholders = { prompt?: string; promptFile?: string; model?: string; session?: string | null };

function fill(list: readonly string[] | undefined, values: Placeholders): string[] {
  return (list ?? []).map((entry) => String(entry).replace(/\{(prompt|promptFile|model|session)\}/g, (_, key: keyof Placeholders) => values[key] ?? ''));
}

function own<T>(record: Record<string, T> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

function customAgent(id: string, spec: CustomAgent): AgentSpec {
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

export function agentProblems(config: AgentConfig): string[] {
  const problems: string[] = [];
  const agents: unknown = config.agents ?? {};
  if (!isRecord(agents)) return ['kuba/config.json: "agents" must be an object of named agent commands'];
  for (const [id, entry] of Object.entries(agents)) {
    const spec = isRecord(entry) ? entry : null;
    const where = `kuba/config.json: agents.${id}`;
    if (!/^[a-z][a-z0-9-]*$/.test(id)) problems.push(`${where}: the name must be lowercase letters, digits and hyphens`);
    if (!spec || typeof spec.command !== 'string' || !spec.command.trim()) problems.push(`${where} needs a "command"`);
    for (const key of ['args', 'model', 'resume', 'newSession', 'review', 'interactive']) {
      const list = spec?.[key];
      if (list !== undefined && !isTextList(list)) problems.push(`${where}.${key} must be a list of strings`);
    }
    if (spec?.output !== undefined && !AGENT_OUTPUTS.includes(String(spec.output))) problems.push(`${where}.output must be one of ${AGENT_OUTPUTS.join(', ')}`);
    for (const key of ['limit', 'account']) {
      const pattern = spec?.[key];
      if (pattern === undefined) continue;
      try {
        new RegExp(String(pattern), 'i');
      } catch {
        problems.push(`${where}.${key} is not a valid regular expression`);
      }
    }
  }
  for (const key of ['agent', 'reviewAgent'] as const) {
    const id = config.builder?.[key];
    if (id && !own(BUILT_IN, id) && !own(agents, id)) problems.push(`kuba/config.json: builder.${key} "${id}" is not a known agent. Built in: ${BUILT_IN_AGENTS.join(', ')}; or define it under "agents"`);
  }
  return problems;
}

export function agentIds(config: AgentConfig): string[] {
  return [...new Set([...BUILT_IN_AGENTS, ...Object.keys(config?.agents ?? {})])];
}

export function resolveAgent(id: string, config: AgentConfig): Agent | null {
  const custom = own(config?.agents, id);
  const base = custom ? customAgent(id, custom) : own(BUILT_IN, id);
  if (!base) return null;
  return {
    id,
    ...base,
    limit: base.limit ?? (base.output === 'plain' ? PLAIN_LIMIT : STREAM_LIMIT),
    account: base.account ?? (base.output === 'plain' ? PLAIN_ACCOUNT : STREAM_ACCOUNT),
    parse: PARSERS[base.output],
  };
}

export function chooseAgent(root: string, config: AgentConfig, explicit?: string): string {
  const personal = run('git', ['config', '--get', 'kuba.agent'], { cwd: root });
  return explicit || process.env.KUBA_AGENT || (personal.ok && personal.out.trim()) || config.builder?.agent || 'claude';
}

export function installHint(agent: Pick<Agent, 'install'>): string {
  if (typeof agent.install === 'string') return agent.install;
  return process.platform === 'win32' ? agent.install.win32 : agent.install.other;
}

export function locateAgent(agent: Pick<Agent, 'id' | 'bins'>): Located | null {
  const fake = process.env.KUBA_FAKE_AGENT;
  if (fake) return { file: process.execPath, prefix: [fake, agent.id], fake: true };
  for (const bin of agent.bins) {
    const file = findExecutable(bin);
    if (file) return { file, prefix: [], fake: false };
  }
  return null;
}

export function agentVersion(located: Located): string | null {
  const spec = launchSpec(located.file, [...located.prefix, '--version']);
  const result = run(spec.command, spec.args, { timeout: 20_000, verbatim: spec.verbatim });
  return /(\d+\.\d+\.\d+)/.exec(`${result.out}\n${result.err}`)?.[1] ?? null;
}

export function agentProblemsOnThisMachine(agent: Agent): string[] {
  const located = locateAgent(agent);
  if (!located) return [`${agent.name} (${agent.bins[0]}) is not on PATH. Install it: ${installHint(agent)}`];
  if (located.fake || !agent.minimum) return [];
  const version = agentVersion(located);
  if (!version || !versionAtLeast(version, agent.minimum)) return [`${agent.name} ${version ?? 'of an unknown version'} is too old: kuberagents needs ${agent.minimum} or newer.`];
  return [];
}

export function newSession(agent: Pick<Agent, 'sessions' | 'id'>, key: string): string | null {
  if (agent.sessions !== 'own') return null;
  return agent.id === 'goose' ? `kuba-${key}-${Date.now().toString(36)}` : randomUUID();
}

export function strictSchema(node: JsonSchema, required = true): JsonSchema {
  const strict: JsonSchema = { ...node };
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

export function keepOutOfGit(agent: Pick<Agent, 'excludes'>, gitDir: string | undefined): void {
  if (!agent.excludes?.length || !gitDir) return;
  const file = path.join(gitDir, 'info', 'exclude');
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const missing = agent.excludes.filter((pattern) => !current.split(/\r?\n/).includes(pattern));
  if (!missing.length) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${current && !current.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`);
}

export function stageRun(agent: Pick<Agent, 'schema' | 'prompt' | 'excludes'>, { cwd, prompt, schema, gitDir }: { cwd: string; prompt: string; schema: JsonSchema | null; gitDir?: string }): { input: string; schemaFile: string | null } {
  keepOutOfGit(agent, gitDir);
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

export function needsVerdictInstructions(agent: Pick<Agent, 'schema'>): boolean {
  return agent.schema !== 'claude' && agent.schema !== 'file';
}

export function runArgs(agent: Pick<Agent, 'schema' | 'args'>, located: Pick<Located, 'prefix'>, options: RunSettings): string[] {
  const schema = agent.schema === 'claude' ? options.schema : null;
  return [...located.prefix, ...agent.args({ ...options, schema })];
}

const LAST_WORDS = 3;

export function outcomeOf(agent: Pick<Agent, 'parse' | 'checksMode' | 'output' | 'account' | 'limit'>, log: string, exit: number | null | undefined, expectedMode: string): RunOutcome {
  const parsed = agent.parse(log);
  const base = { parsed, sessionId: parsed.sessionId };
  const finished = exit !== null && exit !== undefined;
  if (agent.checksMode && parsed.mode && expectedMode && parsed.mode !== expectedMode) return { ...base, outcome: 'wrong-mode', detail: parsed.mode };
  if (parsed.done) return parsed.ok ? { ...base, outcome: 'success', detail: 'success' } : { ...base, ...classifyFailure(agent, parsed, parsed.error ?? 'error') };
  if (parsed.code && finished) return { ...base, ...classifyFailure(agent, parsed, parsed.error ?? parsed.code) };
  if (parsed.error && finished && exit !== 0) return { ...base, ...classifyFailure(agent, parsed, parsed.error) };
  if (!String(log ?? '').trim()) return { ...base, outcome: 'not-started', detail: finished ? `exit ${exit} with no output` : 'no output' };
  if (!finished) return { ...base, outcome: 'interrupted', detail: 'no result' };
  if (exit === 0) return agent.output === 'claude' ? { ...base, outcome: 'interrupted', detail: 'no result' } : { ...base, outcome: 'success', detail: 'success' };
  if (agent.output !== 'plain' && parsed.events > 0) return { ...base, outcome: 'interrupted', detail: `exit ${exit} before a result` };
  return { ...base, ...classifyFailure(agent, parsed, tail(log, LAST_WORDS)) };
}

function classifyFailure(agent: Pick<Agent, 'account' | 'limit'>, parsed: Pick<ParsedRun, 'code' | 'retry'>, text: string): { outcome: Outcome; detail: string } {
  const detail = String(text).split('\n').find((line) => line.trim())?.slice(0, 160) || 'error';
  if (ACCOUNT_CODES.has(parsed.code ?? '') || ACCOUNT_CODES.has(parsed.retry ?? '') || agent.account.test(text)) return { outcome: 'account', detail };
  if (parsed.retry === 'rate_limit' || parsed.code === 'rate_limit' || agent.limit.test(text)) return { outcome: 'limited', detail };
  return { outcome: 'error', detail };
}

function fencedBlocks(text: string): string[] {
  const blocks: string[] = [];
  const fence = /```(?:json)?\s*\n([\s\S]*?)```/g;
  for (let match = fence.exec(text); match; match = fence.exec(text)) blocks.push(match[1] ?? '');
  return blocks;
}

function balancedEnd(text: string, start: number): number {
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

function jsonObjects(text: string): unknown[] {
  const found: unknown[] = [];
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

function fitsType(value: unknown, type: string, schema: JsonSchema): boolean {
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'string') return typeof value === 'string';
  if (type === 'integer') return Number.isInteger(value);
  if (type === 'null') return value === null;
  if (type === 'array') return Array.isArray(value) && value.every((item) => !schema.items || fitsSchema(item, schema.items));
  if (type !== 'object' || !isRecord(value)) return false;
  if (!(schema.required ?? []).every((key) => key in value)) return false;
  return Object.entries(schema.properties ?? {}).every(([key, rule]) => !(key in value) || fitsSchema(value[key], rule));
}

function fitsSchema(value: unknown, schema: JsonSchema): boolean {
  const types = [schema.type ?? []].flat();
  return types.length === 0 || types.some((type) => fitsType(value, type, schema));
}

function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNulls);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== null).map(([key, entry]) => [key, withoutNulls(entry)]));
}

export function verdictFrom<T>(agent: Pick<Agent, 'schema'>, parsed: { final: string; structured?: unknown }, schema: JsonSchema): T | null {
  if (agent.schema === 'claude') {
    const structured = withoutNulls(parsed.structured);
    return structured && fitsSchema(structured, schema) ? (structured as T) : null;
  }
  const final = String(parsed.final ?? '').replace(ANSI, '').slice(-200_000);
  const blocks = fencedBlocks(final);
  const candidates = (blocks.length ? blocks.flatMap((block) => jsonObjects(block)) : jsonObjects(final)).map(withoutNulls).filter((value) => fitsSchema(value, schema));
  return candidates.length === 1 ? (candidates[0] as T) : null;
}
