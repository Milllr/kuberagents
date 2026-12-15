export const EXIT = Object.freeze({
  ok: 0,
  failed: 1,
  usage: 2,
  checkFailed: 3,
  conflict: 4,
  pushFailed: 5,
});

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export class KubaError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode: number = EXIT.failed) {
    super(message);
    this.exitCode = exitCode;
  }
}

export function fail(message: string, exitCode: number = EXIT.failed): never {
  throw new KubaError(message, exitCode);
}

export function usage(text: string): never {
  throw new KubaError(`usage: node kuba ${text}`, EXIT.usage);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
}
