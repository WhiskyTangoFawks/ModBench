import { execFile } from 'node:child_process';
import { lstat, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAbsent } from '../ports/errno';
import { errorMessage } from '../ports/errorMessage';
import type { MoveToTrash, Stayed } from '../ports/trash';

// Neither VS Code nor Electron trashes a set, so the tool Electron uses for one path takes the whole set in one call:
// gio on Linux, the shell's IFileOperation on Windows.
export const systemTrash: MoveToTrash = async (paths) => {
  if (paths.length === 0) return [];
  const { reasons, failure } = process.platform === 'win32' ? await recycled(paths) : await trashedByGio(paths);
  const stayed: Stayed[] = [];
  for (const path of paths) {
    if (await isThere(path)) stayed.push({ path, why: reasons.get(path) ?? `'${path}' was not moved to the trash: ${failure ?? 'no reason given'}` });
  }
  return stayed;
};

interface Outcome { readonly reasons: ReadonlyMap<string, string>; readonly failure?: string }

const isThere = (path: string): Promise<boolean> => lstat(path).then(() => true, (err: unknown) => !isAbsent(err));

// The set goes on stdin, NUL-separated as no path holds a NUL.
function ran(command: string, args: readonly string[], paths: readonly string[]): Promise<{ readonly stdout: string; readonly failure?: string }> {
  return new Promise((resolve) => {
    const child = execFile(command, args, { windowsHide: true, maxBuffer: Infinity }, (err, stdout, stderr) => {
      resolve({ stdout, ...err !== null && { failure: stderr.trim() === '' ? errorMessage(err) : stderr.trim() } });
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(paths.join('\0'));
  });
}

// xargs keeps each gio call within the platform's limit on arguments. gio names each file it left as `gio: <uri>: <why>`.
async function trashedByGio(paths: readonly string[]): Promise<Outcome> {
  const { failure } = await ran('xargs', ['-0', 'gio', 'trash'], paths);
  const reasons = new Map<string, string>();
  for (const line of failure?.split('\n') ?? []) {
    const named = /^gio: (file:\S+): (.*)$/.exec(line);
    if (named === null) continue;
    const path = fileURLToPath(named[1] ?? '');
    const top = await mountPoint(path);
    const whereGioTrashes = top === undefined ? '' : `. gio trashes a file on ${top} into ${top}/.Trash-${process.geteuid?.()}, a folder you own, or ${top}/.Trash, a folder with the sticky bit, and trashes nothing on a system internal mount`;
    reasons.set(path, `'${path}' was not moved to the trash: ${named[2]}${whereGioTrashes}`);
  }
  return { reasons, ...failure !== undefined && { failure } };
}

// gio trashes a file on the home folder's volume into the home trash, and any other into a folder at its mount point,
// which this finds as gio does: the last folder up from the file's whose device is the file's. None when it cannot tell.
async function mountPoint(path: string): Promise<string | undefined> {
  try {
    let top = await realpath(dirname(path));
    const { dev } = await stat(top);
    if (dev === (await stat(homedir())).dev) return undefined;
    for (let up = dirname(top); up !== top && (await stat(up)).dev === dev; up = dirname(up)) top = up;
    return top;
  } catch {
    return undefined;
  }
}

// One operation takes the set. Windows deletes for good a file the recycle bin cannot hold, so the sink refuses it, which
// cancels the rest: each path still there is then tried alone.
const RECYCLE = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;

[ComImport, Guid("04b0f1a7-9490-44bc-96e1-4296a31252e2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IFileOperationProgressSink {
  [PreserveSig] int StartOperations();
  [PreserveSig] int FinishOperations(int hr);
  [PreserveSig] int PreRenameItem(uint flags, IntPtr item, IntPtr name);
  [PreserveSig] int PostRenameItem(uint flags, IntPtr item, IntPtr name, int hr, IntPtr created);
  [PreserveSig] int PreMoveItem(uint flags, IntPtr item, IntPtr folder, IntPtr name);
  [PreserveSig] int PostMoveItem(uint flags, IntPtr item, IntPtr folder, IntPtr name, int hr, IntPtr created);
  [PreserveSig] int PreCopyItem(uint flags, IntPtr item, IntPtr folder, IntPtr name);
  [PreserveSig] int PostCopyItem(uint flags, IntPtr item, IntPtr folder, IntPtr name, int hr, IntPtr created);
  [PreserveSig] int PreDeleteItem(uint flags, IntPtr item);
  [PreserveSig] int PostDeleteItem(uint flags, IntPtr item, int hr, IntPtr created);
  [PreserveSig] int PreNewItem(uint flags, IntPtr folder, IntPtr name);
  [PreserveSig] int PostNewItem(uint flags, IntPtr folder, IntPtr name, IntPtr template, uint attributes, int hr, IntPtr created);
  [PreserveSig] int UpdateProgress(uint total, uint done);
  [PreserveSig] int ResetTimer();
  [PreserveSig] int PauseTimer();
  [PreserveSig] int ResumeTimer();
}

[ComImport, Guid("947aab5f-0a5c-4c13-b4d6-4bf7836fc9f8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IFileOperation {
  void Advise(IntPtr sink, out uint cookie);
  void Unadvise(uint cookie);
  void SetOperationFlags(uint flags);
  void SetProgressMessage(IntPtr message);
  void SetProgressDialog(IntPtr dialog);
  void SetProperties(IntPtr properties);
  void SetOwnerWindow(IntPtr window);
  void ApplyPropertiesToItem(IntPtr item);
  void ApplyPropertiesToItems(IntPtr items);
  void RenameItem(IntPtr item, IntPtr name, IntPtr sink);
  void RenameItems(IntPtr items, IntPtr name);
  void MoveItem(IntPtr item, IntPtr folder, IntPtr name, IntPtr sink);
  void MoveItems(IntPtr items, IntPtr folder);
  void CopyItem(IntPtr item, IntPtr folder, IntPtr name, IntPtr sink);
  void CopyItems(IntPtr items, IntPtr folder);
  void DeleteItem(IntPtr item, IFileOperationProgressSink sink);
  void DeleteItems(IntPtr items);
  void NewItem(IntPtr folder, uint attributes, IntPtr name, IntPtr template, IntPtr sink);
  void PerformOperations();
}

[ComVisible(true)]
public class RecycleSink : IFileOperationProgressSink {
  readonly string[] reasons;
  readonly int index;
  public bool Refused;
  public RecycleSink(string[] reasons, int index) { this.reasons = reasons; this.index = index; }
  public int StartOperations() { return 0; }
  public int FinishOperations(int hr) { return 0; }
  public int PreRenameItem(uint flags, IntPtr item, IntPtr name) { return 0; }
  public int PostRenameItem(uint flags, IntPtr item, IntPtr name, int hr, IntPtr created) { return 0; }
  public int PreMoveItem(uint flags, IntPtr item, IntPtr folder, IntPtr name) { return 0; }
  public int PostMoveItem(uint flags, IntPtr item, IntPtr folder, IntPtr name, int hr, IntPtr created) { return 0; }
  public int PreCopyItem(uint flags, IntPtr item, IntPtr folder, IntPtr name) { return 0; }
  public int PostCopyItem(uint flags, IntPtr item, IntPtr folder, IntPtr name, int hr, IntPtr created) { return 0; }
  public int PreDeleteItem(uint flags, IntPtr item) {
    const uint RecycleIfPossible = 0x80;
    if ((flags & RecycleIfPossible) != 0) return 0;
    Refused = true;
    reasons[index] = "the recycle bin cannot hold it, and Windows would delete it for good";
    return unchecked((int)0x80004004);
  }
  public int PostDeleteItem(uint flags, IntPtr item, int hr, IntPtr created) {
    if (hr < 0 && reasons[index] == null) reasons[index] = RecycleBin.Reason(hr);
    return 0;
  }
  public int PreNewItem(uint flags, IntPtr folder, IntPtr name) { return 0; }
  public int PostNewItem(uint flags, IntPtr folder, IntPtr name, IntPtr template, uint attributes, int hr, IntPtr created) { return 0; }
  public int UpdateProgress(uint total, uint done) { return 0; }
  public int ResetTimer() { return 0; }
  public int PauseTimer() { return 0; }
  public int ResumeTimer() { return 0; }
}

public static class RecycleBin {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern int SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IntPtr item);

  public static string Reason(int hr) {
    const int SourceInUse = unchecked((int)0x80270027);
    return hr == SourceInUse ? "another program has it open" : Marshal.GetExceptionForHR(hr).Message;
  }

  static bool RecycledTogether(string[] paths, int[] indices, string[] reasons) {
    const uint NoUi = 0x0614, AddUndoRecord = 0x20000000, RecycleOnDelete = 0x00080000;
    var operation = (IFileOperation)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("3ad05575-8857-4850-9277-11b85bdb8e09")));
    operation.SetOperationFlags(NoUi | AddUndoRecord | RecycleOnDelete);
    var shellItem = new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe");
    var sinks = new RecycleSink[indices.Length];
    for (int at = 0; at < indices.Length; at++) {
      int i = indices[at];
      IntPtr item;
      int hr = SHCreateItemFromParsingName(Path.GetFullPath(paths[i]), IntPtr.Zero, ref shellItem, out item);
      if (hr < 0) { reasons[i] = Reason(hr); continue; }
      sinks[at] = new RecycleSink(reasons, i);
      try { operation.DeleteItem(item, sinks[at]); } finally { Marshal.Release(item); }
    }
    try { operation.PerformOperations(); }
    catch (COMException e) { foreach (int i in indices) if (reasons[i] == null) reasons[i] = e.Message; }
    foreach (var sink in sinks) if (sink != null && sink.Refused) return false;
    return true;
  }

  public static string[] Recycle(string[] paths) {
    var reasons = new string[paths.Length];
    var all = new int[paths.Length];
    for (int i = 0; i < all.Length; i++) all[i] = i;
    if (!RecycledTogether(paths, all, reasons)) {
      foreach (int i in all) {
        if (!File.Exists(paths[i]) && !Directory.Exists(paths[i])) continue;
        reasons[i] = null;
        RecycledTogether(paths, new[] { i }, reasons);
      }
    }
    var lines = new System.Collections.Generic.List<string>();
    for (int i = 0; i < paths.Length; i++) if (reasons[i] != null) lines.Add(i + "\t" + reasons[i]);
    return lines.ToArray();
  }
}
'@
$utf8 = New-Object Text.UTF8Encoding $false
$paths = (New-Object IO.StreamReader ([Console]::OpenStandardInput(), $utf8)).ReadToEnd().Split([char]0)
$out = New-Object IO.StreamWriter ([Console]::OpenStandardOutput(), $utf8)
foreach ($line in [RecycleBin]::Recycle($paths)) { $out.WriteLine($line) }
$out.Flush()
`;

// Answered on stdout as `<index>\t<why>` for each path the recycle bin did not take.
async function recycled(paths: readonly string[]): Promise<Outcome> {
  const script = Buffer.from(RECYCLE, 'utf16le').toString('base64');
  const { stdout, failure } = await ran('powershell', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', script], paths);
  const reasons = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const [, index, why] = /^(\d+)\t(.*)$/.exec(line) ?? [];
    const path = paths[Number(index)];
    if (path !== undefined && why !== undefined) reasons.set(path, `'${path}' could not go to the recycle bin: ${why}`);
  }
  return { reasons, ...failure !== undefined && { failure } };
}
