import { fail } from '../core/errors.ts';
import { baseRef, fastForwardDefault, fetchOrigin, mainCheckout, repoRoot } from '../core/git.ts';

export function say(text = ''): void {
  console.log(text);
}

export function ok(label: string): void {
  console.log(`  ok    ${label}`);
}

export function bad(label: string): void {
  console.log(`  FAIL  ${label}`);
}

export function warn(label: string): void {
  console.log(`  warn  ${label}`);
}

export function tail(text: string, count: number): string {
  return String(text).split('\n').slice(-count).join('\n');
}

export function checkoutRoot(): string {
  return repoRoot(process.cwd()) ?? fail('run this inside the repo');
}

export function mainRoot(): string {
  return mainCheckout(process.cwd()) ?? fail('run this inside the repo');
}

export function catchUp(root: string): string {
  fetchOrigin(root);
  const forwarded = fastForwardDefault(root);
  if (!forwarded.ok) warn(`${root} could not catch up with ${baseRef(root)} (${forwarded.err}); using it as it is`);
  return root;
}
