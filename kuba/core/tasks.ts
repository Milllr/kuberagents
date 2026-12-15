export const STATUS = Object.freeze({
  todo: 'status:todo',
  doing: 'status:doing',
  review: 'status:review',
  blocked: 'status:blocked',
  stalled: 'status:stalled',
});

export const ACTIVE_STATUSES = [STATUS.doing, STATUS.review, STATUS.stalled];

export const MARKERS = Object.freeze({
  heartbeat: '<!-- kuba:heartbeat -->',
  statusBoard: '<!-- kuba:status -->',
  stalled: '<!-- kuba:stalled -->',
});

export const CONTROL = Object.freeze({
  label: 'kuba:control',
  paused: 'builder:paused',
  stop: 'builder:stop',
  phases: ['spec', 'plan', 'build', 'done'],
});

export const LABELS = [
  [STATUS.todo, 'ededed', 'Not started'],
  [STATUS.doing, 'fbca04', 'Claimed, in a worktree'],
  [STATUS.review, '0e8a16', 'PR open or in the merge queue'],
  [STATUS.blocked, 'b60205', 'Needs a human'],
  [STATUS.stalled, 'd93f0b', 'Its session stopped; the builder takes it over soon'],
  ['demo', '5319e7', 'On the live demo path'],
  ['contract', '1d76db', 'Changes contracts/'],
  ['hold', '000000', 'Waiting for a person to review before it merges'],
  ['builder', '5319e7', 'Owned by the autonomous builder'],
  ['gap', 'c2e0c6', 'Filed by an audit: missing or unpolished work'],
  ['human', 'd4c5f9', 'Needs hands, hardware or a login: the builder never takes it'],
  [CONTROL.label, '000000', 'The builder control issue'],
  [CONTROL.paused, 'fbca04', 'Builder finishes current tasks, starts nothing new'],
  [CONTROL.stop, 'b60205', 'Builder saves work and stops now'],
  ['phase:spec', 'bfdadc', 'Brainstorming the whole app'],
  ['phase:plan', 'bfdadc', 'Turning the spec into contracts and tasks'],
  ['phase:build', 'bfdadc', 'The builder is building'],
  ['phase:done', 'bfdadc', 'Everything is built and polished'],
];

export const CONTROL_ISSUE_BODY = [
  'This issue controls the kuba builder. Do not close it.',
  '',
  `* Pause (finish current tasks, start nothing new): add the label \`${CONTROL.paused}\`, or run \`node kuba pause\`.`,
  `* Stop now (save work and stop every worker): add \`${CONTROL.stop}\`, or run \`node kuba pause --now\`.`,
  '* Resume: remove both labels, or run `node kuba resume`.',
  '',
  'The phase label (phase:spec, phase:plan, phase:build, phase:done) shows where the project is. The builder posts its status below.',
].join('\n');

const BLOCK = /<!--\s*kuba\s*\n([\s\S]*?)-->/;

export function labelNames(labels = []) {
  return labels.map((label) => (typeof label === 'string' ? label : label.name));
}

function writtenDepends(body) {
  const lines = body.replace(/<!--[\s\S]*?-->/g, '').split('\n');
  return lines.flatMap((line, index) => {
    const at = line.search(/depends on/i);
    if (at === -1) return [];
    const rest = line.slice(at);
    const source = /#\d/.test(rest) ? rest : (lines.slice(index + 1).find((next) => next.trim()) ?? '');
    return [...source.matchAll(/#(\d+)/g)].map((match) => Number(match[1]));
  });
}

export function parseTaskBlock(body = '') {
  const fields = {};
  const block = BLOCK.exec(body);
  for (const line of block ? block[1].split('\n') : []) {
    const pair = /^\s*([a-zA-Z_]+)\s*:\s*(.*?)\s*$/.exec(line);
    if (pair) fields[pair[1].toLowerCase()] = pair[2];
  }
  const depends = new Set([...((fields.depends ?? '').match(/\d+/g)?.map(Number) ?? []), ...writtenDepends(body)]);
  const priority = Number(fields.priority);
  return {
    feature: fields.feature ?? '',
    lane: fields.lane ?? '',
    priority: fields.priority && Number.isFinite(priority) ? priority : 2,
    depends: [...depends],
    paths: (fields.paths ?? '').split(',').map((entry) => entry.trim()).filter(Boolean),
    kind: fields.kind || 'build',
  };
}

export function formatTaskBlock({ feature, lane, priority = 2, depends = [], paths = [], kind = 'build' }) {
  return [
    '<!-- kuba',
    feature && `feature: ${feature}`,
    lane && `lane: ${lane}`,
    `priority: ${priority}`,
    depends.length && `depends: ${depends.join(', ')}`,
    paths.length && `paths: ${paths.join(', ')}`,
    `kind: ${kind}`,
    '-->',
  ]
    .filter(Boolean)
    .join('\n');
}

export function issueMeta(issue) {
  const labels = labelNames(issue.labels);
  const block = parseTaskBlock(issue.body ?? '');
  const laneLabel = labels.find((label) => label.startsWith('lane:'));
  return {
    number: issue.number,
    title: issue.title,
    labels,
    lane: laneLabel ? laneLabel.slice('lane:'.length) : '',
    priority: block.priority,
    depends: block.depends.filter((number) => number !== issue.number),
    paths: block.paths,
    feature: block.feature,
    kind: block.kind,
    human: labels.includes('human') || block.kind === 'human',
    demo: labels.includes('demo'),
    status: labels.find((label) => Object.values(STATUS).includes(label)) ?? STATUS.todo,
    builder: labels.includes('builder'),
    control: labels.includes(CONTROL.label),
    assignees: (issue.assignees ?? []).map((assignee) => (typeof assignee === 'string' ? assignee : assignee.login)),
    updatedAt: issue.updatedAt ? Date.parse(issue.updatedAt) : 0,
  };
}

function bulletList(items, fallback) {
  return (items?.length ? items : [fallback]).map((item) => `* ${item}`);
}

export function plannedIssueBody(task, depends) {
  return [
    formatTaskBlock({ feature: task.feature, lane: task.lane, priority: task.priority ?? 2, depends, paths: task.paths ?? [], kind: task.kind ?? 'build' }),
    '',
    '## Objective',
    '',
    task.objective || task.title,
    '',
    '## Feature',
    '',
    task.feature ? `${task.feature} in docs/features.json` : 'none',
    '',
    '## Acceptance steps',
    '',
    ...(task.acceptance?.length ? task.acceptance : ['(see the feature)']).map((step, index) => `${index + 1}. ${step}`),
    '',
    '## Unit tests to write',
    '',
    ...bulletList(task.tests, 'one per acceptance step'),
    '',
    '## Screens and flows',
    '',
    ...bulletList(task.screens, 'none'),
    '',
    '## Depends on',
    '',
    depends.length ? depends.map((number) => `#${number}`).join(', ') : 'nothing',
    '',
    '## Out of scope',
    '',
    task.outOfScope || 'anything not listed above',
    ...(task.notes ? ['', '## Notes', '', task.notes] : []),
  ].join('\n');
}
