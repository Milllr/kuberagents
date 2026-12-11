import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../../hw/core/config.mjs';
import { readJSON } from '../../hw/core/files.mjs';
import { runHook } from '../../hw/core/hook.mjs';
import { spawnDetached } from '../../hw/core/proc.mjs';
import { Workspace } from '../../hw/core/workspace.mjs';

const BEAT_MS = 5 * 60e3;

runHook((input) => {
  const workspace = Workspace.at(input.cwd ?? process.cwd());
  const issue = workspace?.issue;
  if (!issue || workspace.onDefaultBranch) return 0;
  const file = path.join(workspace.main, '.hw', 'hb', `${issue}.json`);
  const last = { beat: 0, checkpoint: 0, ...readJSON(file, {}) };
  const now = Date.now();
  const checkpointMinutes = loadConfig(workspace.root).builder.checkpointMinutes;
  const beat = now - last.beat > BEAT_MS;
  const checkpoint = checkpointMinutes > 0 && now - last.checkpoint > checkpointMinutes * 60e3;
  if (!beat && !checkpoint) return 0;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ beat: beat ? now : last.beat, checkpoint: checkpoint ? now : last.checkpoint }));
  const args = [path.join(workspace.main, 'hw', 'hw.mjs'), 'heartbeat', '--issue', String(issue), ...(checkpoint ? ['--checkpoint'] : [])];
  spawnDetached(process.execPath, args, { cwd: workspace.root });
  return 0;
});
