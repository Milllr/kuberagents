#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { COMMANDS, helpText } from './cli/commands.mjs';
import { EXIT, HwError } from './core/errors.mjs';

const HELP = new Set([undefined, 'help', '--help', '-h']);

async function main([name, ...rest]) {
  if (HELP.has(name)) {
    console.log(helpText());
    return EXIT.ok;
  }
  const command = COMMANDS.get(name);
  if (!command) {
    console.error(`hw: unknown command "${name}". Run node hw help to see the commands.`);
    return EXIT.usage;
  }
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: command.options ?? {}, allowPositionals: true, strict: true });
  } catch (error) {
    const option = /'([^']+)'/.exec(error.message)?.[1];
    const problem = error.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' && option ? `unknown option ${option}` : error.message;
    console.error(`hw ${name}: ${problem}\nusage: node hw ${command.usage}`);
    return EXIT.usage;
  }
  return (await command.run(parsed)) ?? EXIT.ok;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error(error instanceof HwError ? `hw: ${error.message}` : (error.stack ?? String(error)));
    process.exitCode = error instanceof HwError ? error.exitCode : EXIT.failed;
  },
);
