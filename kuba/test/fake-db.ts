export type FakeIssue = { number: number; title: string; body: string; labels: string[]; assignees: string[]; state: string; updatedAt: string };

export type FakeComment = { id: number; issue: number; body: string; created_at: string; updated_at: string };

export type FakeEvent = { id: number; issue: number; event: string; assignee: { login: string }; created_at: string };

export type FakeCheck = { state?: string; conclusion?: string };

export type FakePull = {
  number: number;
  title: string;
  body: string;
  headRefName: string;
  headRefOid: string;
  state: string;
  url: string;
  autoMergeRequest: object | null;
  mergeable: string;
  mergedAt?: string;
  statusCheckRollup?: FakeCheck[];
  checksRunning?: boolean;
  checkedBefore?: boolean;
};

export type FakeRun = { databaseId: number; branch: string; headSha: string; conclusion: string };

export type FakeDatabase = {
  me: string;
  origin: string;
  seq: number;
  issueSeq: number;
  issues: FakeIssue[];
  comments: FakeComment[];
  events: FakeEvent[];
  prs: FakePull[];
  merged: string[];
  runs: FakeRun[];
  reruns: string[];
  race?: { issue: number; login: string; done?: boolean };
  collaborators?: string[];
  template?: boolean;
};

export type AgentCall = { agent: string; kind: string; issue: string | undefined; resume: boolean; resumed: string | null; retried: boolean; at: number };
