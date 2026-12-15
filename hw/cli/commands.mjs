import { build } from './build.mjs';
import { check, lanecheck, lint, runCommand } from './checks.mjs';
import { githook, heartbeat, stall } from './internal.mjs';
import { adopt, init, labels } from './repo.mjs';
import { agents, selftest, setup, simulate } from './machine.mjs';
import { plan } from './plan.mjs';
import { done, keep, newTask, next, release, ship, status, sync } from './task.mjs';
import { brief, lanes, pause, phase, resume, standup } from './team.mjs';

const ORDERED = [
  setup, agents, selftest, simulate, init, adopt, labels,
  phase, plan, build, pause, resume,
  next, newTask, sync, ship, done, release, keep,
  status, standup, lanes, brief,
  lint, lanecheck, runCommand, check,
  heartbeat, stall, githook,
];

const USAGE_WIDTH = 30;

export const COMMANDS = new Map(ORDERED.map((command) => [command.name, command]));

export function helpText() {
  const lines = [
    'hw: the kuberagents command line. Run it from the repo root as node hw <command>.',
    'Shortcuts: ./hw.sh <command> on macOS and Linux, .\\hw <command> on Windows.',
  ];
  const groups = new Map();
  for (const command of ORDERED.filter((entry) => !entry.hidden)) groups.set(command.group, [...(groups.get(command.group) ?? []), command]);
  for (const [group, commands] of groups) {
    lines.push('', group);
    for (const command of commands) {
      if (command.usage.length < USAGE_WIDTH) lines.push(`  ${command.usage.padEnd(USAGE_WIDTH)}${command.summary}`);
      else lines.push(`  ${command.usage}`, `  ${''.padEnd(USAGE_WIDTH)}${command.summary}`);
    }
  }
  return lines.join('\n');
}
