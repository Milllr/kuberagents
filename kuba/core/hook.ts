import { readFileSync } from 'node:fs';

const FEEDBACK = 2;

export type HookInput = {
  cwd?: string;
  session_id?: string;
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: { command?: string; file_path?: string; notebook_path?: string };
  stop_hook_active?: boolean;
  last_assistant_message?: string;
  error?: string;
  error_details?: string;
};

function readHookInput(): HookInput {
  try {
    const raw = readFileSync(0, 'utf8');
    return raw.trim() ? (JSON.parse(raw) as HookInput) : {};
  } catch {
    return {};
  }
}

export function denyTool(reason: string): void {
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }),
  );
}

export function addSessionContext(text: string): void {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } }));
}

export function giveFeedback(text: string): number {
  process.stderr.write(`${text}\n`);
  return FEEDBACK;
}

export function runHook(handler: (input: HookInput) => number | void): void {
  try {
    process.exitCode = handler(readHookInput()) ?? 0;
  } catch {
    process.exitCode = 0;
  }
}
