import { parseArgs } from 'node:util';
import type { OptionValues } from './cli/command.ts';
import { COMMANDS, helpText } from './cli/commands.ts';
import { EXIT, KubaError, errorCode, errorMessage } from './core/errors.ts';

const HELP = new Set([undefined, 'help', '--help', '-h']);

async function main([name, ...rest]: string[]): Promise<number> {
  if (HELP.has(name)) {
    console.log(helpText());
    return EXIT.ok;
  }
  const command = name ? COMMANDS.get(name) : undefined;
  if (!command) {
    console.error(`kuba: unknown command "${name}". Run node kuba help to see the commands.`);
    return EXIT.usage;
  }
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: command.options ?? {}, allowPositionals: true, strict: true });
  } catch (error) {
    const option = /'([^']+)'/.exec(errorMessage(error))?.[1];
    const problem = errorCode(error) === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' && option ? `unknown option ${option}` : errorMessage(error);
    console.error(`kuba ${name}: ${problem}\nusage: node kuba ${command.usage}`);
    return EXIT.usage;
  }
  return (await command.run({ values: parsed.values as OptionValues<NonNullable<typeof command.options>>, positionals: parsed.positionals })) ?? EXIT.ok;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof KubaError ? `kuba: ${error.message}` : error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exitCode = error instanceof KubaError ? error.exitCode : EXIT.failed;
  },
);
