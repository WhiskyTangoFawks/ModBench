import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';

const ALL = { recursive: true, force: true } as const;

// Windows refuses to delete a folder a process works in or holds a file of; the failure names the live processes that could.
const HOLDERS = 'Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq $env:HELD_BY_PID -or ($_.CommandLine -and $_.CommandLine.Contains($env:HELD_PATH)) } | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }';

function named(path: string, error: unknown): unknown {
  if (process.platform !== 'win32') return error;
  const holders = execFileSync('powershell', ['-NoProfile', '-Command', HOLDERS], { encoding: 'utf8', env: { ...process.env, HELD_PATH: path, HELD_BY_PID: String(process.pid) } }).trim();
  return new Error(`${String(error)}\nThis process (${process.pid}) and its children, and each process naming ${path}:\n${holders || 'none'}`, { cause: error });
}

export async function removeAll(path: string): Promise<void> {
  try {
    await rm(path, ALL);
  } catch (error) {
    throw named(path, error);
  }
}

export function removeAllSync(path: string): void {
  try {
    rmSync(path, ALL);
  } catch (error) {
    throw named(path, error);
  }
}
