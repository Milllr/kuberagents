import { createInterface } from 'node:readline/promises';
import { agentIds, locateAgent, resolveAgent, type Agent } from '../core/agents.ts';
import { loadConfig, type Config } from '../core/config.ts';
import { EXIT, fail, usage } from '../core/errors.ts';
import { git } from '../core/git.ts';
import { GitHub } from '../core/github.ts';
import { defineCommand } from './command.ts';
import { setup } from './machine.ts';
import { bad, checkoutRoot, ok, say } from './output.ts';
import { next } from './task.ts';

const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}(?:_[A-Za-z0-9]+)?$/;

function joinLine(repository: string, invitation: number | null): string {
  const folder = repository.split('/').pop() ?? repository;
  const accept = invitation ? `gh api -X PATCH user/repository_invitations/${invitation} && ` : '';
  return `${accept}gh repo clone ${repository} && cd ${folder} && node kuba join`;
}

function installedAgents(config: Config): Agent[] {
  return agentIds(config)
    .map((id) => resolveAgent(id, config))
    .filter((agent): agent is Agent => agent !== null && locateAgent(agent) !== null);
}

function agentFromAnswer(agents: readonly Agent[], answer: string): Agent | undefined {
  const typed = answer.trim().toLowerCase();
  return agents[Number(typed) - 1] ?? agents.find((agent) => agent.id === typed || agent.name.toLowerCase() === typed);
}

async function askForAgent(agents: readonly Agent[], fallback: Agent): Promise<Agent> {
  say('\nWhich AI agent do you want to work with?');
  agents.forEach((agent, index) => say(`  ${index + 1}. ${agent.name}${agent.id === fallback.id ? ' (the team default)' : ''}`));
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return agentFromAnswer(agents, await prompt.question(`Number or name [${agents.indexOf(fallback) + 1}]: `)) ?? fallback;
  } finally {
    prompt.close();
  }
}

async function pickAgent(root: string, config: Config, wanted: string | undefined): Promise<string | undefined> {
  if (wanted) return wanted;
  const agents = installedAgents(config);
  const chosen = process.env.KUBA_AGENT || git(['config', '--get', 'kuba.agent'], { cwd: root }).out.trim();
  if (agents.some((agent) => agent.id === chosen)) return chosen;
  const fallback = agents.find((agent) => agent.id === config.builder.agent) ?? agents[0];
  if (!fallback) return undefined;
  if (agents.length === 1 || !process.stdin.isTTY) return fallback.id;
  return (await askForAgent(agents, fallback)).id;
}

export const invite = defineCommand({
  name: 'invite',
  usage: 'invite <github user>...',
  summary: 'add teammates to this repo and print the one line each of them pastes to join',
  group: 'Set up',
  run({ positionals: logins }) {
    const names = logins.map((login) => login.replace(/^@/, ''));
    if (!names.length) return usage(this.usage);
    const wrong = names.find((login) => !GITHUB_LOGIN.test(login));
    if (wrong) return fail(`"${wrong}" is not a GitHub username`);
    const github = new GitHub({ cwd: checkoutRoot() });
    const repository = github.repoName();
    if (!repository.ok || !repository.out) return fail(`could not tell which repo this is: ${repository.err}`);
    if (github.isTemplate()) return fail(`${repository.out} is the template. Make the team repo with node kuba init <org>/<repo>, clone it, and invite people from inside that clone.`);
    const lines: string[] = [];
    let failures = 0;
    for (const login of names) {
      const added = github.addCollaborator(login);
      if (!added.ok) {
        bad(`${login}: ${added.err}`);
        failures += 1;
        continue;
      }
      ok(added.invitation ? `invited ${login} to ${repository.out}` : `${login} can already push to ${repository.out}`);
      lines.push(`${login}:`, `  ${joinLine(repository.out, added.invitation)}`, '');
    }
    if (!lines.length) return EXIT.failed;
    say('\nSend each person their line. It accepts the invite, clones the repo, checks their laptop, sets up their AI agent and opens it on the best ready task:\n');
    say(lines.join('\n'));
    say('They need git, gh (signed in with gh auth login), Node 22.18 or newer and an AI agent; node kuba join names anything missing. On Windows the line runs in Git Bash, cmd or PowerShell 7, not Windows PowerShell 5.');
    return failures ? EXIT.failed : EXIT.ok;
  },
});

export const join = defineCommand({
  name: 'join',
  usage: 'join [--agent <name>]',
  summary: 'for a new teammate: check this laptop, pick your AI agent, then take the best ready task',
  group: 'Set up',
  options: { agent: { type: 'string' } },
  async run({ values }) {
    const root = checkoutRoot();
    const agent = await pickAgent(root, loadConfig(root), values.agent);
    const ready = await setup.run({ values: agent ? { agent } : {}, positionals: [] });
    if (ready !== EXIT.ok) {
      say('Fix those, then run node kuba join again.');
      return EXIT.failed;
    }
    say('');
    return next.run({ values: { agent }, positionals: [] });
  },
});
