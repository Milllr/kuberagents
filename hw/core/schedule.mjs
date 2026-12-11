import { globToRegExp } from './lanes.mjs';
import { STATUS } from './tasks.mjs';

const KIND_ORDER = { skeleton: 0, contract: 1 };

function literalPrefix(glob) {
  return glob.split('*')[0];
}

function pathsOverlap(first, second) {
  if (!first.length || !second.length) return false;
  return first.some((a) =>
    second.some((b) => {
      const [prefixA, prefixB] = [literalPrefix(a), literalPrefix(b)];
      return globToRegExp(a).test(prefixB) || globToRegExp(b).test(prefixA) || prefixA.startsWith(prefixB) || prefixB.startsWith(prefixA);
    }),
  );
}

function rank(a, b) {
  const kindWeight = (meta) => KIND_ORDER[meta.kind] ?? 2;
  return Number(b.demo) - Number(a.demo) || a.priority - b.priority || kindWeight(a) - kindWeight(b) || a.number - b.number;
}

function wantedByAudience(meta, audience) {
  if (audience === 'only') return meta.human;
  if (audience === 'include') return true;
  return !meta.human;
}

export function startable(open, active, lanes, { slots, perLane, audience = 'exclude' }) {
  const openNumbers = new Set(open.map((meta) => meta.number));
  const busy = {};
  for (const meta of active) busy[meta.lane] = (busy[meta.lane] ?? 0) + 1;
  const taken = [...active];
  const picked = [];
  const candidates = open
    .filter((meta) => !meta.control && meta.status === STATUS.todo && meta.assignees.length === 0)
    .filter((meta) => wantedByAudience(meta, audience))
    .filter((meta) => lanes.includes(meta.lane))
    .filter((meta) => meta.depends.every((number) => !openNumbers.has(number)))
    .sort(rank);
  for (const meta of candidates) {
    if (picked.length >= slots) break;
    if (meta.lane !== 'integrator' && (busy[meta.lane] ?? 0) >= perLane) continue;
    if (taken.some((other) => other.lane === meta.lane && pathsOverlap(other.paths, meta.paths))) continue;
    picked.push(meta);
    taken.push(meta);
    busy[meta.lane] = (busy[meta.lane] ?? 0) + 1;
  }
  return picked;
}

function takeoverReason(meta, { heartbeat, stalledAt, now, leaseMinutes, stallGraceMinutes }) {
  const silentFor = now - heartbeat;
  if (meta.builder) return silentFor >= leaseMinutes * 60e3 ? 'the builder that had it went quiet' : null;
  if (meta.status === STATUS.stalled && meta.assignees.length === 0) return 'it was released for someone else to finish';
  if (meta.status === STATUS.stalled && stalledAt && now - stalledAt >= stallGraceMinutes * 60e3 && heartbeat <= stalledAt + 60e3) {
    return 'their session stopped on a usage or API limit';
  }
  if (silentFor >= leaseMinutes * 60e3) return `no heartbeat for ${Math.round(silentFor / 60e3)} minutes`;
  return null;
}

export function takeovers(open, { heartbeats, stalledAt, now, owned = new Set(), lanes, leaseMinutes, stallGraceMinutes }) {
  const found = [];
  for (const meta of open) {
    if (meta.control || meta.human || owned.has(meta.number)) continue;
    if (lanes && !lanes.includes(meta.lane)) continue;
    if (![STATUS.doing, STATUS.stalled].includes(meta.status)) continue;
    const reason = takeoverReason(meta, {
      heartbeat: heartbeats.get(meta.number) || meta.updatedAt || 0,
      stalledAt: stalledAt.get(meta.number),
      now,
      leaseMinutes,
      stallGraceMinutes,
    });
    if (reason) found.push({ meta, reason });
  }
  return found.sort((a, b) => rank(a.meta, b.meta));
}

export function remainingWork(open) {
  return open.filter((meta) => !meta.control && !meta.human);
}

export function humanWork(open) {
  return open.filter((meta) => !meta.control && meta.human);
}
