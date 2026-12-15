import fs from 'node:fs';
import { EXIT } from '../core/errors.mjs';
import { checkpoint } from '../core/git.mjs';
import { commitMessage, preCommit, prePush } from '../core/guards.mjs';
import { GitHub } from '../core/github.mjs';
import { MARKERS, STATUS, labelNames } from '../core/tasks.mjs';
import { Workspace } from '../core/workspace.mjs';

export const heartbeat = {
  name: 'heartbeat',
  usage: 'heartbeat --issue <n> [--checkpoint]',
  summary: 'post a heartbeat and push a checkpoint (run by the heartbeat hook)',
  hidden: true,
  options: { issue: { type: 'string' }, checkpoint: { type: 'boolean' } },
  run({ values }) {
    const issue = Number(values.issue);
    const workspace = Workspace.at(process.cwd());
    if (!issue || !workspace) return EXIT.ok;
    const github = new GitHub({ cwd: workspace.root });
    const role = process.env.HW_WORKER ? 'builder' : 'human';
    github.upsertMarkedComment(issue, MARKERS.heartbeat, `Last heartbeat at ${new Date().toISOString()} from ${github.login()} (${role}) on ${workspace.branch}`);
    if (role === 'human' && labelNames(github.issue(issue)?.labels).includes(STATUS.stalled)) {
      github.editIssue(issue, { add: [STATUS.doing], remove: [STATUS.stalled] });
    }
    if (values.checkpoint && workspace.lane && !workspace.onDefaultBranch) checkpoint(workspace.root, issue);
    return EXIT.ok;
  },
};

export const stall = {
  name: 'stall',
  usage: 'stall --issue <n> --reason <text>',
  summary: 'mark an issue stalled after its session hit a limit (run by the stop failure hook)',
  hidden: true,
  options: { issue: { type: 'string' }, reason: { type: 'string' } },
  run({ values }) {
    const issue = Number(values.issue);
    const workspace = Workspace.at(process.cwd());
    if (!issue || !workspace) return EXIT.ok;
    const github = new GitHub({ cwd: workspace.main });
    const labels = labelNames(github.issue(issue)?.labels);
    if (!labels.length || labels.includes('builder')) return EXIT.ok;
    github.editIssue(issue, { add: [STATUS.stalled], remove: [STATUS.doing] });
    github.comment(issue, `${MARKERS.stalled}\nThe session working on this stopped (${values.reason ?? 'unknown'}). The builder takes it over in a few minutes unless someone runs node hw keep ${issue}.`);
    return EXIT.ok;
  },
};

const GIT_HOOK_CHECKS = {
  'pre-commit': () => preCommit(process.cwd()),
  'commit-msg': (file) => commitMessage(process.cwd(), file),
  'pre-push': () => prePush(process.cwd(), fs.readFileSync(0, 'utf8')),
};

export const githook = {
  name: 'githook',
  usage: 'githook <pre-commit|commit-msg|pre-push> [file]',
  summary: 'the team git rules, run by the git hooks in hw/githooks',
  hidden: true,
  run({ positionals: [name, file] }) {
    const check = GIT_HOOK_CHECKS[name];
    if (!check) return EXIT.ok;
    const verdict = check(file);
    if (verdict.ok) return EXIT.ok;
    process.stderr.write(`${verdict.message}\n`);
    return EXIT.failed;
  },
};
