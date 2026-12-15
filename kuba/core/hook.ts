import { readFileSync } from 'node:fs';

const FEEDBACK = 2;

function readHookInput() {
  try {
    const raw = readFileSync(0, 'utf8');
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function denyTool(reason) {
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }),
  );
}

export function addSessionContext(text) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } }));
}

export function giveFeedback(text) {
  process.stderr.write(`${text}\n`);
  return FEEDBACK;
}

export function runHook(handler) {
  try {
    process.exitCode = handler(readHookInput()) ?? 0;
  } catch {
    process.exitCode = 0;
  }
}
