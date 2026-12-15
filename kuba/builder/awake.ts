import { spawn, type ChildProcess } from 'node:child_process';
import { IS_WINDOWS, findExecutable } from '../core/proc.ts';

function windowsKeepAwake(pid: number): ChildProcess {
  const script = [
    "$signature = '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint flags);'",
    '$power = Add-Type -MemberDefinition $signature -Name Power -Namespace KubaAwake -PassThru',
    `while (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { $null = $power::SetThreadExecutionState(0x80000001); Start-Sleep -Seconds 30 }`,
  ].join('; ');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return spawn('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], { stdio: 'ignore', windowsHide: true });
}

function linuxKeepAwake(pid: number): ChildProcess | null {
  if (!findExecutable('systemd-inhibit')) return null;
  const watch = `while kill -0 ${pid} 2>/dev/null; do sleep 30; done`;
  return spawn('systemd-inhibit', ['--what=sleep:idle', '--who=kuberagents', '--why=kuba build is running', '--mode=block', 'sh', '-c', watch], { stdio: 'ignore' });
}

export function keepAwake(pid: number): ChildProcess | null {
  const child = IS_WINDOWS
    ? windowsKeepAwake(pid)
    : process.platform === 'darwin'
      ? spawn('caffeinate', ['-ims', '-w', String(pid)], { stdio: 'ignore' })
      : linuxKeepAwake(pid);
  child?.on('error', () => {});
  return child;
}
