import fs from 'node:fs';
import path from 'node:path';
import { readJSON, removeFile } from './files.ts';
import { spawnDetached, type Env } from './proc.ts';

export const BEAT_MS = 5 * 60e3;
const HOLD_MS = 2 * 3600e3;

function holdFile(main: string, issue: number): string {
  return path.join(main, '.kuba', 'hb', `${issue}.hold`);
}

export function holdCheckpoints(main: string, issue: number): void {
  fs.mkdirSync(path.join(main, '.kuba', 'hb'), { recursive: true });
  fs.writeFileSync(holdFile(main, issue), String(Date.now()));
}

export function releaseCheckpoints(main: string, issue: number): void {
  removeFile(holdFile(main, issue));
}

export function checkpointsHeld(main: string, issue: number, now = Date.now()): boolean {
  try {
    return now - fs.statSync(holdFile(main, issue)).mtimeMs < HOLD_MS;
  } catch {
    return false;
  }
}

type Beats = { beat: number; checkpoint: number };

export function claimBeat(main: string, issue: number, checkpointMinutes: number, now = Date.now()): { beat: boolean; checkpoint: boolean } | null {
  const file = path.join(main, '.kuba', 'hb', `${issue}.json`);
  const last: Beats = { beat: 0, checkpoint: 0, ...readJSON<Partial<Beats>>(file, {}) };
  const beat = now - last.beat > BEAT_MS;
  const checkpoint = checkpointMinutes > 0 && now - last.checkpoint > checkpointMinutes * 60e3;
  if (!beat && !checkpoint) return null;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ beat: beat ? now : last.beat, checkpoint: checkpoint ? now : last.checkpoint }));
  return { beat, checkpoint };
}

export function resetBeat(main: string, issue: number): void {
  fs.mkdirSync(path.join(main, '.kuba', 'hb'), { recursive: true });
  fs.writeFileSync(path.join(main, '.kuba', 'hb', `${issue}.json`), JSON.stringify({ beat: 0, checkpoint: 0 }));
}

export function sendBeat({ main, cwd, issue, checkpoint, env = process.env }: { main: string; cwd: string; issue: number; checkpoint: boolean; env?: Env }): void {
  const args = [path.join(main, 'kuba', 'kuba.ts'), 'heartbeat', '--issue', String(issue), ...(checkpoint ? ['--checkpoint'] : [])];
  spawnDetached(process.execPath, args, { cwd, env });
}
