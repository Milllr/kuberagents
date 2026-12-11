export const EXIT = Object.freeze({
  ok: 0,
  failed: 1,
  usage: 2,
  checkFailed: 3,
  conflict: 4,
  pushFailed: 5,
});

export class HwError extends Error {
  constructor(message, exitCode = EXIT.failed) {
    super(message);
    this.exitCode = exitCode;
  }
}

export function fail(message, exitCode = EXIT.failed) {
  throw new HwError(message, exitCode);
}

export function usage(text) {
  throw new HwError(`usage: node hw ${text}`, EXIT.usage);
}
