import type { Snapshot } from '../core/git.ts';

export type Stage = 'build' | 'fix' | 'conflict' | 'cifix' | 'review' | 'ship' | 'merging' | 'audit';

export type Task = {
  key: string;
  issue: number | null;
  lane: string;
  stage: Stage;
  worktree: string;
  title?: string;
  branch?: string;
  takeover?: boolean;
  claimedAt?: number;
  attempt?: number;
  reviewRound?: number;
  interruptions?: number;
  shipFailures?: number;
  mergeRounds?: number;
  requeues?: number;
  sessionId?: string | null;
  agent?: string;
  runAgent?: string;
  pid?: number | null;
  logFile?: string;
  savedAt?: number;
  startedAt?: number;
  retryAt?: number | null;
  relaunch?: boolean;
  snapshot?: Snapshot | null;
  ciHead?: string;
  ciSha?: string;
  pr?: number;
};

export type IssueTask = Task & { issue: number };

export type BuilderState = {
  tasks: Record<string, IssueTask>;
  audit: Task | null;
  mergedSinceAudit: number;
  cleanAudits: number;
  blockedRetries: Record<string, number>;
  lastAuditAt: number;
  auditFailures: number;
  auditRetryAt: number;
};
