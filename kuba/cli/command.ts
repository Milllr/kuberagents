import type { ParseArgsOptionsConfig } from 'node:util';

type OptionValue<Option> = Option extends { type: 'boolean' } ? boolean : Option extends { multiple: true } ? string[] : string;

export type OptionValues<Options extends ParseArgsOptionsConfig> = { [Name in keyof Options]?: OptionValue<Options[Name]> };

export type CommandResult = number | void;

export type Command<Options extends ParseArgsOptionsConfig = ParseArgsOptionsConfig> = {
  name: string;
  usage: string;
  summary: string;
  group: string;
  hidden?: boolean;
  options?: Options;
  run(parsed: { values: OptionValues<Options>; positionals: string[] }): CommandResult | Promise<CommandResult>;
};

export function defineCommand<const Options extends ParseArgsOptionsConfig = {}>(command: Command<Options>): Command<Options> {
  return command;
}
