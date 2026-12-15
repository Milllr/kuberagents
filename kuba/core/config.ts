import path from 'node:path';
import { agentProblems, type CustomAgent } from './agents.ts';
import { readSettingsJSON } from './files.ts';
import type { Lanes } from './lanes.ts';

export const COMMAND_KEYS = ['setup', 'check', 'quickCheck', 'dev'] as const;

export type CommandKey = (typeof COMMAND_KEYS)[number];

export function isCommandKey(value: string | undefined): value is CommandKey {
  return (COMMAND_KEYS as readonly (string | undefined)[]).includes(value);
}

const BUILDER_DEFAULTS = Object.freeze({
  workers: 3,
  workerMemoryGB: 2,
  perLane: 1,
  leaseMinutes: 20,
  stallGraceMinutes: 5,
  maxReviewRounds: 3,
  maxAttempts: 4,
  auditEvery: 6,
  auditMaxIssues: 12,
  completeAfterCleanAudits: 2,
  pollSeconds: 45,
  agent: 'claude',
  reviewAgent: '',
  model: '',
  reviewModel: '',
  permissionMode: 'auto',
  takeover: true,
  keepAwake: true,
  checkpointMinutes: 10,
  idleAuditMinutes: 5,
});

export type BuilderSettings = { -readonly [Key in keyof typeof BUILDER_DEFAULTS]: (typeof BUILDER_DEFAULTS)[Key] };

export type Ban = { pattern: string; flags?: string; files?: string[]; message: string };

export type Rules = { comments: boolean; allowComments: string[]; ignore: string[]; bans: Ban[] };

export type Config = {
  setup: string;
  check: string;
  quickCheck: string;
  format: string;
  dev: string;
  devPortBase: number;
  agents: Record<string, CustomAgent>;
  builder: BuilderSettings;
  rules: Rules;
};

export const RULE_DEFAULTS: Readonly<Rules> = Object.freeze({
  comments: true,
  allowComments: [],
  ignore: ['docs/**', '**/migrations/**', '**/vendor/**', '**/generated/**', '**/*.min.*'],
  bans: [],
});

const TOP_DEFAULTS = Object.freeze({ setup: '', check: '', quickCheck: '', format: '', dev: '', devPortBase: 3000, agents: {} });

export function configFile(root: string): string {
  return path.join(root, 'kuba', 'config.json');
}

export function loadConfig(root: string): Config {
  const raw = readSettingsJSON<Partial<Config>>(configFile(root), {});
  return {
    ...TOP_DEFAULTS,
    ...raw,
    builder: { ...BUILDER_DEFAULTS, ...raw.builder },
    rules: { ...RULE_DEFAULTS, ...raw.rules },
  };
}

function compiles(pattern: string, flags: unknown = ''): boolean {
  try {
    new RegExp(pattern, String(flags).replace(/[gy]/g, ''));
    return true;
  } catch {
    return false;
  }
}

function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

export function configProblems(config: Config, lanes?: Lanes): string[] {
  const problems: string[] = [];
  for (const key of [...COMMAND_KEYS, 'format'] as const) {
    if (typeof config[key] !== 'string') problems.push(`kuba/config.json: "${key}" must be a command string`);
  }
  if (typeof config.format === 'string' && config.format && !config.format.includes('{file}')) {
    problems.push('kuba/config.json: "format" must contain {file} where the edited file goes');
  }
  if (typeof config.format === 'string' && /["']\{file\}["']/.test(config.format)) {
    problems.push('kuba/config.json: write {file} in "format" without quotes; kuba quotes the path itself');
  }
  for (const [key, fallback] of Object.entries(BUILDER_DEFAULTS)) {
    if (typeof config.builder[key as keyof BuilderSettings] !== typeof fallback) problems.push(`kuba/config.json: builder.${key} must be a ${typeof fallback}`);
  }
  if (config.builder.workers < 1) problems.push('kuba/config.json: builder.workers must be at least 1');
  if (!['auto', 'acceptEdits', 'dontAsk', 'bypassPermissions'].includes(config.builder.permissionMode)) {
    problems.push('kuba/config.json: builder.permissionMode must be auto, acceptEdits, dontAsk or bypassPermissions');
  }
  problems.push(...agentProblems(config));
  if (typeof config.rules.comments !== 'boolean') problems.push('kuba/config.json: rules.comments must be true or false');
  if (!isTextList(config.rules.allowComments)) problems.push('kuba/config.json: rules.allowComments must be a list of patterns');
  if (!isTextList(config.rules.ignore)) problems.push('kuba/config.json: rules.ignore must be a list of globs');
  if (!Array.isArray(config.rules.bans)) problems.push('kuba/config.json: rules.bans must be a list');
  const allowComments: unknown = config.rules.allowComments;
  for (const pattern of isTextList(allowComments) ? allowComments : []) {
    if (!compiles(pattern)) problems.push(`kuba/config.json: rules.allowComments has an invalid pattern: ${pattern}`);
  }
  for (const [index, ban] of (Array.isArray(config.rules.bans) ? (config.rules.bans as Partial<Ban>[]) : []).entries()) {
    if (!ban || typeof ban.pattern !== 'string' || !compiles(ban.pattern, ban.flags)) problems.push(`kuba/config.json: rules.bans[${index}].pattern is not a valid regular expression`);
    if (ban?.files !== undefined && !Array.isArray(ban.files)) problems.push(`kuba/config.json: rules.bans[${index}].files must be a list of globs`);
    if (!ban || typeof ban.message !== 'string' || !ban.message.trim()) problems.push(`kuba/config.json: rules.bans[${index}] needs a message that tells the agent what to do instead`);
  }
  if (lanes) {
    if (!Object.keys(lanes.lanes).length) problems.push('kuba/lanes.json: no lanes defined');
    if (!lanes.lanes.integrator) problems.push('kuba/lanes.json: the integrator lane is missing');
    for (const [name, lane] of Object.entries(lanes.lanes)) {
      if (!/^[a-z][a-z0-9-]*$/.test(name)) problems.push(`kuba/lanes.json: lane "${name}" must be lowercase letters, digits and hyphens`);
      if (!Array.isArray(lane?.paths) || !lane.paths.length) problems.push(`kuba/lanes.json: lane "${name}" needs a paths list`);
    }
  }
  return problems;
}
