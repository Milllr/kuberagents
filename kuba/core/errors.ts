export const EXIT = Object.freeze({
  ok: 0,
  failed: 1,
  usage: 2,
  checkFailed: 3,
  conflict: 4,
  pushFailed: 5,
});

export class KubaError extends Error {
  constructor(message, exitCode = EXIT.failed) {
    super(message);
    this.exitCode = exitCode;
  }
}

export function fail(message, exitCode = EXIT.failed) {
  throw new KubaError(message, exitCode);
}

export function usage(text) {
  throw new KubaError(`usage: node kuba ${text}`, EXIT.usage);
}
