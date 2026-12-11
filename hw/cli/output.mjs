import { fail } from '../core/errors.mjs';
import { baseRef, fastForwardDefault, fetchOrigin, mainCheckout, repoRoot } from '../core/git.mjs';

export function say(text = '') {
  console.log(text);
}

export function ok(label) {
  console.log(`  ok    ${label}`);
}

export function bad(label) {
  console.log(`  FAIL  ${label}`);
}

export function warn(label) {
  console.log(`  warn  ${label}`);
}

export function tail(text, count) {
  return String(text).split('\n').slice(-count).join('\n');
}

export function checkoutRoot() {
  return repoRoot(process.cwd()) ?? fail('run this inside the repo');
}

export function mainRoot() {
  return mainCheckout(process.cwd()) ?? fail('run this inside the repo');
}

export function catchUp(root) {
  fetchOrigin(root);
  const forwarded = fastForwardDefault(root);
  if (!forwarded.ok) warn(`${root} could not catch up with ${baseRef(root)} (${forwarded.err}); using it as it is`);
  return root;
}
