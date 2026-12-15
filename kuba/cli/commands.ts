import { build } from './build.ts';
import type { Command } from './command.ts';
import { check, lanecheck, lint, runCommand } from './checks.ts';
import { githook, heartbeat, stall } from './internal.ts';
import { invite, join } from './invite.ts';
import { adopt, init, labels } from './repo.ts';
import { agents, selftest, setup, simulate } from './machine.ts';
import { plan } from './plan.ts';
import { done, keep, newTask, next, release, ship, status, sync } from './task.ts';
import { brief, lanes, pause, phase, resume, standup } from './team.ts';

const ORDERED: Command[] = [
  setup, invite, join, agents, selftest, simulate, init, adopt, labels,
  phase, plan, build, pause, resume,
  next, newTask, sync, ship, done, release, keep,
  status, standup, lanes, brief,
  lint, lanecheck, runCommand, check,
  heartbeat, stall, githook,
];

const USAGE_WIDTH = 30;

export const COMMANDS = new Map(ORDERED.map((command) => [command.name, command]));

export function helpText(): string {
  const lines = [
    'kuba: the kuberagents command line. Run it from the repo root as node kuba <command>, on any OS.',
  ];
  const groups = new Map<string, Command[]>();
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
