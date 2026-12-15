import { globToRegExp } from './lanes.ts';
import { STATUS, type TaskMeta } from './tasks.ts';

const KIND_ORDER: Record<string, number> = { skeleton: 0, contract: 1 };

export type Audience = 'exclude' | 'include' | 'only';

export type Takeover = { meta: TaskMeta; reason: string };

type Ranked = Pick<TaskMeta, 'demo' | 'priority' | 'kind' | 'number'>;

type Active = Pick<TaskMeta, 'lane' | 'paths'>;

type Liveness = { heartbeat: number; stalledAt: number | undefined; now: number; leaseMinutes: number; stallGraceMinutes: number };

function literalPrefix(glob: string): string {
  return glob.split('*')[0] ?? '';
}

function pathsOverlap(first: readonly string[], second: readonly string[]): boolean {
  if (!first.length || !second.length) return false;
  return first.some((a) =>
    second.some((b) => {
      const [prefixA, prefixB] = [literalPrefix(a), literalPrefix(b)];
      return globToRegExp(a).test(prefixB) || globToRegExp(b).test(prefixA) || prefixA.startsWith(prefixB) || prefixB.startsWith(prefixA);
    }),
  );
}

function rank(a: Ranked, b: Ranked): number {
  const kindWeight = (meta: Ranked) => KIND_ORDER[meta.kind] ?? 2;
  return Number(b.demo) - Number(a.demo) || a.priority - b.priority || kindWeight(a) - kindWeight(b) || a.number - b.number;
}

function wantedByAudience(meta: TaskMeta, audience: Audience): boolean {
  if (audience === 'only') return meta.human;
  if (audience === 'include') return true;
  return !meta.human;
}

export function startable(open: readonly TaskMeta[], active: readonly Active[], lanes: readonly string[], { slots, perLane, audience = 'exclude' }: { slots: number; perLane: number; audience?: Audience }): TaskMeta[] {
  const openNumbers = new Set(open.map((meta) => meta.number));
  const busy = new Map<string, number>();
  for (const meta of active) busy.set(meta.lane, (busy.get(meta.lane) ?? 0) + 1);
  const taken: Active[] = [...active];
  const picked: TaskMeta[] = [];
  const candidates = open
    .filter((meta) => !meta.control && meta.status === STATUS.todo && meta.assignees.length === 0)
    .filter((meta) => wantedByAudience(meta, audience))
    .filter((meta) => lanes.includes(meta.lane))
    .filter((meta) => meta.depends.every((number) => !openNumbers.has(number)))
    .sort(rank);
  for (const meta of candidates) {
    if (picked.length >= slots) break;
    if (meta.lane !== 'integrator' && (busy.get(meta.lane) ?? 0) >= perLane) continue;
    if (taken.some((other) => other.lane === meta.lane && pathsOverlap(other.paths, meta.paths))) continue;
    picked.push(meta);
    taken.push(meta);
    busy.set(meta.lane, (busy.get(meta.lane) ?? 0) + 1);
  }
  return picked;
}

function takeoverReason(meta: TaskMeta, { heartbeat, stalledAt, now, leaseMinutes, stallGraceMinutes }: Liveness): string | null {
  const silentFor = now - heartbeat;
  if (meta.builder) return silentFor >= leaseMinutes * 60e3 ? 'the builder that had it went quiet' : null;
  if (meta.status === STATUS.stalled && meta.assignees.length === 0) return 'it was released for someone else to finish';
  if (meta.status === STATUS.stalled && stalledAt && now - stalledAt >= stallGraceMinutes * 60e3 && heartbeat <= stalledAt + 60e3) {
    return 'their session stopped on a usage or API limit';
  }
  if (silentFor >= leaseMinutes * 60e3) return `no heartbeat for ${Math.round(silentFor / 60e3)} minutes`;
  return null;
}

export function takeovers(
  open: readonly TaskMeta[],
  { heartbeats, stalledAt, now, owned = new Set(), lanes, leaseMinutes, stallGraceMinutes }: { heartbeats: ReadonlyMap<number, number>; stalledAt: ReadonlyMap<number, number>; now: number; leaseMinutes: number; stallGraceMinutes: number; owned?: ReadonlySet<number>; lanes?: readonly string[] },
): Takeover[] {
  const found: Takeover[] = [];
  for (const meta of open) {
    if (meta.control || meta.human || owned.has(meta.number)) continue;
    if (lanes && !lanes.includes(meta.lane)) continue;
    if (meta.status !== STATUS.doing && meta.status !== STATUS.stalled) continue;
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

export function remainingWork(open: readonly TaskMeta[]): TaskMeta[] {
  return open.filter((meta) => !meta.control && !meta.human);
}

export function humanWork(open: readonly TaskMeta[]): TaskMeta[] {
  return open.filter((meta) => !meta.control && meta.human);
}
