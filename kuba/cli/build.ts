import { EXIT, usage } from '../core/errors.ts';
import { say } from './output.ts';
import { defineCommand } from './command.ts';

export const build = defineCommand({
  name: 'build',
  usage: 'build [status] [--agent <name>] [--review-agent <name>] [--once] [--force]',
  summary: 'run the autonomous builder until the project is complete; status shows what it is doing',
  group: 'Plan and build',
  options: { once: { type: 'boolean' }, force: { type: 'boolean' }, agent: { type: 'string' }, 'review-agent': { type: 'string' } },
  async run({ positionals: [action], values }) {
    if (action && action !== 'status') usage(this.usage);
    const { Builder } = await import('../builder/builder.ts');
    const builder = new Builder(process.cwd(), { once: Boolean(values.once), force: Boolean(values.force), agent: values.agent ?? '', reviewAgent: values['review-agent'] ?? '' });
    if (action === 'status') {
      say(builder.status());
      return EXIT.ok;
    }
    await builder.run();
    return EXIT.ok;
  },
});
