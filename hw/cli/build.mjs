import { EXIT, usage } from '../core/errors.mjs';
import { say } from './output.mjs';

export const build = {
  name: 'build',
  usage: 'build [status] [--once] [--force]',
  summary: 'run the autonomous builder until the project is complete; status shows what it is doing',
  group: 'Plan and build',
  options: { once: { type: 'boolean' }, force: { type: 'boolean' } },
  async run({ positionals: [action], values }) {
    if (action && action !== 'status') usage(this.usage);
    const { Builder } = await import('../builder/builder.mjs');
    const builder = new Builder(process.cwd(), { once: Boolean(values.once), force: Boolean(values.force) });
    if (action === 'status') {
      say(builder.status());
      return EXIT.ok;
    }
    await builder.run();
    return EXIT.ok;
  },
};
