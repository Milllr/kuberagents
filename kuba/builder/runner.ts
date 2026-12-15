import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { launchSpec } from '../core/proc.ts';

const BEAT_MS = 15_000;
const [aliveFile = '', logFile = '', request = '{}'] = process.argv.slice(2);
const { file, args } = JSON.parse(request) as { file: string; args: string[] };

const beat = () => {
  try {
    fs.writeFileSync(aliveFile, String(Date.now()));
    return true;
  } catch {
    return false;
  }
};
beat();
const timer = setInterval(beat, BEAT_MS);

const finish = (code: number | null) => {
  clearInterval(timer);
  try {
    fs.rmSync(aliveFile, { force: true, recursive: true, maxRetries: 5, retryDelay: 200 });
  } finally {
    process.exit(code ?? 1);
  }
};

const recordExit = (record: { code: number | null; signal: NodeJS.Signals | null; error?: string; }) => {
  try {
    fs.writeFileSync(`${logFile}.exit`, JSON.stringify(record));
  } catch {
    return;
  }
};

const output = fs.openSync(logFile, 'a');
const launch = launchSpec(file, args);
const child = spawn(launch.command, launch.args, { stdio: ['inherit', output, output], windowsHide: true, windowsVerbatimArguments: launch.verbatim });
child.on('error', (error) => {
  recordExit({ code: 127, signal: null, error: error.message });
  finish(1);
});
child.on('exit', (code, signal) => {
  recordExit({ code, signal });
  finish(code);
});
