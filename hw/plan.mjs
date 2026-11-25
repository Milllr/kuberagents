// Pure scheduling logic for the builder. No I/O here, so it is easy to test.
import { globToRegExp, parseHwBlock } from './lib.mjs';

export const STATUS = ['status:todo', 'status:doing', 'status:review', 'status:blocked', 'status:stalled'];

// Normalize a GitHub issue (from gh issue list --json) into what the builder needs.
export function issueMeta(issue) {
  const labels = (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name));
  const meta = parseHwBlock(issue.body || '');
  const laneLabel = labels.find((l) => l.startsWith('lane:'));
  return {
    number: issue.number,
    title: issue.title,
    state: issue.state || 'OPEN',
    labels,
    lane: meta.lane || (laneLabel ? laneLabel.slice(5) : ''),
    priority: Number.isFinite(meta.priority) ? meta.priority : 2,
    depends: meta.depends.filter((d) => d !== issue.number),
    paths: meta.paths,
    feature: meta.feature,
    kind: meta.kind,
    // Needs hands or hardware (a camera, the Pi, a login). The builder never starts or takes over these.
    human: labels.includes('human') || meta.kind === 'human',
    demo: labels.includes('demo'),
    status: labels.find((l) => STATUS.includes(l)) || 'status:todo',
    builder: labels.includes('builder'),
    control: labels.includes('hw:control'),
    assignees: (issue.assignees || []).map((a) => (typeof a === 'string' ? a : a.login)),
    updatedAt: issue.updatedAt ? Date.parse(issue.updatedAt) : 0,
  };
}

function pathsOverlap(a, b) {
  if (!a.length || !b.length) return false;
  // Two path globs overlap if either matches the other's literal prefix.
  const prefix = (g) => g.split('*')[0];
  return a.some((x) => b.some((y) => globToRegExp(x).test(prefix(y)) || globToRegExp(y).test(prefix(x)) || prefix(x).startsWith(prefix(y)) || prefix(y).startsWith(prefix(x))));
}

// Order work: demo path first, then priority (0 is highest), then skeleton and contract work, then issue number.
export function rank(a, b) {
  const kindWeight = (m) => (m.kind === 'skeleton' ? 0 : m.kind === 'contract' ? 1 : 2);
  return (
    (b.demo ? 1 : 0) - (a.demo ? 1 : 0) ||
    a.priority - b.priority ||
    kindWeight(a) - kindWeight(b) ||
    a.number - b.number
  );
}

// Which todo issues can start now.
// open: issueMeta[] of open issues; closed: Set of closed issue numbers;
// active: issueMeta[] currently being worked (by humans or the builder);
// lanes: known lane names; opts: { slots, perLane, human }. human: 'exclude' (default, the builder),
// 'only' or 'include' (a person asking for their next task).
export function startable(open, closed, active, lanes, opts) {
  const openNumbers = new Set(open.map((m) => m.number));
  const busyLane = {};
  for (const m of active) busyLane[m.lane] = (busyLane[m.lane] || 0) + 1;
  const picked = [];
  const taken = [...active];
  const candidates = open
    .filter((m) => !m.control && m.status === 'status:todo' && m.assignees.length === 0)
    .filter((m) => (opts.human === 'only' ? m.human : opts.human === 'include' ? true : !m.human))
    .filter((m) => lanes.includes(m.lane))
    // A dependency is met once it is closed. A number that is neither open nor closed (a typo or a PR) does not block.
    .filter((m) => m.depends.every((d) => closed.has(d) || !openNumbers.has(d)))
    .sort(rank);
  for (const m of candidates) {
    if (picked.length >= opts.slots) break;
    if ((busyLane[m.lane] || 0) >= opts.perLane && m.lane !== 'integrator') continue;
    if (taken.some((t) => t.lane === m.lane && pathsOverlap(t.paths, m.paths))) continue;
    picked.push(m);
    taken.push(m);
    busyLane[m.lane] = (busyLane[m.lane] || 0) + 1;
  }
  return picked;
}

// Issues a human was working on that the builder should take over.
// heartbeats: Map issue -> last heartbeat ms. stalledAt: Map issue -> ms when marked stalled.
export function takeovers(open, heartbeats, stalledAt, now, opts) {
  const out = [];
  for (const m of open) {
    if (m.control || m.builder || m.human) continue;
    if (!['status:doing', 'status:stalled'].includes(m.status)) continue;
    const hb = heartbeats.get(m.number) || m.updatedAt || 0;
    const stalled = stalledAt.get(m.number);
    if (m.status === 'status:stalled' && m.assignees.length === 0) {
      out.push({ meta: m, reason: 'it was released for someone else to finish' });
    } else if (m.status === 'status:stalled' && stalled && now - stalled >= opts.stallGraceMinutes * 60e3 && hb <= stalled + 60e3) {
      out.push({ meta: m, reason: 'their session stopped on a usage or API limit' });
    } else if (now - hb >= opts.leaseMinutes * 60e3) {
      out.push({ meta: m, reason: `no heartbeat for ${Math.round((now - hb) / 60e3)} minutes` });
    }
  }
  return out.sort((a, b) => rank(a.meta, b.meta));
}

// The builder is finished when nothing it can do is open: only the control issue and tasks that need a human remain.
export function remainingWork(open) {
  return open.filter((m) => !m.control && !m.human);
}

// Open tasks only a person can do. Shown on the board and when the builder finishes.
export function humanWork(open) {
  return open.filter((m) => !m.control && m.human);
}
